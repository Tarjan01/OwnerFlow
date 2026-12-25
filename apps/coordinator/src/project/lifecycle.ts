import { homedir } from "node:os";
import type {
  Agent,
  CloseProjectRequest,
  CloseProjectResponse,
  ImportProjectRequest,
  ImportProjectResponse,
  PersistedOwnerV1,
  PersistedProjectV1,
  PersistedWorkerV1,
  PersistedAgentRuntimeKindV1,
  Project,
  RepositoryInspectionRequest,
  RepositoryInspectionResponse,
} from "@ownerflow/shared";
import { inspectRepository, GitError } from "../git/repository";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import { getRecord, getString } from "../support/json";
import {
  createDeferredPromise,
  type DeferredPromise,
} from "../support/deferred";
import { getConfigProjects } from "../app-server/config";
import { sameCanonicalRoot, projectNameKey } from "../support/paths";
import { createLiveProject, isProjectOpen, setProjectOpen } from "./state";
import { shortId } from "../support/identity";

export interface ProjectOperationHandle {
  readonly projectId: string;
  readonly promise: Promise<void>;
}

export interface OwnerResumeOptions {
  throwOnFailure?: boolean;
  clearRuntimeRecovery?: boolean;
  forceRecovery?: boolean;
}

export interface WorkerResumeOptions {
  throwOnFailure?: boolean;
  forceRecovery?: boolean;
  coldStart?: boolean;
}

export interface ProjectCloseCommit {
  commitId: string;
  projectId: string;
  previousPersistedOpen: boolean | undefined;
  previousBrowserOpen: boolean | undefined;
  previousPersistedActiveProjectId: string | undefined;
  previousBrowserActiveProjectId: string;
  committedOpen: false;
  closeSetPersistedActiveProjectId: string;
  closeSetBrowserActiveProjectId: string;
}

export interface ProjectCloseCancellation {
  record: {
    cleanupError?: Error;
  };
  finished: Promise<void>;
}

type ProjectLifecycleAppServerMethod =
  "config/read" | "config/value/write" | "thread/unsubscribe";

export interface ProjectLifecycleAppServerLease {
  request(
    method: ProjectLifecycleAppServerMethod,
    params: unknown,
  ): Promise<unknown>;
}

export interface ProjectTrustStore {
  isTrustedRoot(canonicalRoot: string): Promise<boolean>;
  trustRoot(canonicalRoot: string): Promise<void>;
}

export interface ProjectLifecycleControllerHost {
  getProject(projectId: string): Project | undefined;
  getPersistedProject(projectId: string): PersistedProjectV1 | undefined;
  hasPersistedProjectName(nameKey: string): boolean;
  findPersistedProjectByCanonicalRoot(
    canonicalRoot: string,
  ): PersistedProjectV1 | undefined;

  commitImportedProject(input: {
    project: Project;
    persistedProject: PersistedProjectV1;
    browserActiveProjectId: string;
  }): Promise<void>;
  commitReopenedProject(input: {
    projectId: string;
    project: Project;
    persistedActiveProjectId: string;
  }): Promise<void>;
  commitProjectClosed(projectId: string): Promise<ProjectCloseCommit>;
  rollbackProjectClose(commit: ProjectCloseCommit): Promise<boolean>;
  releaseProjectCloseCommit(commitId: string): void;

  getProjectAgent(projectId: string, agentId: string): Agent | undefined;
  waitForAgentTurnTerminal(
    projectId: string,
    agentId: string,
    turnId: string,
    cancellation: Promise<void>,
  ): Promise<void>;
  resumeOwnerThread(
    projectId: string,
    owner: PersistedOwnerV1,
    options?: OwnerResumeOptions,
  ): Promise<void>;
  resumeWorkerThread(
    projectId: string,
    worker: PersistedWorkerV1,
    options?: WorkerResumeOptions,
  ): Promise<void>;
  canResumeRuntimeKind?(runtimeKind: PersistedAgentRuntimeKindV1): boolean;

  refreshImportedProject(projectId: string): Promise<Project | undefined>;
  ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
  pauseQueuedMessagesForProject(projectId: string): void;

  acquireAppServer(): Promise<ProjectLifecycleAppServerLease>;
  isShuttingDown(): boolean;
  now: () => Date;
  log(record: CoordinatorLogRecord): Promise<void>;
}

