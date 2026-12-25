import {
  Ban,
  Minimize2,
  Plus,
  ScanSearch,
  Settings,
  Trash2,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createClientId } from "../../clientIds";
import { getPresetLabel } from "../../agentCatalog";
import {
  resolveEffortSelection,
  resolveModelSelection,
} from "../../modelCatalog";
import type {
  Agent,
  Conversation,
  ConversationTokenUsageSample,
  Message,
  Project,
  SteerQueuedMessageAuthor,
  SteerQueuedMessagesTarget,
  TemporarySession,
  Worker,
} from "../../domain";
import { isQueuedTimelineMessage, MESSAGE_IMAGE_MAX_BYTES } from "../../domain";
import { getOwnerRequestsForOwner } from "../../selectors";
import type { BadgeTone } from "../Badge";
import { ContentHeader } from "../ContentHeader";
import { IconTextButton } from "../IconTextButton";
import type {
  ComposerImageAttachment,
  ContentPaneProps,
  ConversationImageDraft,
} from "../contentPaneTypes";
import { DispatchActionButtons } from "./DispatchActionButtons";
import { OwnerQueue } from "./panels/OwnerQueue";
import { timelineItemsForConversation } from "./timeline/selector";
import { QueuedMessagesDrawer } from "./timeline/QueuedMessagesDrawer";
import { TimelineList } from "./timeline/TimelineList";
import type { FormatPath } from "../../displayPath";

function isWorkingOwner(agent: Agent | undefined): boolean {
  return Boolean(
    agent &&
    agent.kind === "owner" &&
    agent.origin === "live" &&
    (agent.status === "Active" || agent.status === "Running"),
  );
}

function conversationLiveStatus(
  agent: Agent | undefined,
  temporarySession: TemporarySession | undefined,
  liveSendPhase: ContentPaneProps["liveSendPhase"],
  compactPending = false,
): { label: string; tone: BadgeTone } | null {
  if (compactPending) {
    return { label: "Compacting", tone: "status" };
  }

  if (liveSendPhase?.phase === "requesting") {
    return { label: "Requesting", tone: "status" };
  }

  if (isWorkingOwner(agent)) {
    return { label: "Working", tone: "working" };
  }

  if (agent?.status === "Active" || agent?.status === "Running") {
    return { label: "Working", tone: "working" };
  }

  switch (agent?.status) {
    case "Action required":
      return { label: "Action required", tone: "queued" };
    case "Interrupting":
      return { label: "Interrupting", tone: "status" };
    case "Interrupted":
      return { label: "Interrupted", tone: "status" };
    case "Recovery failed":
      return { label: "Recovery failed", tone: "failed" };
    case "Error":
      return { label: "Error", tone: "failed" };
    case "Idle":
      return { label: "Idle", tone: "status" };
    case "Waiting for Owner":
      return { label: "Waiting for Owner", tone: "queued" };
    default:
      break;
  }

  if (temporarySession?.status === "Running") {
    return { label: "Working", tone: "working" };
  }

  switch (temporarySession?.status) {
    case "Action required":
      return { label: "Action required", tone: "queued" };
    case "Interrupting":
      return { label: "Interrupting", tone: "status" };
    case "Interrupted":
      return { label: "Interrupted", tone: "status" };
    case "Recovery failed":
      return { label: "Recovery failed", tone: "failed" };
    case "Error":
      return { label: "Error", tone: "failed" };
    case "Closed":
      return { label: "Closed", tone: "status" };
    case "Idle":
      return { label: "Idle", tone: "status" };
    case "Not started":
      return { label: "Not started", tone: "status" };
    default:
      break;
  }

  switch (agent?.status) {
    case "Needs Owner":
      return { label: "Needs Owner", tone: "queued" };
    case "Blocked":
      return { label: "Blocked", tone: "failed" };
    default:
      return null;
  }
}

function formatTokenCount(value: number): string {
  return value.toLocaleString();
}

