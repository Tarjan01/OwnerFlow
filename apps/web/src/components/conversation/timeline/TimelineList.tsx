import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  parseCommandSegments,
  summarizeParsedCommands,
} from "@ownerflow/shared";
import type {
  ActivityItem,
  AsyncChoiceQuestion,
  TimelineActionItem,
  TimelineItem,
  Message,
  UserMessageInputKind,
  WorkerApprovalRenderDiagnostic,
} from "../../../domain";
import type { ProjectDocumentReference } from "../../../projectDocumentReference";
import type { FormatPath } from "../../../displayPath";
import {
  isPendingTimelineAction,
  isQueuedTimelineMessage,
  timelineHistoryItems,
  TIMELINE_PAGE_SIZE,
} from "../../../domain";
import type {
  AsyncChoiceQuestionViewState,
  TimelinePageViewState,
} from "../../contentPaneTypes";
import { isUnavailableApproval } from "../../../approvalTimeline";
import { reportWorkerApprovalRender } from "../../../coordinator";
import { TimelineActionCard } from "../actions/TimelineActionCard";
import type { CommandApprovalAction, RespondAction } from "../actions/types";
import { displayCommand } from "../commandDisplay";
import {
  ActivityCard,
  CommandActivityDisclosure,
  fileChangePaths,
  ModifiedFilePath,
} from "./ActivityCard";
import { AsyncChoiceCard } from "./AsyncChoiceCard";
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

type TimelineRenderEntry =
  | { kind: "item"; item: TimelineItem }
  | {
      kind: "commandGroup";
      id: string;
      activities: ActivityItem[];
      trailing: boolean;
    }
  | {
      kind: "fileChangeGroup";
      id: string;
      activities: ActivityItem[];
    };

function isCommandActivity(
  item: TimelineItem,
): item is ActivityItem & { activityType: "command" } {
  return item.kind === "activity" && item.activityType === "command";
}

function isFileChangeActivity(
  item: TimelineItem,
): item is ActivityItem & { activityType: "fileChange" } {
  return item.kind === "activity" && item.activityType === "fileChange";
}

function filePathsForApproval(
  item: TimelineItem,
  timelineItems: TimelineItem[],
): string[] | undefined {
  if (
    item.kind !== "action" ||
    item.actionKind !== "item/fileChange/requestApproval"
  ) {
    return undefined;
  }

  const fileChange = timelineItems.find(
    (candidate): candidate is ActivityItem =>
      candidate.kind === "activity" &&
      candidate.activityType === "fileChange" &&
      candidate.id === item.itemId,
  );
  if (!fileChange) {
    return undefined;
  }

  const paths = fileChange.paths?.filter(Boolean);
  return paths?.length
    ? paths
    : fileChange.body?.trim()
      ? [fileChange.body]
      : undefined;
}

function timelineRenderEntries(
  visibleItems: TimelineItem[],
  sourceItems: TimelineItem[],
): TimelineRenderEntry[] {
  const sourceIndexes = new Map(
    sourceItems.map((item, index) => [item.id, index]),
  );
  const entries: TimelineRenderEntry[] = [];

  for (let index = 0; index < visibleItems.length;) {
    const item = visibleItems[index];
    if (!item) {
      index += 1;
      continue;
    }
    if (isFileChangeActivity(item)) {
      const firstSourceIndex = sourceIndexes.get(item.id);
      const activities = [item];
      let lastSourceIndex = firstSourceIndex;
      let nextIndex = index + 1;
      while (nextIndex < visibleItems.length) {
        const next = visibleItems[nextIndex];
        const nextSourceIndex = next ? sourceIndexes.get(next.id) : undefined;
        if (
          !next ||
          !isFileChangeActivity(next) ||
          lastSourceIndex === undefined ||
          nextSourceIndex !== lastSourceIndex + 1
        ) {
          break;
        }
        activities.push(next);
        lastSourceIndex = nextSourceIndex;
        nextIndex += 1;
      }

      entries.push(
        activities.length > 1
          ? {
              kind: "fileChangeGroup",
              id: "file-change-group-" + item.id,
              activities,
            }
          : { kind: "item", item },
      );
      index = nextIndex;
      continue;
    }
    if (!isCommandActivity(item)) {
      entries.push({ kind: "item", item });
      index += 1;
      continue;
    }

    const firstSourceIndex = sourceIndexes.get(item.id);
    const activities = [item];
    let lastSourceIndex = firstSourceIndex;
    let nextIndex = index + 1;
    while (nextIndex < visibleItems.length) {
      const next = visibleItems[nextIndex];
      const nextSourceIndex = next ? sourceIndexes.get(next.id) : undefined;
      if (
        !next ||
        !isCommandActivity(next) ||
        lastSourceIndex === undefined ||
        nextSourceIndex !== lastSourceIndex + 1
      ) {
        break;
      }
      activities.push(next);
      lastSourceIndex = nextSourceIndex;
      nextIndex += 1;
    }

    let sourceRunEnd = firstSourceIndex;
    if (sourceRunEnd !== undefined) {
      while (
        sourceRunEnd + 1 < sourceItems.length &&
        isCommandActivity(sourceItems[sourceRunEnd + 1]!)
      ) {
        sourceRunEnd += 1;
      }
    }
    entries.push({
      kind: "commandGroup",
      id: "command-group-" + item.id,
      activities,
      trailing:
        sourceRunEnd !== undefined && sourceRunEnd === sourceItems.length - 1,
    });
    index = nextIndex;
  }

  return entries;
}