interface ProjectCloseRecord {
  projectId: string;
  clientCloseProjectId: string;
  persistedProject: PersistedProjectV1;
  promise: Promise<CloseProjectResponse>;
  deferred: DeferredPromise<CloseProjectResponse>;
  cancelDeferred: DeferredPromise<void>;
  finished: Promise<void>;
  finishedDeferred: DeferredPromise<void>;
  commit?: ProjectCloseCommit;
  generation: number;
  canceled: boolean;
  settled: boolean;
  closeCommitted: boolean;
  unsubscribedThreadIds: Set<string>;
  unsubscribeTasks: Map<string, Promise<void>>;
  cleanupError?: Error;
}

interface ProjectCloseAgent {
  id: string;
  threadId: string;
}

interface ProjectOperationState {
  handle: ProjectOperationHandle;
  resolve: () => void;
  settled: boolean;
}

const PROJECT_CLOSE_PENDING_ERROR =
  "Project is closing; reopen it before continuing";
const PROJECT_CLOSED_ERROR = "Project is closed; reopen it before continuing";
const PROJECT_TRUST_CONFIRMATION_REQUIRED =
  "Explicit trust confirmation is required to import this repository";

type ProjectLifecycleTrustContext =
  | { kind: "native"; store: ProjectTrustStore }
  | { kind: "app-server"; appServer: ProjectLifecycleAppServerLease };

export class ProjectLifecycleController {
  private readonly pendingProjectSessionResumes = new Set<string>();
  private readonly projectSessionResumePromises = new Map<
    string,
    Promise<void>
  >();
  private readonly pendingProjectImportsByCanonicalRoot = new Map<
    string,
    Promise<ImportProjectResponse>
  >();
  private readonly pendingProjectImportsByName = new Map<string, string>();
  private readonly closeProjectResultsByClientId = new Map<
    string,
    { projectId: string; response: CloseProjectResponse }
  >();
  private readonly pendingProjectClosesByClientId = new Map<
    string,
    ProjectCloseRecord
  >();
  private readonly projectLifecycleGenerations = new Map<string, number>();
  private readonly inFlightProjectOperationsByProjectId = new Map<
    string,
    Set<ProjectOperationState>
  >();
  private readonly operationStates = new WeakMap<
    ProjectOperationHandle,
    ProjectOperationState
  >();

  constructor(
    private readonly host: ProjectLifecycleControllerHost,
    private readonly nativeTrustStore?: ProjectTrustStore,
  ) {}

  private async acquireTrustContext(): Promise<ProjectLifecycleTrustContext> {
    if (this.nativeTrustStore) {
      return { kind: "native", store: this.nativeTrustStore };
    }
    return {
      kind: "app-server",
      appServer: await this.host.acquireAppServer(),
    };
  }

  private nextProjectLifecycleGeneration(projectId: string): number {
    const generation =
      (this.projectLifecycleGenerations.get(projectId) ?? 0) + 1;
    this.projectLifecycleGenerations.set(projectId, generation);
    return generation;
  }

  private findPendingProjectClose(
    projectId: string,
  ): ProjectCloseRecord | undefined {
    return Array.from(this.pendingProjectClosesByClientId.values()).find(
      (record) => record.projectId === projectId,
    );
  }

  hasPendingProjectClose(projectId: string): boolean {
    return Boolean(this.findPendingProjectClose(projectId));
  }

  isProjectCloseCommitAllowed(projectId: string): boolean {
    const record = this.findPendingProjectClose(projectId);
    return Boolean(record && !record.canceled && !record.settled);
  }

  private isCurrentProjectClose(record: ProjectCloseRecord): boolean {
    return (
      !record.canceled &&
      !record.settled &&
      !this.host.isShuttingDown() &&
      this.pendingProjectClosesByClientId.get(record.clientCloseProjectId) ===
        record &&
      this.projectLifecycleGenerations.get(record.projectId) ===
        record.generation
    );
  }

