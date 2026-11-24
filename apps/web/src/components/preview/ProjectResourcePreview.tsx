import { Download, RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import type {
  ProjectResourceConfirmationRequiredResponse,
  ProjectResourceFileEntry,
} from "../../domain";
import { MarkdownContent } from "../MarkdownContent";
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
  const [textContent, setTextContent] = useState<string>();
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState(false);
  const isImage = blob?.type.startsWith("image/") === true;
  const isMarkdown = blob?.type === "text/markdown";
  const isPlainText = blob?.type === "text/plain";
  const sizeIsUnknown = resource.sizeBytes === 0 && !blob && !confirmation;

  useEffect(() => {
    if (!blob || !blob.type.startsWith("image/")) {
      setObjectUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(blob);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [blob, resource.path]);

  useEffect(() => {
    if (
      !blob ||
      (blob.type !== "text/markdown" && blob.type !== "text/plain")
    ) {
      setTextContent(undefined);
      setTextLoading(false);
      setTextError(false);
      return;
    }
    let cancelled = false;
    const reader = new FileReader();
    setTextContent(undefined);
    setTextLoading(true);
    setTextError(false);
    reader.addEventListener("load", () => {
      if (cancelled) return;
      setTextContent(typeof reader.result === "string" ? reader.result : "");
      setTextLoading(false);
    });
    reader.addEventListener("error", () => {
      if (cancelled) return;
      setTextError(true);
      setTextLoading(false);
    });
    reader.readAsText(blob);
    return () => {
      cancelled = true;
      reader.abort();
    };
  }, [blob, resource.path]);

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
          <span className="tree-row__meta">
            {sizeIsUnknown
              ? loading
                ? "Checking size..."
                : "Size unavailable"
              : `${confirmation?.sizeBytes ?? blob?.size ?? resource.sizeBytes} bytes`}
          </span>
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
        ) : isMarkdown || isPlainText ? (
          textError ? (
            <p role="alert">File contents are unavailable.</p>
          ) : textLoading || textContent === undefined ? (
            <p aria-live="polite">Loading file...</p>
          ) : isMarkdown ? (
            textContent?.trim() ? (
              <MarkdownContent>{textContent}</MarkdownContent>
            ) : (
              <p className="memory-preview__empty">This file is empty.</p>
            )
          ) : (
            <pre className="project-resource-preview__text">
              {textContent ?? ""}
            </pre>
          )
        ) : isImage ? (
          objectUrl ? (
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
          )
        ) : blob ? (
          <p role="alert">This file type cannot be previewed.</p>
        ) : (
          <p aria-live="polite">Loading file...</p>
        )}
      </div>
    </PanelHost>
  );
}
