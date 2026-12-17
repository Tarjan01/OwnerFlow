import type {
  Agent,
  ConversationTokenUsageSample,
  PersistedCompactionMarkerV1,
  ProviderTokenUsage,
  ProviderTokenUsageBreakdown,
  TimelineActionItem,
  TimelineItem,
} from "@ownerflow/shared";
import {
  formatAppServerError,
  formatAppServerErrorInfo,
  getAppServerErrorInfo,
  redactAppServerErrorText,
  type AppServerErrorInfo,
  type AppServerHandlers,
} from "./client";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import { appServerErrorActivityId, nowIso } from "../support/identity";
import {
  clipText,
  getArray,
  getBoolean,
  getRecord,
  getRequestIdValue,
  getNumber,
  getString,
  normalizeRequestId,
  type JsonRecord,
} from "../support/json";
import { createCompactionActivity } from "../project/state";
import {
  normalizeActionRequest,
  normalizeThreadItem,
  normalizeThreadStatus,
} from "./protocol";
import type { ProjectOperationHandle } from "../project/lifecycle";
import type {
  TemporaryAppServerNotice,
  TemporaryThreadContext,
} from "../temporary/controller";
import type { WorkerTerminalErrorSnapshot } from "../worker/controller";
import type { QueuePauseSource } from "../messaging/dispatch";

export interface AppServerOwnerContext {
  projectId: string;
  ownerId: string;
  ownerKind: Agent["kind"];
  ownerName: string;
  conversationId: string;
  threadId?: string;
  activeTurnId?: string;
  parentOwnerId?: string;
  status: Agent["status"];
}

export type AutomaticCompactionTarget =
  | { kind: "agent"; projectId: string; agentId: string }
  | { kind: "temporary-session"; sessionId: string };

export interface AutomaticCompactionIdentity {
  target: AutomaticCompactionTarget;
  threadId: string;
  turnId: string;
  itemId: string;
}

export interface AutomaticCompactionTerminalIdentity {
  target: AutomaticCompactionTarget;
  threadId: string;
  turnId: string;
  itemId?: string;
}

interface AppServerRequestRejector {
  reject(
    id: string | number,
    error: { code: number; message: string; data?: unknown },
  ): Promise<void>;
}

interface AppServerTransportFailure {
  failureMessage: string;
  runtimeMessage: string;
  runtimeDetail: string;
  stopCapturedTransport(): void;
}

const TOKEN_USAGE_BREAKDOWN_FIELDS = [
  "totalTokens",
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
] as const;

function normalizeTokenUsageBreakdown(
  value: unknown,
): ProviderTokenUsageBreakdown | undefined {
  const record = getRecord(value);
  if (!record) {
    return undefined;
  }
  const values = TOKEN_USAGE_BREAKDOWN_FIELDS.map((field) =>
    getNumber(record[field]),
  );
  if (values.some((entry) => entry === undefined || !Number.isFinite(entry))) {
    return undefined;
  }
  return {
    totalTokens: values[0]!,
    inputTokens: values[1]!,
    cachedInputTokens: values[2]!,
    cacheWriteInputTokens: values[3]!,
    outputTokens: values[4]!,
    reasoningOutputTokens: values[5]!,
  };
}

function normalizeTokenUsage(
  params: JsonRecord,
  receiptTime: string,
): ConversationTokenUsageSample | undefined {
  const threadId = getString(params.threadId);
  const turnId = getString(params.turnId);
  const rawUsage = getRecord(params.tokenUsage);
  if (!threadId || !turnId || !rawUsage) {
    return undefined;
  }
  const total = normalizeTokenUsageBreakdown(rawUsage.total);
  const last = normalizeTokenUsageBreakdown(rawUsage.last);
  const modelContextWindow =
    rawUsage.modelContextWindow === null
      ? null
      : getNumber(rawUsage.modelContextWindow);
  if (
    !total ||
    !last ||
    (modelContextWindow !== null &&
      (modelContextWindow === undefined ||
        !Number.isFinite(modelContextWindow)))
  ) {
    return undefined;
  }
  const tokenUsage: ProviderTokenUsage = {
    total,
    last,
    modelContextWindow,
  };
  return {
    threadId,
    turnId,
    tokenUsage,
    receiptTime,
    freshness: "fresh",
  };
}

function recordHasCompactionItem(record: JsonRecord): boolean {
  return (getArray(record.items) ?? []).some((item) => {
    const itemRecord = getRecord(item);
    return getString(itemRecord?.type) === "contextCompaction";
  });
}

function activeCompactionItem(record: JsonRecord): JsonRecord | undefined {
  const status = getString(record.status);
  if (
    status === "completed" ||
    status === "failed" ||
    status === "interrupted"
  ) {
    return undefined;
  }
  return (getArray(record.items) ?? []).map(getRecord).find((item) => {
    if (!item || getString(item.type) !== "contextCompaction") {
      return false;
    }
    const itemStatus = getString(item.status);
    return (
      itemStatus !== "completed" &&
      itemStatus !== "failed" &&
      itemStatus !== "interrupted"
    );
  });
}

function compactionItemId(record: JsonRecord): string | undefined {
  const item = (getArray(record.items) ?? [])
    .map(getRecord)
    .find((item) => getString(item?.type) === "contextCompaction");
  return getString(item?.id);
}

export interface AppServerRouterHost {
  isAcceptingAppServerEvents(): boolean;
  now: () => Date;
  captureIncomingRequestRejector(): AppServerRequestRejector | undefined;
  beginTransportFailure(
    message: string,
    detail: string,
  ): AppServerTransportFailure | undefined;
  reportHandlerFailure(
    kind: "request" | "notification",
    visibleMessage: string,
  ): void;
  setAppServerFailureRuntime(message: string, detail: string): void;
  log(record: CoordinatorLogRecord): Promise<void>;