  async inspectRepository(
    request: RepositoryInspectionRequest,
  ): Promise<RepositoryInspectionResponse> {
    const trustContext = await this.acquireTrustContext();
    const input = request.repoPath.trim();
    const repoPath =
      input === "~" || input.startsWith("~/")
        ? homedir() + input.slice(1)
        : input;
    const repository = await inspectRepository(repoPath, false, true);
    const inspection: RepositoryInspectionResponse = {
      ...repository,
      trustBackend: trustContext.kind,
    };
    if (trustContext.kind === "native") {
      inspection.alreadyTrusted = await trustContext.store.isTrustedRoot(
        inspection.canonicalRoot,
      );
    } else {
      const configRead = await trustContext.appServer.request("config/read", {
        includeLayers: true,
        cwd: inspection.canonicalRoot,
      });
      const projects = getConfigProjects(configRead);
      const existing = getRecord(projects?.[inspection.canonicalRoot]);
      inspection.alreadyTrusted =
        getString(existing?.trust_level) === "trusted";
    }
    const persistedProject = this.host.findPersistedProjectByCanonicalRoot(
      inspection.canonicalRoot,
    );
    if (persistedProject) {
      inspection.alreadyImported = true;
      inspection.existingProjectId = persistedProject.id;
      inspection.existingProjectName = persistedProject.name;
      inspection.existingProjectOpen = isProjectOpen(persistedProject);
    }
    return inspection;
  }

  private async assertNativeTrustConsent(
    inspection: RepositoryInspectionResponse,
    confirmTrust: boolean | undefined,
  ): Promise<void> {
    if (
      this.nativeTrustStore &&
      !(await this.nativeTrustStore.isTrustedRoot(inspection.canonicalRoot)) &&
      confirmTrust !== true
    ) {
      throw new Error(PROJECT_TRUST_CONFIRMATION_REQUIRED);
    }
  }

  private async ensureRepositoryTrust(
    trustContext: ProjectLifecycleTrustContext,
    inspection: RepositoryInspectionResponse,
    confirmTrust: boolean | undefined,
  ): Promise<void> {
    if (trustContext.kind === "native") {
      if (await trustContext.store.isTrustedRoot(inspection.canonicalRoot)) {
        return;
      }
      if (confirmTrust !== true) {
        throw new Error(PROJECT_TRUST_CONFIRMATION_REQUIRED);
      }
      await trustContext.store.trustRoot(inspection.canonicalRoot);
      return;
    }

    const appServer = trustContext.appServer;
    if (inspection.alreadyTrusted) {
      return;
    }

    const trustResult = await appServer.request("config/value/write", {
      keyPath: inspection.trustKeyPath,
      value: "trusted",
      mergeStrategy: "upsert",
    });
    if (!getRecord(trustResult)) {
      throw new Error("Failed to write trust configuration");
    }

    const verified = await appServer.request("config/read", {
      includeLayers: true,
      cwd: inspection.canonicalRoot,
    });
    const verifiedProjects = getConfigProjects(verified);
    const verifiedEntry = getRecord(
      verifiedProjects?.[inspection.canonicalRoot],
    );
    if (getString(verifiedEntry?.trust_level) !== "trusted") {
      throw new Error("Trust verification failed");
    }
  }

  private async resumeProjectOwners(
    projectId: string,
    project: PersistedProjectV1,
    options?: OwnerResumeOptions,
  ): Promise<void> {
    for (const owner of project.owners) {
      if (
        this.host.canResumeRuntimeKind?.(owner.runtimeKind ?? "app-server") ===
        false
      ) {
        continue;
      }
      await this.host.resumeOwnerThread(projectId, owner, options);
      if (this.host.isShuttingDown()) {
        return;
      }
    }
  }

  private async resumeProjectWorkers(
    projectId: string,
    project: PersistedProjectV1,
    options?: WorkerResumeOptions,
  ): Promise<void> {
    for (const worker of project.workers ?? []) {
      if (
        this.host.canResumeRuntimeKind?.(worker.runtimeKind ?? "app-server") ===
        false
      ) {
        continue;
      }
      await this.host.resumeWorkerThread(projectId, worker, options);
      if (this.host.isShuttingDown()) {
        return;
      }
    }
  }

  async resumeOpenPersistedProjects(
    projects: readonly PersistedProjectV1[],
  ): Promise<void> {
    for (const project of projects) {
      if (!isProjectOpen(project)) {
        continue;
      }
      if (
        this.nativeTrustStore &&
        !(await this.nativeTrustStore.isTrustedRoot(project.repoRoot))
      ) {
        this.pendingProjectSessionResumes.add(project.id);
        continue;
      }
      if (!(await this.host.ensureProjectDefaultBranch(project.id))) {
        this.pendingProjectSessionResumes.add(project.id);
        continue;
      }
      await this.resumeProjectOwners(project.id, project, {
        forceRecovery: true,
      });
      if (this.host.isShuttingDown()) {
        return;
      }
      await this.resumeProjectWorkers(project.id, project, {
        forceRecovery: true,
        coldStart: true,
      });
      if (this.host.isShuttingDown()) {
        return;
      }
    }
  }

