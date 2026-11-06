import { useEffect, useState } from "react";
import { createClientId } from "../../clientIds";
import type { Agent, DeleteOwnerRequest, Project } from "../../domain";
import { DialogFrame } from "./DialogFrame";

interface DeleteOwnerDialogProps {
  open: boolean;
  project: Project;
  owner: Agent;
  onClose: () => void;
  onDelete: (request: DeleteOwnerRequest) => Promise<void>;
}

export function DeleteOwnerDialog({
  open,
  project,
  owner,
  onClose,
  onDelete,
}: DeleteOwnerDialogProps) {
  const [worktreeMode, setWorktreeMode] = useState<"keep" | "remove">("keep");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [confirmDiscardChanges, setConfirmDiscardChanges] = useState(false);
  const [clientDeleteOwnerId, setClientDeleteOwnerId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const isDirty = owner.worktreeStatus?.clean === false;

  useEffect(() => {
    if (!open) {
      return;
    }

    setWorktreeMode("keep");
    setConfirmDelete(false);
    setConfirmRemoval(false);
    setConfirmDiscardChanges(false);
    setClientDeleteOwnerId(createClientId("owner-delete"));
    setError(null);
    setSubmitting(false);
  }, [open]);

  if (!open) {
    return null;
  }

  const removeDisabled =
    worktreeMode === "remove" &&
    (!confirmRemoval || (isDirty && !confirmDiscardChanges));
  const submit = async () => {
    if (!confirmDelete) {
      setError("Confirm Owner deletion before continuing.");
      return;
    }
    if (removeDisabled) {
      setError("Confirm that uncommitted changes will be discarded.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onDelete({
        clientDeleteOwnerId,
        worktreeMode,
        ...(worktreeMode === "remove" ? { confirmRemoval: true } : {}),
        ...(worktreeMode === "remove" && confirmDiscardChanges
          ? { confirmDiscardChanges: true }
          : {}),
      });
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Delete Owner failed",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogFrame
      title="Delete Owner"
      onClose={() => {
        if (!submitting) {
          onClose();
        }
      }}
    >
      <div className="dialog__body">
        <p>
          Delete {owner.name} from {project.name}. The source checkout is kept
          unchanged.
        </p>
        <fieldset className="dialog__fieldset">
          <legend>Worktree after deletion</legend>
          <label className="dialog__radio">
            <input
              type="radio"
              name="owner-delete-worktree-mode"
              checked={worktreeMode === "keep"}
              onChange={() => setWorktreeMode("keep")}
              disabled={submitting}
            />
            <span>Retain worktree and branch for the next Owner</span>
          </label>
          <label className="dialog__radio">
            <input
              type="radio"
              name="owner-delete-worktree-mode"
              checked={worktreeMode === "remove"}
              onChange={() => setWorktreeMode("remove")}
              disabled={submitting}
            />
            <span>Remove managed worktree, retain branch</span>
          </label>
        </fieldset>

        {worktreeMode === "remove" ? (
          <label className="dialog__checkbox dialog__checkbox--destructive">
            <input
              type="checkbox"
              checked={confirmRemoval}
              onChange={(event) => setConfirmRemoval(event.target.checked)}
              disabled={submitting}
            />
            <span>I understand the managed worktree will be removed.</span>
          </label>
        ) : null}

        {worktreeMode === "remove" && isDirty ? (
          <label className="dialog__checkbox">
            <input
              type="checkbox"
              checked={confirmDiscardChanges}
              onChange={(event) =>
                setConfirmDiscardChanges(event.target.checked)
              }
              disabled={submitting}
            />
            <span>
              I understand that uncommitted changes will be discarded.
            </span>
          </label>
        ) : null}
        <label className="dialog__checkbox">
          <input
            type="checkbox"
            checked={confirmDelete}
            onChange={(event) => setConfirmDelete(event.target.checked)}
            disabled={submitting}
          />
          <span>
            I understand this deletes the current Owner and its thread.
          </span>
        </label>
        {error ? <small className="dialog__error">{error}</small> : null}
      </div>
      <footer className="dialog__footer">
        <button
          type="button"
          className="command-button"
          onClick={onClose}
          disabled={submitting}
        >
          Cancel
        </button>
        <button
          type="button"
          className="command-button command-button--primary"
          onClick={() => void submit()}
          disabled={submitting || !confirmDelete || removeDisabled}
        >
          Delete Owner
        </button>
      </footer>
    </DialogFrame>
  );
}
