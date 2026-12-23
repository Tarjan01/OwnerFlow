import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import {
  isProjectDevelopmentStage,
  type PersistedStateV1,
} from "@ownerflow/shared";

export function getOwnerFlowDataDir(): string {
  if (process.env.OWNERFLOW_DATA_DIR?.trim()) {
    return process.env.OWNERFLOW_DATA_DIR.trim();
  }
  const name =
    process.env.OWNERFLOW_RUNTIME === "native"
      ? "OwnerFlowNative"
      : "OwnerFlow";

  if (process.platform === "win32") {
    return join(process.env.LOCALAPPDATA ?? homedir(), name);
  }

  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", name);
  }

  return join(
    process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"),
    name,
  );
}

export function getStateFilePath(): string {
  return join(getOwnerFlowDataDir(), "state.json");
}

export function getOwnerFlowResearchRepositoriesDir(): string {
  return join(getOwnerFlowDataDir(), "cloned_repositories");
}

export async function ensureOwnerFlowResearchRepositoriesDir(): Promise<string> {
  const directory = getOwnerFlowResearchRepositoriesDir();
  await mkdir(directory, { recursive: true });
  return directory;
}

export function createEmptyPersistedState(): PersistedStateV1 {
  return {
    version: 1,
    projects: [],
    temporarySessions: [],
  };
}

export async function readPersistedState(): Promise<PersistedStateV1> {
  const filePath = getStateFilePath();

  try {
    const contents = await readFile(filePath, "utf8");
    const parsed = JSON.parse(contents) as PersistedStateV1;

    if (parsed.version !== 1 || !Array.isArray(parsed.projects)) {
      return createEmptyPersistedState();
    }

    let hadLegacyArtifactStorage = false;
    const projects = parsed.projects.map((project) => {
      const legacyProject = project as PersistedStateV1["projects"][number] & {
        artifactStorage?: unknown;
      };
      if (
        Object.prototype.hasOwnProperty.call(legacyProject, "artifactStorage")
      ) {
        hadLegacyArtifactStorage = true;
        const cleanProject = { ...legacyProject };
        delete cleanProject.artifactStorage;
        return cleanProject;
      }
      return project;
    });
    const state = hadLegacyArtifactStorage ? { ...parsed, projects } : parsed;

    for (const project of state.projects) {
      if (
        project.developmentStage !== undefined &&
        project.developmentStage !== null &&
        !isProjectDevelopmentStage(project.developmentStage)
      ) {
        throw new Error(
          "Persisted Project developmentStage must be mvp, mmp, mlp, null, or absent",
        );
      }
      for (const worker of project.workers ?? []) {
        for (const field of [
          "modelContextWindow",
          "modelAutoCompactTokenLimit",
        ] as const) {
          const value = worker[field];
          if (
            value !== undefined &&
            (typeof value !== "number" || !Number.isInteger(value) || value < 1)
          ) {
            throw new Error(
              "Persisted Worker " + field + " must be a positive integer",
            );
          }
        }
      }
    }

    if (hadLegacyArtifactStorage) {
      await writePersistedState(state);
    }

    return state;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT"
    ) {
      return createEmptyPersistedState();
    }

    throw error;
  }
}

export async function writePersistedState(
  state: PersistedStateV1,
): Promise<void> {
  const filePath = getStateFilePath();
  const directory = dirname(filePath);
  const tempFile = join(directory, ".state-" + randomUUID() + ".json");

  await mkdir(directory, { recursive: true });
  await writeFile(tempFile, JSON.stringify(state, null, 2), "utf8");
  await rename(tempFile, filePath);
}
