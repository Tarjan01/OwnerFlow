import { RefreshCw, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import type {
  ArtifactArchiveMetadata,
  ArtifactDocumentMetadata,
} from "../../domain";
import { Badge } from "../Badge";

export function ArtifactPreview({
  artifact,
  markdown,
  loading,
  error,
  onClose,
  onRetry,
}: {
  artifact: ArtifactDocumentMetadata | ArtifactArchiveMetadata;
  markdown?: string;
  loading: boolean;
  error?: string;
  onClose: () => void;
  onRetry: () => void;
}) {
  return (
    <aside
      className="memory-preview"
      role="dialog"
      aria-modal="false"
      aria-label="Worker Artifact preview"
    >
      <header className="memory-preview__header">
        <div className="memory-preview__heading">
          <span className="memory-preview__eyebrow">Worker Artifact</span>
          <h2>{artifact.documentName}</h2>
          <p className="memory-preview__path">
            {artifact.workerName + "/" + artifact.documentName}
          </p>
          <Badge
            label={"archiveReference" in artifact ? "Archived" : "Submitted"}
            tone={"archiveReference" in artifact ? "status" : "live"}
          />
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close Worker Artifact preview"
          title="Close Worker Artifact preview"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div className="memory-preview__body">
        {loading ? (
          <p aria-live="polite">Loading document...</p>
        ) : error ? (
          <div>
            <p role="alert">{error}</p>
            <button type="button" className="command-button" onClick={onRetry}>
              <RefreshCw size={16} /> Retry
            </button>
          </div>
        ) : markdown?.trim() ? (
          <ReactMarkdown>{markdown}</ReactMarkdown>
        ) : (
          <p className="memory-preview__empty">This document is empty.</p>
        )}
      </div>
    </aside>
  );
}
