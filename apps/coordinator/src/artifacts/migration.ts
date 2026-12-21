import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  rmdir,
  unlink,
} from "node:fs/promises";
import type { Dirent } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { constants } from "node:fs";
import type {
  ArtifactDocumentMetadata,
  PersistedProjectV1,
} from "@ownerflow/shared";
import { archiveFileName } from "./store";

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function safeSegment(value: string, label: string): string {
  if (
    !value ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\")
  ) {
    throw new Error(label + " is invalid in legacy Artifact metadata");
  }
  return value;
}

async function statIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function sameFileContents(source: string, destination: string) {
  const [sourceStat, destinationStat] = await Promise.all([
    lstat(source),
    lstat(destination),
  ]);
  if (!sourceStat.isFile() || !destinationStat.isFile()) return false;
  if (sourceStat.size !== destinationStat.size) return false;
  const [sourceBytes, destinationBytes] = await Promise.all([
    readFile(source),
    readFile(destination),
  ]);
  return sourceBytes.equals(destinationBytes);
}

async function moveFileWithoutOverwrite(
  source: string,
  destination: string,
): Promise<void> {
  const sourceStat = await statIfPresent(source);
  if (!sourceStat) return;
  if (!sourceStat.isFile()) {
    throw new Error("Legacy Artifact file is not a regular file: " + source);
  }

  const destinationStat = await statIfPresent(destination);
  if (destinationStat) {
    if (await sameFileContents(source, destination)) {
      await unlink(source);
      return;
    }
    throw new Error("Artifact migration destination conflicts: " + destination);
  }

  await mkdir(dirname(destination), { recursive: true });
  try {
    await copyFile(source, destination, constants.COPYFILE_EXCL);
  } catch (error) {
    if (!(
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "EEXIST"
    )) {
      throw error;
    }
    if (!(await sameFileContents(source, destination))) {
      throw new Error(
        "Artifact migration destination conflicts: " + destination,
      );
    }
  }
  await unlink(source);
}

async function moveStagingTreeWithoutOverwrite(
  source: string,
  destination: string,
): Promise<void> {
  const sourceStat = await statIfPresent(source);
  if (!sourceStat) return;
  if (!sourceStat.isDirectory()) {
    throw new Error(
      "Legacy Artifact staging path is not a directory: " + source,
    );
  }
  const destinationStat = await statIfPresent(destination);
  if (destinationStat && !destinationStat.isDirectory()) {
    throw new Error("Artifact migration destination conflicts: " + destination);
  }
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourceEntry = join(source, entry.name);
    const destinationEntry = join(destination, entry.name);
    if (entry.isDirectory()) {
      await moveStagingTreeWithoutOverwrite(sourceEntry, destinationEntry);
    } else if (entry.isFile()) {
      await moveFileWithoutOverwrite(sourceEntry, destinationEntry);
    } else {
      throw new Error(
        "Legacy Artifact staging entry is not a file or directory: " +
          sourceEntry,
      );
    }
  }
  await rmdir(source);
}

function workerArtifacts(project: PersistedProjectV1): Array<{
  ownerId: string;
  workerId: string;
  workerName: string;
  artifacts: ArtifactDocumentMetadata[];
}> {
  return (project.workers ?? []).map((worker) => ({
    ownerId: worker.ownerId,
    workerId: worker.id,
    workerName: worker.name,
    artifacts: (worker.artifacts ?? []).filter(
      (artifact) =>
        artifact.ownerId === worker.ownerId && artifact.workerId === worker.id,
    ),
  }));
}

async function migrateLegacyRoot(input: {
  project: PersistedProjectV1;
  legacyRoot: string;
  ownerRoot: (projectId: string, ownerId: string) => string;
}): Promise<void> {
  const { project, legacyRoot, ownerRoot } = input;
  const rootStat = await statIfPresent(legacyRoot);
  if (!rootStat) return;
  if (!rootStat.isDirectory()) {
    await rm(legacyRoot, { recursive: true, force: true });
    return;
  }

  for (const worker of workerArtifacts(project)) {
    const base = ownerRoot(project.id, worker.ownerId);
    await moveStagingTreeWithoutOverwrite(
      join(legacyRoot, "staging", safeSegment(worker.workerId, "Worker ID")),
      join(
        base,
        "artifacts",
        "staging",
        safeSegment(worker.workerId, "Worker ID"),
      ),
    );
    for (const artifact of worker.artifacts) {
      const fileName = safeSegment(
        artifact.sourceFileName,
        "Artifact filename",
      );
      await moveFileWithoutOverwrite(
        join(
          legacyRoot,
          "submitted",
          safeSegment(worker.workerId, "Worker ID"),
          fileName,
        ),
        join(
          base,
          "artifacts",
          "submitted",
          safeSegment(worker.workerId, "Worker ID"),
          fileName,
        ),
      );
    }
  }

  for (const archive of project.artifactArchives ?? []) {
    const base = ownerRoot(project.id, archive.ownerId);
    const ownerId = safeSegment(archive.ownerId, "Owner ID");
    const workerName = safeSegment(archive.workerName, "Worker name");
    safeSegment(archive.sourceFileName, "Artifact filename");
    const fileName = safeSegment(
      archiveFileName(
        safeSegment(archive.documentName, "Artifact document name"),
        archive.archivedAt,
      ),
      "Artifact filename",
    );
    await moveFileWithoutOverwrite(
      join(legacyRoot, "archive", ownerId, workerName, fileName),
      join(base, "artifacts", "archive", ownerId, workerName, fileName),
    );
  }

  await rm(legacyRoot, { recursive: true, force: true });
}

async function removeUnmappedAppDataArtifacts(
  projects: readonly PersistedProjectV1[],
  dataRoot: string,
): Promise<void> {
  const projectsRoot = join(dataRoot, "projects");
  let entries: Dirent[];
  try {
    entries = await readdir(projectsRoot, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  const mappedProjectIds = new Set(projects.map((project) => project.id));
  for (const entry of entries) {
    if (!entry.isDirectory() || mappedProjectIds.has(entry.name)) continue;
    await rm(join(projectsRoot, entry.name, "artifacts"), {
      recursive: true,
      force: true,
    });
  }
}

export async function migrateLegacyArtifacts(
  projects: readonly PersistedProjectV1[],
  dataRoot: string,
  ownerRoot: (projectId: string, ownerId: string) => string,
): Promise<void> {
  for (const project of projects) {
    const legacyRoots = [
      join(dataRoot, "projects", project.id, "artifacts"),
      join(project.repoRoot, ".ownerflow", "artifacts"),
    ];
    for (const legacyRoot of new Set(
      legacyRoots.map((path) => resolve(path)),
    )) {
      await migrateLegacyRoot({ project, legacyRoot, ownerRoot });
    }
  }
  await removeUnmappedAppDataArtifacts(projects, dataRoot);
}
