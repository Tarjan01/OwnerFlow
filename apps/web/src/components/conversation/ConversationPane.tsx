import { Ban, Minimize2, Plus, ScanSearch, Send, Trash2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createClientId } from "../../clientIds";
import { getPresetLabel } from "../../agentCatalog";
import {
  getEffortSelectOptions,
  getModelSelectOptions,
  resolveEffortSelection,
  resolveModelSelection,
} from "../../modelCatalog";
import type {
  Agent,
  Conversation,
  ConversationTokenUsageSample,
  ModelCatalogState,
  Project,
  TemporarySession,
  Worker,
} from "../../domain";
import { isQueuedTimelineMessage, MESSAGE_IMAGE_MAX_BYTES } from "../../domain";
import { getOwnerRequestsForOwner, getWorkerAttention } from "../../selectors";
import { Badge, type BadgeTone } from "../Badge";
import { ContentHeader } from "../ContentHeader";
import { IconTextButton } from "../IconTextButton";
import type {
  ComposerImageAttachment,
  ContentPaneProps,
  ConversationImageDraft,
} from "../contentPaneTypes";
import { AuxiliarySection } from "./panels/AuxiliarySection";
import { OwnerQueue } from "./panels/OwnerQueue";
import { timelineItemsForConversation } from "./timeline/selector";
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
    case "Completed":
      return { label: "Completed", tone: "sent" };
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
}: {
  sample?: ConversationTokenUsageSample;
}) {
  const lastInputTokens = sample?.tokenUsage.last.inputTokens;
  const modelContextWindow = sample?.tokenUsage.modelContextWindow;
  const available =
    sample !== undefined &&
    sample.freshness !== "stale" &&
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
    sample?.freshness === "stale"
      ? "Last stale sample: " +
        formatTokenCount(sample.tokenUsage.last.inputTokens) +
        " / " +
        (sample.tokenUsage.modelContextWindow === null
          ? "unknown"
          : formatTokenCount(sample.tokenUsage.modelContextWindow)) +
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
  draftState,
  onDraftChange,
  onClearDraftIfCurrent,
  onSendMessage,
  onSteerQueuedMessages,
  hasQueuedMessages,
  sendBlocked,
  submitBlocked,
  showWorkingIndicator,
  onAcceptedSend,
}: {
  conversation: Conversation;
  draftState?: ContentPaneProps["draftState"];
  onDraftChange?: ContentPaneProps["onDraftChange"];
  onClearDraftIfCurrent?: ContentPaneProps["onClearDraftIfCurrent"];
  onSendMessage: ContentPaneProps["onSendMessage"];
  onSteerQueuedMessages: ContentPaneProps["onSteerQueuedMessages"];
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

  const createDraftSubmission = (dispatchMode: "queue" | "steer") => {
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
      // Keep the draft and client id so the same delivery can be retried.
    }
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
      <TokenUsageMeter sample={conversation.latestTokenUsage} />
      <textarea
        ref={textareaRef}
        id="message-draft"
        className="composer__input"
        aria-label="Message"
        value={draft}
        rows={4}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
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
          {showWorkingIndicator ? (
            <>
              <button
                type="submit"
                name="dispatchMode"
                value="queue"
                className="command-button command-button--primary"
                disabled={sendBlocked || steerAllPending || !draft.trim()}
              >
                Queue
              </button>
              <button
                type="submit"
                name="dispatchMode"
                value="steer"
                className="command-button"
                disabled={sendBlocked || steerAllPending || !draft.trim()}
              >
                Steer
              </button>
              <button
                type="button"
                className="command-button"
                disabled={
                  sendBlocked ||
                  steerAllPending ||
                  !hasQueuedMessages ||
                  !onSteerQueuedMessages
                }
                aria-busy={steerAllPending}
                onClick={() => {
                  void steerAllQueuedMessages();
                }}
              >
                Steer All
              </button>
            </>
          ) : (
            <IconTextButton
              type="submit"
              name="dispatchMode"
              value="queue"
              className="command-button command-button--primary"
              disabled={sendBlocked || steerAllPending || !draft.trim()}
              icon={<Send size={16} />}
            >
              Send
            </IconTextButton>
          )}
        </div>
      </div>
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
  onSubmitAsyncChoice,
  onRevertMessage,
  revertVerificationPending = false,
  onOpenDeleteOwner,
  deleteOwnerPending,
  projectClosePending,
  onCompactAgent,
  compactPending,
  ownerModelPending,
  onChangeOwnerModel,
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
}: {
  project?: Project;
  temporarySession?: TemporarySession;
  conversation: Conversation;
  agent?: Agent;
  modelCatalog?: ModelCatalogState;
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
  onSubmitAsyncChoice?: ContentPaneProps["onSubmitAsyncChoice"];
  onRevertMessage?: ContentPaneProps["onRevertMessage"];
  revertVerificationPending?: ContentPaneProps["revertVerificationPending"];
  onOpenDeleteOwner: () => void;
  deleteOwnerPending?: boolean;
  projectClosePending?: boolean;
  onCompactAgent: () => void;
  compactPending?: boolean;
  ownerModelPending?: boolean;
  onChangeOwnerModel: ContentPaneProps["onChangeOwnerModel"];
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
}) {
  const [latestSend, setLatestSend] = useState<{
    conversationId: string;
    messageId: string;
  }>();

  const timelineItems = timelineItemsForConversation(conversation);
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
  const ownerModelControlId = useId();
  const ownerEffortControlId = useId();
  const ownerModelSelection =
    agent?.kind === "owner"
      ? resolveModelSelection(modelCatalog, agent.model)
      : undefined;
  const ownerModelOptions =
    agent?.kind === "owner"
      ? getModelSelectOptions(modelCatalog, agent.model)
      : [];
  const ownerEffortSelection =
    agent?.kind === "owner"
      ? resolveEffortSelection(modelCatalog, agent.model, agent.effort)
      : undefined;
  const ownerEffortOptions =
    agent?.kind === "owner"
      ? getEffortSelectOptions(modelCatalog, agent.model, agent.effort)
      : [];
  const ownerHasNoActiveTurn =
    isLiveOwner &&
    (agent.status === "Idle" || agent.status === "Interrupted") &&
    !agent.activeTurnId;
  const agentCanCompact =
    isLiveAgent &&
    (agent?.status === "Idle" || agent?.status === "Interrupted") &&
    !agent?.activeTurnId;
  const canChangeModel =
    ownerHasNoActiveTurn &&
    !blockingAction &&
    !compactPending &&
    !ownerModelPending &&
    !projectClosePending &&
    modelCatalog?.status === "ready";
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
      : agent
        ? agent.kind === "worker"
          ? "Workspace: " + (workerRecord?.workspaceAccess ?? "workspace-write")
          : undefined
        : undefined;
  const contextLabel =
    agent && agent.kind === "owner"
      ? getPresetLabel("owner", agent.presetId)
      : agent && agent.kind === "worker"
        ? getPresetLabel("worker", agent.presetId)
        : undefined;
  const ownerRequests =
    agent && agent.kind === "owner"
      ? getOwnerRequestsForOwner(project as Project, agent.id)
      : [];
  const workerAttention =
    project && agent?.kind === "owner"
      ? project.agents.flatMap((worker) => {
          const attention = getWorkerAttention(project, worker);
          return attention
            ? [
                {
                  worker,
                  attention,
                  conversation: project.conversations.find(
                    (entry) => entry.id === worker.conversationId,
                  ),
                },
              ]
            : [];
        })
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
            ) : isLiveOwner && ownerModelSelection && ownerEffortSelection ? (
              <div className="content-header__model-control">
                <div className="content-header__model-fields">
                  <div className="content-header__model-field">
                    {ownerModelOptions.length > 0 ? (
                      <select
                        id={ownerModelControlId}
                        className="text-field content-header__model-select"
                        aria-label="Model"
                        title={`Model: ${ownerModelSelection.label}`}
                        value={ownerModelSelection.value}
                        disabled={!canChangeModel}
                        onChange={(event) => {
                          if (
                            event.target.value === ownerModelSelection.value
                          ) {
                            return;
                          }
                          void onChangeOwnerModel(
                            event.target.value,
                            ownerEffortSelection.value,
                          );
                        }}
                      >
                        {ownerModelOptions.map((option) => (
                          <option
                            key={option.value}
                            value={option.value}
                            disabled={option.disabled}
                          >
                            {option.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span
                        className="content-header__model-text"
                        aria-label={`Model: ${modelCatalog?.status === "loading" ? "Loading models..." : modelCatalog?.status === "error" ? (modelCatalog.error ?? "Model catalog unavailable") : "No models available"}`}
                        title="Model catalog status"
                        data-status={modelCatalog?.status ?? "loading"}
                      >
                        {modelCatalog?.status === "loading"
                          ? "Loading models..."
                          : modelCatalog?.status === "error"
                            ? (modelCatalog.error ??
                              "Model catalog unavailable")
                            : "No models available"}
                      </span>
                    )}
                  </div>
                  <div className="content-header__model-field">
                    {ownerEffortOptions.length > 0 ? (
                      <select
                        id={ownerEffortControlId}
                        className="text-field content-header__model-select"
                        aria-label="Effort"
                        title={`Effort: ${ownerEffortSelection.label}`}
                        value={ownerEffortSelection.value}
                        disabled={!canChangeModel}
                        onChange={(event) => {
                          if (
                            event.target.value === ownerEffortSelection.value
                          ) {
                            return;
                          }
                          void onChangeOwnerModel(
                            ownerModelSelection.value,
                            event.target.value,
                          );
                        }}
                      >
                        {ownerEffortOptions.map((option) => (
                          <option
                            key={option.value}
                            value={option.value}
                            disabled={option.disabled}
                          >
                            {option.label}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                </div>
                {ownerModelPending ? (
                  <span className="content-header__model-badge">
                    <Badge label="Saving" tone="queued" />
                  </span>
                ) : null}
              </div>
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
        <div className="conversation-auxiliary">
          {project && agent && agent.kind === "owner" ? (
            <OwnerQueue
              project={project}
              requests={ownerRequests}
              onSelectConversation={onSelectConversation}
            />
          ) : null}
          {project && workerAttention.length > 0 ? (
            <AuxiliarySection
              title="Worker attention"
              ariaLabel="Worker attention"
              count={workerAttention.length}
              className="worker-attention-panel"
            >
              <ul className="worker-attention-list">
                {workerAttention.map(({ worker, conversation, attention }) => (
                  <li key={worker.id} className="worker-attention-item">
                    <div className="worker-attention-item__summary">
                      <strong>{worker.name}</strong>
                      <Badge
                        label={attention.label}
                        tone={attention.level === "error" ? "failed" : "queued"}
                      />
                    </div>
                    {worker.runtimeError ? (
                      <p className="worker-attention-item__detail">
                        {worker.runtimeError}
                      </p>
                    ) : null}
                    {conversation && onSelectConversation ? (
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => onSelectConversation(conversation.id)}
                      >
                        Open Worker conversation
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </AuxiliarySection>
          ) : null}
        </div>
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
          onSteerQueuedMessages={onSteerQueuedMessages}
          sendActionsDisabled={compactPending}
          onRevertMessage={canRevertConversation ? onRevertMessage : undefined}
          activeTurnId={activeTurnId}
          asyncChoiceStates={asyncChoiceStates}
          onChangeAsyncChoiceAnswer={onChangeAsyncChoiceAnswer}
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
          draftState={draftState}
          onDraftChange={onDraftChange}
          onClearDraftIfCurrent={onClearDraftIfCurrent}
          onSendMessage={onSendMessage}
          onSteerQueuedMessages={onSteerQueuedMessages}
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
