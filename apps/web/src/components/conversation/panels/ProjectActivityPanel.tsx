import { ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fetchDiagnostics } from "../../../coordinator";
import type { DiagnosticsRecord, Project } from "../../../domain";
import { Badge, type BadgeTone } from "../../Badge";

function activityOutcomeMeta(outcome: DiagnosticsRecord["outcome"]): {
  label: string;
  tone: BadgeTone;
} {
  switch (outcome) {
    case "succeeded":
      return { label: "Succeeded", tone: "sent" };
    case "blocked":
      return { label: "Blocked", tone: "queued" };
    case "awaiting_approval":
      return { label: "Awaiting approval", tone: "queued" };
    case "conflict":
      return { label: "Conflict", tone: "queued" };
    case "rejected":
      return { label: "Rejected", tone: "failed" };
    case "failed":
      return { label: "Failed", tone: "failed" };
    default:
      return { label: "Unknown outcome", tone: "status" };
  }
}

function projectActivityActor(
  record: DiagnosticsRecord,
  project?: Project,
): string {
  if (record.actorId && record.actorKind) {
    const agent = project?.agents.find((entry) => entry.id === record.actorId);
    return (
      (record.actorKind === "worker" ? "Worker" : "Owner") +
      " " +
      (agent?.name ?? record.actorId)
    );
  }
  return "Unknown Agent";
}

function projectActivityLocation(record: DiagnosticsRecord): string {
  if (record.operation !== "sync_owner_to_source") {
    return record.relativePath ?? "Unknown path";
  }
  return [record.sourceBranch, record.ownerBranch].filter(Boolean).join(" <- ");
}

export function ProjectActivityPanel({
  projectId,
  memoryRevision,
  project,
}: {
  projectId: string;
  memoryRevision?: number;
  project?: Project;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [records, setRecords] = useState<DiagnosticsRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const requestSequence = useRef(0);

  const load = async () => {
    const sequence = ++requestSequence.current;
    setLoading(true);
    setError(null);
    try {
      const response = await fetchDiagnostics({ projectId, limit: 100 });
      if (sequence !== requestSequence.current) {
        return;
      }
      setRecords(
        response.records.filter(
          (record) =>
            record.event === "mcp.memory.operation" ||
            record.event === "mcp.owner.sync",
        ),
      );
    } catch (loadError) {
      if (sequence === requestSequence.current) {
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Project Activity load failed",
        );
      }
    } finally {
      if (sequence === requestSequence.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (open) {
      void load();
    }
    // Project Activity is intentionally loaded only while expanded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoryRevision, open, project, projectId]);

  return (
    <section
      className="auxiliary-section project-activity-panel"
      aria-label="Project Activity"
    >
      <details
        open={open}
        onToggle={(event) => {
          const nextOpen = event.currentTarget.open;
          setOpen(nextOpen);
        }}
      >
        <summary className="auxiliary-section__summary">
          <span className="auxiliary-section__summary-main">
            <ChevronRight size={16} aria-hidden="true" />
            <strong>Project Activity</strong>
            {records.length > 0 ? (
              <span className="auxiliary-section__count">{records.length}</span>
            ) : null}
          </span>
          <span className="auxiliary-section__summary-status">
            {loading
              ? "Loading"
              : records.length > 0
                ? "Recorded"
                : "On demand"}
          </span>
        </summary>
        <div className="auxiliary-section__body project-activity-panel__body">
          <div className="project-activity-panel__toolbar">
            <span>Recorded OwnerFlow operations</span>
            <button
              type="button"
              className="icon-button"
              aria-label="Refresh Project Activity"
              title="Refresh Project Activity"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw size={16} />
            </button>
          </div>
          {error ? (
            <p className="project-activity-panel__error" role="alert">
              {error}
            </p>
          ) : null}
          {!loading && !error && records.length === 0 ? (
            <p className="project-activity-panel__empty">
              No recorded Memory operations.
            </p>
          ) : null}
          {records.length > 0 ? (
            <ol className="project-activity-list">
              {records.map((record, index) => {
                const outcome = activityOutcomeMeta(record.outcome);
                return (
                  <li
                    key={record.timestamp + record.event + String(index)}
                    className="project-activity-item"
                  >
                    <div className="project-activity-item__top">
                      <time>{record.timestamp}</time>
                      <Badge label={outcome.label} tone={outcome.tone} />
                    </div>
                    <strong>{record.operation ?? "Unknown operation"}</strong>
                    <p>
                      {projectActivityActor(record, project)}
                      {projectActivityLocation(record)
                        ? " · " + projectActivityLocation(record)
                        : ""}
                    </p>
                    {record.operation === "sync_owner_to_source" &&
                    (record.sourceHeadBefore !== undefined ||
                      record.sourceHeadAfter !== undefined ||
                      record.ownerHead !== undefined) ? (
                      <p>
                        Heads: {record.sourceHeadBefore ?? "none"} -&gt;{" "}
                        {record.sourceHeadAfter ?? "none"} · Owner{" "}
                        {record.ownerHead ?? "none"}
                      </p>
                    ) : null}
                    {record.memoryCommit ? (
                      <p>Memory commit: {record.memoryCommit}</p>
                    ) : null}
                    {record.changedPaths?.length ? (
                      <p>Changed: {record.changedPaths.join(", ")}</p>
                    ) : null}
                    {record.conflicts?.length ? (
                      <p>Conflicts: {record.conflicts.join(", ")}</p>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : null}
        </div>
      </details>
    </section>
  );
}
