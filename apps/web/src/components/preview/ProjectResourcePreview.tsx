import { Download, RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import type {
  ProjectResourceConfirmationRequiredResponse,
  ProjectResourceFileEntry,
} from "../../domain";
import { PanelHost } from "./PanelHost";

export function ProjectResourcePreview({
  resource,
  blob,
  loading,
  error,
  confirmation,
  onConfirmLoad,
  onClose,
  onRetry,
  viewportMode,
  desktopWidth,
  desktopMinWidth,
  desktopMaxWidth,
  onDesktopWidthChange,
  mobileHeight,
  onMobileHeightChange,
}: {
  resource: ProjectResourceFileEntry;
  blob?: Blob;
  loading: boolean;
  error?: string;
  confirmation?: ProjectResourceConfirmationRequiredResponse;
  onConfirmLoad: (sizeBytes: number) => void;
  onClose: () => void;
  onRetry: () => void;
  viewportMode?: "mobile" | "desktop";
  desktopWidth?: number;
  desktopMinWidth?: number;
  desktopMaxWidth?: number;
  onDesktopWidthChange?: (width: number) => void;
  mobileHeight?: number;
  onMobileHeightChange?: (height: number) => void;
}) {
  const [objectUrl, setObjectUrl] = useState<string>();
  const [markdown, setMarkdown] = useState<string>();
  const [markdownLoading, setMarkdownLoading] = useState(false);
  const [markdownError, setMarkdownError] = useState(false);

  useEffect(() => {
    if (!blob || resource.previewKind !== "image") {
      setObjectUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(blob);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [blob, resource.path, resource.previewKind]);

  useEffect(() => {
    if (!blob || resource.previewKind !== "markdown") {
      setMarkdown(undefined);
      setMarkdownLoading(false);
      setMarkdownError(false);
      return;
    }
    let cancelled = false;
    const reader = new FileReader();
    setMarkdown(undefined);
    setMarkdownLoading(true);
    setMarkdownError(false);
    reader.addEventListener("load", () => {
      if (cancelled) return;
      setMarkdown(typeof reader.result === "string" ? reader.result : "");
      setMarkdownLoading(false);
    });
    reader.addEventListener("error", () => {
      if (cancelled) return;
      setMarkdownError(true);
      setMarkdownLoading(false);
    });
    reader.readAsText(blob);
    return () => {
      cancelled = true;
      reader.abort();
    };
  }, [blob, resource.path, resource.previewKind]);

  return (
    <PanelHost
      className="memory-preview project-resource-preview"
      ariaLabel="Project file preview"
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
          <span className="memory-preview__eyebrow">Project file</span>
          <h2>{resource.name}</h2>
          <p className="memory-preview__path">{resource.path}</p>
          <span className="tree-row__meta">{resource.sizeBytes} bytes</span>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close Project file preview"
          title="Close Project file preview"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div className="memory-preview__body project-resource-preview__body">
        {loading ? (
          <p aria-live="polite">Loading file...</p>
        ) : error ? (
          <div>
            <p role="alert">{error}</p>
            <button type="button" className="command-button" onClick={onRetry}>
              <RefreshCw size={16} /> Retry
            </button>
          </div>
        ) : confirmation ? (
          <div className="project-resource-confirmation" role="alertdialog">
            <p>
              This file is {confirmation.sizeBytes} bytes. Load its contents?
            </p>
            <div className="project-resource-confirmation__actions">
              <button
                type="button"
                className="command-button command-button--primary"
                onClick={() => onConfirmLoad(confirmation.sizeBytes)}
              >
                Load {confirmation.sizeBytes} bytes
              </button>
              <button
                type="button"
                className="command-button"
                onClick={onClose}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : resource.previewKind === "markdown" ? (
          markdownLoading ? (
            <p aria-live="polite">Loading file...</p>
          ) : markdownError ? (
            <p role="alert">File contents are unavailable.</p>
          ) : markdown?.trim() ? (
            <ReactMarkdown>{markdown}</ReactMarkdown>
          ) : blob ? (
            <p className="memory-preview__empty">This file is empty.</p>
          ) : (
            <p aria-live="polite">Loading file...</p>
          )
        ) : objectUrl ? (
          <>
            <a
              className="command-button project-resource-preview__download"
              href={objectUrl}
              download={resource.name}
              aria-label="Download image"
              title="Download image"
            >
              <Download size={16} /> Download
            </a>
            <img
              className="project-resource-preview__image"
              src={objectUrl}
              alt={resource.name}
            />
          </>
        ) : (
          <p aria-live="polite">Loading image...</p>
        )}
      </div>
    </PanelHost>
  );
}
