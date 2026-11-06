import { useEffect, useState } from "react";
import { createClientId } from "../../clientIds";
import type { Agent, CloseWorkerRequest, Project } from "../../domain";
import { DialogFrame } from "./DialogFrame";

interface CloseWorkerDialogProps {
  open: boolean;
  project: Project;
  worker: Agent;
  onClose: () => void;
  onCloseWorker: (request: CloseWorkerRequest) => Promise<void>;
}

export function CloseWorkerDialog({
  open,
  project,
  worker,
  onClose,
  onCloseWorker,
}: CloseWorkerDialogProps) {
  const [confirmed, setConfirmed] = useState(false);
  const [clientCloseWorkerId, setClientCloseWorkerId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const isWorking = Boolean(
    worker.activeTurnId ||
    worker.status === "Active" ||
    worker.status === "Running" ||
    worker.status === "Action required" ||
    worker.status === "Interrupting",
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    setConfirmed(false);
    setClientCloseWorkerId(createClientId("worker-close"));
    setError(null);
    setSubmitting(false);
  }, [open]);

  if (!open) {
    return null;
  }

  const submit = async () => {
    if (!confirmed) {
      setError("Confirm Worker close before continuing.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onCloseWorker({ clientCloseWorkerId });
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Close Worker failed",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogFrame
      title="Close Worker"
      onClose={() => {
        if (!submitting) {
          onClose();
        }
      }}
    >
      <div className="dialog__body">
        <p>
          Close {worker.name} from {project.name}. The Worker thread will be
          deleted, submitted Artifacts will be archived, and unsubmitted drafts
          will be removed.
        </p>
        <p>The project source checkout and Owner worktree remain unchanged.</p>
        {isWorking ? (
          <p role="alert">
            This Worker is currently working. Interrupt it and wait for the turn
            to finish before closing it.
          </p>
        ) : null}
        <label className="dialog__checkbox dialog__checkbox--destructive">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            disabled={submitting}
          />
          <span>
            I understand this closes the Worker and removes its thread.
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
          disabled={submitting || !confirmed}
        >
          Close Worker
        </button>
      </footer>
    </DialogFrame>
  );
}