  findOwnerContextByThreadId(
    threadId: string,
  ): AppServerOwnerContext | undefined;
  findOwnerContextByActiveTurnId(
    turnId: string,
  ): AppServerOwnerContext | undefined;
  findOwnerContextByTimelineItemId(
    itemId: string,
  ): AppServerOwnerContext | undefined;
  findOwnerTimelineItemById(itemId: string): TimelineItem | undefined;
  findSoleOwnerContext(): AppServerOwnerContext | undefined;
  findTemporaryContextFromParams(
    params: JsonRecord,
  ): TemporaryThreadContext | undefined;
  findTemporaryContextByThreadId(
    threadId: string,
  ): TemporaryThreadContext | undefined;
  tokenUsage: {
    recordOwner(
      context: AppServerOwnerContext,
      sample: ConversationTokenUsageSample,
    ): void;
    recordTemporary(
      context: TemporaryThreadContext,
      sample: ConversationTokenUsageSample,
    ): void;
    invalidateOwner(context: AppServerOwnerContext, turnId: string): void;
    invalidateTemporary(context: TemporaryThreadContext, turnId: string): void;
  };
  pendingCompactionThreadIdForTurn(turnId: string): string | undefined;
  pendingCompactionThreadIdForItem(itemId: string): string | undefined;

  actions: {
    recordOwnerAction(
      context: AppServerOwnerContext,
      action: TimelineActionItem,
      requestId: string | number,
    ): string;
    resolveOwnerAction(requestId: string): void;
    recordTemporaryAction(
      context: TemporaryThreadContext,
      action: TimelineActionItem,
      requestId: string | number,
    ): string;
    resolveTemporaryAction(sessionId: string, requestId: string | number): void;
    maybeAutoRespond?(
      actionId: string,
      action: TimelineActionItem,
      requestId: string | number,
      params: JsonRecord,
    ): void;
  };
  owner: {
    revertedThread?(threadId: string): void;
    applyThreadSnapshot(
      context: AppServerOwnerContext,
      thread: JsonRecord,
    ): void;
    applyTurnSnapshot(context: AppServerOwnerContext, turn: JsonRecord): void;
    updateStatus(ownerId: string, status: Agent["status"]): void;
    getTerminalError(ownerId: string): WorkerTerminalErrorSnapshot | undefined;
    setTerminalError(ownerId: string, value: WorkerTerminalErrorSnapshot): void;
    clearTerminalError(ownerId: string): void;
    setError(
      ownerId: string,
      message: string,
      options?: { clearActiveTurnId?: boolean },
    ): void;
    upsertItem(
      projectId: string,
      conversationId: string,
      item: TimelineItem,
    ): void;
    appendItemText(
      projectId: string,
      conversationId: string,
      itemId: string,
      delta: string,
      turnId?: string,
    ): void;
    updateFileChange(
      projectId: string,
      conversationId: string,
      itemId: string,
      changes: unknown[],
    ): void;
    refreshGitStatus(projectId: string): Promise<void>;
    resolveTurnWaiter(ownerId: string, turnId: string): void;
  };
  worker: {
    applyThreadSnapshot(
      context: AppServerOwnerContext,
      thread: JsonRecord,
    ): void;
    applyTurnSnapshot(context: AppServerOwnerContext, turn: JsonRecord): void;
    handleTurnCompleted(
      projectId: string,
      workerId: string,
      turn: JsonRecord,
      turnId: string | undefined,
    ): Promise<void>;
    clearErrorOnNewTurnContent(
      projectId: string,
      workerId: string,
      turnId: string,
    ): void;
    enqueueTurnOperation(
      workerId: string,
      operation: () => Promise<void>,
    ): Promise<void>;
    handleAppServerFailure(message: string): void;
  };
  temporary: {
    applyThreadSnapshot(sessionId: string, thread: JsonRecord): void;
    applyTurnSnapshot(sessionId: string, turn: JsonRecord): void;
    completeTurn(
      sessionId: string,
      turn: JsonRecord,
      turnId: string,
      matchesActiveTurn: boolean,
    ): Promise<void>;
    applyThreadStatusChanged(sessionId: string, params: JsonRecord): void;
    upsertItem(sessionId: string, item: TimelineItem): void;
    appendItemText(
      sessionId: string,
      itemId: string,
      delta: string,
    ): TimelineItem | undefined;
    updateFileChange(
      sessionId: string,
      itemId: string,
      changes: unknown[],
    ): void;
    recordNotice(
      sessionId: string,
      notice: TemporaryAppServerNotice,
    ): Promise<void>;
    failActiveSessions(message: string): void;
  };
  compaction: {
    hasPendingForOwnerThread?(ownerId: string, threadId: string): boolean;
    bindTurn(
      ownerId: string,
      threadId: string,
      turnId: string | undefined,
    ): void;
    isPendingOperationTurn(
      ownerId: string,
      threadId: string,
      turnId: string | undefined,
    ): boolean;
    observeTurn(
      ownerId: string,
      threadId: string,
      turnId: string | undefined,
      status: string | undefined,
      error?: string,
    ): Promise<void>;
    observeItem(
      ownerId: string,
      threadId: string,
      turnId: string | undefined,
      itemId: string,
      completed: boolean,
    ): Promise<boolean>;
    resolveProviderMarker(
      projectId: string,
      ownerId: string,
      threadId: string,
      itemId: string,
    ): Promise<PersistedCompactionMarkerV1 | undefined>;
    rejectAllPending(message: string): Promise<void>;
  };
  automaticCompaction?: {
    begin(identity: AutomaticCompactionIdentity): void;
    complete(identity: AutomaticCompactionIdentity): void;
    completeTurn(identity: AutomaticCompactionTerminalIdentity): void;
  };
  queue: {
    finalizeAcceptedAgentMessages(
      projectId: string,
      agentId: string,
    ): Promise<void>;
    pauseAgentTarget(
      projectId: string,
      agentId: string,
      source?: QueuePauseSource,
    ): void;
    dispatchProjectMessages(projectId: string): Promise<void>;
  };
  settleWorkgroupTurn(
    projectId: string,
    ownerId: string,
    agentId: string,
    turnId: string,
  ): void;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(operation: ProjectOperationHandle): void;
  rejectPendingProjectCloses(message: string): void;
  rejectPendingOwnerTurns(message: string): void;
}

interface OwnerThreadLifecycleLane {
  tail: Promise<void>;
  lastObservedTurnId?: string;
}

export class AppServerRouter {
  private readonly tokenUsageThreadState = new Map<
    string,
    {
      invalidatingTurnId?: string;
      observedOrdinaryTurnId?: string;
    }
  >();
  private readonly ownerThreadLifecycleLanes = new Map<
    string,
    OwnerThreadLifecycleLane
  >();

