import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  Message,
  TimelineActionItem,
  TimelineItem,
  WorkerApprovalRenderDiagnostic,
} from "../../../domain";
import { reportWorkerApprovalRender } from "../../../coordinator";
import { TimelineActionCard } from "../actions/TimelineActionCard";
import { CommandApprovalCard } from "../actions/CommandApprovalCard";
import type { CommandApprovalAction, RespondAction } from "../actions/types";
import { ActivityCard } from "./ActivityCard";
import { MessageCard, type MessageAction } from "./MessageCard";

export const TIMELINE_PAGE_SIZE = 256;
export const QUEUE_PAGE_SIZE = 32;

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
  sendActionsDisabled,
}: {
  item: TimelineItem;
  onRespondAction: RespondAction;
  onRetryQueuedMessage?: MessageAction;
  onRemoveQueuedMessage?: MessageAction;
  onSteerQueuedMessage?: MessageAction;
  sendActionsDisabled?: boolean;
}) {
  if (item.kind === "message" || item.kind === "event") {
    return (
      <MessageCard
        message={item}
        onRetryQueuedMessage={onRetryQueuedMessage}
        onRemoveQueuedMessage={onRemoveQueuedMessage}
        onSteerQueuedMessage={onSteerQueuedMessage}
        sendActionsDisabled={sendActionsDisabled}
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
  followLatestSendId,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  onSteerQueuedMessage,
  sendActionsDisabled = false,
  approvalOverlay,
  approvalDiagnosticContext,
}: {
  items: TimelineItem[];
  onRespondAction: RespondAction;
  showWorkingIndicator?: boolean;
  followLatestSendId?: string;
  onRetryQueuedMessage?: MessageAction;
  onRemoveQueuedMessage?: MessageAction;
  onSteerQueuedMessage?: MessageAction;
  sendActionsDisabled?: boolean;
  approvalOverlay?: boolean;
  approvalDiagnosticContext?: Pick<
    WorkerApprovalRenderDiagnostic,
    "projectId" | "agentId" | "conversationId" | "activeTurnId" | "agentStatus"
  >;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const approvalRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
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
  const [queuePageIndex, setQueuePageIndex] = useState(0);
  const overlayAction = approvalOverlay
    ? items.find(
        (item): item is CommandApprovalAction =>
          item.kind === "action" &&
          item.actionKind === "item/commandExecution/requestApproval" &&
          (item.status === "pending" || item.status === "responding"),
      )
    : undefined;
  const queuedItems = items.filter(
    (item): item is Message =>
      item.kind === "message" &&
      item.dispatchMode === "queue" &&
      item.deliveryStatus !== "sent",
  );
  const queuedItemIds = new Set(queuedItems.map((item) => item.id));
  const historyItems = items.filter(
    (item) =>
      !queuedItemIds.has(item.id) &&
      (!overlayAction || item.id !== overlayAction.id),
  );
  const pageCount = Math.max(
    1,
    Math.ceil(historyItems.length / TIMELINE_PAGE_SIZE),
  );
  const currentPageIndex = Math.min(pageIndex, pageCount - 1);
  const pageStart = Math.max(
    0,
    historyItems.length - (currentPageIndex + 1) * TIMELINE_PAGE_SIZE,
  );
  const pageEnd = historyItems.length - currentPageIndex * TIMELINE_PAGE_SIZE;
  const pagedItems = historyItems.slice(pageStart, pageEnd);
  const visibleItems = anchoredHistoryIds
    ? anchoredHistoryIds
        .map((id) => historyItems.find((item) => item.id === id))
        .filter((item): item is TimelineItem => item !== undefined)
    : pagedItems;
  const queuePageCount = Math.max(
    1,
    Math.ceil(queuedItems.length / QUEUE_PAGE_SIZE),
  );
  const currentQueuePageIndex = Math.min(queuePageIndex, queuePageCount - 1);
  const visibleQueuedItems = queuedItems.slice(
    currentQueuePageIndex * QUEUE_PAGE_SIZE,
    (currentQueuePageIndex + 1) * QUEUE_PAGE_SIZE,
  );

  useEffect(() => {
    if (pageIndex !== currentPageIndex) {
      setPageIndex(currentPageIndex);
    }
  }, [currentPageIndex, pageIndex]);

  useLayoutEffect(() => {
    const historyGrew = historyItems.length > previousHistoryLengthRef.current;
    const pageStayedPut = previousHistoryPageRef.current === currentPageIndex;
    if (
      historyGrew &&
      pageStayedPut &&
      currentPageIndex > 0 &&
      anchoredHistoryIds === null &&
      previousVisibleHistoryIdsRef.current.length > 0
    ) {
      setAnchoredHistoryIds(previousVisibleHistoryIdsRef.current);
    }
    previousHistoryLengthRef.current = historyItems.length;
    previousHistoryPageRef.current = currentPageIndex;
    previousVisibleHistoryIdsRef.current = visibleItems.map((item) => item.id);
  }, [anchoredHistoryIds, currentPageIndex, historyItems, visibleItems]);

  useEffect(() => {
    if (queuePageIndex !== currentQueuePageIndex) {
      setQueuePageIndex(currentQueuePageIndex);
    }
  }, [currentQueuePageIndex, queuePageIndex]);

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
      if (currentPageIndex !== 0) {
        return;
      }
    }

    if (previousPageRef.current !== currentPageIndex) {
      previousPageRef.current = currentPageIndex;
      stickToBottomRef.current = false;
      element.scrollTop = 0;
      return;
    }

    if (!stickToBottomRef.current || currentPageIndex !== 0) {
      return;
    }

    if (typeof element.scrollTo === "function") {
      element.scrollTo({ top: element.scrollHeight });
    } else {
      element.scrollTop = element.scrollHeight;
    }
  }, [currentPageIndex, followLatestSendId, items, showWorkingIndicator]);

  useLayoutEffect(() => {
    const context = approvalDiagnosticContext;
    if (context?.agentStatus !== "Action required") {
      reportedApprovalDiagnosticRef.current = null;
      return;
    }
    const overlay = approvalRef.current;
    const acceptButtons = overlay
      ? Array.from(overlay.querySelectorAll("button")).filter(
          (button) => button.textContent?.trim() === "Accept",
        )
      : [];
    const action = overlayAction;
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
      overlay: Boolean(overlay),
      visible,
      acceptButtonCount: acceptButtons.length,
    });
  }, [approvalDiagnosticContext, approvalOverlay, overlayAction]);

  const goToOlderPage = () => {
    setAnchoredHistoryIds(null);
    setPageIndex((current) => Math.min(current + 1, pageCount - 1));
  };
  const goToNewerPage = () => {
    setAnchoredHistoryIds(null);
    setPageIndex((current) => Math.max(current - 1, 0));
  };

  return (
    <>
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
        {pageCount > 1 ? (
          <nav className="timeline-pagination" aria-label="Conversation pages">
            <button
              type="button"
              className="icon-button timeline-pagination__button"
              aria-label="Older messages"
              title="Older messages"
              disabled={currentPageIndex >= pageCount - 1}
              onClick={goToOlderPage}
            >
              <ChevronUp size={16} aria-hidden="true" />
            </button>
            <span className="timeline-pagination__status">
              Page {currentPageIndex + 1} of {pageCount}
            </span>
            <button
              type="button"
              className="icon-button timeline-pagination__button"
              aria-label="Newer messages"
              title="Newer messages"
              disabled={currentPageIndex === 0}
              onClick={goToNewerPage}
            >
              <ChevronDown size={16} aria-hidden="true" />
            </button>
          </nav>
        ) : null}
        {visibleItems.map((item) => (
          <TimelineItemView
            key={item.id}
            item={item}
            onRespondAction={onRespondAction}
            onRetryQueuedMessage={onRetryQueuedMessage}
            onRemoveQueuedMessage={onRemoveQueuedMessage}
            onSteerQueuedMessage={onSteerQueuedMessage}
            sendActionsDisabled={sendActionsDisabled}
          />
        ))}
        {queuedItems.length > 0 ? (
          <section
            className="timeline-list__queue"
            aria-label="Queued messages"
            style={{
              position: "sticky",
              bottom: 0,
              zIndex: 2,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              padding: "8px 0 0",
              background: "var(--surface-muted)",
              maxHeight: "min(42vh, 360px)",
              ...(queuePageCount > 1
                ? {
                    height: "min(42vh, 360px)",
                    flex: "0 0 min(42vh, 360px)",
                  }
                : {}),
              overflowY: "auto",
            }}
          >
            {queuePageCount > 1 ? (
              <nav
                className="timeline-pagination"
                aria-label="Queued message pages"
              >
                <button
                  type="button"
                  className="icon-button timeline-pagination__button"
                  aria-label="Earlier queued messages"
                  title="Earlier queued messages"
                  disabled={currentQueuePageIndex === 0}
                  onClick={() =>
                    setQueuePageIndex((current) => Math.max(current - 1, 0))
                  }
                >
                  <ChevronUp size={16} aria-hidden="true" />
                </button>
                <span className="timeline-pagination__status">
                  Queue {currentQueuePageIndex + 1} of {queuePageCount}
                </span>
                <button
                  type="button"
                  className="icon-button timeline-pagination__button"
                  aria-label="Later queued messages"
                  title="Later queued messages"
                  disabled={currentQueuePageIndex >= queuePageCount - 1}
                  onClick={() =>
                    setQueuePageIndex((current) =>
                      Math.min(current + 1, queuePageCount - 1),
                    )
                  }
                >
                  <ChevronDown size={16} aria-hidden="true" />
                </button>
              </nav>
            ) : null}
            {visibleQueuedItems.map((item) => (
              <MessageCard
                key={item.id}
                message={item}
                presentation="queue"
                onRetryQueuedMessage={onRetryQueuedMessage}
                onRemoveQueuedMessage={onRemoveQueuedMessage}
                onSteerQueuedMessage={onSteerQueuedMessage}
                sendActionsDisabled={sendActionsDisabled}
              />
            ))}
          </section>
        ) : null}
        {showWorkingIndicator ? <TimelineWorkingIndicator /> : null}
      </div>
      {overlayAction ? (
        <div
          ref={approvalRef}
          className="conversation-dock conversation-dock--approval"
          aria-label="Command approval overlay"
        >
          <CommandApprovalCard
            action={overlayAction}
            onRespondAction={onRespondAction}
          />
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
