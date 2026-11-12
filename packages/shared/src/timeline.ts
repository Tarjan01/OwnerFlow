import type { Conversation, Message, TimelineItem } from "./domain";

export interface TimelineOptions {
  queuedClientUserMessageIds?: ReadonlySet<string>;
}

function isMessage(item: TimelineItem): item is Message {
  return item.kind === "message";
}

function messageClientId(item: TimelineItem): string | undefined {
  return isMessage(item) ? (item.clientUserMessageId ?? item.id) : undefined;
}

function isQueuedMessage(item: TimelineItem): boolean {
  return isMessage(item) && item.deliveryStatus === "queued";
}

export function normalizeTimelineItems(
  items: readonly TimelineItem[],
  options: TimelineOptions = {},
): TimelineItem[] {
  const filtered = options.queuedClientUserMessageIds
    ? items.filter(
        (item) =>
          !isQueuedMessage(item) ||
          options.queuedClientUserMessageIds?.has(messageClientId(item) ?? ""),
      )
    : [...items];
  const queued = filtered.filter(isQueuedMessage);
  const nonQueued = filtered.filter((item) => !isQueuedMessage(item));
  return [...nonQueued, ...queued];
}

export function rebuildTimelineConversation(
  conversation: Conversation,
  options: TimelineOptions = {},
): Conversation {
  const timelineItems = normalizeTimelineItems(
    conversation.timelineItems ?? conversation.messages,
    options,
  );
  return {
    ...conversation,
    timelineItems,
    messages: timelineItems.filter(isMessage),
  };
}

export function reconcileQueuedTimeline(
  conversation: Conversation,
  queuedClientUserMessageIds: ReadonlySet<string>,
): Conversation {
  return rebuildTimelineConversation(conversation, {
    queuedClientUserMessageIds,
  });
}

export function upsertTimelineItem(
  conversation: Conversation,
  item: TimelineItem,
  options: TimelineOptions = {},
): Conversation {
  const timelineItems = conversation.timelineItems ?? conversation.messages;
  let index = timelineItems.findIndex((entry) => entry.id === item.id);

  if (index === -1 && isMessage(item) && item.clientUserMessageId) {
    index = timelineItems.findIndex(
      (entry) =>
        isMessage(entry) &&
        (entry.id === item.clientUserMessageId ||
          entry.clientUserMessageId === item.clientUserMessageId),
    );
  }

  const next = timelineItems.slice();
  if (index === -1) {
    next.push(item);
  } else {
    const existing = timelineItems[index];
    next[index] =
      isMessage(item) &&
      isMessage(existing) &&
      item.clientUserMessageId &&
      existing.clientUserMessageId === item.clientUserMessageId
        ? {
            ...item,
            authorKind: existing.authorKind,
            authorLabel: existing.authorLabel,
            source: item.source ?? existing.source,
          }
        : item;
  }

  return rebuildTimelineConversation(
    { ...conversation, timelineItems: next },
    options,
  );
}
