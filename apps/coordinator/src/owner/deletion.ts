import type {
  Agent,
  DeleteOwnerRequest,
  DeleteOwnerResponse,
  GitCheckoutStatus,
  PersistedOwnerDeletionV1,
  PersistedOwnerV1,
  PersistedRetainedWorktreeV1,
  PersistedWorkerV1,
  Project,
  RepositoryInspectionResponse,
} from "@ownerflow/shared";
import { AppServerRequestError } from "../app-server/client";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type { ProjectOperationHandle } from "../project/lifecycle";
import { GitError } from "../git/repository";
import { sameDeleteOwnerRequest } from "../support/identity";

export interface OwnerDeletionDeferredPromise<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

interface OwnerDeletionSnapshot {
  projectId: string;
  persistedOwner: Pick<
    PersistedOwnerV1,
    "threadId" | "worktreePath" | "worktreeOrigin"
  >;
  repoRoot: string;
  gitCommonDir: string;
  childWorkers: Array<Pick<PersistedWorkerV1, "id" | "ownerId" | "threadId">>;
  retainedWorktree: PersistedRetainedWorktreeV1;
}

interface OwnerDeletionGitRoots {
  repoRoot: string;
  gitCommonDir: string;
}

export interface OwnerDeletionAppServerLease {
  deleteThread(threadId: string): Promise<void>;
}

export interface OwnerDeletionControllerHost {
  getOwnerSnapshot(
    ownerId: string,
  ): { project: Project; owner: Agent } | undefined;
  getOwnerDeletionSnapshot(ownerId: string): OwnerDeletionSnapshot | undefined;
  getProject(projectId: string): Project | undefined;
  getOwnerDeletion(
    clientDeleteOwnerId: string,
  ): PersistedOwnerDeletionV1 | undefined;
  getProjectGitRoots(projectId: string): OwnerDeletionGitRoots | undefined;

  assertProjectLifecycleAllowsMutation(projectId: string): void;
  hasPendingActionForOwnerTree(ownerId: string): boolean;
  hasPendingCompactionForOwner(ownerId: string): boolean;
  assertOwnerMutationAvailable(ownerId: string): void;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(operation: ProjectOperationHandle): void;
  createDeferredPromise<T>(): OwnerDeletionDeferredPromise<T>;

  acquireAppServer(): Promise<OwnerDeletionAppServerLease>;
  discardOwnerBindings(projectId: string, ownerId: string): void;
  discardWorkerBindings(projectId: string, workerId: string): void;

  readGitCheckoutStatus(path: string): Promise<GitCheckoutStatus>;
  inspectManagedWorktree(input: {
    repoRoot: string;
    gitCommonDir: string;
    worktreePath: string;
  }): Promise<RepositoryInspectionResponse>;
  removeManagedWorktree(input: {
    repoRoot: string;
    gitCommonDir: string;
    worktreePath: string;
    force: boolean;
  }): Promise<void>;

  persistOwnerDetach(input: {
    projectId: string;
    ownerId: string;
    ownerWorktreePath: string;
    retainedWorktree?: PersistedRetainedWorktreeV1;
    deletion: PersistedOwnerDeletionV1;
  }): Promise<void>;
  removeOwnerTemporaryDocuments(
    projectId: string,
    ownerId: string,
  ): Promise<void>;
  publishOwnerDetach(input: {
    projectId: string;
    ownerId: string;
    retainedWorktree?: PersistedRetainedWorktreeV1;
  }): void;
  removeWorkerRecordsForOwner(projectId: string, ownerId: string): void;
  persistOwnerWorktreeRemoved(input: {
    projectId: string;
    clientDeleteOwnerId: string;
    worktreePath: string;
  }): Promise<void>;
  publishOwnerWorktreeRemoved(projectId: string, worktreePath: string): void;
  persistOwnerDeletionCleanupFailure(input: {
    clientDeleteOwnerId: string;
    message: string;
  }): Promise<void>;

  refreshProjectGitStatus(projectId: string): Promise<void>;
  log(record: CoordinatorLogRecord): Promise<void>;
}

