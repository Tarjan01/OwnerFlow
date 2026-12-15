import type {
  Agent,
  CompactOwnerRequest,
  CompactOwnerResponse,
  PersistedCompactionMarkerV1,
} from "@ownerflow/shared";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type { ProjectOperationHandle } from "../project/lifecycle";
import type { DeferredPromise } from "../support/deferred";
import { nowIso, sameCompactionRequest } from "../support/identity";
import { clipText } from "../support/json";

export type CompactionOwnerFailureMode = "restore" | "error";

interface CompactionOwnerSnapshot {
  projectId: string;
  ownerId: string;
  kind: Agent["kind"];
  threadId?: string;
  status: Agent["status"];
  activeTurnId?: string;
  runtimeError?: string;
}

export interface CompactionTimelineTarget {
  projectId: string;
  conversationId: string;
}

export interface RejectedCompactionOwnerState {
  status: Agent["status"];
  runtimeError?: string;
  preserveOwnerState: boolean;
}

export interface CompactionControllerHost {
  getOwnerSnapshot(ownerId: string): CompactionOwnerSnapshot | undefined;
  getTimelineTarget(threadId: string): CompactionTimelineTarget | undefined;
  hasPendingActionForOwner(ownerId: string): boolean;
  setCompactionPending(ownerId: string, pending: boolean): void;
  dispatchOwnerMessages(ownerId: string): void;
  assertProjectLifecycleAllowsMutation(projectId: string): void;
  assertOwnerMutationAvailable(ownerId: string): void;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(handle: ProjectOperationHandle): void;
  startOwnerCompaction(
    projectId: string,
    threadId: string,
    armRequest: (preRequestTurnId: string | undefined) => void,
  ): Promise<void>;
  findPersistedCompaction(
    clientCompactionId: string,
  ): PersistedCompactionMarkerV1 | undefined;
  listPersistedCompactionMarkers(
    projectId: string,
  ): readonly PersistedCompactionMarkerV1[] | undefined;
  persistCompactionMarker(
    projectId: string,
    marker: PersistedCompactionMarkerV1,
  ): Promise<void>;
  restoreOwnerStatusAfterCompaction(
    ownerId: string,
    turnId: string | undefined,
    previousStatus: Agent["status"],
  ): boolean;
  setOwnerError(ownerId: string, message: string): void;
  upsertCompactionActivity(
    projectId: string,
    conversationId: string,
    marker: PersistedCompactionMarkerV1,
  ): void;
  createDeferredPromise<T>(): DeferredPromise<T>;
  now(): Date;
  log(record: CoordinatorLogRecord): Promise<void>;
}

interface PendingCompactionRecord {
  ownerId: string;
  threadId: string;
  projectId: string;
  request: CompactOwnerRequest;
  promise: Promise<CompactOwnerResponse>;
  deferred: DeferredPromise<CompactOwnerResponse>;
  previousStatus: Agent["status"];
  startResolved: boolean;
  itemCompleted: boolean;
  terminalTurns: Map<string, { status?: string; errorMessage?: string }>;
  requestArmed?: boolean;
  preRequestTurnId?: string;
  operationTurnId?: string;
  provisionalTurnId?: string;
  observedProviderItemId?: string;
  turnId?: string;
  finalizing?: boolean;
  finalizationOwner?: "success" | "rejection";
  finalizationPromise?: Promise<void>;
  finalizationFailureMode?: CompactionOwnerFailureMode;
  settled?: boolean;
  projectOperation: ProjectOperationHandle;
}

interface RejectedCompactionRecord extends RejectedCompactionOwnerState {
  ownerId: string;
  threadId: string;
  turnId?: string;
  message: string;
}

interface CompactionRequestContext {
  requestId?: string;
}

export class CompactionController {
  private readonly pendingCompactionsById = new Map<
    string,
    PendingCompactionRecord
  >();
  private readonly rejectedCompactionItemIds = new Set<string>();
  private readonly rejectedCompactionTurnIds = new Set<string>();
  private readonly rejectedCompactionsByThreadKey = new Map<
    string,
    RejectedCompactionRecord
  >();
  private readonly providerMarkerWritesByThreadKey = new Map<
    string,
    Promise<void>
  >();

