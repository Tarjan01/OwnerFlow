import type {
  ActivityItem,
  Conversation,
  DeliveryStatus,
  Message,
  MessageImageAttachmentReference,
  PersistedMessageSenderV1,
  TimelineItem,
  UserDispatchMode,
  UserMessageInputKind,
} from "@ownerflow/shared";
import {
  rebuildTimelineConversation,
  upsertTimelineItem as upsertSharedTimelineItem,
} from "@ownerflow/shared";
import {
  getRecord,
  getString,
  sameJsonValue,
  type JsonRecord,
} from "../support/json";

export function sameSnapshotTimelineItem(
  left: TimelineItem,
  right: TimelineItem,
): boolean {
  if (left.kind !== "message" || right.kind !== "message") {
    return sameJsonValue(left, right);
  }
  const { createdAt: _leftCreatedAt, ...leftWithoutCreatedAt } = left;
  const { createdAt: _rightCreatedAt, ...rightWithoutCreatedAt } = right;
  return sameJsonValue(leftWithoutCreatedAt, rightWithoutCreatedAt);
}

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

export function mergeCommandActivityItems(
  existing: ActivityItem,
  incoming: ActivityItem,
): ActivityItem {
  return {
    ...incoming,
    body: incoming.body?.trim() ? incoming.body : existing.body,
  };
}

export function rebuildConversationMessages(
  conversation: Conversation,
): Conversation {
  if (!conversation.timelineItems) {
    return conversation;
  }

  return rebuildTimelineConversation(conversation);
}

export function preserveTrustedMessageTimestamp(
  existing: TimelineItem | undefined,
  incoming: TimelineItem,
): TimelineItem {
  const hasAcceptedOutgoingTimestamp =
    incoming.kind === "message" &&
    incoming.deliveryStatus === "sent" &&
    incoming.clientUserMessageId !== undefined &&
    incoming.timestamp !== undefined;
  if (incoming.kind === "message" && existing?.kind === "message") {
    return {
      ...incoming,
      createdAt: existing.createdAt,
      ...(existing.timestamp !== undefined && !hasAcceptedOutgoingTimestamp
        ? { timestamp: existing.timestamp }
        : {}),
    };
  }
  return incoming;
}

export function upsertTimelineItem(
  conversation: Conversation,
  item: TimelineItem,
): Conversation {
  const existing = (conversation.timelineItems ?? conversation.messages).find(
    (entry) => entry.id === item.id,
  );
  let nextItem = preserveTrustedMessageTimestamp(existing, item);
  if (
    item.kind === "activity" &&
    item.activityType === "mcpTool" &&
    existing?.kind === "activity" &&
    existing.activityType === "mcpTool"
  ) {
    nextItem = mergeMcpActivityItems(existing, item);
  } else if (
    item.kind === "activity" &&
    item.activityType === "command" &&
    existing?.kind === "activity" &&
    existing.activityType === "command"
  ) {
    nextItem = mergeCommandActivityItems(existing, item);
  }
  return upsertSharedTimelineItem(conversation, nextItem);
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

  return rebuildTimelineConversation({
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
  inputKind?: UserMessageInputKind,
  inlineImages?: MessageImageAttachmentReference[],
  timestamp?: string,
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
    ...(timestamp ? { timestamp } : {}),
    deliveryStatus: status,
    ...(requiresRetry ? { requiresRetry: true } : {}),
    clientUserMessageId: id,
    dispatchMode,
    ...(inputKind ? { inputKind } : {}),
    ...(inlineImages?.length
      ? { inlineImages: inlineImages.map((image) => ({ ...image })) }
      : {}),
  };
}