interface PendingOwnerDeletionRecord {
  ownerId: string;
  request: DeleteOwnerRequest;
  promise: Promise<DeleteOwnerResponse>;
}

function isMissingThreadError(error: unknown): boolean {
  const message =
    error instanceof AppServerRequestError
      ? error.info.message
      : error instanceof Error
        ? error.message
        : "";
  return (
    /(?:thread|conversation).*(?:not found|missing|unknown|does not exist|no such)/i.test(
      message,
    ) ||
    /(?:not found|does not exist|no such file|unknown thread)/i.test(message)
  );
}

export class OwnerDeletionController {
  private readonly pendingOwnerDeletionsById = new Map<
    string,
    PendingOwnerDeletionRecord
  >();

  constructor(private readonly host: OwnerDeletionControllerHost) {}

  hasPending(ownerId: string): boolean {
    return Array.from(this.pendingOwnerDeletionsById.values()).some(
      (entry) => entry.ownerId === ownerId,
    );
  }

  async deleteOwner(
    ownerId: string,
    request: DeleteOwnerRequest,
    context: { requestId?: string } = {},
  ): Promise<DeleteOwnerResponse> {
    const pending = this.pendingOwnerDeletionsById.get(
      request.clientDeleteOwnerId,
    );
    if (pending) {
      if (
        pending.ownerId !== ownerId ||
        !sameDeleteOwnerRequest(pending.request, request)
      ) {
        throw new Error(
          "clientDeleteOwnerId conflicts with an in-flight deletion",
        );
      }
      return pending.promise;
    }

    const completed = this.host.getOwnerDeletion(request.clientDeleteOwnerId);
    if (completed) {
      if (
        completed.ownerId !== ownerId ||
        completed.worktreeMode !== request.worktreeMode ||
        completed.confirmRemoval !== Boolean(request.confirmRemoval) ||
        completed.confirmDiscardChanges !==
          Boolean(request.confirmDiscardChanges)
      ) {
        throw new Error(
          "clientDeleteOwnerId conflicts with an existing deletion",
        );
      }
      if (completed.status === "cleanup-failed") {
        this.host.assertProjectLifecycleAllowsMutation(completed.projectId);
        const projectOperation = this.host.beginProjectOperation(
          completed.projectId,
        );
        const retryPromise = this.finishRetainedWorktreeRemoval(
          completed,
          context,
        );
        const trackedRetryPromise = retryPromise.finally(() => {
          this.pendingOwnerDeletionsById.delete(request.clientDeleteOwnerId);
          this.host.finishProjectOperation(projectOperation);
        });
        this.pendingOwnerDeletionsById.set(request.clientDeleteOwnerId, {
          ownerId: completed.ownerId,
          request,
          promise: trackedRetryPromise,
        });
        return trackedRetryPromise;
      }
      return this.buildDeleteOwnerResponse(completed);
    }

    if (!request.clientDeleteOwnerId.trim()) {
      throw new Error("clientDeleteOwnerId must be a non-empty string");
    }
    if (request.worktreeMode !== "keep" && request.worktreeMode !== "remove") {
      throw new Error("worktreeMode must be keep or remove");
    }
    if (request.worktreeMode === "remove" && !request.confirmRemoval) {
      throw new Error(
        "Removing a retained worktree requires explicit confirmation",
      );
    }

    const snapshot = this.host.getOwnerSnapshot(ownerId);
    if (!snapshot) {
      throw new Error("Owner not found");
    }
    const { project, owner } = snapshot;
    this.host.assertProjectLifecycleAllowsMutation(project.id);
    if (
      owner.activeTurnId ||
      owner.status === "Active" ||
      owner.status === "Running" ||
      owner.status === "Action required" ||
      owner.status === "Interrupting"
    ) {
      throw new Error(
        "Interrupt and finish the active Owner operation before deleting the Owner",
      );
    }
    if (this.host.hasPendingActionForOwnerTree(ownerId)) {
      throw new Error(
        "Resolve the pending Action Required before deleting the Owner",
      );
    }
    const activeWorker = project.agents.find(
      (agent) =>
        agent.kind === "worker" &&
        agent.parentOwnerId === ownerId &&
        (agent.activeTurnId !== undefined ||
          agent.status === "Active" ||
          agent.status === "Running" ||
          agent.status === "Action required" ||
          agent.status === "Interrupting"),
    );
    if (activeWorker) {
      throw new Error(
        "Interrupt and finish the active Worker operation before deleting the Owner",
      );
    }
    if (this.host.hasPendingCompactionForOwner(ownerId)) {
      throw new Error(
        "Wait for context compaction to finish before deleting the Owner",
      );
    }
    this.host.assertOwnerMutationAvailable(ownerId);
    if (
      !owner.threadId ||
      !owner.worktreePath ||
      (owner.worktreeOrigin !== "source" && !owner.branch)
    ) {
      throw new Error("Owner lifecycle metadata is incomplete");
    }
    if (
      owner.worktreeOrigin === "source" &&
      request.worktreeMode === "remove"
    ) {
      throw new GitError("The project checkout cannot be removed");
    }

    const deferred = this.host.createDeferredPromise<DeleteOwnerResponse>();
    this.pendingOwnerDeletionsById.set(request.clientDeleteOwnerId, {
      ownerId,
      request,
      promise: deferred.promise,
    });
    const projectOperation = this.host.beginProjectOperation(project.id);
    void this.runOwnerDeletion(ownerId, request, context, deferred)
      .catch((error) => deferred.reject(error))
      .finally(() => {
        this.pendingOwnerDeletionsById.delete(request.clientDeleteOwnerId);
        this.host.finishProjectOperation(projectOperation);
      });
    return deferred.promise;
  }

