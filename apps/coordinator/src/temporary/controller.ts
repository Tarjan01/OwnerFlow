import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type {
  Conversation,
  CreateTemporarySessionRequest,
  CreateTemporarySessionResponse,
  InterruptTemporarySessionResponse,
  CloseTemporarySessionRequest,
  CloseTemporarySessionResponse,
  Message,
  MessageImageAttachmentReference,
  PersistedQueuedMessageV1,
  PersistedTemporarySessionV1,
  PersistedUserMessageAttemptV1,
  PersistedUserMessageOutcomeV1,
  SendTemporarySessionMessageRequest,
  SendTemporarySessionMessageResponse,
  TemporarySession,
  TemporarySessionEffectivePolicy,
  TemporarySessionPermissionProfile,
  TemporarySessionStatus,
  TimelineActionItem,
  TimelineItem,
  UserDispatchMode,
  ResumeTemporarySessionRequest,
  ResumeTemporarySessionResponse,
  PersistedMessageSenderV1,
} from "@ownerflow/shared";
import {
  AppServerRequestError,
  formatAppServerError,
  formatAppServerErrorInfo,
  getAppServerErrorInfo,
} from "../app-server/client";
import {
  getArray,
  getRecord,
  getString,
  type JsonRecord,
} from "../support/json";
import {
  EMPTY_BASE_INSTRUCTIONS,
  normalizeTemporaryThreadStatus,
  normalizeTurnItems,
  providerTurnStartedAt,
  updateFileChangeItem,
} from "../app-server/protocol";
import {
  appServerErrorActivityId,
  nowIso,
  sameTemporarySendIdentity,
  sameTemporarySessionRequest,
  shortId,
} from "../support/identity";
import { sameSnapshotTimelineItem } from "../messaging/conversation";
import {
  assertTemporarySessionScratchPath,
  temporarySessionScratchPath,
} from "../support/paths";
import {
  applyAcceptedTemporarySessionPolicy,
  resolveTemporarySessionPolicy,
} from "./policy";
import { getOwnerFlowDataDir } from "../storage/persistence";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type { DeferredPromise } from "../support/deferred";
import type {
  QueuePauseSource,
  QueuedMessageBatchDispatch,
} from "../messaging/dispatch";
import { renderSingleMessageInput } from "../messaging/render";
import { shiftMessageImageReferences } from "../messaging/attachments";

export interface TemporarySessionRequestContext {
  requestId?: string;
  dispatchQueued?: boolean;
  sender?: PersistedMessageSenderV1;
  artifactReferences?: string[];
  expectedSteerTurnId?: string;
  queuedBatch?: QueuedMessageBatchDispatch;
}

export interface TemporaryThreadContext {
  session: TemporarySession;
  conversation: Conversation;
}

export interface TemporaryAppServerNotice {
  method:
    | "warning"
    | "guardianWarning"
    | "deprecationNotice"
    | "configWarning"
    | "error";
  params: JsonRecord;
  willRetry: boolean;
  messageText: string;
  category?: string;
  upstreamStatus?: number;
}

type TemporaryAppServerMethod =
  | "thread/start"
  | "thread/resume"
  | "turn/start"
  | "turn/steer"
  | "turn/interrupt"
  | "thread/unsubscribe";

export interface TemporaryAppServerLease {
  request(method: TemporaryAppServerMethod, params: unknown): Promise<unknown>;
  isCurrent(): boolean;
}

type TemporarySessionPersistedPatch = Partial<
  Pick<
    PersistedTemporarySessionV1,
    "threadId" | "effectivePolicy" | "open" | "updatedAt"
  >
>;

export interface TemporarySessionViewPatch {
  status?: TemporarySessionStatus;
  open?: boolean;
  threadId?: string;
  effectivePolicy?: TemporarySessionEffectivePolicy;
  activeTurnId?: string | null;
  activeTurnStartedAt?: string | null;
  runtimeError?: string | null;
  updatedAt: string;
  mergeTimelineItems?: TimelineItem[];
}

export interface TemporarySessionQueueAdapter {
  listQueuedMessages(sessionId: string): readonly PersistedQueuedMessageV1[];
  findPersistedQueuedMessage(
    clientUserMessageId: string,
  ): PersistedQueuedMessageV1 | undefined;
  findPersistedUserMessageOutcome(
    clientUserMessageId: string,
  ): PersistedUserMessageOutcomeV1 | undefined;
  messageTargetMatches(
    record: PersistedQueuedMessageV1 | PersistedUserMessageOutcomeV1,
    target: {
      sessionId: string;
      body: string;
      inlineImages?: MessageImageAttachmentReference[];
      inputKind?: SendTemporarySessionMessageRequest["inputKind"];
      dispatchMode?: UserDispatchMode;
    },
  ): boolean;
  restoreQueuedTemporaryMessage(
    record: PersistedQueuedMessageV1,
    error?: string,
  ): void;
  queuedMessageResponse(
    record: PersistedQueuedMessageV1,
  ): SendTemporarySessionMessageResponse;
  persistedOutcomeResponse(
    record: PersistedUserMessageOutcomeV1,
  ): SendTemporarySessionMessageResponse;
  pauseTarget(sessionId: string, source?: QueuePauseSource): void;
  resumeTarget(sessionId: string): void;
  enqueueMessage(
    record: PersistedQueuedMessageV1,
  ): Promise<SendTemporarySessionMessageResponse>;
  persistAcceptedUserMessage(
    outcome: PersistedUserMessageOutcomeV1,
  ): Promise<void>;
  finalizeAcceptedMessages(sessionId: string): Promise<void>;
  dispatchNextQueuedMessage(sessionId: string): void;
}

export interface TemporarySessionControllerHost {
  getTemporarySessions(): readonly TemporarySession[];
  getTemporarySessionById(sessionId: string): TemporarySession | undefined;
  getTemporarySessionByThreadId(threadId: string): TemporarySession | undefined;
  getPersistedTemporarySessionById(
    sessionId: string,
  ): PersistedTemporarySessionV1 | undefined;
  getPersistedTemporarySessionByCreateId(
    clientCreateTemporarySessionId: string,
  ): PersistedTemporarySessionV1 | undefined;

  replaceTemporarySessions(sessions: TemporarySession[]): void;
  emitTemporarySession(sessionId: string): void;
  emitTemporaryTurnUpdate(
    sessionId: string,
    items: readonly TimelineItem[],
  ): void;
  emitTemporaryHistoryReplaced(sessionId: string): void;
  updateTemporarySession(
    sessionId: string,
    patch: TemporarySessionViewPatch,
    emit?: boolean,
  ): TemporarySession | undefined;
  upsertTemporaryConversationItem(sessionId: string, item: TimelineItem): void;
  projectUserMessageEcho(sessionId: string, item: TimelineItem): TimelineItem[];
  updateTemporaryConversationItem(
    sessionId: string,
    itemId: string,
    updater: (item: TimelineItem) => TimelineItem,
    delta?: string,
  ): TimelineItem | undefined;
  removeTemporaryConversationItem(sessionId: string, itemId: string): void;
  emitTemporaryActionResolved(
    sessionId: string,
    conversationId: string,
    actionId: string,
  ): void;

  appendPersistedTemporarySession(
    session: PersistedTemporarySessionV1,
  ): Promise<void>;
  updatePersistedTemporarySession(
    sessionId: string,
    patch: TemporarySessionPersistedPatch,
  ): Promise<void>;

  acquireAppServer(): Promise<TemporaryAppServerLease>;
  assertAppServerAvailable(): void;
  isShuttingDown(): boolean;
  assertAcceptingRequests(): void;
  resolveTemporaryModelSettings(
    model: string,
    effort: string | undefined,
  ): { model: string; effort: string };
  resolveTemporarySessionPrompt(input: {
    presetKind: "owner" | "worker";
    presetId: string;
    permissionSummary: string;
  }): Promise<{ resolvedProfilePrompt: string; developerInstructions: string }>;
  getActiveTurnId(thread: JsonRecord): string | undefined;
  createTransportFailureActivity(
    sessionId: string,
    message: string,
  ): TimelineItem;

  now: () => Date;
  createDeferredPromise: <T>() => DeferredPromise<T>;
  log(record: CoordinatorLogRecord): Promise<void>;
  buildMessageImageInput(
    conversationId: string,
    body: string,
    inlineImages?: MessageImageAttachmentReference[],
  ): Promise<Record<string, unknown>[]>;
  validateMessageImages(
    conversationId: string,
    body: string,
    inlineImages?: MessageImageAttachmentReference[],
  ): Promise<void>;
  promoteMessageImages(
    conversationId: string,
    body: string,
    inlineImages?: MessageImageAttachmentReference[],
  ): Promise<void>;
  removeMessageImageDrafts(
    conversationId: string,
    inlineImages?: readonly MessageImageAttachmentReference[],
  ): Promise<void>;
  queue: TemporarySessionQueueAdapter;
}

interface PendingTemporarySessionCreationRecord {
  request: CreateTemporarySessionRequest;
  promise: Promise<CreateTemporarySessionResponse>;
}

interface PendingTemporarySessionSendRecord {
  sessionId: string;
  request: SendTemporarySessionMessageRequest;
  promise: Promise<SendTemporarySessionMessageResponse>;
}

interface PendingTemporaryMessageRecord {
  sessionId: string;
  conversationId: string;
  clientUserMessageId: string;
  body: string;
  dispatchMode: UserDispatchMode;
  expectedTurnId?: string;
}

interface TemporaryTurnWaiter {
  sessionId: string;
  turnId: string;
  deferred: DeferredPromise<void>;
}

export interface TemporaryTerminalErrorState {
  turnId: string;
  message: string;
  phase: "pending" | "final";
}

interface PendingTemporarySessionCloseRecord {
  sessionId: string;
  request: CloseTemporarySessionRequest;
  promise: Promise<CloseTemporarySessionResponse>;
  deferred: DeferredPromise<CloseTemporarySessionResponse>;
  unsubscribeStarted: boolean;
}

interface PendingTemporarySessionResumeRecord {
  sessionId: string;
  request: ResumeTemporarySessionRequest;
  promise: Promise<ResumeTemporarySessionResponse>;
}

