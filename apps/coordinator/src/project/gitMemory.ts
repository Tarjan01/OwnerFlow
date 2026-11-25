import type {
  GitCheckoutStatus,
  MemoryNode,
  OwnerSyncResult,
  Project,
  ProjectMemoryDocumentResponse,
} from "@ownerflow/shared";
import {
  formatGitError,
  readGitCheckoutStatus,
  syncOwnerToSource as syncOwnerToSourceGit,
} from "../git/repository";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import {
  discoverProjectMemory,
  MemoryDocumentUnavailableError,
  ProjectMemoryOperations,
  readProjectMemoryDocument,
  type MemoryDocumentSource,
} from "../memory/store";
import type { ProjectOperationHandle } from "./lifecycle";

export interface OwnerSyncSnapshot {
  readonly projectId: string;
  readonly ownerId: string;
  readonly threadId: string;
  readonly repoRoot: string;
  readonly gitCommonDir: string;
  readonly defaultBranch?: string;
  readonly ownerWorktreePath: string;
  readonly ownerBranch: string;
}

export type OwnerSyncReadiness =
  { ready: true } | { ready: false; message: string };

export interface ProjectGitMemoryControllerHost {
  listProjects(): readonly Project[];
  getProject(projectId: string): Project | undefined;

  applyProjectMemorySnapshot(
    projectId: string,
    nodes: MemoryNode[],
    forceEmit: boolean,
  ): Project | undefined;
  applyProjectGitSnapshot(
    projectId: string,
    gitStatus: GitCheckoutStatus,
    agentWorktreeStatuses: ReadonlyMap<string, GitCheckoutStatus>,
    retainedWorktreeStatuses: readonly (GitCheckoutStatus | undefined)[],
  ): Project | undefined;

  getOwnerSyncReadiness(projectId: string, ownerId: string): OwnerSyncReadiness;
  getOwnerSyncSnapshot(
    projectId: string,
    ownerId: string,
  ): OwnerSyncSnapshot | undefined;

  assertRuntimeAcceptingRequests(): void;
  assertProjectLifecycleAllowsMutation(projectId: string): void;
  acquireProjectSourceMutation(projectId: string): Promise<() => void>;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(handle: ProjectOperationHandle): void;
  hasOtherProjectOperations(
    projectId: string,
    ignored?: ProjectOperationHandle,
  ): boolean;

  recordOwnerSyncTimelineResult(
    projectId: string,
    ownerId: string,
    result: OwnerSyncResult,
  ): void;
  log(record: CoordinatorLogRecord): Promise<void>;
}

export class ProjectGitMemoryController {
  private readonly memoryDocumentsByProjectId = new Map<
    string,
    Map<string, MemoryDocumentSource>
  >();
  private readonly memoryOperationsByProjectId = new Map<
    string,
    ProjectMemoryOperations
  >();

  constructor(private readonly host: ProjectGitMemoryControllerHost) {}

  async refreshGitStatuses(): Promise<void> {
    for (const project of this.host.listProjects()) {
      await this.refreshProjectMemory(project.id);
      await this.refreshProjectGitStatus(project.id);
    }
  }

  async refreshProjectMemory(
    projectId: string,
    forceEmit = false,
  ): Promise<Project | undefined> {
    const project = this.host.getProject(projectId);
    if (!project) {
      return undefined;
    }

    const discovery = await discoverProjectMemory(project.repoPath);
    this.memoryDocumentsByProjectId.set(projectId, discovery.documents);
    return this.host.applyProjectMemorySnapshot(
      projectId,
      discovery.nodes,
      forceEmit,
    );
  }

  async refreshProjectGitStatus(
    projectId: string,
  ): Promise<Project | undefined> {
    const project = this.host.getProject(projectId);
    if (!project) {
      return undefined;
    }

    const [gitStatus, ...worktreeStatuses] = await Promise.all([
      readGitCheckoutStatus(project.repoPath),
      ...project.agents.map((agent) =>
        agent.worktreePath
          ? readGitCheckoutStatus(agent.worktreePath)
          : Promise.resolve<GitCheckoutStatus | undefined>(undefined),
      ),
    ]);
    const retainedStatuses = await Promise.all(
      (project.retainedWorktrees ?? []).map((worktree) =>
        readGitCheckoutStatus(worktree.worktreePath),
      ),
    );
    const nextWorktreeStatuses = new Map<string, GitCheckoutStatus>();
    project.agents.forEach((agent, index) => {
      const status = worktreeStatuses[index];
      if (status) {
        nextWorktreeStatuses.set(agent.id, status);
      }
    });

    return this.host.applyProjectGitSnapshot(
      projectId,
      gitStatus,
      nextWorktreeStatuses,
      retainedStatuses,
    );
  }

  async readProjectMemoryDocument(
    projectId: string,
    documentId: string,
  ): Promise<ProjectMemoryDocumentResponse> {
    const project = this.host.getProject(projectId);
    if (!project) {
      throw new MemoryDocumentUnavailableError();
    }

    let documents = this.memoryDocumentsByProjectId.get(projectId);
    let source = documents?.get(documentId);
    if (!source) {
      await this.refreshProjectMemory(projectId);
      documents = this.memoryDocumentsByProjectId.get(projectId);
      source = documents?.get(documentId);
    }
    if (!source) {
      throw new MemoryDocumentUnavailableError();
    }

    return readProjectMemoryDocument(project.repoPath, source);
  }

