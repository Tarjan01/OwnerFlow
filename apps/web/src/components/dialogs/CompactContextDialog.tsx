import { useEffect, useState } from "react";
import type { Agent } from "../../domain";
import { DialogFrame } from "./DialogFrame";

interface CompactContextDialogProps {
  open: boolean;
  agent: Agent;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function CompactContextDialog({
  open,
  agent,
  onClose,
  onConfirm,
}: CompactContextDialogProps) {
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
          : "Context compaction failed",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogFrame
      title="Compact context"
      onClose={() => {
        if (!submitting) {
          onClose();
        }
      }}
    >
      <div className="dialog__body">
        <p>
          Compact the model context for{" "}
          {agent.kind === "worker" ? `Worker “${agent.name}”` : agent.name}. The
          visible conversation history remains available; only the model context
          is compacted.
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
          Compact context
        </button>
      </footer>
    </DialogFrame>
  );
}
