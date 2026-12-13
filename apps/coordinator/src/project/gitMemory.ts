import type {
  GitCheckoutStatus,
  MemoryNode,
  Project,
  ProjectMemoryDocumentResponse,
} from "@ownerflow/shared";
import {
  assertProjectMemoryWriteTarget,
  commitProjectMemoryChanges,
  formatGitError,
  GitError,
  inspectManagedWorktree,
  readGitCheckoutStatus,
  readProjectSourceCheckoutStatus,
} from "../git/repository";
import {
  discoverProjectMemory,
  MemoryDocumentUnavailableError,
  ProjectMemoryOperations,
  readProjectMemoryDocument,
  type MemoryOperation,
  type MemoryOperationResult,
  type MemoryDocumentSource,
} from "../memory/store";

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
}

function projectGitFailureMessage(error: unknown, fallback: string): string {
  if (error instanceof GitError) {
    if (!error.stderr.trim()) return error.message;
    const formatted = formatGitError(error, fallback);
    return formatted === fallback ? error.stderr.trim() : formatted;
  }
  return error instanceof Error ? error.message : String(error);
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
      project.gitCommonDir
        ? readProjectSourceCheckoutStatus(
            project.repoPath,
            project.gitCommonDir,
          )
        : readGitCheckoutStatus(project.repoPath),
      ...project.agents.map((agent) =>
        agent.worktreePath
          ? agent.worktreeOrigin === "source"
            ? readProjectSourceCheckoutStatus(
                project.repoPath,
                project.gitCommonDir ?? "",
                agent.worktreePath,
              )
            : readGitCheckoutStatus(agent.worktreePath)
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

  async getOwnerDeletionWorktreeStatus(
    ownerId: string,
  ): Promise<GitCheckoutStatus> {
    const project = this.host
      .listProjects()
      .find((candidate) =>
        candidate.agents.some(
          (agent) => agent.id === ownerId && agent.kind === "owner",
        ),
      );
    const owner = project?.agents.find(
      (agent) => agent.id === ownerId && agent.kind === "owner",
    );
    if (!project || !owner?.worktreePath || !project.gitCommonDir) {
      throw new Error("Owner worktree is unavailable for deletion");
    }

    if (owner.worktreeOrigin === "source") {
      return readProjectSourceCheckoutStatus(
        project.repoPath,
        project.gitCommonDir,
        owner.worktreePath,
      );
    }

    const status = await readGitCheckoutStatus(owner.worktreePath);
    if (status.availability === "missing") {
      return status;
    }

    const inspection = await inspectManagedWorktree(
      project.repoPath,
      project.gitCommonDir,
      owner.worktreePath,
      true,
    );
    return {
      path: inspection.repoPath,
      availability: "available",
      branch: inspection.currentBranch,
      currentHead: inspection.currentHead,
      shortHead: inspection.shortHead,
      clean: inspection.clean,
      changedPaths: inspection.dirtyPaths,
    };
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

  async createMemory(
    projectId: string,
    path: unknown,
    markdown: unknown,
  ): Promise<MemoryOperationResult> {
    return this.runMemoryWrite(projectId, "create", path, () =>
      this.getMemoryOperations(projectId).create(path, markdown),
    );
  }

  async updateMemory(
    projectId: string,
    path: unknown,
    expectedMarkdown: unknown,
    markdown: unknown,
  ): Promise<MemoryOperationResult> {
    return this.runMemoryWrite(projectId, "update", path, () =>
      this.getMemoryOperations(projectId).update(
        path,
        expectedMarkdown,
        markdown,
      ),
    );
  }

  async deleteMemory(
    projectId: string,
    path: unknown,
    expectedMarkdown: unknown,
  ): Promise<MemoryOperationResult> {
    return this.runMemoryWrite(projectId, "delete", path, () =>
      this.getMemoryOperations(projectId).delete(path, expectedMarkdown),
    );
  }

  async commitMemory(projectId: string): Promise<MemoryOperationResult> {
    const project = this.host.getProject(projectId);
    if (!project) {
      return {
        status: "failed",
        operation: "commit",
        message: "Project is no longer available",
      };
    }
    if (!project.defaultBranch) {
      return {
        status: "failed",
        operation: "commit",
        message:
          "Project default branch is not initialized; reopen the project before committing Memory",
      };
    }
    if (!project.gitCommonDir) {
      return {
        status: "failed",
        operation: "commit",
        message: "Project Git metadata is unavailable; reopen the project",
      };
    }

    const options = {
      repoRoot: project.repoPath,
      gitCommonDir: project.gitCommonDir,
      defaultBranch: project.defaultBranch,
    };
    let commitHash: string | undefined;
    try {
      commitHash = await commitProjectMemoryChanges(options);
    } catch (error) {
      await this.refreshProjectGitStatus(projectId).catch(() => undefined);
      return {
        status: "failed",
        operation: "commit",
        message: projectGitFailureMessage(
          error,
          "Project Memory commit failed",
        ),
      };
    }

    try {
      await this.refreshProjectGitStatus(projectId);
    } catch (error) {
      return {
        status: "failed",
        operation: "commit",
        ...(commitHash ? { commitHash } : {}),
        message:
          (commitHash
            ? "Project Memory was committed as " + commitHash
            : "No Project Memory changes needed committing") +
          ", but Git status refresh failed: " +
          projectGitFailureMessage(error, "Git status refresh failed"),
      };
    }

    return commitHash
      ? {
          status: "succeeded",
          operation: "commit",
          commitHash,
          message:
            "Project Memory changes committed to " +
            project.defaultBranch +
            " as " +
            commitHash,
        }
      : {
          status: "succeeded",
          operation: "commit",
          message: "No pending FlowMemory changes to commit",
        };
  }

  private async runMemoryWrite(
    projectId: string,
    operation: Exclude<MemoryOperation, "list" | "read" | "commit">,
    path: unknown,
    mutate: () => Promise<MemoryOperationResult>,
  ): Promise<MemoryOperationResult> {
    const project = this.host.getProject(projectId);
    const resultPath = typeof path === "string" ? path : undefined;
    const failed = (message: string): MemoryOperationResult => ({
      status: "failed",
      operation,
      ...(resultPath ? { path: resultPath } : {}),
      message,
    });
    if (!project) {
      return failed("Project is no longer available");
    }
    if (!project.defaultBranch) {
      return failed(
        "Project default branch is not initialized; reopen the project before writing Memory",
      );
    }
    if (!project.gitCommonDir) {
      return failed("Project Git metadata is unavailable; reopen the project");
    }

    const commitOptions = {
      repoRoot: project.repoPath,
      gitCommonDir: project.gitCommonDir,
      defaultBranch: project.defaultBranch,
    };
    try {
      await assertProjectMemoryWriteTarget(commitOptions);
    } catch (error) {
      return failed(
        error instanceof GitError && !error.stderr
          ? error.message
          : formatGitError(error, "Project Memory write target is unavailable"),
      );
    }

    const result = await mutate();
    if (result.status !== "succeeded") {
      return result;
    }

    try {
      await this.refreshProjectGitStatus(projectId);
    } catch (error) {
      return {
        ...result,
        status: "failed",
        message:
          "Project Memory " +
          operation +
          " was written, but Git status refresh failed: " +
          projectGitFailureMessage(error, "Git status refresh failed"),
      };
    }

    return result;
  }
}