  private buildDeleteOwnerResponse(
    deletion: PersistedOwnerDeletionV1,
  ): DeleteOwnerResponse {
    const project = this.host.getProject(deletion.projectId);
    if (!project) {
      throw new Error("Project is not available after Owner deletion");
    }

    return {
      accepted: true,
      project,
      ownerId: deletion.ownerId,
      worktreeMode: deletion.worktreeMode,
      worktreeRemoved: deletion.worktreeRemoved,
    };
  }

  private async finishRetainedWorktreeRemoval(
    deletion: PersistedOwnerDeletionV1,
    context: { requestId?: string },
  ): Promise<DeleteOwnerResponse> {
    const gitRoots = this.host.getProjectGitRoots(deletion.projectId);
    if (!gitRoots) {
      throw new Error("Project is not available for worktree cleanup");
    }

    try {
      const status = await this.host.readGitCheckoutStatus(
        deletion.worktree.worktreePath,
      );
      if (status.availability === "unavailable") {
        throw new Error(
          "Managed worktree is unavailable; inspect it before removing it",
        );
      }

      if (status.availability === "available") {
        const inspection = await this.host.inspectManagedWorktree({
          ...gitRoots,
          worktreePath: deletion.worktree.worktreePath,
        });
        if (!inspection.clean && !deletion.confirmDiscardChanges) {
          throw new Error(
            "Dirty worktree removal requires confirmation that uncommitted changes will be discarded",
          );
        }
        await this.host.removeManagedWorktree({
          ...gitRoots,
          worktreePath: deletion.worktree.worktreePath,
          force: !inspection.clean,
        });
      }

      await this.host.persistOwnerWorktreeRemoved({
        projectId: deletion.projectId,
        clientDeleteOwnerId: deletion.clientDeleteOwnerId,
        worktreePath: deletion.worktree.worktreePath,
      });
      this.host.publishOwnerWorktreeRemoved(
        deletion.projectId,
        deletion.worktree.worktreePath,
      );
      await this.host.refreshProjectGitStatus(deletion.projectId);
      const completed =
        this.host.getOwnerDeletion(deletion.clientDeleteOwnerId) ?? deletion;
      return this.buildDeleteOwnerResponse(completed);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Worktree removal failed";
      try {
        await this.host.persistOwnerDeletionCleanupFailure({
          clientDeleteOwnerId: deletion.clientDeleteOwnerId,
          message,
        });
      } catch {
        // The cleanup status is best effort; the original failure remains authoritative.
      }
      await this.host.log({
        severity: "error",
        component: "runtime",
        event: "owner.delete.worktree.failed",
        requestId: context.requestId,
        projectId: deletion.projectId,
        ownerId: deletion.ownerId,
        detail: message,
      });
      throw new Error(message);
    }
  }