  constructor(private readonly host: AppServerRouterHost) {}

  private threadTokenUsageState(threadId: string): {
    invalidatingTurnId?: string;
    observedOrdinaryTurnId?: string;
  } {
    const current = this.tokenUsageThreadState.get(threadId);
    if (current) {
      return current;
    }
    const created = {};
    this.tokenUsageThreadState.set(threadId, created);
    return created;
  }

  private rememberCompactionTurn(threadId: string, turnId: string): boolean {
    const state = this.threadTokenUsageState(threadId);
    if (state.invalidatingTurnId === turnId) {
      return false;
    }
    state.invalidatingTurnId = turnId;
    state.observedOrdinaryTurnId = undefined;
    return true;
  }

  private rememberOrdinaryTurn(threadId: string, turnId: string): void {
    const state = this.threadTokenUsageState(threadId);
    if (state.invalidatingTurnId === turnId) {
      return;
    }
    state.observedOrdinaryTurnId = turnId;
  }

  private acceptsTokenUsage(threadId: string, turnId: string): boolean {
    const state = this.tokenUsageThreadState.get(threadId);
    return (
      state === undefined ||
      state.invalidatingTurnId === undefined ||
      state.observedOrdinaryTurnId === turnId
    );
  }

  private canObserveCompactionItem(
    threadId: string,
    turnId: string,
    activeTurnId: string | undefined,
    pendingTurn: boolean,
    pendingItem: boolean,
  ): boolean {
    if (pendingTurn || pendingItem || activeTurnId === turnId) {
      return true;
    }
    const state = this.tokenUsageThreadState.get(threadId);
    if (!state) {
      return true;
    }
    if (state.invalidatingTurnId !== undefined) {
      return state.invalidatingTurnId === turnId;
    }
    return state.observedOrdinaryTurnId === undefined;
  }

  runOwnerThreadRequestBarrier(
    threadId: string,
    operation: (lastObservedTurnId: string | undefined) => void,
  ): Promise<void> {
    const lane = this.ownerThreadLifecycleLane(threadId);
    return this.enqueueOwnerThreadLifecycle(lane, () => {
      if (!this.host.isAcceptingAppServerEvents()) {
        throw new Error("App Server is not accepting events");
      }
      operation(lane.lastObservedTurnId);
    });
  }

  afterOwnerThreadLifecycle(threadId: string, operation: () => void): void {
    const lane = this.ownerThreadLifecycleLane(threadId);
    void this.enqueueOwnerThreadLifecycle(lane, operation).catch(
      (error: unknown) =>
        this.host.reportHandlerFailure(
          "notification",
          formatAppServerError(error),
        ),
    );
  }

  createHandlers(): AppServerHandlers {
    return {
      onRequest: (message) => {
        void this.handleRequest(message).catch((error: unknown) =>
          this.host.reportHandlerFailure(
            "request",
            formatAppServerError(error),
          ),
        );
      },
      onNotification: (message) => {
        void this.handleNotification(message).catch((error: unknown) =>
          this.host.reportHandlerFailure(
            "notification",
            formatAppServerError(error),
          ),
        );
      },
      onProtocolError: (detail) => {
        const visibleDetail = formatAppServerError(
          detail,
          "App Server protocol failed",
        );
        void this.host.log({
          severity: "error",
          component: "app-server",
          event: "protocol.error",
          detail: visibleDetail,
        });
        this.handleTransportFailure("Protocol error", visibleDetail, true);
      },
      onStderr: (chunk) => {
        void this.host.log({
          severity: "warn",
          component: "app-server",
          event: "stderr",
          detail:
            "received " +
            String(Buffer.byteLength(chunk, "utf8")) +
            " stderr bytes: " +
            summarizeAppServerStderr(chunk),
        });
      },
      onTrace: (entry) => {
        void this.host.log({
          severity: "warn",
          component: "app-server",
          event: "protocol.trace",
          direction: entry.direction,
          detail: redactAppServerErrorText(entry.payload),
        });
      },
      onExit: (info) => {
        void this.host.log({
          severity: "error",
          component: "app-server",
          event: "child.exit",
          detail:
            "code=" + String(info.code) + " signal=" + String(info.signal),
        });
        this.handleTransportFailure(
          "App Server exited",
          "code=" + String(info.code) + " signal=" + String(info.signal),
          false,
        );
      },
    };
  }

  private handleTransportFailure(
    message: string,
    detail: string,
    stopTransport: boolean,
  ): void {
    const failure = this.host.beginTransportFailure(message, detail);
    if (!failure) {
      return;
    }

    void this.host.compaction
      .rejectAllPending(failure.failureMessage)
      .catch((error: unknown) => {
        void this.host.log({
          severity: "error",
          component: "runtime",
          event: "owner.compaction.cleanup.failed",
          detail: clipText(
            error instanceof Error
              ? error.message
              : "Pending compaction cleanup failed",
          ),
        });
      });
    this.host.rejectPendingProjectCloses(failure.failureMessage);
    this.host.rejectPendingOwnerTurns(failure.failureMessage);
    this.host.worker.handleAppServerFailure(failure.failureMessage);
    this.host.temporary.failActiveSessions(failure.failureMessage);
    this.host.setAppServerFailureRuntime(
      failure.runtimeMessage,
      failure.runtimeDetail,
    );
    if (stopTransport) {
      failure.stopCapturedTransport();
    }
  }

