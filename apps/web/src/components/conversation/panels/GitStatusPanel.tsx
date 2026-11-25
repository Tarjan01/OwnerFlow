import { useEffect, useId, useRef, useState } from "react";
import type { Agent, GitCheckoutStatus, Project } from "../../../domain";
import {
  fetchOwnerDiffPreview,
  mergeOwnerToDefaultBranch,
} from "../../../coordinator";
import type { OwnerDiffPreviewResponse } from "../../../domain";
import { Badge } from "../../Badge";
import { AuxiliarySection } from "./AuxiliarySection";

function GitCheckoutStatusBlock({
  label,
  status,
}: {
  label: string;
  status?: GitCheckoutStatus;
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
          <dd>{status.path}</dd>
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
  onProjectRefresh,
}: {
  project: Project;
  agent: Agent;
  onProjectRefresh?: () => Promise<void> | void;
}) {
  const [diffPreview, setDiffPreview] =
    useState<OwnerDiffPreviewResponse | null>(null);
  const [diffPreviewStateKey, setDiffPreviewStateKey] = useState<string | null>(
    null,
  );
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [mergePending, setMergePending] = useState(false);
  const [mergeMessage, setMergeMessage] = useState<string | null>(null);
  const previewGeneration = useRef(0);
  const sourceChangedPaths = project.gitStatus?.changedPaths.join("\u0000");
  const ownerChangedPaths = agent.worktreeStatus?.changedPaths.join("\u0000");
  const previewStateKey = JSON.stringify([
    project.id,
    project.defaultBranch,
    project.gitStatus?.path,
    project.gitStatus?.availability,
    project.gitStatus?.branch,
    project.gitStatus?.currentHead,
    project.gitStatus?.clean,
    sourceChangedPaths,
    agent.id,
    agent.branch,
    agent.worktreeStatus?.path,
    agent.worktreeStatus?.availability,
    agent.worktreeStatus?.branch,
    agent.worktreeStatus?.currentHead,
    agent.worktreeStatus?.clean,
    ownerChangedPaths,
  ]);
  const previewStateKeyRef = useRef(previewStateKey);
  previewStateKeyRef.current = previewStateKey;

  useEffect(() => {
    previewGeneration.current += 1;
    setDiffPreview(null);
    setDiffPreviewStateKey(null);
    setDiffError(null);
    setDiffLoading(false);
  }, [previewStateKey]);

  useEffect(() => {
    setMergeMessage(null);
  }, [project.id, project.defaultBranch, agent.id]);

  if (agent.kind !== "owner" || (!project.gitStatus && !agent.worktreeStatus)) {
    return null;
  }

  const previewDiff = async () => {
    if (agent.kind !== "owner") return;
    const generation = ++previewGeneration.current;
    const requestedStateKey = previewStateKeyRef.current;
    setDiffPreview(null);
    setDiffLoading(true);
    setDiffError(null);
    setMergeMessage(null);
    try {
      const preview = await fetchOwnerDiffPreview(project.id, agent.id);
      if (
        previewGeneration.current === generation &&
        previewStateKeyRef.current === requestedStateKey
      ) {
        setDiffPreview(preview);
        setDiffPreviewStateKey(requestedStateKey);
      }
    } catch (error) {
      if (
        previewGeneration.current === generation &&
        previewStateKeyRef.current === requestedStateKey
      ) {
        setDiffPreview(null);
        setDiffError(
          error instanceof Error ? error.message : "Owner diff unavailable",
        );
      }
    } finally {
      if (
        previewGeneration.current === generation &&
        previewStateKeyRef.current === requestedStateKey
      ) {
        setDiffLoading(false);
      }
    }
  };

  const mergeReviewedDiff = async () => {
    if (
      agent.kind !== "owner" ||
      !diffPreview?.mergeReady ||
      !diffPreview.reviewId ||
      diffPreviewStateKey !== previewStateKeyRef.current ||
      diffLoading
    ) {
      return;
    }
    setMergePending(true);
    setDiffError(null);
    setMergeMessage(null);
    try {
      const result = await mergeOwnerToDefaultBranch(project.id, agent.id, {
        reviewId: diffPreview.reviewId,
        targetBranch: diffPreview.targetBranch,
        reviewedTargetHead: diffPreview.targetHead,
        reviewedOwnerHead: diffPreview.ownerHead,
      });
      setMergeMessage(
        result.merged
          ? "Owner changes merged into " + result.targetBranch
          : "Owner worktree already matches " + result.targetBranch,
      );
      setDiffPreview(null);
      await onProjectRefresh?.();
    } catch (error) {
      setDiffPreview(null);
      setDiffError(
        error instanceof Error ? error.message : "Owner merge failed",
      );
      await onProjectRefresh?.();
    } finally {
      setMergePending(false);
    }
  };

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
        />
        <GitCheckoutStatusBlock
          label={
            agent.worktreeOrigin === "adopted"
              ? "Owner worktree (adopted)"
              : "Owner worktree"
          }
          status={agent.worktreeStatus}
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
              disabled={diffLoading || mergePending}
              onClick={() => void previewDiff()}
            >
              {diffLoading ? "Loading Diff..." : "Preview Diff"}
            </button>
          </header>
          {diffLoading ? (
            <p className="git-status-panel__message">Loading raw Diff...</p>
          ) : null}
          {diffError ? (
            <p className="git-status-panel__message" role="alert">
              {diffError}
            </p>
          ) : null}
          {mergeMessage ? (
            <p className="git-status-panel__message" role="status">
              {mergeMessage}
            </p>
          ) : null}
          {diffPreview && diffPreviewStateKey === previewStateKey ? (
            <>
              <p
                className="git-status-panel__review-status"
                role="status"
                data-ready={diffPreview.mergeReady}
              >
                {diffPreview.mergeReady && diffPreview.reviewId
                  ? "Review ready: both checkouts are clean and the target is in Owner history."
                  : (diffPreview.blockedReason ??
                    "Fetch a fresh clean preview before merging.")}
              </p>
              <pre className="git-status-panel__diff">
                {diffPreview.diff || "No differences."}
              </pre>
              <button
                type="button"
                className="command-button"
                disabled={
                  !diffPreview.mergeReady ||
                  !diffPreview.reviewId ||
                  diffPreviewStateKey !== previewStateKey ||
                  diffLoading ||
                  mergePending
                }
                onClick={() => void mergeReviewedDiff()}
              >
                {mergePending
                  ? "Merging..."
                  : "Merge into " + diffPreview.targetBranch}
              </button>
            </>
          ) : null}
        </section>
      ) : null}
    </AuxiliarySection>
  );
}
