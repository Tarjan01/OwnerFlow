import { useEffect, useRef } from "react";
import type { TimelineActionItem, TimelineItem } from "../../../domain";
import { TimelineActionCard } from "../actions/TimelineActionCard";
import type { RespondAction } from "../actions/types";
import { ActivityCard } from "./ActivityCard";
import { MessageCard, type MessageAction } from "./MessageCard";

function ContextCompactionDivider() {
  return (
    <div
      className="context-compaction-divider"
      role="separator"
      aria-label="Context Compacted"
    >
      <span>Context Compacted</span>
    </div>
  );
}

function TimelineItemView({
  item,
  onRespondAction,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  onSteerQueuedMessage,
}: {
  item: TimelineItem;
  onRespondAction: RespondAction;
  onRetryQueuedMessage?: MessageAction;
  onRemoveQueuedMessage?: MessageAction;
  onSteerQueuedMessage?: MessageAction;
}) {
  if (item.kind === "message" || item.kind === "event") {
    return (
      <MessageCard
        message={item}
        onRetryQueuedMessage={onRetryQueuedMessage}
        onRemoveQueuedMessage={onRemoveQueuedMessage}
        onSteerQueuedMessage={onSteerQueuedMessage}
      />
    );
  }

  if (item.kind === "activity") {
    if (item.activityType === "compaction") {
      return <ContextCompactionDivider />;
    }
    return <ActivityCard activity={item} />;
  }

  return (
    <TimelineActionCard
      action={item as TimelineActionItem}
      onRespondAction={onRespondAction}
    />
  );
}

export function TimelineList({
  items,
  onRespondAction,
  showWorkingIndicator,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  onSteerQueuedMessage,
}: {
  items: TimelineItem[];
  onRespondAction: RespondAction;
  showWorkingIndicator?: boolean;
  onRetryQueuedMessage?: MessageAction;
  onRemoveQueuedMessage?: MessageAction;
  onSteerQueuedMessage?: MessageAction;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    const element = containerRef.current;
    if (!element || !stickToBottomRef.current) {
      return;
    }

    if (typeof element.scrollTo === "function") {
      element.scrollTo({ top: element.scrollHeight });
    } else {
      element.scrollTop = element.scrollHeight;
    }
  }, [items, showWorkingIndicator]);

  return (
    <div
      ref={containerRef}
      className="timeline-list"
      aria-label="Conversation timeline"
      onScroll={(event) => {
        const element = event.currentTarget;
        const distanceFromBottom =
          element.scrollHeight - element.clientHeight - element.scrollTop;
        stickToBottomRef.current = distanceFromBottom < 48;
      }}
    >
      {items.map((item) => (
        <TimelineItemView
          key={item.id}
          item={item}
          onRespondAction={onRespondAction}
          onRetryQueuedMessage={onRetryQueuedMessage}
          onRemoveQueuedMessage={onRemoveQueuedMessage}
          onSteerQueuedMessage={onSteerQueuedMessage}
        />
      ))}
      {showWorkingIndicator ? <TimelineWorkingIndicator /> : null}
    </div>
  );
}

function TimelineWorkingIndicator() {
  return (
    <div className="timeline-list__working-indicator" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  );
}
