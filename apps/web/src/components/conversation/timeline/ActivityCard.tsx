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
import { FileTypeIcon } from "../../fileDisplay";
import "./ActivityCard.css";

const ACTIVITY_DETAILS_CLICK_DELAY_MS = 500;

export function fileChangePaths(activity: ActivityItem): string[] {
  const paths = activity.paths?.filter(Boolean) ?? [];
  return paths.length > 0
    ? paths
    : activity.body?.trim()
      ? [activity.body]
      : [];
}

export function ModifiedFilePath({
  path,
  formatPath,
}: {
  path: string;
  formatPath?: FormatPath;
}) {
  return (
    <span className="timeline-file-path" title={path}>
      <FileTypeIcon path={path} size={14} />
      <span className="timeline-file-path__label">
        {formatPath?.(path) ?? path}
      </span>
    </span>
  );
}

function FileChangeDetail({ detail }: { detail: string }) {
  const lines = detail.split(/\r?\n/);

  return (
    <pre
      className="timeline-card__detail timeline-card__detail--diff"
      aria-label={detail}
    >
      {lines.map((line, index) => {
        const kind =
          line.startsWith("+") && !line.startsWith("+++ ")
            ? "addition"
            : line.startsWith("-") && !line.startsWith("--- ")
              ? "deletion"
              : "context";
        return (
          <span
            key={String(index)}
            className={`timeline-card__diff-line timeline-card__diff-line--${kind}`}
          >
            {line}
          </span>
        );
      })}
    </pre>
  );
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
    case "succeeded":
      return null;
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

type McpActivityDetailView = {
  input?: string;
  output?: string;
  content?: string;
  error?: string;
  isError?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function formatMcpValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  return JSON.stringify(value, null, 2) ?? String(value);
}

function isPlainMcpTextBlock(
  value: unknown,
): value is { type: "text"; text: string } {
  return (
    isRecord(value) &&
    value.type === "text" &&
    typeof value.text === "string" &&
    Object.keys(value).every((key) => key === "type" || key === "text")
  );
}

function areJsonValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => areJsonValuesEqual(value, right[index]))
    );
  }
  if (!isRecord(left) || !isRecord(right)) {
    return false;
  }

  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] && areJsonValuesEqual(left[key], right[key]),
    )
  );
}

function isDuplicateMcpTextContent(
  content: unknown[],
  structuredContent: unknown,
): boolean {
  if (content.length !== 1 || !isPlainMcpTextBlock(content[0])) {
    return false;
  }

  try {
    return areJsonValuesEqual(
      JSON.parse(content[0].text) as unknown,
      structuredContent,
    );
  } catch {
    return false;
  }
}

function formatMcpContent(content: unknown[]): string {
  if (content.length === 1 && isPlainMcpTextBlock(content[0])) {
    return content[0].text;
  }

  return formatMcpValue(content);
}

function formatMcpResult(result: unknown): {
  output: string;
  content?: string;
  isError: boolean;
} {
  if (!isRecord(result)) {
    return { output: formatMcpValue(result), isError: false };
  }

  const structuredContent = result.structuredContent;
  const hasStructuredContent =
    hasOwn(result, "structuredContent") && structuredContent != null;
  const content = Array.isArray(result.content) ? result.content : undefined;
  const isError = result.isError === true;

  if (hasStructuredContent) {
    return {
      output: formatMcpValue(structuredContent),
      isError,
      ...(content &&
      content.length > 0 &&
      !isDuplicateMcpTextContent(content, structuredContent)
        ? { content: formatMcpContent(content) }
        : {}),
    };
  }
  if (content) {
    return {
      output:
        content.length === 0
          ? formatMcpValue(result)
          : formatMcpContent(content),
      isError,
    };
  }

  return { output: formatMcpValue(result), isError };
}

function parseMcpActivityDetail(detail: string): McpActivityDetailView | null {
  let value: unknown;
  try {
    value = JSON.parse(detail) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(value)) {
    return null;
  }
  if (value.phase !== "request" && value.phase !== "result") {
    return null;
  }

  const hasInput = hasOwn(value, "request");
  const hasResult = hasOwn(value, "result");
  const hasError = value.error !== null && value.error !== undefined;
  if (!hasInput && !hasResult && !hasError) {
    return null;
  }

  const result = hasResult ? formatMcpResult(value.result) : undefined;
  return {
    ...(hasInput ? { input: formatMcpValue(value.request) } : {}),
    ...(result ? { output: result.output } : {}),
    ...(result?.content !== undefined ? { content: result.content } : {}),
    ...(result?.isError ? { isError: true } : {}),
    ...(hasError ? { error: formatMcpValue(value.error) } : {}),
  };
}

function McpDetailRow({
  label,
  value,
  role,
}: {
  label: string;
  value: string;
  role?: "alert";
}) {
  return (
    <div className="timeline-card__meta-row">
      <span className="timeline-card__meta-label">{label}</span>
      <pre className="timeline-card__detail" role={role}>
        {value}
      </pre>
    </div>
  );
}

