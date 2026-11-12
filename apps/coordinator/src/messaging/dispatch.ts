import type {
  AgentStatus,
  PersistedQueuedMessageV1,
  PersistedMessageSenderV1,
  PersistedUserMessageOutcomeV1,
  RemoveQueuedMessageResponse,
  RetryQueuedMessageResponse,
  SendMessageResponse,
  TemporarySessionStatus,
  UserDispatchMode,
} from "@ownerflow/shared";
import {
  AppServerRequestError,
  formatAppServerError,
} from "../app-server/client";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import { nowIso } from "../support/identity";

export type MessageDispatchTarget =
  | { kind: "agent"; projectId: string; agentId: string }
  | { kind: "temporary-session"; sessionId: string };

export interface MessageDispatchMessageTarget {
  target: MessageDispatchTarget;
  body: string;
  sender?: PersistedMessageSenderV1;
  dispatchMode?: UserDispatchMode;
}

export interface QueueTargetSnapshot {
  target: MessageDispatchTarget;
  exists: boolean;
  open: boolean;
  status: AgentStatus | TemporarySessionStatus | undefined;
  activeTurnId: string | undefined;
  runtimeError: string | undefined;
  closePending: boolean;
  workerClosePending?: boolean;
  pendingAction: boolean;
  pendingCompaction: boolean;
  ownerMutationBusy: boolean;
}

export type QueueReadiness =
  { ready: true } | { ready: false; message: string };

export interface QueueTerminalErrorSnapshot {
  runtimeError: string;
  terminalError: {
    turnId: string;
    message: string;
    phase: "pending" | "final";
  } | null;
}

export type QueueRetryReadiness =
  | { ready: true; terminalError?: QueueTerminalErrorSnapshot }
  | { ready: false; message: string };

export interface MessageDispatchProjectOperation {
  readonly projectId: string;
  readonly promise: Promise<void>;
}

export interface MessageDispatchControllerHost {
  assertAcceptingRequests(): void;
  assertAppServerAvailable(): void;
  isShuttingDown(): boolean;

  getTargetSnapshot(
    target: MessageDispatchTarget,
  ): QueueTargetSnapshot | undefined;
  getDispatchReadiness(target: MessageDispatchTarget): QueueReadiness;
  getRetryReadiness(
    target: MessageDispatchTarget,
    record: PersistedQueuedMessageV1,
  ): QueueRetryReadiness;
  clearTerminalErrorIfUnchanged(
    record: PersistedQueuedMessageV1,
    expected: QueueTerminalErrorSnapshot,
  ): Promise<boolean>;

  beginProjectQueueOperation(
    projectId: string,
  ): MessageDispatchProjectOperation;
  finishProjectQueueOperation(operation: MessageDispatchProjectOperation): void;

  findQueuedMessage(
    clientUserMessageId: string,
  ): PersistedQueuedMessageV1 | undefined;
  findUserMessageOutcome(
    clientUserMessageId: string,
  ): PersistedUserMessageOutcomeV1 | undefined;
  listQueuedMessages(
    target: MessageDispatchTarget,
  ): readonly PersistedQueuedMessageV1[];
  persistQueuedMessage(record: PersistedQueuedMessageV1): Promise<void>;
  persistAcceptedUserMessageOutcome(
    outcome: PersistedUserMessageOutcomeV1,
  ): Promise<void>;
  persistAcceptedQueuedMessageMarker(
    outcome: PersistedUserMessageOutcomeV1,
  ): Promise<void>;
  updateQueuedMessageRetryState(
    record: PersistedQueuedMessageV1,
    patch: {
      requiresRetry: boolean;
      error?: string;
      outcomeUnknown?: boolean;
    },
  ): Promise<void>;
  removeQueuedMessage(record: PersistedQueuedMessageV1): Promise<void>;

  restoreQueuedAgentMessage(
    record: PersistedQueuedMessageV1,
    error?: string,
  ): void;
  restoreQueuedTemporaryMessage(
    record: PersistedQueuedMessageV1,
    error?: string,
  ): void;
  updateQueuedAgentMessageTimeline(
    record: PersistedQueuedMessageV1,
    requiresRetry: boolean,
    error?: string,
    outcomeUnknown?: boolean,
  ): void;
  updateQueuedTemporaryMessageTimeline(
    record: PersistedQueuedMessageV1,
    requiresRetry: boolean,
    error?: string,
    outcomeUnknown?: boolean,
  ): void;
  recordQueuedAgentMessageTimeline(record: PersistedQueuedMessageV1): void;
  recordQueuedTemporaryMessageTimeline(record: PersistedQueuedMessageV1): void;
  removeQueuedAgentMessageTimeline(record: PersistedQueuedMessageV1): void;
  removeQueuedTemporaryMessageTimeline(record: PersistedQueuedMessageV1): void;

  dispatchQueuedMessage(record: PersistedQueuedMessageV1): Promise<void>;
  dispatchSteeredQueuedMessage(
    record: PersistedQueuedMessageV1,
    expectedTurnId: string,
  ): Promise<SendMessageResponse>;
  now(): Date;
  log(record: CoordinatorLogRecord): Promise<void>;
}

interface QueuedMessageTargetOperation {
  kind: "dispatch" | "retry" | "remove" | "steer";
  clientUserMessageId: string;
  promise: Promise<unknown>;
}

