import type {
  Agent,
  CreateOwnerRequest,
  CreateOwnerResponse,
  PersistedOwnerV1,
  PersistedProjectV1,
  Project,
} from "@ownerflow/shared";
import { formatAppServerError } from "../app-server/client";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type { ProjectOperationHandle } from "../project/lifecycle";
import type { DeferredPromise } from "../support/deferred";
import {
  addManagedWorktree,
  GitError,
  inspectManagedWorktree,
  inspectProjectSource,
  inspectRepository,
  removeManagedWorktree,
} from "../git/repository";
import { clipText, type JsonRecord } from "../support/json";
import {
  EMPTY_BASE_INSTRUCTIONS,
  type StartedThreadResponse,
} from "../app-server/protocol";
import { sameCreateOwnerRequest, shortId } from "../support/identity";
import { slugify } from "../support/paths";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getOwnerFlowDataDir } from "../storage/persistence";

export interface OwnerCreationAppServerLease {
  writeWorktreeTrust(worktreePath: string): Promise<void>;
  readWorktreeTrustLevel(worktreePath: string): Promise<string | undefined>;
  startThread(input: {
    cwd: string;
    baseInstructions: string;
    developerInstructions: string;
    model: string;
    config?: JsonRecord;
  }): Promise<StartedThreadResponse>;
  unsubscribeThread(threadId: string): Promise<void>;
}

interface OwnerCreationMcpBindingLease {
  config: JsonRecord;
  register(threadId: string): void;
  discard(): void;
}

export interface OwnerCreationControllerHost {
  getProject(projectId: string): Project | undefined;
  getPersistedProject(
    projectId: string,
  ):
    | Pick<
        PersistedProjectV1,
        "repoRoot" | "gitCommonDir" | "defaultBranch" | "retainedWorktrees"
      >
    | undefined;
  findPersistedOwnerByCreateId(
    projectId: string,
    clientCreateOwnerId: string,
  ):
    | Pick<
        PersistedOwnerV1,
        | "id"
        | "clientCreateOwnerId"
        | "presetId"
        | "name"
        | "prompt"
        | "worktreePath"
        | "worktreeOrigin"
        | "sourceBaselineHead"
      >
    | undefined;

  resolveCreateOwnerSettings(
    model: string,
    effort?: string,
  ): { model: string; effort: string };
  resolveOwnerEffort(owner: Agent): string | undefined;
  assertProjectLifecycleAllowsMutation(projectId: string): void;
  acquireProjectSourceMutation(projectId: string): Promise<() => void>;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(operation: ProjectOperationHandle): void;

  acquireAppServer(): Promise<OwnerCreationAppServerLease>;
  createOwnerMcpBinding(
    projectId: string,
    ownerId: string,
  ): OwnerCreationMcpBindingLease | undefined;

  persistCreatedOwner(input: {
    projectId: string;
    owner: PersistedOwnerV1;
    adoptedWorktreePath?: string;
  }): Promise<void>;
  publishCreatedOwner(input: {
    projectId: string;
    baseProject: Project;
    owner: PersistedOwnerV1;
    adoptedWorktreePath?: string;
  }): { project: Project; owner: Agent };
  applyOwnerThreadSnapshot(
    projectId: string,
    ownerId: string,
    thread: JsonRecord,
  ): void;
  refreshProjectGitStatus(projectId: string): Promise<Project | undefined>;

  createDeferredPromise<T>(): DeferredPromise<T>;
  log(record: CoordinatorLogRecord): Promise<void>;
}

interface PendingOwnerCreationRecord {
  projectId: string;
  request: CreateOwnerRequest;
  promise: Promise<CreateOwnerResponse>;
}

function pendingOwnerCreationKey(
  projectId: string,
  clientCreateOwnerId: string,
): string {
  return projectId + ":" + clientCreateOwnerId;
}

