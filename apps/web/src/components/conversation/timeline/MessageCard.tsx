import { RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Message } from "../../../domain";
import { Badge, type BadgeTone } from "../../Badge";

export type MessageAction = (
  clientUserMessageId: string,
) => Promise<void> | void;

function deliveryStatusMeta(message: Message): {
  label: string;
  tone: BadgeTone;
} {
  switch (message.deliveryStatus) {
    case "sample":
      return { label: "Sample", tone: "sample" };
    case "not-sent":
      return { label: "Not sent", tone: "status" };
    case "sending":
      return message.authorKind === "user" && message.dispatchMode === "steer"
        ? { label: "Steering", tone: "status" }
        : { label: "Sending", tone: "status" };
    case "queued":
      return { label: "Queued", tone: "queued" };
    case "sent":
      return message.authorKind === "owner" || message.authorKind === "worker"
        ? { label: "Received", tone: "sent" }
        : { label: "Sent", tone: "sent" };
    case "uncertain":
      return { label: "Delivery uncertain", tone: "failed" };
    case "failed":
      return {
        label: message.deliveryError
          ? "Failed: " + message.deliveryError
          : "Failed",
        tone: "failed",
      };
  }
}

export function MessageCard({
  message,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  onResendMessage,
  presentation = "timeline",
}: {
  message: Message;
  onRetryQueuedMessage?: MessageAction;
  onRemoveQueuedMessage?: MessageAction;
  onResendMessage?: MessageAction;
  presentation?: "timeline" | "queue";
}) {
  const delivery = deliveryStatusMeta(message);
  const [pendingAction, setPendingAction] = useState<
    "retry" | "remove" | "resend" | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const retryable =
    ((message.deliveryStatus === "queued" ||
      message.deliveryStatus === "failed") &&
      message.requiresRetry === true) ||
    message.deliveryStatus === "uncertain";
  const removable =
    message.deliveryStatus === "queued" ||
    message.deliveryStatus === "uncertain" ||
    (message.deliveryStatus === "failed" && message.requiresRetry === true);
  const runQueueAction = async (action: "retry" | "remove") => {
    if (!message.clientUserMessageId) {
      return;
    }
    setPendingAction(action);
    setActionError(null);
    try {
      if (action === "retry") {
        await onRetryQueuedMessage?.(message.clientUserMessageId);
      } else {
        await onRemoveQueuedMessage?.(message.clientUserMessageId);
      }
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Queue action failed",
      );
    } finally {
      setPendingAction(null);
    }
  };

  const runResend = async () => {
    if (!message.clientUserMessageId || !onResendMessage) {
      return;
    }
    setPendingAction("resend");
    setActionError(null);
    try {
      await onResendMessage(message.clientUserMessageId);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Message send failed",
      );
    } finally {
      setPendingAction(null);
    }
  };

  const queueControls =
    (retryable && onRetryQueuedMessage) ||
    (removable && onRemoveQueuedMessage) ? (
      <div className="message__queue-actions">
        {retryable && onRetryQueuedMessage ? (
          <button
            type="button"
            className="text-button"
            disabled={pendingAction !== null}
            onClick={() => void runQueueAction("retry")}
          >
            <RefreshCw size={14} />
            <span>
              {message.deliveryStatus === "uncertain"
                ? "Send again (may duplicate)"
                : "Retry"}
            </span>
          </button>
        ) : null}
        {removable && onRemoveQueuedMessage ? (
          <button
            type="button"
            className="text-button"
            disabled={pendingAction !== null}
            onClick={() => void runQueueAction("remove")}
          >
            <Trash2 size={14} />
            <span>Remove</span>
          </button>
        ) : null}
      </div>
    ) : null;
  const canResend =
    message.deliveryStatus === "sent" &&
    Boolean(message.clientUserMessageId) &&
    (message.authorKind === "user" || message.source !== undefined) &&
    onResendMessage !== undefined;

  const messageClassName =
    message.kind === "event"
      ? "message message--event"
      : presentation === "queue"
        ? "message message--queue"
        : "message";
  const messageLabel =
    message.kind === "event"
      ? message.authorLabel + " event"
      : presentation === "queue"
        ? message.authorLabel + " queued message"
        : message.authorLabel + " message";

  return message.kind === "event" ? (
    <article className={messageClassName} aria-label={messageLabel}>
      <div className="message__top">
        <div className="message__author">{message.authorLabel}</div>
        <Badge label={delivery.label} tone={delivery.tone} />
      </div>
      <div className="message__body message__markdown">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>
          {message.body}
        </ReactMarkdown>
      </div>
      {queueControls}
      {canResend ? (
        <div className="message__queue-actions">
          <button
            type="button"
            className="text-button"
            disabled={pendingAction !== null}
            onClick={() => void runResend()}
          >
            <RefreshCw size={14} />
            <span>Send again (may duplicate)</span>
          </button>
        </div>
      ) : null}
      {actionError ? (
        <p className="timeline-card__error">{actionError}</p>
      ) : null}
    </article>
  ) : (
    <article
      className={messageClassName}
      data-author={message.authorKind}
      aria-label={messageLabel}
    >
      <div className="message__top">
        <div className="message__author">{message.authorLabel}</div>
        <Badge label={delivery.label} tone={delivery.tone} />
      </div>
      <div className="message__body message__markdown">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>
          {message.body}
        </ReactMarkdown>
      </div>
      {queueControls}
      {canResend ? (
        <div className="message__queue-actions">
          <button
            type="button"
            className="text-button"
            disabled={pendingAction !== null}
            onClick={() => void runResend()}
          >
            <RefreshCw size={14} />
            <span>Send again (may duplicate)</span>
          </button>
        </div>
      ) : null}
      {actionError ? (
        <p className="timeline-card__error">{actionError}</p>
      ) : null}
    </article>
  );
}