  private async runOwnerDeletion(
    ownerId: string,
    request: DeleteOwnerRequest,
    context: { requestId?: string },
    deferred: OwnerDeletionDeferredPromise<DeleteOwnerResponse>,
  ): Promise<void> {
    const snapshot = this.host.getOwnerDeletionSnapshot(ownerId);
    if (!snapshot) {
      throw new Error("Owner is not available for deletion");
    }
    const { projectId, persistedOwner, repoRoot, gitCommonDir, childWorkers } =
      snapshot;
    this.host.assertProjectLifecycleAllowsMutation(projectId);

    if (
      persistedOwner.worktreeOrigin === "source" &&
      request.worktreeMode === "remove"
    ) {
      throw new GitError("The project checkout cannot be removed");
    }

    if (request.worktreeMode === "remove") {
      const worktreeStatus = await this.host.readGitCheckoutStatus(
        persistedOwner.worktreePath,
      );
      if (worktreeStatus.availability === "unavailable") {
        throw new Error(
          "Managed worktree is unavailable; inspect it before removing it",
        );
      } else if (worktreeStatus.availability === "available") {
        const worktreeInspection = await this.host.inspectManagedWorktree({
          repoRoot,
          gitCommonDir,
          worktreePath: persistedOwner.worktreePath,
        });
        if (!worktreeInspection.clean && !request.confirmDiscardChanges) {
          throw new Error(
            "Dirty worktree removal requires confirmation that uncommitted changes will be discarded",
          );
        }
      }
    }

    const appServer = await this.host.acquireAppServer();
    try {
      await appServer.deleteThread(persistedOwner.threadId);
    } catch (error) {
      if (!isMissingThreadError(error)) {
        throw error;
      }
    }
    this.host.discardOwnerBindings(projectId, ownerId);

    for (const worker of childWorkers) {
      if (worker.ownerId !== ownerId) {
        continue;
      }
      try {
        await appServer.deleteThread(worker.threadId);
      } catch (error) {
        if (!isMissingThreadError(error)) {
          throw error;
        }
      }
      this.host.discardWorkerBindings(projectId, worker.id);
    }

    await this.host.removeOwnerTemporaryDocuments(projectId, ownerId);

    const retainedWorktree = snapshot.retainedWorktree;
    const initialDeletion: PersistedOwnerDeletionV1 = {
      clientDeleteOwnerId: request.clientDeleteOwnerId,
      projectId,
      ownerId,
      worktreeMode: request.worktreeMode,
      confirmRemoval: Boolean(request.confirmRemoval),
      confirmDiscardChanges: Boolean(request.confirmDiscardChanges),
      worktree: retainedWorktree,
      worktreeRemoved: false,
      status: request.worktreeMode === "keep" ? "completed" : "cleanup-failed",
      ...(request.worktreeMode === "remove"
        ? { error: "Worktree cleanup is pending" }
        : {}),
    };

    await this.host.persistOwnerDetach({
      projectId,
      ownerId,
      ownerWorktreePath: persistedOwner.worktreePath,
      ...(persistedOwner.worktreeOrigin === "source"
        ? {}
        : { retainedWorktree }),
      deletion: initialDeletion,
    });
    this.host.publishOwnerDetach({
      projectId,
      ownerId,
      ...(persistedOwner.worktreeOrigin === "source"
        ? {}
        : { retainedWorktree }),
    });
    this.host.removeWorkerRecordsForOwner(projectId, ownerId);

    if (request.worktreeMode === "keep") {
      await this.host.refreshProjectGitStatus(projectId);
      const completed = this.host.getOwnerDeletion(request.clientDeleteOwnerId);
      deferred.resolve(
        this.buildDeleteOwnerResponse(completed ?? initialDeletion),
      );
      return;
    }

    deferred.resolve(
      await this.finishRetainedWorktreeRemoval(initialDeletion, context),
    );
  }
}