  async resumeSkippedProjectSessions(projectId: string): Promise<void> {
    const existing = this.projectSessionResumePromises.get(projectId);
    if (existing) {
      await existing;
      return;
    }
    if (!this.pendingProjectSessionResumes.has(projectId)) {
      return;
    }
    const project = this.host.getPersistedProject(projectId);
    if (!project || !isProjectOpen(project)) {
      return;
    }
    if (
      this.nativeTrustStore &&
      !(await this.nativeTrustStore.isTrustedRoot(project.repoRoot))
    ) {
      this.pendingProjectSessionResumes.add(projectId);
      return;
    }

    this.pendingProjectSessionResumes.delete(projectId);
    const resume = (async () => {
      await this.resumeProjectOwners(projectId, project, {
        throwOnFailure: false,
        clearRuntimeRecovery: true,
        forceRecovery: true,
      });
      await this.resumeProjectWorkers(projectId, project, {
        throwOnFailure: false,
        forceRecovery: true,
        coldStart: true,
      });
    })();
    this.projectSessionResumePromises.set(projectId, resume);
    try {
      await resume;
    } finally {
      this.projectSessionResumePromises.delete(projectId);
    }
  }

  async importProject(
    request: ImportProjectRequest,
  ): Promise<ImportProjectResponse> {
    const trustContext = await this.acquireTrustContext();
    const inspection = await this.inspectRepository({
      repoPath: request.repoPath,
    });

    if (!sameCanonicalRoot(request.canonicalRoot, inspection.canonicalRoot)) {
      throw new GitError("Repository canonical root changed after inspection");
    }
    if (inspection.currentHead !== request.expectedHead) {
      throw new GitError("Repository HEAD changed after inspection");
    }
    const projectName = request.projectName.trim();
    if (!projectName) {
      throw new Error("Project name is required");
    }

    await this.assertNativeTrustConsent(inspection, request.confirmTrust);

    const pendingImport = this.pendingProjectImportsByCanonicalRoot.get(
      inspection.canonicalRoot,
    );
    if (pendingImport) {
      return pendingImport;
    }

    let reservedProjectNameKey: string | undefined;
    const nextImport = (async () => {
      const existing = this.host.findPersistedProjectByCanonicalRoot(
        inspection.canonicalRoot,
      );
      const canceledClose = existing
        ? this.cancelPendingProjectClose(existing.id)
        : undefined;
      if (canceledClose) {
        await canceledClose.finished;
        if (canceledClose.record.cleanupError) {
          throw canceledClose.record.cleanupError;
        }
      }

      if (!existing) {
        const normalizedProjectName = projectNameKey(projectName);
        if (this.host.hasPersistedProjectName(normalizedProjectName)) {
          throw new Error("Project name must be unique");
        }
        const pendingNameOwner = this.pendingProjectImportsByName.get(
          normalizedProjectName,
        );
        if (
          pendingNameOwner &&
          !sameCanonicalRoot(pendingNameOwner, inspection.canonicalRoot)
        ) {
          throw new Error("Project name must be unique");
        }
        this.pendingProjectImportsByName.set(
          normalizedProjectName,
          inspection.canonicalRoot,
        );
        reservedProjectNameKey = normalizedProjectName;
      }

      await this.ensureRepositoryTrust(
        trustContext,
        inspection,
        request.confirmTrust,
      );
      if (existing) {
        if (!(await this.host.ensureProjectDefaultBranch(existing.id))) {
          throw new GitError(
            this.host.getProject(existing.id)?.defaultBranchError ??
              "Project default branch could not be checked out",
          );
        }
        const currentInspection = await this.inspectRepository({
          repoPath: existing.repoRoot,
        });
        let currentProject =
          this.host.getProject(existing.id) ??
          createLiveProject(
            existing.id,
            existing.name,
            existing.repoRoot,
            existing.gitCommonDir,
            existing.baseCommit ?? null,
            existing.importedAt,
            existing.defaultBranch,
          );
        if (isProjectOpen(currentProject)) {
          await this.resumeSkippedProjectSessions(existing.id);
          return { project: currentProject, inspection: currentInspection };
        }

        await this.resumeProjectOwners(existing.id, existing, {
          throwOnFailure: false,
          clearRuntimeRecovery: true,
          forceRecovery: true,
        });
        await this.resumeProjectWorkers(existing.id, existing, {
          throwOnFailure: false,
          forceRecovery: true,
        });
        currentProject = this.host.getProject(existing.id) ?? currentProject;
        const reopenedProject = setProjectOpen(currentProject, true);
        await this.host.commitReopenedProject({
          projectId: existing.id,
          project: reopenedProject,
          persistedActiveProjectId: existing.id,
        });
        return { project: reopenedProject, inspection: currentInspection };
      }

      if (!inspection.clean) {
        throw new GitError(
          inspection.currentHead === null
            ? "Unborn repository has initial files; commit them before importing"
            : "Repository became dirty after inspection",
        );
      }
      if (!inspection.currentBranch) {
        throw new GitError(
          "Check out a local branch before importing this project",
        );
      }

      const projectId = "project-" + shortId();
      const importedAt = this.host.now().toISOString();
      const project = createLiveProject(
        projectId,
        projectName,
        inspection.canonicalRoot,
        inspection.commonDir,
        inspection.currentHead,
        importedAt,
        inspection.currentBranch,
      );
      const persistedProject: PersistedProjectV1 = {
        id: projectId,
        name: projectName,
        repoRoot: inspection.canonicalRoot,
        gitCommonDir: inspection.commonDir,
        open: true,
        ...(inspection.currentHead === null
          ? {}
          : { baseCommit: inspection.currentHead }),
        defaultBranch: inspection.currentBranch,
        importedAt,
        trust: "trusted",
        owners: [],
      };
      await this.host.commitImportedProject({
        project,
        persistedProject,
        browserActiveProjectId: projectId,
      });
      const refreshedProject =
        await this.host.refreshImportedProject(projectId);
      return {
        project: refreshedProject ?? project,
        inspection,
      };
    })();

    this.pendingProjectImportsByCanonicalRoot.set(
      inspection.canonicalRoot,
      nextImport,
    );

    try {
      return await nextImport;
    } finally {
      if (
        this.pendingProjectImportsByCanonicalRoot.get(
          inspection.canonicalRoot,
        ) === nextImport
      ) {
        this.pendingProjectImportsByCanonicalRoot.delete(
          inspection.canonicalRoot,
        );
      }
      if (
        reservedProjectNameKey &&
        this.pendingProjectImportsByName.get(reservedProjectNameKey) ===
          inspection.canonicalRoot
      ) {
        this.pendingProjectImportsByName.delete(reservedProjectNameKey);
      }
    }
  }

