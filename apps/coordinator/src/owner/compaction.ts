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
  threadId?: string;
  status: Agent["status"];
  activeTurnId?: string;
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
  assertProjectLifecycleAllowsMutation(projectId: string): void;
  assertOwnerMutationAvailable(ownerId: string): void;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(handle: ProjectOperationHandle): void;
  startOwnerCompaction(projectId: string, threadId: string): Promise<void>;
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
  turnCompleted: boolean;
  terminalTurnStatus?: string;
  terminalError?: string;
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
    if (owner.status !== "Idle" || owner.activeTurnId) {
      throw new Error(
        "Context compaction is available only while the Owner is idle",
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
      turnCompleted: false,
      projectOperation,
    };
    this.pendingCompactionsById.set(request.clientCompactionId, pendingRecord);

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
      (entry) => entry.turnId === turnId,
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
    itemId: string,
  ): PersistedCompactionMarkerV1 | undefined {
    return this.host
      .listPersistedCompactionMarkers(projectId)
      ?.find(
        (marker) =>
          marker.ownerId === ownerId &&
          (marker.itemId === itemId || marker.providerItemId === itemId),
      );
  }

  async resolveProviderMarker(
    projectId: string,
    ownerId: string,
    threadId: string,
    providerItemId: string,
  ): Promise<PersistedCompactionMarkerV1 | undefined> {
    const markers = this.host.listPersistedCompactionMarkers(projectId);
    if (!markers) {
      return undefined;
    }

    const existing = markers.find(
      (marker) =>
        marker.ownerId === ownerId &&
        (marker.itemId === providerItemId ||
          marker.providerItemId === providerItemId),
    );
    if (existing) {
      return existing;
    }

    const unboundMarker = markers.find(
      (marker) =>
        marker.ownerId === ownerId &&
        marker.threadId === threadId &&
        !marker.providerItemId,
    );
    const marker: PersistedCompactionMarkerV1 = unboundMarker
      ? { ...unboundMarker, providerItemId }
      : {
          clientCompactionId: "server:" + providerItemId,
          itemId: providerItemId,
          providerItemId,
          ownerId,
          threadId,
          createdAt: nowIso(this.host.now),
        };
    await this.host.persistCompactionMarker(projectId, marker);
    return marker;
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
    if (pending) {
      pending.turnId ??= turnId;
    }
  }

  async observeTurn(
    ownerId: string,
    threadId: string,
    turnId: string | undefined,
    status: string | undefined,
    errorMessage?: string,
    context: CompactionRequestContext = {},
  ): Promise<void> {
    const pending = this.findPendingCompaction(ownerId, threadId, turnId);
    if (!pending) {
      return;
    }
    if (turnId) {
      pending.turnId ??= turnId;
    }
    pending.turnCompleted = true;
    pending.terminalTurnStatus = status;
    if (status === "failed" || status === "interrupted") {
      pending.terminalError = errorMessage;
    }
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
    const pending = this.findPendingCompaction(
      ownerId,
      threadId,
      turnId,
      itemId,
    );
    if (!pending) {
      return (
        this.isRejectedIdentity(itemId, turnId) ||
        this.hasPendingForOwnerThread(ownerId, threadId)
      );
    }

    if (turnId) {
      pending.turnId ??= turnId;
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
      await this.host.startOwnerCompaction(pending.projectId, pending.threadId);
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
    if (
      pending.settled ||
      pending.finalizing ||
      !pending.startResolved ||
      !pending.turnCompleted
    ) {
      return;
    }

    if (pending.terminalTurnStatus !== "completed") {
      if (
        pending.terminalTurnStatus === "failed" ||
        pending.terminalTurnStatus === "interrupted"
      ) {
        await this.rejectPendingCompaction(
          pending,
          pending.terminalError ??
            (pending.terminalTurnStatus === "interrupted"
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
      this.host.finishProjectOperation(pending.projectOperation);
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
    if (pending.turnId) {
      this.rejectedCompactionTurnIds.add(pending.turnId);
    }
    const target = this.host.getTimelineTarget(pending.threadId);
    const currentProjectId = target?.projectId ?? projectId;
    let status = pending.previousStatus;
    let runtimeError: string | undefined;
    let preserveOwnerState = false;
    if (
      ownerMode === "error" ||
      !this.host.restoreOwnerStatusAfterCompaction(
        pending.ownerId,
        pending.turnId,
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
        turnId: pending.turnId,
        message,
        status,
        runtimeError,
        preserveOwnerState,
      },
    );
    pending.settled = true;
    this.pendingCompactionsById.delete(pending.request.clientCompactionId);
    this.host.finishProjectOperation(pending.projectOperation);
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
