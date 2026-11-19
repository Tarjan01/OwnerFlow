import type { Conversation, TimelineItem } from "../../../domain";
import { visibleConversationTimeline } from "@ownerflow/shared";

export function timelineItemsForConversation(
  conversation: Conversation,
): TimelineItem[] {
  return visibleConversationTimeline(
    conversation.timelineItems ?? conversation.messages,
  );
}