  private async handleRequest(message: JsonRecord): Promise<void> {
    if (!this.host.isAcceptingAppServerEvents()) {
      return;
    }
    const rejector = this.host.captureIncomingRequestRejector();
    const requestId = getRequestIdValue(message.id);
    const params = getRecord(message.params) ?? {};
    const action = normalizeActionRequest(message);
    if (!action) {
      this.host.reportHandlerFailure(
        "request",
        typeof message.method === "string"
          ? "Unsupported app-server request: " + message.method
          : "Unsupported app-server request: Unknown method",
      );
      if (rejector && requestId !== undefined) {
        await rejector.reject(requestId, {
          code: -32601,
          message: "Unsupported app-server request",
        });
      }
      return;
    }

    const context = this.host.findOwnerContextByThreadId(action.threadId);
    const temporaryContext = this.host.findTemporaryContextByThreadId(
      action.threadId,
    );
    if (!context && !temporaryContext) {
      this.host.reportHandlerFailure(
        "request",
        "Unmatched app-server request: " +
          (action.threadId
            ? "Unknown thread: " + action.threadId
            : "Missing thread id"),
      );
      if (rejector && requestId !== undefined) {
        await rejector.reject(requestId, {
          code: -32000,
          message: "Unknown thread for app-server request",
          data: { threadId: action.threadId || null },
        });
      }
      return;
    }

    if (requestId === undefined) {
      this.host.reportHandlerFailure("request", "Request id is missing");
      return;
    }

    void this.host.log({
      severity: "info",
      component: "app-server",
      event: "server.request",
      appServerRequestId: String(requestId),
      direction: "incoming",
      method: action.actionKind,
      projectId: context?.projectId,
      ownerId: context?.ownerId,
      sessionId: temporaryContext?.session.id,
      threadId: action.threadId,
      turnId: action.turnId ?? undefined,
      itemId: getString(params.itemId),
    });

    if (temporaryContext) {
      const actionId = this.host.actions.recordTemporaryAction(
        temporaryContext,
        action,
        requestId,
      );
      this.host.actions.maybeAutoRespond?.(actionId, action, requestId, params);
    } else if (context) {
      const actionId = this.host.actions.recordOwnerAction(
        context,
        action,
        requestId,
      );
      this.host.actions.maybeAutoRespond?.(actionId, action, requestId, params);
    }
  }

  private handleNotification(message: JsonRecord): Promise<void> {
    if (!this.host.isAcceptingAppServerEvents()) {
      return Promise.resolve();
    }
    const method = getString(message.method);
    const params = getRecord(message.params) ?? {};
    const threadId = this.ownerThreadLifecycleThreadId(method, params);
    if (threadId) {
      const lane = this.ownerThreadLifecycleLane(threadId);
      return this.enqueueOwnerThreadLifecycle(lane, async () => {
        if (!this.host.isAcceptingAppServerEvents()) {
          return;
        }
        const turnId = this.notificationTurnId(method, params);
        if (turnId) {
          lane.lastObservedTurnId = turnId;
        }
        await this.processNotification(method, params);
      });
    }
    return this.processNotification(method, params);
  }

