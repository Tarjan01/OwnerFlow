import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { ActivityItem } from "../../../domain";
import type { BadgeTone } from "../../Badge";
import { TimelineCardFrame } from "../TimelineCardFrame";

function activityStatusMeta(status?: string): {
  label: string;
  tone: BadgeTone;
} | null {
  if (!status) {
    return null;
  }

  switch (status.toLowerCase()) {
    case "running":
    case "in-progress":
    case "inprogress":
      return { label: "Running", tone: "status" };
    case "pending":
    case "queued":
      return { label: "Queued", tone: "queued" };
    case "completed":
    case "done":
    case "success":
      return { label: "Completed", tone: "sent" };
    case "succeeded":
      return { label: "Succeeded", tone: "sent" };
    case "blocked":
      return { label: "Blocked", tone: "queued" };
    case "awaiting_approval":
    case "awaiting approval":
      return { label: "Awaiting approval", tone: "queued" };
    case "conflict":
      return { label: "Conflict", tone: "failed" };
    case "rejected":
    case "declined":
      return { label: "Declined", tone: "failed" };
    case "cancelled":
    case "cancelled-by-user":
      return { label: "Cancelled", tone: "failed" };
    case "failed":
    case "error":
      return { label: "Failed", tone: "failed" };
    case "warning":
      return { label: "Warning", tone: "status" };
    default:
      return { label: status, tone: "status" };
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
    activity.activityType === "command" ||
    activity.activityType === "fileChange" ||
    activity.activityType === "mcpTool" ||
    activity.activityType === "webSearch"
  );
}

function renderActivitySummary(activity: ActivityItem): ReactNode {
  if (activity.activityType === "command" && activity.body) {
    return <code>{activity.body}</code>;
  }

  if (activity.activityType === "fileChange" && activity.paths?.length) {
    return activity.paths.join(", ");
  }

  return activity.body;
}

export function ActivityCard({ activity }: { activity: ActivityItem }) {
  const badge = activityStatusMeta(activity.status);
  const [expanded, setExpanded] = useState(false);
  const collapsible = isCollapsibleActivity(activity);
  const detailsId = useId();

  useEffect(() => {
    setExpanded(false);
  }, [activity.id]);

  const content = (
    <div className="timeline-card__content">
      {activity.activityType === "fileChange" && activity.paths?.length ? (
        <ul className="timeline-card__path-list">
          {activity.paths.map((path) => (
            <li key={path} className="timeline-card__path">
              {path}
            </li>
          ))}
        </ul>
      ) : null}
      {activity.detail ? (
        <pre className="timeline-card__detail">{activity.detail}</pre>
      ) : null}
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

  return (
    <TimelineCardFrame
      title={activity.title}
      summary={renderActivitySummary(activity)}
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
          {expanded ? content : null}
        </div>
      ) : (
        content
      )}
    </TimelineCardFrame>
  );
}
