import { RefreshCw, X } from "lucide-react";
import type {
  ArtifactArchiveMetadata,
  ArtifactDocumentMetadata,
} from "../../domain";
import { Badge } from "../Badge";
import { MarkdownContent } from "../MarkdownContent";
import { PanelHost } from "./PanelHost";

export function ArtifactPreview({
  artifact,
  markdown,
  loading,
  error,
  onClose,
  onRetry,
  onOpenImageReference,
  viewportMode,
  desktopWidth,
  desktopMinWidth,
  desktopMaxWidth,
  onDesktopWidthChange,
  mobileHeight,
  onMobileHeightChange,
}: {
  artifact: ArtifactDocumentMetadata | ArtifactArchiveMetadata;
  markdown?: string;
  loading: boolean;
  error?: string;
  onClose: () => void;
  onRetry: () => void;
  onOpenImageReference?: (source: string) => boolean;
  viewportMode?: "mobile" | "desktop";
  desktopWidth?: number;
  desktopMinWidth?: number;
  desktopMaxWidth?: number;
  onDesktopWidthChange?: (width: number) => void;
  mobileHeight?: number;
  onMobileHeightChange?: (height: number) => void;
}) {
  return (
    <PanelHost
      className="memory-preview"
      ariaLabel="Worker Artifact preview"
      onClose={onClose}
      viewportMode={viewportMode}
      desktopWidth={desktopWidth}
      desktopMinWidth={desktopMinWidth}
      desktopMaxWidth={desktopMaxWidth}
      onDesktopWidthChange={onDesktopWidthChange}
      mobileHeight={mobileHeight}
      onMobileHeightChange={onMobileHeightChange}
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
          <MarkdownContent onOpenImageReference={onOpenImageReference}>
            {markdown}
          </MarkdownContent>
        ) : (
          <p className="memory-preview__empty">This document is empty.</p>
        )}
      </div>
    </PanelHost>
  );
}