  async closeProject(
    projectId: string,
    request: CloseProjectRequest,
  ): Promise<CloseProjectResponse> {
    const existingRequest = this.closeProjectResultsByClientId.get(
      request.clientCloseProjectId,
    );
    if (existingRequest) {
      if (existingRequest.projectId !== projectId) {
        throw new Error("Close project request id already used");
      }
      return existingRequest.response;
    }

    const pendingRequest = this.pendingProjectClosesByClientId.get(
      request.clientCloseProjectId,
    );
    if (pendingRequest) {
      if (pendingRequest.projectId !== projectId) {
        throw new Error("Close project request id already used");
      }
      return pendingRequest.promise;
    }

    const project = this.host.getProject(projectId);
    if (!project) {
      throw new Error("Project not found");
    }
    const persistedProject = this.host.getPersistedProject(projectId);
    if (!persistedProject) {
      throw new Error("Persisted project missing");
    }
    if (!isProjectOpen(project)) {
      const response: CloseProjectResponse = {
        accepted: true,
        project,
        clientCloseProjectId: request.clientCloseProjectId,
      };
      this.closeProjectResultsByClientId.set(request.clientCloseProjectId, {
        projectId,
        response,
      });
      return response;
    }

    const deferred = createDeferredPromise<CloseProjectResponse>();
    const cancelDeferred = createDeferredPromise<void>();
    const finishedDeferred = createDeferredPromise<void>();
    const record: ProjectCloseRecord = {
      projectId,
      clientCloseProjectId: request.clientCloseProjectId,
      persistedProject,
      promise: deferred.promise,
      deferred,
      cancelDeferred,
      finished: finishedDeferred.promise,
      finishedDeferred,
      generation: this.nextProjectLifecycleGeneration(projectId),
      canceled: false,
      settled: false,
      closeCommitted: false,
      unsubscribedThreadIds: new Set(),
      unsubscribeTasks: new Map(),
    };
    this.pendingProjectClosesByClientId.set(
      request.clientCloseProjectId,
      record,
    );
    void (async () => {
      let operationError: unknown;
      try {
        await this.waitForProjectOperations(projectId);
        const currentPersistedProject =
          this.host.getPersistedProject(projectId);
        if (!currentPersistedProject) {
          throw new Error("Persisted project missing");
        }
        if (!this.isCurrentProjectClose(record)) {
          return;
        }
        record.persistedProject = currentPersistedProject;
        const appServer = await this.host.acquireAppServer();
        for (const owner of currentPersistedProject.owners) {
          if (!this.isCurrentProjectClose(record)) {
            return;
          }
          const currentOwner = this.host.getProjectAgent(projectId, owner.id);
          if (currentOwner?.activeTurnId) {
            await this.waitForAgentTurnTerminal(
              record,
              owner.id,
              currentOwner.activeTurnId,
            );
            if (!this.isCurrentProjectClose(record)) {
              return;
            }
          } else if (
            currentOwner &&
            (currentOwner.status === "Running" ||
              currentOwner.status === "Action required" ||
              currentOwner.status === "Interrupting")
          ) {
            throw new Error(
              "Owner has an active turn without a turn id; close is retryable",
            );
          }
        }
        if (
          !(await this.unsubscribeProjectThreads(
            record,
            appServer,
            currentPersistedProject.owners,
          ))
        ) {
          return;
        }
        for (const worker of currentPersistedProject.workers ?? []) {
          if (!this.isCurrentProjectClose(record)) {
            return;
          }
          const currentWorker = this.host.getProjectAgent(projectId, worker.id);
          if (currentWorker?.activeTurnId) {
            await this.waitForAgentTurnTerminal(
              record,
              worker.id,
              currentWorker.activeTurnId,
            );
            if (!this.isCurrentProjectClose(record)) {
              return;
            }
          } else if (
            currentWorker &&
            (currentWorker.status === "Running" ||
              currentWorker.status === "Action required" ||
              currentWorker.status === "Interrupting")
          ) {
            throw new Error(
              "Worker has an active turn without a turn id; close is retryable",
            );
          }
        }
        if (
          !(await this.unsubscribeProjectThreads(
            record,
            appServer,
            currentPersistedProject.workers ?? [],
          ))
        ) {
          return;
        }
        await this.commitProjectClose(record, request);
      } catch (error) {
        operationError = error;
        if (
          error instanceof Error &&
          (error as Error & { projectCloseRecovery?: boolean })
            .projectCloseRecovery
        ) {
          record.cleanupError = error;
        }
      } finally {
        if (!record.closeCommitted) {
          let cleanupError: unknown = record.cleanupError;
          if (record.commit) {
            try {
              const restored = await this.host.rollbackProjectClose(
                record.commit,
              );
              if (!restored) {
                throw new Error(
                  "Project close rollback identity no longer matches",
                );
              }
            } catch (error) {
              cleanupError = error;
            }
          }
          try {
            await this.compensateProjectClose(record);
          } catch (error) {
            cleanupError ??= error;
          }
          if (cleanupError) {
            if (cleanupError instanceof Error) {
              Object.defineProperty(cleanupError, "projectCloseRecovery", {
                value: true,
                enumerable: false,
              });
            }
            const visibleMessage =
              cleanupError instanceof Error
                ? cleanupError.message
                : "Project close recovery failed";
            record.cleanupError = new Error(visibleMessage);
            Object.defineProperty(record.cleanupError, "projectCloseRecovery", {
              value: true,
              enumerable: false,
            });
            await this.host.log({
              severity: "error",
              component: "runtime",
              event: "project.close.recovery.failed",
              projectId,
              detail: visibleMessage,
            });
          }
          if (!record.settled) {
            record.settled = true;
            record.deferred.reject(
              record.cleanupError ??
                (operationError instanceof Error
                  ? operationError
                  : new Error("Project close failed")),
            );
          }
        }
        this.host.releaseProjectCloseCommit(record.commit?.commitId ?? "");
        const pending = this.pendingProjectClosesByClientId.get(
          request.clientCloseProjectId,
        );
        if (pending === record) {
          this.pendingProjectClosesByClientId.delete(
            request.clientCloseProjectId,
          );
        }
        record.finishedDeferred.resolve();
      }
    })();

    return deferred.promise;
  }

