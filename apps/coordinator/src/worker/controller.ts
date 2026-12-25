import { randomUUID } from "node:crypto";
import type {
  Agent,
  Conversation,
  CreateWorkerRequest,
  InterruptOwnerResponse,
  PersistedQueuedMessageV1,
  PersistedMessageSenderV1,
  PersistedWorkerV1,
  Project,
  SendMessageRequest,
  SendMessageResponse,
  Worker,
  WorkerInterruptResponse,
  WorkerPreset,
  WorkerSendResponse,
  PendingWorkerPresetDraft,
} from "@ownerflow/shared";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type {
  ProjectOperationHandle,
  WorkerResumeOptions,
} from "../project/lifecycle";
import type { DeferredPromise } from "../support/deferred";
import {
  WorkerCreationController,
  type WorkerCreateResponse,
} from "./creation";
import { WorkerRecoveryController } from "./recovery";
import { WorkerTerminalController } from "./terminal";
import { type JsonRecord } from "../support/json";
import type { StartedThreadResponse } from "../app-server/protocol";
import type { ProtocolSessionRefV1 } from "@ownerflow/agent-protocol";
import { type WorkerRuntimePatchValues } from "./state";
import {
  WorkerCloseController,
  type WorkerCloseControllerHost,
  type WorkerCloseTransportLease,
} from "./close";

export interface WorkerSendContext {
  requestId?: string;
  dispatchQueued?: boolean;
  sender?: PersistedMessageSenderV1;
  expectedSteerTurnId?: string;
}

export interface WorkerInterruptContext {
  requestId?: string;
}

export type WorkerRuntimeUpdate = WorkerRuntimePatchValues;

export interface WorkerTerminalErrorSnapshot {
  turnId: string;
  message: string;
  phase: "pending" | "final";
}

export interface WorkerMcpBindingHandle {
  register(threadId: string): void;
  discard(): void;
}

export interface WorkerCreationTransportLease {
  runtimeKind: "app-server" | "protocol";
  isCurrent(): boolean;
  prepareMcpBinding(): WorkerMcpBindingHandle | undefined;
  startThread(input: {
    cwd: string;
    developerInstructions: string;
    model: string;
    sandbox: "read-only" | "workspace-write";
    runtimeWorkspaceRoots: string[];
    modelContextWindow?: number;
    modelAutoCompactTokenLimit?: number;
  }): Promise<WorkerRuntimeStartResponse>;
  unsubscribeThread(threadId: string): Promise<void>;
}

export interface WorkerRecoveryTransportLease {
  runtimeKind?: "app-server" | "protocol";
  isCurrent(): boolean;
  discardExistingMcpBinding(): void;
  prepareMcpBinding(): WorkerMcpBindingHandle | undefined;
  resumeThread(input: {
    threadId: string;
    cwd: string;
    developerInstructions: string;
    model: string;
    sandbox: "read-only" | "workspace-write";
    runtimeWorkspaceRoots: string[];
    modelContextWindow?: number;
    modelAutoCompactTokenLimit?: number;
  }): Promise<WorkerRuntimeStartResponse>;
}

export type WorkerRuntimeStartResponse = StartedThreadResponse & {
  runtimeKind?: "app-server" | "protocol";
  protocolRef?: ProtocolSessionRefV1;
};

