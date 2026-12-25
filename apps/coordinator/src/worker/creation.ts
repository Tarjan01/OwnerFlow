import type {
  Agent,
  Conversation,
  CreateWorkerRequest,
  PendingWorkerPresetDraft,
  PersistedWorkerV1,
  PersistedQueuedMessageV1,
  Project,
  SendMessageRequest,
  SendMessageResponse,
  Worker,
  WorkerPreset,
} from "@ownerflow/shared";
import { WORKER_PRESET_INHERIT_OWNER } from "@ownerflow/shared";
import { validateProtocolCompactionTokenLimit } from "@ownerflow/agent-protocol";
import { formatAppServerError } from "../app-server/client";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type { ProjectOperationHandle } from "../project/lifecycle";
import type { DeferredPromise } from "../support/deferred";
import { getOwnerFlowResearchRepositoriesDir } from "../storage/persistence";
import { createWorkerConversation } from "../project/state";
import {
  nowIso,
  sameCreateWorkerRequest,
  shortId,
  type EffectiveWorkerCreateRequest,
} from "../support/identity";
import { clipText, type JsonRecord } from "../support/json";
import { createWorker } from "./state";
import { getWorkerPresetSeedName } from "./presetSeeds";
import { renderWorkerDeveloperInstruction } from "../promptRegistry";
import { workerPermissionForPreset } from "./permissions";
import type {
  WorkerCreationTransportLease,
  WorkerMcpBindingHandle,
  WorkerSendContext,
  WorkerRuntimeUpdate,
} from "./controller";

export interface WorkerCreationControllerHost {
  assertAcceptingRequests(): void;
  assertProjectLifecycleAllowsMutation(projectId: string): void;

  getPersistedWorkerByCreateId(
    projectId: string,
    clientCreateWorkerId: string,
  ): PersistedWorkerV1 | undefined;
  getWorkerSnapshot(
    projectId: string,
    workerId: string,
  ): { project: Project; owner: Agent; worker: Worker } | undefined;
  getProject(projectId: string): Project | undefined;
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

  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(operation: ProjectOperationHandle): void;

  acquireWorkerCreationTransport(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<WorkerCreationTransportLease>;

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
  applyWorkerThreadSnapshot(
    projectId: string,
    workerId: string,
    thread: JsonRecord,
    recoveryFailed: boolean,
  ): void;
  updateWorkerRuntime(
    projectId: string,
    workerId: string,
    values: WorkerRuntimeUpdate,
  ): Promise<boolean>;
  dispatchWorkerUserMessage(
    workerId: string,
    request: SendMessageRequest,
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
  }): Promise<void>;
  refreshProjectGitStatus(projectId: string): Promise<Project | undefined>;

  createDeferredPromise<T>(): DeferredPromise<T>;
  now(): Date;
  log(record: CoordinatorLogRecord): Promise<void>;
}

interface PendingWorkerCreationRecord {
  projectId: string;
  ownerId: string;
  clientCreateWorkerId: string;
  request: EffectiveWorkerCreateRequest;
  promise: Promise<WorkerCreateResponse>;
}

function normalizedCreateWorkerInput(
  value: string | undefined,
): string | undefined {
  return value === undefined ? undefined : value.trim();
}

function sameCreateWorkerInput(
  left: CreateWorkerRequest,
  right: CreateWorkerRequest,
): boolean {
  return (
    normalizedCreateWorkerInput(left.clientCreateWorkerId) ===
      normalizedCreateWorkerInput(right.clientCreateWorkerId) &&
    normalizedCreateWorkerInput(left.task) ===
      normalizedCreateWorkerInput(right.task) &&
    normalizedCreateWorkerInput(left.message) ===
      normalizedCreateWorkerInput(right.message) &&
    left.preset === right.preset &&
    left.custom === right.custom &&
    normalizedCreateWorkerInput(left.model) ===
      normalizedCreateWorkerInput(right.model) &&
    normalizedCreateWorkerInput(left.effort) ===
      normalizedCreateWorkerInput(right.effort) &&
    normalizedCreateWorkerInput(left.systemPrompt) ===
      normalizedCreateWorkerInput(right.systemPrompt) &&
    left.workspaceAccess === right.workspaceAccess &&
    left.modelContextWindow === right.modelContextWindow &&
    left.modelAutoCompactTokenLimit === right.modelAutoCompactTokenLimit
  );
}

