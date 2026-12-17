import type {
  Agent,
  Conversation,
  PersistedCompactionMarkerV1,
  Project,
  TimelineItem,
} from "@ownerflow/shared";
import { reconcileQueuedTimeline } from "@ownerflow/shared";
import {
  createCompactionActivity,
  createOwnerConversation,
  findConversation,
} from "../project/state";
import {
  rebuildConversationMessages,
  upsertTimelineItem,
} from "../messaging/conversation";
import type { RejectedCompactionOwnerState } from "../owner/compaction";
import type { WorkerTerminalPersistenceFailure } from "../worker/terminalAttention";
import {
  getArray,
  getRecord,
  getString,
  type JsonRecord,
} from "../support/json";
import { formatAppServerErrorInfo, getAppServerErrorInfo } from "./client";
import { normalizeThreadStatus, providerTurnStartedAt } from "./protocol";
import { normalizeSnapshotItems } from "./snapshotItems";
import { getActiveTurnId } from "./threadContext";

export interface TerminalErrorState {
  turnId: string;
  message: string;
  phase: "pending" | "final";
}

export interface ThreadSnapshotInput {
  project: Project;
  agent: Agent;
  thread: JsonRecord;
  recoveryFailed: boolean;
  now: () => Date;
  terminalError?: TerminalErrorState;
  terminalPersistenceFailure?: WorkerTerminalPersistenceFailure;
  rejectedCompaction?: RejectedCompactionOwnerState;
  compactionMarkers: readonly PersistedCompactionMarkerV1[];
  pendingCompaction: boolean;
  queuedClientUserMessageIds: ReadonlySet<string>;
  isRejectedCompactionItem: (itemId: string) => boolean;
  attributeMessage: (item: TimelineItem) => TimelineItem;
  expandMessage?: (item: TimelineItem) => TimelineItem[];
  preserveTransientItems?: boolean;
}

function projectThreadConversation(
  input: ThreadSnapshotInput,
  turns: readonly unknown[],
  conversation: Conversation | undefined,
): Conversation {
  const { agent } = input;
  const queuedClientUserMessageIds = input.queuedClientUserMessageIds;
  const snapshotItems = turns.flatMap((turn) =>
    normalizeSnapshotItems({
      turn: getRecord(turn),
      agentName: agent.name,
      agentKind: agent.kind,
      now: input.now,
      pendingCompaction: input.pendingCompaction,
      isRejectedCompactionItem: input.isRejectedCompactionItem,
      attributeMessage: input.attributeMessage,
      expandMessage: input.expandMessage,
    }),
  );
  const timelineItems: TimelineItem[] = [];
  const representedCompactionMarkerIds = new Set<string>();
  for (const rawItem of snapshotItems) {
    const existingItem = conversation?.timelineItems?.find(
      (entry) => entry.id === rawItem.id,
    );
    const item =
      rawItem.kind === "message" && existingItem?.kind === "message"
        ? {
            ...rawItem,
            ...((rawItem.timestamp ?? existingItem.timestamp) !== undefined
              ? { timestamp: rawItem.timestamp ?? existingItem.timestamp }
              : {}),
          }
        : existingItem?.kind === "activity" &&
            existingItem.activityType === "mcpTool" &&
            rawItem.kind === "activity" &&
            rawItem.activityType === "mcpTool"
          ? (upsertTimelineItem(
              {
                ...conversation!,
                timelineItems: [existingItem],
              },
              rawItem,
            ).timelineItems?.[0] ?? rawItem)
          : rawItem;
    if (item.kind === "activity" && item.activityType === "compaction") {
      const marker =
        input.compactionMarkers.find(
          (entry) =>
            entry.providerItemId === item.id || entry.itemId === item.id,
        ) ??
        input.compactionMarkers.find(
          (entry) =>
            !entry.providerItemId &&
            !representedCompactionMarkerIds.has(entry.itemId),
        );
      if (marker) {
        if (!marker.completed) {
          continue;
        }
        timelineItems.push(createCompactionActivity(marker));
        representedCompactionMarkerIds.add(marker.itemId);
        continue;
      }
    }
    timelineItems.push(item);
  }
  timelineItems.push(
    ...input.compactionMarkers
      .filter(
        (marker) =>
          marker.completed &&
          !representedCompactionMarkerIds.has(marker.itemId),
      )
      .map(createCompactionActivity),
  );
  if (conversation) {
    const snapshotItemIds = new Set(timelineItems.map((item) => item.id));
    if (input.preserveTransientItems !== false) {
      timelineItems.push(
        ...(conversation.timelineItems ?? conversation.messages).filter(
          (item) =>
            ((item.kind === "action" &&
              (item.status === "pending" || item.status === "responding")) ||
              (item.kind === "activity" &&
                (item.activityType === "warning" ||
                  item.activityType === "error"))) &&
            !snapshotItemIds.has(item.id),
        ),
      );
      const preservedItemIds = new Set(timelineItems.map((item) => item.id));
      timelineItems.push(
        ...(conversation.timelineItems ?? conversation.messages).filter(
          (item) =>
            item.kind === "action" &&
            (item.status === "pending" || item.status === "responding") &&
            !preservedItemIds.has(item.id),
        ),
      );
    }
    const queuedItemIds = new Set(timelineItems.map((item) => item.id));
    timelineItems.push(
      ...(conversation.timelineItems ?? conversation.messages).filter(
        (item) =>
          item.kind === "message" &&
          item.deliveryStatus === "queued" &&
          queuedClientUserMessageIds.has(item.clientUserMessageId ?? item.id) &&
          !queuedItemIds.has(item.id),
      ),
    );
  }
  const nextConversation = conversation
    ? input.pendingCompaction
      ? reconcileQueuedTimeline(
          timelineItems.reduce<Conversation>(
            (current, item) => upsertTimelineItem(current, item),
            {
              ...conversation,
              timelineItems:
                conversation.timelineItems ?? conversation.messages,
            },
          ),
          queuedClientUserMessageIds,
        )
      : reconcileQueuedTimeline(
          rebuildConversationMessages({ ...conversation, timelineItems }),
          queuedClientUserMessageIds,
        )
    : reconcileQueuedTimeline(
        rebuildConversationMessages({
          ...createOwnerConversation(
            agent.conversationId,
            agent.name,
            agent.id,
          ),
          timelineItems,
        }),
        queuedClientUserMessageIds,
      );
  return nextConversation;
}