export interface WorkerControllerHost {
  getProject(projectId: string): Project | undefined;
  getWorkerSnapshot(
    projectId: string,
    workerId: string,
  ): { project: Project; owner: Agent; worker: Worker } | undefined;
  getPersistedWorkerByCreateId(
    projectId: string,
    clientCreateWorkerId: string,
  ): PersistedWorkerV1 | undefined;
  getOwner(projectId: string, ownerId: string): Agent | undefined;
  getWorkerPreset(name: string): Promise<WorkerPreset | undefined>;
  createPendingWorkerPresetDraft(input: {
    id: string;
    name: string;
    model: string;
    effort: string;
    systemPrompt: string;
    workspaceAccess: "read-only" | "workspace-write";
    task: string;
    message: string;
    modelChoice: string;
    effortChoice: string;
    modelContextWindow?: number;
    modelAutoCompactTokenLimit?: number;
  }): Promise<PendingWorkerPresetDraft>;
  resolveWorkerSettings(
    owner: Agent,
    modelChoice: string,
    effortChoice: string,
  ): { model: string; effort: string };
  allocateWorkerName(
    projectId: string,
    ownerId: string,
  ): { name: string; release: () => void };
  prepareWorkerArtifactStaging(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
  ): Promise<string>;
  removeWorkerArtifactStaging(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
  ): Promise<void>;
  prepareWorkerTemporaryDocuments(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<string>;
  removeWorkerTemporaryDocuments(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<void>;
  assertAcceptingRequests(): void;
  assertProjectLifecycleAllowsMutation(projectId: string): void;
  isShuttingDown(): boolean;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(operation: ProjectOperationHandle): void;

  acquireWorkerCreationTransport(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<WorkerCreationTransportLease>;
  acquireWorkerRecoveryTransport(
    projectId: string,
    ownerId: string,
    workerId: string,
    runtime: Pick<PersistedWorkerV1, "runtimeKind" | "protocolRef" | "model">,
  ): Promise<WorkerRecoveryTransportLease>;

  dispatchWorkerUserMessage(
    workerId: string,
    request: SendMessageRequest,
    context?: WorkerSendContext,
  ): Promise<SendMessageResponse>;
  dispatchCreatedWorkerMessage(
    projectId: string,
    workerId: string,
    record: PersistedQueuedMessageV1,
  ): Promise<void>;
  enqueueWorkerMessageToOwner(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
    messageId: string;
    body: string;
    workerError?: boolean;
    artifactReferences?: string[];
  }): Promise<void>;
  interruptWorkerOperation(
    workerId: string,
    context?: WorkerInterruptContext,
  ): Promise<InterruptOwnerResponse>;
  hasPendingActionForWorker(workerId: string): boolean;
  hasPendingCompactionForWorker(workerId: string): boolean;
  hasQueuedMessagesForWorker(projectId: string, workerId: string): boolean;
  waitForWorkerTurnTerminal(
    projectId: string,
    workerId: string,
    turnId: string,
  ): Promise<void>;
  acquireWorkerCloseTransport(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<WorkerCloseTransportLease>;
  discardWorkerBindings(projectId: string, workerId: string): void;
  archiveWorkerArtifacts(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
    workerName: string;
    archiveAt: string;
  }): Promise<import("@ownerflow/shared").ArtifactArchiveMetadata[]>;
  persistWorkerArchive(
    projectId: string,
    archivedArtifacts: readonly import("@ownerflow/shared").ArtifactArchiveMetadata[],
  ): Promise<void>;
  commitWorkerClosed(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
    workerName: string;
    archivedArtifacts: readonly import("@ownerflow/shared").ArtifactArchiveMetadata[];
  }): Promise<Project>;

  persistCreatedWorker(
    projectId: string,
    worker: PersistedWorkerV1,
    initialMessage: PersistedQueuedMessageV1,
  ): Promise<void>;
  publishCreatedWorker(input: {
    projectId: string;
    ownerId: string;
    persistedWorker: PersistedWorkerV1;
    worker: Worker;
    conversation: Conversation;
  }): Project | undefined;
  updateWorkerRuntime(
    projectId: string,
    workerId: string,
    values: WorkerRuntimeUpdate,
    shouldApply?: () => boolean,
  ): Promise<boolean>;
  applyWorkerTerminalPersistenceFailure(
    projectId: string,
    workerId: string,
    turnId: string | undefined,
    message: string,
    noticeId?: string,
  ): void;
  clearWorkerTerminalPersistenceFailure(
    projectId: string,
    workerId: string,
    turnId: string,
  ): void;
  getWorkerTurnMessage(
    projectId: string,
    workerId: string,
    turnId: string,
  ): string | undefined;
  applyActiveWorkerTransportFailure(message: string): void;
  applyWorkerThreadSnapshot(
    projectId: string,
    workerId: string,
    thread: JsonRecord,
    recoveryFailed: boolean,
  ): void;
  applyWorkerTurnSnapshot(
    projectId: string,
    workerId: string,
    turn: JsonRecord,
    recoveryFailed: boolean,
  ): void;
  refreshProjectGitStatus(projectId: string): Promise<Project | undefined>;
  listTurnArtifactReferences(
    projectId: string,
    ownerId: string,
    workerId: string,
    turnId: string,
  ): Promise<string[]>;

  getTerminalError(workerId: string): WorkerTerminalErrorSnapshot | undefined;
  clearTerminalError(workerId: string): void;
  resolveTurnWaiter(workerId: string, turnId: string): void;
  createDeferredPromise<T>(): DeferredPromise<T>;
  now(): Date;
  log(record: CoordinatorLogRecord): Promise<void>;
}

function resolveWorkerSendRequest(
  request: SendMessageRequest,
): SendMessageRequest {
  return request.dispatchMode === undefined
    ? { ...request, dispatchMode: "steer" }
    : request;
}

export class WorkerController {
  private readonly creationController: WorkerCreationController;
  private readonly recoveryController: WorkerRecoveryController;
  private readonly terminalController: WorkerTerminalController;
  private readonly closeController: WorkerCloseController;
  private readonly workerOperationChains = new Map<string, Promise<void>>();

