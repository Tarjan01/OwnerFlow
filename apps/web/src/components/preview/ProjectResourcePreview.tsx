import { Download, RefreshCw, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  ProjectResourceConfirmationRequiredResponse,
  ProjectResourceFileEntry,
} from "../../domain";
import { MarkdownContent } from "../MarkdownContent";
import { PanelHost } from "./PanelHost";
import { formatFileSize } from "../fileDisplay";

function withHighlightedLine(text: string, sourceLine?: number) {
  if (sourceLine === undefined) return text;

  let start = 0;
  for (let line = 1; line < sourceLine; line += 1) {
    const newline = text.indexOf("\n", start);
    if (newline === -1) return text;
    start = newline + 1;
  }
  const newline = text.indexOf("\n", start);
  const end = newline === -1 ? text.length : newline;
  return (
    <>
      {text.slice(0, start)}
      <mark data-source-line={sourceLine}>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

export function ProjectResourcePreview({
  resource,
  blob,
  modifiedAt,
  loading,
  error,
  confirmation,
  lineTarget,
  mermaidSource,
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
  modifiedAt?: string;
  loading: boolean;
  error?: string;
  confirmation?: ProjectResourceConfirmationRequiredResponse;
  lineTarget?: { line: number };
  mermaidSource?: string;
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
  const [mermaidState, setMermaidState] = useState<
    { kind: "loading" } | { kind: "rendered"; svg: string } | { kind: "error" }
  >({ kind: "loading" });
  const bodyRef = useRef<HTMLDivElement>(null);
  const mermaidRenderId = "ownerflow-diagram-" + useId().replace(/[^\w-]/g, "");
  const previewLabel =
    mermaidSource === undefined
      ? "Project file preview"
      : "Mermaid diagram preview";
  const isImage = blob?.type.startsWith("image/") === true;
  const isMarkdown = blob?.type === "text/markdown";
  const isPlainText = blob?.type === "text/plain";
  const sizeIsUnknown = resource.sizeBytes === 0 && !blob && !confirmation;
  const displayedSize =
    confirmation?.sizeBytes ?? blob?.size ?? resource.sizeBytes;
  const effectiveModifiedAt =
    modifiedAt ?? confirmation?.modifiedAt ?? resource.modifiedAt;
  const modifiedAtLabel = effectiveModifiedAt
    ? formatModifiedAt(effectiveModifiedAt)
    : loading
      ? "Loading modification time..."
      : "Modification time unavailable";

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
    if (!lineTarget || !textContent) return;
    const { line: sourceLine } = lineTarget;
    const frame = requestAnimationFrame(() => {
      const blocks =
        bodyRef.current?.querySelectorAll<HTMLElement>("[data-source-line]");
      let target: HTMLElement | undefined;
      let targetLine = 0;
      for (const block of blocks ?? []) {
        const line = Number(block.dataset.sourceLine);
        if (line > targetLine && line <= sourceLine) {
          target = block;
          targetLine = line;
        }
      }
      target?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [lineTarget, textContent]);

  useEffect(() => {
    if (mermaidSource === undefined) return;
    let cancelled = false;
    setMermaidState({ kind: "loading" });
    void import("mermaid")
      .then(async ({ default: mermaid }) => {
        if (cancelled) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          suppressErrorRendering: true,
        });
        return mermaid.render(mermaidRenderId, mermaidSource);
      })
      .then((result) => {
        if (!cancelled && result) {
          setMermaidState({ kind: "rendered", svg: result.svg });
        }
      })
      .catch(() => {
        if (!cancelled) setMermaidState({ kind: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [mermaidRenderId, mermaidSource]);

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
      ariaLabel={previewLabel}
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
          {mermaidSource === undefined ? (
            <span className="memory-preview__eyebrow">Project file</span>
          ) : null}
          <h2>{resource.name}</h2>
          {mermaidSource === undefined ? (
            <>
              <p className="project-resource-preview__metadata">
                {sizeIsUnknown
                  ? loading
                    ? "Checking size..."
                    : "Size unavailable"
                  : formatFileSize(displayedSize)}
                {" · "}
                {modifiedAtLabel}
              </p>
            </>
          ) : null}
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={`Close ${previewLabel}`}
          title={`Close ${previewLabel}`}
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div
        ref={bodyRef}
        className="memory-preview__body project-resource-preview__body"
      >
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
              <div>
                <MarkdownContent trackSourceLines={lineTarget !== undefined}>
                  {textContent}
                </MarkdownContent>
              </div>
            ) : (
              <p className="memory-preview__empty">This file is empty.</p>
            )
          ) : (
            <pre className="project-resource-preview__text">
              {withHighlightedLine(textContent, lineTarget?.line)}
            </pre>
          )
        ) : mermaidSource !== undefined ? (
          mermaidState.kind === "loading" ? (
            <p aria-live="polite">Rendering diagram...</p>
          ) : mermaidState.kind === "error" ? (
            <p role="alert">This Mermaid diagram could not be rendered.</p>
          ) : (
            <div
              className="project-resource-preview__mermaid"
              role="img"
              aria-label="Mermaid diagram"
              dangerouslySetInnerHTML={{ __html: mermaidState.svg }}
            />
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

function formatModifiedAt(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Modification time unavailable";
  const twoDigits = (value: number) => String(value).padStart(2, "0");
  return `${twoDigits(date.getFullYear() % 100)}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())} ${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}:${twoDigits(date.getSeconds())}`;
}