  private async unsubscribeProjectThreads(
    record: ProjectCloseRecord,
    appServer: ProjectLifecycleAppServerLease,
    agents: readonly ProjectCloseAgent[],
  ): Promise<boolean> {
    for (const agent of agents) {
      if (!this.isCurrentProjectClose(record)) {
        return false;
      }
      const unsubscribeTask = (async () => {
        await appServer.request("thread/unsubscribe", {
          threadId: agent.threadId,
        });
        record.unsubscribedThreadIds.add(agent.threadId);
      })();
      record.unsubscribeTasks.set(agent.threadId, unsubscribeTask);
      await unsubscribeTask;
    }
    return true;
  }

  private async commitProjectClose(
    record: ProjectCloseRecord,
    request: CloseProjectRequest,
  ): Promise<void> {
    if (!this.isCurrentProjectClose(record)) {
      return;
    }
    record.commit = await this.host.commitProjectClosed(record.projectId);
    if (!this.isCurrentProjectClose(record)) {
      return;
    }
    const nextProject = this.host.getProject(record.projectId);
    if (!nextProject) {
      throw new Error("Project disappeared during close");
    }
    const response: CloseProjectResponse = {
      accepted: true,
      project: nextProject,
      clientCloseProjectId: request.clientCloseProjectId,
    };
    record.closeCommitted = true;
    this.host.pauseQueuedMessagesForProject(record.projectId);
    record.settled = true;
    this.closeProjectResultsByClientId.set(request.clientCloseProjectId, {
      projectId: record.projectId,
      response,
    });
    record.deferred.resolve(response);
  }