interface InFlightWorkerCreation {
  request: CreateWorkerRequest;
  promise: Promise<WorkerCreateResponse>;
}

export interface WorkerCreateResponse {
  accepted: boolean;
  project: Project;
  worker: Worker;
  clientCreateWorkerId: string;
  error?: string;
}

export class WorkerCreationController {
  private readonly pendingWorkerCreationsById = new Map<
    string,
    PendingWorkerCreationRecord
  >();
  private readonly inFlightWorkerCreationsById = new Map<
    string,
    InFlightWorkerCreation
  >();

  constructor(private readonly host: WorkerCreationControllerHost) {}

  private requireInput(value: string | undefined, field: string): string {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(field + " is required");
    }
    return value.trim();
  }

  private resolveOverride(
    value: string | undefined,
    fallback: string,
    field: string,
  ): string {
    return value === undefined ? fallback : this.requireInput(value, field);
  }

  private resolveRetrySetting(
    value: string | undefined,
    existing: string,
    field: string,
  ): string {
    if (value === undefined) {
      return existing;
    }
    const requested = this.requireInput(value, field);
    return requested === WORKER_PRESET_INHERIT_OWNER ? existing : requested;
  }

  private requireTokenLimit(
    value: number | undefined,
    field: string,
  ): number | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(field + " must be a positive integer");
    }
    return value;
  }

  private normalizeRetryRequest(
    request: CreateWorkerRequest,
    clientCreateWorkerId: string,
    task: string,
    existing: EffectiveWorkerCreateRequest,
  ): EffectiveWorkerCreateRequest {
    const message = this.requireInput(request.message, "message");
    const modelAutoCompactTokenLimit = validateProtocolCompactionTokenLimit(
      request.modelAutoCompactTokenLimit ?? existing.modelAutoCompactTokenLimit,
    );
    if (request.preset !== undefined && request.custom === undefined) {
      const preset = this.requireExactName(request.preset, "preset");
      return {
        clientCreateWorkerId,
        task,
        message,
        preset,
        name: existing.name,
        model: this.resolveRetrySetting(request.model, existing.model, "model"),
        effort: this.resolveRetrySetting(
          request.effort,
          existing.effort,
          "effort",
        ),
        systemPrompt: this.resolveOverride(
          request.systemPrompt,
          existing.systemPrompt,
          "system_prompt",
        ),
        workspaceAccess: request.workspaceAccess ?? existing.workspaceAccess,
        modelContextWindow:
          request.modelContextWindow ?? existing.modelContextWindow,
        modelAutoCompactTokenLimit: modelAutoCompactTokenLimit,
      };
    }
    if (request.custom === undefined || request.preset !== undefined) {
      throw new Error("Exactly one of preset or custom is required");
    }
    const custom = this.requireExactName(request.custom, "custom");
    const modelChoice = this.requireInput(request.model, "model");
    const effortChoice = this.requireInput(request.effort, "effort");
    const systemPrompt = this.requireInput(
      request.systemPrompt,
      "system_prompt",
    );
    const workspaceAccess = request.workspaceAccess;
    if (
      workspaceAccess !== "read-only" &&
      workspaceAccess !== "workspace-write"
    ) {
      throw new Error("workspaceAccess must be read-only or workspace-write");
    }
    return {
      clientCreateWorkerId,
      task,
      message,
      custom,
      name: existing.name,
      model: this.resolveRetrySetting(modelChoice, existing.model, "model"),
      effort: this.resolveRetrySetting(effortChoice, existing.effort, "effort"),
      systemPrompt,
      workspaceAccess,
      modelContextWindow:
        request.modelContextWindow ?? existing.modelContextWindow,
      modelAutoCompactTokenLimit: modelAutoCompactTokenLimit,
    };
  }

  private requireExactName(value: string, field: string): string {
    if (!value || value !== value.trim()) {
      throw new Error(field + " must be an exact name");
    }
    return value;
  }

  createWorker(
    projectId: string,
    ownerId: string,
    request: CreateWorkerRequest,
    context: WorkerSendContext = {},
  ): Promise<WorkerCreateResponse> {
    this.host.assertAcceptingRequests();
    validateProtocolCompactionTokenLimit(request.modelAutoCompactTokenLimit);
    const clientCreateWorkerId = request.clientCreateWorkerId.trim();
    const pendingKey = projectId + ":" + clientCreateWorkerId;
    const inFlight = clientCreateWorkerId
      ? this.inFlightWorkerCreationsById.get(pendingKey)
      : undefined;
    if (inFlight) {
      if (!sameCreateWorkerInput(inFlight.request, request)) {
        return Promise.reject(
          new Error("clientCreateWorkerId conflicts with an in-flight Worker"),
        );
      }
      return inFlight.promise;
    }

    const promise = this.createWorkerInternal(
      projectId,
      ownerId,
      request,
      context,
    );
    if (clientCreateWorkerId) {
      this.inFlightWorkerCreationsById.set(pendingKey, {
        request: { ...request },
        promise,
      });
      void promise.then(
        () => {
          if (
            this.inFlightWorkerCreationsById.get(pendingKey)?.promise ===
            promise
          ) {
            this.inFlightWorkerCreationsById.delete(pendingKey);
          }
        },
        () => {
          if (
            this.inFlightWorkerCreationsById.get(pendingKey)?.promise ===
            promise
          ) {
            this.inFlightWorkerCreationsById.delete(pendingKey);
          }
        },
      );
    }
    return promise;
  }

  private async createWorkerInternal(
    projectId: string,
    ownerId: string,
    request: CreateWorkerRequest,
    context: WorkerSendContext = {},
  ): Promise<WorkerCreateResponse> {
    this.host.assertAcceptingRequests();
    const clientCreateWorkerId = request.clientCreateWorkerId.trim();
    const task = request.task.trim();
    const message = request.message.trim();
    if (!clientCreateWorkerId) {
      throw new Error("Worker client id is required");
    }
    if (!task) {
      throw new Error("Worker task is required");
    }
    if (!message) {
      throw new Error("Worker message is required");
    }
    const modelContextWindow = this.requireTokenLimit(
      request.modelContextWindow,
      "modelContextWindow",
    );
    const modelAutoCompactTokenLimit = validateProtocolCompactionTokenLimit(
      request.modelAutoCompactTokenLimit,
    );

    const project = this.host.getProject(projectId);
    if (!project) {
      throw new Error("Project not found");
    }
    const owner = this.host.getOwner(projectId, ownerId);
    if (!owner || owner.kind !== "owner") {
      throw new Error("Owner not found");
    }
    if (!owner.threadId) {
      throw new Error("Owner thread is not available");
    }
    if (!owner.worktreePath) {
      throw new Error("Owner worktree is not available");
    }

    const pendingKey = projectId + ":" + clientCreateWorkerId;
    const pendingCreation = this.pendingWorkerCreationsById.get(pendingKey);
    if (pendingCreation) {
      const retryRequest = this.normalizeRetryRequest(
        request,
        clientCreateWorkerId,
        task,
        pendingCreation.request,
      );
      if (!sameCreateWorkerRequest(pendingCreation.request, retryRequest)) {
        throw new Error(
          "clientCreateWorkerId conflicts with an in-flight Worker",
        );
      }
      return pendingCreation.promise;
    }

    const existingPersisted = this.host.getPersistedWorkerByCreateId(
      projectId,
      clientCreateWorkerId,
    );
    if (existingPersisted) {
      const snapshot = this.host.getWorkerSnapshot(
        projectId,
        existingPersisted.id,
      );
      if (!snapshot) {
        throw new Error("Existing Worker is not loaded");
      }
      const sourcePresetName =
        getWorkerPresetSeedName(snapshot.worker.presetId) ??
        (snapshot.worker.presetId === "custom"
          ? undefined
          : snapshot.worker.presetId);
      const existingRequest: EffectiveWorkerCreateRequest = {
        clientCreateWorkerId: existingPersisted.clientCreateWorkerId,
        task: snapshot.worker.task,
        message: existingPersisted.message ?? snapshot.worker.task,
        ...(existingPersisted.customPresetName
          ? { custom: existingPersisted.customPresetName }
          : sourcePresetName
            ? { preset: sourcePresetName }
            : {}),
        name: snapshot.worker.name,
        model: snapshot.worker.model,
        effort: snapshot.worker.effort ?? "",
        systemPrompt: snapshot.worker.prompt,
        workspaceAccess: snapshot.worker.workspaceAccess,
        ...(existingPersisted.modelContextWindow === undefined
          ? {}
          : { modelContextWindow: existingPersisted.modelContextWindow }),
        ...(existingPersisted.modelAutoCompactTokenLimit === undefined
          ? {}
          : {
              modelAutoCompactTokenLimit:
                existingPersisted.modelAutoCompactTokenLimit,
            }),
      };
      const retryRequest = this.normalizeRetryRequest(
        request,
        clientCreateWorkerId,
        task,
        existingRequest,
      );
      if (!sameCreateWorkerRequest(existingRequest, retryRequest)) {
        throw new Error(
          "clientCreateWorkerId conflicts with an existing Worker",
        );
      }
      return {
        accepted: true,
        project: snapshot.project,
        worker: snapshot.worker,
        clientCreateWorkerId,
      };
    }

    let preset: WorkerPreset | undefined;
    let effectiveFields: Omit<
      EffectiveWorkerCreateRequest,
      "clientCreateWorkerId" | "task" | "message"
    >;
    if (request.preset !== undefined && request.custom === undefined) {
      const presetName = this.requireExactName(request.preset, "preset");
      preset = await this.host.getWorkerPreset(presetName);
      if (!preset) {
        throw new Error("Unknown Worker preset: " + presetName);
      }
      const presetAutoCompactTokenLimit = validateProtocolCompactionTokenLimit(
        request.modelAutoCompactTokenLimit ?? preset.modelAutoCompactTokenLimit,
      );
      const modelChoice = request.model ?? preset.model;
      const effortChoice = request.effort ?? preset.effort;
      const workspaceAccess = request.workspaceAccess ?? preset.workspaceAccess;
      const resolvedSettings = this.host.resolveWorkerSettings(
        owner,
        modelChoice,
        effortChoice,
      );
      effectiveFields = {
        preset: preset.name,
        name: "",
        systemPrompt: this.resolveOverride(
          request.systemPrompt,
          preset.prompt,
          "system_prompt",
        ),
        model: resolvedSettings.model,
        effort: resolvedSettings.effort,
        workspaceAccess,
        ...(request.modelContextWindow === undefined &&
        preset.modelContextWindow === undefined
          ? {}
          : {
              modelContextWindow:
                request.modelContextWindow ?? preset.modelContextWindow,
            }),
        ...(presetAutoCompactTokenLimit === undefined
          ? {}
          : {
              modelAutoCompactTokenLimit: presetAutoCompactTokenLimit,
            }),
      };
    } else {
      if (request.preset !== undefined || request.custom === undefined) {
        throw new Error("Exactly one of preset or custom is required");
      }
      const customName = this.requireExactName(request.custom, "custom");
      const modelChoice = this.requireInput(request.model, "model");
      const effortChoice = this.requireInput(request.effort, "effort");
      const systemPrompt = this.requireInput(
        request.systemPrompt,
        "system_prompt",
      );
      const workspaceAccess = request.workspaceAccess;
      if (
        workspaceAccess !== "read-only" &&
        workspaceAccess !== "workspace-write"
      ) {
        throw new Error("workspaceAccess must be read-only or workspace-write");
      }
      const resolvedSettings = this.host.resolveWorkerSettings(
        owner,
        modelChoice,
        effortChoice,
      );
      // Validate before persistence; later Worker startup failures retain this draft.
      await this.host.createPendingWorkerPresetDraft({
        id: clientCreateWorkerId,
        name: customName,
        model: modelChoice,
        effort: effortChoice,
        systemPrompt,
        workspaceAccess,
        ...(modelContextWindow === undefined ? {} : { modelContextWindow }),
        ...(modelAutoCompactTokenLimit === undefined
          ? {}
          : { modelAutoCompactTokenLimit }),
        task,
        message,
        modelChoice,
        effortChoice,
      });
      effectiveFields = {
        custom: customName,
        name: "",
        model: resolvedSettings.model,
        effort: resolvedSettings.effort,
        systemPrompt,
        workspaceAccess,
        ...(modelContextWindow === undefined ? {} : { modelContextWindow }),
        ...(modelAutoCompactTokenLimit === undefined
          ? {}
          : { modelAutoCompactTokenLimit }),
      };
    }
    let normalizedRequest: EffectiveWorkerCreateRequest = {
      clientCreateWorkerId,
      task,
      message,
      ...effectiveFields,
    };

    const presetId = preset?.seedId ?? preset?.name ?? "custom";
    const nameReservation = this.host.allocateWorkerName(project.id, ownerId);
    normalizedRequest = {
      ...normalizedRequest,
      name: nameReservation.name,
    };

    let stagingPath: string | undefined;
    let workerId: string | undefined;
    let projectOperation: ProjectOperationHandle | undefined;
    try {
      this.host.assertProjectLifecycleAllowsMutation(project.id);
      const model = normalizedRequest.model;
      const effort = normalizedRequest.effort;
      const profilePrompt = normalizedRequest.systemPrompt;
      const ownerProfile = [
        "Owner: " + owner.name,
        "Prompt: " + owner.prompt,
      ].join(String.fromCharCode(10));
      const baseCommit = project.baseCommit ?? "unborn repository";
      const workspaceAccess = normalizedRequest.workspaceAccess;
      const createdWorkerId = "worker-" + shortId();
      workerId = createdWorkerId;
      const workerStagingPath = await this.host.prepareWorkerArtifactStaging(
        project.id,
        ownerId,
        createdWorkerId,
        normalizedRequest.name,
      );
      stagingPath = workerStagingPath;
      const workerTemporaryDocumentsPath =
        await this.host.prepareWorkerTemporaryDocuments(
          project.id,
          ownerId,
          createdWorkerId,
        );
      const workerConversationId = createdWorkerId + "-conversation";
      const developerInstructions = renderWorkerDeveloperInstruction({
        ownerName: owner.name,
        ownerProfile,
        baseCommit,
        workspaceAccess,
        stagingPath: workerStagingPath,
        temporaryDocumentsPath: workerTemporaryDocumentsPath,
        researchRepositoriesPath: getOwnerFlowResearchRepositoriesDir(),
        profilePrompt,
      });
      const deferred = this.host.createDeferredPromise<WorkerCreateResponse>();
      this.pendingWorkerCreationsById.set(pendingKey, {
        projectId,
        ownerId,
        clientCreateWorkerId: normalizedRequest.clientCreateWorkerId,
        request: normalizedRequest,
        promise: deferred.promise,
      });
      projectOperation = this.host.beginProjectOperation(project.id);
      let lease: WorkerCreationTransportLease | undefined;
      let binding: WorkerMcpBindingHandle | undefined;
      let createdThreadId: string | undefined;
      let workerPersisted = false;
      let initialMessageDispatchCompleted = false;

      void (async (): Promise<void> => {
        lease = await this.host.acquireWorkerCreationTransport(
          projectId,
          ownerId,
          createdWorkerId,
        );
        binding = lease.prepareMcpBinding();
        const permission = await workerPermissionForPreset({
          workspaceAccess,
          ownerWorktreePath: owner.worktreePath!,
          stagingPath: workerStagingPath,
          temporaryDocumentsPath: workerTemporaryDocumentsPath,
          presetId,
        });
        const threadStart = await lease.startThread({
          cwd: owner.worktreePath!,
          developerInstructions,
          model,
          sandbox: permission.sandbox,
          runtimeWorkspaceRoots: permission.runtimeWorkspaceRoots,
          ...(normalizedRequest.modelContextWindow === undefined
            ? {}
            : { modelContextWindow: normalizedRequest.modelContextWindow }),
          ...(normalizedRequest.modelAutoCompactTokenLimit === undefined
            ? {}
            : {
                modelAutoCompactTokenLimit:
                  normalizedRequest.modelAutoCompactTokenLimit,
              }),
        });
        const threadId = threadStart.threadId;
        createdThreadId = threadId;
        if (binding && lease.runtimeKind === "app-server") {
          binding.register(threadId);
        }

        const createdAt = nowIso(this.host.now);
        const workerPersistedRecord: PersistedWorkerV1 = {
          id: createdWorkerId,
          clientCreateWorkerId: normalizedRequest.clientCreateWorkerId,
          ownerId,
          name: normalizedRequest.name,
          task: normalizedRequest.task,
          message: normalizedRequest.message,
          ...(normalizedRequest.custom
            ? { customPresetName: normalizedRequest.custom }
            : {}),
          prompt: profilePrompt,
          presetId,
          ...(preset ? { sourcePresetRecordId: preset.recordId } : {}),
          model,
          effort,
          ...(normalizedRequest.modelContextWindow === undefined
            ? {}
            : { modelContextWindow: normalizedRequest.modelContextWindow }),
          ...(normalizedRequest.modelAutoCompactTokenLimit === undefined
            ? {}
            : {
                modelAutoCompactTokenLimit:
                  normalizedRequest.modelAutoCompactTokenLimit,
              }),
          threadId,
          runtimeKind: threadStart.runtimeKind ?? lease.runtimeKind,
          ...(threadStart.protocolRef
            ? { protocolRef: threadStart.protocolRef }
            : {}),
          workspaceAccess,
          createdAt,
          developerContext: {
            developerInstructions,
            provenance: "thread-start",
          },
        };

        const initialMessage: PersistedQueuedMessageV1 = {
          version: 1,
          clientUserMessageId:
            normalizedRequest.clientCreateWorkerId + ":message",
          targetKind: "agent",
          targetId: createdWorkerId,
          projectId,
          conversationId: workerConversationId,
          threadId,
          body: normalizedRequest.message,
          sender: { kind: "owner", name: owner.name },
          dispatchMode: "queue",
          createdAt,
        };

        await this.host.persistCreatedWorker(
          projectId,
          workerPersistedRecord,
          initialMessage,
        );
        workerPersisted = true;

        const workerView = createWorker(workerPersistedRecord);
        const workerConversation = createWorkerConversation(
          workerConversationId,
          workerView.name,
          workerView.id,
        );
        const nextProject = this.host.publishCreatedWorker({
          projectId,
          ownerId,
          persistedWorker: workerPersistedRecord,
          worker: workerView,
          conversation: workerConversation,
        });
        if (!nextProject) {
          throw new Error("Project disappeared while creating a Worker");
        }

        if (lease.runtimeKind === "app-server") {
          this.host.applyWorkerThreadSnapshot(
            projectId,
            createdWorkerId,
            threadStart.thread,
            false,
          );
        }

        await this.host.dispatchCreatedWorkerMessage(
          projectId,
          createdWorkerId,
          initialMessage,
        );
        initialMessageDispatchCompleted = true;

        const refreshedProject =
          await this.host.refreshProjectGitStatus(projectId);
        const refreshedWorker = refreshedProject?.workers?.find(
          (worker) => worker.id === createdWorkerId,
        );
        deferred.resolve({
          accepted: true,
          project: refreshedProject ?? nextProject,
          worker: refreshedWorker ?? workerView,
          clientCreateWorkerId: normalizedRequest.clientCreateWorkerId,
        });
      })()
        .catch(async (error) => {
          const visibleMessage = formatAppServerError(error);
          binding?.discard();
          if (!workerPersisted && lease && createdThreadId) {
            try {
              await lease.unsubscribeThread(createdThreadId);
            } catch (cleanupError) {
              await this.host.log({
                severity: "error",
                component: "runtime",
                event: "worker.create.thread.cleanup.failed",
                requestId: context.requestId,
                projectId,
                detail: clipText(
                  cleanupError instanceof Error
                    ? cleanupError.message
                    : "Failed to unsubscribe unpersisted Worker thread",
                ),
              });
            }
          }
          if (!workerPersisted) {
            try {
              await this.host.removeWorkerArtifactStaging(
                projectId,
                ownerId,
                createdWorkerId,
                normalizedRequest.name,
              );
            } catch (cleanupError) {
              await this.host.log({
                severity: "error",
                component: "runtime",
                event: "worker.create.staging.cleanup.failed",
                requestId: context.requestId,
                projectId,
                detail: clipText(
                  cleanupError instanceof Error
                    ? cleanupError.message
                    : "Failed to remove unpersisted Worker staging",
                ),
              });
            }
            try {
              await this.host.removeWorkerTemporaryDocuments(
                projectId,
                ownerId,
                createdWorkerId,
              );
            } catch (cleanupError) {
              await this.host.log({
                severity: "error",
                component: "runtime",
                event: "worker.create.temporary-documents.cleanup.failed",
                requestId: context.requestId,
                projectId,
                detail: clipText(
                  cleanupError instanceof Error
                    ? cleanupError.message
                    : "Failed to remove unpersisted Worker temporary documents",
                ),
              });
            }
          }
          if (workerPersisted && !initialMessageDispatchCompleted) {
            const snapshot = this.host.getWorkerSnapshot(
              projectId,
              createdWorkerId,
            );
            if (snapshot) {
              await this.host.updateWorkerRuntime(projectId, createdWorkerId, {
                status: "Error",
                runtimeError: visibleMessage,
              });
              await this.host.enqueueWorkerMessageToOwner({
                projectId,
                ownerId,
                workerId: createdWorkerId,
                messageId:
                  "worker-start:" +
                  createdWorkerId +
                  ":" +
                  normalizedRequest.clientCreateWorkerId,
                body: "Could not start Worker turn: " + visibleMessage,
                workerError: true,
              });
            }
          }
          await this.host.log({
            severity: "error",
            component: "runtime",
            event: "worker.create.failed",
            requestId: context.requestId,
            projectId,
            ownerId,
            detail: visibleMessage,
          });
          deferred.reject(new Error(visibleMessage));
        })
        .finally(() => {
          nameReservation.release();
          this.pendingWorkerCreationsById.delete(pendingKey);
          if (projectOperation) {
            this.host.finishProjectOperation(projectOperation);
          }
        });

      return deferred.promise;
    } catch (error) {
      this.pendingWorkerCreationsById.delete(pendingKey);
      if (projectOperation) {
        this.host.finishProjectOperation(projectOperation);
      }
      if (stagingPath && workerId) {
        try {
          await this.host.removeWorkerArtifactStaging(
            project.id,
            ownerId,
            workerId,
            normalizedRequest.name,
          );
        } catch (cleanupError) {
          await this.host.log({
            severity: "error",
            component: "runtime",
            event: "worker.create.staging.cleanup.failed",
            requestId: context.requestId,
            projectId,
            detail: clipText(
              cleanupError instanceof Error
                ? cleanupError.message
                : "Failed to remove synchronously created Worker staging",
            ),
          });
        }
      }
      if (workerId) {
        try {
          await this.host.removeWorkerTemporaryDocuments(
            project.id,
            ownerId,
            workerId,
          );
        } catch (cleanupError) {
          await this.host.log({
            severity: "error",
            component: "runtime",
            event: "worker.create.temporary-documents.cleanup.failed",
            requestId: context.requestId,
            projectId,
            detail: clipText(
              cleanupError instanceof Error
                ? cleanupError.message
                : "Failed to remove synchronously created Worker temporary documents",
            ),
          });
        }
      }
      throw error;
    } finally {
      if (!this.pendingWorkerCreationsById.has(pendingKey)) {
        nameReservation.release();
      }
    }
  }
}
