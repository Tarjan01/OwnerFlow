import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchOwnerDiffPreview,
  mergeOwnerToDefaultBranch,
} from "../../coordinator";
import type { Agent, OwnerDiffPreviewResponse, Project } from "../../domain";
import { parseUnifiedDiff } from "./unifiedDiff";

export interface DiffReviewTarget {
  projectId: string;
  ownerId: string;
  requestId: number;
}

function checkoutStateKey(
  project: Project | undefined,
  agent: Agent | undefined,
): string {
  const sourcePaths = project?.gitStatus?.changedPaths.join("\u0000");
  const ownerPaths = agent?.worktreeStatus?.changedPaths.join("\u0000");
  return JSON.stringify([
    project?.id,
    project?.defaultBranch,
    project?.gitStatus?.path,
    project?.gitStatus?.availability,
    project?.gitStatus?.branch,
    project?.gitStatus?.currentHead,
    project?.gitStatus?.clean,
    sourcePaths,
    agent?.id,
    agent?.branch,
    agent?.worktreeStatus?.path,
    agent?.worktreeStatus?.availability,
    agent?.worktreeStatus?.branch,
    agent?.worktreeStatus?.currentHead,
    agent?.worktreeStatus?.clean,
    ownerPaths,
  ]);
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function OwnerDiffReviewPanel({
  target,
  project,
  agent,
  onProjectRefresh,
}: {
  target: DiffReviewTarget;
  project?: Project;
  agent?: Agent;
  onProjectRefresh?: () => Promise<void> | void;
}) {
  const [preview, setPreview] = useState<OwnerDiffPreviewResponse | null>(null);
  const [previewStateKey, setPreviewStateKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mergePending, setMergePending] = useState(false);
  const [mergeMessage, setMergeMessage] = useState<string | null>(null);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const requestGeneration = useRef(0);
  const mergePendingRef = useRef(false);
  const stateKey = checkoutStateKey(project, agent);
  const stateKeyRef = useRef(stateKey);
  stateKeyRef.current = stateKey;
  const previousStateKey = useRef(stateKey);
  const targetAvailable = Boolean(project && agent?.kind === "owner");

  const requestPreview = useCallback(async () => {
    if (!targetAvailable) {
      setError("The selected project or Owner is no longer available.");
      return;
    }
    const generation = ++requestGeneration.current;
    const requestedStateKey = stateKeyRef.current;
    setPreview(null);
    setPreviewStateKey(null);
    setSelectedFileId(null);
    setLoading(true);
    setError(null);
    setMergeError(null);
    setMergeMessage(null);
    try {
      const result = await fetchOwnerDiffPreview(
        target.projectId,
        target.ownerId,
      );
      if (
        requestGeneration.current === generation &&
        stateKeyRef.current === requestedStateKey
      ) {
        setPreview(result);
        setPreviewStateKey(requestedStateKey);
      }
    } catch (requestError) {
      if (
        requestGeneration.current === generation &&
        stateKeyRef.current === requestedStateKey
      ) {
        setError(errorMessage(requestError, "Owner diff unavailable"));
      }
    } finally {
      if (
        requestGeneration.current === generation &&
        stateKeyRef.current === requestedStateKey
      ) {
        setLoading(false);
      }
    }
  }, [target.ownerId, target.projectId, targetAvailable]);

  useEffect(() => {
    void requestPreview();
    return () => {
      requestGeneration.current += 1;
    };
  }, [requestPreview, target.requestId]);

  useEffect(() => {
    if (previousStateKey.current === stateKey) {
      return;
    }
    previousStateKey.current = stateKey;
    requestGeneration.current += 1;
    setPreview(null);
    setPreviewStateKey(null);
    setSelectedFileId(null);
    setLoading(false);
    if (!mergePendingRef.current) {
      setError(
        "Checkout state changed. Refresh the Diff before reviewing or merging.",
      );
    }
  }, [stateKey]);

  const parsedDiff = useMemo(() => {
    if (!preview || previewStateKey !== stateKey) {
      return { files: [], error: null };
    }
    try {
      return { files: parseUnifiedDiff(preview.diff), error: null };
    } catch (parseError) {
      return {
        files: [],
        error:
          "This Diff could not be displayed: " +
          errorMessage(parseError, "unsupported patch format"),
      };
    }
  }, [preview, previewStateKey, stateKey]);
  const selectedFile =
    parsedDiff.files.find((file) => file.id === selectedFileId) ??
    parsedDiff.files[0];
  const currentPreview = preview !== null && previewStateKey === stateKey;
  const canMerge = Boolean(
    project &&
    agent?.kind === "owner" &&
    currentPreview &&
    preview?.mergeReady &&
    preview.reviewId &&
    !parsedDiff.error &&
    !loading &&
    !mergePending,
  );

  const mergeReviewedDiff = async () => {
    if (!canMerge || !preview || !project || !agent || agent.kind !== "owner") {
      return;
    }
    setMergePending(true);
    mergePendingRef.current = true;
    setMergeError(null);
    setMergeMessage(null);
    try {
      const result = await mergeOwnerToDefaultBranch(project.id, agent.id, {
        reviewId: preview.reviewId!,
        targetBranch: preview.targetBranch,
        reviewedTargetHead: preview.targetHead,
        reviewedOwnerHead: preview.ownerHead,
      });
      setMergeMessage(
        result.merged
          ? "Owner changes merged into " + result.targetBranch
          : "Owner worktree already matches " + result.targetBranch,
      );
      setPreview(null);
      setPreviewStateKey(null);
      await onProjectRefresh?.();
    } catch (mergeFailure) {
      setPreview(null);
      setPreviewStateKey(null);
      setMergeError(errorMessage(mergeFailure, "Owner merge failed"));
      await onProjectRefresh?.();
    } finally {
      mergePendingRef.current = false;
      setMergePending(false);
    }
  };

  const displayProject = project?.name ?? "Unavailable project";
  const displayOwner = agent?.name ?? "Unavailable Owner";
  const displayedPreview = currentPreview ? preview : null;
  const targetBranch =
    displayedPreview?.targetBranch ?? project?.defaultBranch ?? "Unknown";

  return (
    <main className="owner-diff-review" aria-label="Diff Review">
      <header className="owner-diff-review__header">
        <div>
          <p className="owner-diff-review__eyebrow">
            {displayProject} · {displayOwner}
          </p>
          <h1>Diff against {targetBranch}</h1>
          <p className="owner-diff-review__heads">
            Target{" "}
            {displayedPreview?.targetHead ??
              project?.gitStatus?.currentHead ??
              "unavailable"}
            {" · Owner "}
            {displayedPreview?.ownerHead ??
              agent?.worktreeStatus?.currentHead ??
              "unavailable"}
          </p>
        </div>
        <button
          type="button"
          className="command-button"
          disabled={
            loading || mergePending || !project || agent?.kind !== "owner"
          }
          onClick={() => void requestPreview()}
        >
          {loading ? "Refreshing..." : "Refresh Diff"}
        </button>
      </header>

      {agent?.kind !== "owner" || !project ? (
        <p className="owner-diff-review__message" role="alert">
          The selected project or Owner is no longer available.
        </p>
      ) : null}
      {loading ? (
        <p className="owner-diff-review__message" role="status">
          Loading Diff...
        </p>
      ) : null}
      {error ? (
        <p className="owner-diff-review__message" role="alert">
          {error}
        </p>
      ) : null}
      {currentPreview && !parsedDiff.error ? (
        <>
          <p
            className="owner-diff-review__status"
            data-ready={preview.mergeReady && Boolean(preview.reviewId)}
            role="status"
          >
            {preview.mergeReady && preview.reviewId
              ? "Review ready: both checkouts are clean and the target is in Owner history."
              : (preview.blockedReason ??
                "Fetch a fresh clean preview before merging.")}
          </p>
          <div className="owner-diff-review__body">
            <aside
              className="owner-diff-review__files"
              aria-label="Changed files"
            >
              <h2>Changed files ({parsedDiff.files.length})</h2>
              {parsedDiff.files.length === 0 ? (
                <p>No differences.</p>
              ) : (
                <ul>
                  {parsedDiff.files.map((file) => (
                    <li key={file.id}>
                      <button
                        type="button"
                        aria-pressed={selectedFile?.id === file.id}
                        onClick={() => setSelectedFileId(file.id)}
                      >
                        <span>
                          {file.oldPath
                            ? `${file.oldPath} → ${file.path}`
                            : file.path}
                        </span>
                        <small>
                          {file.layer} · {file.kind}
                        </small>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </aside>
            <section
              className="owner-diff-review__file"
              aria-label="Selected file diff"
            >
              {selectedFile ? (
                <>
                  <header>
                    <h2>
                      {selectedFile.oldPath
                        ? `${selectedFile.oldPath} → ${selectedFile.path}`
                        : selectedFile.path}
                    </h2>
                    <span>{selectedFile.layer}</span>
                  </header>
                  {selectedFile.kind === "binary" ? (
                    <>
                      <p className="owner-diff-review__message">
                        Binary change · no line-level preview.
                      </p>
                      <ul className="owner-diff-review__metadata">
                        {selectedFile.metadata.map((line, index) => (
                          <li key={String(index)}>{line}</li>
                        ))}
                      </ul>
                    </>
                  ) : selectedFile.kind === "metadata" ? (
                    <ul className="owner-diff-review__metadata">
                      {(selectedFile.metadata.length > 0
                        ? selectedFile.metadata
                        : ["File metadata changed; no text hunks."]
                      ).map((line, index) => (
                        <li key={String(index)}>{line}</li>
                      ))}
                    </ul>
                  ) : (
                    <>
                      {selectedFile.metadata.length > 0 ? (
                        <ul className="owner-diff-review__metadata">
                          {selectedFile.metadata.map((line, index) => (
                            <li key={String(index)}>{line}</li>
                          ))}
                        </ul>
                      ) : null}
                      <div className="owner-diff-review__hunks">
                        {selectedFile.hunks.map((hunk, hunkIndex) => (
                          <section
                            className="owner-diff-review__hunk"
                            key={String(hunkIndex)}
                          >
                            <h3>{hunk.header}</h3>
                            <ol>
                              {hunk.lines.map((line, lineIndex) => (
                                <li
                                  className={`owner-diff-review__line owner-diff-review__line--${line.kind}`}
                                  key={String(lineIndex)}
                                >
                                  <span className="owner-diff-review__line-number">
                                    {line.oldLine ?? ""}
                                  </span>
                                  <span className="owner-diff-review__line-number">
                                    {line.newLine ?? ""}
                                  </span>
                                  <span className="owner-diff-review__marker">
                                    {line.kind === "addition"
                                      ? "+"
                                      : line.kind === "deletion"
                                        ? "-"
                                        : " "}
                                  </span>
                                  <code>{line.text || " "}</code>
                                </li>
                              ))}
                            </ol>
                          </section>
                        ))}
                      </div>
                    </>
                  )}
                </>
              ) : parsedDiff.files.length === 0 ? (
                <p className="owner-diff-review__message">
                  No file changes in this review.
                </p>
              ) : null}
            </section>
          </div>
        </>
      ) : null}
      {currentPreview && parsedDiff.error ? (
        <p className="owner-diff-review__message" role="alert">
          {parsedDiff.error}
        </p>
      ) : null}
      {mergeMessage ? (
        <p className="owner-diff-review__message" role="status">
          {mergeMessage}
        </p>
      ) : null}
      {mergeError ? (
        <p className="owner-diff-review__message" role="alert">
          {mergeError}
        </p>
      ) : null}
      {currentPreview && preview ? (
        <footer className="owner-diff-review__footer">
          <button
            type="button"
            className="command-button"
            disabled={!canMerge}
            onClick={() => void mergeReviewedDiff()}
          >
            {mergePending ? "Merging..." : "Merge into " + preview.targetBranch}
          </button>
        </footer>
      ) : null}
    </main>
  );
}
