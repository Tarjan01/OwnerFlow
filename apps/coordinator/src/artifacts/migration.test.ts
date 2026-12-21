import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ArtifactArchiveMetadata,
  PersistedProjectV1,
} from "@ownerflow/shared";
import { ArtifactStore } from "./store";
import { migrateLegacyArtifacts } from "./migration";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join("/tmp", "ownerflow-artifact-migration-"));
  roots.push(root);
  return root;
}

function project(root: string): PersistedProjectV1 {
  const ownerId = "owner-1";
  const workerId = "worker-1";
  const artifact = {
    ownerId,
    workerId,
    workerName: "Alice",
    documentName: "report",
    sourceFileName: "report.md",
    byteSize: 9,
    submittedAt: "2026-10-27T10:00:00.000Z",
  };
  const archive: ArtifactArchiveMetadata = {
    ownerId,
    workerName: "Alice",
    documentName: "older",
    archiveReference: "Alice/older_261027100001",
    sourceFileName: "older.md",
    byteSize: 7,
    submittedAt: "2026-10-26T10:00:00.000Z",
    archivedAt: "2026-10-27T10:00:01.000Z",
  };
  return {
    id: "project-1",
    name: "Project",
    repoRoot: join(root, "repo"),
    gitCommonDir: join(root, "repo", ".git"),
    importedAt: "2026-10-26T10:00:00.000Z",
    trust: "trusted",
    owners: [
      {
        id: ownerId,
        clientCreateOwnerId: "create-owner-1",
        name: "Owner",
        prompt: "Prompt",
        branch: "owner/owner-1",
        worktreePath: join(root, "worktree"),
        threadId: "thread-owner-1",
      },
    ],
    workers: [
      {
        id: workerId,
        clientCreateWorkerId: "create-1",
        ownerId,
        name: "Alice",
        task: "Task",
        prompt: "Prompt",
        presetId: "implementation-worker",
        model: "model",
        threadId: "thread-1",
        workspaceAccess: "workspace-write",
        createdAt: "2026-10-26T10:00:00.000Z",
        artifacts: [artifact],
      },
    ],
    artifactArchives: [archive],
  };
}