function TokenUsageMeter({
  sample,
  activeTurnId,
}: {
  sample?: ConversationTokenUsageSample;
  activeTurnId?: string;
}) {
  const lastCompletedSampleRef = useRef<
    ConversationTokenUsageSample | undefined
  >(undefined);
  const sampleBelongsToActiveTurn = Boolean(
    sample && activeTurnId && sample.turnId === activeTurnId,
  );
  useLayoutEffect(() => {
    if (sample && !sampleBelongsToActiveTurn) {
      lastCompletedSampleRef.current = sample;
    }
  }, [sample, sampleBelongsToActiveTurn]);
  const displayedSample = sampleBelongsToActiveTurn
    ? lastCompletedSampleRef.current
    : sample;
  const lastInputTokens = displayedSample?.tokenUsage.last.inputTokens;
  const modelContextWindow = displayedSample?.tokenUsage.modelContextWindow;
  const available =
    displayedSample !== undefined &&
    displayedSample.freshness !== "stale" &&
    typeof lastInputTokens === "number" &&
    Number.isFinite(lastInputTokens) &&
    lastInputTokens >= 0 &&
    typeof modelContextWindow === "number" &&
    Number.isFinite(modelContextWindow) &&
    modelContextWindow > 0;
  const ratio = available
    ? (lastInputTokens as number) / (modelContextWindow as number)
    : undefined;
  const visualPercent =
    ratio === undefined ? 0 : Math.min(100, Math.max(0, ratio * 100));
  const historicalTitle =
    displayedSample?.freshness === "stale"
      ? "Last stale sample: " +
        formatTokenCount(displayedSample.tokenUsage.last.inputTokens) +
        " / " +
        (displayedSample.tokenUsage.modelContextWindow === null
          ? "unknown"
          : formatTokenCount(displayedSample.tokenUsage.modelContextWindow)) +
        " tokens"
      : undefined;
  return (
    <div
      className="composer__token-usage"
      title={historicalTitle}
      aria-label="Recent input occupancy estimate"
    >
      <div className="composer__token-usage-heading">
        <span>Recent input occupancy (estimate)</span>
        <span>
          {available
            ? formatTokenCount(lastInputTokens as number) +
              " / " +
              formatTokenCount(modelContextWindow as number) +
              " tokens (" +
              Math.round((ratio as number) * 100) +
              "%)"
            : "Unknown"}
        </span>
      </div>
      <div
        className="composer__token-usage-track"
        role="progressbar"
        aria-label="Recent input occupancy estimate"
        aria-valuemin={0}
        aria-valuemax={100}
        {...(available ? { "aria-valuenow": visualPercent } : {})}
      >
        <span
          className="composer__token-usage-fill"
          style={{ width: visualPercent + "%" }}
        />
      </div>
    </div>
  );
}