  constructor(private readonly host: CompactionControllerHost) {}

  async compactOwner(
    ownerId: string,
    request: CompactOwnerRequest,
    context: CompactionRequestContext = {},
  ): Promise<CompactOwnerResponse> {
    const existing = this.host.findPersistedCompaction(
      request.clientCompactionId,
    );
    if (existing) {
      if (existing.ownerId !== ownerId) {
        throw new Error(
          "clientCompactionId conflicts with an existing compaction",
        );
      }
      return {
        accepted: true,
        ownerId: existing.ownerId,
        threadId: existing.threadId,
        clientCompactionId: existing.clientCompactionId,
      };
    }

    const pending = this.pendingCompactionsById.get(request.clientCompactionId);
    if (pending) {
      if (
        pending.ownerId !== ownerId ||
        !sameCompactionRequest(pending.request, request)
      ) {
        throw new Error(
          "clientCompactionId conflicts with an in-flight compaction",
        );
      }
      return pending.promise;
    }
    if (this.hasPendingForOwner(ownerId)) {
      throw new Error(
        "Context compaction is already in progress for this Owner",
      );
    }

    if (!request.clientCompactionId.trim()) {
      throw new Error("clientCompactionId must be a non-empty string");
    }
    const owner = this.host.getOwnerSnapshot(ownerId);
    if (!owner || !owner.threadId) {
      throw new Error("Owner thread is not available");
    }
    this.host.assertProjectLifecycleAllowsMutation(owner.projectId);
    this.host.assertOwnerMutationAvailable(ownerId);
    const threadId = owner.threadId;
    if (
      (owner.status !== "Idle" && owner.status !== "Interrupted") ||
      owner.activeTurnId
    ) {
      throw new Error(
        "Context compaction is available only while the Owner is idle or interrupted with no active turn",
      );
    }
    if (this.host.hasPendingActionForOwner(ownerId)) {
      throw new Error(
        "Resolve the pending Action Required before compacting context",
      );
    }

    this.rejectedCompactionsByThreadKey.delete(
      compactionThreadKey(ownerId, threadId),
    );
    const deferred = this.host.createDeferredPromise<CompactOwnerResponse>();
    const projectOperation = this.host.beginProjectOperation(owner.projectId);
    const pendingRecord: PendingCompactionRecord = {
      ownerId,
      threadId,
      projectId: owner.projectId,
      request,
      promise: deferred.promise,
      deferred,
      previousStatus: owner.status,
      startResolved: false,
      itemCompleted: false,
      terminalTurns: new Map(),
      projectOperation,
    };
    this.pendingCompactionsById.set(request.clientCompactionId, pendingRecord);
    this.host.setCompactionPending(ownerId, true);

    void this.startPendingCompaction(pendingRecord, context);

    return deferred.promise;
  }

  hasPendingForOwner(ownerId: string): boolean {
    return Array.from(this.pendingCompactionsById.values()).some(
      (entry) => entry.ownerId === ownerId,
    );
  }

  hasPendingForOwnerThread(ownerId: string, threadId: string): boolean {
    return Boolean(this.findPendingCompaction(ownerId, threadId));
  }

  getRejectedOwnerState(
    ownerId: string,
    threadId: string,
  ): RejectedCompactionOwnerState | undefined {
    const record = this.rejectedCompactionsByThreadKey.get(
      compactionThreadKey(ownerId, threadId),
    );
    return record
      ? {
          status: record.status,
          runtimeError: record.runtimeError,
          preserveOwnerState: record.preserveOwnerState,
        }
      : undefined;
  }

  isRejectedIdentity(itemId: string | undefined, turnId: string | undefined) {
    return Boolean(
      (itemId && this.rejectedCompactionItemIds.has(itemId)) ||
      (turnId && this.rejectedCompactionTurnIds.has(turnId)),
    );
  }