export class MessageDispatchController {
  private readonly queuedMessageOperationsByTarget = new Map<
    string,
    QueuedMessageTargetOperation
  >();
  private readonly completedQueuedMessageRemovals = new Set<string>();
  private readonly pendingAcceptedUserMessagesByClientId = new Map<
    string,
    PersistedUserMessageOutcomeV1
  >();
  private readonly pausedTargets = new Set<string>();

  constructor(private readonly host: MessageDispatchControllerHost) {}

  async persistUncertainAgentMessage(input: {
    project: { id: string };
    owner: { id: string; threadId?: string };
    conversationId: string;
    clientUserMessageId: string;
    body: string;
    dispatchMode?: UserDispatchMode;
    sender?: PersistedMessageSenderV1;
    error: string;
  }): Promise<void> {
    if (!input.owner.threadId) {
      throw new Error("Agent thread is not available");
    }
    const existing = this.findPersistedQueuedMessage(input.clientUserMessageId);
    if (existing) {
      this.restoreQueuedAgentMessage(existing, input.error);
      return;
    }
    const record: PersistedQueuedMessageV1 = {
      version: 1,
      clientUserMessageId: input.clientUserMessageId,
      targetKind: "agent",
      targetId: input.owner.id,
      projectId: input.project.id,
      conversationId: input.conversationId,
      threadId: input.owner.threadId,
      body: input.body,
      ...(input.sender ? { sender: input.sender } : {}),
      dispatchMode: "queue",
      requestedDispatchMode: input.dispatchMode ?? "queue",
      createdAt: nowIso(this.host.now),
      requiresRetry: true,
      error: input.error,
      outcomeUnknown: true,
    };
    await this.persistQueuedMessage(record);
    const saved = this.findPersistedQueuedMessage(record.clientUserMessageId);
    if (!saved) return;
    this.recordQueuedMessageTimeline(saved);
    this.restoreQueuedAgentMessage(saved, input.error);
    this.pauseTarget({
      kind: "agent",
      projectId: input.project.id,
      agentId: input.owner.id,
    });
  }

  pausePendingTargets(targets: readonly MessageDispatchTarget[]): void {
    for (const target of targets) {
      this.pauseTarget(target);
    }
  }

  pauseTarget(target: MessageDispatchTarget): void {
    this.pausedTargets.add(this.queuedMessageTargetKey(target));
  }

  resumeTarget(target: MessageDispatchTarget): void {
    this.pausedTargets.delete(this.queuedMessageTargetKey(target));
  }

  isTargetPaused(target: MessageDispatchTarget): boolean {
    return this.pausedTargets.has(this.queuedMessageTargetKey(target));
  }

  findPersistedQueuedMessage(
    clientUserMessageId: string,
  ): PersistedQueuedMessageV1 | undefined {
    return this.host.findQueuedMessage(clientUserMessageId);
  }

  findPersistedUserMessageOutcome(
    clientUserMessageId: string,
  ): PersistedUserMessageOutcomeV1 | undefined {
    return this.host.findUserMessageOutcome(clientUserMessageId);
  }

  acceptedMessageForResend(
    clientUserMessageId: string,
  ): PersistedUserMessageOutcomeV1 | undefined {
    return this.acceptedOutcomeForClient(clientUserMessageId);
  }

  messageTargetMatches(
    record: {
      targetKind: "agent" | "temporary-session";
      targetId: string;
      projectId?: string;
      body: string;
      sender?: PersistedMessageSenderV1;
      dispatchMode: UserDispatchMode;
      requestedDispatchMode?: UserDispatchMode;
      artifactReferences?: string[];
    },
    target: MessageDispatchMessageTarget,
  ): boolean {
    const persistedTarget = this.targetFromMessageRecord(record);
    return Boolean(
      persistedTarget &&
      this.sameTarget(persistedTarget, target.target) &&
      record.body === target.body &&
      this.sameSender(record.sender, target.sender) &&
      (record.requestedDispatchMode ?? record.dispatchMode) ===
        (target.dispatchMode ?? "queue"),
    );
  }

  queuedMessageResponse(record: PersistedQueuedMessageV1): SendMessageResponse {
    return {
      accepted: true,
      clientUserMessageId: record.clientUserMessageId,
      dispatchMode: record.requestedDispatchMode ?? "queue",
      outcome: "queued",
      queued: true,
    };
  }

  persistedOutcomeResponse(
    record: PersistedUserMessageOutcomeV1,
  ): SendMessageResponse {
    return {
      accepted: true,
      ...(record.turnId ? { turnId: record.turnId } : {}),
      clientUserMessageId: record.clientUserMessageId,
      dispatchMode: record.requestedDispatchMode ?? record.dispatchMode,
      outcome: record.outcome,
      queued: false,
    };
  }

  queuedMessageForTarget(
    target: MessageDispatchTarget,
  ): PersistedQueuedMessageV1 | undefined {
    return this.queuedMessagesForTarget(target)[0];
  }

  queuedMessagesForTarget(
    target: MessageDispatchTarget,
  ): Array<PersistedQueuedMessageV1> {
    return Array.from(this.host.listQueuedMessages(target));
  }