  getMemoryOperations(projectId: string): ProjectMemoryOperations {
    const existing = this.memoryOperationsByProjectId.get(projectId);
    if (existing) {
      return existing;
    }
    const project = this.host.getProject(projectId);
    if (!project) {
      throw new MemoryDocumentUnavailableError();
    }
    const operations = new ProjectMemoryOperations(
      project.repoPath,
      async () => {
        const refreshed = await this.refreshProjectMemory(projectId, true);
        if (!refreshed) {
          throw new Error("Project is no longer available");
        }
      },
    );
    this.memoryOperationsByProjectId.set(projectId, operations);
    return operations;
  }

  clearMemoryOperations(): void {
    this.memoryOperationsByProjectId.clear();
  }

  async syncOwnerToSource(
    projectId: string,
    ownerId: string,
  ): Promise<OwnerSyncResult> {
    const blocked = (message: string): OwnerSyncResult => ({
      status: "blocked",
      operation: "sync_owner_to_source",
      message,
    });

    this.host.assertRuntimeAcceptingRequests();
    const readiness = this.host.getOwnerSyncReadiness(projectId, ownerId);
    if (!readiness.ready) {
      const snapshot = this.host.getOwnerSyncSnapshot(projectId, ownerId);
      return this.finalizeOwnerSyncResult(snapshot, blocked(readiness.message));
    }
    const releaseSourceMutation =
      await this.host.acquireProjectSourceMutation(projectId);
    try {
      if (this.host.hasOtherProjectOperations(projectId)) {
        const snapshot = this.host.getOwnerSyncSnapshot(projectId, ownerId);
        return await this.finalizeOwnerSyncResult(
          snapshot,
          blocked("Project operation is already in progress"),
        );
      }
      const projectOperation = this.host.beginProjectOperation(projectId);
      let snapshot: OwnerSyncSnapshot | undefined;
      let result: OwnerSyncResult;
      try {
        this.host.assertProjectLifecycleAllowsMutation(projectId);
        snapshot = this.host.getOwnerSyncSnapshot(projectId, ownerId);
        if (!snapshot) {
          throw new Error("Owner is no longer available");
        }
        if (!snapshot.defaultBranch) {
          throw new Error(
            "Project default branch is not initialized; reopen the project before syncing",
          );
        }
        result = await syncOwnerToSourceGit({
          repoRoot: snapshot.repoRoot,
          gitCommonDir: snapshot.gitCommonDir,
          defaultBranch: snapshot.defaultBranch,
          ownerWorktreePath: snapshot.ownerWorktreePath,
          ownerBranch: snapshot.ownerBranch,
        });
      } catch (error) {
        result = {
          status: "failed",
          operation: "sync_owner_to_source",
          message: formatGitError(error, "Owner synchronization failed"),
        };
      }

      try {
        return await this.finalizeOwnerSyncResult(snapshot, result);
      } finally {
        this.host.finishProjectOperation(projectOperation);
      }
    } finally {
      releaseSourceMutation();
    }
  }

  private async finalizeOwnerSyncResult(
    snapshot: OwnerSyncSnapshot | undefined,
    initialResult: OwnerSyncResult,
  ): Promise<OwnerSyncResult> {
    if (!snapshot) {
      return initialResult;
    }

    let result = initialResult;
    try {
      await this.refreshProjectGitStatus(snapshot.projectId);
    } catch {
      result = {
        ...result,
        status: "failed",
        message: "Git status refresh failed after Owner synchronization",
      };
    }

    await this.host.log({
      severity: result.status === "succeeded" ? "info" : "warn",
      component: "runtime",
      event: "mcp.owner.sync",
      projectId: snapshot.projectId,
      ownerId: snapshot.ownerId,
      threadId: snapshot.threadId,
      operation: "sync_owner_to_source",
      actorKind: "owner",
      actorId: snapshot.ownerId,
      outcome: result.status,
      ...(result.sourceBranch ? { sourceBranch: result.sourceBranch } : {}),
      ...(result.ownerBranch ? { ownerBranch: result.ownerBranch } : {}),
      ...(result.sourceHeadBefore !== undefined
        ? { sourceHeadBefore: result.sourceHeadBefore }
        : {}),
      ...(result.sourceHeadAfter !== undefined
        ? { sourceHeadAfter: result.sourceHeadAfter }
        : {}),
      ...(result.ownerHead !== undefined
        ? { ownerHead: result.ownerHead }
        : {}),
      ...(result.memoryCommit ? { memoryCommit: result.memoryCommit } : {}),
      ...(result.changedPaths ? { changedPaths: result.changedPaths } : {}),
      ...(result.conflicts ? { conflicts: result.conflicts } : {}),
      detail: JSON.stringify(result).slice(0, 2000),
    });
    this.host.recordOwnerSyncTimelineResult(
      snapshot.projectId,
      snapshot.ownerId,
      result,
    );
    return result;
  }
}