  private async compensateProjectClose(
    record: ProjectCloseRecord,
  ): Promise<void> {
    const results = await Promise.allSettled(record.unsubscribeTasks.values());
    let unsubscribeError: unknown;
    for (const result of results) {
      if (result.status === "rejected") {
        unsubscribeError ??= result.reason;
      }
    }
    if (record.closeCommitted || record.unsubscribedThreadIds.size === 0) {
      if (unsubscribeError) {
        throw unsubscribeError;
      }
      return;
    }

    let resumeError: unknown;
    for (const owner of record.persistedProject.owners) {
      if (!record.unsubscribedThreadIds.has(owner.threadId)) {
        continue;
      }
      try {
        await this.host.resumeOwnerThread(record.projectId, owner, {
          throwOnFailure: true,
          clearRuntimeRecovery: false,
          forceRecovery: true,
        });
      } catch (error) {
        resumeError ??= error;
      }
    }
    for (const worker of record.persistedProject.workers ?? []) {
      if (!record.unsubscribedThreadIds.has(worker.threadId)) {
        continue;
      }
      try {
        await this.host.resumeWorkerThread(record.projectId, worker, {
          throwOnFailure: true,
          forceRecovery: true,
        });
      } catch (error) {
        resumeError ??= error;
      }
    }
    if (resumeError) {
      throw new Error(
        "Project close recovery failed: " +
          (resumeError instanceof Error
            ? resumeError.message
            : "Owner thread resume failed"),
      );
    }
    if (unsubscribeError) {
      throw unsubscribeError;
    }
  }

  private async waitForAgentTurnTerminal(
    record: ProjectCloseRecord,
    agentId: string,
    turnId: string,
  ): Promise<void> {
    const agent = this.host.getProjectAgent(record.projectId, agentId);
    if (!agent || agent.activeTurnId !== turnId) {
      return;
    }
    await this.host.waitForAgentTurnTerminal(
      record.projectId,
      agentId,
      turnId,
      record.cancelDeferred.promise,
    );
  }

  private cancelPendingProjectCloseInternal(
    projectId: string,
  ): ProjectCloseCancellation | undefined {
    const record = this.findPendingProjectClose(projectId);
    if (!record || record.closeCommitted) {
      return undefined;
    }

    if (!record.canceled && !record.settled) {
      record.canceled = true;
      this.nextProjectLifecycleGeneration(projectId);
      record.cancelDeferred.resolve();
      const project = this.host.getProject(projectId);
      if (project) {
        const response: CloseProjectResponse = {
          accepted: false,
          project,
          clientCloseProjectId: record.clientCloseProjectId,
        };
        record.settled = true;
        this.closeProjectResultsByClientId.set(record.clientCloseProjectId, {
          projectId,
          response,
        });
        record.deferred.resolve(response);
      }
    }
    return { record, finished: record.finished };
  }

  cancelPendingProjectClose(
    projectId: string,
  ): ProjectCloseCancellation | undefined {
    return this.cancelPendingProjectCloseInternal(projectId);
  }