  hasQueuedMessageForTarget(target: MessageDispatchTarget): boolean {
    return this.queuedMessagesForTarget(target).length > 0;
  }

  hasQueueOperation(target: MessageDispatchTarget): boolean {
    return this.queuedMessageOperationsByTarget.has(
      this.queuedMessageTargetKey(target),
    );
  }

  async persistQueuedMessage(record: PersistedQueuedMessageV1): Promise<void> {
    const target = this.targetFromPersistedRecord(record);
    if (!target) {
      throw new Error("Queued message target is incomplete");
    }
    const existingQueued = this.findPersistedQueuedMessage(
      record.clientUserMessageId,
    );
    const existingOutcome = this.findPersistedUserMessageOutcome(
      record.clientUserMessageId,
    );
    if (existingQueued || existingOutcome) {
      const existing = existingQueued ?? existingOutcome;
      if (existing && this.samePersistedMessageIdentity(existing, record)) {
        return;
      }
      throw new Error("clientUserMessageId conflicts with an existing message");
    }
    this.completedQueuedMessageRemovals.delete(
      this.queuedMessageTargetKey(target) +
        "\u0000" +
        record.clientUserMessageId,
    );
    const operation =
      target.kind === "agent"
        ? this.host.beginProjectQueueOperation(target.projectId)
        : undefined;
    try {
      await this.host.persistQueuedMessage(record);
    } finally {
      if (operation) {
        this.host.finishProjectQueueOperation(operation);
      }
    }
  }

  async enqueueMessage(
    record: PersistedQueuedMessageV1,
    options: { resumeTarget?: boolean } = {},
  ): Promise<SendMessageResponse> {
    const target = this.targetFromPersistedRecord(record);
    if (!target) {
      throw new Error("Queued message target is incomplete");
    }
    await this.persistQueuedMessage(record);
    const saved = this.findPersistedQueuedMessage(record.clientUserMessageId);
    if (!saved) {
      throw new Error("Queued message was not persisted");
    }
    this.recordQueuedMessageTimeline(saved);
    if (options.resumeTarget ?? saved.sender?.kind !== "worker") {
      this.resumeTarget(target);
    }
    const head = this.queuedMessageForTarget(target);
    if (head?.clientUserMessageId !== record.clientUserMessageId) {
      void this.maybeDispatchNextQueuedMessage(target);
      return this.queuedMessageResponse(saved);
    }
    const targetOperation = this.queuedMessageOperationsByTarget.get(
      this.queuedMessageTargetKey(target),
    );
    if (
      targetOperation?.kind === "dispatch" &&
      targetOperation.clientUserMessageId === record.clientUserMessageId
    ) {
      await targetOperation.promise;
    } else {
      await this.maybeDispatchNextQueuedMessage(target);
    }
    const outcome = this.findPersistedUserMessageOutcome(
      record.clientUserMessageId,
    );
    if (outcome) {
      return this.persistedOutcomeResponse(outcome);
    }
    const remaining = this.findPersistedQueuedMessage(
      record.clientUserMessageId,
    );
    if (!remaining) {
      throw new Error("Queued message disappeared during dispatch");
    }
    if (remaining.requiresRetry) {
      throw new Error(remaining.error ?? "Queued message dispatch failed");
    }
    return this.queuedMessageResponse(remaining);
  }

  async persistAcceptedUserMessage(
    record: PersistedUserMessageOutcomeV1,
  ): Promise<void> {
    this.pendingAcceptedUserMessagesByClientId.set(
      record.clientUserMessageId,
      record,
    );
    try {
      await this.host.persistAcceptedUserMessageOutcome(record);
    } catch (error) {
      await this.persistAcceptedQueuedMessageMarker(record).catch(
        async (markerError: unknown) => {
          await this.host.log({
            severity: "error",
            component: "runtime",
            event: "message.queue.accepted-marker.persist.failed",
            projectId: record.projectId,
            ownerId:
              record.targetKind === "agent" ? record.targetId : undefined,
            sessionId:
              record.targetKind === "temporary-session"
                ? record.targetId
                : undefined,
            itemId: record.clientUserMessageId,
            detail:
              markerError instanceof Error
                ? markerError.message
                : "Failed to persist accepted queued message marker",
          });
        },
      );
      throw error;
    }
    if (
      this.pendingAcceptedUserMessagesByClientId.get(
        record.clientUserMessageId,
      ) === record
    ) {
      this.pendingAcceptedUserMessagesByClientId.delete(
        record.clientUserMessageId,
      );
    }
  }

  private async persistAcceptedQueuedMessageMarker(
    record: PersistedUserMessageOutcomeV1,
  ): Promise<void> {
    if (record.dispatchMode !== "queue" || !record.turnId) {
      return;
    }
    const queued = this.findPersistedQueuedMessage(record.clientUserMessageId);
    if (!queued || !this.samePersistedMessageIdentity(queued, record)) {
      return;
    }
    await this.host.persistAcceptedQueuedMessageMarker(record);
  }

