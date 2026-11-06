import type {
  ArtifactStorageConfig,
  PersistedProjectV1,
} from "@ownerflow/shared";

const DEFAULT_ARTIFACT_STORAGE_MODE = "app-data" as const;

export function artifactStorageConfigForProject(
  project: Pick<PersistedProjectV1, "artifactStorage" | "workers">,
): ArtifactStorageConfig {
  if (project.artifactStorage) {
    return { ...project.artifactStorage };
  }

  if ((project.workers ?? []).length === 0) {
    return { mode: DEFAULT_ARTIFACT_STORAGE_MODE };
  }

  const firstWorkerCreatedAt = [...(project.workers ?? [])]
    .map((worker) => worker.createdAt)
    .sort()[0];

  return {
    mode: DEFAULT_ARTIFACT_STORAGE_MODE,
    ...(firstWorkerCreatedAt ? { lockedAt: firstWorkerCreatedAt } : {}),
  };
}

export function lockArtifactStorage(
  project: PersistedProjectV1,
  lockedAt: string,
): ArtifactStorageConfig {
  const current = artifactStorageConfigForProject(project);
  return {
    mode: current.mode,
    lockedAt: current.lockedAt ?? lockedAt,
  };
}
