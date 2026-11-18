import { X } from "lucide-react";
import type { MemoryDocument } from "../../domain";
import { Badge } from "../Badge";
import { MarkdownContent } from "../MarkdownContent";
import { PanelHost } from "./PanelHost";

export function MemoryPreview({
  memoryDocument,
  documentPath,
  loading,
  onClose,
  viewportMode,
  desktopWidth,
  desktopMinWidth,
  desktopMaxWidth,
  onDesktopWidthChange,
  mobileHeight,
  onMobileHeightChange,
}: {
  memoryDocument: MemoryDocument;
  documentPath: string;
  loading: boolean;
  onClose: () => void;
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
      ariaLabel="Project Memory preview"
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
          <MarkdownContent>{memoryDocument.markdown}</MarkdownContent>
        ) : (
          <p className="memory-preview__empty">This document is empty.</p>
        )}
      </div>
    </PanelHost>
  );
}
