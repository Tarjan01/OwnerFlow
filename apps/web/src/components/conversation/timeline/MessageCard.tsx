import { Pencil, RefreshCw, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { parseAsyncQuestionReplies } from "../../../asyncQuestionReply";
import type { Message } from "../../../domain";
import type { ProjectDocumentReference } from "../../../projectDocumentReference";
import type { FormatPath } from "../../../displayPath";
import { Badge, type BadgeTone } from "../../Badge";
import { MarkdownContent } from "../../MarkdownContent";
import { DialogFrame } from "../../dialogs/DialogFrame";

export type MessageAction = (
  clientUserMessageId: string,
) => Promise<void> | void;

export type RevertMessageAction = (message: Message) => Promise<void> | void;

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
  onSteerQueuedMessage,
  onRevertMessage,
  onOpenImageReference,
  onOpenDocumentReference,
  onOpenMermaidDiagram,
  formatPath,
  sendActionsDisabled = false,
  presentation = "timeline",
}: {
  message: Message;
  onRetryQueuedMessage?: MessageAction;
  onRemoveQueuedMessage?: MessageAction;
  onSteerQueuedMessage?: MessageAction;
  onRevertMessage?: RevertMessageAction;
  onOpenImageReference?: (source: string) => boolean;
  onOpenDocumentReference?: (reference: ProjectDocumentReference) => boolean;
  onOpenMermaidDiagram?: (source: string) => boolean;
  formatPath?: FormatPath;
  sendActionsDisabled?: boolean;
  presentation?: "timeline" | "queue";
}) {
  const delivery = deliveryStatusMeta(message);
  const [pendingAction, setPendingAction] = useState<
    "retry" | "remove" | "steer" | "revert" | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [revertDialogOpen, setRevertDialogOpen] = useState(false);
  const retryable =
    ((message.deliveryStatus === "queued" ||
      message.deliveryStatus === "failed") &&
      message.requiresRetry === true) ||
    message.deliveryStatus === "uncertain";
  const removable =
    message.deliveryStatus === "queued" ||
    message.deliveryStatus === "uncertain" ||
    (message.deliveryStatus === "failed" && message.requiresRetry === true);
  const steerable =
    message.deliveryStatus === "queued" && onSteerQueuedMessage !== undefined;
  const revertable = Boolean(
    presentation === "timeline" &&
    message.kind === "message" &&
    message.authorKind === "user" &&
    message.deliveryStatus === "sent" &&
    message.clientUserMessageId &&
    message.turnId &&
    message.itemId &&
    message.dispatchMode !== "steer" &&
    onRevertMessage,
  );
  const runQueueAction = async (action: "retry" | "remove" | "steer") => {
    if (!message.clientUserMessageId) {
      return;
    }
    setPendingAction(action);
    setActionError(null);
    try {
      if (action === "retry") {
        await onRetryQueuedMessage?.(message.clientUserMessageId);
      } else if (action === "remove") {
        await onRemoveQueuedMessage?.(message.clientUserMessageId);
      } else {
        await onSteerQueuedMessage?.(message.clientUserMessageId);
      }
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Queue action failed",
      );
    } finally {
      setPendingAction(null);
    }
  };

  const queueControls =
    (retryable && onRetryQueuedMessage) ||
    (removable && onRemoveQueuedMessage) ||
    steerable ? (
      <div className="message__queue-actions">
        {retryable && onRetryQueuedMessage ? (
          <button
            type="button"
            className="text-button"
            disabled={pendingAction !== null || sendActionsDisabled}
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
        {steerable ? (
          <button
            type="button"
            className="text-button"
            disabled={pendingAction !== null || sendActionsDisabled}
            onClick={() => void runQueueAction("steer")}
          >
            <Send size={14} />
            <span>Steer</span>
          </button>
        ) : null}
      </div>
    ) : null;
  const confirmRevert = async () => {
    if (!revertable || !onRevertMessage || pendingAction !== null) {
      return;
    }
    setPendingAction("revert");
    setActionError(null);
    try {
      await onRevertMessage(message);
      setRevertDialogOpen(false);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Conversation revert failed",
      );
    } finally {
      setPendingAction(null);
    }
  };
  const closeRevertDialog = () => {
    if (pendingAction !== "revert") {
      setRevertDialogOpen(false);
      setActionError(null);
    }
  };
  const revertControl = revertable ? (
    <div className="message__queue-actions">
      <button
        type="button"
        className="text-button"
        disabled={pendingAction !== null}
        onClick={() => {
          setActionError(null);
          setRevertDialogOpen(true);
        }}
      >
        <Pencil size={14} />
        <span>Edit</span>
      </button>
    </div>
  ) : null;
  const revertDialog = revertDialogOpen ? (
    <DialogFrame title="Edit conversation message" onClose={closeRevertDialog}>
      <div className="dialog__body">
        <p>
          Reverting this message will remove its turn and all later conversation
          history. The original text will replace the current composer draft.
        </p>
        {actionError ? (
          <small className="dialog__error" role="alert">
            {actionError}
          </small>
        ) : null}
      </div>
      <footer className="dialog__footer">
        <button
          type="button"
          className="command-button"
          onClick={closeRevertDialog}
          disabled={pendingAction === "revert"}
        >
          Cancel
        </button>
        <button
          type="button"
          className="command-button command-button--primary"
          onClick={() => void confirmRevert()}
          disabled={pendingAction !== null}
        >
          {pendingAction === "revert" ? "Reverting..." : "Revert and edit"}
        </button>
      </footer>
    </DialogFrame>
  ) : null;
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
  const replies =
    message.authorKind === "user"
      ? parseAsyncQuestionReplies(message.body)
      : undefined;
  const body = replies
    ? replies
        .map(({ question, answer }) => `> ${question}\n\n${answer}`)
        .join("\n\n")
    : message.body;
  const card =
    message.kind === "event" ? (
      <article className={messageClassName} aria-label={messageLabel}>
        <div className="message__top">
          <div className="message__author">{message.authorLabel}</div>
          <Badge label={delivery.label} tone={delivery.tone} />
        </div>
        <div className="message__body message__markdown">
          <MarkdownContent
            onOpenImageReference={onOpenImageReference}
            onOpenDocumentReference={onOpenDocumentReference}
            onOpenMermaidDiagram={onOpenMermaidDiagram}
            formatPath={formatPath}
          >
            {body}
          </MarkdownContent>
        </div>
        {queueControls}
        {revertControl}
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
          <MarkdownContent
            onOpenImageReference={onOpenImageReference}
            onOpenDocumentReference={onOpenDocumentReference}
            onOpenMermaidDiagram={onOpenMermaidDiagram}
            formatPath={formatPath}
          >
            {body}
          </MarkdownContent>
        </div>
        {queueControls}
        {revertControl}
        {actionError ? (
          <p className="timeline-card__error">{actionError}</p>
        ) : null}
      </article>
    );

  return (
    <>
      {card}
      {revertDialog}
    </>
  );
}
