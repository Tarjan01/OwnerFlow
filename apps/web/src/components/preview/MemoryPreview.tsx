import { X } from "lucide-react";
import { useEffect } from "react";
import ReactMarkdown from "react-markdown";
import type { MemoryDocument } from "../../domain";
import { Badge } from "../Badge";

export function MemoryPreview({
  memoryDocument,
  documentPath,
  loading,
  onClose,
}: {
  memoryDocument: MemoryDocument;
  documentPath: string;
  loading: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <aside
      className="memory-preview"
      role="dialog"
      aria-modal="false"
      aria-label="Project Memory preview"
    >
      <header className="memory-preview__header">
        <div className="memory-preview__heading">
          <span className="memory-preview__eyebrow">Project Memory</span>
          <h2>{memoryDocument.title}</h2>
          <p className="memory-preview__path">{documentPath}</p>
          <Badge
            label={
              memoryDocument.origin === "live" ? "Live source" : "Demo source"
            }
            tone={memoryDocument.origin === "live" ? "live" : "demo"}
          />
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close Project Memory preview"
          title="Close Project Memory preview"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div className="memory-preview__body">
        {loading ||
        (memoryDocument.loadState === "unloaded" &&
          memoryDocument.markdown === undefined) ? (
          <p aria-live="polite">Loading document...</p>
        ) : memoryDocument.loadState === "unavailable" ? (
          <p role="alert">
            {memoryDocument.error ?? "Document is unavailable"}
          </p>
        ) : memoryDocument.markdown?.trim() ? (
          <ReactMarkdown>{memoryDocument.markdown}</ReactMarkdown>
        ) : (
          <p className="memory-preview__empty">This document is empty.</p>
        )}
      </div>
    </aside>
  );
}
