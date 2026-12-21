import { useEffect, useId, useState } from "react";
import type {
  Agent,
  GitCheckoutStatus,
  Project,
  SyncSourceToOwnerResponse,
} from "../../../domain";
import { Badge } from "../../Badge";
import { AuxiliarySection } from "./AuxiliarySection";
import type { FormatPath } from "../../../displayPath";

function GitCheckoutStatusBlock({
  label,
  status,
  formatPath,
  showBranch = true,
}: {
  label: string;
  status?: GitCheckoutStatus;
  formatPath?: FormatPath;
  showBranch?: boolean;
}) {
  const [showChangedPaths, setShowChangedPaths] = useState(false);
  const changedPathsId = useId();

  useEffect(() => {
    setShowChangedPaths(false);
  }, [
    status?.path,
    status?.branch,
    status?.currentHead,
    status?.clean,
    status?.operation?.kind,
    status?.operation?.conflictPaths.join("\u0000"),
  ]);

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
        {showBranch ? (
          <div>
            <dt>Branch</dt>
            <dd>{status.branch ?? "Detached HEAD"}</dd>
          </div>
        ) : null}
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
      {status.operation ? (
        <div
          className="git-status-panel__git-operation-warning"
          role="alert"
          aria-label={`${status.operation.kind} in progress`}
        >
          <strong>
            {status.operation.kind === "merge" &&
            status.operation.conflictPaths.length > 0
              ? "Merge conflict in progress"
              : `${status.operation.kind} in progress`}
          </strong>
          {status.operation.conflictPaths.length > 0 ? (
            <>
              <p>Resolve these paths, then commit to continue:</p>
              <ul>
                {status.operation.conflictPaths.map((path) => (
                  <li key={path}>{path}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>Complete the operation in this worktree before continuing.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function GitStatusPanel({
  project,
  agent,
  onOpenDiffReview,
  onSyncSourceToOwner,
  formatPath,
}: {
  project: Project;
  agent: Agent;
  onOpenDiffReview?: (projectId: string, ownerId: string) => void;
  onSyncSourceToOwner?: (
    projectId: string,
    ownerId: string,
  ) => Promise<SyncSourceToOwnerResponse>;
  formatPath?: FormatPath;
}) {
  const [syncPending, setSyncPending] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const isSourceCheckout = agent.worktreeOrigin === "source";
  const checkoutStatus = isSourceCheckout ? project.gitStatus : undefined;
  if (
    agent.kind !== "owner" ||
    (isSourceCheckout
      ? !checkoutStatus
      : !project.gitStatus && !agent.worktreeStatus)
  ) {
    return null;
  }

  const nonAuthoritativeMemoryChanges = isSourceCheckout
    ? []
    : (agent.worktreeStatus?.changedPaths.filter((path) =>
        /(?:^|[\s"])(?:FlowMemory\/)/.test(path),
      ) ?? []);

  const hasChangedCheckout =
    project.gitStatus?.clean === false || agent.worktreeStatus?.clean === false;
  const badge = isSourceCheckout
    ? checkoutStatus?.availability === "available"
      ? checkoutStatus.clean === null
        ? { label: "Status not checked", tone: "status" as const }
        : checkoutStatus.clean
          ? { label: "Clean", tone: "sent" as const }
          : { label: "Changed", tone: "queued" as const }
      : {
          label: checkoutStatus?.availability ?? "Status not checked",
          tone: "failed" as const,
        }
    : hasChangedCheckout
      ? { label: "Changed", tone: "queued" as const }
      : { label: "Clean", tone: "sent" as const };

  const syncSource = async () => {
    if (!onSyncSourceToOwner || syncPending) return;
    setSyncPending(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      const result = await onSyncSourceToOwner(project.id, agent.id);
      if (result.outcome === "conflict") {
        return;
      }
      setSyncMessage("Source changes synced into the Owner worktree");
    } catch (error) {
      setSyncError(
        error instanceof Error ? error.message : "Source sync failed",
      );
    } finally {
      setSyncPending(false);
    }
  };

  return (
    <AuxiliarySection
      title={isSourceCheckout ? "Changes" : "Git status"}
      ariaLabel={isSourceCheckout ? "Changes" : "Git status"}
      badge={badge}
      className="git-status-panel"
    >
      <div className="git-status-panel__checkouts">
        {isSourceCheckout ? (
          <GitCheckoutStatusBlock
            label="Project checkout"
            status={checkoutStatus}
            formatPath={formatPath}
            showBranch={false}
          />
        ) : (
          <>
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
          </>
        )}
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
      {isSourceCheckout || project.defaultBranch ? (
        <section
          className="git-status-panel__review"
          aria-label={
            isSourceCheckout ? "Project checkout changes" : "Owner diff review"
          }
        >
          <header className="git-status-panel__action-row">
            <strong>
              {isSourceCheckout
                ? "Project checkout changes"
                : `Diff against ${project.defaultBranch}`}
            </strong>
            <button
              type="button"
              className="command-button"
              onClick={() => onOpenDiffReview?.(project.id, agent.id)}
            >
              {isSourceCheckout ? "View Changes" : "Preview Diff"}
            </button>
          </header>
        </section>
      ) : null}
      {!isSourceCheckout && onSyncSourceToOwner ? (
        <section
          className="git-status-panel__sync"
          aria-label="Source to Owner sync"
        >
          <header className="git-status-panel__action-row">
            <strong>Source checkout</strong>
            <button
              type="button"
              className="command-button"
              disabled={syncPending}
              onClick={() => void syncSource()}
            >
              {syncPending ? "Syncing…" : "Sync source into Owner"}
            </button>
          </header>
          {syncMessage ? <p role="status">{syncMessage}</p> : null}
          {syncError ? <p role="alert">{syncError}</p> : null}
        </section>
      ) : null}
    </AuxiliarySection>
  );
}
