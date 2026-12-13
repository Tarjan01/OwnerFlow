import { Copy, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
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

const confirmations = {
  remove: {
    title: "Remove queued message",
    description: "Remove this message from the send queue?",
    label: "Remove message",
    pendingLabel: "Removing...",
  },
  revert: {
    title: "Edit conversation message",
    description:
      "Reverting this message will remove its turn and all later conversation history. The original text will replace the current composer draft.",
    label: "Revert and edit",
    pendingLabel: "Reverting...",
  },
};

type Confirmation = keyof typeof confirmations;
type MessageActionKind = "retry" | Confirmation;
type CopyStatus = "copied" | "unavailable" | "denied" | "failed";

function copyFailureStatus(error: unknown): "denied" | "failed" {
  return typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "NotAllowedError"
    ? "denied"
    : "failed";
}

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
  onRevertMessage?: RevertMessageAction;
  onOpenImageReference?: (source: string) => boolean;
  onOpenDocumentReference?: (reference: ProjectDocumentReference) => boolean;
  onOpenMermaidDiagram?: (source: string) => boolean;
  formatPath?: FormatPath;
  sendActionsDisabled?: boolean;
  presentation?: "timeline" | "queue";
}) {
  const delivery = deliveryStatusMeta(message);
  const [pendingAction, setPendingAction] = useState<MessageActionKind | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<CopyStatus | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const retryable =
    ((message.deliveryStatus === "queued" ||
      message.deliveryStatus === "failed") &&
      message.requiresRetry === true) ||
    message.deliveryStatus === "uncertain";
  const removable =
    Boolean(message.clientUserMessageId) &&
    (message.deliveryStatus === "queued" ||
      message.deliveryStatus === "uncertain" ||
      (message.deliveryStatus === "failed" && message.requiresRetry === true));
  const retryButtonLabel =
    message.deliveryStatus === "uncertain"
      ? "Send again (may duplicate)"
      : "Retry";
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
  const copyable =
    presentation === "timeline" &&
    message.kind === "message" &&
    (message.authorKind === "owner" || message.authorKind === "worker");
  const copyMessageBody = async () => {
    setCopyStatus(null);
    try {
      const clipboard = navigator.clipboard;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        setCopyStatus("unavailable");
        return;
      }
      await clipboard.writeText(message.body);
      setCopyStatus("copied");
    } catch (error) {
      setCopyStatus(copyFailureStatus(error));
    }
  };
  const runAction = async (action: MessageActionKind) => {
    const messageId = message.clientUserMessageId;
    if (!messageId || pendingAction !== null) {
      return;
    }
    setPendingAction(action);
    setActionError(null);
    try {
      switch (action) {
        case "retry":
          await onRetryQueuedMessage?.(messageId);
          break;
        case "remove":
          await onRemoveQueuedMessage?.(messageId);
          break;
        case "revert":
          await onRevertMessage?.(message);
          break;
      }
      if (action === confirmation) {
        setConfirmation(null);
      }
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : action === "revert"
            ? "Conversation revert failed"
            : "Queue action failed",
      );
    } finally {
      setPendingAction(null);
    }
  };
  const openConfirmation = (action: Confirmation) => {
    setActionError(null);
    setConfirmation(action);
  };
  const closeConfirmation = () => {
    if (pendingAction === null) {
      setConfirmation(null);
      setActionError(null);
    }
  };

  const queueControls =
    (retryable && onRetryQueuedMessage) ||
    (removable && onRemoveQueuedMessage) ? (
      <div className="message__queue-actions">
        {retryable && onRetryQueuedMessage ? (
          <button
            type="button"
            className={
              presentation === "queue"
                ? "icon-button message__queue-action"
                : "text-button"
            }
            aria-label={presentation === "queue" ? retryButtonLabel : undefined}
            title={presentation === "queue" ? retryButtonLabel : undefined}
            disabled={pendingAction !== null || sendActionsDisabled}
            onClick={() => void runAction("retry")}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span className="message__queue-action-label">
              {retryButtonLabel}
            </span>
          </button>
        ) : null}
        {removable && onRemoveQueuedMessage ? (
          <button
            type="button"
            className={
              presentation === "queue"
                ? "icon-button message__queue-action"
                : "text-button"
            }
            aria-label={presentation === "queue" ? "Remove" : undefined}
            title={presentation === "queue" ? "Remove" : undefined}
            disabled={pendingAction !== null}
            onClick={() => openConfirmation("remove")}
          >
            <Trash2 size={14} aria-hidden="true" />
            <span className="message__queue-action-label">Remove</span>
          </button>
        ) : null}
      </div>
    ) : null;
  const revertControl = revertable ? (
    <div className="message__queue-actions">
      <button
        type="button"
        className="text-button"
        disabled={pendingAction !== null}
        onClick={() => openConfirmation("revert")}
      >
        <Pencil size={14} />
        <span>Edit</span>
      </button>
    </div>
  ) : null;
  const copyControl = copyable ? (
    <div className="message__queue-actions">
      <button
        type="button"
        className="text-button"
        onClick={() => void copyMessageBody()}
      >
        <Copy size={14} aria-hidden="true" />
        <span>Copy Markdown</span>
      </button>
    </div>
  ) : null;
  const activeConfirmation = confirmation ? confirmations[confirmation] : null;
  const canConfirm =
    confirmation === "revert"
      ? revertable
      : removable && onRemoveQueuedMessage !== undefined;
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
  return (
    <>
      <article
        className={messageClassName}
        data-author={message.kind === "event" ? undefined : message.authorKind}
        aria-label={messageLabel}
      >
        <div className="message__top">
          <div className="message__author">{message.authorLabel}</div>
          <Badge label={delivery.label} tone={delivery.tone} />
        </div>
        <div
          className={
            presentation === "queue"
              ? "message__body message__body--queue"
              : "message__body message__markdown"
          }
          {...(presentation === "queue"
            ? { title: body, "aria-label": body }
            : {})}
        >
          {presentation === "queue" ? (
            actionError && !confirmation ? (
              <span className="message__queue-error" role="alert">
                {actionError}
              </span>
            ) : (
              body
            )
          ) : (
            <MarkdownContent
              onOpenImageReference={onOpenImageReference}
              onOpenDocumentReference={onOpenDocumentReference}
              onOpenMermaidDiagram={onOpenMermaidDiagram}
              formatPath={formatPath}
            >
              {body}
            </MarkdownContent>
          )}
        </div>
        {queueControls}
        {revertControl}
        {copyControl}
        {copyStatus ? (
          <p
            className={
              copyStatus !== "copied" ? "timeline-card__error" : undefined
            }
            role={copyStatus === "copied" ? "status" : "alert"}
          >
            {copyStatus === "copied"
              ? "Markdown copied to clipboard."
              : copyStatus === "unavailable"
                ? "Clipboard API is unavailable in this browser or page context."
                : copyStatus === "denied"
                  ? "Browser denied clipboard access. Check page permissions."
                  : "Clipboard copy failed. Try again."}
          </p>
        ) : null}
        {actionError && !confirmation && presentation !== "queue" ? (
          <p className="timeline-card__error">{actionError}</p>
        ) : null}
      </article>
      {confirmation && activeConfirmation
        ? createPortal(
            <DialogFrame
              title={activeConfirmation.title}
              onClose={closeConfirmation}
            >
              <div className="dialog__body">
                <p>{activeConfirmation.description}</p>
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
                  onClick={closeConfirmation}
                  disabled={pendingAction !== null}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="command-button command-button--primary"
                  onClick={() => void runAction(confirmation)}
                  disabled={pendingAction !== null || !canConfirm}
                >
                  {pendingAction === confirmation
                    ? activeConfirmation.pendingLabel
                    : activeConfirmation.label}
                </button>
              </footer>
            </DialogFrame>,
            document.body,
          )
        : null}
    </>
  );
}