  pendingThreadIdForTurn(turnId: string): string | undefined {
    return Array.from(this.pendingCompactionsById.values()).find(
      (entry) =>
        entry.turnId === turnId ||
        entry.provisionalTurnId === turnId ||
        entry.terminalTurns.has(turnId),
    )?.threadId;
  }

  pendingThreadIdForItem(itemId: string): string | undefined {
    return Array.from(this.pendingCompactionsById.values()).find(
      (entry) => entry.observedProviderItemId === itemId,
    )?.threadId;
  }

  persistedMarkersForOwner(
    projectId: string,
    ownerId: string,
  ): readonly PersistedCompactionMarkerV1[] | undefined {
    return this.host
      .listPersistedCompactionMarkers(projectId)
      ?.filter((marker) => marker.ownerId === ownerId);
  }

  findPersistedCompactionMarker(
    projectId: string,
    ownerId: string,
    threadId: string,
    itemId: string,
  ): PersistedCompactionMarkerV1 | undefined {
    return this.host
      .listPersistedCompactionMarkers(projectId)
      ?.find(
        (marker) =>
          marker.ownerId === ownerId &&
          marker.threadId === threadId &&
          (marker.itemId === itemId || marker.providerItemId === itemId),
      );
  }

  async resolveProviderMarker(
    projectId: string,
    ownerId: string,
    threadId: string,
    providerItemId: string,
    completed = false,
  ): Promise<PersistedCompactionMarkerV1 | undefined> {
    const markers = this.host.listPersistedCompactionMarkers(projectId);
    if (!markers) {
      return undefined;
    }

    const existing = markers.find(
      (marker) =>
        marker.ownerId === ownerId &&
        marker.threadId === threadId &&
        (marker.itemId === providerItemId ||
          marker.providerItemId === providerItemId),
    );
    if (existing && (!completed || existing.completed)) {
      return existing;
    }

    const marker: PersistedCompactionMarkerV1 = {
      ...(existing ?? {
        clientCompactionId: "server:" + providerItemId,
        itemId: providerItemId,
        providerItemId,
        ownerId,
        threadId,
        createdAt: nowIso(this.host.now),
      }),
      ...(completed ? { completed: true } : {}),
    };
    const key = compactionThreadKey(ownerId, threadId);
    const write = this.host.persistCompactionMarker(projectId, marker);
    this.providerMarkerWritesByThreadKey.set(key, write);
    try {
      await write;
    } finally {
      if (this.providerMarkerWritesByThreadKey.get(key) === write) {
        this.providerMarkerWritesByThreadKey.delete(key);
      }
    }
    return marker;
  }

  async waitForCompletionWrites(
    ownerId: string,
    threadId: string,
  ): Promise<void> {
    const key = compactionThreadKey(ownerId, threadId);
    let write = this.providerMarkerWritesByThreadKey.get(key);
    while (write) {
      await write;
      write = this.providerMarkerWritesByThreadKey.get(key);
    }
  }

  bindTurn(
    ownerId: string,
    threadId: string,
    turnId: string | undefined,
  ): void {
    if (!turnId) {
      return;
    }
    const pending = this.findPendingCompaction(ownerId, threadId, turnId);
    if (!pending || pending.turnId) {
      return;
    }
    pending.provisionalTurnId = turnId;
    if (
      pending.requestArmed &&
      !pending.operationTurnId &&
      turnId !== pending.preRequestTurnId
    ) {
      pending.operationTurnId = turnId;
    }
  }

  isPendingOperationTurn(
    ownerId: string,
    threadId: string,
    turnId: string | undefined,
  ): boolean {
    if (!turnId) {
      return false;
    }
    const pending = this.findPendingCompaction(ownerId, threadId, turnId);
    return Boolean(
      pending?.requestArmed &&
      (pending.operationTurnId === turnId || pending.turnId === turnId),
    );
  }

