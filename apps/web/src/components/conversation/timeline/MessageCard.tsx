import { Code, Eye, Pencil, RefreshCw, Trash2 } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { parseAsyncQuestionReplies } from "../../../asyncQuestionReply";
import { conversationMessageImageUrl } from "../../../coordinator";
import type { Message } from "../../../domain";
import type { ProjectDocumentReference } from "../../../projectDocumentReference";
import type { FormatPath } from "../../../displayPath";
import { Badge, type BadgeTone } from "../../Badge";
import { IconTextButton } from "../../IconTextButton";
import { MarkdownContent } from "../../MarkdownContent";
import { DialogFrame } from "../../dialogs/DialogFrame";
import "./MessageCard.css";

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

function inlineImageAlt(placeholder: string): string {
  return placeholder.replace(/^\[|\]$/g, "") || "Image";
}

function localMessageTime(timestamp: string | undefined): string | undefined {
  if (!timestamp) return undefined;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return undefined;
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function inlineImageUrl(conversationId: string, imageId: string): string {
  return new URL(
    conversationMessageImageUrl(conversationId, imageId),
    window.location.href,
  ).href;
}

function markdownBodyWithInlineImages(
  message: Message,
  conversationId: string | undefined,
): string {
  if (!conversationId || !message.inlineImages?.length) return message.body;
  return [...message.inlineImages]
    .sort((left, right) => right.start - left.start)
    .reduce((body, image) => {
      const alt = inlineImageAlt(image.placeholder)
        .replaceAll("\\", "\\\\")
        .replaceAll("]", "\\]");
      const markdownImage = `![${alt}](${inlineImageUrl(conversationId, image.id)})`;
      return body.slice(0, image.start) + markdownImage + body.slice(image.end);
    }, message.body);
}

function queueBodyWithInlineImages(
  body: string,
  message: Message,
  conversationId: string | undefined,
): ReactNode {
  if (!conversationId || !message.inlineImages?.length) return body;
  const parts: ReactNode[] = [];
  let cursor = 0;
  const inlineImages = [...message.inlineImages].sort(
    (left, right) => left.start - right.start,
  );
  for (const [index, image] of inlineImages.entries()) {
    parts.push(body.slice(cursor, image.start));
    parts.push(
      <img
        key={image.id + "-" + index}
        className="message__inline-image"
        src={inlineImageUrl(conversationId, image.id)}
        alt={inlineImageAlt(image.placeholder)}
        loading="lazy"
      />,
    );
    cursor = image.end;
  }
  parts.push(body.slice(cursor));
  return parts;
}

function deliveryStatusMeta(message: Message): {
  label: string;
  tone: BadgeTone;
} | null {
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
      if (message.kind !== "message") {
        return null;
      }
      if (message.authorKind === "user") {
        return { label: "Sent", tone: "status" };
      }
      if (message.authorKind === "owner" || message.authorKind === "worker") {
        return { label: "Received", tone: "status" };
      }
      return null;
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
  conversationId,
  currentAgentKind = "owner",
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
  conversationId?: string;
  currentAgentKind?: "owner" | "worker";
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
  const timestamp = localMessageTime(
    presentation === "timeline" &&
      message.kind === "message" &&
      message.authorKind !== "system" &&
      message.deliveryStatus === "sent"
      ? message.timestamp
      : undefined,
  );
  const messageRole =
    message.kind === "event" || message.authorKind === "system"
      ? undefined
      : message.authorKind === "user"
        ? "user"
        : message.authorKind === currentAgentKind
          ? "current-agent"
          : "non-current-agent";
  const [pendingAction, setPendingAction] = useState<MessageActionKind | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [showMarkdownSource, setShowMarkdownSource] = useState(false);
  const markdownSourceRef = useRef<HTMLTextAreaElement | null>(null);
  const markdownSourceId = useId();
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
  const markdownSourceToggleAvailable =
    presentation === "timeline" &&
    message.kind === "message" &&
    (message.authorKind === "owner" || message.authorKind === "worker");

  useLayoutEffect(() => {
    if (!showMarkdownSource) {
      return;
    }
    markdownSourceRef.current?.focus();
    markdownSourceRef.current?.select();
  }, [showMarkdownSource]);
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
          <IconTextButton
            type="button"
            className={
              presentation === "queue"
                ? "icon-button message__queue-action"
                : "text-button"
            }
            labelClassName="message__queue-action-label"
            aria-label={presentation === "queue" ? retryButtonLabel : undefined}
            title={presentation === "queue" ? retryButtonLabel : undefined}
            disabled={pendingAction !== null || sendActionsDisabled}
            onClick={() => void runAction("retry")}
            icon={<RefreshCw size={14} />}
          >
            {retryButtonLabel}
          </IconTextButton>
        ) : null}
        {removable && onRemoveQueuedMessage ? (
          <IconTextButton
            type="button"
            className={
              presentation === "queue"
                ? "icon-button message__queue-action"
                : "text-button"
            }
            labelClassName="message__queue-action-label"
            aria-label={presentation === "queue" ? "Remove" : undefined}
            title={presentation === "queue" ? "Remove" : undefined}
            disabled={pendingAction !== null}
            onClick={() => openConfirmation("remove")}
            icon={<Trash2 size={14} />}
          >
            Remove
          </IconTextButton>
        ) : null}
      </div>
    ) : null;
  const revertControl = revertable ? (
    <div className="message__queue-actions">
      <IconTextButton
        type="button"
        className="text-button"
        disabled={pendingAction !== null}
        onClick={() => openConfirmation("revert")}
        icon={<Pencil size={14} />}
      >
        Edit
      </IconTextButton>
    </div>
  ) : null;
  const markdownSourceControl = markdownSourceToggleAvailable ? (
    <div className="message__queue-actions">
      <IconTextButton
        type="button"
        className="text-button"
        aria-expanded={showMarkdownSource}
        aria-controls={markdownSourceId}
        onClick={() => setShowMarkdownSource((current) => !current)}
        icon={showMarkdownSource ? <Eye size={14} /> : <Code size={14} />}
      >
        {showMarkdownSource ? "Show rendered message" : "View Markdown"}
      </IconTextButton>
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
  const renderedMarkdownBody = replies
    ? body
    : markdownBodyWithInlineImages(message, conversationId);
  return (
    <>
      <article
        className={messageClassName}
        data-author={message.kind === "event" ? undefined : message.authorKind}
        data-message-role={messageRole}
        aria-label={messageLabel}
      >
        <div className="message__top">
          <div className="message__author">
            {message.authorLabel}
            {timestamp ? (
              <time className="message__timestamp" dateTime={message.timestamp}>
                {timestamp}
              </time>
            ) : null}
          </div>
          {delivery ? (
            <Badge label={delivery.label} tone={delivery.tone} />
          ) : null}
        </div>
        {showMarkdownSource ? (
          <textarea
            ref={markdownSourceRef}
            id={markdownSourceId}
            className="message__markdown-source"
            aria-label={message.authorLabel + " Markdown source"}
            value={message.body}
            readOnly
            spellCheck={false}
            wrap="off"
          />
        ) : (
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
              ) : replies ? (
                body
              ) : (
                queueBodyWithInlineImages(body, message, conversationId)
              )
            ) : (
              <MarkdownContent
                onOpenImageReference={onOpenImageReference}
                onOpenDocumentReference={onOpenDocumentReference}
                onOpenMermaidDiagram={onOpenMermaidDiagram}
                formatPath={formatPath}
              >
                {renderedMarkdownBody}
              </MarkdownContent>
            )}
          </div>
        )}
        {queueControls}
        {revertControl}
        {markdownSourceControl}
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
