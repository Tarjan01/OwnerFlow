import type {
  Agent,
  Conversation,
  PersistedCompactionMarkerV1,
  Project,
  TimelineItem,
} from "@ownerflow/shared";
import { reconcileQueuedTimeline } from "@ownerflow/shared";
import { upsertTimelineItem } from "../messaging/conversation";
import type { RejectedCompactionOwnerState } from "../owner/compaction";
import type { WorkerTerminalPersistenceFailure } from "../worker/terminalAttention";
import { createCompactionActivity } from "../project/state";
import {
  getArray,
  getRecord,
  getString,
  type JsonRecord,
} from "../support/json";
import { formatAppServerErrorInfo, getAppServerErrorInfo } from "./client";
import { normalizeTurnStatus, providerTurnStartedAt } from "./protocol";
import { nowIso } from "../support/identity";
import { normalizeSnapshotItems } from "./snapshotItems";
import type { TerminalErrorState } from "./threadSnapshot";

export interface TurnSnapshotInput {
  project: Project;
  agent: Agent;
  conversation: Conversation;
  turn: JsonRecord;
  recoveryFailed: boolean;
  now: () => Date;
  terminalError?: TerminalErrorState;
  terminalPersistenceFailure?: WorkerTerminalPersistenceFailure;
  canClearWorkerRuntimeError: boolean;
  rejectedCompaction?: RejectedCompactionOwnerState;
  compactionMarkers: readonly PersistedCompactionMarkerV1[];
  pendingCompaction: boolean;
  queuedClientUserMessageIds: ReadonlySet<string>;
  isRejectedCompactionItem: (itemId: string, turnId?: string) => boolean;
  attributeMessage: (item: TimelineItem) => TimelineItem;
  expandMessage?: (item: TimelineItem) => TimelineItem[];
}

