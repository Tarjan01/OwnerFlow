import { useEffect, useId, useState } from "react";
import type { Agent, GitCheckoutStatus, Project } from "../../../domain";
import { Badge } from "../../Badge";
import { AuxiliarySection } from "./AuxiliarySection";
import type { FormatPath } from "../../../displayPath";

function GitCheckoutStatusBlock({
  label,
  status,
  formatPath,
}: {
  label: string;
  status?: GitCheckoutStatus;
  formatPath?: FormatPath;
}) {
  const [showChangedPaths, setShowChangedPaths] = useState(false);
  const changedPathsId = useId();

  useEffect(() => {
    setShowChangedPaths(false);
  }, [status?.path, status?.branch, status?.currentHead, status?.clean]);

  if (!status) {
    return null;
  }

  if (status.availability !== "available") {
    return (
      <div className="git-status-panel__checkout">
        <div className="git-status-panel__checkout-header">
          <strong>{label}</strong>
          <Badge label={status.availability} tone="failed" />
        </div>
        <p className="git-status-panel__message">
          {label}{" "}
          {status.availability === "missing"
            ? "is missing."
            : "is unavailable."}
        </p>
      </div>
    );
  }

  const head = status.currentHead
    ? `${status.shortHead ?? ""} ${status.currentHead}`.trim()
    : "No commits yet";

  return (
    <div className="git-status-panel__checkout">
      <div className="git-status-panel__checkout-header">
        <strong>{label}</strong>
        <Badge
          label={status.clean ? "Clean" : "Changed"}
          tone={status.clean ? "sent" : "queued"}
        />
      </div>
      <dl className="git-status-panel__details">
        <div>
          <dt>Path</dt>
          <dd title={status.path} aria-label={status.path}>
            {formatPath?.(status.path) ?? status.path}
          </dd>
        </div>
        <div>
          <dt>Branch</dt>
          <dd>{status.branch ?? "Detached HEAD"}</dd>
        </div>
        <div>
          <dt>HEAD</dt>
          <dd>{head}</dd>
        </div>
      </dl>
      {status.changedPaths.length > 0 ? (
        <div className="git-status-panel__changes">
          <button
            type="button"
            className="git-status-panel__changes-toggle"
            aria-expanded={showChangedPaths}
            aria-controls={changedPathsId}
            onClick={() => setShowChangedPaths((current) => !current)}
          >
            Changed paths ({status.changedPaths.length})
          </button>
          <div id={changedPathsId} hidden={!showChangedPaths}>
            {showChangedPaths ? (
              <ul>
                {status.changedPaths.map((path) => (
                  <li key={path}>{path}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function GitStatusPanel({
  project,
  agent,
  onOpenDiffReview,
  formatPath,
}: {
  project: Project;
  agent: Agent;
  onOpenDiffReview?: (projectId: string, ownerId: string) => void;
  formatPath?: FormatPath;
}) {
  if (agent.kind !== "owner" || (!project.gitStatus && !agent.worktreeStatus)) {
    return null;
  }

  const nonAuthoritativeMemoryChanges =
    agent.worktreeStatus?.changedPaths.filter((path) =>
      /(?:^|[\s"])(?:FlowMemory\/)/.test(path),
    ) ?? [];

  const hasChangedCheckout =
    project.gitStatus?.clean === false || agent.worktreeStatus?.clean === false;

  return (
    <AuxiliarySection
      title="Git status"
      ariaLabel="Git status"
      badge={
        hasChangedCheckout
          ? { label: "Changed", tone: "queued" }
          : { label: "Clean", tone: "sent" }
      }
      className="git-status-panel"
    >
      <div className="git-status-panel__checkouts">
        <GitCheckoutStatusBlock
          label="Source checkout"
          status={project.gitStatus}
          formatPath={formatPath}
        />
        <GitCheckoutStatusBlock
          label={
            agent.worktreeOrigin === "adopted"
              ? "Owner worktree (adopted)"
              : "Owner worktree"
          }
          status={agent.worktreeStatus}
          formatPath={formatPath}
        />
      </div>
      {nonAuthoritativeMemoryChanges.length > 0 ? (
        <div
          className="git-status-panel__memory-warning"
          role="note"
          aria-label="Non-authoritative Project Memory changes"
        >
          <strong>Non-authoritative Project Memory changes</strong>
          <p>
            Source FlowMemory/ is authoritative. Files in this Owner worktree
            are separate branch copies.
          </p>
        </div>
      ) : null}
      {project.defaultBranch ? (
        <section
          className="git-status-panel__review"
          aria-label="Owner diff review"
        >
          <header>
            <strong>Diff against {project.defaultBranch}</strong>
            <button
              type="button"
              className="command-button"
              onClick={() => onOpenDiffReview?.(project.id, agent.id)}
            >
              Preview Diff
            </button>
          </header>
        </section>
      ) : null}
    </AuxiliarySection>
  );
}
