import type {
  Conversation,
  DeliveryStatus,
  Message,
  PersistedMessageSenderV1,
  TimelineItem,
  UserDispatchMode,
} from "@ownerflow/shared";
import {
  rebuildTimelineConversation,
  upsertTimelineItem as upsertSharedTimelineItem,
} from "@ownerflow/shared";

export function rebuildConversationMessages(
  conversation: Conversation,
): Conversation {
  if (!conversation.timelineItems) {
    return conversation;
  }

  return rebuildTimelineConversation(conversation);
}

export function upsertTimelineItem(
  conversation: Conversation,
  item: TimelineItem,
): Conversation {
  return upsertSharedTimelineItem(conversation, item);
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