function McpActivityDetails({ detail }: { detail: string }) {
  const parsed = parseMcpActivityDetail(detail);
  if (!parsed) {
    return <pre className="timeline-card__detail">{detail}</pre>;
  }

  return (
    <div className="timeline-card__meta-grid">
      {parsed.input !== undefined ? (
        <McpDetailRow label="Input" value={parsed.input} />
      ) : null}
      {parsed.output !== undefined ? (
        <McpDetailRow
          label={parsed.isError ? "Error output" : "Output"}
          value={parsed.output}
          role={parsed.isError ? "alert" : undefined}
        />
      ) : null}
      {parsed.content !== undefined ? (
        <McpDetailRow label="MCP content" value={parsed.content} />
      ) : null}
      {parsed.error !== undefined ? (
        <McpDetailRow label="Error" value={parsed.error} role="alert" />
      ) : null}
    </div>
  );
}

function ActivityDetails({
  activity,
  formatPath,
  showFilePaths = true,
}: {
  activity: ActivityItem;
  formatPath?: FormatPath;
  showFilePaths?: boolean;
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
      {showFilePaths &&
      activity.activityType === "fileChange" &&
      fileChangePaths(activity).length > 0 ? (
        <ul className="timeline-card__path-list">
          {fileChangePaths(activity).map((path, index) => (
            <li
              key={`${path}-${index}`}
              className="timeline-card__path"
              title={path}
              aria-label={path}
            >
              <ModifiedFilePath path={path} formatPath={formatPath} />
            </li>
          ))}
        </ul>
      ) : null}
      {detail ? (
        activity.activityType === "mcpTool" ? (
          <McpActivityDetails detail={detail} />
        ) : activity.activityType === "fileChange" ? (
          <FileChangeDetail detail={detail} />
        ) : (
          <pre className="timeline-card__detail">{detail}</pre>
        )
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

export function CommandActivityDisclosure({
  activity,
  formatPath,
}: {
  activity: ActivityItem;
  formatPath?: FormatPath;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const command = displayCommand(activity.body);

  useEffect(() => {
    setExpanded(false);
  }, [activity.id]);

  return (
    <div className="timeline-command-group__command-item">
      <button
        type="button"
        className="timeline-command-group__command"
        aria-label={command || "Command " + activity.id}
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded((current) => !current)}
      >
        <code title={command}>{command}</code>
        {expanded ? (
          <ChevronDown size={16} aria-hidden="true" />
        ) : (
          <ChevronRight size={16} aria-hidden="true" />
        )}
      </button>
      <div
        id={detailsId}
        className="timeline-command-group__command-details"
        hidden={!expanded}
      >
        {expanded ? (
          <>
            <pre className="timeline-activity-bubble__full-command">
              {command}
            </pre>
            <ActivityDetails activity={activity} formatPath={formatPath} />
          </>
        ) : null}
      </div>
    </div>
  );
}

function ExpandableActivityCard({
  activity,
  formatPath,
  showTitle = true,
  showFilePaths = true,
}: {
  activity: ActivityItem;
  formatPath?: FormatPath;
  showTitle?: boolean;
  showFilePaths?: boolean;
}) {
  const statusMeta = activityStatusMeta(activity.status);
  const isCommand = activity.activityType === "command";
  const commandLabel = statusMeta?.isRunning ? "Running" : "Ran";
  const title = isCommand ? commandLabel : activity.title;
  const paths =
    activity.activityType === "fileChange"
      ? fileChangePaths(activity)
      : !isCommand && activity.paths?.length
        ? activity.paths
        : undefined;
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
          {showTitle ? (
            <span className="timeline-activity-bubble__title">{title}</span>
          ) : null}
          {activity.activityType === "fileChange" && paths?.length ? (
            <code
              className="timeline-activity-bubble__preview timeline-activity-bubble__file-paths"
              title={fullPreview}
              aria-label={fullPreview}
            >
              {paths.map((path, index) => (
                <ModifiedFilePath
                  key={`${path}-${index}`}
                  path={path}
                  formatPath={formatPath}
                />
              ))}
            </code>
          ) : (
            <code
              className="timeline-activity-bubble__preview"
              title={fullPreview}
              aria-label={fullPreview}
            >
              {preview}
            </code>
          )}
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
              <ActivityDetails
                activity={activity}
                formatPath={formatPath}
                showFilePaths={showFilePaths}
              />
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
  showFilePaths = true,
}: {
  activity: ActivityItem;
  formatPath?: FormatPath;
  showFilePaths?: boolean;
}) {
  const badge = activityStatusMeta(activity.status);
  const [expanded, setExpanded] = useState(false);
  const collapsible = activity.activityType === "webSearch";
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
            <ActivityDetails
              activity={activity}
              formatPath={formatPath}
              showFilePaths={showFilePaths}
            />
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
  showTitle,
  showFilePaths,
}: {
  activity: ActivityItem;
  formatPath?: FormatPath;
  showTitle?: boolean;
  showFilePaths?: boolean;
}) {
  return activity.activityType === "command" ||
    activity.activityType === "fileChange" ||
    activity.activityType === "mcpTool" ? (
    <ExpandableActivityCard
      activity={activity}
      formatPath={formatPath}
      showTitle={showTitle}
      showFilePaths={showFilePaths}
    />
  ) : (
    <StandardActivityCard
      activity={activity}
      formatPath={formatPath}
      showFilePaths={showFilePaths}
    />
  );
}