  async observeTurn(
    ownerId: string,
    threadId: string,
    turnId: string | undefined,
    status: string | undefined,
    errorMessage?: string,
    context: CompactionRequestContext = {},
  ): Promise<void> {
    const pending = this.findPendingCompaction(ownerId, threadId);
    if (!pending || !turnId || this.isRejectedIdentity(undefined, turnId)) {
      return;
    }
    pending.terminalTurns.set(turnId, { status, errorMessage });
    await this.advancePendingCompaction(pending, context);
  }

  async observeItem(
    ownerId: string,
    threadId: string,
    turnId: string | undefined,
    itemId: string,
    completed: boolean,
    context: CompactionRequestContext = {},
  ): Promise<boolean> {
    const owner = this.host.getOwnerSnapshot(ownerId);
    const pending = this.findPendingCompaction(
      ownerId,
      threadId,
      turnId,
      itemId,
    );
    const existingMarker =
      owner &&
      this.findPersistedCompactionMarker(
        owner.projectId,
        ownerId,
        threadId,
        itemId,
      );
    if (existingMarker?.completed) {
      if (pending && pending.operationTurnId === turnId) {
        pending.operationTurnId = undefined;
        pending.provisionalTurnId = undefined;
      }
      return true;
    }
    if (
      pending?.requestArmed &&
      !pending.turnId &&
      turnId &&
      turnId === pending.preRequestTurnId
    ) {
      if (completed && owner) {
        const target = this.host.getTimelineTarget(threadId);
        if (owner.threadId === threadId && target) {
          const marker = await this.resolveProviderMarker(
            target.projectId,
            ownerId,
            threadId,
            itemId,
            true,
          );
          if (marker) {
            this.host.upsertCompactionActivity(
              target.projectId,
              target.conversationId,
              marker,
            );
          }
          return true;
        }
      }
      return false;
    }
    if (!pending) {
      const consumed =
        this.isRejectedIdentity(itemId, turnId) ||
        this.hasPendingForOwnerThread(ownerId, threadId);
      if (!consumed && completed) {
        const target = this.host.getTimelineTarget(threadId);
        if (owner?.threadId === threadId && target) {
          const marker = await this.resolveProviderMarker(
            target.projectId,
            ownerId,
            threadId,
            itemId,
            true,
          );
          if (marker) {
            this.host.upsertCompactionActivity(
              target.projectId,
              target.conversationId,
              marker,
            );
          }
          return true;
        }
      }
      return consumed;
    }

    if (turnId) {
      pending.turnId ??= turnId;
      if (pending.requestArmed && turnId !== pending.preRequestTurnId) {
        pending.operationTurnId = turnId;
      }
      pending.provisionalTurnId = undefined;
    }
    pending.observedProviderItemId ??= itemId;
    if (completed) {
      pending.itemCompleted = true;
    }
    await this.advancePendingCompaction(pending, context);
    return true;
  }

  async rejectAllPending(
    message: string,
    ownerMode: CompactionOwnerFailureMode,
  ): Promise<void> {
    const pendingCompactions = Array.from(this.pendingCompactionsById.values());
    await Promise.all(
      pendingCompactions.map((pending) =>
        this.rejectPendingCompaction(pending, message, {}, undefined, {
          ownerMode,
        }),
      ),
    );
  }

  private async startPendingCompaction(
    pending: PendingCompactionRecord,
    requestContext: CompactionRequestContext,
  ): Promise<void> {
    try {
      await this.host.startOwnerCompaction(
        pending.projectId,
        pending.threadId,
        (preRequestTurnId) => {
          if (pending.settled) {
            throw new Error("Context compaction is no longer pending");
          }
          pending.requestArmed = true;
          pending.preRequestTurnId = preRequestTurnId;
        },
      );
      pending.startResolved = true;
      await this.advancePendingCompaction(pending, requestContext);
    } catch (error) {
      await this.rejectPendingCompaction(
        pending,
        visibleErrorMessage(error),
        requestContext,
        pending.projectId,
      );
    }
  }

