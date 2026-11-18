import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { ActivityItem } from "../../../domain";
import { fetchActivityDetail } from "../../../coordinator";
import { Badge, type BadgeTone } from "../../Badge";
import { TimelineCardFrame } from "../TimelineCardFrame";
import "./ActivityCard.css";

const COMMAND_WRAPPER_PREFIX = "/usr/bin/zsh -lc ";
const COMMAND_DETAILS_CLICK_DELAY_MS = 500;

function displayedCommand(command?: string): string {
  if (!command || !command.startsWith(COMMAND_WRAPPER_PREFIX)) {
    return command ?? "";
  }

  return command.slice(COMMAND_WRAPPER_PREFIX.length);
}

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

function isCollapsibleActivity(activity: ActivityItem): boolean {
  return (
    activity.activityType === "fileChange" ||
    activity.activityType === "mcpTool" ||
    activity.activityType === "webSearch"
  );
}

function renderActivitySummary(activity: ActivityItem): ReactNode {
  if (activity.activityType === "fileChange" && activity.paths?.length) {
    return activity.paths.join(", ");
  }

  return activity.body;
}

function ActivityDetails({ activity }: { activity: ActivityItem }) {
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
            <li key={path} className="timeline-card__path">
              {path}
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
            <code className="timeline-card__meta-value">{activity.cwd}</code>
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

function CommandActivityCard({ activity }: { activity: ActivityItem }) {
  const statusMeta = activityStatusMeta(activity.status);
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const pendingToggleRef = useRef<number | null>(null);
  const detailsRef = useRef<HTMLDivElement | null>(null);
  const command = displayedCommand(activity.body);
  const verb = statusMeta?.isRunning ? "Running" : "Ran";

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
  }, [activity.id]);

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
  const handlePointerDown = (_event: ReactPointerEvent<HTMLDivElement>) => {
    clearPendingToggle();
  };
  const handlePointerCancel = (_event: ReactPointerEvent<HTMLDivElement>) => {
    clearPendingToggle();
  };
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    const clickedDetails =
      target instanceof Element &&
      target.closest(".timeline-command-bubble__details") !== null;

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
    }, COMMAND_DETAILS_CLICK_DELAY_MS);
  };

  return (
    <article
      className="timeline-card timeline-card--activity timeline-card--command"
      aria-label={verb + " command"}
    >
      <div
        className={
          "timeline-command-bubble" +
          (expanded ? " timeline-command-bubble--expanded" : "")
        }
        role="button"
        tabIndex={0}
        aria-label={
          verb +
          (command ? " " + command : "") +
          (statusMeta ? ", " + statusMeta.label : "")
        }
        aria-expanded={expanded}
        aria-controls={detailsId}
        aria-describedby={expanded ? detailsId : undefined}
        onClick={handleClick}
        onFocusCapture={handleFocusCapture}
        onKeyDown={handleKeyDown}
        onPointerDownCapture={handlePointerDown}
        onPointerCancelCapture={handlePointerCancel}
      >
        <div className="timeline-command-bubble__summary">
          <span className="timeline-command-bubble__verb">{verb}</span>
          <code className="timeline-command-bubble__command">{command}</code>
          {statusMeta ? (
            <Badge label={statusMeta.label} tone={statusMeta.tone} />
          ) : null}
          {expanded ? (
            <ChevronUp size={16} aria-hidden="true" />
          ) : (
            <ChevronDown size={16} aria-hidden="true" />
          )}
        </div>
        <div
          ref={detailsRef}
          id={detailsId}
          className="timeline-command-bubble__details"
          hidden={!expanded}
        >
          {expanded ? (
            <>
              <pre className="timeline-command-bubble__full-command">
                {command}
              </pre>
              <ActivityDetails activity={activity} />
            </>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function StandardActivityCard({ activity }: { activity: ActivityItem }) {
  const badge = activityStatusMeta(activity.status);
  const [expanded, setExpanded] = useState(false);
  const collapsible = isCollapsibleActivity(activity);
  const detailsId = useId();

  useEffect(() => {
    setExpanded(false);
  }, [activity.id]);

  return (
    <TimelineCardFrame
      title={activity.title}
      summary={collapsible ? renderActivitySummary(activity) : undefined}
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
          {expanded ? <ActivityDetails activity={activity} /> : null}
        </div>
      ) : (
        <ActivityDetails activity={activity} />
      )}
    </TimelineCardFrame>
  );
}

export function ActivityCard({ activity }: { activity: ActivityItem }) {
  return activity.activityType === "command" ? (
    <CommandActivityCard activity={activity} />
  ) : (
    <StandardActivityCard activity={activity} />
  );
}