function ConversationComposer({
  conversation,
  activeTurnId,
  appendableTurnId,
  appendBlocked,
  draftState,
  onDraftChange,
  onClearDraftIfCurrent,
  onSendMessage,
  onSteerQueuedMessages,
  onSteerAuthorMessages,
  queueTarget,
  queuedMessages,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  sendActionsDisabled,
  onOpenImageReference,
  hasQueuedMessages,
  sendBlocked,
  submitBlocked,
  showWorkingIndicator,
  onAcceptedSend,
}: {
  conversation: Conversation;
  activeTurnId?: string;
  appendableTurnId?: string;
  appendBlocked: boolean;
  draftState?: ContentPaneProps["draftState"];
  onDraftChange?: ContentPaneProps["onDraftChange"];
  onClearDraftIfCurrent?: ContentPaneProps["onClearDraftIfCurrent"];
  onSendMessage: ContentPaneProps["onSendMessage"];
  onSteerQueuedMessages?: () => Promise<boolean | void> | boolean | void;
  onSteerAuthorMessages?: ContentPaneProps["onSteerQueuedMessages"];
  queueTarget?: SteerQueuedMessagesTarget;
  queuedMessages: Message[];
  onRetryQueuedMessage?: ContentPaneProps["onRetryQueuedMessage"];
  onRemoveQueuedMessage?: ContentPaneProps["onRemoveQueuedMessage"];
  sendActionsDisabled: boolean;
  onOpenImageReference?: ContentPaneProps["onOpenImageReference"];
  hasQueuedMessages: boolean;
  sendBlocked: boolean;
  submitBlocked: boolean;
  showWorkingIndicator: boolean;
  onAcceptedSend: (conversationId: string, messageId: string) => void;
}) {
  const [draft, setDraft] = useState(draftState?.draft ?? "");
  const draftRef = useRef(draftState?.draft ?? "");
  const [inlineImageDrafts, setInlineImageDrafts] = useState<
    ConversationImageDraft[]
  >(draftState?.inlineImageDrafts ?? []);
  const inlineImageDraftsRef = useRef(inlineImageDrafts);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInsertionRangeRef = useRef<{ start: number; end: number } | null>(
    null,
  );
  const [imageError, setImageError] = useState<string | null>(null);
  const [steerAllPending, setSteerAllPending] = useState(false);
  const steerAllPendingRef = useRef(false);
  const clientUserMessageIdRef = useRef(
    draftState?.clientUserMessageId ?? createClientId("user-message"),
  );
  const dispatchModeRef = useRef(draftState?.dispatchMode ?? "queue");

  useLayoutEffect(() => {
    if (!draftState) {
      return;
    }
    draftRef.current = draftState.draft;
    clientUserMessageIdRef.current = draftState.clientUserMessageId;
    dispatchModeRef.current = draftState.dispatchMode;
    inlineImageDraftsRef.current = draftState.inlineImageDrafts ?? [];
    setInlineImageDrafts(draftState.inlineImageDrafts ?? []);
    setDraft(draftState.draft);
  }, [draftState]);

  const publishDraft = (
    nextDraft: string,
    nextImages: ConversationImageDraft[],
    nextClientUserMessageId = clientUserMessageIdRef.current,
  ) => {
    draftRef.current = nextDraft;
    inlineImageDraftsRef.current = nextImages;
    clientUserMessageIdRef.current = nextClientUserMessageId;
    setDraft(nextDraft);
    setInlineImageDrafts(nextImages);
    onDraftChange?.({
      draft: nextDraft,
      clientUserMessageId: nextClientUserMessageId,
      dispatchMode: dispatchModeRef.current,
      inlineImageDrafts: nextImages,
    });
  };

  const textareaSelection = () => {
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? draftRef.current.length;
    return {
      start,
      end: textarea?.selectionEnd ?? start,
    };
  };

  const insertNewline = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const { start, end } = textareaSelection();
    const nextDraft =
      draftRef.current.slice(0, start) + "\n" + draftRef.current.slice(end);
    const nextClientUserMessageId =
      nextDraft.trim() !== draftRef.current.trim()
        ? createClientId("user-message")
        : clientUserMessageIdRef.current;
    publishDraft(
      nextDraft,
      inlineImageDraftsRef.current,
      nextClientUserMessageId,
    );
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(start + 1, start + 1);
    });
  };

  const insertImageFiles = (
    files: File[],
    insertionRange = imageInsertionRangeRef.current ?? textareaSelection(),
  ) => {
    if (files.length === 0) return;
    const acceptedTypes = new Set([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
    ]);
    let nextImages = [...inlineImageDraftsRef.current];
    let totalBytes = nextImages.reduce(
      (sum, image) => sum + (image.blob?.size ?? 0),
      0,
    );
    const added: ConversationImageDraft[] = [];
    let rejected = false;
    let nextImageNumber = 1;
    for (const match of draftRef.current.matchAll(/\[Image #(\d+)\]/g)) {
      nextImageNumber = Math.max(nextImageNumber, Number(match[1]) + 1);
    }
    for (const file of files) {
      if (!acceptedTypes.has(file.type) || file.size <= 0) {
        rejected = true;
        continue;
      }
      if (file.size + totalBytes > MESSAGE_IMAGE_MAX_BYTES) {
        rejected = true;
        continue;
      }
      const placeholder = `[Image #${nextImageNumber++}]`;
      totalBytes += file.size;
      added.push({
        id: createClientId("message-image"),
        placeholder,
        blob: file,
      });
    }
    if (rejected) {
      setImageError(
        "Images must be PNG, JPEG, GIF, or WebP and fit within 24 MiB total.",
      );
    } else {
      setImageError(null);
    }
    imageInsertionRangeRef.current = null;
    if (added.length === 0) return;

    const { start, end } = insertionRange;
    const inserted = added.map((image) => image.placeholder).join("");
    const nextDraft =
      draftRef.current.slice(0, start) + inserted + draftRef.current.slice(end);
    nextImages = [...nextImages, ...added];
    publishDraft(nextDraft, nextImages, createClientId("user-message"));
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(
        start + inserted.length,
        start + inserted.length,
      );
    });
  };

  const composerImagesForBody = (body: string): ComposerImageAttachment[] => {
    const matches = inlineImageDraftsRef.current.flatMap((image) => {
      const start = body.indexOf(image.placeholder);
      return start < 0
        ? []
        : [
            {
              reference: {
                id: image.id,
                placeholder: image.placeholder,
                start,
                end: start + image.placeholder.length,
              },
              blob: image.blob,
            },
          ];
    });
    return matches.sort(
      (left, right) => left.reference.start - right.reference.start,
    );
  };

  const createDraftSubmission = (
    dispatchMode: "queue" | "steer",
    appendToTurnId?: string,
  ) => {
    const submittedDraft = draftRef.current;
    const submittedClientUserMessageId = clientUserMessageIdRef.current;
    const body = submittedDraft.trim();
    const inlineImages = body ? composerImagesForBody(body) : [];
    return {
      submittedDraft,
      submittedClientUserMessageId,
      request: body
        ? {
            body,
            clientUserMessageId: submittedClientUserMessageId,
            dispatchMode,
            ...(appendToTurnId ? { appendToTurnId } : {}),
            ...(inlineImages.length ? { inlineImages } : {}),
          }
        : undefined,
    };
  };

  const sendDraftSubmission = async (
    submission: ReturnType<typeof createDraftSubmission>,
  ) => {
    if (!submission.request) {
      return;
    }
    try {
      const sendOutcome = await Promise.resolve(
        onSendMessage(submission.request),
      );
      if (sendOutcome === "accepted" && !showWorkingIndicator) {
        onAcceptedSend(
          conversation.id,
          submission.submittedClientUserMessageId,
        );
      }
      if (sendOutcome === "accepted" || sendOutcome === "queued") {
        onClearDraftIfCurrent?.({
          clientUserMessageId: submission.submittedClientUserMessageId,
          body: submission.submittedDraft,
        });
        if (
          onClearDraftIfCurrent &&
          draftRef.current === submission.submittedDraft &&
          clientUserMessageIdRef.current ===
            submission.submittedClientUserMessageId
        ) {
          draftRef.current = "";
          inlineImageDraftsRef.current = [];
          setDraft("");
          setInlineImageDrafts([]);
        }
      }
    } catch {
      // Keep the current draft; App owns the submitted snapshot and recovery.
    }
  };

  const appendDraft = () => {
    if (
      !appendableTurnId ||
      appendBlocked ||
      !draftRef.current.trim() ||
      inlineImageDraftsRef.current.length > 0
    ) {
      return;
    }
    void sendDraftSubmission(createDraftSubmission("queue", appendableTurnId));
  };

  const steerAllQueuedMessages = async () => {
    if (
      !hasQueuedMessages ||
      !onSteerQueuedMessages ||
      sendBlocked ||
      steerAllPendingRef.current
    ) {
      return;
    }
    const submission = createDraftSubmission("steer");
    steerAllPendingRef.current = true;
    setSteerAllPending(true);
    try {
      const queueOutcome = await Promise.resolve(onSteerQueuedMessages());
      if (queueOutcome === false) {
        return;
      }
      await sendDraftSubmission(submission);
    } catch {
      // The App handler reports queue failures and the Composer retains the draft.
    } finally {
      steerAllPendingRef.current = false;
      setSteerAllPending(false);
    }
  };

  return (
    <form
      className="composer conversation-dock"
      onSubmit={async (event) => {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const submitMode =
          showWorkingIndicator && submitter?.getAttribute("value") === "steer"
            ? "steer"
            : "queue";
        const submission = createDraftSubmission(submitMode);
        if (
          !submission.request ||
          submitBlocked ||
          steerAllPendingRef.current
        ) {
          return;
        }
        await sendDraftSubmission(submission);
      }}
    >
      <QueuedMessagesDrawer
        items={queuedMessages}
        conversationId={conversation.id}
        onRetryQueuedMessage={onRetryQueuedMessage}
        onRemoveQueuedMessage={onRemoveQueuedMessage}
        sendActionsDisabled={sendActionsDisabled}
        onOpenImageReference={onOpenImageReference}
        target={queueTarget}
        onSteerQueuedMessages={onSteerAuthorMessages}
      />
      <TokenUsageMeter
        sample={conversation.latestTokenUsage}
        activeTurnId={activeTurnId}
      />
      <textarea
        ref={textareaRef}
        id="message-draft"
        className="composer__input"
        aria-label="Message"
        value={draft}
        rows={4}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.nativeEvent.isComposing ||
            event.keyCode === 229
          ) {
            return;
          }
          const hasOnlyControlModifier =
            event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;
          if (hasOnlyControlModifier) {
            event.preventDefault();
            insertNewline();
            return;
          }
          const isBareEnter =
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey &&
            !event.metaKey;
          if (isBareEnter) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
        onDragOver={(event) => {
          if (Array.from(event.dataTransfer.types).includes("Files")) {
            event.preventDefault();
          }
        }}
        onDrop={(event) => {
          const insertionRange = textareaSelection();
          const files = Array.from(event.dataTransfer.files).filter((file) =>
            file.type.startsWith("image/"),
          );
          if (files.length > 0) {
            event.preventDefault();
            insertImageFiles(files, insertionRange);
          }
        }}
        onPaste={(event) => {
          const insertionRange = textareaSelection();
          const files = Array.from(event.clipboardData.items)
            .filter((item) => item.kind === "file")
            .map((item) => item.getAsFile())
            .filter((file): file is File => file !== null);
          if (files.some((file) => file.type.startsWith("image/"))) {
            event.preventDefault();
            insertImageFiles(
              files.filter((file) => file.type.startsWith("image/")),
              insertionRange,
            );
          }
        }}
        onChange={(event) => {
          const nextDraft = event.target.value;
          const nextClientUserMessageId =
            nextDraft.trim() !== draftRef.current.trim()
              ? createClientId("user-message")
              : clientUserMessageIdRef.current;
          draftRef.current = nextDraft;
          clientUserMessageIdRef.current = nextClientUserMessageId;
          setDraft(nextDraft);
          onDraftChange?.({
            draft: nextDraft,
            clientUserMessageId: nextClientUserMessageId,
            dispatchMode: dispatchModeRef.current,
            inlineImageDrafts: inlineImageDraftsRef.current,
          });
        }}
      />
      <div className="composer__footer">
        <div className="composer__attachment-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            hidden
            onChange={(event) => {
              insertImageFiles(Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = "";
            }}
          />
          <IconTextButton
            type="button"
            aria-label="Add image"
            title="Add image"
            className="command-button command-button--primary"
            icon={<Plus size={16} />}
            onClick={() => {
              imageInsertionRangeRef.current = textareaSelection();
              fileInputRef.current?.click();
            }}
          />
          {inlineImageDrafts.length > 0 ? (
            <span
              className="composer__image-count"
              title={`${inlineImageDrafts.length} image${inlineImageDrafts.length === 1 ? "" : "s"} attached`}
            >
              {inlineImageDrafts.length} image
              {inlineImageDrafts.length === 1 ? "" : "s"} attached
            </span>
          ) : null}
          {imageError ? (
            <span role="status" title={imageError}>
              {imageError}
            </span>
          ) : null}
        </div>
        <div className="composer__actions">
          {appendableTurnId ? (
            <button
              type="button"
              className="command-button command-button--primary"
              aria-describedby="composer-append-note"
              disabled={
                appendBlocked || !draft.trim() || inlineImageDrafts.length > 0
              }
              title="Send with the next model request, or queue if no request follows."
              onClick={appendDraft}
            >
              Append next
            </button>
          ) : null}
          <DispatchActionButtons
            showWorkingIndicator={showWorkingIndicator}
            buttonType="submit"
            disabled={sendBlocked}
            pending={steerAllPending}
            canDispatch={draft.trim().length > 0}
            hasQueuedMessages={hasQueuedMessages}
            onSteerAll={() => void steerAllQueuedMessages()}
          />
        </div>
      </div>
      {appendableTurnId ? (
        <p id="composer-append-note" className="composer__append-note">
          Append sends text with the next model request; if no request follows,
          it is queued normally.
        </p>
      ) : null}
    </form>
  );
}