  private async advancePendingCompaction(
    pending: PendingCompactionRecord,
    requestContext: CompactionRequestContext = {},
  ): Promise<void> {
    const terminalTurnId = pending.turnId ?? pending.operationTurnId;
    const terminalTurn = terminalTurnId
      ? pending.terminalTurns.get(terminalTurnId)
      : undefined;
    if (
      pending.settled ||
      pending.finalizing ||
      !pending.startResolved ||
      !terminalTurn
    ) {
      return;
    }

    if (terminalTurn.status !== "completed") {
      if (
        terminalTurn.status === "failed" ||
        terminalTurn.status === "interrupted"
      ) {
        await this.rejectPendingCompaction(
          pending,
          terminalTurn.errorMessage ??
            (terminalTurn.status === "interrupted"
              ? "Context compaction was interrupted"
              : "Context compaction failed"),
          requestContext,
        );
      }
      return;
    }

    if (!pending.itemCompleted) {
      return;
    }

    const target = this.host.getTimelineTarget(pending.threadId);
    if (!target) {
      await this.rejectPendingCompaction(
        pending,
        "Owner thread is no longer available",
        requestContext,
      );
      return;
    }

    pending.finalizing = true;
    pending.finalizationOwner = "success";
    const marker: PersistedCompactionMarkerV1 = {
      clientCompactionId: pending.request.clientCompactionId,
      itemId: "compaction-" + pending.request.clientCompactionId,
      providerItemId: pending.observedProviderItemId,
      ownerId: pending.ownerId,
      threadId: pending.threadId,
      createdAt: nowIso(this.host.now),
      completed: true,
    };

    pending.finalizationPromise = this.finalizeSuccessfulCompaction(
      pending,
      target,
      marker,
      requestContext,
    );
    await pending.finalizationPromise;
  }

  private async finalizeSuccessfulCompaction(
    pending: PendingCompactionRecord,
    target: CompactionTimelineTarget,
    marker: PersistedCompactionMarkerV1,
    requestContext: CompactionRequestContext,
  ): Promise<void> {
    try {
      await this.host.persistCompactionMarker(target.projectId, marker);
      this.host.upsertCompactionActivity(
        target.projectId,
        target.conversationId,
        marker,
      );
      await this.host.log({
        severity: "info",
        component: "runtime",
        event: "owner.compaction.completed",
        requestId: requestContext.requestId,
        projectId: target.projectId,
        ownerId: pending.ownerId,
        threadId: pending.threadId,
        itemId: marker.itemId,
      });
      pending.settled = true;
      this.pendingCompactionsById.delete(pending.request.clientCompactionId);
      this.host.setCompactionPending(pending.ownerId, false);
      this.host.finishProjectOperation(pending.projectOperation);
      this.host.dispatchOwnerMessages(pending.ownerId);
      pending.deferred.resolve({
        accepted: true,
        ownerId: pending.ownerId,
        threadId: pending.threadId,
        clientCompactionId: pending.request.clientCompactionId,
      });
    } catch (error) {
      await this.rejectPendingCompaction(
        pending,
        visibleErrorMessage(error),
        requestContext,
        undefined,
        { fromSuccessFinalization: true },
      );
    }
  }