  rejectPendingProjectCloses(message: string): Array<Promise<void>> {
    const error = new Error(message);
    const finished: Array<Promise<void>> = [];
    for (const record of this.pendingProjectClosesByClientId.values()) {
      if (!record.canceled && !record.closeCommitted) {
        record.canceled = true;
        this.nextProjectLifecycleGeneration(record.projectId);
        record.cancelDeferred.resolve();
      }
      if (!record.settled) {
        record.settled = true;
        record.deferred.reject(error);
      }
      finished.push(record.finished);
    }
    return finished;
  }

  assertProjectLifecycleAllowsMutation(projectId: string): void {
    if (this.findPendingProjectClose(projectId)) {
      throw new Error(PROJECT_CLOSE_PENDING_ERROR);
    }
    const project = this.host.getProject(projectId);
    const persistedProject = this.host.getPersistedProject(projectId);
    if (
      (project && !isProjectOpen(project)) ||
      (persistedProject && !isProjectOpen(persistedProject))
    ) {
      throw new Error(PROJECT_CLOSED_ERROR);
    }
  }

  assertProjectLifecycleAllowsMcp(
    projectId: string,
    activeTurnId: string | undefined,
  ): void {
    const close = this.findPendingProjectClose(projectId);
    if (!close) {
      return;
    }
    if (
      !close.canceled &&
      !close.settled &&
      !close.closeCommitted &&
      activeTurnId !== undefined
    ) {
      return;
    }
    throw new Error(PROJECT_CLOSE_PENDING_ERROR);
  }

  beginProjectOperation(projectId: string): ProjectOperationHandle {
    let resolve!: () => void;
    const promise = new Promise<void>((resolvePromise) => {
      resolve = resolvePromise;
    });
    const handle: ProjectOperationHandle = { projectId, promise };
    const state: ProjectOperationState = {
      handle,
      resolve,
      settled: false,
    };
    this.operationStates.set(handle, state);
    const operations =
      this.inFlightProjectOperationsByProjectId.get(projectId) ?? new Set();
    operations.add(state);
    this.inFlightProjectOperationsByProjectId.set(projectId, operations);
    return handle;
  }

  finishProjectOperation(handle: ProjectOperationHandle): void {
    const state = this.operationStates.get(handle);
    if (!state || state.settled) {
      return;
    }
    state.settled = true;
    const operations = this.inFlightProjectOperationsByProjectId.get(
      handle.projectId,
    );
    operations?.delete(state);
    if (operations && operations.size === 0) {
      this.inFlightProjectOperationsByProjectId.delete(handle.projectId);
    }
    state.resolve();
  }

  isProjectOperationActive(handle: ProjectOperationHandle): boolean {
    const state = this.operationStates.get(handle);
    return Boolean(state && !state.settled);
  }

  getProjectLifecycleGeneration(projectId: string): number {
    return this.projectLifecycleGenerations.get(projectId) ?? 0;
  }

  isCurrentProjectLifecycleGeneration(
    projectId: string,
    generation: number,
  ): boolean {
    return this.getProjectLifecycleGeneration(projectId) === generation;
  }

  hasOtherProjectOperations(
    projectId: string,
    ignored?: ProjectOperationHandle,
  ): boolean {
    return Array.from(
      this.inFlightProjectOperationsByProjectId.get(projectId) ?? [],
    ).some((operation) => operation.handle !== ignored);
  }

  async waitForProjectOperations(projectId: string): Promise<void> {
    while (true) {
      const operations = Array.from(
        this.inFlightProjectOperationsByProjectId.get(projectId) ?? [],
      );
      if (operations.length === 0) {
        return;
      }
      await Promise.allSettled(
        operations.map((operation) => operation.handle.promise),
      );
    }
  }

  async waitForOtherProjectOperations(
    projectId: string,
    ignored: ProjectOperationHandle,
  ): Promise<void> {
    while (true) {
      const operations = Array.from(
        this.inFlightProjectOperationsByProjectId.get(projectId) ?? [],
      ).filter((operation) => operation.handle !== ignored);
      if (operations.length === 0) {
        return;
      }
      await Promise.allSettled(
        operations.map((operation) => operation.handle.promise),
      );
    }
  }

  async waitForAllProjectOperations(): Promise<void> {
    while (true) {
      const operations = Array.from(
        this.inFlightProjectOperationsByProjectId.values(),
      ).flatMap((projectOperations) => Array.from(projectOperations));
      if (operations.length === 0) {
        return;
      }
      await Promise.allSettled(
        operations.map((operation) => operation.handle.promise),
      );
    }
  }
}
