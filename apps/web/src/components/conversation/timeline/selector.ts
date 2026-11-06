import type { Conversation, TimelineItem } from "../../../domain";

export function timelineItemsForConversation(
  conversation: Conversation,
): TimelineItem[] {
  const items = conversation.timelineItems ?? conversation.messages;
  const lastItem = items.at(-1);
  const keepReasoningId =
    lastItem &&
    lastItem.kind === "activity" &&
    lastItem.activityType === "reasoning"
      ? lastItem.id
      : undefined;

  return items.filter((item) =>
    item.kind === "activity" && item.activityType === "reasoning"
      ? item.id === keepReasoningId
      : true,
  );
}
