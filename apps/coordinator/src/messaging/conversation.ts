import type {
  Conversation,
  DeliveryStatus,
  Message,
  PersistedMessageSenderV1,
  TimelineItem,
  UserDispatchMode,
} from "@ownerflow/shared";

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
    item.kind === "message" &&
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
