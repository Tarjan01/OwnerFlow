import {
  acceptedOutcomeFromQueuedMessage,
  samePersistedMessageIdentity,
} from "./identity";
import { randomUUID } from "node:crypto";
import type {
  AgentStatus,
  PersistedQueuedMessageV1,
  PersistedMessageSenderV1,
  SteerQueuedMessageAuthor,
  PersistedOwnerContextLifecycleV1,
  PersistedUserMessageAttemptV1,
  PersistedUserMessageOutcomeV1,
  RemoveQueuedMessageResponse,
  RetryQueuedMessageResponse,
  SendMessageResponse,
  TemporarySessionStatus,
  UserDispatchMode,
  MessageImageAttachmentReference,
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

export type QueuePauseSource =
  | "recovery"
  | "recovered-interrupted"
  | "user-interruption"
  | "turn-failure"
  | "transport-failure"
  | "send-uncertain"
  | "closing"
  | "app-server-error"
  | "pending-action"
  | "compaction"
  | "other";

export interface MessageDispatchMessageTarget {
  target: MessageDispatchTarget;
  body: string;
  inlineImages?: MessageImageAttachmentReference[];
  inputKind?: PersistedQueuedMessageV1["inputKind"];
  sender?: PersistedMessageSenderV1;
  dispatchMode?: UserDispatchMode;
}

export function splitQueuedMessageBatchMembers(
  records: readonly PersistedQueuedMessageV1[],
): PersistedQueuedMessageV1[][] {
  const batches: PersistedQueuedMessageV1[][] = [];
  let ordinaryBatch: PersistedQueuedMessageV1[] = [];
  for (const record of records) {
    if (record.inputKind || record.inlineImages?.length) {
      if (ordinaryBatch.length > 0) {
        batches.push(ordinaryBatch);
        ordinaryBatch = [];
      }
      batches.push([record]);
    } else {
      ordinaryBatch.push(record);
    }
  }
  if (ordinaryBatch.length > 0) {
    batches.push(ordinaryBatch);
  }
  return batches;
}

function queuedMessageMatchesAuthor(
  record: PersistedQueuedMessageV1,
  author: SteerQueuedMessageAuthor,
): boolean {
  switch (author.kind) {
    case "user":
      return record.sender === undefined;
    case "owner":
      return record.sender?.kind === "owner";
    case "worker":
      return (
        record.sender?.kind === "worker" &&
        record.sender.workerId === author.workerId
      );
  }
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
  { ready: true } | { ready: false; message: string; gate?: string };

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

export interface OwnerContextAttemptCommit {
  projectId: string;
  ownerId: string;
  threadId: string;
  cycle: number;
  expectedBindingMessageId?: string;
  nextLifecycle?: PersistedOwnerContextLifecycleV1;
}

export interface QueuedMessageBatchDispatch {
  wireRequestId: string;
  members: readonly PersistedQueuedMessageV1[];
  persistPreparedAttempt(
    attempt: PersistedUserMessageAttemptV1,
    ownerContext?: OwnerContextAttemptCommit,
  ): Promise<boolean>;
}

export interface ProtocolAppendBatchClaim {
  members: readonly PersistedQueuedMessageV1[];
  batch: QueuedMessageBatchDispatch;
  readonly prepared: boolean;
  accept(turnId: string): Promise<void>;
  release(): void;
}

export interface MessageDispatchControllerHost {
  assertAcceptingRequests(): void;
  assertAppServerAvailable(target?: MessageDispatchTarget): void;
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
  findUserMessageAttempt(
    wireRequestId: string,
  ): PersistedUserMessageAttemptV1 | undefined;
  listQueuedMessages(
    target: MessageDispatchTarget,
  ): readonly PersistedQueuedMessageV1[];
  removeMessageImageDrafts(
    conversationId: string,
    inlineImages?: readonly MessageImageAttachmentReference[],
  ): Promise<void>;
  persistQueuedMessage(record: PersistedQueuedMessageV1): Promise<void>;
  persistQueuedMessageAttempt(
    attempt: PersistedUserMessageAttemptV1,
    ownerContext?: OwnerContextAttemptCommit,
  ): Promise<boolean>;
  persistAcceptedUserMessageOutcomes(
    outcomes: readonly PersistedUserMessageOutcomeV1[],
  ): Promise<void>;
  persistAcceptedQueuedMessageMarkers(
    outcomes: readonly PersistedUserMessageOutcomeV1[],
  ): Promise<void>;
  updateQueuedMessagesRetryState(
    records: readonly PersistedQueuedMessageV1[],
    patch: {
      requiresRetry: boolean;
      error?: string;
      outcomeUnknown?: boolean;
    },
  ): Promise<void>;
  updateQueuedMessageRetryState(
    record: PersistedQueuedMessageV1,
    patch: {
      requiresRetry: boolean;
      error?: string;
      outcomeUnknown?: boolean;
    },
  ): Promise<void>;
  removeQueuedMessages(
    records: readonly PersistedQueuedMessageV1[],
  ): Promise<PersistedQueuedMessageV1[]>;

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
  markQueuedMessagesSending(records: readonly PersistedQueuedMessageV1[]): void;
  markQueuedMessagesAccepted(
    records: readonly PersistedQueuedMessageV1[],
  ): void;

  dispatchSteeredQueuedMessage(
    record: PersistedQueuedMessageV1,
    expectedTurnId: string,
  ): Promise<SendMessageResponse>;
  canSteerActiveTurn?(target: MessageDispatchTarget, turnId: string): boolean;
  dispatchQueuedMessages(
    batch: QueuedMessageBatchDispatch,
  ): Promise<{ turnId: string }>;
  now(): Date;
  log(record: CoordinatorLogRecord): Promise<void>;
}

interface QueuedMessageTargetOperation {
  kind: "append" | "dispatch" | "retry" | "remove" | "steer" | "worker-read";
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
  private readonly pausedTargets = new Map<string, Set<QueuePauseSource>>();
  private readonly lastDispatchSkipDiagnosticByTarget = new Map<
    string,
    string
  >();
  private readonly inFlightQueuedMemberIds = new Set<string>();

  constructor(private readonly host: MessageDispatchControllerHost) {}

  isMessageDispatchInFlight(clientUserMessageId: string): boolean {
    return this.inFlightQueuedMemberIds.has(clientUserMessageId);
  }

  async persistUncertainAgentMessage(input: {
    project: { id: string };
    owner: { id: string; threadId?: string };
    conversationId: string;
    clientUserMessageId: string;
    body: string;
    dispatchMode?: UserDispatchMode;
    inputKind?: PersistedQueuedMessageV1["inputKind"];
    inlineImages?: MessageImageAttachmentReference[];
    sender?: PersistedMessageSenderV1;
    error: string;
  }): Promise<void> {
    if (!input.owner.threadId) {
      throw new Error("Agent thread is not available");
    }
    const existing = this.findPersistedQueuedMessage(input.clientUserMessageId);
    if (existing) {
      await this.host.updateQueuedMessageRetryState(existing, {
        requiresRetry: true,
        error: input.error,
        outcomeUnknown: true,
      });
      this.restoreQueuedAgentMessage(
        {
          ...existing,
          requiresRetry: true,
          error: input.error,
          outcomeUnknown: true,
        },
        input.error,
      );
      this.pauseTarget(
        {
          kind: "agent",
          projectId: input.project.id,
          agentId: input.owner.id,
        },
        "send-uncertain",
      );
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
      ...(input.inlineImages?.length
        ? { inlineImages: input.inlineImages.map((image) => ({ ...image })) }
        : {}),
      ...(input.inputKind ? { inputKind: input.inputKind } : {}),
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
    this.pauseTarget(
      {
        kind: "agent",
        projectId: input.project.id,
        agentId: input.owner.id,
      },
      "send-uncertain",
    );
  }

  pausePendingTargets(
    targets: readonly MessageDispatchTarget[],
    source: QueuePauseSource = "other",
  ): void {
    for (const target of targets) {
      this.pauseTarget(target, source);
    }
  }

  pauseTarget(
    target: MessageDispatchTarget,
    source: QueuePauseSource = "other",
  ): void {
    const key = this.queuedMessageTargetKey(target);
    const reasons = this.pausedTargets.get(key) ?? new Set<QueuePauseSource>();
    if (reasons.has(source)) {
      return;
    }
    reasons.add(source);
    this.pausedTargets.set(key, reasons);
    this.logQueuePauseDecision(target, "message.queue.paused", source);
  }

  resumeTarget(target: MessageDispatchTarget, source?: QueuePauseSource): void {
    const key = this.queuedMessageTargetKey(target);
    const reasons = this.pausedTargets.get(key);
    if (!reasons || reasons.size === 0) {
      return;
    }
    const removed = source
      ? reasons.delete(source)
        ? [source]
        : []
      : Array.from(reasons);
    if (!source) {
      reasons.clear();
    }
    if (reasons.size === 0) {
      this.pausedTargets.delete(key);
    }
    this.lastDispatchSkipDiagnosticByTarget.delete(key);
    if (removed.length > 0) {
      this.logQueuePauseDecision(
        target,
        "message.queue.resumed",
        source ?? "other",
        removed.join(","),
      );
    }
  }

  isTargetPaused(target: MessageDispatchTarget): boolean {
    return (
      (this.pausedTargets.get(this.queuedMessageTargetKey(target))?.size ?? 0) >
      0
    );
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
      inputKind?: PersistedQueuedMessageV1["inputKind"];
      sender?: PersistedMessageSenderV1;
      dispatchMode: UserDispatchMode;
      requestedDispatchMode?: UserDispatchMode;
      artifactReferences?: string[];
      inlineImages?: MessageImageAttachmentReference[];
    },
    target: MessageDispatchMessageTarget,
  ): boolean {
    const persistedTarget = this.targetFromMessageRecord(record);
    return Boolean(
      persistedTarget &&
      this.sameTarget(persistedTarget, target.target) &&
      record.body === target.body &&
      JSON.stringify(record.inlineImages ?? []) ===
        JSON.stringify(target.inlineImages ?? []) &&
      record.inputKind === target.inputKind &&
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

  hasWorkerMessageForTarget(target: MessageDispatchTarget): boolean {
    return this.queuedMessagesForTarget(target).some(
      (record) => record.sender?.kind === "worker",
    );
  }

  hasQueueOperation(target: MessageDispatchTarget): boolean {
    return this.queuedMessageOperationsByTarget.has(
      this.queuedMessageTargetKey(target),
    );
  }

  isAppendOperationInProgress(target: MessageDispatchTarget): boolean {
    return (
      this.queuedMessageOperationsByTarget.get(
        this.queuedMessageTargetKey(target),
      )?.kind === "append"
    );
  }

  private canProtocolSteerBypassOperation(
    target: MessageDispatchTarget,
    expectedTurnId: string,
  ): boolean {
    const operation = this.queuedMessageOperationsByTarget.get(
      this.queuedMessageTargetKey(target),
    );
    return (
      (!operation || operation.kind === "dispatch") &&
      this.host.canSteerActiveTurn?.(target, expectedTurnId) === true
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
        await this.host.removeMessageImageDrafts(
          record.conversationId,
          record.inlineImages,
        );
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
      await this.host.removeMessageImageDrafts(
        record.conversationId,
        record.inlineImages,
      );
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
    await this.persistAcceptedUserMessages([record]);
  }

  async persistAcceptedUserMessages(
    records: readonly PersistedUserMessageOutcomeV1[],
  ): Promise<void> {
    for (const record of records) {
      this.pendingAcceptedUserMessagesByClientId.set(
        record.clientUserMessageId,
        record,
      );
    }
    try {
      await this.host.persistAcceptedUserMessageOutcomes(records);
    } catch (error) {
      try {
        await this.host.persistAcceptedQueuedMessageMarkers(records);
      } catch (markerError) {
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "message.queue.accepted-marker.persist.failed",
          projectId: records[0]?.projectId,
          ownerId:
            records[0]?.targetKind === "agent"
              ? records[0].targetId
              : undefined,
          sessionId:
            records[0]?.targetKind === "temporary-session"
              ? records[0].targetId
              : undefined,
          itemId: records[0]?.clientUserMessageId,
          detail:
            markerError instanceof Error
              ? markerError.message
              : "Failed to persist accepted queued message marker",
        });
        throw markerError;
      }
      throw error;
    }
    for (const record of records) {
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
  }

  async finalizePendingAcceptedMessagesForTarget(
    target: MessageDispatchTarget,
  ): Promise<void> {
    const marked = this.queuedMessagesForTarget(target).filter(
      (record) => record.acceptedTurnId,
    );
    for (const record of marked) {
      const outcome = this.acceptedOutcomeFromQueuedMessage(record);
      if (
        outcome &&
        !this.pendingAcceptedUserMessagesByClientId.has(
          record.clientUserMessageId,
        )
      ) {
        this.pendingAcceptedUserMessagesByClientId.set(
          record.clientUserMessageId,
          outcome,
        );
      }
    }
    const pending = Array.from(
      this.pendingAcceptedUserMessagesByClientId.values(),
    ).filter((record) => {
      const recordTarget = this.targetFromPersistedRecord(record);
      return Boolean(recordTarget && this.sameTarget(recordTarget, target));
    });
    for (const group of this.groupAcceptedOutcomes(pending)) {
      if (!this.isCompleteAcceptedAttempt(group)) {
        continue;
      }
      const first = group[0];
      if (!first) continue;
      if (this.host.getTargetSnapshot(target)?.activeTurnId === first.turnId) {
        continue;
      }
      try {
        await this.persistAcceptedUserMessages(group);
        void this.maybeDispatchNextQueuedMessage(target);
      } catch (error) {
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "message.accepted.outcome.finalize.failed",
          projectId: target.kind === "agent" ? target.projectId : undefined,
          ownerId: target.kind === "agent" ? target.agentId : undefined,
          sessionId:
            target.kind === "temporary-session" ? target.sessionId : undefined,
          itemId: group[0]?.clientUserMessageId,
          detail: formatAppServerError(error),
        });
      }
    }
  }

  private groupAcceptedOutcomes(
    outcomes: readonly PersistedUserMessageOutcomeV1[],
  ): PersistedUserMessageOutcomeV1[][] {
    const groups = new Map<string, PersistedUserMessageOutcomeV1[]>();
    for (const outcome of outcomes) {
      const key = outcome.latestAttemptId ?? outcome.clientUserMessageId;
      const group = groups.get(key) ?? [];
      group.push(outcome);
      groups.set(key, group);
    }
    return Array.from(groups.values());
  }

  private isCompleteAcceptedAttempt(
    outcomes: readonly PersistedUserMessageOutcomeV1[],
  ): boolean {
    const attemptId = outcomes[0]?.latestAttemptId;
    if (!attemptId) {
      return outcomes.length === 1;
    }
    const attempt = this.host.findUserMessageAttempt(attemptId);
    return Boolean(
      attempt &&
      attempt.members.length === outcomes.length &&
      attempt.members.every((member) =>
        outcomes.some(
          (outcome) =>
            outcome.clientUserMessageId === member.clientUserMessageId &&
            outcome.latestAttemptId === attemptId,
        ),
      ),
    );
  }

  recordQueuedMessageTimeline(record: PersistedQueuedMessageV1): void {
    if (record.targetKind === "agent") {
      this.host.recordQueuedAgentMessageTimeline(record);
    } else {
      this.host.recordQueuedTemporaryMessageTimeline(record);
    }
  }

  queuedMessageBatchDispatch(
    members: readonly PersistedQueuedMessageV1[],
    onAttemptPersisted: () => void = () => undefined,
  ): QueuedMessageBatchDispatch {
    return {
      wireRequestId: randomUUID(),
      members,
      persistPreparedAttempt: async (attempt, ownerContext) => {
        const persisted = await this.host.persistQueuedMessageAttempt(
          attempt,
          ownerContext,
        );
        if (persisted) {
          for (const member of attempt.members) {
            await this.host.removeMessageImageDrafts(
              attempt.conversationId,
              member.inlineImages,
            );
          }
          onAttemptPersisted();
          this.host.markQueuedMessagesSending(members);
        }
        return persisted;
      },
    };
  }

  async claimProtocolAppendBatch(
    target: MessageDispatchTarget,
    expectedTurnId: string,
    clientUserMessageIds: readonly string[],
  ): Promise<ProtocolAppendBatchClaim | undefined> {
    if (
      target.kind !== "agent" ||
      clientUserMessageIds.length === 0 ||
      this.host.canSteerActiveTurn?.(target, expectedTurnId) !== true
    ) {
      return undefined;
    }

    const targetKey = this.queuedMessageTargetKey(target);
    const existingOperation =
      this.queuedMessageOperationsByTarget.get(targetKey);
    if (existingOperation) {
      if (
        existingOperation.kind !== "dispatch" ||
        this.host.canSteerActiveTurn?.(target, expectedTurnId) !== true
      ) {
        return undefined;
      }
      await existingOperation.promise.catch(() => undefined);
      if (
        this.queuedMessageOperationsByTarget.has(targetKey) ||
        this.host.canSteerActiveTurn?.(target, expectedTurnId) !== true
      ) {
        return undefined;
      }
    }

    const appendableIds = new Set(clientUserMessageIds);
    const members: PersistedQueuedMessageV1[] = [];
    for (const record of this.queuedMessagesForTarget(target)) {
      if (
        !appendableIds.has(record.clientUserMessageId) ||
        this.isQueueBlocked(record) ||
        this.isMessageDispatchInFlight(record.clientUserMessageId) ||
        record.inputKind !== undefined ||
        record.inlineImages?.length
      ) {
        break;
      }
      members.push(record);
    }
    if (members.length === 0) return undefined;

    let releaseOperation: (() => void) | undefined;
    let resolveOperation!: () => void;
    const operationPromise = new Promise<void>((resolve) => {
      resolveOperation = resolve;
    });
    const firstClientId = members[0]!.clientUserMessageId;
    const operation = this.beginQueuedMessageTargetOperation(
      target,
      "append",
      firstClientId,
      () => operationPromise,
    );
    if (operation.status !== "started") return undefined;
    releaseOperation = resolveOperation;

    for (const member of members) {
      this.inFlightQueuedMemberIds.add(member.clientUserMessageId);
    }
    let attemptPersisted = false;
    let released = false;
    let accepted = false;
    const batch = this.queuedMessageBatchDispatch(members, () => {
      attemptPersisted = true;
    });
    const release = () => {
      if (released) return;
      released = true;
      for (const member of members) {
        this.inFlightQueuedMemberIds.delete(member.clientUserMessageId);
      }
      releaseOperation?.();
    };

    return {
      members,
      batch,
      get prepared() {
        return attemptPersisted;
      },
      accept: async (turnId) => {
        if (accepted) return;
        if (!attemptPersisted) {
          throw new Error("Protocol append attempt is not persisted");
        }
        accepted = true;
        try {
          const attemptedMembers = members.map(
            (member) =>
              this.findPersistedQueuedMessage(member.clientUserMessageId) ??
              member,
          );
          await this.persistAcceptedAttempt(attemptedMembers, turnId);
        } finally {
          release();
        }
      },
      release,
    };
  }

  private async persistAcceptedAttempt(
    records: readonly PersistedQueuedMessageV1[],
    turnId: string,
  ): Promise<void> {
    const attemptIds = new Set(records.map((record) => record.latestAttemptId));
    if (attemptIds.size !== 1 || !records[0]?.latestAttemptId) {
      throw new Error("Queued message attempt is not persisted");
    }
    const attempt = this.host.findUserMessageAttempt(
      records[0].latestAttemptId,
    );
    if (!attempt) {
      throw new Error("Queued message attempt evidence is unavailable");
    }
    const acceptedAt =
      records.find((record) => record.acceptedAt)?.acceptedAt ??
      nowIso(this.host.now);
    const acceptedRecords = records.map((record) => ({
      ...record,
      acceptedAt: record.acceptedAt ?? acceptedAt,
    }));
    const acceptedRecordsById = new Map(
      acceptedRecords.map((record) => [record.clientUserMessageId, record]),
    );
    const outcomes = attempt.members.map((member) => ({
      version: 1 as const,
      clientUserMessageId: member.clientUserMessageId,
      targetKind: attempt.targetKind,
      targetId: attempt.targetId,
      ...(attempt.projectId ? { projectId: attempt.projectId } : {}),
      body: member.body,
      ...(member.inlineImages?.length
        ? { inlineImages: member.inlineImages.map((image) => ({ ...image })) }
        : {}),
      ...(member.inputKind ? { inputKind: member.inputKind } : {}),
      ...(member.sender ? { sender: member.sender } : {}),
      dispatchMode: "queue" as const,
      ...(member.requestedDispatchMode
        ? { requestedDispatchMode: member.requestedDispatchMode }
        : {}),
      ...(member.artifactReferences
        ? { artifactReferences: [...member.artifactReferences] }
        : {}),
      outcome: "accepted" as const,
      turnId,
      createdAt: member.createdAt,
      acceptedAt: acceptedRecordsById.get(member.clientUserMessageId)!
        .acceptedAt,
      latestAttemptId: attempt.wireRequestId,
    }));
    this.host.markQueuedMessagesAccepted(acceptedRecords);
    await this.persistAcceptedUserMessages(outcomes);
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
    const byTarget = new Map<string, MessageDispatchTarget>();
    for (const outcome of this.pendingAcceptedUserMessagesByClientId.values()) {
      const target = this.targetFromPersistedRecord(outcome);
      if (target) {
        byTarget.set(this.queuedMessageTargetKey(target), target);
      }
    }
    for (const target of byTarget.values()) {
      const pending = Array.from(
        this.pendingAcceptedUserMessagesByClientId.values(),
      ).filter((record) => {
        const recordTarget = this.targetFromPersistedRecord(record);
        return Boolean(recordTarget && this.sameTarget(recordTarget, target));
      });
      for (const group of this.groupAcceptedOutcomes(pending)) {
        const first = group[0];
        if (!first || !this.isCompleteAcceptedAttempt(group)) continue;
        if (
          this.host.getTargetSnapshot(target)?.activeTurnId === first.turnId
        ) {
          continue;
        }
        try {
          await this.persistAcceptedUserMessages(group);
          void this.maybeDispatchNextQueuedMessage(target);
        } catch (error) {
          await this.host.log({
            severity: "error",
            component: "runtime",
            event: "message.accepted.outcome.recovery.failed",
            projectId: target.kind === "agent" ? target.projectId : undefined,
            ownerId: target.kind === "agent" ? target.agentId : undefined,
            sessionId:
              target.kind === "temporary-session"
                ? target.sessionId
                : undefined,
            itemId: first.clientUserMessageId,
            detail: formatAppServerError(error),
          });
          throw error;
        }
      }
    }
  }

  private acceptedOutcomeFromQueuedMessage(
    record: PersistedQueuedMessageV1,
  ): PersistedUserMessageOutcomeV1 | undefined {
    return acceptedOutcomeFromQueuedMessage(
      record,
      record.latestAttemptId
        ? this.host.findUserMessageAttempt(record.latestAttemptId)
        : undefined,
    );
  }

  forgetRecoveredAcceptedMessages(clientIds: readonly string[]): void {
    for (const clientId of clientIds)
      this.pendingAcceptedUserMessagesByClientId.delete(clientId);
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
    return samePersistedMessageIdentity(record, other);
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

  private queuedMessageHeadStatus(
    record: PersistedQueuedMessageV1 | undefined,
  ): string {
    if (!record) {
      return "empty";
    }
    if (record.outcomeUnknown) {
      return "outcome-unknown";
    }
    if (record.requiresRetry) {
      return "requires-retry";
    }
    if (record.acceptedTurnId) {
      return "accepted";
    }
    return "queued";
  }

  private logQueuePauseDecision(
    target: MessageDispatchTarget,
    event: "message.queue.paused" | "message.queue.resumed",
    source: QueuePauseSource,
    removedSources?: string,
  ): void {
    const head = this.queuedMessageForTarget(target);
    const detail = [
      "headStatus=" + this.queuedMessageHeadStatus(head),
      ...(removedSources ? ["removed=" + removedSources] : []),
    ].join(" ");
    void this.host
      .log({
        severity: "info",
        component: "runtime",
        event,
        projectId: target.kind === "agent" ? target.projectId : undefined,
        ownerId: target.kind === "agent" ? target.agentId : undefined,
        sessionId:
          target.kind === "temporary-session" ? target.sessionId : undefined,
        itemId: head?.clientUserMessageId,
        category: source,
        detail,
      })
      .catch(() => undefined);
  }

  private logDispatchSkipped(
    target: MessageDispatchTarget,
    head: PersistedQueuedMessageV1,
    gate: string,
  ): void {
    const targetKey = this.queuedMessageTargetKey(target);
    const diagnosticKey = head.clientUserMessageId + "\u0000" + gate;
    if (
      this.lastDispatchSkipDiagnosticByTarget.get(targetKey) === diagnosticKey
    ) {
      return;
    }
    this.lastDispatchSkipDiagnosticByTarget.set(targetKey, diagnosticKey);
    while (this.lastDispatchSkipDiagnosticByTarget.size > 256) {
      const oldest = this.lastDispatchSkipDiagnosticByTarget
        .keys()
        .next().value;
      if (typeof oldest !== "string") {
        break;
      }
      this.lastDispatchSkipDiagnosticByTarget.delete(oldest);
    }
    void this.host
      .log({
        severity: "info",
        component: "runtime",
        event: "message.queue.dispatch.skipped",
        projectId: target.kind === "agent" ? target.projectId : undefined,
        ownerId: target.kind === "agent" ? target.agentId : undefined,
        sessionId:
          target.kind === "temporary-session" ? target.sessionId : undefined,
        itemId: head.clientUserMessageId,
        category: gate,
        detail: "headStatus=" + this.queuedMessageHeadStatus(head),
      })
      .catch(() => undefined);
  }

  private dispatchBlock(
    target: MessageDispatchTarget,
  ): { gate: string } | undefined {
    if (this.host.isShuttingDown()) {
      return { gate: "shutting-down" };
    }
    const reasons = this.pausedTargets.get(this.queuedMessageTargetKey(target));
    if (reasons && reasons.size > 0) {
      return { gate: "paused:" + Array.from(reasons).join(",") };
    }
    const readiness = this.host.getDispatchReadiness(target);
    return readiness.ready
      ? undefined
      : { gate: "readiness:" + (readiness.gate ?? "not-ready") };
  }

  private isDispatchAllowed(target: MessageDispatchTarget): boolean {
    return this.dispatchBlock(target) === undefined;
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
    const head = this.queuedMessageForTarget(target);
    if (!head) {
      this.lastDispatchSkipDiagnosticByTarget.delete(
        this.queuedMessageTargetKey(target),
      );
      return;
    }
    if (this.host.getTargetSnapshot(target)?.pendingCompaction) {
      return;
    }
    const block = this.dispatchBlock(target);
    if (block) {
      this.logDispatchSkipped(target, head, block.gate);
      return;
    }
    if (this.hasQueueOperation(target)) {
      return;
    }
    const operation = this.beginQueuedMessageTargetOperation(
      target,
      "dispatch",
      head.clientUserMessageId,
      () => this.dispatchNextQueuedMessageUnderTargetLock(target),
    );
    if (operation.status !== "busy" && operation.promise) {
      await operation.promise;
    }
    if (
      !this.host.isShuttingDown() &&
      !this.hasQueueOperation(target) &&
      this.isDispatchAllowed(target)
    ) {
      const next = this.queuedMessageForTarget(target);
      if (next && !this.isQueueBlocked(next)) {
        await this.maybeDispatchNextQueuedMessage(target);
      }
    }
  }

  async steerQueuedMessages(
    target: MessageDispatchTarget,
    author?: SteerQueuedMessageAuthor,
  ): Promise<SendMessageResponse[]> {
    this.host.assertAcceptingRequests();
    const candidates = this.queuedMessagesForTarget(target).filter((record) =>
      author ? queuedMessageMatchesAuthor(record, author) : true,
    );
    const snapshot = this.host.getTargetSnapshot(target);
    if (snapshot?.pendingCompaction) {
      throw new Error(
        "Wait for context compaction to finish before steering queued messages",
      );
    }
    if (!snapshot?.activeTurnId) {
      throw new Error("Target turn is not active");
    }
    const protocolBatch = this.canProtocolSteerBypassOperation(
      target,
      snapshot.activeTurnId,
    );
    if (this.hasQueueOperation(target) && !protocolBatch) {
      throw new Error("Queued message operation is already in progress");
    }
    const records = protocolBatch
      ? candidates.filter(
          (record) =>
            !this.isMessageDispatchInFlight(record.clientUserMessageId),
        )
      : candidates;
    if (records.length === 0) return [];
    if (this.hasQueueOperation(target)) {
      const result = await this.steerQueuedMessagesUnderTargetLock(
        records,
        snapshot.activeTurnId,
        protocolBatch,
      );
      if (!author) void this.maybeDispatchNextQueuedMessage(target);
      return result;
    }
    const operation = this.beginQueuedMessageTargetOperation(
      target,
      "steer",
      records[0]?.clientUserMessageId ?? "",
      () =>
        this.steerQueuedMessagesUnderTargetLock(
          records,
          snapshot.activeTurnId!,
          protocolBatch,
        ),
    );
    if (operation.status === "busy" || !operation.promise) {
      throw new Error("Queued message operation is already in progress");
    }
    const result = await operation.promise;
    if (!author) {
      void this.maybeDispatchNextQueuedMessage(target);
    }
    return result;
  }

  private async steerQueuedMessagesUnderTargetLock(
    records: readonly PersistedQueuedMessageV1[],
    expectedTurnId: string,
    protocolBatch: boolean,
  ): Promise<SendMessageResponse[]> {
    const results: SendMessageResponse[] = [];
    type SettledSteer = { response: SendMessageResponse } | { error: unknown };
    const submitted: Array<{
      record: PersistedQueuedMessageV1;
      promise: Promise<SettledSteer>;
    }> = [];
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
        if (protocolBatch) {
          // Only the confirmed same-turn Protocol path needs all eligible
          // Steers submitted before awaiting acceptance. Observe rejection
          // immediately while preserving FIFO settlement below.
          const promise = this.host.dispatchSteeredQueuedMessage(
            current,
            expectedTurnId,
          );
          submitted.push({
            record: current,
            promise: promise.then<SettledSteer, SettledSteer>(
              (response) => ({ response }),
              (error: unknown) => ({ error }),
            ),
          });
        } else {
          const response = await this.host.dispatchSteeredQueuedMessage(
            current,
            expectedTurnId,
          );
          results.push(response);
          if (!response.accepted || response.outcome !== "accepted") break;
        }
      } catch (error) {
        results.push(await this.recoverSteerDispatchFailure(current, error));
        break;
      }
    }
    for (const { record, promise } of submitted) {
      const settled = await promise;
      if ("response" in settled) {
        results.push(settled.response);
      } else {
        results.push(
          await this.recoverSteerDispatchFailure(record, settled.error),
        );
      }
    }
    const recordOrder = new Map(
      records.map((record, index) => [record.clientUserMessageId, index]),
    );
    results.sort(
      (left, right) =>
        (recordOrder.get(left.clientUserMessageId) ?? Number.MAX_SAFE_INTEGER) -
        (recordOrder.get(right.clientUserMessageId) ?? Number.MAX_SAFE_INTEGER),
    );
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

  private async recoverSteerDispatchFailure(
    current: PersistedQueuedMessageV1,
    error: unknown,
  ): Promise<SendMessageResponse> {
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
    return {
      accepted: false,
      clientUserMessageId: current.clientUserMessageId,
      dispatchMode: "steer",
      outcome: "queued",
      queued: true,
      error: message,
    };
  }

  async maybeDispatchQueuedMessagesForProject(
    projectId: string,
    targets: readonly MessageDispatchTarget[],
  ): Promise<void> {
    if (this.host.isShuttingDown()) {
      return;
    }
    await Promise.all(
      targets
        .filter(
          (target) => target.kind === "agent" && target.projectId === projectId,
        )
        .map((target) => this.maybeDispatchNextQueuedMessage(target)),
    );
  }

  private async dispatchNextQueuedMessageUnderTargetLock(
    target: MessageDispatchTarget,
    forcedMembers?: readonly PersistedQueuedMessageV1[],
  ): Promise<void> {
    const initialHead =
      forcedMembers?.[0] ?? this.queuedMessageForTarget(target);
    await this.reconcileAcceptedMessagesUnderTargetLock(target);
    const initialBlock = this.dispatchBlock(target);
    if (initialBlock) {
      if (initialHead) {
        this.logDispatchSkipped(target, initialHead, initialBlock.gate);
      }
      return;
    }

    const queued = forcedMembers ?? this.queuedMessagesForTarget(target);
    const head = queued[0];
    if (!head) {
      this.lastDispatchSkipDiagnosticByTarget.delete(
        this.queuedMessageTargetKey(target),
      );
      return;
    }
    if (this.isQueueBlocked(head)) {
      this.logDispatchSkipped(target, head, "fifo-barrier");
      return;
    }
    const availableMembers: PersistedQueuedMessageV1[] = [];
    for (const record of queued) {
      if (this.isQueueBlocked(record)) {
        break;
      }
      availableMembers.push(record);
    }
    const members = splitQueuedMessageBatchMembers(availableMembers)[0] ?? [];
    if (members.length === 0) {
      this.logDispatchSkipped(target, head, "fifo-barrier");
      return;
    }

    this.lastDispatchSkipDiagnosticByTarget.delete(
      this.queuedMessageTargetKey(target),
    );
    for (const record of members) {
      this.inFlightQueuedMemberIds.add(record.clientUserMessageId);
    }
    let dispatchStarted = false;
    try {
      const batch = this.queuedMessageBatchDispatch(members, () => {
        dispatchStarted = true;
      });
      const { turnId } = await this.host.dispatchQueuedMessages(batch);
      const attemptedMembers = members.map(
        (record) =>
          this.findPersistedQueuedMessage(record.clientUserMessageId) ?? record,
      );
      await this.persistAcceptedAttempt(attemptedMembers, turnId);
    } catch (error) {
      const message = formatAppServerError(error);
      if (
        this.host.isShuttingDown() &&
        !(error instanceof AppServerRequestError)
      ) {
        await this.host
          .updateQueuedMessagesRetryState(members, {
            requiresRetry: false,
            error: undefined,
            outcomeUnknown: false,
          })
          .catch(() => undefined);
        for (const record of members) {
          this.updateQueuedMessageRetryTimeline(
            record,
            false,
            undefined,
            false,
          );
        }
        return;
      }
      const outcomeUnknown =
        dispatchStarted &&
        error instanceof AppServerRequestError &&
        error.requestOutcome === "uncertain";
      const pendingAcceptance = members.some((record) =>
        this.pendingAcceptedUserMessagesByClientId.has(
          record.clientUserMessageId,
        ),
      );
      this.pauseTarget(
        target,
        outcomeUnknown || pendingAcceptance ? "send-uncertain" : "turn-failure",
      );
      if (!pendingAcceptance) {
        await this.host
          .updateQueuedMessagesRetryState(members, {
            error: message,
            requiresRetry: true,
            outcomeUnknown,
          })
          .catch(() => undefined);
        for (const record of members) {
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
        itemId: members[0]?.clientUserMessageId,
        detail: message,
      });
    } finally {
      for (const record of members) {
        this.inFlightQueuedMemberIds.delete(record.clientUserMessageId);
      }
    }
  }

  private isQueueBlocked(record: PersistedQueuedMessageV1): boolean {
    return Boolean(
      record.requiresRetry ||
      record.outcomeUnknown ||
      record.acceptedTurnId ||
      this.pendingAcceptedUserMessagesByClientId.has(
        record.clientUserMessageId,
      ),
    );
  }

  private async reconcileAcceptedMessagesUnderTargetLock(
    target: MessageDispatchTarget,
  ): Promise<void> {
    for (const record of this.queuedMessagesForTarget(target)) {
      if (!record.acceptedTurnId) continue;
      const outcome = this.acceptedOutcomeFromQueuedMessage(record);
      if (
        outcome &&
        !this.pendingAcceptedUserMessagesByClientId.has(
          record.clientUserMessageId,
        )
      ) {
        this.pendingAcceptedUserMessagesByClientId.set(
          record.clientUserMessageId,
          outcome,
        );
      }
    }
    const pending = Array.from(
      this.pendingAcceptedUserMessagesByClientId.values(),
    ).filter((record) => {
      const recordTarget = this.targetFromPersistedRecord(record);
      return Boolean(recordTarget && this.sameTarget(recordTarget, target));
    });
    for (const group of this.groupAcceptedOutcomes(pending)) {
      const first = group[0];
      if (
        !first ||
        !this.isCompleteAcceptedAttempt(group) ||
        this.host.getTargetSnapshot(target)?.activeTurnId === first.turnId
      ) {
        continue;
      }
      try {
        await this.persistAcceptedUserMessages(group);
      } catch (error) {
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "message.accepted.outcome.finalize.failed",
          projectId: target.kind === "agent" ? target.projectId : undefined,
          ownerId: target.kind === "agent" ? target.agentId : undefined,
          sessionId:
            target.kind === "temporary-session" ? target.sessionId : undefined,
          itemId: first.clientUserMessageId,
          detail: formatAppServerError(error),
        });
      }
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
    const head = this.queuedMessageForTarget(target);
    if (head?.clientUserMessageId !== record.clientUserMessageId) {
      throw new Error(
        "Retry follows FIFO order. Resolve or remove the messages ahead of this one first.",
      );
    }
    this.host.assertAppServerAvailable(target);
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
    await this.dispatchNextQueuedMessageUnderTargetLock(target, [
      this.retrySnapshot(record),
    ]);
  }

  private retrySnapshot(
    record: PersistedQueuedMessageV1,
  ): PersistedQueuedMessageV1 {
    const attempt = record.latestAttemptId
      ? this.host.findUserMessageAttempt(record.latestAttemptId)
      : undefined;
    const member = attempt?.members.find(
      (entry) => entry.clientUserMessageId === record.clientUserMessageId,
    );
    return {
      ...record,
      ...(member
        ? {
            body: member.body,
            inlineImages: member.inlineImages
              ? member.inlineImages.map((image) => ({ ...image }))
              : undefined,
            inputKind: member.inputKind,
            sender: member.sender,
            dispatchMode: member.dispatchMode,
            requestedDispatchMode: member.requestedDispatchMode,
            artifactReferences: member.artifactReferences
              ? [...member.artifactReferences]
              : undefined,
            createdAt: member.createdAt,
          }
        : {}),
      requiresRetry: undefined,
      error: undefined,
      outcomeUnknown: undefined,
      acceptedTurnId: undefined,
    };
  }

  async takeQueuedWorkerMessages(
    target: MessageDispatchTarget,
    workerId: string,
  ): Promise<PersistedQueuedMessageV1[]> {
    this.host.assertAcceptingRequests();
    const key = this.queuedMessageTargetKey(target);
    for (
      let previous = this.queuedMessageOperationsByTarget.get(key);
      previous;
      previous = this.queuedMessageOperationsByTarget.get(key)
    ) {
      await previous.promise.catch(() => undefined);
    }

    const records = this.queuedMessagesForTarget(target).filter(
      (record) =>
        record.sender?.kind === "worker" &&
        record.sender.workerId === workerId &&
        !record.outcomeUnknown &&
        !this.isMessageDispatchInFlight(record.clientUserMessageId) &&
        !this.acceptedOutcomeForClient(record.clientUserMessageId),
    );
    if (records.length === 0) return [];

    const operation = this.beginQueuedMessageTargetOperation(
      target,
      "worker-read",
      workerId,
      async () => {
        const removed = await this.host.removeQueuedMessages(records);
        for (const record of removed) this.removeQueuedMessageTimeline(record);
        return removed;
      },
    );
    try {
      return await operation.promise!;
    } finally {
      void this.maybeDispatchNextQueuedMessage(target);
    }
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
    if (this.isMessageDispatchInFlight(clientUserMessageId)) {
      throw new Error("Queued message is already being dispatched");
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
    await this.host.removeQueuedMessages([record]);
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