  async finalizePendingAcceptedMessagesForTarget(
    target: MessageDispatchTarget,
  ): Promise<void> {
    const pending = Array.from(
      this.pendingAcceptedUserMessagesByClientId.values(),
    ).filter((record) => {
      const recordTarget = this.targetFromPersistedRecord(record);
      return Boolean(recordTarget && this.sameTarget(recordTarget, target));
    });
    for (const record of pending) {
      try {
        await this.persistAcceptedUserMessage(record);
      } catch (error) {
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "message.accepted.outcome.finalize.failed",
          projectId: target.kind === "agent" ? target.projectId : undefined,
          ownerId: target.kind === "agent" ? target.agentId : undefined,
          sessionId:
            target.kind === "temporary-session" ? target.sessionId : undefined,
          itemId: record.clientUserMessageId,
          detail: formatAppServerError(error),
        });
      }
    }
  }

  recordQueuedMessageTimeline(record: PersistedQueuedMessageV1): void {
    if (record.targetKind === "agent") {
      this.host.recordQueuedAgentMessageTimeline(record);
    } else {
      this.host.recordQueuedTemporaryMessageTimeline(record);
    }
  }

  restoreQueuedAgentMessage(
    record: PersistedQueuedMessageV1,
    error?: string,
  ): void {
    if (record.targetKind !== "agent" || !record.projectId) {
      return;
    }
    const acceptedOutcome = this.acceptedOutcomeFromQueuedMessage(record);
    if (acceptedOutcome) {
      this.pendingAcceptedUserMessagesByClientId.set(
        record.clientUserMessageId,
        acceptedOutcome,
      );
    }
    this.host.restoreQueuedAgentMessage(record, error);
  }

  restoreQueuedTemporaryMessage(
    record: PersistedQueuedMessageV1,
    error?: string,
  ): void {
    if (record.targetKind !== "temporary-session") {
      return;
    }
    const acceptedOutcome = this.acceptedOutcomeFromQueuedMessage(record);
    if (acceptedOutcome) {
      this.pendingAcceptedUserMessagesByClientId.set(
        record.clientUserMessageId,
        acceptedOutcome,
      );
    }
    this.host.restoreQueuedTemporaryMessage(record, error);
  }

  restoreQueuedMessageTimeline(
    targets: readonly MessageDispatchTarget[],
    error?: string,
  ): void {
    for (const target of targets) {
      for (const record of this.host.listQueuedMessages(target)) {
        if (record.targetKind === "agent") {
          this.restoreQueuedAgentMessage(record, error ?? record.error);
        } else {
          this.restoreQueuedTemporaryMessage(record, error ?? record.error);
        }
      }
    }
  }

  async finalizeRecoveredAcceptedQueuedMessages(): Promise<void> {
    const pending = Array.from(
      this.pendingAcceptedUserMessagesByClientId.values(),
    );
    for (const record of pending) {
      const target = this.targetFromPersistedRecord(record);
      if (!target) {
        continue;
      }
      if (this.host.getTargetSnapshot(target)?.activeTurnId === record.turnId) {
        continue;
      }
      try {
        await this.persistAcceptedUserMessage(record);
        void this.maybeDispatchNextQueuedMessage(target);
      } catch (error) {
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "message.accepted.outcome.recovery.failed",
          projectId: target.kind === "agent" ? target.projectId : undefined,
          ownerId: target.kind === "agent" ? target.agentId : undefined,
          sessionId:
            target.kind === "temporary-session" ? target.sessionId : undefined,
          itemId: record.clientUserMessageId,
          detail: formatAppServerError(error),
        });
      }
    }
  }

  private acceptedOutcomeFromQueuedMessage(
    record: PersistedQueuedMessageV1,
  ): PersistedUserMessageOutcomeV1 | undefined {
    if (!record.acceptedTurnId) {
      return undefined;
    }
    return {
      version: 1,
      clientUserMessageId: record.clientUserMessageId,
      targetKind: record.targetKind,
      targetId: record.targetId,
      ...(record.projectId ? { projectId: record.projectId } : {}),
      body: record.body,
      ...(record.sender ? { sender: record.sender } : {}),
      dispatchMode: "queue",
      ...(record.requestedDispatchMode
        ? { requestedDispatchMode: record.requestedDispatchMode }
        : {}),
      ...(record.artifactReferences
        ? { artifactReferences: [...record.artifactReferences] }
        : {}),
      outcome: "accepted",
      turnId: record.acceptedTurnId,
      createdAt: record.createdAt,
    };
  }

  private acceptedOutcomeForClient(
    clientUserMessageId: string,
  ): PersistedUserMessageOutcomeV1 | undefined {
    const pending =
      this.pendingAcceptedUserMessagesByClientId.get(clientUserMessageId);
    if (pending) {
      return pending;
    }
    const persistedOutcome =
      this.findPersistedUserMessageOutcome(clientUserMessageId);
    if (persistedOutcome?.outcome === "accepted") {
      return persistedOutcome;
    }
    const queued = this.findPersistedQueuedMessage(clientUserMessageId);
    return queued ? this.acceptedOutcomeFromQueuedMessage(queued) : undefined;
  }

  private targetFromMessageRecord(record: {
    targetKind: "agent" | "temporary-session";
    targetId: string;
    projectId?: string;
  }): MessageDispatchTarget | undefined {
    if (record.targetKind === "agent") {
      return record.projectId
        ? {
            kind: "agent",
            projectId: record.projectId,
            agentId: record.targetId,
          }
        : undefined;
    }
    return { kind: "temporary-session", sessionId: record.targetId };
  }

  private targetFromPersistedRecord(
    record: PersistedQueuedMessageV1 | PersistedUserMessageOutcomeV1,
  ): MessageDispatchTarget | undefined {
    return this.targetFromMessageRecord(record);
  }

  private sameTarget(
    left: MessageDispatchTarget,
    right: MessageDispatchTarget,
  ): boolean {
    if (left.kind !== right.kind) {
      return false;
    }
    return left.kind === "agent"
      ? right.kind === "agent" &&
          left.projectId === right.projectId &&
          left.agentId === right.agentId
      : right.kind === "temporary-session" &&
          left.sessionId === right.sessionId;
  }

  private samePersistedMessageIdentity(
    record: PersistedQueuedMessageV1 | PersistedUserMessageOutcomeV1,
    other: PersistedQueuedMessageV1 | PersistedUserMessageOutcomeV1,
  ): boolean {
    const recordTarget = this.targetFromPersistedRecord(record);
    const otherTarget = this.targetFromPersistedRecord(other);
    return Boolean(
      recordTarget &&
      otherTarget &&
      this.sameTarget(recordTarget, otherTarget) &&
      record.body === other.body &&
      this.sameSender(record.sender, other.sender) &&
      (record.requestedDispatchMode ?? record.dispatchMode) ===
        (other.requestedDispatchMode ?? other.dispatchMode) &&
      this.sameStringArray(record.artifactReferences, other.artifactReferences),
    );
  }

  private sameStringArray(
    left: readonly string[] | undefined,
    right: readonly string[] | undefined,
  ): boolean {
    return (
      (left?.length ?? 0) === (right?.length ?? 0) &&
      (left ?? []).every((value, index) => value === right?.[index])
    );
  }

  private sameSender(
    left: PersistedMessageSenderV1 | undefined,
    right: PersistedMessageSenderV1 | undefined,
  ): boolean {
    return (
      left?.kind === right?.kind &&
      left?.name === right?.name &&
      left?.workerId === right?.workerId &&
      left?.workerError === right?.workerError
    );
  }

  private queuedMessageTargetKey(target: MessageDispatchTarget): string {
    return target.kind === "agent"
      ? target.kind + ":" + target.projectId + ":" + target.agentId
      : target.kind + "::" + target.sessionId;
  }

  private isDispatchAllowed(target: MessageDispatchTarget): boolean {
    return (
      !this.host.isShuttingDown() &&
      !this.isTargetPaused(target) &&
      this.host.getDispatchReadiness(target).ready
    );
  }

  private beginQueuedMessageTargetOperation<T>(
    target: MessageDispatchTarget,
    kind: QueuedMessageTargetOperation["kind"],
    clientUserMessageId: string,
    run: () => Promise<T>,
  ): { status: "started" | "joined" | "busy"; promise?: Promise<T> } {
    const key = this.queuedMessageTargetKey(target);
    const existing = this.queuedMessageOperationsByTarget.get(key);
    if (existing) {
      if (
        existing.kind === kind &&
        existing.clientUserMessageId === clientUserMessageId
      ) {
        return {
          status: "joined",
          promise: existing.promise as Promise<T>,
        };
      }
      return { status: "busy" };
    }

    const operation: QueuedMessageTargetOperation = {
      kind,
      clientUserMessageId,
      promise: Promise.resolve(undefined),
    };
    this.queuedMessageOperationsByTarget.set(key, operation);
    const promise = Promise.resolve()
      .then(run)
      .finally(() => {
        if (this.queuedMessageOperationsByTarget.get(key) === operation) {
          this.queuedMessageOperationsByTarget.delete(key);
        }
      });
    operation.promise = promise;
    return { status: "started", promise };
  }

  async maybeDispatchNextQueuedMessage(
    target: MessageDispatchTarget,
  ): Promise<void> {
    if (!this.isDispatchAllowed(target)) {
      return;
    }
    if (this.hasQueueOperation(target)) {
      return;
    }
    const record = this.queuedMessageForTarget(target);
    if (
      !record ||
      record.requiresRetry ||
      record.outcomeUnknown ||
      record.acceptedTurnId ||
      this.pendingAcceptedUserMessagesByClientId.has(record.clientUserMessageId)
    ) {
      return;
    }
    const operation = this.beginQueuedMessageTargetOperation(
      target,
      "dispatch",
      record.clientUserMessageId,
      () => this.dispatchNextQueuedMessageUnderTargetLock(target),
    );
    if (operation.status !== "busy" && operation.promise) {
      await operation.promise;
    }
  }

  async steerQueuedMessages(
    target: MessageDispatchTarget,
  ): Promise<SendMessageResponse[]> {
    this.host.assertAcceptingRequests();
    const records = this.queuedMessagesForTarget(target);
    if (records.length === 0) {
      return [];
    }
    if (this.hasQueueOperation(target)) {
      throw new Error("Queued message operation is already in progress");
    }
    const snapshot = this.host.getTargetSnapshot(target);
    if (!snapshot?.activeTurnId) {
      throw new Error("Target turn is not active");
    }
    const operation = this.beginQueuedMessageTargetOperation(
      target,
      "steer",
      records[0]?.clientUserMessageId ?? "",
      () =>
        this.steerQueuedMessagesUnderTargetLock(
          records,
          snapshot.activeTurnId!,
        ),
    );
    if (operation.status === "busy" || !operation.promise) {
      throw new Error("Queued message operation is already in progress");
    }
    const result = await operation.promise;
    void this.maybeDispatchNextQueuedMessage(target);
    return result;
  }

  private async steerQueuedMessagesUnderTargetLock(
    records: readonly PersistedQueuedMessageV1[],
    expectedTurnId: string,
  ): Promise<SendMessageResponse[]> {
    const results: SendMessageResponse[] = [];
    for (const record of records) {
      const current = this.findPersistedQueuedMessage(
        record.clientUserMessageId,
      );
      if (!current) {
        continue;
      }
      const pendingAcceptedOutcome =
        this.pendingAcceptedUserMessagesByClientId.get(
          current.clientUserMessageId,
        );
      if (pendingAcceptedOutcome) {
        results.push(this.persistedOutcomeResponse(pendingAcceptedOutcome));
        break;
      }
      if (current.acceptedTurnId) {
        results.push({
          accepted: true,
          turnId: current.acceptedTurnId,
          clientUserMessageId: current.clientUserMessageId,
          dispatchMode: "queue",
          outcome: "accepted",
          queued: false,
        });
        break;
      }
      if (current.requiresRetry || current.outcomeUnknown) {
        results.push({
          accepted: false,
          clientUserMessageId: current.clientUserMessageId,
          dispatchMode: "steer",
          outcome: "queued",
          queued: true,
          error: current.outcomeUnknown
            ? "Delivery is uncertain; retry or remove this message before steering the queue"
            : (current.error ??
              "Retry or remove this queued message before steering the queue"),
        });
        break;
      }
      try {
        const response = await this.host.dispatchSteeredQueuedMessage(
          current,
          expectedTurnId,
        );
        results.push(response);
        if (!response.accepted || response.outcome !== "accepted") {
          break;
        }
      } catch (error) {
        const message = formatAppServerError(error);
        const outcomeUnknown =
          error instanceof AppServerRequestError &&
          error.requestOutcome === "uncertain";
        const turnChanged =
          message === "Target turn changed before queued message steer" ||
          message === "Target turn is not active";
        if (!turnChanged) {
          await this.host.updateQueuedMessageRetryState(current, {
            requiresRetry: true,
            error: message,
            outcomeUnknown,
          });
        }
        const retryable = this.findPersistedQueuedMessage(
          current.clientUserMessageId,
        );
        if (retryable && !turnChanged) {
          if (retryable.targetKind === "agent") {
            this.restoreQueuedAgentMessage(retryable, message);
          } else {
            this.restoreQueuedTemporaryMessage(retryable, message);
          }
        }
        results.push({
          accepted: false,
          clientUserMessageId: current.clientUserMessageId,
          dispatchMode: "steer",
          outcome: "queued",
          queued: true,
          error: message,
        });
        break;
      }
    }
    const attempted = new Set(
      results.map((result) => result.clientUserMessageId),
    );
    for (const record of records) {
      if (attempted.has(record.clientUserMessageId)) {
        continue;
      }
      const remaining = this.findPersistedQueuedMessage(
        record.clientUserMessageId,
      );
      if (remaining) {
        results.push(this.queuedMessageResponse(remaining));
      }
    }
    return results;
  }

  maybeDispatchQueuedMessagesForProject(
    projectId: string,
    targets: readonly MessageDispatchTarget[],
  ): void {
    if (this.host.isShuttingDown()) {
      return;
    }
    for (const target of targets) {
      if (target.kind === "agent" && target.projectId === projectId) {
        void this.maybeDispatchNextQueuedMessage(target);
      }
    }
  }

  private async dispatchNextQueuedMessageUnderTargetLock(
    target: MessageDispatchTarget,
  ): Promise<void> {
    const record = this.queuedMessageForTarget(target);
    if (
      !record ||
      record.requiresRetry ||
      record.outcomeUnknown ||
      record.acceptedTurnId ||
      this.pendingAcceptedUserMessagesByClientId.has(
        record.clientUserMessageId,
      ) ||
      !this.isDispatchAllowed(target)
    ) {
      return;
    }

    let dispatchStarted = false;
    try {
      await this.host.updateQueuedMessageRetryState(record, {
        requiresRetry: false,
        error: undefined,
        outcomeUnknown: true,
      });
      if (!this.isDispatchAllowed(target)) {
        await this.host.updateQueuedMessageRetryState(record, {
          requiresRetry: false,
          error: undefined,
          outcomeUnknown: false,
        });
        this.updateQueuedMessageRetryTimeline(record, false, undefined, false);
        return;
      }
      dispatchStarted = true;
      await this.host.dispatchQueuedMessage(record);
    } catch (error) {
      const message = formatAppServerError(error);
      if (
        this.host.isShuttingDown() &&
        !(error instanceof AppServerRequestError)
      ) {
        await this.host
          .updateQueuedMessageRetryState(record, {
            requiresRetry: false,
            error: undefined,
            outcomeUnknown: false,
          })
          .catch(() => undefined);
        this.updateQueuedMessageRetryTimeline(record, false, undefined, false);
        return;
      }
      const outcomeUnknown =
        dispatchStarted &&
        error instanceof AppServerRequestError &&
        error.requestOutcome === "uncertain";
      const pendingAcceptance = this.pendingAcceptedUserMessagesByClientId.has(
        record.clientUserMessageId,
      );
      if (!pendingAcceptance) {
        await this.host
          .updateQueuedMessageRetryState(record, {
            error: message,
            requiresRetry: true,
            outcomeUnknown,
          })
          .catch(() => undefined);
        const currentRecord = this.findPersistedQueuedMessage(
          record.clientUserMessageId,
        );
        if (currentRecord && !currentRecord.acceptedTurnId) {
          const retryableRecord = {
            ...currentRecord,
            error: message,
            requiresRetry: true,
            outcomeUnknown,
          };
          if (retryableRecord.targetKind === "agent") {
            this.restoreQueuedAgentMessage(retryableRecord, message);
          } else {
            this.restoreQueuedTemporaryMessage(retryableRecord, message);
          }
        }
      }
      await this.host.log({
        severity: "error",
        component: "runtime",
        event: pendingAcceptance
          ? "message.queue.accepted.persist.failed"
          : "message.queue.dispatch.failed",
        projectId: target.kind === "agent" ? target.projectId : undefined,
        ownerId: target.kind === "agent" ? target.agentId : undefined,
        sessionId:
          target.kind === "temporary-session" ? target.sessionId : undefined,
        itemId: record.clientUserMessageId,
        detail: message,
      });
    }
  }

  private async clearQueuedMessageRetryState(
    record: PersistedQueuedMessageV1,
  ): Promise<PersistedQueuedMessageV1> {
    const nextRecord: PersistedQueuedMessageV1 = {
      ...record,
      requiresRetry: undefined,
      error: undefined,
    };
    await this.host.updateQueuedMessageRetryState(record, {
      requiresRetry: false,
      error: undefined,
    });
    return nextRecord;
  }

  private updateQueuedMessageRetryTimeline(
    record: PersistedQueuedMessageV1,
    requiresRetry: boolean,
    error?: string,
    outcomeUnknown = record.outcomeUnknown,
  ): void {
    if (record.targetKind === "agent") {
      this.host.updateQueuedAgentMessageTimeline(
        record,
        requiresRetry,
        error,
        outcomeUnknown,
      );
    } else {
      this.host.updateQueuedTemporaryMessageTimeline(
        record,
        requiresRetry,
        error,
        outcomeUnknown,
      );
    }
  }

  private async restoreQueuedMessageRetryState(
    record: PersistedQueuedMessageV1,
  ): Promise<void> {
    if (!record.error) {
      return;
    }
    await this.host.updateQueuedMessageRetryState(record, {
      requiresRetry: true,
      error: record.error,
      outcomeUnknown: record.outcomeUnknown,
    });
    const current = this.findPersistedQueuedMessage(record.clientUserMessageId);
    if (current?.requiresRetry && current.error) {
      this.updateQueuedMessageRetryTimeline(record, true, current.error);
    }
  }

  async retryQueuedMessage(
    target: MessageDispatchTarget,
    clientUserMessageId: string,
  ): Promise<RetryQueuedMessageResponse> {
    this.host.assertAcceptingRequests();
    const acceptedOutcome = this.acceptedOutcomeForClient(clientUserMessageId);
    if (
      acceptedOutcome &&
      this.targetFromPersistedRecord(acceptedOutcome) &&
      this.sameTarget(this.targetFromPersistedRecord(acceptedOutcome)!, target)
    ) {
      return this.acceptedOutcomeResponse(clientUserMessageId, acceptedOutcome);
    }

    const outcome = this.findPersistedUserMessageOutcome(clientUserMessageId);
    if (
      outcome &&
      this.targetFromPersistedRecord(outcome) &&
      this.sameTarget(this.targetFromPersistedRecord(outcome)!, target) &&
      outcome.dispatchMode === "queue"
    ) {
      return {
        ...this.persistedOutcomeResponse(outcome),
        dispatchMode: "queue",
      };
    }

    const key = this.queuedMessageTargetKey(target);
    const existingOperation = this.queuedMessageOperationsByTarget.get(key);
    if (existingOperation) {
      if (
        existingOperation.kind === "retry" &&
        existingOperation.clientUserMessageId === clientUserMessageId
      ) {
        await existingOperation.promise;
        return this.retryQueuedMessageResponse(clientUserMessageId);
      }
      throw new Error("Queued message operation is already in progress");
    }

    const record = this.findPersistedQueuedMessage(clientUserMessageId);
    const recordTarget = record
      ? this.targetFromPersistedRecord(record)
      : undefined;
    if (!record || !recordTarget || !this.sameTarget(recordTarget, target)) {
      throw new Error("Queued message not found");
    }

    const operation = this.beginQueuedMessageTargetOperation(
      target,
      "retry",
      clientUserMessageId,
      () => this.retryQueuedMessageInternal(target, record),
    );
    if (operation.status === "busy" || !operation.promise) {
      throw new Error("Queued message operation is already in progress");
    }
    await operation.promise;
    return this.retryQueuedMessageResponse(clientUserMessageId);
  }

  private acceptedOutcomeResponse(
    clientUserMessageId: string,
    acceptedOutcome: PersistedUserMessageOutcomeV1,
  ): RetryQueuedMessageResponse {
    return {
      accepted: true,
      ...(acceptedOutcome.turnId ? { turnId: acceptedOutcome.turnId } : {}),
      clientUserMessageId,
      dispatchMode: "queue",
      outcome: "accepted",
      queued: false,
    };
  }

  private retryQueuedMessageResponse(
    clientUserMessageId: string,
  ): RetryQueuedMessageResponse {
    const acceptedWhilePersisting =
      this.acceptedOutcomeForClient(clientUserMessageId);
    if (acceptedWhilePersisting) {
      return this.acceptedOutcomeResponse(
        clientUserMessageId,
        acceptedWhilePersisting,
      );
    }
    const persistedOutcome =
      this.findPersistedUserMessageOutcome(clientUserMessageId);
    if (persistedOutcome) {
      return this.acceptedOutcomeResponse(
        clientUserMessageId,
        persistedOutcome,
      );
    }
    const remaining = this.findPersistedQueuedMessage(clientUserMessageId);
    if (!remaining) {
      throw new Error("Queued message disappeared during retry");
    }
    if (remaining.requiresRetry) {
      throw new Error(remaining.error ?? "Queued message retry failed");
    }
    return {
      ...this.queuedMessageResponse(remaining),
      dispatchMode: "queue",
    };
  }

  private async retryQueuedMessageInternal(
    target: MessageDispatchTarget,
    record: PersistedQueuedMessageV1,
  ): Promise<void> {
    this.host.assertAppServerAvailable();
    const readiness = this.host.getRetryReadiness(target, record);
    if (!readiness.ready) {
      throw new Error(readiness.message);
    }
    const terminalErrorSnapshot = readiness.terminalError;
    const matchingTerminalError = terminalErrorSnapshot !== undefined;

    if (!record.requiresRetry && !record.outcomeUnknown) {
      return;
    }

    await this.clearQueuedMessageRetryState(record);
    if (matchingTerminalError && terminalErrorSnapshot) {
      let cleared = false;
      try {
        cleared = await this.host.clearTerminalErrorIfUnchanged(
          record,
          terminalErrorSnapshot,
        );
      } catch (error) {
        await this.restoreQueuedMessageRetryState(record).catch(
          () => undefined,
        );
        throw error;
      }
      if (!cleared) {
        await this.restoreQueuedMessageRetryState(record).catch(
          () => undefined,
        );
        throw new Error("Target error changed before queued message retry");
      }
    }
    this.updateQueuedMessageRetryTimeline(record, false, undefined, false);
    this.resumeTarget(target);
    await this.dispatchNextQueuedMessageUnderTargetLock(target);
  }

  async removeQueuedMessage(
    target: MessageDispatchTarget,
    clientUserMessageId: string,
  ): Promise<RemoveQueuedMessageResponse> {
    this.host.assertAcceptingRequests();
    const key = this.queuedMessageTargetKey(target);
    const removalKey = key + "\u0000" + clientUserMessageId;
    const existingOperation = this.queuedMessageOperationsByTarget.get(key);
    if (existingOperation) {
      if (
        existingOperation.kind === "remove" &&
        existingOperation.clientUserMessageId === clientUserMessageId
      ) {
        return existingOperation.promise as Promise<RemoveQueuedMessageResponse>;
      }
      throw new Error("Queued message operation is already in progress");
    }

    const record = this.findPersistedQueuedMessage(clientUserMessageId);
    const recordTarget = record
      ? this.targetFromPersistedRecord(record)
      : undefined;
    if (!record || !recordTarget || !this.sameTarget(recordTarget, target)) {
      if (this.completedQueuedMessageRemovals.has(removalKey)) {
        return {
          accepted: true,
          clientUserMessageId,
          removed: true,
        };
      }
      throw new Error("Queued message not found");
    }
    if (
      record.acceptedTurnId ||
      this.pendingAcceptedUserMessagesByClientId.has(clientUserMessageId)
    ) {
      throw new Error("Queued message was already accepted by the provider");
    }

    const operation = this.beginQueuedMessageTargetOperation(
      target,
      "remove",
      clientUserMessageId,
      () =>
        this.removeQueuedMessageInternal(target, clientUserMessageId, record),
    );
    if (operation.status === "busy" || !operation.promise) {
      throw new Error("Queued message operation is already in progress");
    }
    const result = await operation.promise;
    this.completedQueuedMessageRemovals.add(removalKey);
    return result;
  }

  private async removeQueuedMessageInternal(
    target: MessageDispatchTarget,
    clientUserMessageId: string,
    record: PersistedQueuedMessageV1,
  ): Promise<RemoveQueuedMessageResponse> {
    await this.host.removeQueuedMessage(record);
    this.removeQueuedMessageTimeline(record);
    await this.dispatchNextQueuedMessageUnderTargetLock(target);
    return {
      accepted: true,
      clientUserMessageId,
      removed: true,
    };
  }

  private removeQueuedMessageTimeline(record: PersistedQueuedMessageV1): void {
    if (record.targetKind === "agent") {
      this.host.removeQueuedAgentMessageTimeline(record);
    } else {
      this.host.removeQueuedTemporaryMessageTimeline(record);
    }
  }
}
