import { useCallback, useEffect, useRef, useState } from "react";
import { createClientId } from "../../clientIds";
import type {
  Agent,
  DeleteOwnerRequest,
  GitCheckoutStatus,
  OwnerDeletionWorktreeStatusResponse,
  Project,
} from "../../domain";
import { DialogFrame } from "./DialogFrame";

interface DeleteOwnerDialogProps {
  open: boolean;
  project: Project;
  owner: Agent;
  onClose: () => void;
  onDelete: (request: DeleteOwnerRequest) => Promise<void>;
  onLoadWorktreeStatus: (
    ownerId: string,
  ) => Promise<OwnerDeletionWorktreeStatusResponse>;
}

export function DeleteOwnerDialog({
  open,
  project,
  owner,
  onClose,
  onDelete,
  onLoadWorktreeStatus,
}: DeleteOwnerDialogProps) {
  const isSourceOwner = owner.worktreeOrigin === "source";
  const [worktreeMode, setWorktreeMode] = useState<"keep" | "remove">("keep");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [confirmDiscardChanges, setConfirmDiscardChanges] = useState(false);
  const [worktreeStatus, setWorktreeStatus] =
    useState<GitCheckoutStatus | null>(null);
  const [checkingWorktreeStatus, setCheckingWorktreeStatus] = useState(false);
  const [worktreeStatusError, setWorktreeStatusError] = useState<string | null>(
    null,
  );
  const [clientDeleteOwnerId, setClientDeleteOwnerId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const worktreeStatusRequestId = useRef(0);
  const worktreeStatusAllowsRemoval =
    worktreeStatus?.availability === "missing" ||
    (worktreeStatus?.availability === "available" &&
      worktreeStatus.clean !== null);
  const isDirty =
    worktreeStatus?.availability === "available" &&
    worktreeStatus.clean === false;

  const loadWorktreeStatus = useCallback(async () => {
    const requestId = ++worktreeStatusRequestId.current;
    setCheckingWorktreeStatus(true);
    setWorktreeStatus(null);
    setWorktreeStatusError(null);
    try {
      const result = await onLoadWorktreeStatus(owner.id);
      if (requestId !== worktreeStatusRequestId.current) {
        return;
      }
      setWorktreeStatus(result.worktreeStatus);
      if (
        result.worktreeStatus.availability === "unavailable" ||
        (result.worktreeStatus.availability === "available" &&
          result.worktreeStatus.clean === null)
      ) {
        setWorktreeStatusError("Owner worktree status is unavailable.");
      }
    } catch (statusError) {
      if (requestId === worktreeStatusRequestId.current) {
        setWorktreeStatusError(
          statusError instanceof Error
            ? statusError.message
            : "Failed to inspect Owner worktree",
        );
      }
    } finally {
      if (requestId === worktreeStatusRequestId.current) {
        setCheckingWorktreeStatus(false);
      }
    }
  }, [onLoadWorktreeStatus, owner.id]);

  useEffect(() => {
    if (!open) {
      worktreeStatusRequestId.current += 1;
      return;
    }

    setWorktreeMode("keep");
    setConfirmDelete(false);
    setConfirmRemoval(false);
    setConfirmDiscardChanges(false);
    setWorktreeStatus(null);
    setWorktreeStatusError(null);
    setClientDeleteOwnerId(createClientId("owner-delete"));
    setError(null);
    setSubmitting(false);
    if (!isSourceOwner) {
      void loadWorktreeStatus();
    }
    return () => {
      worktreeStatusRequestId.current += 1;
    };
  }, [isSourceOwner, loadWorktreeStatus, open]);

  if (!open) {
    return null;
  }

  const removeDisabled =
    !isSourceOwner &&
    worktreeMode === "remove" &&
    (!confirmRemoval ||
      checkingWorktreeStatus ||
      !worktreeStatusAllowsRemoval ||
      (isDirty && !confirmDiscardChanges));
  const submit = async () => {
    if (!confirmDelete) {
      setError("Confirm Owner deletion before continuing.");
      return;
    }
    if (!isSourceOwner && removeDisabled) {
      setError(
        worktreeStatusError ??
          "Confirm that uncommitted changes will be discarded.",
      );
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onDelete({
        clientDeleteOwnerId,
        worktreeMode: isSourceOwner ? "keep" : worktreeMode,
        ...(!isSourceOwner && worktreeMode === "remove"
          ? { confirmRemoval: true }
          : {}),
        ...(!isSourceOwner && worktreeMode === "remove" && confirmDiscardChanges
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
          Delete {owner.name} from {project.name}.{" "}
          {isSourceOwner
            ? "The project checkout and its changes will be kept."
            : "The source checkout is kept unchanged."}
        </p>
        {!isSourceOwner ? (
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
        ) : null}

        {!isSourceOwner && worktreeMode === "remove" ? (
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

        {!isSourceOwner &&
        worktreeMode === "remove" &&
        checkingWorktreeStatus ? (
          <small>Checking Owner worktree status…</small>
        ) : null}
        {!isSourceOwner && worktreeMode === "remove" && worktreeStatusError ? (
          <div className="dialog__error">
            <small role="alert">{worktreeStatusError}</small>
            <button
              type="button"
              className="command-button"
              onClick={() => void loadWorktreeStatus()}
              disabled={submitting || checkingWorktreeStatus}
            >
              Retry status check
            </button>
          </div>
        ) : null}
        {!isSourceOwner && worktreeMode === "remove" && isDirty ? (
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