  constructor(private readonly host: WorkerControllerHost) {
    const closeHost: WorkerCloseControllerHost = {
      getWorkerSnapshot: (projectId, workerId) =>
        this.host.getWorkerSnapshot(projectId, workerId),
      assertAcceptingRequests: () => this.host.assertAcceptingRequests(),
      assertProjectLifecycleAllowsMutation: (projectId) =>
        this.host.assertProjectLifecycleAllowsMutation(projectId),
      hasPendingActionForWorker: (workerId) =>
        this.host.hasPendingActionForWorker(workerId),
      hasPendingCompactionForWorker: (workerId) =>
        this.host.hasPendingCompactionForWorker(workerId),
      hasWorkerOperation: (workerId) => this.hasWorkerOperation(workerId),
      hasQueuedMessagesForWorker: (projectId, workerId) =>
        this.host.hasQueuedMessagesForWorker(projectId, workerId),
      enqueueWorkerCloseOperation: (workerId, operation) =>
        this.enqueueWorkerOperation(workerId, operation),
      acquireWorkerCloseTransport: (projectId, ownerId, workerId) =>
        this.host.acquireWorkerCloseTransport(projectId, ownerId, workerId),
      discardWorkerBindings: (projectId, workerId) =>
        this.host.discardWorkerBindings(projectId, workerId),
      archiveWorkerArtifacts: (input) =>
        this.host.archiveWorkerArtifacts(input),
      persistWorkerArchive: (projectId, archivedArtifacts) =>
        this.host.persistWorkerArchive(projectId, archivedArtifacts),
      removeWorkerArtifactStaging: (projectId, ownerId, workerId, workerName) =>
        this.host.removeWorkerArtifactStaging(
          projectId,
          ownerId,
          workerId,
          workerName,
        ),
      removeWorkerTemporaryDocuments: (projectId, ownerId, workerId) =>
        this.host.removeWorkerTemporaryDocuments(projectId, ownerId, workerId),
      commitWorkerClosed: (input) => this.host.commitWorkerClosed(input),
      beginProjectOperation: (projectId) =>
        this.host.beginProjectOperation(projectId),
      finishProjectOperation: (operation) =>
        this.host.finishProjectOperation(operation),
      log: (record) => this.host.log(record),
      now: () => this.host.now(),
    };
    this.closeController = new WorkerCloseController(closeHost);
    this.terminalController = new WorkerTerminalController({
      getWorkerSnapshot: (projectId, workerId) =>
        this.host.getWorkerSnapshot(projectId, workerId),
      getTerminalError: (workerId) => this.host.getTerminalError(workerId),
      clearTerminalError: (workerId) => this.host.clearTerminalError(workerId),
      applyWorkerTurnSnapshot: (projectId, workerId, turn, recoveryFailed) =>
        this.host.applyWorkerTurnSnapshot(
          projectId,
          workerId,
          turn,
          recoveryFailed,
        ),
      applyWorkerTerminalPersistenceFailure: (
        projectId,
        workerId,
        turnId,
        message,
        noticeId,
      ) =>
        this.host.applyWorkerTerminalPersistenceFailure(
          projectId,
          workerId,
          turnId,
          message,
          noticeId,
        ),
      clearWorkerTerminalPersistenceFailure: (projectId, workerId, turnId) =>
        this.host.clearWorkerTerminalPersistenceFailure(
          projectId,
          workerId,
          turnId,
        ),
      getWorkerTurnMessage: (projectId, workerId, turnId) =>
        this.host.getWorkerTurnMessage(projectId, workerId, turnId),
      resolveTurnWaiter: (workerId, turnId) =>
        this.host.resolveTurnWaiter(workerId, turnId),
      enqueueWorkerMessageToOwner: (input) =>
        this.host.enqueueWorkerMessageToOwner(input),
      log: (record) => this.host.log(record),
      listTurnArtifactReferences: (projectId, ownerId, workerId, turnId) =>
        this.host.listTurnArtifactReferences(
          projectId,
          ownerId,
          workerId,
          turnId,
        ),
    });
    this.creationController = new WorkerCreationController({
      assertAcceptingRequests: () => this.host.assertAcceptingRequests(),
      assertProjectLifecycleAllowsMutation: (projectId) =>
        this.host.assertProjectLifecycleAllowsMutation(projectId),
      getPersistedWorkerByCreateId: (projectId, clientCreateWorkerId) =>
        this.host.getPersistedWorkerByCreateId(projectId, clientCreateWorkerId),
      getWorkerSnapshot: (projectId, workerId) =>
        this.host.getWorkerSnapshot(projectId, workerId),
      getProject: (projectId) => this.host.getProject(projectId),
      getOwner: (projectId, ownerId) => this.host.getOwner(projectId, ownerId),
      getWorkerPreset: (name) => this.host.getWorkerPreset(name),
      createPendingWorkerPresetDraft: (input) =>
        this.host.createPendingWorkerPresetDraft(input),
      resolveWorkerSettings: (owner, modelChoice, effortChoice) =>
        this.host.resolveWorkerSettings(owner, modelChoice, effortChoice),
      allocateWorkerName: (projectId, ownerId) =>
        this.host.allocateWorkerName(projectId, ownerId),
      prepareWorkerArtifactStaging: (
        projectId,
        ownerId,
        workerId,
        workerName,
      ) =>
        this.host.prepareWorkerArtifactStaging(
          projectId,
          ownerId,
          workerId,
          workerName,
        ),
      removeWorkerArtifactStaging: (projectId, ownerId, workerId, workerName) =>
        this.host.removeWorkerArtifactStaging(
          projectId,
          ownerId,
          workerId,
          workerName,
        ),
      prepareWorkerTemporaryDocuments: (projectId, ownerId, workerId) =>
        this.host.prepareWorkerTemporaryDocuments(projectId, ownerId, workerId),
      removeWorkerTemporaryDocuments: (projectId, ownerId, workerId) =>
        this.host.removeWorkerTemporaryDocuments(projectId, ownerId, workerId),
      beginProjectOperation: (projectId) =>
        this.host.beginProjectOperation(projectId),
      finishProjectOperation: (operation) =>
        this.host.finishProjectOperation(operation),
      acquireWorkerCreationTransport: (projectId, ownerId, workerId) =>
        this.host.acquireWorkerCreationTransport(projectId, ownerId, workerId),
      persistCreatedWorker: (projectId, worker, initialMessage) =>
        this.host.persistCreatedWorker(projectId, worker, initialMessage),
      publishCreatedWorker: (input) => this.host.publishCreatedWorker(input),
      applyWorkerThreadSnapshot: (
        projectId,
        workerId,
        thread,
        recoveryFailed,
      ) =>
        this.host.applyWorkerThreadSnapshot(
          projectId,
          workerId,
          thread,
          recoveryFailed,
        ),
      updateWorkerRuntime: (projectId, workerId, values) =>
        this.host.updateWorkerRuntime(projectId, workerId, values),
      enqueueWorkerMessageToOwner: (input) =>
        this.host.enqueueWorkerMessageToOwner(input),
      dispatchWorkerUserMessage: (workerId, request) =>
        this.host.dispatchWorkerUserMessage(workerId, request),
      dispatchCreatedWorkerMessage: (projectId, workerId, record) =>
        this.host.dispatchCreatedWorkerMessage(projectId, workerId, record),
      refreshProjectGitStatus: (projectId) =>
        this.host.refreshProjectGitStatus(projectId),
      createDeferredPromise: <T>() => this.host.createDeferredPromise<T>(),
      now: () => this.host.now(),
      log: (record) => this.host.log(record),
    });
    this.recoveryController = new WorkerRecoveryController({
      getProject: (projectId) => this.host.getProject(projectId),
      getOwner: (projectId, ownerId) => this.host.getOwner(projectId, ownerId),
      prepareWorkerArtifactStaging: (
        projectId,
        ownerId,
        workerId,
        workerName,
      ) =>
        this.host.prepareWorkerArtifactStaging(
          projectId,
          ownerId,
          workerId,
          workerName,
        ),
      prepareWorkerTemporaryDocuments: (projectId, ownerId, workerId) =>
        this.host.prepareWorkerTemporaryDocuments(projectId, ownerId, workerId),
      isShuttingDown: () => this.host.isShuttingDown(),
      acquireWorkerRecoveryTransport: (projectId, ownerId, workerId, runtime) =>
        this.host.acquireWorkerRecoveryTransport(
          projectId,
          ownerId,
          workerId,
          runtime,
        ),
      updateWorkerRuntime: (projectId, workerId, values) =>
        this.host.updateWorkerRuntime(projectId, workerId, values),
      applyWorkerThreadSnapshot: (
        projectId,
        workerId,
        thread,
        recoveryFailed,
      ) =>
        this.host.applyWorkerThreadSnapshot(
          projectId,
          workerId,
          thread,
          recoveryFailed,
        ),
      beginProjectOperation: (projectId) =>
        this.host.beginProjectOperation(projectId),
      finishProjectOperation: (operation) =>
        this.host.finishProjectOperation(operation),
      interruptWorkerOperation: (workerId) =>
        this.host.interruptWorkerOperation(workerId).then(() => undefined),
      waitForWorkerTurnTerminal: (projectId, workerId, turnId) =>
        this.host.waitForWorkerTurnTerminal(projectId, workerId, turnId),
    });
  }

