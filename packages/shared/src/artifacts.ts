export const WORKER_ARTIFACT_MAX_BYTES = 8192;

export type ArtifactStorageMode = "app-data" | "project-local";

export interface ArtifactStorageConfig {
  mode: ArtifactStorageMode;
  lockedAt?: string;
}

export interface ArtifactDocumentMetadata {
  ownerId: string;
  workerId: string;
  workerName: string;
  documentName: string;
  sourceFileName: string;
  byteSize: number;
  submittedAt: string;
  submittedTurnId?: string;
}

export interface ArtifactArchiveMetadata {
  ownerId: string;
  workerName: string;
  documentName: string;
  archiveReference: string;
  sourceFileName: string;
  byteSize: number;
  submittedAt: string;
  submittedTurnId?: string;
  archivedAt: string;
}

export interface ArtifactDocumentContent {
  reference: string;
  metadata: ArtifactDocumentMetadata | ArtifactArchiveMetadata;
  markdown: string;
}

export function workerNameKey(name: string): string {
  return name.trim();
}

export function workerNameReference(
  workerName: string,
  documentName: string,
): string {
  return workerNameKey(workerName) + "/" + documentName.trim();
}