export class OwnerCreationController {
  private readonly pendingOwnerCreationsById = new Map<
    string,
    PendingOwnerCreationRecord
  >();

  constructor(private readonly host: OwnerCreationControllerHost) {}

  async createOwner(
    projectId: string,
    request: CreateOwnerRequest,
    context: { requestId?: string } = {},
  ): Promise<CreateOwnerResponse> {
    request = {
      ...request,
      ...this.host.resolveCreateOwnerSettings(request.model, request.effort),
    };
    const pendingKey = pendingOwnerCreationKey(
      projectId,
      request.clientCreateOwnerId,
    );
    const existingPersisted = this.host.findPersistedOwnerByCreateId(
      projectId,
      request.clientCreateOwnerId,
    );
    if (existingPersisted) {
      const existingProject = this.host.getProject(projectId);
      const existingOwner = existingProject?.agents.find(
        (agent) => agent.id === existingPersisted.id,
      );
      if (!existingProject || !existingOwner) {
        throw new Error("Existing Owner is not loaded");
      }
      const existingRequest: CreateOwnerRequest = {
        clientCreateOwnerId: existingPersisted.clientCreateOwnerId,
        model: existingOwner.model ?? "",
        effort: this.host.resolveOwnerEffort(existingOwner),
        presetId: existingPersisted.presetId,
        name: existingPersisted.name,
        prompt: existingPersisted.prompt,
        worktree:
          existingPersisted.worktreeOrigin === "source"
            ? { kind: "source" }
            : existingPersisted.worktreeOrigin === "adopted"
              ? {
                  kind: "retained",
                  worktreePath: existingPersisted.worktreePath,
                }
              : { kind: "new" },
      };
      if (!sameCreateOwnerRequest(existingRequest, request)) {
        throw new Error("clientCreateOwnerId conflicts with an existing Owner");
      }

      return {
        project: existingProject,
        owner: existingOwner,
      };
    }

    const pendingCreation = this.pendingOwnerCreationsById.get(pendingKey);
    if (pendingCreation) {
      if (!sameCreateOwnerRequest(pendingCreation.request, request)) {
        throw new Error("clientCreateOwnerId conflicts with an existing Owner");
      }
      return pendingCreation.promise;
    }

    const pendingProjectCreations = Array.from(
      this.pendingOwnerCreationsById.values(),
    ).filter((entry) => entry.projectId === projectId);
    if (
      pendingProjectCreations.length > 0 &&
      (request.worktree.kind !== "source" ||
        pendingProjectCreations.some(
          (entry) => entry.request.worktree.kind !== "source",
        ))
    ) {
      throw new Error("Owner creation is already in progress for this project");
    }

    const project = this.host.getProject(projectId);
    if (!project) {
      throw new Error("Project not found");
    }
    this.host.assertProjectLifecycleAllowsMutation(project.id);
    if (!project.gitCommonDir) {
      throw new Error("Project is missing Git metadata");
    }
    const persistedProject = this.host.getPersistedProject(projectId);
    if (!persistedProject) {
      throw new Error("Persisted project missing");
    }
    const requestedRetainedWorktreePath =
      request.worktree.kind === "retained"
        ? request.worktree.worktreePath
        : undefined;
    const retainedWorktree = requestedRetainedWorktreePath
      ? (persistedProject.retainedWorktrees ?? []).find(
          (worktree) => worktree.worktreePath === requestedRetainedWorktreePath,
        )
      : undefined;
    if (request.worktree.kind === "retained") {
      if (!retainedWorktree) {
        throw new Error(
          "Selected Owner worktree is not retained by this project",
        );
      }
      if (retainedWorktree.removed) {
        throw new Error("The selected Owner worktree was removed");
      }
      if (
        project.agents.some(
          (agent) =>
            agent.kind === "owner" &&
            agent.worktreePath === retainedWorktree.worktreePath,
        )
      ) {
        throw new Error(
          "Selected Owner worktree is already assigned to a live Owner",
        );
      }
    }
    const deferred = this.host.createDeferredPromise<CreateOwnerResponse>();
    this.pendingOwnerCreationsById.set(pendingKey, {
      projectId,
      request,
      promise: deferred.promise,
    });
    const projectOperation = this.host.beginProjectOperation(projectId);
    let appServer: OwnerCreationAppServerLease | undefined;
    let createdThreadId: string | undefined;
    let mcpBindingLease: OwnerCreationMcpBindingLease | undefined;
    let createdWorktree = false;
    let createdWorktreePath: string | undefined;
    let sourceBaselineHead: string | null | undefined;
    let ownerPersisted = false;
    let projectOperationFinished = false;
    const finishProjectOperation = () => {
      if (projectOperationFinished) return;
      projectOperationFinished = true;
      this.pendingOwnerCreationsById.delete(pendingKey);
      this.host.finishProjectOperation(projectOperation);
    };

    void (async (): Promise<void> => {
      this.host.assertProjectLifecycleAllowsMutation(projectId);
      appServer = await this.host.acquireAppServer();
      const ownerId = "owner-" + shortId();
      let branch = "owner/" + slugify(request.name) + "-" + shortId();
      let worktreePath = join(
        getOwnerFlowDataDir(),
        "projects",
        projectId,
        "worktrees",
        ownerId,
      );
      let worktreeOrigin: PersistedOwnerV1["worktreeOrigin"] = "created";
      createdWorktreePath = worktreePath;
      let releaseSourceMutation: (() => void) | undefined;
      let threadStart: StartedThreadResponse;
      try {
        if (request.worktree.kind === "source") {
          releaseSourceMutation =
            await this.host.acquireProjectSourceMutation(projectId);
          const source = await inspectProjectSource(
            project.repoPath,
            persistedProject.gitCommonDir,
          );
          branch = source.currentBranch ?? "";
          worktreePath = project.repoPath;
          worktreeOrigin = "source";
          sourceBaselineHead = source.currentHead;
          createdWorktreePath = worktreePath;
        } else if (retainedWorktree) {
          if (retainedWorktree.removed) {
            throw new Error(
              "The retained Owner worktree was removed; restore it before creating a new Owner",
            );
          }
          try {
            const inspection = await inspectManagedWorktree(
              persistedProject.repoRoot,
              persistedProject.gitCommonDir,
              retainedWorktree.worktreePath,
            );
            if (inspection.currentBranch !== retainedWorktree.branch) {
              throw new GitError(
                "The retained Owner worktree branch no longer matches its record",
              );
            }
          } catch (error) {
            throw new Error(
              "The retained Owner worktree is missing or unavailable; repair it before creating a new Owner",
              { cause: error },
            );
          }
          branch = retainedWorktree.branch;
          worktreePath = retainedWorktree.worktreePath;
          worktreeOrigin = "adopted";
        } else {
          await mkdir(dirname(worktreePath), { recursive: true });
          const releaseSourceMutation =
            await this.host.acquireProjectSourceMutation(projectId);
          try {
            const currentPersistedProject =
              this.host.getPersistedProject(projectId);
            if (!currentPersistedProject) {
              throw new Error("Persisted project missing");
            }
            const source = await inspectRepository(project.repoPath);
            if (
              !currentPersistedProject.defaultBranch ||
              source.currentBranch !== currentPersistedProject.defaultBranch
            ) {
              throw new GitError(
                "Source checkout is not on the saved default branch; restore it before creating an Owner",
              );
            }
            await addManagedWorktree(
              project.repoPath,
              branch,
              worktreePath,
              source.currentHead ?? undefined,
            );
          } finally {
            releaseSourceMutation();
          }
          createdWorktree = true;
        }

        await appServer.writeWorktreeTrust(worktreePath);
        if (
          (await appServer.readWorktreeTrustLevel(worktreePath)) !== "trusted"
        ) {
          throw new Error("Worktree trust verification failed");
        }

        this.host.assertProjectLifecycleAllowsMutation(projectId);
        mcpBindingLease = this.host.createOwnerMcpBinding(projectId, ownerId);
        threadStart = await appServer.startThread({
          cwd: worktreePath,
          baseInstructions: EMPTY_BASE_INSTRUCTIONS,
          developerInstructions: "",
          model: request.model,
          ...(mcpBindingLease ? { config: mcpBindingLease.config } : {}),
        });
      } finally {
        releaseSourceMutation?.();
      }
      const threadRecord = threadStart.thread;
      const threadId = threadStart.threadId;
      createdThreadId = threadId;
      mcpBindingLease?.register(threadId);

      const owner: PersistedOwnerV1 = {
        id: ownerId,
        clientCreateOwnerId: request.clientCreateOwnerId,
        name: request.name,
        prompt: request.prompt,
        presetId: request.presetId,
        model: request.model,
        effort: request.effort,
        branch,
        worktreePath,
        threadId,
        worktreeOrigin,
        ...(worktreeOrigin === "source" ? { sourceBaselineHead } : {}),
        developerContext: {
          developerInstructions: "",
          provenance: "thread-start",
        },
      };
      await this.host.persistCreatedOwner({
        projectId,
        owner,
        ...(retainedWorktree
          ? { adoptedWorktreePath: retainedWorktree.worktreePath }
          : {}),
      });
      ownerPersisted = true;

      const currentProject = this.host.getProject(projectId);
      if (!currentProject) {
        throw new Error("Project not found");
      }
      const published = this.host.publishCreatedOwner({
        projectId,
        baseProject: currentProject,
        owner,
        ...(retainedWorktree
          ? { adoptedWorktreePath: retainedWorktree.worktreePath }
          : {}),
      });

      if (threadRecord) {
        this.host.applyOwnerThreadSnapshot(projectId, owner.id, threadRecord);
      }

      const refreshedProject =
        await this.host.refreshProjectGitStatus(projectId);
      const refreshedOwner = refreshedProject?.agents.find(
        (agent) => agent.id === owner.id,
      );
      finishProjectOperation();
      deferred.resolve({
        project: refreshedProject ?? published.project,
        owner: refreshedOwner ?? published.owner,
      });
    })()
      .catch(async (error) => {
        const visibleMessage = formatAppServerError(error);
        mcpBindingLease?.discard();
        if (!ownerPersisted && appServer && createdThreadId) {
          try {
            await appServer.unsubscribeThread(createdThreadId);
          } catch (cleanupError) {
            await this.host.log({
              severity: "error",
              component: "runtime",
              event: "owner.create.thread.cleanup.failed",
              requestId: context.requestId,
              projectId,
              detail: clipText(
                cleanupError instanceof Error
                  ? cleanupError.message
                  : "Failed to unsubscribe unpersisted Owner thread",
              ),
            });
          }
        }
        if (!ownerPersisted && createdWorktree) {
          try {
            if (!createdWorktreePath) {
              throw new Error("Created Owner worktree path is unavailable");
            }
            await removeManagedWorktree(
              persistedProject.repoRoot,
              persistedProject.gitCommonDir,
              createdWorktreePath,
              true,
            );
          } catch (cleanupError) {
            await this.host.log({
              severity: "error",
              component: "runtime",
              event: "owner.create.worktree.cleanup.failed",
              requestId: context.requestId,
              projectId,
              detail: clipText(
                cleanupError instanceof Error
                  ? cleanupError.message
                  : "Failed to remove unpersisted Owner worktree",
              ),
            });
          }
        }
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "owner.create.failed",
          requestId: context.requestId,
          projectId,
          detail: visibleMessage,
        });
        finishProjectOperation();
        deferred.reject(new Error(visibleMessage));
      })
      .finally(() => {
        finishProjectOperation();
      });

    return deferred.promise;
  }
}
