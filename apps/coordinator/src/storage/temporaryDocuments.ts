import { lstat, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getOwnerFlowDataDir } from "./persistence";

function requireSafeSegment(value: string, label: string): string {
  if (!value || value === "." || value === ".." || /[\\/\0]/.test(value)) {
    throw new Error(label + " is not a safe path segment");
  }
  return value;
}

export class TemporaryDocumentStore {
  private readonly dataRoot: string;

  constructor(dataRoot = getOwnerFlowDataDir()) {
    this.dataRoot = resolve(dataRoot);
  }

  ownerRoot(projectId: string, ownerId: string): string {
    return join(
      this.dataRoot,
      "projects",
      requireSafeSegment(projectId, "Project ID"),
      "temporary-documents",
      "owners",
      requireSafeSegment(ownerId, "Owner ID"),
    );
  }

  ownerDirectory(projectId: string, ownerId: string): string {
    return join(this.ownerRoot(projectId, ownerId), "owner");
  }

  workerDirectory(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): string {
    return join(
      this.ownerRoot(projectId, ownerId),
      "workers",
      requireSafeSegment(workerId, "Worker ID"),
    );
  }

  async prepareOwnerDirectory(
    projectId: string,
    ownerId: string,
  ): Promise<string> {
    const directory = this.ownerDirectory(projectId, ownerId);
    await this.ensureDirectory(directory);
    return directory;
  }

  async prepareWorkerDirectory(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<string> {
    const directory = this.workerDirectory(projectId, ownerId, workerId);
    await this.ensureDirectory(directory);
    return directory;
  }

  removeWorkerDirectory(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<void> {
    return rm(this.workerDirectory(projectId, ownerId, workerId), {
      recursive: true,
      force: true,
    });
  }

  removeOwnerRoot(projectId: string, ownerId: string): Promise<void> {
    return rm(this.ownerRoot(projectId, ownerId), {
      recursive: true,
      force: true,
    });
  }

  private async ensureDirectory(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true });
    const stats = await lstat(directory);
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error("Temporary document path is not a directory");
    }
  }
}