  private async processNotification(
    method: string | undefined,
    params: JsonRecord,
  ): Promise<void> {
    if (!this.host.isAcceptingAppServerEvents()) {
      return;
    }

    if (method === "serverRequest/resolved") {
      const requestId = normalizeRequestId(params.requestId);
      if (requestId) {
        const temporaryContext =
          this.host.findTemporaryContextFromParams(params);
        if (temporaryContext) {
          this.host.actions.resolveTemporaryAction(
            temporaryContext.session.id,
            requestId,
          );
          return;
        }
        this.host.actions.resolveOwnerAction(requestId);
      }
      return;
    }

    if (method === "thread/reverted") {
      const threadId = getString(params.threadId);
      if (threadId) {
        this.host.owner.revertedThread?.(threadId);
      }
      return;
    }

    if (method === "thread/tokenUsage/updated") {
      const threadId = getString(params.threadId);
      const turnId = getString(params.turnId);
      if (!threadId || !turnId || !this.acceptsTokenUsage(threadId, turnId)) {
        return;
      }
      const sample = normalizeTokenUsage(params, nowIso(this.host.now));
      if (!sample) {
        return;
      }
      const temporaryContext =
        this.host.findTemporaryContextByThreadId(threadId);
      if (temporaryContext) {
        this.host.tokenUsage.recordTemporary(temporaryContext, sample);
        return;
      }
      const context = this.host.findOwnerContextByThreadId(threadId);
      if (context) {
        this.host.tokenUsage.recordOwner(context, sample);
      }
      return;
    }

    if (
      method === "thread/started" ||
      method === "turn/started" ||
      method === "turn/completed"
    ) {
      const thread = getRecord(params.thread ?? params.turn);
      const temporaryContext = this.host.findTemporaryContextFromParams(params);
      if (thread && temporaryContext) {
        const sessionId = temporaryContext.session.id;
        const turnId =
          getString(thread.id) ??
          getString(params.turnId) ??
          temporaryContext.session.activeTurnId;
        const threadId = temporaryContext.session.threadId;
        if (
          method === "turn/completed" &&
          temporaryContext.session.activeTurnId !== undefined &&
          turnId !== temporaryContext.session.activeTurnId
        ) {
          if (threadId && turnId) {
            this.host.automaticCompaction?.completeTurn({
              target: { kind: "temporary-session", sessionId },
              threadId,
              turnId,
              itemId: compactionItemId(thread),
            });
          }
          return;
        }
        if (method !== "thread/started" && threadId && turnId) {
          if (recordHasCompactionItem(thread)) {
            if (this.rememberCompactionTurn(threadId, turnId)) {
              this.host.tokenUsage.invalidateTemporary(
                temporaryContext,
                turnId,
              );
            }
          } else {
            this.rememberOrdinaryTurn(threadId, turnId);
          }
        }
        const matchesActiveTurn =
          turnId !== undefined &&
          temporaryContext.session.activeTurnId === turnId;
        if (
          method === "turn/started" &&
          threadId &&
          turnId &&
          this.host.automaticCompaction
        ) {
          const item = activeCompactionItem(thread);
          const itemId = item ? getString(item.id) : undefined;
          if (itemId) {
            this.host.automaticCompaction.begin({
              target: { kind: "temporary-session", sessionId },
              threadId,
              turnId,
              itemId,
            });
          }
        }
        if (method === "thread/started") {
          this.host.temporary.applyThreadSnapshot(sessionId, thread);
        } else {
          this.host.temporary.applyTurnSnapshot(sessionId, thread);
          if (turnId && method === "turn/completed") {
            await this.host.temporary.completeTurn(
              sessionId,
              thread,
              turnId,
              matchesActiveTurn,
            );
            if (threadId) {
              this.host.automaticCompaction?.completeTurn({
                target: { kind: "temporary-session", sessionId },
                threadId,
                turnId,
                itemId: compactionItemId(thread),
              });
            }
          }
        }
        return;
      }

      const context = this.findOwnerContextFromParams(params);
      if (thread && context) {
        if (method === "thread/started") {
          this.applyAgentThreadSnapshot(context, thread);
        } else {
          const turnId =
            getString(thread.id) ??
            getString(params.turnId) ??
            context.activeTurnId;
          const threadId = context.threadId;
          const turnStatus = getString(thread.status);
          const isPendingCompactionTurn =
            method === "turn/completed" &&
            this.host.compaction.isPendingOperationTurn(
              context.ownerId,
              context.threadId ?? "",
              turnId,
            );
          let terminalMessage: string | undefined;
          if (
            method === "turn/completed" &&
            (context.ownerKind === "owner" || isPendingCompactionTurn)
          ) {
            if (turnStatus === "failed") {
              const turnError = getRecord(thread.error);
              const pendingTerminalError = this.host.owner.getTerminalError(
                context.ownerId,
              );
              const safeError = turnError
                ? getAppServerErrorInfo(turnError, "Turn failed")
                : pendingTerminalError?.turnId === turnId
                  ? { message: pendingTerminalError?.message ?? "Turn failed" }
                  : { message: "Turn failed" };
              terminalMessage = formatAppServerErrorInfo(safeError);
            }
          }
          if (method === "turn/completed" && context.ownerKind === "owner") {
            await this.host.compaction.observeTurn(
              context.ownerId,
              context.threadId ?? "",
              turnId,
              turnStatus,
              terminalMessage,
            );
          }
          if (
            method === "turn/completed" &&
            context.activeTurnId !== undefined &&
            turnId !== context.activeTurnId
          ) {
            if (context.threadId && turnId) {
              this.host.automaticCompaction?.completeTurn({
                target: {
                  kind: "agent",
                  projectId: context.projectId,
                  agentId: context.ownerId,
                },
                threadId: context.threadId,
                turnId,
                itemId: compactionItemId(thread),
              });
            }
            return;
          }
          const isCompactionTurn =
            recordHasCompactionItem(thread) || isPendingCompactionTurn;
          if (
            threadId &&
            turnId &&
            isCompactionTurn &&
            this.rememberCompactionTurn(threadId, turnId)
          ) {
            this.host.tokenUsage.invalidateOwner(context, turnId);
          }
          if (threadId && turnId && !isCompactionTurn) {
            this.rememberOrdinaryTurn(threadId, turnId);
          }
          const matchesActiveTurn =
            turnId !== undefined && context.activeTurnId === turnId;
          if (
            method === "turn/started" &&
            context.threadId &&
            turnId &&
            this.host.automaticCompaction
          ) {
            const manualPending =
              this.host.compaction.hasPendingForOwnerThread?.(
                context.ownerId,
                context.threadId,
              ) ?? false;
            const item = activeCompactionItem(thread);
            const itemId = item ? getString(item.id) : undefined;
            if (!manualPending && itemId) {
              this.host.automaticCompaction.begin({
                target: {
                  kind: "agent",
                  projectId: context.projectId,
                  agentId: context.ownerId,
                },
                threadId: context.threadId,
                turnId,
                itemId,
              });
            }
          }
          if (method === "turn/started") {
            this.host.compaction.bindTurn(
              context.ownerId,
              context.threadId ?? "",
              turnId,
            );
          }
          if (
            method === "turn/completed" &&
            context.ownerKind === "worker" &&
            isPendingCompactionTurn
          ) {
            this.applyAgentTurnSnapshot(context, thread);
            await this.host.compaction.observeTurn(
              context.ownerId,
              context.threadId ?? "",
              turnId,
              turnStatus,
              terminalMessage,
            );
            return;
          }
          if (method === "turn/completed" && context.ownerKind === "worker") {
            if (!this.host.isAcceptingAppServerEvents()) {
              return;
            }
            if (matchesActiveTurn && getString(thread.status) !== "completed") {
              this.host.queue.pauseAgentTarget(
                context.projectId,
                context.ownerId,
                getString(thread.status) === "interrupted"
                  ? "user-interruption"
                  : "turn-failure",
              );
            }
            const projectOperation = this.host.beginProjectOperation(
              context.projectId,
            );
            try {
              await this.host.worker.enqueueTurnOperation(context.ownerId, () =>
                this.host.worker.handleTurnCompleted(
                  context.projectId,
                  context.ownerId,
                  thread,
                  turnId,
                ),
              );
            } finally {
              this.host.finishProjectOperation(projectOperation);
            }
            await this.host.queue.finalizeAcceptedAgentMessages(
              context.projectId,
              context.ownerId,
            );
            if (matchesActiveTurn) {
              await this.host.queue.dispatchProjectMessages(context.projectId);
              if (turnId && context.parentOwnerId) {
                this.host.settleWorkgroupTurn(
                  context.projectId,
                  context.parentOwnerId,
                  context.ownerId,
                  turnId,
                );
              }
            }
            if (context.threadId && turnId) {
              this.host.automaticCompaction?.completeTurn({
                target: {
                  kind: "agent",
                  projectId: context.projectId,
                  agentId: context.ownerId,
                },
                threadId: context.threadId,
                turnId,
                itemId: compactionItemId(thread),
              });
            }
            return;
          }

          this.applyAgentTurnSnapshot(context, thread);
          if (method === "turn/completed") {
            if (
              matchesActiveTurn &&
              turnStatus !== "completed" &&
              !isPendingCompactionTurn
            ) {
              this.host.queue.pauseAgentTarget(
                context.projectId,
                context.ownerId,
                turnStatus === "interrupted"
                  ? "user-interruption"
                  : "turn-failure",
              );
            }
            if (turnStatus === "failed") {
              this.host.owner.setError(
                context.ownerId,
                terminalMessage ?? "Turn failed",
                {
                  clearActiveTurnId: true,
                },
              );
              if (turnId) {
                this.host.owner.setTerminalError(context.ownerId, {
                  turnId,
                  message: terminalMessage ?? "Turn failed",
                  phase: "final",
                });
              }
            } else {
              const terminalError = this.host.owner.getTerminalError(
                context.ownerId,
              );
              if (!terminalError || terminalError.turnId === turnId) {
                this.host.owner.clearTerminalError(context.ownerId);
              }
            }
            await this.host.queue.finalizeAcceptedAgentMessages(
              context.projectId,
              context.ownerId,
            );
            if (turnId) {
              this.host.owner.resolveTurnWaiter(context.ownerId, turnId);
            }
            await this.host.owner.refreshGitStatus(context.projectId);
            if (context.ownerKind === "owner" && matchesActiveTurn) {
              await this.host.queue.dispatchProjectMessages(context.projectId);
            }
            if (context.threadId && turnId) {
              this.host.automaticCompaction?.completeTurn({
                target: {
                  kind: "agent",
                  projectId: context.projectId,
                  agentId: context.ownerId,
                },
                threadId: context.threadId,
                turnId,
                itemId: compactionItemId(thread),
              });
            }
            if (context.ownerKind === "owner" && matchesActiveTurn && turnId) {
              this.host.settleWorkgroupTurn(
                context.projectId,
                context.ownerId,
                context.ownerId,
                turnId,
              );
            }
          }
        }
      }
      return;
    }

    if (method === "thread/status/changed") {
      const temporaryContext = this.host.findTemporaryContextFromParams(params);
      if (temporaryContext) {
        this.host.temporary.applyThreadStatusChanged(
          temporaryContext.session.id,
          params,
        );
        return;
      }
      const context = this.findOwnerContextFromParams(params);
      if (context) {
        const normalizedStatus = normalizeThreadStatus(params.status);
        if (
          normalizedStatus === "Error" ||
          normalizedStatus === "Interrupted"
        ) {
          this.host.queue.pauseAgentTarget(
            context.projectId,
            context.ownerId,
            normalizedStatus === "Interrupted"
              ? "user-interruption"
              : "turn-failure",
          );
        }
        if (
          context.ownerKind === "worker" &&
          context.status === "Running" &&
          normalizedStatus === "Idle"
        ) {
          this.host.owner.updateStatus(context.ownerId, context.status);
          return;
        }
        this.host.owner.updateStatus(context.ownerId, normalizedStatus);
      }
      return;
    }

    if (
      method === "item/started" ||
      method === "item/completed" ||
      method === "rawResponseItem/completed"
    ) {
      const temporaryContext = this.host.findTemporaryContextFromParams(params);
      const temporaryItem = normalizeThreadItem(
        params.item,
        temporaryContext?.session.title ?? "Temporary session",
        this.host.now,
        nowIso(this.host.now),
      );
      if (temporaryContext) {
        const rawItem = getRecord(params.item);
        const compactionTurnId =
          getString(params.turnId) ??
          getString(rawItem?.turnId) ??
          temporaryContext.session.activeTurnId;
        const isCompactionItem =
          temporaryItem?.kind === "activity" &&
          temporaryItem.activityType === "compaction";
        const itemIsActive =
          getString(rawItem?.status) !== "completed" &&
          getString(rawItem?.status) !== "failed" &&
          getString(rawItem?.status) !== "interrupted";
        if (
          isCompactionItem &&
          temporaryContext.session.threadId &&
          compactionTurnId &&
          this.canObserveCompactionItem(
            temporaryContext.session.threadId,
            compactionTurnId,
            temporaryContext.session.activeTurnId,
            false,
            false,
          ) &&
          this.rememberCompactionTurn(
            temporaryContext.session.threadId,
            compactionTurnId,
          )
        ) {
          this.host.tokenUsage.invalidateTemporary(
            temporaryContext,
            compactionTurnId,
          );
        }
        if (temporaryItem) {
          const turnId = getString(params.turnId) ?? getString(rawItem?.turnId);
          this.host.temporary.upsertItem(
            temporaryContext.session.id,
            temporaryItem.kind === "message" && turnId
              ? { ...temporaryItem, turnId }
              : temporaryItem,
          );
        }
        if (
          isCompactionItem &&
          temporaryContext.session.threadId &&
          compactionTurnId &&
          this.host.automaticCompaction
        ) {
          const target = {
            kind: "temporary-session" as const,
            sessionId: temporaryContext.session.id,
          };
          if (
            method === "item/started" &&
            itemIsActive &&
            temporaryContext.session.activeTurnId === compactionTurnId
          ) {
            this.host.automaticCompaction.begin({
              target,
              threadId: temporaryContext.session.threadId,
              turnId: compactionTurnId,
              itemId: temporaryItem.id,
            });
          } else if (
            method === "item/completed" ||
            method === "rawResponseItem/completed"
          ) {
            this.host.automaticCompaction.complete({
              target,
              threadId: temporaryContext.session.threadId,
              turnId: compactionTurnId,
              itemId: temporaryItem.id,
            });
          }
        }
        return;
      }
      const context = this.findOwnerContextFromParams(params);
      const item = normalizeThreadItem(
        params.item,
        context?.ownerName ?? "Owner",
        this.host.now,
        nowIso(this.host.now),
        context?.ownerKind ?? "owner",
      );
      if (item && context) {
        const isCompactionItem =
          item.kind === "activity" && item.activityType === "compaction";
        const rawItem = getRecord(params.item);
        const compactionTurnId =
          getString(params.turnId) ??
          getString(rawItem?.turnId) ??
          context.activeTurnId;
        const itemIsActive =
          getString(rawItem?.status) !== "completed" &&
          getString(rawItem?.status) !== "failed" &&
          getString(rawItem?.status) !== "interrupted";
        const pendingCompactionTurn = Boolean(
          context.threadId &&
          compactionTurnId &&
          this.host.pendingCompactionThreadIdForTurn(compactionTurnId) ===
            context.threadId,
        );
        const pendingCompactionItem = Boolean(
          context.threadId &&
          this.host.pendingCompactionThreadIdForItem(item.id) ===
            context.threadId,
        );
        if (
          isCompactionItem &&
          context.threadId &&
          compactionTurnId &&
          this.canObserveCompactionItem(
            context.threadId,
            compactionTurnId,
            context.activeTurnId,
            pendingCompactionTurn,
            pendingCompactionItem,
          ) &&
          this.rememberCompactionTurn(context.threadId, compactionTurnId)
        ) {
          this.host.tokenUsage.invalidateOwner(context, compactionTurnId);
        }
        if (
          isCompactionItem &&
          context.threadId &&
          compactionTurnId &&
          this.host.automaticCompaction
        ) {
          const manualPending =
            (this.host.compaction.hasPendingForOwnerThread?.(
              context.ownerId,
              context.threadId,
            ) ??
              false) ||
            pendingCompactionTurn ||
            pendingCompactionItem;
          const target = {
            kind: "agent" as const,
            projectId: context.projectId,
            agentId: context.ownerId,
          };
          if (
            method === "item/started" &&
            !manualPending &&
            itemIsActive &&
            context.activeTurnId === compactionTurnId
          ) {
            this.host.automaticCompaction.begin({
              target,
              threadId: context.threadId,
              turnId: compactionTurnId,
              itemId: item.id,
            });
          } else if (
            (method === "item/completed" ||
              method === "rawResponseItem/completed") &&
            !manualPending
          ) {
            this.host.automaticCompaction.complete({
              target,
              threadId: context.threadId,
              turnId: compactionTurnId,
              itemId: item.id,
            });
          }
        }
        const consumedByPendingCompaction = isCompactionItem
          ? await this.host.compaction.observeItem(
              context.ownerId,
              context.threadId ?? "",
              compactionTurnId,
              item.id,
              (method === "item/completed" ||
                method === "rawResponseItem/completed") &&
                rawItem?.type === "contextCompaction" &&
                (context.ownerKind === "owner" ||
                  pendingCompactionTurn ||
                  pendingCompactionItem),
            )
          : false;
        if (consumedByPendingCompaction) {
          return;
        }
        const turnId = getString(params.turnId) ?? getString(rawItem?.turnId);
        let nextItem =
          item.kind === "message" && turnId ? { ...item, turnId } : item;
        if (isCompactionItem) {
          const marker = await this.host.compaction.resolveProviderMarker(
            context.projectId,
            context.ownerId,
            context.threadId ?? "",
            item.id,
          );
          if (marker) {
            nextItem = createCompactionActivity(marker);
          }
        }
        this.host.owner.upsertItem(
          context.projectId,
          context.conversationId,
          nextItem,
        );
        if (
          method === "item/completed" &&
          context.ownerKind === "worker" &&
          rawItem?.type === "agentMessage" &&
          item.kind === "message" &&
          item.body.trim() &&
          turnId
        ) {
          this.host.worker.clearErrorOnNewTurnContent(
            context.projectId,
            context.ownerId,
            turnId,
          );
        }
      }
      return;
    }

    if (
      method === "item/agentMessage/delta" ||
      method === "item/plan/delta" ||
      method === "item/reasoning/summaryTextDelta" ||
      method === "command/exec/outputDelta" ||
      method === "process/outputDelta" ||
      method === "item/commandExecution/outputDelta" ||
      method === "item/fileChange/outputDelta" ||
      method === "item/mcpToolCall/progress"
    ) {
      const itemId = getString(params.itemId);
      const delta = getString(params.delta) ?? getString(params.message) ?? "";
      const temporaryContext = this.host.findTemporaryContextFromParams(params);
      if (temporaryContext && itemId) {
        const updated = this.host.temporary.appendItemText(
          temporaryContext.session.id,
          itemId,
          delta,
        );
        if (!updated && method === "item/agentMessage/delta") {
          this.host.temporary.upsertItem(temporaryContext.session.id, {
            id: itemId,
            kind: "message",
            authorKind: "owner",
            authorLabel: temporaryContext.session.title,
            body: delta,
            createdAt: nowIso(this.host.now),
            deliveryStatus: "sent",
            itemId,
          });
        }
        return;
      }
      const context = this.findOwnerContextFromParams(params);
      if (context && itemId) {
        const turnId = getString(params.turnId);
        if (
          method === "item/agentMessage/delta" &&
          delta.trim() &&
          context.ownerKind === "worker" &&
          turnId
        ) {
          this.host.worker.clearErrorOnNewTurnContent(
            context.projectId,
            context.ownerId,
            turnId,
          );
        }
        this.host.owner.appendItemText(
          context.projectId,
          context.conversationId,
          itemId,
          delta,
          turnId,
        );
      }
      return;
    }

    if (method === "item/fileChange/patchUpdated") {
      const itemId = getString(params.itemId);
      const temporaryContext = this.host.findTemporaryContextFromParams(params);
      const changes = getArray(params.changes);
      if (temporaryContext && itemId && changes) {
        this.host.temporary.updateFileChange(
          temporaryContext.session.id,
          itemId,
          changes,
        );
        return;
      }
      const context = this.findOwnerContextFromParams(params);
      if (context && itemId && changes) {
        this.host.owner.updateFileChange(
          context.projectId,
          context.conversationId,
          itemId,
          changes,
        );
      }
      return;
    }

    if (
      method === "warning" ||
      method === "guardianWarning" ||
      method === "deprecationNotice" ||
      method === "configWarning" ||
      method === "error"
    ) {
      const context = this.findOwnerContextFromParams(params);
      const willRetry =
        method === "error" && (getBoolean(params.willRetry) ?? false);
      const safeError: AppServerErrorInfo =
        method === "error"
          ? getAppServerErrorInfo(
              params.error ?? params,
              "App Server reported an error",
            )
          : { message: clipText(getString(params.message) ?? method) };
      const messageText = formatAppServerErrorInfo(safeError);
      const temporaryContext = this.host.findTemporaryContextFromParams(params);
      const itemId = getString(params.itemId);
      const existingTemporaryItem = itemId
        ? temporaryContext?.conversation.timelineItems?.find(
            (item) => item.id === itemId,
          )
        : undefined;
      const existingOwnerItem = itemId
        ? this.host.findOwnerTimelineItemById(itemId)
        : undefined;
      const knownMcpItem = [existingTemporaryItem, existingOwnerItem].some(
        (item) => item?.kind === "activity" && item.activityType === "mcpTool",
      );
      if (itemId && knownMcpItem) {
        const mcpErrorItem = normalizeThreadItem(
          {
            id: itemId,
            type: "mcpToolCall",
            server: getString(params.server) ?? "",
            tool: getString(params.tool) ?? "",
            error: params.error ?? { message: messageText },
          },
          temporaryContext?.session.title ?? context?.ownerName ?? "Owner",
          this.host.now,
          undefined,
          context?.ownerKind ?? "owner",
        );
        if (mcpErrorItem && temporaryContext) {
          this.host.temporary.upsertItem(
            temporaryContext.session.id,
            mcpErrorItem,
          );
        } else if (mcpErrorItem && context) {
          this.host.owner.upsertItem(
            context.projectId,
            context.conversationId,
            mcpErrorItem,
          );
        }
      }
      if (temporaryContext) {
        const notice: TemporaryAppServerNotice = {
          method,
          params,
          willRetry,
          messageText,
          category: safeError.category,
          upstreamStatus: safeError.upstreamStatus,
        };
        await this.host.temporary.recordNotice(
          temporaryContext.session.id,
          notice,
        );
        return;
      }
      if (context) {
        if (method === "error" && !willRetry) {
          this.host.queue.pauseAgentTarget(
            context.projectId,
            context.ownerId,
            "app-server-error",
          );
        }
        const item: TimelineItem = {
          kind: "activity",
          id: appServerErrorActivityId(method, params),
          activityType: method === "error" && !willRetry ? "error" : "warning",
          title: willRetry ? "App Server retrying" : method,
          body: messageText,
        };
        this.host.owner.upsertItem(
          context.projectId,
          context.conversationId,
          item,
        );
        if (method === "error" && !willRetry) {
          const turnId = getString(params.turnId) ?? context.activeTurnId;
          if (turnId) {
            this.host.owner.setTerminalError(context.ownerId, {
              turnId,
              message: messageText,
              phase: "pending",
            });
          }
          this.host.owner.setError(context.ownerId, messageText, {
            clearActiveTurnId: false,
          });
        }
      }
      await this.host.log({
        severity: method === "error" && !willRetry ? "error" : "warn",
        component: "app-server",
        event: method,
        projectId: context?.projectId,
        ownerId: context?.ownerId,
        threadId: context?.threadId,
        turnId: getString(params.turnId),
        itemId: getString(params.itemId),
        category: safeError.category,
        upstreamStatus: safeError.upstreamStatus,
        detail: (willRetry ? "will retry: " : "") + messageText,
      });
    }
  }