function TimelineCommandGroup({
  activities,
  trailing,
  formatPath,
}: {
  activities: ActivityItem[];
  trailing: boolean;
  formatPath?: FormatPath;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const title = trailing ? "Running commands" : "Ran commands";
  const parsedActivities = activities.map((activity) =>
    parseCommandSegments(activity.body ?? ""),
  );
  const commandCounts = summarizeParsedCommands(parsedActivities);
  const commandLinesByName = new Map<string, string>();
  for (const [index, parsed] of parsedActivities.entries()) {
    const rawCommand = activities[index]?.body ?? "";
    const commandLine =
      displayCommand(rawCommand).trim().split(/\r?\n/, 1)[0] ?? "";
    if (parsed.segmentationComplete) {
      for (const { name, text } of parsed.segments) {
        if (name) commandLinesByName.set(name, text);
      }
      if (parsed.fallbackName) {
        commandLinesByName.set(parsed.fallbackName, commandLine);
      }
    }
  }
  const countLabel = commandCounts
    .map(({ name, count }) => name + "*" + count)
    .join(", ");
  const readableFallbacks = activities.flatMap((activity, index) => {
    const parsed = parsedActivities[index];
    if (!parsed) return [];
    if (!parsed.segmentationComplete) {
      const command =
        displayCommand(activity.body).trim().split(/\r?\n/, 1)[0] ?? "";
      return command ? [command] : [];
    }
    if (parsed.segments.length > 0) {
      return parsed.segments.flatMap((segment) =>
        segment.name ? [] : [segment.text],
      );
    }
    const command = displayCommand(activity.body).trim();
    return command && !parsed.fallbackName ? [command] : [];
  });
  const accessibleSummary = [countLabel, ...readableFallbacks]
    .filter(Boolean)
    .join(", ");

  return (
    <article className="timeline-card timeline-card--activity timeline-card--expandable timeline-command-group">
      <button
        type="button"
        className="timeline-activity-bubble timeline-command-group__toggle"
        aria-label={title + (accessibleSummary ? ": " + accessibleSummary : "")}
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded((current) => !current)}
      >
        <span className="timeline-command-group__summary">
          <span className="timeline-activity-bubble__title">{title}</span>
          {commandCounts.length > 0 || readableFallbacks.length > 0 ? (
            <code className="timeline-command-group__counts">
              {commandCounts.map(({ name, count }) => (
                <span
                  key={name}
                  className={
                    "timeline-command-group__count" +
                    (count === 1
                      ? " timeline-command-group__count--single-command"
                      : "")
                  }
                >
                  {count === 1
                    ? (commandLinesByName.get(name) ?? name + "*1")
                    : name + "*" + count}
                </span>
              ))}
              {readableFallbacks.map((command, index) => (
                <span
                  key={command + "-" + index}
                  className="timeline-command-group__count timeline-command-group__count--command"
                >
                  {command}
                </span>
              ))}
            </code>
          ) : null}
        </span>
        {expanded ? (
          <ChevronUp size={16} aria-hidden="true" />
        ) : (
          <ChevronDown size={16} aria-hidden="true" />
        )}
      </button>
      <div
        id={detailsId}
        className="timeline-command-group__commands"
        hidden={!expanded}
      >
        {expanded
          ? activities.map((activity) => (
              <CommandActivityDisclosure
                key={activity.id}
                activity={activity}
                formatPath={formatPath}
              />
            ))
          : null}
      </div>
    </article>
  );
}