describe("legacy Artifact migration", () => {
  it("migrates staging, submitted, and archived files from both old roots and removes orphans", async () => {
    const root = await createRoot();
    const dataRoot = join(root, "data");
    const savedProject = project(root);
    const appDataRoot = join(
      dataRoot,
      "projects",
      savedProject.id,
      "artifacts",
    );
    const projectLocalRoot = join(
      savedProject.repoRoot,
      ".ownerflow",
      "artifacts",
    );
    const unmappedAppDataRoot = join(
      dataRoot,
      "projects",
      "removed-project",
      "artifacts",
    );
    const ownerRoot = join(
      dataRoot,
      "projects",
      savedProject.id,
      "temporary-documents",
      "owners",
      "owner-1",
    );
    const stagingPath = join(appDataRoot, "staging", "worker-1", "draft.md");
    const submittedPath = join(
      appDataRoot,
      "submitted",
      "worker-1",
      "report.md",
    );
    const archivePath = join(
      projectLocalRoot,
      "archive",
      "owner-1",
      "Alice",
      "older_261027100001.md",
    );
    await Promise.all(
      [stagingPath, submittedPath, archivePath].map((path) =>
        mkdir(join(path, ".."), { recursive: true }),
      ),
    );
    await writeFile(stagingPath, "Draft");
    await writeFile(submittedPath, "Submitted");
    await writeFile(archivePath, "Archive");
    await Promise.all([
      mkdir(join(appDataRoot, "staging", "orphan"), { recursive: true }),
      mkdir(join(appDataRoot, "submitted", "orphan"), { recursive: true }),
      mkdir(join(projectLocalRoot, "archive", "orphan"), { recursive: true }),
      mkdir(join(unmappedAppDataRoot, "submitted", "worker-orphan"), {
        recursive: true,
      }),
    ]);
    await Promise.all([
      writeFile(join(appDataRoot, "staging", "orphan", "draft.md"), "orphan"),
      writeFile(
        join(appDataRoot, "submitted", "orphan", "report.md"),
        "orphan",
      ),
      writeFile(
        join(projectLocalRoot, "archive", "orphan", "old.md"),
        "orphan",
      ),
      writeFile(
        join(unmappedAppDataRoot, "submitted", "worker-orphan", "old.md"),
        "orphan",
      ),
    ]);

    const ownerRootFor = (projectId: string, ownerId: string) =>
      join(
        dataRoot,
        "projects",
        projectId,
        "temporary-documents",
        "owners",
        ownerId,
      );
    await migrateLegacyArtifacts([savedProject], dataRoot, ownerRootFor);
    await migrateLegacyArtifacts([savedProject], dataRoot, ownerRootFor);

    await expect(
      readFile(
        join(ownerRoot, "artifacts", "staging", "worker-1", "draft.md"),
        "utf8",
      ),
    ).resolves.toBe("Draft");
    await expect(
      readFile(
        join(ownerRoot, "artifacts", "submitted", "worker-1", "report.md"),
        "utf8",
      ),
    ).resolves.toBe("Submitted");
    await expect(
      readFile(
        join(
          ownerRoot,
          "artifacts",
          "archive",
          "owner-1",
          "Alice",
          "older_261027100001.md",
        ),
        "utf8",
      ),
    ).resolves.toBe("Archive");
    const archiveStore = new ArtifactStore();
    const archiveScope = {
      ownerRoot,
      ownerId: "owner-1",
      workerName: "Alice",
    };
    const archives = await archiveStore.listArchived(archiveScope, [
      savedProject.artifactArchives![0]!,
    ]);
    expect(archives[0]?.metadata.sourceFileName).toBe("older.md");
    await expect(
      archiveStore.readArchived(
        archiveScope,
        (archives[0]!.metadata as ArtifactArchiveMetadata).archiveReference,
        archives[0]!.metadata as ArtifactArchiveMetadata,
      ),
    ).resolves.toMatchObject({ markdown: "Archive" });
    await expect(access(appDataRoot)).rejects.toThrow();
    await expect(access(projectLocalRoot)).rejects.toThrow();
    await expect(access(unmappedAppDataRoot)).rejects.toThrow();
  });

  it("preserves destination conflicts and treats a missing source as already migrated", async () => {
    const root = await createRoot();
    const dataRoot = join(root, "data");
    const savedProject = project(root);
    const ownerRoot = join(
      dataRoot,
      "projects",
      savedProject.id,
      "temporary-documents",
      "owners",
      "owner-1",
    );
    const legacyRoot = join(dataRoot, "projects", savedProject.id, "artifacts");
    const source = join(legacyRoot, "submitted", "worker-1", "report.md");
    const destination = join(
      ownerRoot,
      "artifacts",
      "submitted",
      "worker-1",
      "report.md",
    );
    await mkdir(join(source, ".."), { recursive: true });
    await mkdir(join(destination, ".."), { recursive: true });
    await writeFile(source, "different");
    await writeFile(destination, "original");
    const ownerRootFor = (projectId: string, ownerId: string) =>
      join(
        dataRoot,
        "projects",
        projectId,
        "temporary-documents",
        "owners",
        ownerId,
      );

    await expect(
      migrateLegacyArtifacts([savedProject], dataRoot, ownerRootFor),
    ).rejects.toThrow("Artifact migration destination conflicts");
    await expect(readFile(destination, "utf8")).resolves.toBe("original");
    await expect(readFile(source, "utf8")).resolves.toBe("different");

    await rm(source);
    await migrateLegacyArtifacts([savedProject], dataRoot, ownerRootFor);
    await expect(readFile(destination, "utf8")).resolves.toBe("original");
    await expect(access(legacyRoot)).rejects.toThrow();
  });
});