interface PendingTemporaryActionRecord {
  actionId: string;
  sessionId: string;
  conversationId: string;
  requestId: string | number;
  requestKind: TimelineActionItem["actionKind"];
}

function createTemporaryConversation(
  conversationId: string,
  title: string,
): Conversation {
  return {
    id: conversationId,
    kind: "temporary",
    title,
    origin: "live",
    messages: [],
    timelineItems: [],
  };
}

function createTemporarySession(
  persisted: PersistedTemporarySessionV1,
  status: TemporarySessionStatus = persisted.open === false
    ? "Closed"
    : persisted.threadId
      ? "Idle"
      : "Not started",
): TemporarySession {
  return {
    id: persisted.id,
    title: persisted.title,
    threadId: persisted.threadId,
    scratchPath: persisted.scratchPath,
    presetKind: persisted.presetKind,
    presetId: persisted.presetId,
    model: persisted.model,
    effort: persisted.effort,
    permissions: persisted.permissions,
    effectivePolicy: persisted.permissions.localRead
      ? persisted.effectivePolicy
      : undefined,
    createdAt: persisted.createdAt,
    updatedAt: persisted.updatedAt,
    open: persisted.open !== false,
    status,
    conversation: createTemporaryConversation(
      persisted.id + "-conversation",
      persisted.title,
    ),
  };
}

export class TemporarySessionController {
  private readonly pendingCreations = new Map<
    string,
    PendingTemporarySessionCreationRecord
  >();
  private readonly pendingSends = new Map<
    string,
    PendingTemporarySessionSendRecord
  >();
  private readonly pendingMessages = new Map<
    string,
    PendingTemporaryMessageRecord
  >();
  private readonly pendingCloses = new Map<
    string,
    PendingTemporarySessionCloseRecord
  >();
  private readonly pendingResumes = new Map<
    string,
    PendingTemporarySessionResumeRecord
  >();
  private readonly pendingActionsByActionId = new Map<
    string,
    PendingTemporaryActionRecord
  >();
  private readonly pendingActionsByRequestId = new Map<
    string,
    PendingTemporaryActionRecord
  >();
  private readonly busySessions = new Map<string, string>();
  private readonly turnWaiters = new Map<string, TemporaryTurnWaiter>();
  private readonly terminalErrors = new Map<
    string,
    TemporaryTerminalErrorState
  >();
  private readonly interruptPreviousStatus = new Map<
    string,
    TemporarySessionStatus
  >();
  private readonly closeResults = new Map<
    string,
    { sessionId: string; response: CloseTemporarySessionResponse }
  >();
  private readonly resumeResults = new Map<
    string,
    { sessionId: string; response: ResumeTemporarySessionResponse }
  >();
  private readonly inFlightOperations = new Set<Promise<unknown>>();

  constructor(private readonly host: TemporarySessionControllerHost) {}

  createSessionSnapshot(
    persisted: PersistedTemporarySessionV1,
  ): TemporarySession {
    return createTemporarySession(persisted);
  }

  getTemporarySessionById(sessionId: string): TemporarySession | undefined {
    return this.host.getTemporarySessionById(sessionId);
  }

  findContextByThreadId(threadId: string): TemporaryThreadContext | undefined {
    const session = this.host.getTemporarySessionByThreadId(threadId);
    return session
      ? { session, conversation: session.conversation }
      : undefined;
  }

  findContextFromParams(
    params: JsonRecord,
  ): TemporaryThreadContext | undefined {
    const directThreadId =
      getString(params.threadId) ??
      getString(getRecord(params.thread)?.id) ??
      getString(getRecord(params.turn)?.threadId) ??
      getString(getRecord(params.item)?.threadId);
    if (directThreadId) {
      return this.findContextByThreadId(directThreadId);
    }

    const turnId =
      getString(params.turnId) ?? getString(getRecord(params.turn)?.id);
    if (turnId) {
      const matches = this.host
        .getTemporarySessions()
        .filter((session) => session.activeTurnId === turnId);
      return matches.length === 1
        ? { session: matches[0], conversation: matches[0].conversation }
        : undefined;
    }

    const itemId = getString(params.itemId);
    if (itemId) {
      const matches = this.host
        .getTemporarySessions()
        .filter((session) =>
          (session.conversation.timelineItems ?? []).some(
            (item) => item.id === itemId,
          ),
        );
      return matches.length === 1
        ? { session: matches[0], conversation: matches[0].conversation }
        : undefined;
    }
    return undefined;
  }

  hasPendingAction(sessionId: string): boolean {
    return Array.from(this.pendingActionsByActionId.values()).some(
      (record) => record.sessionId === sessionId,
    );
  }

  isClosePending(sessionId: string): boolean {
    return Array.from(this.pendingCloses.values()).some(
      (record) => record.sessionId === sessionId,
    );
  }

  getTerminalError(sessionId: string): TemporaryTerminalErrorState | undefined {
    const error = this.terminalErrors.get(sessionId);
    return error ? { ...error } : undefined;
  }

  clearTerminalError(sessionId: string): void {
    this.terminalErrors.delete(sessionId);
  }

  setTerminalError(
    sessionId: string,
    state: TemporaryTerminalErrorState,
  ): void {
    this.terminalErrors.set(sessionId, { ...state });
  }

  removeMessageFromConversation(
    sessionId: string,
    clientUserMessageId: string,
  ): void {
    this.host.removeTemporaryConversationItem(sessionId, clientUserMessageId);
  }

  resolveTurnWaiter(sessionId: string, turnId: string, error?: unknown): void {
    const key = sessionId + ":" + turnId;
    const waiter = this.turnWaiters.get(key);
    if (!waiter) return;
    this.turnWaiters.delete(key);
    if (error) waiter.deferred.reject(error);
    else waiter.deferred.resolve();
  }

  waitForTurnTerminal(sessionId: string, turnId: string): Promise<void> {
    return this.waitForTurnTerminalInternal(sessionId, turnId);
  }

  setTemporaryStatus(
    sessionId: string,
    status: TemporarySessionStatus,
    runtimeError?: string,
    activeTurnId?: string,
    clearActiveTurnId = false,
  ): void {
    this.setStatus(
      sessionId,
      status,
      runtimeError,
      activeTurnId,
      clearActiveTurnId,
    );
  }

  trackOperation<T>(promise: Promise<T>): Promise<T> {
    return this.track(promise);
  }

  getTemporaryMessageByClientId(
    clientUserMessageId: string,
  ): { session: TemporarySession; message: Message } | undefined {
    for (const session of this.host.getTemporarySessions()) {
      const message = session.conversation.timelineItems?.find(
        (item): item is Message =>
          item.kind === "message" &&
          item.authorKind === "user" &&
          item.clientUserMessageId === clientUserMessageId,
      );
      if (message) {
        return { session, message };
      }
    }
    return undefined;
  }

  private temporaryActionKey(
    sessionId: string,
    value: string | number,
  ): string {
    return sessionId + ":" + String(value);
  }

  private normalizePermissions(
    permissions: TemporarySessionPermissionProfile,
  ): TemporarySessionPermissionProfile {
    if (
      !permissions ||
      typeof permissions.network !== "boolean" ||
      typeof permissions.localRead !== "boolean" ||
      typeof permissions.localWrite !== "boolean"
    ) {
      throw new Error("Temporary session permissions are invalid");
    }
    return {
      network: permissions.network,
      localRead: permissions.localRead,
      localWrite: permissions.localWrite,
    };
  }

  private updateSession(
    sessionId: string,
    patch: Omit<TemporarySessionViewPatch, "updatedAt"> & {
      updatedAt?: string;
    },
    emit = true,
  ): TemporarySession | undefined {
    return this.host.updateTemporarySession(
      sessionId,
      { ...patch, updatedAt: patch.updatedAt ?? nowIso(this.host.now) },
      emit,
    );
  }

  private setStatus(
    sessionId: string,
    status: TemporarySessionStatus,
    runtimeError?: string,
    activeTurnId?: string,
    clearActiveTurnId = false,
  ): void {
    this.updateSession(sessionId, {
      status,
      ...(clearActiveTurnId
        ? { activeTurnId: null, activeTurnStartedAt: null }
        : activeTurnId === undefined
          ? {}
          : { activeTurnId }),
      ...(status === "Error" || status === "Recovery failed"
        ? { runtimeError }
        : { runtimeError: null }),
    });
  }