function TimelineFileChangeGroup({
  activities,
  formatPath,
}: {
  activities: ActivityItem[];
  formatPath?: FormatPath;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const pathCounts = new Map<string, number>();
  for (const activity of activities) {
    for (const path of fileChangePaths(activity)) {
      pathCounts.set(path, (pathCounts.get(path) ?? 0) + 1);
    }
  }
  const paths = Array.from(pathCounts, ([path, count]) => ({ path, count }));
  const accessibleSummary = paths
    .map(({ path, count }) => path + (count > 1 ? "*" + count : ""))
    .join(", ");

  return (
    <article className="timeline-card timeline-card--activity timeline-card--expandable timeline-file-change-group">
      <button
        type="button"
        className="timeline-file-change-group__toggle"
        aria-label={
          expanded
            ? "Collapse edited files group"
            : "Edited files" +
              (accessibleSummary ? ": " + accessibleSummary : "")
        }
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded((current) => !current)}
      >
        <span className="timeline-file-change-group__summary">
          <span className="timeline-activity-bubble__title">Edited files</span>
          {!expanded && paths.length > 0 ? (
            <span className="timeline-file-change-group__paths">
              {paths.map(({ path, count }) => (
                <ModifiedFilePath
                  key={path}
                  path={path}
                  count={count}
                  formatPath={formatPath}
                />
              ))}
            </span>
          ) : null}
        </span>
        {expanded ? (
          <ChevronUp size={16} aria-hidden="true" />
        ) : (
          <ChevronDown size={16} aria-hidden="true" />
        )}
      </button>
      <div
        id={detailsId}
        className="timeline-file-change-group__events"
        hidden={!expanded}
      >
        {expanded
          ? activities.map((activity) => (
              <ActivityCard
                key={activity.id}
                activity={activity}
                formatPath={formatPath}
                showTitle={false}
              />
            ))
          : null}
      </div>
    </article>
  );
}

function TimelineItemView({
  item,
  timelineItems,
  conversationId,
  currentAgentKind,
  onRespondAction,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  sendActionsDisabled,
  showWorkingIndicator,
  activeTurnId,
  asyncChoiceStates,
  onChangeAsyncChoiceAnswer,
  onDraftAsyncChoiceAnswer,
  hasQueuedMessages,
  onSteerQueuedMessages,
  sendBlocked,
  onSubmitAsyncChoice,
  onRevertMessage,
  onOpenImageReference,
  onOpenDocumentReference,
  onOpenMermaidDiagram,
  formatPath,
}: {
  item: TimelineItem;
  timelineItems: TimelineItem[];
  conversationId?: string;
  currentAgentKind: "owner" | "worker";
  onRespondAction: RespondAction;
  onRetryQueuedMessage?: MessageAction;
  onRemoveQueuedMessage?: MessageAction;
  sendActionsDisabled?: boolean;
  showWorkingIndicator?: boolean;
  activeTurnId?: string;
  asyncChoiceStates?: Record<string, AsyncChoiceQuestionViewState>;
  onChangeAsyncChoiceAnswer?: (questionId: string, answer: string) => void;
  onDraftAsyncChoiceAnswer?: (questionId: string, answer: string) => void;
  hasQueuedMessages?: boolean;
  onSteerQueuedMessages?: () => Promise<boolean | void> | boolean | void;
  sendBlocked?: boolean;
  onSubmitAsyncChoice?: (
    question: AsyncChoiceQuestion,
    answer: string,
    dispatchMode: "queue" | "steer",
    inputKind: UserMessageInputKind,
  ) => Promise<void>;
  onRevertMessage?: (message: Message) => Promise<void>;
  onOpenImageReference?: (source: string) => boolean;
  onOpenDocumentReference?: (reference: ProjectDocumentReference) => boolean;
  onOpenMermaidDiagram?: (source: string) => boolean;
  formatPath?: FormatPath;
}) {
  if (item.kind === "message" || item.kind === "event") {
    return (
      <>
        <MessageCard
          message={item}
          conversationId={conversationId}
          currentAgentKind={currentAgentKind}
          onRetryQueuedMessage={onRetryQueuedMessage}
          onRemoveQueuedMessage={onRemoveQueuedMessage}
          sendActionsDisabled={sendActionsDisabled}
          onRevertMessage={onRevertMessage}
          onOpenImageReference={onOpenImageReference}
          onOpenDocumentReference={onOpenDocumentReference}
          onOpenMermaidDiagram={onOpenMermaidDiagram}
          formatPath={formatPath}
        />
        {activeTurnId && item.turnId && item.turnId === activeTurnId
          ? item.asyncQuestions?.map((question) => {
              const state = asyncChoiceStates?.[question.id];
              if (state?.dismissed || !onSubmitAsyncChoice) {
                return null;
              }
              return (
                <AsyncChoiceCard
                  key={question.id}
                  question={question}
                  answer={state?.answer}
                  showWorkingIndicator={showWorkingIndicator === true}
                  error={state?.error}
                  hasQueuedMessages={hasQueuedMessages}
                  onSteerQueuedMessages={onSteerQueuedMessages}
                  sendBlocked={sendBlocked}
                  onAnswerChange={(answer) =>
                    onChangeAsyncChoiceAnswer?.(question.id, answer)
                  }
                  onAnswerDraftChange={(answer) =>
                    onDraftAsyncChoiceAnswer?.(question.id, answer)
                  }
                  onSubmit={(answer, dispatchMode) =>
                    onSubmitAsyncChoice(
                      question,
                      answer,
                      dispatchMode,
                      "codex-async-question-reply",
                    )
                  }
                />
              );
            })
          : null}
      </>
    );
  }

  if (item.kind === "activity") {
    if (item.activityType === "compaction") {
      return <ContextCompactionDivider />;
    }
    return <ActivityCard activity={item} formatPath={formatPath} />;
  }

  return (
    <TimelineActionCard
      action={item as TimelineActionItem}
      relatedFilePaths={filePathsForApproval(item, timelineItems)}
      onRespondAction={onRespondAction}
      formatPath={formatPath}
    />
  );
}

