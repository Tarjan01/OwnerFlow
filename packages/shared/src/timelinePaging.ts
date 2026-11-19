import type { Message, TimelineItem } from "./domain";

export const TIMELINE_PAGE_SIZE = 256;

export interface ConversationTimelinePage {
  revision: number;
  page: number;
  pageCount: number;
  items: TimelineItem[];
}

export interface TimelinePageAnchor {
  beforeItemId?: string;
  afterItemId?: string;
}

export class TimelinePageAnchorNotFoundError extends Error {
  constructor(itemId: string) {
    super("Timeline anchor not found: " + itemId);
    this.name = "TimelinePageAnchorNotFoundError";
  }
}

export function isQueuedTimelineMessage(item: TimelineItem): item is Message {
  return (
    item.kind === "message" &&
    item.dispatchMode === "queue" &&
    item.deliveryStatus !== "sent"
  );
}

export function isPendingTimelineAction(item: TimelineItem): boolean {
  return (
    item.kind === "action" &&
    (item.status === "pending" || item.status === "responding")
  );
}

export function isPinnedTimelineItem(item: TimelineItem): boolean {
  return isQueuedTimelineMessage(item) || isPendingTimelineAction(item);
}

export function visibleConversationTimeline(
  items: readonly TimelineItem[],
): TimelineItem[] {
  const lastItem = items.at(-1);
  return items.filter(
    (item) =>
      item === lastItem ||
      item.kind !== "activity" ||
      item.activityType !== "reasoning",
  );
}

export function timelineHistoryItems(
  items: readonly TimelineItem[],
): TimelineItem[] {
  return items.filter((item) => !isPinnedTimelineItem(item));
}

export function timelinePinnedItems(
  items: readonly TimelineItem[],
): TimelineItem[] {
  return items.filter(isPinnedTimelineItem);
}

export function selectTimelinePage(
  items: readonly TimelineItem[],
  requestedPage: number,
  anchor: TimelinePageAnchor = {},
): Omit<ConversationTimelinePage, "revision"> {
  const historyItems = timelineHistoryItems(visibleConversationTimeline(items));
  const pageCount = Math.max(
    1,
    Math.ceil(historyItems.length / TIMELINE_PAGE_SIZE),
  );
  const page = Math.min(requestedPage, pageCount - 1);
  let pageStart: number;
  let pageEnd: number;

  if (anchor.beforeItemId !== undefined) {
    const anchorIndex = historyItems.findIndex(
      (item) => item.id === anchor.beforeItemId,
    );
    if (anchorIndex === -1) {
      throw new TimelinePageAnchorNotFoundError(anchor.beforeItemId);
    }
    pageEnd = Math.max(0, anchorIndex - page * TIMELINE_PAGE_SIZE);
    pageStart = Math.max(0, pageEnd - TIMELINE_PAGE_SIZE);
  } else if (anchor.afterItemId !== undefined) {
    const anchorIndex = historyItems.findIndex(
      (item) => item.id === anchor.afterItemId,
    );
    if (anchorIndex === -1) {
      throw new TimelinePageAnchorNotFoundError(anchor.afterItemId);
    }
    pageStart = Math.min(
      historyItems.length,
      anchorIndex + 1 + page * TIMELINE_PAGE_SIZE,
    );
    pageEnd = Math.min(historyItems.length, pageStart + TIMELINE_PAGE_SIZE);
  } else {
    pageEnd = historyItems.length - page * TIMELINE_PAGE_SIZE;
    pageStart = Math.max(0, pageEnd - TIMELINE_PAGE_SIZE);
  }

  return {
    page,
    pageCount,
    items: historyItems.slice(pageStart, pageEnd),
  };
}