export function projectTurnSnapshot(input: TurnSnapshotInput): {
  project: Project;
  terminalError: TerminalErrorState | undefined;
  clearSupersededWorkerFailure: boolean;
} {
  const { project, agent, turn } = input;
  const turnId = getString(turn.id);
  const turnStatus = getString(turn.status);
  const previousWorkerTerminalError =
    agent.kind === "worker" ? input.terminalError : undefined;
  const workerTurnError =
    agent.kind === "worker" && turnStatus === "failed"
      ? previousWorkerTerminalError &&
        previousWorkerTerminalError.turnId === turnId
        ? previousWorkerTerminalError.message
        : formatAppServerErrorInfo(
            getAppServerErrorInfo(turn.error, "Worker turn failed"),
          )
      : undefined;
  const terminalPersistenceFailure = input.terminalPersistenceFailure;
  const preserveWorkerTerminalPersistenceFailure =
    agent.kind === "worker" &&
    terminalPersistenceFailure !== undefined &&
    terminalPersistenceFailure.projectId === project.id;
  const preserveFailedTurnSnapshot =
    preserveWorkerTerminalPersistenceFailure &&
    turnStatus === "inProgress" &&
    terminalPersistenceFailure.turnId === turnId;
  const hasWorkerAssistantContent =
    agent.kind === "worker" &&
    (getArray(turn.items) ?? []).some((item) => {
      const record = getRecord(item);
      return (
        record?.type === "agentMessage" &&
        Boolean(getString(record.text)?.trim())
      );
    });
  const clearWorkerRuntimeError =
    (turnStatus === "inProgress" || turnStatus === "completed") &&
    hasWorkerAssistantContent &&
    input.canClearWorkerRuntimeError &&
    !preserveFailedTurnSnapshot;
  const replacesWorkerTerminalPersistenceFailure =
    agent.kind === "worker" &&
    turnId !== undefined &&
    terminalPersistenceFailure?.projectId === project.id &&
    terminalPersistenceFailure.turnId !== turnId &&
    (turnStatus === "failed" || clearWorkerRuntimeError);
  const preservedRejectedState = input.rejectedCompaction?.preserveOwnerState
    ? input.rejectedCompaction
    : undefined;
  let terminalError = input.terminalError;
  if (
    !preservedRejectedState &&
    turnStatus === "inProgress" &&
    terminalError &&
    (terminalError.phase === "final" || terminalError.turnId !== turnId)
  ) {
    terminalError = undefined;
  }
  const pendingTerminalError = terminalError;
  const preservePendingError =
    pendingTerminalError?.phase === "pending" &&
    pendingTerminalError.turnId === turnId &&
    turnStatus === "inProgress";
  const turnRuntimeStatus = preservedRejectedState
    ? preservedRejectedState.status
    : preservePendingError
      ? "Error"
      : preserveFailedTurnSnapshot
        ? "Error"
        : normalizeTurnStatus(turn.status, input.recoveryFailed);

  const items = normalizeSnapshotItems({
    turn,
    agentName: agent.name,
    agentKind: agent.kind,
    now: input.now,
    receivedAt: nowIso(input.now),
    pendingCompaction: input.pendingCompaction,
    isRejectedCompactionItem: (itemId) =>
      input.isRejectedCompactionItem(itemId, turnId),
    attributeMessage: input.attributeMessage,
    expandMessage: input.expandMessage,
  }).flatMap((item) => {
    if (item.kind !== "activity" || item.activityType !== "compaction") {
      return [item];
    }
    const marker = input.compactionMarkers.find(
      (entry) => entry.itemId === item.id || entry.providerItemId === item.id,
    );
    if (marker && !marker.completed) {
      return [];
    }
    return [marker ? createCompactionActivity(marker) : item];
  });
  const incompleteCompactionItemIds = new Set(
    input.compactionMarkers
      .filter((marker) => !marker.completed)
      .flatMap((marker) =>
        marker.providerItemId
          ? [marker.itemId, marker.providerItemId]
          : [marker.itemId],
      ),
  );
  const conversationWithoutIncompleteCompactions = {
    ...input.conversation,
    timelineItems: (
      input.conversation.timelineItems ?? input.conversation.messages
    ).filter(
      (item) =>
        item.kind !== "activity" ||
        item.activityType !== "compaction" ||
        !incompleteCompactionItemIds.has(item.id),
    ),
  };
  let nextConversation = reconcileQueuedTimeline(
    conversationWithoutIncompleteCompactions,
    input.queuedClientUserMessageIds,
  );
  for (const item of items) {
    nextConversation = upsertTimelineItem(nextConversation, item);
  }

  const nextProject: Project = {
    ...project,
    conversations: project.conversations.map((entry) =>
      entry.id === nextConversation.id ? nextConversation : entry,
    ),
    workers: project.workers?.map((worker) =>
      worker.id === agent.id
        ? { ...worker, status: turnRuntimeStatus }
        : worker,
    ),
    agents: project.agents.map((entry) =>
      entry.id === agent.id
        ? {
            ...entry,
            status: turnRuntimeStatus,
            activeTurnId: preservedRejectedState
              ? undefined
              : turnStatus === "inProgress" && !preserveFailedTurnSnapshot
                ? (turnId ?? undefined)
                : undefined,
            activeTurnStartedAt: preservedRejectedState
              ? undefined
              : turnStatus === "inProgress" &&
                  turnId !== undefined &&
                  !preserveFailedTurnSnapshot
                ? (providerTurnStartedAt(turn) ??
                  (agent.activeTurnId === turnId
                    ? agent.activeTurnStartedAt
                    : undefined) ??
                  nowIso(input.now))
                : undefined,
            runtimeError: preservedRejectedState
              ? preservedRejectedState.runtimeError
              : preservePendingError
                ? pendingTerminalError.message
                : preserveWorkerTerminalPersistenceFailure &&
                    !clearWorkerRuntimeError &&
                    !replacesWorkerTerminalPersistenceFailure
                  ? terminalPersistenceFailure.message
                  : clearWorkerRuntimeError
                    ? undefined
                    : agent.kind === "worker"
                      ? (workerTurnError ?? entry.runtimeError)
                      : turnStatus === "failed"
                        ? entry.runtimeError
                        : undefined,
            runtimeErrorNoticeId:
              preserveWorkerTerminalPersistenceFailure &&
              !replacesWorkerTerminalPersistenceFailure
                ? terminalPersistenceFailure.noticeId
                : undefined,
          }
        : entry,
    ),
  };
  if (agent.kind === "worker") {
    if (turnStatus === "failed" && turnId && workerTurnError) {
      terminalError = { turnId, message: workerTurnError, phase: "final" };
    } else if (turnStatus === "completed") {
      terminalError = undefined;
    }
  }
  return {
    project: nextProject,
    terminalError,
    clearSupersededWorkerFailure: replacesWorkerTerminalPersistenceFailure,
  };
}