export function TimelineList({
  conversationId,
  currentAgentKind = "owner",
  items,
  onRespondAction,
  showWorkingIndicator,
  activeTurnId,
  followLatestSendId,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  onSteerQueuedMessages,
  sendActionsDisabled = false,
  asyncChoiceStates,
  onChangeAsyncChoiceAnswer,
  onDraftAsyncChoiceAnswer,
  onSubmitAsyncChoice,
  sendBlocked,
  onRevertMessage,
  actionDockEnabled = false,
  approvalOverlay,
  approvalDiagnosticContext,
  serverPagingEnabled = false,
  serverPage,
  onRequestServerPage,
  onOpenImageReference,
  onOpenDocumentReference,
  onOpenMermaidDiagram,
  formatPath,
}: {
  conversationId?: string;
  currentAgentKind?: "owner" | "worker";
  items: TimelineItem[];
  onRespondAction: RespondAction;
  showWorkingIndicator?: boolean;
  activeTurnId?: string;
  followLatestSendId?: string;
  onRetryQueuedMessage?: MessageAction;
  onRemoveQueuedMessage?: MessageAction;
  onSteerQueuedMessages?: () => Promise<boolean | void> | boolean | void;
  sendActionsDisabled?: boolean;
  sendBlocked?: boolean;
  asyncChoiceStates?: Record<string, AsyncChoiceQuestionViewState>;
  onChangeAsyncChoiceAnswer?: (questionId: string, answer: string) => void;
  onDraftAsyncChoiceAnswer?: (questionId: string, answer: string) => void;
  onSubmitAsyncChoice?: (
    question: AsyncChoiceQuestion,
    answer: string,
    dispatchMode: "queue" | "steer",
    inputKind: UserMessageInputKind,
  ) => Promise<void>;
  onRevertMessage?: (message: Message) => Promise<void>;
  actionDockEnabled?: boolean;
  approvalOverlay?: boolean;
  approvalDiagnosticContext?: Pick<
    WorkerApprovalRenderDiagnostic,
    "projectId" | "agentId" | "conversationId" | "activeTurnId" | "agentStatus"
  >;
  serverPagingEnabled?: boolean;
  serverPage?: TimelinePageViewState;
  onRequestServerPage?: (
    pageIndex: number,
    anchor?: { beforeItemId?: string; afterItemId?: string },
  ) => void;
  onOpenImageReference?: (source: string) => boolean;
  onOpenDocumentReference?: (reference: ProjectDocumentReference) => boolean;
  onOpenMermaidDiagram?: (source: string) => boolean;
  formatPath?: FormatPath;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const approvalRef = useRef<HTMLDivElement | null>(null);
  const commandApprovalRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const scrollProgressRef = useRef(1);
  const followedSendIdRef = useRef(followLatestSendId);
  const previousPageRef = useRef(0);
  const previousHistoryLengthRef = useRef(0);
  const previousHistoryPageRef = useRef(0);
  const previousVisibleHistoryIdsRef = useRef<string[]>([]);
  const reportedApprovalDiagnosticRef = useRef<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [anchoredHistoryIds, setAnchoredHistoryIds] = useState<string[] | null>(
    null,
  );
  const pendingActions = items.filter(
    (item): item is TimelineActionItem =>
      item.kind === "action" && isPendingTimelineAction(item),
  );
  const overlayActions = actionDockEnabled ? pendingActions : [];
  const overlayActionIds = new Set(overlayActions.map((item) => item.id));
  const localSendOverlayIds = new Set(serverPage?.localSendOverlayIds ?? []);
  const workerCommandAction = approvalOverlay
    ? overlayActions.find(
        (item): item is CommandApprovalAction =>
          item.actionKind === "item/commandExecution/requestApproval",
      )
    : undefined;
  const queuedItems = items.filter(
    (item) =>
      isQueuedTimelineMessage(item) && !localSendOverlayIds.has(item.id),
  );
  const queuedItemIds = new Set(queuedItems.map((item) => item.id));
  const pinnedActions = serverPagingEnabled
    ? items.filter(
        (item) =>
          isPendingTimelineAction(item) && !overlayActionIds.has(item.id),
      )
    : [];
  const historyItems = serverPagingEnabled
    ? [
        ...timelineHistoryItems(items).filter(
          (item) =>
            !isUnavailableApproval(item) && !localSendOverlayIds.has(item.id),
        ),
        ...items.filter((item) => localSendOverlayIds.has(item.id)),
      ]
    : items.filter(
        (item) => !queuedItemIds.has(item.id) && !overlayActionIds.has(item.id),
      );
  const localPageCount = Math.max(
    1,
    Math.ceil(historyItems.length / TIMELINE_PAGE_SIZE),
  );
  const serverPageCount = serverPage?.page?.pageCount ?? 1;
  const serverPageCountEstimate = serverPage?.page
    ? Math.ceil(
        Math.max(
          1,
          (serverPageCount === 1
            ? serverPage.page.items.length
            : (serverPageCount - 1) * TIMELINE_PAGE_SIZE + 1) +
            historyItems.length -
            serverPage.page.items.length,
        ) / TIMELINE_PAGE_SIZE,
      )
    : 1;
  const pageCount = serverPagingEnabled
    ? Math.max(serverPageCount, serverPageCountEstimate)
    : localPageCount;
  const currentPageIndex = Math.min(pageIndex, pageCount - 1);
  const selectedPageIndex = serverPagingEnabled
    ? Math.min(serverPage?.pageIndex ?? 0, pageCount - 1)
    : currentPageIndex;
  const navigationPageIndex = serverPagingEnabled
    ? selectedPageIndex
    : currentPageIndex;
  const pageStart = Math.max(
    0,
    historyItems.length - (currentPageIndex + 1) * TIMELINE_PAGE_SIZE,
  );
  const pageEnd = historyItems.length - currentPageIndex * TIMELINE_PAGE_SIZE;
  const pagedItems = historyItems.slice(pageStart, pageEnd);
  const serverVisibleHistoryItems = serverPage?.page
    ? serverPage.pageIndex === 0
      ? historyItems.slice(-TIMELINE_PAGE_SIZE)
      : serverPage.itemIds
          .map((id) => historyItems.find((item) => item.id === id))
          .filter((item): item is TimelineItem => item !== undefined)
    : [];
  const visibleHistoryIds = new Set(
    serverVisibleHistoryItems.map((item) => item.id),
  );
  const serverVisiblePinnedItems = serverPage?.page
    ? (serverPage.pinnedActionIds ?? [])
        .map((id) => historyItems.find((item) => item.id === id))
        .filter(
          (item): item is TimelineItem =>
            item !== undefined && !visibleHistoryIds.has(item.id),
        )
    : [];
  const visibleServerHistoryIds = new Set(
    serverVisibleHistoryItems.map((item) => item.id),
  );
  const localSendOverlayItems = historyItems.filter(
    (item) =>
      localSendOverlayIds.has(item.id) && !visibleServerHistoryIds.has(item.id),
  );
  const serverVisibleItems = [
    ...serverVisibleHistoryItems,
    ...localSendOverlayItems,
    ...serverVisiblePinnedItems,
    ...items.filter(isUnavailableApproval),
  ];
  const visibleItems = serverPagingEnabled
    ? serverVisibleItems
    : anchoredHistoryIds
      ? anchoredHistoryIds
          .map((id) => historyItems.find((item) => item.id === id))
          .filter((item): item is TimelineItem => item !== undefined)
      : pagedItems;

  useEffect(() => {
    if (!serverPagingEnabled && pageIndex !== currentPageIndex) {
      setPageIndex(currentPageIndex);
    }
  }, [currentPageIndex, pageIndex, serverPagingEnabled]);

  useEffect(() => {
    if (
      serverPagingEnabled &&
      !serverPage?.page &&
      !serverPage?.loading &&
      !serverPage?.error
    ) {
      onRequestServerPage?.(serverPage?.pageIndex ?? 0);
    }
  }, [
    onRequestServerPage,
    serverPage?.error,
    serverPage?.loading,
    serverPage?.page,
    serverPage?.pageIndex,
    serverPagingEnabled,
  ]);

  useLayoutEffect(() => {
    const historyGrew = historyItems.length > previousHistoryLengthRef.current;
    const pageStayedPut = previousHistoryPageRef.current === selectedPageIndex;
    if (
      !serverPagingEnabled &&
      historyGrew &&
      pageStayedPut &&
      currentPageIndex > 0 &&
      anchoredHistoryIds === null &&
      previousVisibleHistoryIdsRef.current.length > 0
    ) {
      setAnchoredHistoryIds(previousVisibleHistoryIdsRef.current);
    }
    previousHistoryLengthRef.current = historyItems.length;
    previousHistoryPageRef.current = selectedPageIndex;
    previousVisibleHistoryIdsRef.current = visibleItems.map((item) => item.id);
  }, [
    anchoredHistoryIds,
    currentPageIndex,
    historyItems,
    selectedPageIndex,
    serverPagingEnabled,
    visibleItems,
  ]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }

    if (
      followLatestSendId &&
      followedSendIdRef.current !== followLatestSendId
    ) {
      followedSendIdRef.current = followLatestSendId;
      previousPageRef.current = 0;
      stickToBottomRef.current = true;
      setAnchoredHistoryIds(null);
      setPageIndex(0);
      if (serverPagingEnabled && selectedPageIndex !== 0) {
        onRequestServerPage?.(0);
      }
      if (navigationPageIndex !== 0) {
        return;
      }
    }

    if (previousPageRef.current !== navigationPageIndex) {
      previousPageRef.current = navigationPageIndex;
      stickToBottomRef.current = false;
      scrollProgressRef.current = 0;
      element.scrollTop = 0;
      return;
    }

    if (!stickToBottomRef.current || navigationPageIndex !== 0) {
      return;
    }

    if (typeof element.scrollTo === "function") {
      element.scrollTo({ top: element.scrollHeight });
    } else {
      element.scrollTop = element.scrollHeight;
    }
    scrollProgressRef.current = 1;
  }, [
    followLatestSendId,
    items,
    navigationPageIndex,
    onRequestServerPage,
    serverPage?.page,
    selectedPageIndex,
    serverPagingEnabled,
    showWorkingIndicator,
  ]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (
      !element ||
      stickToBottomRef.current ||
      navigationPageIndex !== previousPageRef.current
    ) {
      return;
    }
    const maximumScrollTop = Math.max(
      0,
      element.scrollHeight - element.clientHeight,
    );
    element.scrollTop = maximumScrollTop * scrollProgressRef.current;
  }, [items, navigationPageIndex, serverPage?.page, showWorkingIndicator]);

  useLayoutEffect(() => {
    const context = approvalDiagnosticContext;
    if (context?.agentStatus !== "Action required") {
      reportedApprovalDiagnosticRef.current = null;
      return;
    }
    const overlay = approvalRef.current;
    const commandApproval = commandApprovalRef.current;
    const acceptButtons = commandApproval
      ? Array.from(commandApproval.querySelectorAll("button")).filter(
          (button) => button.textContent?.trim() === "Accept",
        )
      : [];
    const action = workerCommandAction;
    const reportKey =
      context.conversationId +
      "\u0000" +
      (context.activeTurnId ?? "") +
      "\u0000" +
      (action?.id ?? "missing") +
      "\u0000" +
      String(approvalOverlay === true);
    if (reportedApprovalDiagnosticRef.current === reportKey) {
      return;
    }
    reportedApprovalDiagnosticRef.current = reportKey;

    const containerRect = overlay?.getBoundingClientRect();
    const acceptRect = acceptButtons[0]?.getBoundingClientRect();
    const visible = Boolean(
      overlay &&
      containerRect &&
      acceptRect &&
      acceptRect.width > 0 &&
      acceptRect.height > 0 &&
      acceptRect.bottom > Math.max(containerRect.top, 0) &&
      acceptRect.top < Math.min(containerRect.bottom, window.innerHeight),
    );
    void reportWorkerApprovalRender({
      ...context,
      ...(action ? { actionId: action.id, actionStatus: action.status } : {}),
      overlay: Boolean(commandApproval),
      visible,
      acceptButtonCount: acceptButtons.length,
    });
  }, [approvalDiagnosticContext, approvalOverlay, workerCommandAction]);

  const goToOlderPage = () => {
    if (serverPagingEnabled) {
      const oldestItem = serverVisibleHistoryItems[0];
      onRequestServerPage?.(
        selectedPageIndex + 1,
        oldestItem ? { beforeItemId: oldestItem.id } : undefined,
      );
      return;
    }
    setAnchoredHistoryIds(null);
    setPageIndex((current) => Math.min(current + 1, pageCount - 1));
  };
  const goToNewerPage = () => {
    if (serverPagingEnabled) {
      const newestItem = serverVisibleHistoryItems.at(-1);
      onRequestServerPage?.(
        selectedPageIndex - 1,
        newestItem ? { afterItemId: newestItem.id } : undefined,
      );
      return;
    }
    setAnchoredHistoryIds(null);
    setPageIndex((current) => Math.max(current - 1, 0));
  };

  const retryServerPage = () => {
    if (!serverPagingEnabled || !serverPage?.error) {
      return;
    }
    onRequestServerPage?.(
      serverPage.requestedPage ?? selectedPageIndex,
      serverPage.requestedAnchor,
    );
  };

  const renderTimelineItem = (item: TimelineItem) => (
    <TimelineItemView
      key={item.id}
      item={item}
      timelineItems={items}
      conversationId={conversationId}
      currentAgentKind={currentAgentKind}
      onRespondAction={onRespondAction}
      onRetryQueuedMessage={onRetryQueuedMessage}
      onRemoveQueuedMessage={onRemoveQueuedMessage}
      sendActionsDisabled={sendActionsDisabled}
      showWorkingIndicator={showWorkingIndicator}
      activeTurnId={activeTurnId}
      asyncChoiceStates={asyncChoiceStates}
      onChangeAsyncChoiceAnswer={onChangeAsyncChoiceAnswer}
      onDraftAsyncChoiceAnswer={onDraftAsyncChoiceAnswer}
      hasQueuedMessages={queuedItems.length > 0}
      onSteerQueuedMessages={onSteerQueuedMessages}
      sendBlocked={sendBlocked}
      onSubmitAsyncChoice={onSubmitAsyncChoice}
      onRevertMessage={onRevertMessage}
      onOpenImageReference={onOpenImageReference}
      onOpenDocumentReference={onOpenDocumentReference}
      onOpenMermaidDiagram={onOpenMermaidDiagram}
      formatPath={formatPath}
    />
  );
  const renderEntries = timelineRenderEntries(visibleItems, items);

  return (
    <>
      <div
        ref={containerRef}
        className="timeline-list"
        aria-label="Conversation timeline"
        onScroll={(event) => {
          const element = event.currentTarget;
          const maximumScrollTop = Math.max(
            0,
            element.scrollHeight - element.clientHeight,
          );
          const distanceFromBottom = maximumScrollTop - element.scrollTop;
          stickToBottomRef.current = distanceFromBottom < 48;
          scrollProgressRef.current =
            maximumScrollTop === 0 ? 1 : element.scrollTop / maximumScrollTop;
        }}
      >
        {serverPagingEnabled && !serverPage?.page ? (
          <p className="timeline-pagination__status" role="status">
            {serverPage?.loading ? "Loading conversation..." : ""}
          </p>
        ) : null}
        {pageCount > 1 ? (
          <nav className="timeline-pagination" aria-label="Conversation pages">
            <button
              type="button"
              className="icon-button timeline-pagination__button"
              aria-label="Older messages"
              title="Older messages"
              disabled={
                serverPagingEnabled
                  ? selectedPageIndex >= pageCount - 1 ||
                    serverPage?.loading === true
                  : currentPageIndex >= pageCount - 1
              }
              onClick={goToOlderPage}
            >
              <ChevronUp size={16} aria-hidden="true" />
            </button>
            <span className="timeline-pagination__status">
              Page {selectedPageIndex + 1} of {pageCount}
            </span>
            <button
              type="button"
              className="icon-button timeline-pagination__button"
              aria-label="Newer messages"
              title="Newer messages"
              disabled={
                serverPagingEnabled
                  ? selectedPageIndex === 0 || serverPage?.loading === true
                  : currentPageIndex === 0
              }
              onClick={goToNewerPage}
            >
              <ChevronDown size={16} aria-hidden="true" />
            </button>
          </nav>
        ) : null}
        {serverPagingEnabled && serverPage?.loading ? (
          <p className="timeline-pagination__status" role="status">
            Loading conversation page...
          </p>
        ) : null}
        {serverPagingEnabled && serverPage?.error ? (
          <div className="timeline-page-error" role="alert">
            <span>{serverPage.error}</span>
            <button
              type="button"
              className="text-button"
              onClick={retryServerPage}
            >
              Retry
            </button>
          </div>
        ) : null}
        {pinnedActions.map((item) => (
          <TimelineItemView
            key={item.id}
            item={item}
            timelineItems={items}
            conversationId={conversationId}
            currentAgentKind={currentAgentKind}
            onRespondAction={onRespondAction}
            onRetryQueuedMessage={onRetryQueuedMessage}
            onRemoveQueuedMessage={onRemoveQueuedMessage}
            sendActionsDisabled={sendActionsDisabled}
            showWorkingIndicator={showWorkingIndicator}
            activeTurnId={activeTurnId}
            asyncChoiceStates={asyncChoiceStates}
            onChangeAsyncChoiceAnswer={onChangeAsyncChoiceAnswer}
            onDraftAsyncChoiceAnswer={onDraftAsyncChoiceAnswer}
            onSubmitAsyncChoice={onSubmitAsyncChoice}
            onRevertMessage={onRevertMessage}
            onOpenImageReference={onOpenImageReference}
            onOpenDocumentReference={onOpenDocumentReference}
            onOpenMermaidDiagram={onOpenMermaidDiagram}
            formatPath={formatPath}
          />
        ))}
        {renderEntries.map((entry) =>
          entry.kind === "commandGroup" ? (
            <TimelineCommandGroup
              key={entry.id}
              activities={entry.activities}
              trailing={entry.trailing}
              formatPath={formatPath}
            />
          ) : entry.kind === "fileChangeGroup" ? (
            <TimelineFileChangeGroup
              key={entry.id}
              activities={entry.activities}
              formatPath={formatPath}
            />
          ) : (
            renderTimelineItem(entry.item)
          ),
        )}
        {showWorkingIndicator ? <TimelineWorkingIndicator /> : null}
      </div>
      {overlayActions.length > 0 ? (
        <div
          ref={approvalRef}
          className="conversation-dock conversation-dock--approval"
          role="region"
          aria-label="Pending conversation actions"
        >
          {overlayActions.map((action) => (
            <div
              key={action.id}
              ref={
                action.id === workerCommandAction?.id
                  ? commandApprovalRef
                  : undefined
              }
            >
              <TimelineActionCard
                action={action}
                relatedFilePaths={filePathsForApproval(action, items)}
                onRespondAction={onRespondAction}
                formatPath={formatPath}
              />
            </div>
          ))}
        </div>
      ) : null}
    </>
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