  enqueueWorkerOperation<T>(
    workerId: string,
    operation: () => Promise<T> | T,
  ): Promise<T> {
    const previous =
      this.workerOperationChains.get(workerId) ?? Promise.resolve();
    const run = previous.then(operation, operation);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.workerOperationChains.set(workerId, settled);
    void settled.then(() => {
      if (this.workerOperationChains.get(workerId) === settled) {
        this.workerOperationChains.delete(workerId);
      }
    });
    return run;
  }

  hasWorkerOperation(workerId: string): boolean {
    return this.workerOperationChains.has(workerId);
  }

  hasPendingClose(workerId: string): boolean {
    return this.closeController.hasPending(workerId);
  }

  async closeWorker(
    projectId: string,
    workerId: string,
    request: import("@ownerflow/shared").CloseWorkerRequest,
    context: WorkerSendContext = {},
  ): Promise<import("@ownerflow/shared").CloseWorkerResponse> {
    return this.closeController.closeWorker(projectId, workerId, request, {
      requestId: context.requestId,
    });
  }

  async notifyOwnerFromWorker(
    projectId: string,
    workerId: string,
    message: string,
  ): Promise<{ accepted: true }> {
    if (this.closeController.hasPending(workerId)) {
      throw new Error("Worker is closing");
    }
    const trimmedMessage = message.trim();
    if (!trimmedMessage) {
      throw new Error("Worker notification message must not be empty");
    }
    const snapshot = this.host.getWorkerSnapshot(projectId, workerId);
    const parentOwner = snapshot?.project.agents.find(
      (agent) => agent.id === snapshot.worker.ownerId && agent.kind === "owner",
    );
    if (
      !snapshot ||
      snapshot.owner.kind !== "worker" ||
      !snapshot.worker.threadId ||
      snapshot.owner.threadId !== snapshot.worker.threadId ||
      !parentOwner ||
      snapshot.owner.parentOwnerId !== parentOwner.id
    ) {
      throw new Error("Worker is not live");
    }
    await this.host.enqueueWorkerMessageToOwner({
      projectId,
      ownerId: snapshot.worker.ownerId,
      workerId,
      messageId: "worker-notify-owner:" + workerId + ":" + randomUUID(),
      body: trimmedMessage,
    });
    return { accepted: true };
  }