  private ownerThreadLifecycleThreadId(
    method: string | undefined,
    params: JsonRecord,
  ): string | undefined {
    if (method === "thread/tokenUsage/updated") {
      const threadId = getString(params.threadId);
      if (!threadId) {
        return undefined;
      }
      const context = this.host.findOwnerContextByThreadId(threadId);
      return context?.ownerKind === "owner" ? threadId : undefined;
    }
    const isLifecycleNotification =
      method === "turn/started" ||
      method === "turn/completed" ||
      method === "thread/reverted" ||
      method === "thread/status/changed" ||
      method === "hook/started" ||
      method === "hook/completed" ||
      ((method === "item/started" || method === "item/completed") &&
        getRecord(params.item)?.type === "contextCompaction");
    if (!isLifecycleNotification) {
      return undefined;
    }

    const context = this.findOwnerContextFromParams(params);
    if (context?.ownerKind === "owner") {
      return context.threadId;
    }
    if (
      context?.ownerKind === "worker" &&
      context.threadId &&
      (this.host.compaction.hasPendingForOwnerThread?.(
        context.ownerId,
        context.threadId,
      ) ??
        false)
    ) {
      return context.threadId;
    }
    return undefined;
  }

  private notificationTurnId(
    method: string | undefined,
    params: JsonRecord,
  ): string | undefined {
    if (method !== "turn/started" && method !== "turn/completed") {
      return undefined;
    }
    return (
      getString(getRecord(params.turn)?.id) ??
      getString(params.turnId) ??
      undefined
    );
  }

