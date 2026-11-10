import type {
  ActivityItem,
  Conversation,
  DeliveryStatus,
  Message,
  PersistedMessageSenderV1,
  TimelineItem,
  UserDispatchMode,
} from "@ownerflow/shared";
import { getRecord, getString, type JsonRecord } from "../support/json";

function mergeMcpValues(previous: unknown, next: unknown): unknown {
  const previousRecord =
    getRecord(previous) && !Array.isArray(previous)
      ? getRecord(previous)
      : undefined;
  const nextRecord =
    getRecord(next) && !Array.isArray(next) ? getRecord(next) : undefined;
  if (!previousRecord || !nextRecord) {
    return next;
  }
  const merged: JsonRecord = { ...previousRecord };
  for (const [key, value] of Object.entries(nextRecord)) {
    merged[key] =
      key in previousRecord
        ? mergeMcpValues(previousRecord[key], value)
        : value;
  }
  return merged;
}

function parseMcpDetail(detail: string | undefined): JsonRecord {
  if (!detail) {
    return { phase: "request" };
  }
  try {
    const parsed = getRecord(JSON.parse(detail));
    return parsed ?? { phase: "request", progress: detail };
  } catch {
    return { phase: "request", progress: detail };
  }
}

export function mergeMcpActivityItems(
  existing: ActivityItem,
  incoming: ActivityItem,
): ActivityItem {
  const previousDetail = parseMcpDetail(existing.detail);
  const nextDetail = parseMcpDetail(incoming.detail);
  const mergedDetail = mergeMcpValues(previousDetail, nextDetail) as JsonRecord;
  const hasResult = "result" in nextDetail || "result" in previousDetail;
  mergedDetail.phase = hasResult ? "result" : (nextDetail.phase ?? "request");
  return {
    ...incoming,
    body:
      incoming.body && incoming.body !== "/" ? incoming.body : existing.body,
    status: incoming.status ?? existing.status,
    detail: JSON.stringify(mergedDetail, null, 2),
  };
}

export function appendMcpActivityProgress(
  item: ActivityItem,
  text: string,
): ActivityItem {
  if (!text) {
    return item;
  }
  const detail = parseMcpDetail(item.detail);
  const previousProgress = getString(detail.progress) ?? "";
  detail.progress = previousProgress + text;
  return {
    ...item,
    detail: JSON.stringify(detail, null, 2),
  };
}

function isMessageItem(item: TimelineItem): item is Message {
  return item.kind === "message";
}

export function rebuildConversationMessages(
  conversation: Conversation,
): Conversation {
  if (!conversation.timelineItems) {
    return conversation;
  }

  return {
    ...conversation,
    messages: conversation.timelineItems.filter(isMessageItem),
  };
}

export function upsertTimelineItem(
  conversation: Conversation,
  item: TimelineItem,
): Conversation {
  const timelineItems = conversation.timelineItems ?? [];
  let index = timelineItems.findIndex((entry) => entry.id === item.id);

  if (index === -1 && item.kind === "message" && item.clientUserMessageId) {
    index = timelineItems.findIndex(
      (entry) =>
        entry.kind === "message" &&
        (entry.id === item.clientUserMessageId ||
          entry.clientUserMessageId === item.clientUserMessageId),
    );
  }

  if (index === -1) {
    return rebuildConversationMessages({
      ...conversation,
      timelineItems: [...timelineItems, item],
    });
  }

  const next = timelineItems.slice();
  const existing = timelineItems[index];
  next[index] =
    item.kind === "activity" &&
    item.activityType === "mcpTool" &&
    existing?.kind === "activity" &&
    existing.activityType === "mcpTool"
      ? mergeMcpActivityItems(existing, item)
      : item.kind === "message" &&
          existing?.kind === "message" &&
          item.clientUserMessageId &&
          existing.clientUserMessageId === item.clientUserMessageId
        ? {
            ...item,
            authorKind: existing.authorKind,
            authorLabel: existing.authorLabel,
            source: item.source ?? existing.source,
          }
        : item;

  return rebuildConversationMessages({
    ...conversation,
    timelineItems: next,
  });
}

export function updateTimelineItem(
  conversation: Conversation,
  itemId: string,
  updater: (item: TimelineItem) => TimelineItem,
): Conversation {
  const timelineItems = conversation.timelineItems ?? [];
  const next = timelineItems.map((item) =>
    item.id === itemId ? updater(item) : item,
  );

  return rebuildConversationMessages({
    ...conversation,
    timelineItems: next,
  });
}

export function appendText(item: TimelineItem, text: string): TimelineItem {
  if (item.kind === "message") {
    return {
      ...item,
      body: item.body + text,
    };
  }

  if (item.kind === "activity") {
    if (
      item.activityType === "command" ||
      item.activityType === "fileChange" ||
      item.activityType === "mcpTool"
    ) {
      return {
        ...item,
        detail: (item.detail ?? "") + text,
      };
    }

    return {
      ...item,
      body: (item.body ?? "") + text,
    };
  }

  return item;
}

export function createMessageDraft(
  id: string,
  body: string,
  status: DeliveryStatus,
  dispatchMode: UserDispatchMode = "queue",
  createdAt = "Now",
  requiresRetry = false,
  sender?: PersistedMessageSenderV1,
): Message {
  return {
    id,
    authorKind: sender?.kind ?? "user",
    authorLabel: sender
      ? sender.kind === "owner"
        ? "Owner " + sender.name
        : "Worker " + sender.name
      : "User",
    ...(sender ? { source: sender } : {}),
    kind: "message",
    body,
    createdAt,
    deliveryStatus: status,
    ...(requiresRetry ? { requiresRetry: true } : {}),
    clientUserMessageId: id,
    dispatchMode,
  };
}