  async createWorker(
    projectId: string,
    ownerId: string,
    request: CreateWorkerRequest,
    context: WorkerSendContext = {},
  ): Promise<WorkerCreateResponse> {
    return this.creationController.createWorker(
      projectId,
      ownerId,
      request,
      context,
    );
  }

  async sendWorkerMessage(
    projectId: string,
    workerId: string,
    request: SendMessageRequest,
    context: WorkerSendContext = {},
  ): Promise<WorkerSendResponse> {
    const snapshot = this.findWorkerById(workerId, projectId);
    if (!snapshot) {
      throw new Error("Worker not found");
    }
    const result = await this.host.dispatchWorkerUserMessage(
      workerId,
      resolveWorkerSendRequest(request),
      {
        ...context,
      },
    );
    const current = this.findWorkerById(workerId, projectId);
    if (!current) {
      throw new Error("Worker disappeared after send");
    }
    return {
      accepted: result.accepted,
      worker: current.worker,
      ...(result.turnId ? { turnId: result.turnId } : {}),
      clientUserMessageId: result.clientUserMessageId,
      dispatchMode: result.dispatchMode,
      outcome: result.outcome,
      queued: result.queued,
    };
  }

  async interruptWorker(
    projectId: string,
    workerId: string,
    context: WorkerInterruptContext = {},
  ): Promise<WorkerInterruptResponse> {
    const snapshot = this.findWorkerById(workerId, projectId);
    if (!snapshot) {
      throw new Error("Worker not found");
    }
    const result = await this.host.interruptWorkerOperation(workerId, context);
    const current = this.findWorkerById(workerId, projectId);
    if (!current) {
      throw new Error("Worker disappeared after interrupt");
    }
    return {
      accepted: result.accepted,
      worker: current.worker,
      ...(result.turnId ? { turnId: result.turnId } : {}),
      ...(result.error ? { error: result.error } : {}),
    };
  }

  async resumeWorker(
    projectId: string,
    worker: PersistedWorkerV1,
    options: WorkerResumeOptions = {},
  ): Promise<void> {
    return this.recoveryController.resumeWorker(projectId, worker, options);
  }

  private findWorkerById(
    workerId: string,
    projectId: string,
  ): { project: Project; owner: Agent; worker: Worker } | undefined {
    return this.host.getWorkerSnapshot(projectId, workerId);
  }

  async updateWorkerRuntime(
    projectId: string,
    workerId: string,
    values: WorkerRuntimeUpdate,
    shouldApply?: () => boolean,
  ): Promise<boolean> {
    return this.host.updateWorkerRuntime(
      projectId,
      workerId,
      values,
      shouldApply,
    );
  }

  async handleWorkerTurnCompleted(
    projectId: string,
    workerId: string,
    thread: JsonRecord,
    turnId: string | undefined,
  ): Promise<void> {
    return this.terminalController.handleWorkerTurnCompleted(
      projectId,
      workerId,
      thread,
      turnId,
    );
  }

  handleAppServerFailure(message: string): void {
    this.host.applyActiveWorkerTransportFailure(message);
  }
}