  private ownerThreadLifecycleLane(threadId: string): OwnerThreadLifecycleLane {
    let lane = this.ownerThreadLifecycleLanes.get(threadId);
    if (!lane) {
      lane = { tail: Promise.resolve() };
      this.ownerThreadLifecycleLanes.set(threadId, lane);
    }
    return lane;
  }

  private enqueueOwnerThreadLifecycle(
    lane: OwnerThreadLifecycleLane,
    operation: () => void | Promise<void>,
  ): Promise<void> {
    const result = lane.tail.then(operation);
    lane.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private findOwnerContextFromParams(
    params: JsonRecord,
  ): AppServerOwnerContext | undefined {
    const directThreadId =
      getString(params.threadId) ??
      getString(getRecord(params.thread)?.id) ??
      getString(getRecord(params.turn)?.threadId) ??
      getString(getRecord(params.item)?.threadId);
    if (directThreadId) {
      return this.host.findOwnerContextByThreadId(directThreadId);
    }

    const turnId =
      getString(params.turnId) ?? getString(getRecord(params.turn)?.id);
    if (turnId) {
      const pendingThreadId =
        this.host.pendingCompactionThreadIdForTurn(turnId);
      if (pendingThreadId) {
        const pendingContext =
          this.host.findOwnerContextByThreadId(pendingThreadId);
        if (pendingContext) {
          return pendingContext;
        }
      }
      return this.host.findOwnerContextByActiveTurnId(turnId);
    }

    const itemId = getString(params.itemId);
    if (itemId) {
      const pendingThreadId =
        this.host.pendingCompactionThreadIdForItem(itemId);
      if (pendingThreadId) {
        const pendingContext =
          this.host.findOwnerContextByThreadId(pendingThreadId);
        if (pendingContext) {
          return pendingContext;
        }
      }
      return this.host.findOwnerContextByTimelineItemId(itemId);
    }

    return this.host.findSoleOwnerContext();
  }

  private applyAgentThreadSnapshot(
    context: AppServerOwnerContext,
    thread: JsonRecord,
  ): void {
    if (context.ownerKind === "worker") {
      this.host.worker.applyThreadSnapshot(context, thread);
    } else {
      this.host.owner.applyThreadSnapshot(context, thread);
    }
  }

  private applyAgentTurnSnapshot(
    context: AppServerOwnerContext,
    turn: JsonRecord,
  ): void {
    if (context.ownerKind === "worker") {
      this.host.worker.applyTurnSnapshot(context, turn);
    } else {
      this.host.owner.applyTurnSnapshot(context, turn);
    }
  }
}

function summarizeAppServerStderr(chunk: string): string {
  const diagnosticLines = chunk
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) =>
      /\b(error|warn(?:ing)?|fail(?:ed|ure)?|panic|fatal|disconnect(?:ed)?|timeout|refused|denied|unavailable)\b/i.test(
        line,
      ),
    )
    .slice(0, 3);
  return clipText(
    redactAppServerErrorText(diagnosticLines.join(" ")) ||
      "no diagnostic stderr summary",
  );
}