export function projectThreadSnapshot(input: ThreadSnapshotInput): {
  project: Project;
  terminalError: TerminalErrorState | undefined;
} {
  const { project, agent, thread } = input;
  const preservedRejectedState = input.rejectedCompaction?.preserveOwnerState
    ? input.rejectedCompaction
    : undefined;
  const activeTurnId = preservedRejectedState
    ? undefined
    : getActiveTurnId(thread);
  const turns = getArray(thread.turns) ?? [];
  const latestTurn = getRecord(turns.at(-1));
  const activeTurn = turns
    .map(getRecord)
    .find((turn) => getString(turn?.id) === activeTurnId);
  const activeTurnStartedAt = activeTurnId
    ? (providerTurnStartedAt(activeTurn) ??
      (agent.activeTurnId === activeTurnId
        ? agent.activeTurnStartedAt
        : undefined))
    : undefined;
  const latestTurnId = getString(latestTurn?.id);
  const latestTurnStatus = getString(latestTurn?.status);
  const recoveredWorkerError =
    agent.kind === "worker" && latestTurnStatus === "failed"
      ? formatAppServerErrorInfo(
          getAppServerErrorInfo(latestTurn?.error, "Worker turn failed"),
        )
      : undefined;
  let terminalError = input.terminalError;
  if (
    agent.kind === "worker" &&
    latestTurnId &&
    recoveredWorkerError &&
    activeTurnId === undefined
  ) {
    terminalError = {
      turnId: latestTurnId,
      message: recoveredWorkerError,
      phase: "final",
    };
  }
  const preserveTerminalError =
    terminalError &&
    ((terminalError.phase === "pending" &&
      terminalError.turnId === activeTurnId) ||
      (terminalError.phase === "final" && !activeTurnId));
  if (!preserveTerminalError) {
    terminalError = undefined;
  }
  const normalizedThreadStatus = normalizeThreadStatus(
    thread.status,
    input.recoveryFailed,
  );
  const recoveredWorkerStatus =
    agent.kind === "worker" && normalizedThreadStatus === "Idle"
      ? latestTurnStatus === "failed"
        ? "Error"
        : latestTurnStatus === "interrupted"
          ? "Interrupted"
          : latestTurnStatus === "completed"
            ? "Idle"
            : undefined
      : undefined;
  const agentStatus = preservedRejectedState
    ? preservedRejectedState.status
    : terminalError
      ? "Error"
      : (recoveredWorkerStatus ?? normalizedThreadStatus);
  const terminalPersistenceFailure = input.terminalPersistenceFailure;
  const workerRuntimeError =
    terminalPersistenceFailure?.projectId === project.id
      ? terminalPersistenceFailure.message
      : agent.kind === "worker"
        ? (recoveredWorkerError ??
          (latestTurnStatus === "completed" ||
          latestTurnStatus === "interrupted"
            ? undefined
            : agent.runtimeError))
        : undefined;
  const conversation = findConversation(project, agent.conversationId);
  const nextConversation = projectThreadConversation(
    input,
    turns,
    conversation,
  );

  return {
    terminalError,
    project: {
      ...project,
      conversations: project.conversations
        .map((entry) =>
          entry.id === nextConversation.id ? nextConversation : entry,
        )
        .concat(conversation ? [] : [nextConversation]),
      workers: project.workers?.map((worker) =>
        worker.id === agent.id ? { ...worker, status: agentStatus } : worker,
      ),
      agents: project.agents.map((entry) =>
        entry.id === agent.id
          ? {
              ...entry,
              status: agentStatus,
              activeTurnId,
              activeTurnStartedAt,
              runtimeError:
                preservedRejectedState?.runtimeError ??
                terminalError?.message ??
                workerRuntimeError,
              runtimeErrorNoticeId:
                terminalPersistenceFailure?.projectId === project.id
                  ? terminalPersistenceFailure.noticeId
                  : undefined,
            }
          : entry,
      ),
      selection:
        project.selection.kind === "empty"
          ? { kind: "conversation", conversationId: nextConversation.id }
          : project.selection,
    },
  };
}
