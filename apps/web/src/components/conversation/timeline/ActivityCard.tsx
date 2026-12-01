import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import type { ActivityItem } from "../../../domain";
import { fetchActivityDetail } from "../../../coordinator";
import { displayCommand } from "../commandDisplay";
import { Badge, type BadgeTone } from "../../Badge";
import { TimelineCardFrame } from "../TimelineCardFrame";
import type { FormatPath } from "../../../displayPath";
import "./ActivityCard.css";

const ACTIVITY_DETAILS_CLICK_DELAY_MS = 500;

type ActivityStatusMeta = {
  label: string;
  tone: BadgeTone;
  isRunning: boolean;
};

function activityStatusMeta(status?: string): ActivityStatusMeta | null {
  if (!status) {
    return null;
  }

  const meta = (
    label: string,
    tone: BadgeTone,
    isRunning = false,
  ): ActivityStatusMeta => ({
    label,
    tone,
    isRunning,
  });

  switch (status.toLowerCase()) {
    case "running":
    case "in-progress":
    case "inprogress":
      return meta("Running", "status", true);
    case "pending":
    case "queued":
      return meta("Queued", "queued");
    case "completed":
    case "done":
    case "success":
      return meta("Completed", "sent");
    case "succeeded":
      return meta("Succeeded", "sent");
    case "blocked":
      return meta("Blocked", "queued");
    case "awaiting_approval":
    case "awaiting approval":
      return meta("Awaiting approval", "queued");
    case "conflict":
      return meta("Conflict", "failed");
    case "rejected":
    case "declined":
      return meta("Declined", "failed");
    case "cancelled":
    case "cancelled-by-user":
      return meta("Cancelled", "failed");
    case "failed":
    case "error":
      return meta("Failed", "failed");
    case "warning":
      return meta("Warning", "status");
    default:
      return meta(status, "status");
  }
}

function formatDuration(durationMs?: number | null): string | undefined {
  if (typeof durationMs !== "number") {
    return undefined;
  }

  if (durationMs < 1000) {
    return durationMs + "ms";
  }

  return (durationMs / 1000).toFixed(1) + "s";
}