  private sendQueuedTemporaryBatch(
    sessionId: string,
    batch: QueuedMessageBatchDispatch,
    inputText: string,
    requestId?: string,
  ): Promise<SendTemporarySessionMessageResponse> {
    const session = this.host.getTemporarySessionById(sessionId);
    if (!session || !session.open) {
      return Promise.reject(new Error("Temporary session is unavailable"));
    }
    if (this.isClosePending(sessionId)) {
      return Promise.reject(new Error("Temporary session is closing"));
    }
    if (this.hasPendingAction(sessionId)) {
      return Promise.reject(
        new Error("Resolve the pending action before sending a message"),
      );
    }
    this.host.assertAppServerAvailable();
    const busy = this.busySessions.get(sessionId);
    if (busy && busy !== batch.wireRequestId) {
      return Promise.reject(
        new Error("Temporary session operation is already in progress"),
      );
    }

    return this.track(
      (async () => {
        this.busySessions.set(sessionId, batch.wireRequestId);
        try {
          const lease = await this.host.acquireAppServer();
          let threadId = session.threadId;
          if (!threadId) {
            const persisted =
              this.host.getPersistedTemporarySessionById(sessionId);
            if (!persisted) {
              throw new Error("Persisted temporary session is missing");
            }
            threadId = (
              await this.bootstrapThread(
                sessionId,
                session,
                persisted,
                lease,
                requestId,
              )
            ).threadId;
          }
          const policy = resolveTemporarySessionPolicy(
            session.permissions,
            session.scratchPath,
          );
          const first = batch.members[0];
          if (!first) {
            throw new Error("Queued message batch is empty");
          }
          if (first.inlineImages?.length) {
            await this.host.promoteMessageImages(
              first.conversationId,
              first.body,
              first.inlineImages,
            );
          }
          const input = await this.host.buildMessageImageInput(
            first.conversationId,
            inputText,
            shiftMessageImageReferences(
              first.body,
              inputText,
              first.inlineImages,
            ),
          );
          const attempt: PersistedUserMessageAttemptV1 = {
            version: 1,
            wireRequestId: batch.wireRequestId,
            targetKind: "temporary-session",
            targetId: sessionId,
            conversationId: session.conversation.id,
            threadId,
            inputText,
            members: batch.members.map((member) => ({
              clientUserMessageId: member.clientUserMessageId,
              body: member.body,
              ...(member.inlineImages?.length
                ? {
                    inlineImages: member.inlineImages.map((image) => ({
                      ...image,
                    })),
                  }
                : {}),
              ...(member.inputKind ? { inputKind: member.inputKind } : {}),
              ...(member.sender ? { sender: member.sender } : {}),
              dispatchMode: member.dispatchMode,
              ...(member.requestedDispatchMode
                ? { requestedDispatchMode: member.requestedDispatchMode }
                : {}),
              ...(member.artifactReferences
                ? { artifactReferences: [...member.artifactReferences] }
                : {}),
              createdAt: member.createdAt,
            })),
            createdAt: nowIso(this.host.now),
          };
          const persisted = await batch.persistPreparedAttempt(attempt);
          if (!persisted) {
            throw new Error("Queued message batch changed before dispatch");
          }
          const result = await lease.request("turn/start", {
            threadId,
            clientUserMessageId: batch.wireRequestId,
            input,
            model: session.model,
            ...(session.effort ? { effort: session.effort } : {}),
            sandboxPolicy: policy.sandboxPolicy,
          });
          const turnRecord = getRecord(getRecord(result)?.turn);
          const turnId = getString(turnRecord?.id);
          if (!turnId) {
            throw new Error("Temporary turn request did not return a turn id");
          }
          if (turnRecord) {
            this.applyTemporaryTurnSnapshot(sessionId, turnRecord, false);
          }
          const currentSession = this.host.getTemporarySessionById(sessionId);
          this.updateSession(sessionId, {
            status: "Running",
            activeTurnId: turnId,
            activeTurnStartedAt:
              providerTurnStartedAt(turnRecord) ??
              (currentSession?.activeTurnId === turnId
                ? currentSession.activeTurnStartedAt
                : undefined) ??
              nowIso(this.host.now),
            runtimeError: null,
            ...(threadId !== session.threadId ? { threadId } : {}),
          });
          return {
            accepted: true,
            turnId,
            clientUserMessageId: batch.wireRequestId,
            dispatchMode: "queue",
            outcome: "accepted",
            queued: false,
          };
        } catch (error) {
          const visibleMessage = formatAppServerError(error);
          const currentSession = this.host.getTemporarySessionById(sessionId);
          this.setStatus(
            sessionId,
            "Error",
            visibleMessage,
            currentSession?.activeTurnId,
          );
          if (currentSession?.activeTurnId) {
            this.terminalErrors.set(sessionId, {
              turnId: currentSession.activeTurnId,
              message: visibleMessage,
              phase: "pending",
            });
          }
          await this.host.log({
            severity: "error",
            component: "runtime",
            event: "temporary-session.message.failed",
            requestId,
            threadId: session.threadId,
            itemId: batch.wireRequestId,
            detail: visibleMessage,
          });
          if (error instanceof AppServerRequestError) {
            throw new AppServerRequestError(
              { ...error.info, message: visibleMessage },
              error.requestOutcome,
            );
          }
          throw new Error(visibleMessage);
        } finally {
          this.busySessions.delete(sessionId);
        }
      })(),
    );
  }

  private messageBodyForAgent(
    body: string,
    sender?: PersistedMessageSenderV1,
    inputKind?: SendTemporarySessionMessageRequest["inputKind"],
  ): string {
    return renderSingleMessageInput(body, sender, inputKind);
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    this.inFlightOperations.add(promise);
    void promise.then(
      () => this.inFlightOperations.delete(promise),
      () => this.inFlightOperations.delete(promise),
    );
    return promise;
  }

  private markMessageAccepted(
    clientUserMessageId: string,
    acceptedAt: string,
  ): void {
    const pending = this.pendingMessages.get(clientUserMessageId);
    if (!pending) {
      return;
    }
    this.host.updateTemporaryConversationItem(
      pending.sessionId,
      clientUserMessageId,
      (item) =>
        item.kind === "message"
          ? { ...item, timestamp: acceptedAt, deliveryStatus: "sent" }
          : item,
    );
    this.pendingMessages.delete(clientUserMessageId);
  }

  private markMessageFailed(
    clientUserMessageId: string,
    message: string,
  ): void {
    const pending = this.pendingMessages.get(clientUserMessageId);
    if (!pending) {
      return;
    }
    this.host.updateTemporaryConversationItem(
      pending.sessionId,
      clientUserMessageId,
      (item) =>
        item.kind === "message"
          ? { ...item, deliveryStatus: "failed", deliveryError: message }
          : item,
    );
    this.pendingMessages.delete(clientUserMessageId);
  }