  private async rejectPendingCompaction(
    pending: PendingCompactionRecord,
    message: string,
    requestContext: CompactionRequestContext = {},
    projectId?: string,
    options: {
      ownerMode?: CompactionOwnerFailureMode;
      fromSuccessFinalization?: boolean;
    } = {},
  ): Promise<void> {
    if (pending.settled) {
      return;
    }

    if (
      pending.finalizationOwner === "success" &&
      !options.fromSuccessFinalization
    ) {
      const requestedMode = options.ownerMode ?? "restore";
      if (
        pending.finalizationFailureMode !== "error" &&
        requestedMode === "error"
      ) {
        pending.finalizationFailureMode = requestedMode;
      } else {
        pending.finalizationFailureMode ??= requestedMode;
      }
      await pending.finalizationPromise;
      return;
    }

    if (
      pending.finalizationOwner === "rejection" &&
      !options.fromSuccessFinalization
    ) {
      return;
    }

    pending.finalizing = true;
    pending.finalizationOwner = "rejection";
    const ownerMode =
      options.ownerMode ?? pending.finalizationFailureMode ?? "restore";
    if (pending.observedProviderItemId) {
      this.rejectedCompactionItemIds.add(pending.observedProviderItemId);
    }
    const rejectedTurnId = pending.turnId ?? pending.operationTurnId;
    if (rejectedTurnId) {
      this.rejectedCompactionTurnIds.add(rejectedTurnId);
    }
    const target = this.host.getTimelineTarget(pending.threadId);
    const currentProjectId = target?.projectId ?? projectId;
    let status = pending.previousStatus;
    let runtimeError: string | undefined;
    let preserveOwnerState = false;
    const terminalOwnerState = this.currentOperationTerminalOwnerState(
      pending,
      rejectedTurnId,
    );
    if (terminalOwnerState) {
      status = terminalOwnerState.status;
      runtimeError = terminalOwnerState.runtimeError;
    } else if (
      ownerMode === "error" ||
      !this.host.restoreOwnerStatusAfterCompaction(
        pending.ownerId,
        rejectedTurnId,
        pending.previousStatus,
      )
    ) {
      this.host.setOwnerError(pending.ownerId, message);
      status = "Error";
      runtimeError = message;
      preserveOwnerState = true;
    }
    this.rejectedCompactionsByThreadKey.set(
      compactionThreadKey(pending.ownerId, pending.threadId),
      {
        ownerId: pending.ownerId,
        threadId: pending.threadId,
        turnId: rejectedTurnId,
        message,
        status,
        runtimeError,
        preserveOwnerState,
      },
    );
    pending.settled = true;
    this.pendingCompactionsById.delete(pending.request.clientCompactionId);
    this.host.setCompactionPending(pending.ownerId, false);
    this.host.finishProjectOperation(pending.projectOperation);
    this.host.dispatchOwnerMessages(pending.ownerId);
    pending.deferred.reject(new Error(message));
    await this.host.log({
      severity: "error",
      component: "runtime",
      event: "owner.compaction.failed",
      requestId: requestContext.requestId,
      projectId: currentProjectId,
      ownerId: pending.ownerId,
      threadId: pending.threadId,
      detail: clipText(message),
    });
  }

  private currentOperationTerminalOwnerState(
    pending: PendingCompactionRecord,
    turnId: string | undefined,
  ): CompactionOwnerSnapshot | undefined {
    if (
      !turnId ||
      !pending.requestArmed ||
      pending.operationTurnId !== turnId
    ) {
      return undefined;
    }
    const terminalStatus = pending.terminalTurns.get(turnId)?.status;
    const expectedStatus =
      terminalStatus === "failed"
        ? "Error"
        : terminalStatus === "interrupted"
          ? "Interrupted"
          : undefined;
    if (!expectedStatus) {
      return undefined;
    }
    const owner = this.host.getOwnerSnapshot(pending.ownerId);
    if (
      !owner ||
      owner.kind === "worker" ||
      owner.threadId !== pending.threadId
    ) {
      return undefined;
    }
    if (
      owner.activeTurnId === turnId ||
      (owner.activeTurnId === undefined && owner.status === expectedStatus)
    ) {
      return owner;
    }
    return undefined;
  }

  private findPendingCompaction(
    ownerId: string,
    threadId: string,
    turnId?: string,
    providerItemId?: string,
  ): PendingCompactionRecord | undefined {
    if (this.isRejectedIdentity(providerItemId, turnId)) {
      return undefined;
    }

    return Array.from(this.pendingCompactionsById.values()).find((entry) => {
      if (entry.ownerId !== ownerId || entry.threadId !== threadId) {
        return false;
      }
      if (turnId && entry.turnId && turnId !== entry.turnId) {
        return false;
      }
      if (
        providerItemId &&
        entry.observedProviderItemId &&
        providerItemId !== entry.observedProviderItemId
      ) {
        return false;
      }
      return true;
    });
  }
}

function compactionThreadKey(ownerId: string, threadId: string): string {
  return ownerId + "\u0000" + threadId;
}

function visibleErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
