import { useEffect, useState } from "react";
import type { Project } from "../../domain";
import { DialogFrame } from "./DialogFrame";

interface CloseProjectDialogProps {
  open: boolean;
  project: Project;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function CloseProjectDialog({
  open,
  project,
  onClose,
  onConfirm,
}: CloseProjectDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    setSubmitting(false);
    setError(null);
  }, [open]);

  if (!open) {
    return null;
  }

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Project close failed",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogFrame
      title={"Close " + project.name}
      onClose={() => {
        if (!submitting) {
          onClose();
        }
      }}
    >
      <div className="dialog__body">
        <p>Closing the project does not interrupt a running Owner.</p>
        <p>
          The project waits for the current turn to finish, then releases App
          Server resources.
        </p>
        <p>If you do not want the Owner to continue, interrupt it first.</p>
        <p>
          The worktree, branch, conversation history, and project configuration
          are retained for reopening.
        </p>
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
          disabled={submitting}
        >
          Close project
        </button>
      </footer>
    </DialogFrame>
  );
}