export function ConversationPane({
  project,
  temporarySession,
  conversation,
  agent,
  modelCatalog,
  liveSendPhase,
  showBackButton,
  onBack,
  onSendMessage,
  draftState,
  onDraftChange,
  onClearDraftIfCurrent,
  timelinePage,
  onRequestTimelinePage,
  asyncChoiceStates,
  onChangeAsyncChoiceAnswer,
  onDraftAsyncChoiceAnswer,
  onSubmitAsyncChoice,
  onRevertMessage,
  revertVerificationPending = false,
  onOpenDeleteOwner,
  deleteOwnerPending,
  projectClosePending,
  onCompactAgent,
  compactPending,
  ownerModelPending,
  onOpenOwnerSettings,
  onInterruptAgent,
  onRespondAction,
  onInspectContext,
  onSelectConversation,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  onSteerQueuedMessages,
  onOpenImageReference,
  onOpenDocumentReference,
  onOpenMermaidDiagram,
  formatPath,
  worktreePath,
}: {
  project?: Project;
  temporarySession?: TemporarySession;
  conversation: Conversation;
  agent?: Agent;
  modelCatalog?: ContentPaneProps["modelCatalog"];
  liveSendPhase?: ContentPaneProps["liveSendPhase"];
  showBackButton: boolean;
  onBack: () => void;
  onSendMessage: ContentPaneProps["onSendMessage"];
  draftState?: ContentPaneProps["draftState"];
  onDraftChange?: ContentPaneProps["onDraftChange"];
  onClearDraftIfCurrent?: ContentPaneProps["onClearDraftIfCurrent"];
  timelinePage?: ContentPaneProps["timelinePage"];
  onRequestTimelinePage?: ContentPaneProps["onRequestTimelinePage"];
  asyncChoiceStates?: ContentPaneProps["asyncChoiceStates"];
  onChangeAsyncChoiceAnswer?: ContentPaneProps["onChangeAsyncChoiceAnswer"];
  onDraftAsyncChoiceAnswer?: ContentPaneProps["onDraftAsyncChoiceAnswer"];
  onSubmitAsyncChoice?: ContentPaneProps["onSubmitAsyncChoice"];
  onRevertMessage?: ContentPaneProps["onRevertMessage"];
  revertVerificationPending?: ContentPaneProps["revertVerificationPending"];
  onOpenDeleteOwner: () => void;
  deleteOwnerPending?: boolean;
  projectClosePending?: boolean;
  onCompactAgent: () => void;
  compactPending?: boolean;
  ownerModelPending?: boolean;
  onOpenOwnerSettings: ContentPaneProps["onOpenOwnerSettings"];
  onInterruptAgent: () => void;
  onRespondAction: ContentPaneProps["onRespondAction"];
  onInspectContext?: () => void;
  onSelectConversation?: (conversationId: string) => void;
  onRetryQueuedMessage?: ContentPaneProps["onRetryQueuedMessage"];
  onRemoveQueuedMessage?: ContentPaneProps["onRemoveQueuedMessage"];
  onSteerQueuedMessages?: ContentPaneProps["onSteerQueuedMessages"];
  onOpenImageReference?: ContentPaneProps["onOpenImageReference"];
  onOpenDocumentReference?: ContentPaneProps["onOpenDocumentReference"];
  onOpenMermaidDiagram?: ContentPaneProps["onOpenMermaidDiagram"];
  formatPath?: FormatPath;
  worktreePath?: string;
}) {
  const [latestSend, setLatestSend] = useState<{
    conversationId: string;
    messageId: string;
  }>();

  const timelineItems = timelineItemsForConversation(conversation);
  const queuedMessages = timelineItems.filter(
    (item): item is Message =>
      isQueuedTimelineMessage(item) &&
      !(item.deliveryStatus === "failed" && !item.requiresRetry),
  );
  const queueTarget: SteerQueuedMessagesTarget | undefined = temporarySession
    ? { kind: "temporary-session", id: temporarySession.id }
    : project && agent
      ? { kind: agent.kind, id: agent.id, projectId: project.id }
      : undefined;
  const steerCurrentQueueMessages =
    queueTarget && onSteerQueuedMessages
      ? (author?: SteerQueuedMessageAuthor) =>
          author
            ? onSteerQueuedMessages(queueTarget, author)
            : onSteerQueuedMessages(queueTarget)
      : undefined;
  const steerAllQueueMessages = steerCurrentQueueMessages
    ? () => steerCurrentQueueMessages()
    : undefined;
  const serverPagingEnabled = Boolean(
    onRequestTimelinePage &&
    (temporarySession !== undefined || project?.origin === "live"),
  );
  const blockingAction = timelineItems.find(
    (item) =>
      item.kind === "action" &&
      (item.status === "pending" || item.status === "responding"),
  );

  const canInterrupt = temporarySession
    ? Boolean(
        temporarySession.activeTurnId &&
        (temporarySession.status === "Running" ||
          temporarySession.status === "Action required" ||
          temporarySession.status === "Interrupting"),
      )
    : conversation.kind !== "group" &&
      Boolean(
        agent &&
        (agent.status === "Active" ||
          agent.status === "Running" ||
          agent.status === "Action required" ||
          agent.status === "Interrupting" ||
          (agent.kind === "worker" && agent.status === "Waiting for Owner")),
      );
  const isLiveOwner =
    project?.origin === "live" &&
    agent?.kind === "owner" &&
    agent.origin === "live";
  const isLiveWorker =
    project?.origin === "live" &&
    agent?.kind === "worker" &&
    agent.origin === "live";
  const isLiveAgent = isLiveOwner || isLiveWorker;
  const agentCanCompact =
    isLiveAgent &&
    (agent?.status === "Idle" || agent?.status === "Interrupted") &&
    !agent?.activeTurnId;
  const canDelete =
    isLiveAgent &&
    !deleteOwnerPending &&
    !compactPending &&
    !projectClosePending &&
    !blockingAction &&
    (agent?.kind === "worker" ||
      (!agent?.activeTurnId &&
        agent.status !== "Active" &&
        agent.status !== "Running" &&
        agent.status !== "Action required" &&
        agent.status !== "Interrupting"));
  const canCompact =
    agentCanCompact &&
    !blockingAction &&
    !compactPending &&
    !projectClosePending;
  const temporaryPolicySummary = temporarySession?.permissions.localRead
    ? temporarySession.effectivePolicy?.summary
    : undefined;
  const workerRecord: Worker | undefined =
    project && agent && agent.kind === "worker"
      ? project.workers?.find((worker) => worker.id === agent.id)
      : undefined;
  const subtitle = temporarySession
    ? "Permissions: " +
      (temporaryPolicySummary ??
        "Network/web search: " +
          (temporarySession.permissions.network ? "on" : "off") +
          "; local read: provider default (restriction unavailable)" +
          "; local write: " +
          (temporarySession.permissions.localWrite ? "on" : "off"))
    : conversation.kind === "group"
      ? "Participants: " +
        (conversation.participantLabels?.join(", ") ?? "User")
      : undefined;
  const contextLabel =
    agent && agent.kind === "owner"
      ? getPresetLabel("owner", agent.presetId)
      : agent && agent.kind === "worker"
        ? getPresetLabel("worker", agent.presetId)
        : undefined;
  const ownerWorkingDirectory =
    agent?.kind === "owner" && project
      ? (formatPath?.(worktreePath ?? project.repoPath) ??
        worktreePath ??
        project.repoPath)
      : undefined;
  const workingDirectory =
    ownerWorkingDirectory &&
    conversation.kind === "owner" &&
    agent?.kind === "owner"
      ? [
          ownerWorkingDirectory,
          resolveModelSelection(modelCatalog, agent.model).label,
          resolveEffortSelection(modelCatalog, agent.model, agent.effort).label,
        ].join(" · ")
      : conversation.kind === "worker" && agent?.kind === "worker" && project
        ? [
            formatPath?.(worktreePath ?? project.repoPath) ??
              worktreePath ??
              project.repoPath,
            resolveModelSelection(modelCatalog, agent.model).label,
            resolveEffortSelection(modelCatalog, agent.model, agent.effort)
              .label,
            workerRecord?.workspaceAccess ?? "workspace-write",
          ].join(" · ")
        : ownerWorkingDirectory;
  const ownerRequests =
    agent && agent.kind === "owner"
      ? getOwnerRequestsForOwner(project as Project, agent.id)
      : [];
  const liveStatus = conversationLiveStatus(
    agent,
    temporarySession,
    liveSendPhase,
    compactPending,
  );
  const activeTurnStartedAt =
    temporarySession?.activeTurnStartedAt ?? agent?.activeTurnStartedAt;
  const showWorkingIndicator =
    liveSendPhase?.phase === "requesting" ||
    isWorkingOwner(agent) ||
    (agent?.kind === "worker" && agent.status === "Running") ||
    temporarySession?.status === "Running";
  const activeTurnId = temporarySession?.activeTurnId ?? agent?.activeTurnId;
  const submitBlocked =
    projectClosePending ||
    revertVerificationPending ||
    compactPending ||
    liveSendPhase?.phase === "requesting" ||
    Boolean(blockingAction) ||
    agent?.status === "Interrupting" ||
    agent?.status === "Recovery failed" ||
    (agent?.status === "Error" && agent.activeTurnId !== undefined) ||
    temporarySession?.open === false ||
    temporarySession?.status === "Interrupting" ||
    (temporarySession?.status === "Error" &&
      temporarySession.activeTurnId !== undefined) ||
    temporarySession?.status === "Recovery failed";
  const sendBlocked = submitBlocked || temporarySession?.open === false;
  const hasQueuedMessages = timelineItems.some(isQueuedTimelineMessage);
  const canRevertConversation = Boolean(
    isLiveOwner &&
    agent?.status === "Idle" &&
    !agent?.activeTurnId &&
    !blockingAction &&
    !hasQueuedMessages &&
    !revertVerificationPending &&
    !compactPending &&
    !ownerModelPending &&
    !projectClosePending,
  );

  return (
    <>
      <ContentHeader
        title={conversation.title}
        project={project}
        temporarySession={temporarySession}
        showBackButton={showBackButton}
        onBack={onBack}
        sampleOrigin={conversation.origin === "fixture" ? "fixture" : undefined}
        contextLabel={
          temporarySession
            ? getPresetLabel(
                temporarySession.presetKind,
                temporarySession.presetId,
              )
            : contextLabel
        }
        subtitle={subtitle}
        workingDirectory={workingDirectory}
        status={liveStatus ?? undefined}
        activeTurnStartedAt={activeTurnStartedAt}
        runtimeError={temporarySession?.runtimeError ?? agent?.runtimeError}
        formatPath={formatPath}
        actions={
          <>
            {temporarySession ? (
              <div className="content-header__model-control">
                <span
                  className="content-header__model-text"
                  aria-label={`Model: ${temporarySession.model}`}
                  title={`Model: ${temporarySession.model}`}
                >
                  {temporarySession.model}
                </span>
                <span
                  className="content-header__model-text"
                  aria-label={`Effort: ${temporarySession.effort ?? "Default"}`}
                  title={`Effort: ${temporarySession.effort ?? "Default"}`}
                >
                  {temporarySession.effort ?? "Default"}
                </span>
              </div>
            ) : isLiveOwner ? (
              <button
                type="button"
                className="icon-button"
                aria-label="Owner settings"
                title="Owner settings"
                onClick={onOpenOwnerSettings}
              >
                <Settings size={18} />
              </button>
            ) : null}
            {isLiveAgent ? (
              <button
                type="button"
                className="icon-button"
                aria-label="Compact context"
                title="Compact context"
                disabled={!canCompact}
                onClick={onCompactAgent}
              >
                <Minimize2 size={18} />
              </button>
            ) : null}
            {onInspectContext ? (
              <button
                type="button"
                className="icon-button"
                aria-label="Inspect Agent"
                title="Inspect Agent"
                onClick={onInspectContext}
              >
                <ScanSearch size={18} />
              </button>
            ) : null}
            {isLiveAgent ? (
              <button
                type="button"
                className="icon-button"
                aria-label={
                  agent?.kind === "worker" ? "Close Worker" : "Delete Owner"
                }
                title={
                  agent?.kind === "worker"
                    ? "Close Worker"
                    : "Delete Owner; retain worktree by default"
                }
                disabled={!canDelete}
                onClick={onOpenDeleteOwner}
              >
                <Trash2 size={18} />
              </button>
            ) : null}
            {canInterrupt ? (
              <button
                type="button"
                className="icon-button"
                aria-label="Interrupt agent"
                title="Interrupt agent"
                onClick={onInterruptAgent}
              >
                <Ban size={18} />
              </button>
            ) : null}
          </>
        }
      />

      <div className="content-body content-body--conversation">
        {project && agent?.kind === "owner" && ownerRequests.length > 0 ? (
          <div className="conversation-auxiliary">
            <OwnerQueue
              project={project}
              requests={ownerRequests}
              onSelectConversation={onSelectConversation}
            />
          </div>
        ) : null}
        <TimelineList
          key={conversation.id}
          conversationId={conversation.id}
          currentAgentKind={agent?.kind ?? "owner"}
          items={timelineItems}
          serverPagingEnabled={serverPagingEnabled}
          serverPage={serverPagingEnabled ? timelinePage : undefined}
          onRequestServerPage={onRequestTimelinePage}
          onRespondAction={onRespondAction}
          showWorkingIndicator={showWorkingIndicator}
          followLatestSendId={
            latestSend?.conversationId === conversation.id
              ? latestSend.messageId
              : undefined
          }
          actionDockEnabled={conversation.origin === "live"}
          approvalOverlay={agent?.kind === "worker"}
          approvalDiagnosticContext={
            project?.origin === "live" &&
            agent?.kind === "worker" &&
            agent.origin === "live"
              ? {
                  projectId: project.id,
                  agentId: agent.id,
                  conversationId: conversation.id,
                  activeTurnId: agent.activeTurnId,
                  agentStatus: agent.status,
                }
              : undefined
          }
          onRetryQueuedMessage={onRetryQueuedMessage}
          onRemoveQueuedMessage={onRemoveQueuedMessage}
          onSteerQueuedMessages={steerAllQueueMessages}
          sendActionsDisabled={compactPending ?? false}
          sendBlocked={sendBlocked}
          onRevertMessage={canRevertConversation ? onRevertMessage : undefined}
          activeTurnId={activeTurnId}
          asyncChoiceStates={asyncChoiceStates}
          onChangeAsyncChoiceAnswer={onChangeAsyncChoiceAnswer}
          onDraftAsyncChoiceAnswer={onDraftAsyncChoiceAnswer}
          onSubmitAsyncChoice={onSubmitAsyncChoice}
          onOpenImageReference={onOpenImageReference}
          onOpenDocumentReference={onOpenDocumentReference}
          onOpenMermaidDiagram={onOpenMermaidDiagram}
          formatPath={formatPath}
        />
        {projectClosePending ? (
          <p className="composer__notice" role="status">
            Project is closing; reopen it before continuing.
          </p>
        ) : null}
        <ConversationComposer
          key={"composer-" + conversation.id}
          conversation={conversation}
          activeTurnId={activeTurnId}
          appendableTurnId={
            temporarySession ? undefined : agent?.appendableTurnId
          }
          appendBlocked={Boolean(
            temporarySession ||
            projectClosePending ||
            revertVerificationPending ||
            compactPending ||
            blockingAction ||
            agent?.status === "Interrupting" ||
            agent?.status === "Recovery failed" ||
            (agent?.status === "Error" && agent.activeTurnId !== undefined),
          )}
          draftState={draftState}
          onDraftChange={onDraftChange}
          onClearDraftIfCurrent={onClearDraftIfCurrent}
          onSendMessage={onSendMessage}
          onSteerQueuedMessages={steerAllQueueMessages}
          onSteerAuthorMessages={onSteerQueuedMessages}
          queueTarget={queueTarget}
          queuedMessages={queuedMessages}
          onRetryQueuedMessage={onRetryQueuedMessage}
          onRemoveQueuedMessage={onRemoveQueuedMessage}
          sendActionsDisabled={compactPending ?? false}
          onOpenImageReference={onOpenImageReference}
          hasQueuedMessages={hasQueuedMessages}
          sendBlocked={sendBlocked}
          submitBlocked={submitBlocked}
          showWorkingIndicator={showWorkingIndicator}
          onAcceptedSend={(conversationId, messageId) =>
            setLatestSend({ conversationId, messageId })
          }
        />
      </div>
    </>
  );
}