  async createTemporarySession(
    request: CreateTemporarySessionRequest,
    context: TemporarySessionRequestContext = {},
  ): Promise<CreateTemporarySessionResponse> {
    this.host.assertAcceptingRequests();
    const selectedSettings = this.host.resolveTemporaryModelSettings(
      request.model,
      request.effort,
    );
    const normalizedRequest: CreateTemporarySessionRequest = {
      ...request,
      title: request.title.trim(),
      effort: selectedSettings.effort,
      permissions: this.normalizePermissions(request.permissions),
    };
    if (!normalizedRequest.title) {
      throw new Error("Temporary session title is required");
    }
    if (
      normalizedRequest.presetKind !== "owner" &&
      normalizedRequest.presetKind !== "worker"
    ) {
      throw new Error("Temporary session preset kind is invalid");
    }

    const existing = this.host.getPersistedTemporarySessionByCreateId(
      normalizedRequest.clientCreateTemporarySessionId,
    );
    if (existing) {
      const existingRequest: CreateTemporarySessionRequest = {
        clientCreateTemporarySessionId: existing.clientCreateTemporarySessionId,
        title: existing.title,
        presetKind: existing.presetKind,
        presetId: existing.presetId,
        model: existing.model,
        effort: existing.effort,
        permissions: existing.permissions,
      };
      if (!sameTemporarySessionRequest(existingRequest, normalizedRequest)) {
        throw new Error(
          "clientCreateTemporarySessionId conflicts with an existing session",
        );
      }
      let session = this.host.getTemporarySessionById(existing.id);
      if (!session) {
        session = createTemporarySession(existing);
        this.host.replaceTemporarySessions([
          ...this.host.getTemporarySessions(),
          session,
        ]);
      }
      return { session };
    }

    const pending = this.pendingCreations.get(
      normalizedRequest.clientCreateTemporarySessionId,
    );
    if (pending) {
      if (!sameTemporarySessionRequest(pending.request, normalizedRequest)) {
        throw new Error(
          "clientCreateTemporarySessionId conflicts with an in-flight session",
        );
      }
      return pending.promise;
    }

    const deferred =
      this.host.createDeferredPromise<CreateTemporarySessionResponse>();
    const promise = deferred.promise;
    this.pendingCreations.set(
      normalizedRequest.clientCreateTemporarySessionId,
      {
        request: normalizedRequest,
        promise,
      },
    );
    const operation = (async (): Promise<void> => {
      const sessionId = "temporary-session-" + shortId();
      const scratchPath = temporarySessionScratchPath(sessionId);
      const policy = resolveTemporarySessionPolicy(
        normalizedRequest.permissions,
        scratchPath,
      );
      const resolvedPrompt = await this.host.resolveTemporarySessionPrompt({
        presetKind: normalizedRequest.presetKind,
        presetId: normalizedRequest.presetId,
        permissionSummary: policy.summary,
      });
      const createdAt = nowIso(this.host.now);
      const persisted: PersistedTemporarySessionV1 = {
        id: sessionId,
        clientCreateTemporarySessionId:
          normalizedRequest.clientCreateTemporarySessionId,
        title: normalizedRequest.title,
        scratchPath,
        presetKind: normalizedRequest.presetKind,
        presetId: normalizedRequest.presetId,
        model: normalizedRequest.model,
        effort: normalizedRequest.effort,
        permissions: normalizedRequest.permissions,
        effectivePolicy: policy,
        createdAt,
        updatedAt: createdAt,
        open: true,
        developerInstructions: resolvedPrompt.developerInstructions,
        resolvedProfilePrompt: resolvedPrompt.resolvedProfilePrompt,
      };
      await this.host.appendPersistedTemporarySession(persisted);
      const session = createTemporarySession(persisted);
      this.host.replaceTemporarySessions([
        ...this.host.getTemporarySessions(),
        session,
      ]);
      this.host.emitTemporarySession(session.id);
      deferred.resolve({
        session: this.host.getTemporarySessionById(session.id) ?? session,
      });
    })()
      .catch(async (error) => {
        const visibleMessage = formatAppServerError(error);
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "temporary-session.create.failed",
          requestId: context.requestId,
          detail: visibleMessage,
        });
        deferred.reject(new Error(visibleMessage));
      })
      .finally(() => {
        this.pendingCreations.delete(
          normalizedRequest.clientCreateTemporarySessionId,
        );
      });
    this.track(operation);
    return promise;
  }

  private applyTemporaryThreadSnapshot(
    sessionId: string,
    thread: JsonRecord,
    recoveryFailed: boolean,
  ): void {
    const session = this.host.getTemporarySessionById(sessionId);
    if (!session) {
      return;
    }
    const activeTurnId = this.host.getActiveTurnId(thread);
    const status = activeTurnId
      ? normalizeTemporaryThreadStatus(thread.status, recoveryFailed)
      : recoveryFailed
        ? "Recovery failed"
        : session.open
          ? normalizeTemporaryThreadStatus(thread.status, false)
          : "Closed";
    const turns = getArray(thread.turns) ?? [];
    const activeTurn = turns
      .map(getRecord)
      .find((turn) => getString(turn?.id) === activeTurnId);
    const activeTurnStartedAt = activeTurnId
      ? (providerTurnStartedAt(activeTurn) ??
        (session.activeTurnId === activeTurnId
          ? session.activeTurnStartedAt
          : undefined) ??
        null)
      : null;
    const snapshotItems = turns.flatMap((turn) =>
      normalizeTurnItems(
        getArray(getRecord(turn)?.items),
        session.title,
        this.host.now,
      ).flatMap((item) => this.host.projectUserMessageEcho(sessionId, item)),
    );
    const queuedClientIds = new Set(
      this.host.queue
        .listQueuedMessages(sessionId)
        .map((record) => record.clientUserMessageId),
    );
    for (const item of session.conversation.timelineItems ?? []) {
      if (
        item.kind === "message" &&
        item.deliveryStatus === "queued" &&
        !queuedClientIds.has(item.clientUserMessageId ?? item.id)
      ) {
        this.host.removeTemporaryConversationItem(sessionId, item.id);
      }
    }
    this.updateSession(sessionId, {
      status: status === "Idle" && !session.open ? "Closed" : status,
      activeTurnId: activeTurnId ?? null,
      activeTurnStartedAt,
      runtimeError:
        status === "Error" || status === "Recovery failed" ? undefined : null,
      mergeTimelineItems: snapshotItems,
    });
    this.host.emitTemporaryHistoryReplaced(sessionId);
  }

  private applyTemporaryTurnSnapshot(
    sessionId: string,
    turn: JsonRecord,
    recoveryFailed: boolean,
  ): void {
    const session = this.host.getTemporarySessionById(sessionId);
    if (!session) {
      return;
    }
    const turnId = getString(turn.id);
    const turnStatus = getString(turn.status);
    const receivedAt = nowIso(this.host.now);
    const normalizedItems = normalizeTurnItems(
      getArray(turn.items),
      session.title,
      this.host.now,
      receivedAt,
    ).flatMap((item) => this.host.projectUserMessageEcho(sessionId, item));
    let nextStatus: TemporarySessionStatus;
    if (turnStatus === "inProgress") {
      nextStatus = "Running";
    } else if (turnStatus === "interrupted") {
      nextStatus = "Interrupted";
    } else if (turnStatus === "failed") {
      nextStatus = recoveryFailed ? "Recovery failed" : "Error";
    } else {
      nextStatus = session.open ? "Idle" : "Closed";
    }
    const previousItems =
      session.conversation.timelineItems ?? session.conversation.messages;
    const previousById = new Map(previousItems.map((item) => [item.id, item]));
    const items = normalizedItems.map((item) => {
      const previousItem = previousById.get(item.id);
      return item.kind === "message" && previousItem?.kind === "message"
        ? {
            ...item,
            createdAt: previousItem.createdAt,
            ...(previousItem.timestamp
              ? { timestamp: previousItem.timestamp }
              : {}),
          }
        : item;
    });
    const hasChangedItems = items.some((item) => {
      const previousItem = previousById.get(item.id);
      return (
        previousItem === undefined ||
        !sameSnapshotTimelineItem(previousItem, item)
      );
    });
    const nextActiveTurnId = turnStatus === "inProgress" ? turnId : undefined;
    const activeTurnStartedAt = nextActiveTurnId
      ? (providerTurnStartedAt(turn) ??
        (session.activeTurnId === nextActiveTurnId
          ? session.activeTurnStartedAt
          : undefined) ??
        receivedAt)
      : null;
    const clearsRuntimeError =
      nextStatus !== "Error" && nextStatus !== "Recovery failed";
    const changesState =
      session.status !== (session.open ? nextStatus : "Closed") ||
      (session.activeTurnId ?? undefined) !== nextActiveTurnId ||
      session.activeTurnStartedAt !== (activeTurnStartedAt ?? undefined) ||
      (clearsRuntimeError && session.runtimeError != null);
    if (!hasChangedItems && !changesState) {
      return;
    }
    const nextSession = this.updateSession(sessionId, {
      status: session.open ? nextStatus : "Closed",
      activeTurnId: turnStatus === "inProgress" ? turnId : null,
      activeTurnStartedAt,
      runtimeError:
        nextStatus === "Error" || nextStatus === "Recovery failed"
          ? undefined
          : null,
      mergeTimelineItems: items,
    });
    if (!nextSession) {
      return;
    }
    const nextById = new Map(
      (
        nextSession.conversation.timelineItems ??
        nextSession.conversation.messages
      ).map((item) => [item.id, item]),
    );
    const changedItems = items.flatMap((item) => {
      const nextItem = nextById.get(item.id);
      const previousItem = previousById.get(item.id);
      return nextItem &&
        (previousItem === undefined ||
          !sameSnapshotTimelineItem(previousItem, nextItem))
        ? [nextItem]
        : [];
    });
    if (changedItems.length > 0) {
      this.host.emitTemporaryTurnUpdate(sessionId, changedItems);
    }
  }

  private resolveTurnWaiterInternal(
    sessionId: string,
    turnId: string,
    error?: unknown,
  ): void {
    const key = sessionId + ":" + turnId;
    const waiter = this.turnWaiters.get(key);
    if (!waiter) {
      return;
    }
    this.turnWaiters.delete(key);
    if (error) {
      waiter.deferred.reject(error);
    } else {
      waiter.deferred.resolve();
    }
  }

  private waitForTurnTerminalInternal(
    sessionId: string,
    turnId: string,
  ): Promise<void> {
    const session = this.host.getTemporarySessionById(sessionId);
    if (!session || session.activeTurnId !== turnId) {
      return Promise.resolve();
    }
    const key = sessionId + ":" + turnId;
    const existing = this.turnWaiters.get(key);
    if (existing) {
      return existing.deferred.promise;
    }
    const deferred = this.host.createDeferredPromise<void>();
    this.turnWaiters.set(key, { sessionId, turnId, deferred });
    return deferred.promise;
  }

  private async markRecoveryFailed(
    sessionId: string,
    message: string,
  ): Promise<void> {
    try {
      await this.host.updatePersistedTemporarySession(sessionId, {
        open: false,
        updatedAt: nowIso(this.host.now),
      });
    } catch (error) {
      await this.host.log({
        severity: "error",
        component: "runtime",
        event: "temporary-session.recovery-state.persist.failed",
        detail:
          error instanceof Error
            ? error.message
            : "Failed to persist temporary session recovery state",
      });
    }
    this.updateSession(sessionId, {
      open: false,
      status: "Recovery failed",
      activeTurnId: null,
      activeTurnStartedAt: null,
      runtimeError: message,
    });
  }

  private findPendingActionForSession(
    sessionId: string,
  ): PendingTemporaryActionRecord | undefined {
    return Array.from(this.pendingActionsByActionId.values()).find(
      (record) => record.sessionId === sessionId,
    );
  }

  recordActionRequired(
    context: TemporaryThreadContext,
    action: TimelineActionItem,
    requestId: string | number,
  ): string {
    const scopedAction = {
      ...action,
      id: this.temporaryActionKey(context.session.id, action.id),
    };
    const record: PendingTemporaryActionRecord = {
      actionId: scopedAction.id,
      sessionId: context.session.id,
      conversationId: context.conversation.id,
      requestId,
      requestKind: action.actionKind,
    };
    this.pendingActionsByRequestId.set(
      this.temporaryActionKey(context.session.id, requestId),
      record,
    );
    this.pendingActionsByActionId.set(scopedAction.id, record);
    this.setStatus(
      context.session.id,
      "Action required",
      undefined,
      context.session.activeTurnId,
    );
    this.host.upsertTemporaryConversationItem(context.session.id, scopedAction);
    return scopedAction.id;
  }

  findPendingAction(
    actionId: string,
  ): PendingTemporaryActionRecord | undefined {
    return this.pendingActionsByActionId.get(actionId);
  }

  setActionStatus(
    actionId: string,
    status: "pending" | "responding" | "resolved" | "failed",
    error?: string,
  ): void {
    const record = this.pendingActionsByActionId.get(actionId);
    if (!record) {
      return;
    }
    const item = this.host.updateTemporaryConversationItem(
      record.sessionId,
      actionId,
      (current) => {
        if (current.kind !== "action") return current;
        const retainAutomaticMarker =
          (status === "responding" || status === "failed") &&
          current.automaticDecisionPending === true;
        const {
          automaticDecisionPending: _automaticDecisionPending,
          ...withoutAutomaticDecisionPending
        } = current;
        return {
          ...withoutAutomaticDecisionPending,
          ...(retainAutomaticMarker ? { automaticDecisionPending: true } : {}),
          status,
          ...(status === "failed" && error ? { error } : {}),
        };
      },
    );
    if (
      status === "resolved" ||
      (status === "failed" &&
        !(item?.kind === "action" && item.automaticDecisionPending === true))
    ) {
      this.pendingActionsByActionId.delete(actionId);
      this.pendingActionsByRequestId.delete(
        this.temporaryActionKey(record.sessionId, record.requestId),
      );
    }
    if (status === "resolved" && item) {
      this.host.emitTemporaryActionResolved(
        record.sessionId,
        record.conversationId,
        actionId,
      );
    }
  }

  restoreAutomaticApprovalForManualDecision(actionId: string): void {
    const record = this.pendingActionsByActionId.get(actionId);
    if (!record) return;
    this.host.updateTemporaryConversationItem(
      record.sessionId,
      actionId,
      (current) => {
        if (
          current.kind !== "action" ||
          (current.status !== "pending" && current.status !== "failed")
        ) {
          return current;
        }
        const {
          automaticDecisionPending: _automaticDecisionPending,
          ...withoutAutomaticDecisionPending
        } = current;
        return { ...withoutAutomaticDecisionPending, status: "pending" };
      },
    );
  }

  clearAutomaticDecisionPending(actionId: string): void {
    const record = this.pendingActionsByActionId.get(actionId);
    if (!record) return;
    this.host.updateTemporaryConversationItem(
      record.sessionId,
      actionId,
      (current) => {
        if (current.kind !== "action") return current;
        const {
          automaticDecisionPending: _automaticDecisionPending,
          ...withoutAutomaticDecisionPending
        } = current;
        return withoutAutomaticDecisionPending;
      },
    );
  }

  resolveActionForRequest(sessionId: string, requestId: string | number): void {
    const record = this.pendingActionsByRequestId.get(
      this.temporaryActionKey(sessionId, requestId),
    );
    if (!record) {
      return;
    }
    this.setActionStatus(record.actionId, "resolved");
    const session = this.host.getTemporarySessionById(sessionId);
    if (session?.status === "Action required") {
      this.setStatus(
        sessionId,
        session.open ? (session.activeTurnId ? "Running" : "Idle") : "Closed",
        undefined,
        session.activeTurnId,
      );
    }
  }

  getPendingTemporaryAction(
    sessionId: string,
  ): PendingTemporaryActionRecord | undefined {
    return this.findPendingActionForSession(sessionId);
  }

  private async resumeFromRecovery(
    persisted: PersistedTemporarySessionV1,
  ): Promise<string | undefined> {
    if (!persisted.threadId) {
      return undefined;
    }
    const session = this.host.getTemporarySessionById(persisted.id);
    if (!session) {
      return undefined;
    }
    try {
      assertTemporarySessionScratchPath(persisted.scratchPath);
      const lease = await this.host.acquireAppServer();
      const policy = resolveTemporarySessionPolicy(
        persisted.permissions,
        persisted.scratchPath,
      );
      const response = await lease.request("thread/resume", {
        threadId: persisted.threadId,
        cwd: persisted.scratchPath,
        baseInstructions: EMPTY_BASE_INSTRUCTIONS,
        developerInstructions: persisted.developerInstructions,
        model: persisted.model,
        sandbox: policy.sandbox,
      });
      const effectivePolicy = applyAcceptedTemporarySessionPolicy(
        policy,
        persisted.permissions,
        response,
        persisted.scratchPath,
      );
      const threadRecord = getRecord(getRecord(response)?.thread);
      const resumedThreadId = getString(threadRecord?.id);
      if (!threadRecord || resumedThreadId !== persisted.threadId) {
        throw new Error("thread/resume returned a different temporary thread");
      }
      if (this.host.isShuttingDown() || !lease.isCurrent()) {
        return undefined;
      }
      await this.host.updatePersistedTemporarySession(persisted.id, {
        effectivePolicy,
        open: true,
        updatedAt: nowIso(this.host.now),
      });
      if (this.host.isShuttingDown() || !lease.isCurrent()) {
        return undefined;
      }
      this.updateSession(persisted.id, {
        effectivePolicy,
        open: true,
        status: "Idle",
        runtimeError: null,
      });
      this.applyTemporaryThreadSnapshot(persisted.id, threadRecord, false);
      return undefined;
    } catch (error) {
      const message = formatAppServerError(error);
      if (this.host.isShuttingDown()) {
        return undefined;
      }
      await this.markRecoveryFailed(persisted.id, message);
      return message;
    }
  }

  async resumePersistedSession(
    persisted: PersistedTemporarySessionV1,
  ): Promise<string | undefined> {
    return this.resumeFromRecovery(persisted);
  }

  private async bootstrapThread(
    sessionId: string,
    session: TemporarySession,
    persisted: PersistedTemporarySessionV1,
    lease: TemporaryAppServerLease,
    requestId?: string,
  ): Promise<{ threadId: string; session: TemporarySession }> {
    const policy = resolveTemporarySessionPolicy(
      session.permissions,
      session.scratchPath,
    );
    let bootstrappedThreadId: string | undefined;
    let scratchCreated = false;
    try {
      await mkdir(session.scratchPath, { recursive: true });
      scratchCreated = true;
      assertTemporarySessionScratchPath(session.scratchPath);
      const threadStart = await lease.request("thread/start", {
        cwd: session.scratchPath,
        baseInstructions: EMPTY_BASE_INSTRUCTIONS,
        developerInstructions: persisted.developerInstructions,
        model: session.model,
        sandbox: policy.sandbox,
        ephemeral: false,
      });
      const threadRecord = getRecord(getRecord(threadStart)?.thread);
      bootstrappedThreadId = getString(threadRecord?.id);
      const effectivePolicy = applyAcceptedTemporarySessionPolicy(
        policy,
        session.permissions,
        threadStart,
        session.scratchPath,
      );
      if (!threadRecord || !bootstrappedThreadId) {
        throw new Error(
          "thread/start did not return a temporary session thread id",
        );
      }
      await this.host.updatePersistedTemporarySession(session.id, {
        threadId: bootstrappedThreadId,
        effectivePolicy,
        open: true,
        updatedAt: nowIso(this.host.now),
      });
      const bootstrapped = this.updateSession(session.id, {
        threadId: bootstrappedThreadId,
        effectivePolicy,
        status: "Idle",
        runtimeError: null,
      });
      if (!bootstrapped) {
        throw new Error(
          "Temporary session disappeared during thread bootstrap",
        );
      }
      this.applyTemporaryThreadSnapshot(session.id, threadRecord, false);
      return { threadId: bootstrappedThreadId, session: bootstrapped };
    } catch (error) {
      if (bootstrappedThreadId) {
        try {
          await lease.request("thread/unsubscribe", {
            threadId: bootstrappedThreadId,
          });
        } catch (cleanupError) {
          await this.host.log({
            severity: "error",
            component: "runtime",
            event: "temporary-session.bootstrap.cleanup.failed",
            requestId,
            sessionId,
            threadId: bootstrappedThreadId,
            detail:
              cleanupError instanceof Error
                ? cleanupError.message
                : "Failed to unsubscribe unpersisted temporary thread",
          });
        }
      }
      if (scratchCreated) {
        await rm(
          join(getOwnerFlowDataDir(), "temporary-sessions", session.id),
          {
            recursive: true,
            force: true,
          },
        );
      }
      throw error;
    }
  }

  async resumeTemporarySession(
    sessionId: string,
    request: ResumeTemporarySessionRequest,
    context: TemporarySessionRequestContext = {},
  ): Promise<ResumeTemporarySessionResponse> {
    this.host.assertAcceptingRequests();
    const previousResult = this.resumeResults.get(
      request.clientResumeTemporarySessionId,
    );
    if (previousResult) {
      if (previousResult.sessionId !== sessionId) {
        throw new Error(
          "clientResumeTemporarySessionId conflicts with another session",
        );
      }
      return previousResult.response;
    }
    const persisted = this.host.getPersistedTemporarySessionById(sessionId);
    const session = this.host.getTemporarySessionById(sessionId);
    if (!persisted || !session) {
      throw new Error("Temporary session not found");
    }
    const pending = this.pendingResumes.get(
      request.clientResumeTemporarySessionId,
    );
    if (pending) {
      if (pending.sessionId !== sessionId) {
        throw new Error(
          "clientResumeTemporarySessionId conflicts with another session",
        );
      }
      return pending.promise;
    }
    const busy = this.busySessions.get(sessionId);
    if (busy && busy !== request.clientResumeTemporarySessionId) {
      throw new Error("Temporary session operation is already in progress");
    }
    if (session.open) {
      const response: ResumeTemporarySessionResponse = {
        accepted: true,
        session,
        clientResumeTemporarySessionId: request.clientResumeTemporarySessionId,
      };
      this.resumeResults.set(request.clientResumeTemporarySessionId, {
        sessionId,
        response,
      });
      return response;
    }

    const operation = this.track(
      (async (): Promise<ResumeTemporarySessionResponse> => {
        this.busySessions.set(
          sessionId,
          request.clientResumeTemporarySessionId,
        );
        try {
          if (!persisted.threadId) {
            await this.host.updatePersistedTemporarySession(sessionId, {
              open: true,
              updatedAt: nowIso(this.host.now),
            });
            const nextSession = this.updateSession(sessionId, {
              open: true,
              status: "Not started",
              runtimeError: null,
            });
            if (!nextSession) {
              throw new Error("Temporary session disappeared during resume");
            }
            const result: ResumeTemporarySessionResponse = {
              accepted: true,
              session: nextSession,
              clientResumeTemporarySessionId:
                request.clientResumeTemporarySessionId,
            };
            this.resumeResults.set(request.clientResumeTemporarySessionId, {
              sessionId,
              response: result,
            });
            return result;
          }

          assertTemporarySessionScratchPath(persisted.scratchPath);
          const lease = await this.host.acquireAppServer();
          const policy = resolveTemporarySessionPolicy(
            persisted.permissions,
            persisted.scratchPath,
          );
          const response = await lease.request("thread/resume", {
            threadId: persisted.threadId,
            cwd: persisted.scratchPath,
            baseInstructions: EMPTY_BASE_INSTRUCTIONS,
            developerInstructions: persisted.developerInstructions,
            model: persisted.model,
            sandbox: policy.sandbox,
          });
          const effectivePolicy = applyAcceptedTemporarySessionPolicy(
            policy,
            persisted.permissions,
            response,
            persisted.scratchPath,
          );
          const threadRecord = getRecord(getRecord(response)?.thread);
          const resumedThreadId = getString(threadRecord?.id);
          if (!threadRecord || resumedThreadId !== persisted.threadId) {
            throw new Error(
              "thread/resume did not preserve the temporary thread",
            );
          }
          if (this.host.isShuttingDown() || !lease.isCurrent()) {
            throw new Error(
              "App Server changed during temporary session resume",
            );
          }
          await this.host.updatePersistedTemporarySession(sessionId, {
            effectivePolicy,
            open: true,
            updatedAt: nowIso(this.host.now),
          });
          this.updateSession(sessionId, {
            effectivePolicy,
            open: true,
            status: "Idle",
            runtimeError: null,
          });
          this.applyTemporaryThreadSnapshot(sessionId, threadRecord, false);
          const nextSession = this.host.getTemporarySessionById(sessionId);
          if (!nextSession) {
            throw new Error("Temporary session disappeared during resume");
          }
          const result: ResumeTemporarySessionResponse = {
            accepted: true,
            session: nextSession,
            clientResumeTemporarySessionId:
              request.clientResumeTemporarySessionId,
          };
          this.resumeResults.set(request.clientResumeTemporarySessionId, {
            sessionId,
            response: result,
          });
          return result;
        } catch (error) {
          const visibleMessage = formatAppServerError(error);
          await this.markRecoveryFailed(sessionId, visibleMessage);
          await this.host.log({
            severity: "error",
            component: "runtime",
            event: "temporary-session.resume.failed",
            requestId: context.requestId,
            detail: visibleMessage,
          });
          if (error instanceof AppServerRequestError) {
            throw new AppServerRequestError(
              { ...error.info, message: visibleMessage },
              error.requestOutcome,
            );
          }
          throw new Error(visibleMessage);
        } finally {
          this.busySessions.delete(sessionId);
        }
      })(),
    );
    this.pendingResumes.set(request.clientResumeTemporarySessionId, {
      sessionId,
      request,
      promise: operation,
    });
    void operation.then(
      () => {
        this.pendingResumes.delete(request.clientResumeTemporarySessionId);
      },
      () => {
        this.pendingResumes.delete(request.clientResumeTemporarySessionId);
      },
    );
    return operation;
  }

  async sendTemporarySessionMessage(
    sessionId: string,
    request: SendTemporarySessionMessageRequest,
    context: TemporarySessionRequestContext = {},
  ): Promise<SendTemporarySessionMessageResponse> {
    this.host.assertAcceptingRequests();
    const dispatchMode = request.dispatchMode ?? "queue";
    const session = this.host.getTemporarySessionById(sessionId);
    if (!session) throw new Error("Temporary session not found");
    if (!session.open) throw new Error("Temporary session is closed");
    assertTemporarySessionScratchPath(session.scratchPath);
    if (session.pendingCompaction) {
      throw new Error(
        "Wait for context compaction to finish before sending a message",
      );
    }
    if (context.queuedBatch) {
      return this.sendQueuedTemporaryBatch(
        sessionId,
        context.queuedBatch,
        request.body,
        context.requestId,
      );
    }

    const target = {
      sessionId,
      body: request.body,
      inlineImages: request.inlineImages,
      inputKind: request.inputKind,
      dispatchMode: request.dispatchMode,
    };
    const persistedQueued = this.host.queue.findPersistedQueuedMessage(
      request.clientUserMessageId,
    );
    const requestedDispatchMode =
      context.dispatchQueued && persistedQueued
        ? (persistedQueued.requestedDispatchMode ??
          persistedQueued.dispatchMode)
        : dispatchMode;
    if (persistedQueued && !context.dispatchQueued) {
      if (!this.host.queue.messageTargetMatches(persistedQueued, target)) {
        throw new Error(
          "clientUserMessageId conflicts with an existing queued message",
        );
      }
      this.host.queue.restoreQueuedTemporaryMessage(persistedQueued);
      if (persistedQueued.acceptedTurnId) {
        return {
          accepted: true,
          turnId: persistedQueued.acceptedTurnId,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode: "queue",
          outcome: "accepted",
          queued: false,
        };
      }
      return this.host.queue.queuedMessageResponse(persistedQueued);
    }
    const persistedOutcome = this.host.queue.findPersistedUserMessageOutcome(
      request.clientUserMessageId,
    );
    if (persistedOutcome) {
      if (!this.host.queue.messageTargetMatches(persistedOutcome, target)) {
        throw new Error(
          "clientUserMessageId conflicts with an existing message outcome",
        );
      }
      return this.host.queue.persistedOutcomeResponse(persistedOutcome);
    }
    if (context.dispatchQueued && this.isClosePending(sessionId)) {
      if (!persistedQueued) {
        throw new Error("Queued temporary message not found during close");
      }
      return this.host.queue.queuedMessageResponse(persistedQueued);
    }
    if (this.hasPendingAction(sessionId)) {
      throw new Error("Resolve the pending action before sending a message");
    }
    this.host.assertAppServerAvailable();
    if (
      (session.status === "Error" && session.activeTurnId !== undefined) ||
      session.status === "Recovery failed"
    ) {
      throw new Error(
        "Current temporary turn is finishing after an App Server error",
      );
    }
    if (session.status === "Interrupting") {
      throw new Error(
        "Wait for the interruption to finish before sending a message",
      );
    }

    const existing = this.getTemporaryMessageByClientId(
      request.clientUserMessageId,
    );
    if (existing) {
      if (
        !sameTemporarySendIdentity(
          {
            sessionId: existing.session.id,
            body: existing.message.body,
            inlineImages: existing.message.inlineImages,
            clientUserMessageId: request.clientUserMessageId,
            dispatchMode: existing.message.dispatchMode,
            inputKind: existing.message.inputKind,
          },
          {
            sessionId,
            body: request.body,
            inlineImages: request.inlineImages,
            clientUserMessageId: request.clientUserMessageId,
            dispatchMode:
              existing.message.deliveryStatus === "queued"
                ? (persistedQueued?.dispatchMode ?? request.dispatchMode)
                : request.dispatchMode,
            inputKind: request.inputKind,
          },
        )
      ) {
        throw new Error(
          "clientUserMessageId conflicts with an existing temporary message",
        );
      }
      if (existing.message.deliveryStatus === "sent") {
        return {
          accepted: true,
          turnId: existing.session.activeTurnId,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode: existing.message.dispatchMode ?? dispatchMode,
          outcome: "accepted",
          queued: false,
        };
      }
      if (
        existing.message.deliveryStatus === "queued" &&
        !context.dispatchQueued
      ) {
        return {
          accepted: true,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode: existing.message.dispatchMode ?? "queue",
          outcome: "queued",
          queued: true,
        };
      }
    }
    const pending = this.pendingSends.get(request.clientUserMessageId);
    if (pending) {
      if (
        pending.sessionId !== sessionId ||
        pending.request.body !== request.body ||
        JSON.stringify(pending.request.inlineImages ?? []) !==
          JSON.stringify(request.inlineImages ?? []) ||
        (pending.request.dispatchMode ?? "queue") !== dispatchMode ||
        pending.request.inputKind !== request.inputKind
      ) {
        throw new Error(
          "clientUserMessageId conflicts with another in-flight temporary message",
        );
      }
      return pending.promise;
    }

    const activeAtSubmission = session.activeTurnId !== undefined;
    if (request.inlineImages?.length) {
      await this.host.validateMessageImages(
        session.conversation.id,
        request.body,
        request.inlineImages,
      );
    }
    if (
      !context.dispatchQueued &&
      !(dispatchMode === "steer" && activeAtSubmission)
    ) {
      const queuedRecord: PersistedQueuedMessageV1 = {
        version: 1,
        clientUserMessageId: request.clientUserMessageId,
        targetKind: "temporary-session",
        targetId: sessionId,
        conversationId: session.conversation.id,
        ...(session.threadId ? { threadId: session.threadId } : {}),
        body: request.body,
        ...(request.inlineImages?.length
          ? {
              inlineImages: request.inlineImages.map((image) => ({ ...image })),
            }
          : {}),
        ...(request.inputKind ? { inputKind: request.inputKind } : {}),
        ...(context.sender ? { sender: context.sender } : {}),
        dispatchMode: "queue",
        requestedDispatchMode: dispatchMode,
        ...(context.artifactReferences
          ? { artifactReferences: [...context.artifactReferences] }
          : {}),
        createdAt: nowIso(this.host.now),
      };
      if (request.inlineImages?.length) {
        await this.host.promoteMessageImages(
          session.conversation.id,
          request.body,
          request.inlineImages,
        );
      }
      return this.track(this.host.queue.enqueueMessage(queuedRecord));
    }
    const busy = this.busySessions.get(sessionId);
    if (busy && busy !== request.clientUserMessageId)
      throw new Error("Temporary session operation is already in progress");
    this.host.queue.resumeTarget(sessionId);
    this.host.upsertTemporaryConversationItem(sessionId, {
      id: request.clientUserMessageId,
      authorKind: context.sender?.kind ?? "user",
      authorLabel: context.sender
        ? (context.sender.kind === "owner" ? "Owner " : "Worker ") +
          context.sender.name
        : "User",
      ...(context.sender ? { source: context.sender } : {}),
      kind: "message",
      body: request.body,
      ...(request.inlineImages?.length
        ? { inlineImages: request.inlineImages.map((image) => ({ ...image })) }
        : {}),
      createdAt: nowIso(this.host.now),
      deliveryStatus: "sending",
      clientUserMessageId: request.clientUserMessageId,
      dispatchMode,
      ...(request.inputKind ? { inputKind: request.inputKind } : {}),
    });
    this.pendingMessages.set(request.clientUserMessageId, {
      sessionId,
      conversationId: session.conversation.id,
      clientUserMessageId: request.clientUserMessageId,
      body: request.body,
      dispatchMode,
      expectedTurnId: session.activeTurnId,
    });
    let acceptedTurnId: string | undefined;
    const promise = this.track(
      (async (): Promise<SendTemporarySessionMessageResponse> => {
        this.busySessions.set(sessionId, request.clientUserMessageId);
        try {
          const lease = await this.host.acquireAppServer();
          let threadId = session.threadId;
          if (!threadId) {
            const persisted =
              this.host.getPersistedTemporarySessionById(sessionId);
            if (!persisted)
              throw new Error("Persisted temporary session is missing");
            threadId = (
              await this.bootstrapThread(
                sessionId,
                session,
                persisted,
                lease,
                context.requestId,
              )
            ).threadId;
          }
          let turnId: string | undefined;
          let turnIsActive = dispatchMode === "steer";
          let turnRecord: JsonRecord | undefined;
          const renderedBody = this.messageBodyForAgent(
            request.body,
            context.sender,
            request.inputKind,
          );
          const renderedInlineImages = shiftMessageImageReferences(
            request.body,
            renderedBody,
            request.inlineImages,
          );
          if (request.inlineImages?.length) {
            await this.host.promoteMessageImages(
              session.conversation.id,
              request.body,
              request.inlineImages,
            );
          }
          const input = await this.host.buildMessageImageInput(
            session.conversation.id,
            renderedBody,
            renderedInlineImages,
          );
          const currentSession = this.host.getTemporarySessionById(sessionId);
          if (
            context.expectedSteerTurnId &&
            currentSession?.activeTurnId !== context.expectedSteerTurnId
          ) {
            throw new Error("Target turn changed before queued message steer");
          }
          if (dispatchMode === "steer" && currentSession?.activeTurnId) {
            const result = await lease.request("turn/steer", {
              threadId,
              clientUserMessageId: request.clientUserMessageId,
              input,
              expectedTurnId:
                context.expectedSteerTurnId ?? currentSession.activeTurnId,
            });
            turnId = getString(getRecord(result)?.turnId);
          } else {
            const policy = resolveTemporarySessionPolicy(
              session.permissions,
              session.scratchPath,
            );
            const result = await lease.request("turn/start", {
              threadId,
              clientUserMessageId: request.clientUserMessageId,
              input,
              model: session.model,
              ...(session.effort ? { effort: session.effort } : {}),
              sandboxPolicy: policy.sandboxPolicy,
            });
            turnRecord = getRecord(getRecord(result)?.turn);
            turnId = getString(turnRecord?.id);
            turnIsActive =
              !turnRecord || getString(turnRecord.status) === "inProgress";
            if (turnRecord)
              this.applyTemporaryTurnSnapshot(sessionId, turnRecord, false);
          }
          if (!turnId)
            throw new Error("Temporary turn request did not return a turn id");
          acceptedTurnId = turnId;
          const acceptedAt = nowIso(this.host.now);
          this.markMessageAccepted(request.clientUserMessageId, acceptedAt);
          if (turnIsActive) {
            const currentSession = this.host.getTemporarySessionById(sessionId);
            this.updateSession(sessionId, {
              status: "Running",
              activeTurnId: turnId,
              activeTurnStartedAt:
                providerTurnStartedAt(turnRecord) ??
                (currentSession?.activeTurnId === turnId
                  ? currentSession.activeTurnStartedAt
                  : undefined) ??
                nowIso(this.host.now),
              runtimeError: null,
            });
          }
          await this.host.queue.persistAcceptedUserMessage({
            version: 1,
            clientUserMessageId: request.clientUserMessageId,
            targetKind: "temporary-session",
            targetId: sessionId,
            body: request.body,
            ...(request.inlineImages?.length
              ? {
                  inlineImages: request.inlineImages.map((image) => ({
                    ...image,
                  })),
                }
              : {}),
            ...(request.inputKind ? { inputKind: request.inputKind } : {}),
            ...(context.sender ? { sender: context.sender } : {}),
            dispatchMode,
            requestedDispatchMode,
            ...((context.artifactReferences ??
            persistedQueued?.artifactReferences)
              ? {
                  artifactReferences: [
                    ...(context.artifactReferences ??
                      persistedQueued?.artifactReferences ??
                      []),
                  ],
                }
              : {}),
            outcome: "accepted",
            turnId,
            createdAt: nowIso(this.host.now),
            acceptedAt,
          });
          await this.host.removeMessageImageDrafts(
            session.conversation.id,
            request.inlineImages,
          );
          return {
            accepted: true,
            turnId,
            clientUserMessageId: request.clientUserMessageId,
            dispatchMode,
            outcome: "accepted",
            queued: false,
          };
        } catch (error) {
          const visibleMessage = formatAppServerError(error);
          const steerTurnChanged =
            context.expectedSteerTurnId !== undefined &&
            visibleMessage ===
              "Target turn changed before queued message steer";
          if (steerTurnChanged && context.dispatchQueued && persistedQueued) {
            this.host.queue.restoreQueuedTemporaryMessage(persistedQueued);
          }
          if (acceptedTurnId === undefined) {
            if (!steerTurnChanged) {
              this.markMessageFailed(
                request.clientUserMessageId,
                visibleMessage,
              );
              this.setStatus(
                sessionId,
                "Error",
                visibleMessage,
                session.activeTurnId,
              );
              if (session.activeTurnId)
                this.terminalErrors.set(sessionId, {
                  turnId: session.activeTurnId,
                  message: visibleMessage,
                  phase: "pending",
                });
            }
          } else {
            const currentSession = this.host.getTemporarySessionById(sessionId);
            if (
              currentSession?.activeTurnId === acceptedTurnId &&
              (currentSession.status !== "Error" ||
                currentSession.runtimeError === visibleMessage)
            ) {
              this.setStatus(
                sessionId,
                "Error",
                visibleMessage,
                acceptedTurnId,
              );
              this.terminalErrors.set(sessionId, {
                turnId: acceptedTurnId,
                message: visibleMessage,
                phase: "pending",
              });
            }
          }
          await this.host.log({
            severity: "error",
            component: "runtime",
            event: "temporary-session.message.failed",
            requestId: context.requestId,
            threadId: session.threadId,
            itemId: request.clientUserMessageId,
            detail: visibleMessage,
          });
          if (error instanceof AppServerRequestError) {
            throw new AppServerRequestError(
              { ...error.info, message: visibleMessage },
              error.requestOutcome,
            );
          }
          throw new Error(visibleMessage);
        } finally {
          this.busySessions.delete(sessionId);
        }
      })(),
    );
    this.pendingSends.set(request.clientUserMessageId, {
      sessionId,
      request,
      promise,
    });
    void promise.then(
      () => this.pendingSends.delete(request.clientUserMessageId),
      () => this.pendingSends.delete(request.clientUserMessageId),
    );
    return promise;
  }

  async interruptTemporarySession(
    sessionId: string,
    context: TemporarySessionRequestContext = {},
  ): Promise<InterruptTemporarySessionResponse> {
    this.host.assertAcceptingRequests();
    const session = this.host.getTemporarySessionById(sessionId);
    if (!session) throw new Error("Temporary session not found");
    if (!session.activeTurnId)
      return { accepted: false, error: "Temporary session is not running" };
    const operation = (async (): Promise<InterruptTemporarySessionResponse> => {
      const lease = await this.host.acquireAppServer();
      const turnId = session.activeTurnId!;
      const previousStatus = session.status;
      this.interruptPreviousStatus.set(sessionId, previousStatus);
      this.setStatus(sessionId, "Interrupting", undefined, turnId);
      try {
        await lease.request("turn/interrupt", {
          threadId: session.threadId,
          turnId,
        });
        return { accepted: true, turnId };
      } catch (error) {
        const visibleMessage = formatAppServerError(error);
        const current = this.host.getTemporarySessionById(sessionId);
        if (current?.status === "Interrupting")
          this.setStatus(sessionId, previousStatus, undefined, turnId);
        this.interruptPreviousStatus.delete(sessionId);
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "temporary-session.interrupt.failed",
          requestId: context.requestId,
          threadId: session.threadId,
          turnId,
          detail: visibleMessage,
        });
        throw new Error(visibleMessage);
      }
    })();
    return this.track(operation);
  }

  async closeTemporarySession(
    sessionId: string,
    request: CloseTemporarySessionRequest,
    context: TemporarySessionRequestContext = {},
  ): Promise<CloseTemporarySessionResponse> {
    this.host.assertAcceptingRequests();
    const previousResult = this.closeResults.get(
      request.clientCloseTemporarySessionId,
    );
    if (previousResult) {
      if (previousResult.sessionId !== sessionId)
        throw new Error(
          "clientCloseTemporarySessionId conflicts with another session",
        );
      return previousResult.response;
    }
    const session = this.host.getTemporarySessionById(sessionId);
    if (!session) throw new Error("Temporary session not found");
    const pending = this.pendingCloses.get(
      request.clientCloseTemporarySessionId,
    );
    if (pending) {
      if (pending.sessionId !== sessionId)
        throw new Error(
          "clientCloseTemporarySessionId conflicts with another session",
        );
      return pending.promise;
    }
    const busy = this.busySessions.get(sessionId);
    if (busy && busy !== request.clientCloseTemporarySessionId)
      throw new Error("Temporary session operation is already in progress");
    if (!session.open) {
      const response: CloseTemporarySessionResponse = {
        accepted: true,
        session,
        clientCloseTemporarySessionId: request.clientCloseTemporarySessionId,
      };
      this.closeResults.set(request.clientCloseTemporarySessionId, {
        sessionId,
        response,
      });
      return response;
    }
    if (this.hasPendingAction(sessionId))
      throw new Error("Resolve the pending action before closing the session");
    const deferred =
      this.host.createDeferredPromise<CloseTemporarySessionResponse>();
    const promise = deferred.promise;
    const record: PendingTemporarySessionCloseRecord = {
      sessionId,
      request,
      promise,
      deferred,
      unsubscribeStarted: false,
    };
    this.pendingCloses.set(request.clientCloseTemporarySessionId, record);
    const operation = (async (): Promise<void> => {
      this.busySessions.set(sessionId, request.clientCloseTemporarySessionId);
      try {
        if (!session.threadId) {
          await this.host.updatePersistedTemporarySession(sessionId, {
            open: false,
            updatedAt: nowIso(this.host.now),
          });
          const closed = this.updateSession(sessionId, {
            open: false,
            status: "Closed",
            activeTurnId: null,
            runtimeError: null,
          });
          if (!closed)
            throw new Error("Temporary session disappeared after close");
          this.host.queue.pauseTarget(sessionId, "closing");
          const result: CloseTemporarySessionResponse = {
            accepted: true,
            session: closed,
            clientCloseTemporarySessionId:
              request.clientCloseTemporarySessionId,
          };
          this.closeResults.set(request.clientCloseTemporarySessionId, {
            sessionId,
            response: result,
          });
          deferred.resolve(result);
          return;
        }
        const lease = await this.host.acquireAppServer();
        const current = this.host.getTemporarySessionById(sessionId);
        if (!current)
          throw new Error("Temporary session disappeared during close");
        if (current.activeTurnId) {
          const turnId = current.activeTurnId;
          const previousStatus = current.status;
          this.interruptPreviousStatus.set(sessionId, previousStatus);
          this.setStatus(sessionId, "Interrupting", undefined, turnId);
          await lease.request("turn/interrupt", {
            threadId: current.threadId,
            turnId,
          });
          await this.waitForTurnTerminalInternal(sessionId, turnId);
          const afterInterrupt = this.host.getTemporarySessionById(sessionId);
          if (
            !afterInterrupt ||
            afterInterrupt.activeTurnId ||
            afterInterrupt.status === "Error" ||
            afterInterrupt.status === "Recovery failed"
          )
            throw new Error(
              afterInterrupt?.runtimeError ??
                "Temporary turn did not reach a terminal state",
            );
        }
        record.unsubscribeStarted = true;
        await lease.request("thread/unsubscribe", {
          threadId: current.threadId,
        });
        await this.host.updatePersistedTemporarySession(sessionId, {
          open: false,
          updatedAt: nowIso(this.host.now),
        });
        const closed = this.updateSession(sessionId, {
          open: false,
          status: "Closed",
          activeTurnId: null,
          runtimeError: null,
        });
        if (!closed)
          throw new Error("Temporary session disappeared during close");
        this.host.queue.pauseTarget(sessionId, "closing");
        const result: CloseTemporarySessionResponse = {
          accepted: true,
          session: closed,
          clientCloseTemporarySessionId: request.clientCloseTemporarySessionId,
        };
        this.closeResults.set(request.clientCloseTemporarySessionId, {
          sessionId,
          response: result,
        });
        deferred.resolve(result);
      } catch (error) {
        const visibleMessage = formatAppServerError(error);
        const current = this.host.getTemporarySessionById(sessionId);
        if (current?.status === "Interrupting")
          this.setStatus(
            sessionId,
            this.interruptPreviousStatus.get(sessionId) ?? "Running",
            undefined,
            current.activeTurnId,
          );
        this.host.upsertTemporaryConversationItem(sessionId, {
          kind: "activity",
          id: appServerErrorActivityId("temporary-session.close", {
            threadId: session.threadId,
          }),
          activityType: "error",
          title: "Temporary session close failed",
          body: visibleMessage,
        });
        deferred.reject(new Error(visibleMessage));
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "temporary-session.close.failed",
          requestId: context.requestId,
          threadId: session.threadId,
          detail: visibleMessage,
        });
      } finally {
        this.busySessions.delete(sessionId);
        this.interruptPreviousStatus.delete(sessionId);
        this.pendingCloses.delete(request.clientCloseTemporarySessionId);
      }
    })();
    this.track(operation);
    return promise;
  }

  applyThreadSnapshot(
    sessionId: string,
    thread: JsonRecord,
    recoveryFailed = false,
  ): void {
    this.applyTemporaryThreadSnapshot(sessionId, thread, recoveryFailed);
  }

  applyTurnSnapshot(
    sessionId: string,
    turn: JsonRecord,
    recoveryFailed = false,
  ): void {
    this.applyTemporaryTurnSnapshot(sessionId, turn, recoveryFailed);
  }

  async completeTurn(
    sessionId: string,
    turn: JsonRecord,
    turnId: string,
    matchesActiveTurn: boolean,
  ): Promise<void> {
    const session = this.host.getTemporarySessionById(sessionId);
    if (session?.activeTurnId !== undefined && turnId !== session.activeTurnId)
      return;
    const turnStatus = getString(turn.status);
    if (matchesActiveTurn && turnStatus !== "completed") {
      this.host.queue.pauseTarget(
        sessionId,
        turnStatus === "interrupted" ? "user-interruption" : "turn-failure",
      );
    }
    this.applyTemporaryTurnSnapshot(sessionId, turn, false);
    if (turnStatus === "failed") {
      const turnError = getRecord(turn.error);
      const pendingError = this.terminalErrors.get(sessionId);
      const safeError = turnError
        ? getAppServerErrorInfo(turnError, "Turn failed")
        : pendingError?.turnId === turnId
          ? { message: pendingError.message }
          : { message: "Turn failed" };
      const message = formatAppServerErrorInfo(safeError);
      this.updateSession(sessionId, {
        status: session?.open ? "Error" : "Closed",
        activeTurnId: null,
        runtimeError: message,
      });
      this.terminalErrors.set(sessionId, { turnId, message, phase: "final" });
    } else {
      this.terminalErrors.delete(sessionId);
    }
    await this.host.queue.finalizeAcceptedMessages(sessionId);
    this.resolveTurnWaiterInternal(sessionId, turnId);
    if (matchesActiveTurn) this.host.queue.dispatchNextQueuedMessage(sessionId);
  }

  applyThreadStatusChanged(sessionId: string, params: JsonRecord): void {
    const session = this.host.getTemporarySessionById(sessionId);
    if (!session) return;
    const normalized = normalizeTemporaryThreadStatus(params.status);
    if (normalized === "Error" || normalized === "Interrupted") {
      this.host.queue.pauseTarget(
        sessionId,
        normalized === "Interrupted" ? "user-interruption" : "turn-failure",
      );
    }
    const errorValue = getRecord(params.error);
    if (normalized === "Error" && session.activeTurnId) {
      const message = errorValue
        ? formatAppServerErrorInfo(
            getAppServerErrorInfo(errorValue, "Turn failed"),
          )
        : (session.runtimeError ?? "Temporary turn failed");
      this.terminalErrors.set(sessionId, {
        turnId: session.activeTurnId,
        message,
        phase: "pending",
      });
    }
    const terminal = this.terminalErrors.get(sessionId);
    const preserveTerminalError = Boolean(
      terminal &&
      session.status === "Error" &&
      (terminal.phase === "final" || terminal.turnId === session.activeTurnId),
    );
    if (preserveTerminalError && terminal) {
      this.setStatus(
        sessionId,
        "Error",
        terminal.message,
        terminal.phase === "pending" ? terminal.turnId : undefined,
      );
    } else if (this.hasPendingAction(sessionId) && normalized !== "Error") {
      this.setStatus(
        sessionId,
        "Action required",
        undefined,
        session.activeTurnId,
      );
    } else if (session.open) {
      this.setStatus(sessionId, normalized, undefined, session.activeTurnId);
    }
  }

  upsertTimelineItem(sessionId: string, item: TimelineItem): void {
    this.host.upsertTemporaryConversationItem(sessionId, item);
  }

  updateTimelineItem(
    sessionId: string,
    itemId: string,
    updater: (item: TimelineItem) => TimelineItem,
    delta?: string,
  ): TimelineItem | undefined {
    return this.host.updateTemporaryConversationItem(
      sessionId,
      itemId,
      updater,
      delta,
    );
  }

  updateFileChange(sessionId: string, params: JsonRecord): void {
    const itemId = getString(params.itemId);
    if (!itemId) return;
    this.host.updateTemporaryConversationItem(sessionId, itemId, (item) =>
      updateFileChangeItem(item, params.changes),
    );
  }

  async recordNotice(
    sessionId: string,
    notice: TemporaryAppServerNotice,
  ): Promise<void> {
    const session = this.host.getTemporarySessionById(sessionId);
    if (!session) return;
    this.host.upsertTemporaryConversationItem(sessionId, {
      kind: "activity",
      id: appServerErrorActivityId(notice.method, notice.params),
      activityType:
        notice.method === "error" && !notice.willRetry ? "error" : "warning",
      title: notice.willRetry ? "App Server retrying" : notice.method,
      body: notice.messageText,
    });
    if (notice.method === "error" && !notice.willRetry) {
      this.host.queue.pauseTarget(sessionId, "turn-failure");
      const turnId = getString(notice.params.turnId) ?? session.activeTurnId;
      if (turnId) {
        this.terminalErrors.set(sessionId, {
          turnId,
          message: notice.messageText,
          phase: "pending",
        });
        this.setStatus(sessionId, "Error", notice.messageText, turnId);
      } else {
        this.setStatus(sessionId, "Error", notice.messageText);
      }
    }
    await this.host.log({
      severity:
        notice.method === "error" && !notice.willRetry ? "error" : "warn",
      component: "app-server",
      event: notice.method,
      sessionId,
      threadId: session.threadId,
      turnId: getString(notice.params.turnId),
      itemId: getString(notice.params.itemId),
      category: notice.category,
      upstreamStatus: notice.upstreamStatus,
      detail: (notice.willRetry ? "will retry: " : "") + notice.messageText,
    });
  }

  failAction(actionId: string, message: string): void {
    this.setActionStatus(actionId, "failed", message);
  }

  failPendingActions(message: string): void {
    for (const record of [...this.pendingActionsByActionId.values()]) {
      this.setActionStatus(record.actionId, "failed", message);
    }
  }

  rejectPendingOperations(message: string): void {
    const error = new Error(message);
    for (const waiter of this.turnWaiters.values())
      waiter.deferred.reject(error);
    this.turnWaiters.clear();
    for (const pending of this.pendingCloses.values())
      pending.deferred.reject(error);
    this.pendingCloses.clear();
    this.interruptPreviousStatus.clear();
    this.busySessions.clear();
  }

  async waitForAllOperations(): Promise<void> {
    while (this.inFlightOperations.size > 0) {
      await Promise.allSettled([...this.inFlightOperations]);
    }
  }

  failActiveSessionsForAppServerFailure(message: string): void {
    this.rejectPendingOperations(message);
    for (const clientUserMessageId of [...this.pendingMessages.keys()])
      this.markMessageFailed(clientUserMessageId, message);
    for (const session of this.host.getTemporarySessions()) {
      const active = Boolean(session.activeTurnId);
      const pending = this.hasPendingAction(session.id);
      if (
        !active &&
        !pending &&
        session.status !== "Running" &&
        session.status !== "Interrupting"
      )
        continue;
      this.host.upsertTemporaryConversationItem(
        session.id,
        this.host.createTransportFailureActivity(session.id, message),
      );
      if (session.activeTurnId)
        this.terminalErrors.set(session.id, {
          turnId: session.activeTurnId,
          message,
          phase: "final",
        });
      this.updateSession(session.id, {
        status: "Error",
        activeTurnId: null,
        runtimeError: message,
      });
      this.host.queue.pauseTarget(session.id, "transport-failure");
    }
  }
}
