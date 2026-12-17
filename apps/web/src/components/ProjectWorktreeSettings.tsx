import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectWorktreeEntry } from "../domain";
import { fetchProjectWorktrees, removeProjectWorktree } from "../coordinator";
import "./ProjectWorktreeSettings.css";

export function ProjectWorktreeSettings({ projectId }: { projectId: string }) {
  const [settings, setSettings] = useState<{
    projectId: string;
    worktrees: ProjectWorktreeEntry[];
    loading: boolean;
    error?: string;
  }>();
  const [confirmation, setConfirmation] = useState<{
    worktreePath: string;
    confirmed: boolean;
    discardChanges: boolean;
  }>();
  const [removalPending, setRemovalPending] = useState(false);
  const requestGeneration = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++requestGeneration.current;
    setSettings({ projectId, worktrees: [], loading: true });
    setConfirmation(undefined);
    try {
      const response = await fetchProjectWorktrees(projectId);
      if (requestGeneration.current === generation) {
        setSettings({
          projectId,
          worktrees: response.worktrees,
          loading: false,
        });
      }
    } catch (error: unknown) {
      if (requestGeneration.current === generation) {
        setSettings({
          projectId,
          worktrees: [],
          loading: false,
          error:
            error instanceof Error
              ? error.message
              : "Project worktrees unavailable",
        });
      }
    }
  }, [projectId]);

  useEffect(
    () => () => {
      requestGeneration.current += 1;
    },
    [refresh],
  );

  const confirmRemoval = async (worktree: ProjectWorktreeEntry) => {
    const current = confirmation;
    if (
      !current ||
      current.worktreePath !== worktree.worktreePath ||
      !current.confirmed ||
      (worktree.status.clean === false && !current.discardChanges)
    ) {
      return;
    }
    setRemovalPending(true);
    try {
      await removeProjectWorktree(projectId, {
        worktreePath: worktree.worktreePath,
        confirmRemoval: true,
        ...(current.discardChanges ? { confirmDiscardChanges: true } : {}),
      });
      setConfirmation(undefined);
      await refresh();
    } catch (error: unknown) {
      setSettings((previous) =>
        previous?.projectId === projectId
          ? {
              ...previous,
              error:
                error instanceof Error
                  ? error.message
                  : "Failed to remove worktree",
            }
          : previous,
      );
    } finally {
      setRemovalPending(false);
    }
  };

  return (
    <section className="project-worktree-settings" aria-label="Worktrees">
      <div className="project-worktree-settings__header">
        <span className="tree-row__meta">Worktrees</span>
        <button
          type="button"
          className="command-button"
          disabled={settings?.loading === true}
          onClick={() => void refresh()}
        >
          {settings?.loading ? "Checking…" : "Check worktrees"}
        </button>
      </div>
      {settings?.projectId === projectId ? (
        <>
          {settings.error ? (
            <p className="sidebar-empty" role="alert">
              {settings.error}
            </p>
          ) : null}
          {settings.worktrees.map((worktree) => {
            const activeConfirmation =
              confirmation?.worktreePath === worktree.worktreePath
                ? confirmation
                : undefined;
            const label = worktree.source
              ? worktree.ownerName
                ? `Project checkout · ${worktree.ownerName}`
                : "Project checkout"
              : worktree.ownerName
                ? `Owner · ${worktree.ownerName}`
                : worktree.retained
                  ? "Retained worktree"
                  : "Unmanaged worktree";
            const statusLabel =
              worktree.status.availability === "available"
                ? worktree.status.clean
                  ? "Clean"
                  : "Changed"
                : worktree.status.availability;
            return (
              <div
                key={worktree.worktreePath}
                className="project-worktree-settings__entry"
              >
                <div className="project-worktree-settings__entry-heading">
                  <strong>{label}</strong>
                  <span className="tree-row__meta">
                    {worktree.branch ?? "Detached"} · {statusLabel}
                  </span>
                </div>
                <code
                  className="project-worktree-settings__path"
                  title={worktree.worktreePath}
                >
                  {worktree.worktreePath}
                </code>
                {worktree.locked || worktree.prunable ? (
                  <p className="sidebar-empty">
                    {worktree.locked
                      ? "Locked worktrees cannot be removed here."
                      : "This worktree is missing and cannot be removed here."}
                  </p>
                ) : null}
                {worktree.canRemove ? (
                  activeConfirmation ? (
                    <div
                      className="project-worktree-settings__confirmation"
                      role="group"
                      aria-label={`Remove ${worktree.worktreePath}`}
                    >
                      <p>
                        Remove this unassigned worktree from disk? Its branch
                        will be retained.
                      </p>
                      <label>
                        <input
                          type="checkbox"
                          checked={activeConfirmation.confirmed}
                          onChange={(event) =>
                            setConfirmation({
                              ...activeConfirmation,
                              confirmed: event.target.checked,
                            })
                          }
                        />
                        I understand this removes the worktree directory.
                      </label>
                      {worktree.status.clean === false ? (
                        <label>
                          <input
                            type="checkbox"
                            checked={activeConfirmation.discardChanges}
                            onChange={(event) =>
                              setConfirmation({
                                ...activeConfirmation,
                                discardChanges: event.target.checked,
                              })
                            }
                          />
                          I understand uncommitted changes will be discarded.
                        </label>
                      ) : null}
                      <div className="project-worktree-settings__actions">
                        <button
                          type="button"
                          className="command-button"
                          disabled={removalPending}
                          onClick={() => setConfirmation(undefined)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="command-button"
                          disabled={
                            removalPending ||
                            !activeConfirmation.confirmed ||
                            (worktree.status.clean === false &&
                              !activeConfirmation.discardChanges)
                          }
                          onClick={() => void confirmRemoval(worktree)}
                        >
                          {removalPending ? "Removing…" : "Remove worktree"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="command-button"
                      disabled={removalPending}
                      onClick={() =>
                        setConfirmation({
                          worktreePath: worktree.worktreePath,
                          confirmed: false,
                          discardChanges: false,
                        })
                      }
                    >
                      Remove
                    </button>
                  )
                ) : null}
              </div>
            );
          })}
          {settings.worktrees.length === 0 && !settings.loading ? (
            <p className="sidebar-empty">No worktrees found.</p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