function ActivityDetails({
  activity,
  formatPath,
}: {
  activity: ActivityItem;
  formatPath?: FormatPath;
}) {
  const [loaded, setLoaded] = useState<{
    url?: string;
    detail?: string;
    error?: string;
  }>({});
  const [attempt, setAttempt] = useState(0);
  const detailUrl = activity.detailUrl;
  useEffect(() => {
    if (!detailUrl) return;
    const controller = new AbortController();
    setLoaded({});
    void fetchActivityDetail(detailUrl, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted)
          setLoaded({ url: detailUrl, detail: result.detail });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setLoaded({
            url: detailUrl,
            error:
              error instanceof Error
                ? error.message
                : "Failed to load activity details",
          });
      },
    );
    return () => controller.abort();
  }, [detailUrl, attempt]);
  const detail = detailUrl
    ? loaded.url === detailUrl
      ? loaded.detail
      : undefined
    : activity.detail;
  return (
    <div className="timeline-card__content">
      {detailUrl && loaded.url !== detailUrl ? (
        <p role="status">Loading details…</p>
      ) : null}
      {detailUrl && loaded.url === detailUrl && loaded.error ? (
        <div role="alert">
          <p>{loaded.error}</p>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setAttempt((current) => current + 1);
            }}
          >
            Retry details
          </button>
        </div>
      ) : null}
      {activity.activityType === "fileChange" && activity.paths?.length ? (
        <ul className="timeline-card__path-list">
          {activity.paths.map((path) => (
            <li
              key={path}
              className="timeline-card__path"
              title={path}
              aria-label={path}
            >
              {formatPath?.(path) ?? path}
            </li>
          ))}
        </ul>
      ) : null}
      {detail ? <pre className="timeline-card__detail">{detail}</pre> : null}
      <div className="timeline-card__meta-grid">
        {activity.source ? (
          <div className="timeline-card__meta-row">
            <span className="timeline-card__meta-label">Source</span>
            <code className="timeline-card__meta-value">{activity.source}</code>
          </div>
        ) : null}
        {activity.activityType === "mcpTool" && activity.body ? (
          <div className="timeline-card__meta-row">
            <span className="timeline-card__meta-label">Tool</span>
            <span className="timeline-card__meta-value">{activity.body}</span>
          </div>
        ) : null}
        {activity.activityType === "webSearch" && activity.body ? (
          <div className="timeline-card__meta-row">
            <span className="timeline-card__meta-label">Query</span>
            <span className="timeline-card__meta-value">{activity.body}</span>
          </div>
        ) : null}
        {activity.cwd ? (
          <div className="timeline-card__meta-row">
            <span className="timeline-card__meta-label">Cwd</span>
            <code
              className="timeline-card__meta-value"
              title={activity.cwd}
              aria-label={activity.cwd}
            >
              {formatPath?.(activity.cwd) ?? activity.cwd}
            </code>
          </div>
        ) : null}
        {typeof activity.exitCode === "number" ? (
          <div className="timeline-card__meta-row">
            <span className="timeline-card__meta-label">Exit code</span>
            <span className="timeline-card__meta-value">
              {activity.exitCode}
            </span>
          </div>
        ) : null}
        {formatDuration(activity.durationMs) ? (
          <div className="timeline-card__meta-row">
            <span className="timeline-card__meta-label">Duration</span>
            <span className="timeline-card__meta-value">
              {formatDuration(activity.durationMs)}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ExpandableActivityCard({
  activity,
  formatPath,
}: {
  activity: ActivityItem;
  formatPath?: FormatPath;
}) {
  const statusMeta = activityStatusMeta(activity.status);
  const isCommand = activity.activityType === "command";
  const commandLabel = statusMeta?.isRunning ? "Running" : "Ran";
  const title = isCommand ? commandLabel : activity.title;
  const paths =
    !isCommand && activity.paths?.length ? activity.paths : undefined;
  const fullPreview =
    paths?.join(", ") ??
    (isCommand ? displayCommand(activity.body) : activity.body);
  const preview =
    paths && formatPath ? paths.map(formatPath).join(", ") : fullPreview;
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const pendingToggleRef = useRef<number | null>(null);
  const detailsRef = useRef<HTMLDivElement | null>(null);

  const clearPendingToggle = () => {
    if (pendingToggleRef.current !== null) {
      window.clearTimeout(pendingToggleRef.current);
      pendingToggleRef.current = null;
    }
  };

  const hasSelectionInDetails = () => {
    const details = detailsRef.current;
    const selection = window.getSelection();
    if (!details || !selection || selection.isCollapsed) {
      return false;
    }

    if (
      details.contains(selection.anchorNode) ||
      details.contains(selection.focusNode)
    ) {
      return true;
    }

    for (let index = 0; index < selection.rangeCount; index += 1) {
      if (selection.getRangeAt(index).intersectsNode(details)) {
        return true;
      }
    }

    return false;
  };

  useEffect(() => {
    clearPendingToggle();
    setExpanded(false);

    return clearPendingToggle;
  }, [activity.id, activity.activityType]);

  const toggle = () => {
    clearPendingToggle();
    setExpanded((current) => !current);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) {
      if (
        event.target instanceof Node &&
        detailsRef.current?.contains(event.target)
      ) {
        clearPendingToggle();
      }
      return;
    }

    if (!event.repeat && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      toggle();
    }
  };
  const handleFocusCapture = (event: FocusEvent<HTMLDivElement>) => {
    if (
      event.target instanceof Node &&
      detailsRef.current?.contains(event.target)
    ) {
      clearPendingToggle();
    }
  };
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const clickedDetails =
      event.target instanceof Node &&
      detailsRef.current?.contains(event.target);

    if (event.detail > 0 && hasSelectionInDetails()) {
      clearPendingToggle();
      return;
    }

    if (!expanded || !clickedDetails || event.detail === 0) {
      toggle();
      return;
    }

    if (event.detail > 1) {
      clearPendingToggle();
      return;
    }

    clearPendingToggle();
    pendingToggleRef.current = window.setTimeout(() => {
      pendingToggleRef.current = null;
      if (
        hasSelectionInDetails() ||
        (detailsRef.current?.contains(document.activeElement) ?? false)
      ) {
        return;
      }
      setExpanded(false);
    }, ACTIVITY_DETAILS_CLICK_DELAY_MS);
  };

  return (
    <article
      className="timeline-card timeline-card--activity timeline-card--expandable"
      aria-label={isCommand ? title + " command" : title}
    >
      <div
        className="timeline-activity-bubble"
        role="button"
        tabIndex={0}
        aria-label={
          title +
          (fullPreview ? " " + fullPreview : "") +
          (statusMeta ? ", " + statusMeta.label : "")
        }
        aria-expanded={expanded}
        aria-controls={detailsId}
        aria-describedby={expanded ? detailsId : undefined}
        onClick={handleClick}
        onFocusCapture={handleFocusCapture}
        onKeyDown={handleKeyDown}
        onPointerDownCapture={clearPendingToggle}
        onPointerCancelCapture={clearPendingToggle}
      >
        <div className="timeline-activity-bubble__summary">
          <span className="timeline-activity-bubble__title">{title}</span>
          <code
            className="timeline-activity-bubble__preview"
            title={fullPreview}
            aria-label={fullPreview}
          >
            {preview}
          </code>
          {statusMeta ? (
            <Badge label={statusMeta.label} tone={statusMeta.tone} />
          ) : null}
          {expanded ? (
            <ChevronUp size={16} aria-hidden="true" />
          ) : (
            <ChevronDown size={16} aria-hidden="true" />
          )}
        </div>
        <div ref={detailsRef} id={detailsId} hidden={!expanded}>
          {expanded ? (
            <>
              {isCommand ? (
                <pre className="timeline-activity-bubble__full-command">
                  {preview}
                </pre>
              ) : null}
              <ActivityDetails activity={activity} formatPath={formatPath} />
            </>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function StandardActivityCard({
  activity,
  formatPath,
}: {
  activity: ActivityItem;
  formatPath?: FormatPath;
}) {
  const badge = activityStatusMeta(activity.status);
  const [expanded, setExpanded] = useState(false);
  const collapsible =
    activity.activityType === "mcpTool" ||
    activity.activityType === "webSearch";
  const detailsId = useId();

  useEffect(() => {
    setExpanded(false);
  }, [activity.id]);

  return (
    <TimelineCardFrame
      title={activity.title}
      summary={collapsible ? activity.body : undefined}
      badge={badge ?? undefined}
      ariaLabel={activity.title}
      className={
        "timeline-card--activity timeline-card--" + activity.activityType
      }
      headerControl={
        collapsible ? (
          <button
            type="button"
            className="timeline-card__disclosure"
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            <span>{expanded ? "Hide details" : "Show details"}</span>
          </button>
        ) : undefined
      }
    >
      {activity.body && !collapsible ? (
        <div className="timeline-card__content">
          <p className="timeline-card__text">{activity.body}</p>
        </div>
      ) : null}
      {collapsible ? (
        <div id={detailsId} hidden={!expanded}>
          {expanded ? (
            <ActivityDetails activity={activity} formatPath={formatPath} />
          ) : null}
        </div>
      ) : (
        <ActivityDetails activity={activity} formatPath={formatPath} />
      )}
    </TimelineCardFrame>
  );
}

export function ActivityCard({
  activity,
  formatPath,
}: {
  activity: ActivityItem;
  formatPath?: FormatPath;
}) {
  return activity.activityType === "command" ||
    activity.activityType === "fileChange" ? (
    <ExpandableActivityCard activity={activity} formatPath={formatPath} />
  ) : (
    <StandardActivityCard activity={activity} formatPath={formatPath} />
  );
}
