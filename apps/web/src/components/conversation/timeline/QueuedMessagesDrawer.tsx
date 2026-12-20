import { ChevronUp, Send } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  Message,
  SteerQueuedMessageAuthor,
  SteerQueuedMessagesTarget,
} from "../../../domain";
import type { ContentPaneProps } from "../../contentPaneTypes";
import { MessageCard, type MessageAction } from "./MessageCard";

export function QueuedMessagesDrawer({
  items,
  conversationId,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  sendActionsDisabled = false,
  onOpenImageReference,
  target,
  onSteerQueuedMessages,
}: {
  items: Message[];
  conversationId: string;
  onRetryQueuedMessage?: MessageAction;
  onRemoveQueuedMessage?: MessageAction;
  sendActionsDisabled?: boolean;
  onOpenImageReference?: ContentPaneProps["onOpenImageReference"];
  target?: SteerQueuedMessagesTarget;
  onSteerQueuedMessages?: ContentPaneProps["onSteerQueuedMessages"];
}) {
  const [open, setOpen] = useState(true);
  const [steerPending, setSteerPending] = useState(false);
  const steerPendingRef = useRef(false);
  const listId = useId();

  useEffect(() => {
    if (items.length === 0) {
      setOpen(true);
    }
  }, [items.length]);

  const steerMessage = async (author: SteerQueuedMessageAuthor | undefined) => {
    if (
      !target ||
      !author ||
      !onSteerQueuedMessages ||
      steerPendingRef.current ||
      sendActionsDisabled
    ) {
      return;
    }
    steerPendingRef.current = true;
    setSteerPending(true);
    try {
      await onSteerQueuedMessages(target, author);
    } finally {
      steerPendingRef.current = false;
      setSteerPending(false);
    }
  };

  if (items.length === 0) {
    return null;
  }

  return (
    <section
      className="queue-drawer"
      role="region"
      aria-label="Queued messages"
      data-expanded={open}
    >
      <div
        id={listId}
        className="queue-drawer__items"
        aria-label="Queued message list"
        data-visible-row-limit="3"
        hidden={!open}
        style={{
          maxHeight: "calc(3 * var(--queue-row-height) + 12px)",
          overflowY: "auto",
        }}
        tabIndex={open ? 0 : -1}
      >
        {items.map((item) => {
          const author = authorForQueuedMessage(item);
          return (
            <div className="queue-drawer__row" key={item.id}>
              <MessageCard
                message={item}
                conversationId={conversationId}
                presentation="queue"
                onRetryQueuedMessage={onRetryQueuedMessage}
                onRemoveQueuedMessage={onRemoveQueuedMessage}
                onOpenImageReference={onOpenImageReference}
                sendActionsDisabled={sendActionsDisabled}
              />
              <button
                type="button"
                className="queue-drawer__steer"
                aria-label={`Steer ${item.authorLabel} messages`}
                title={`Steer all queued messages from ${item.authorLabel}`}
                disabled={
                  steerPending ||
                  sendActionsDisabled ||
                  !target ||
                  !onSteerQueuedMessages ||
                  !author
                }
                onClick={() => void steerMessage(author)}
              >
                <Send size={14} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <div className="queue-drawer__handle">
        <button
          type="button"
          className="queue-drawer__toggle"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={
            (open ? "Collapse" : "Expand") + " queued messages, " + items.length
          }
          title={(open ? "Collapse" : "Expand") + " queued messages"}
          onClick={() => setOpen((current) => !current)}
        >
          <ChevronUp size={16} aria-hidden="true" />
          <span>Queue ({items.length})</span>
        </button>
      </div>
    </section>
  );
}

function authorForQueuedMessage(
  message: Message,
): SteerQueuedMessageAuthor | undefined {
  if (!message.source) {
    return { kind: "user" };
  }
  if (message.source.kind === "owner") {
    return { kind: "owner" };
  }
  return message.source.workerId
    ? { kind: "worker", workerId: message.source.workerId }
    : undefined;
}
