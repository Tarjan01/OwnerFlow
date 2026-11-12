import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

type PanelViewportMode = "mobile" | "desktop";

const DESKTOP_MIN_WIDTH = 260;
const DESKTOP_MAX_WIDTH = 640;
const MOBILE_MIN_HEIGHT = 240;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function PanelHost({
  ariaLabel,
  className,
  onClose,
  viewportMode,
  desktopWidth,
  desktopMinWidth,
  desktopMaxWidth,
  onDesktopWidthChange,
  mobileHeight,
  onMobileHeightChange,
  children,
}: {
  ariaLabel: string;
  className?: string;
  onClose: () => void;
  viewportMode?: PanelViewportMode;
  desktopWidth?: number;
  desktopMinWidth?: number;
  desktopMaxWidth?: number;
  onDesktopWidthChange?: (width: number) => void;
  mobileHeight?: number;
  onMobileHeightChange?: (height: number) => void;
  children: ReactNode;
}) {
  const [localDesktopWidth, setLocalDesktopWidth] = useState(420);
  const [localMobileHeight, setLocalMobileHeight] = useState(640);
  const hostRef = useRef<HTMLElement | null>(null);
  const [availableMobileHeight, setAvailableMobileHeight] = useState<
    number | null
  >(null);
  const resolvedViewportMode: PanelViewportMode =
    viewportMode ??
    (typeof window !== "undefined" && window.innerHeight > window.innerWidth
      ? "mobile"
      : "desktop");
  const resizeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startSize: number;
  } | null>(null);
  const currentDesktopWidth = desktopWidth ?? localDesktopWidth;
  const currentDesktopMinWidth = desktopMinWidth ?? DESKTOP_MIN_WIDTH;
  const currentDesktopMaxWidth = desktopMaxWidth ?? DESKTOP_MAX_WIDTH;
  const currentMobileHeight = mobileHeight ?? localMobileHeight;

  useLayoutEffect(() => {
    if (resolvedViewportMode !== "mobile") {
      setAvailableMobileHeight(null);
      return;
    }
    const workspace = hostRef.current?.closest<HTMLElement>(".workspace");
    const updateAvailableHeight = () => {
      setAvailableMobileHeight(
        workspace?.clientHeight ??
          (typeof window === "undefined" ? 844 : window.innerHeight - 48),
      );
    };
    updateAvailableHeight();
    window.addEventListener("resize", updateAvailableHeight);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(updateAvailableHeight);
    if (workspace && observer) observer.observe(workspace);
    return () => {
      window.removeEventListener("resize", updateAvailableHeight);
      observer?.disconnect();
    };
  }, [resolvedViewportMode]);

  const mobileMaxHeight = Math.max(
    MOBILE_MIN_HEIGHT,
    availableMobileHeight ??
      (typeof window === "undefined" ? 844 : window.innerHeight - 48),
  );
  const effectiveMobileHeight = Math.min(currentMobileHeight, mobileMaxHeight);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const updateSize = (size: number) => {
    if (resolvedViewportMode === "mobile") {
      const nextHeight = clamp(size, MOBILE_MIN_HEIGHT, mobileMaxHeight);
      if (onMobileHeightChange) onMobileHeightChange(nextHeight);
      else setLocalMobileHeight(nextHeight);
      return;
    }

    const nextWidth = clamp(
      size,
      currentDesktopMinWidth,
      currentDesktopMaxWidth,
    );
    if (onDesktopWidthChange) onDesktopWidthChange(nextWidth);
    else setLocalDesktopWidth(nextWidth);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    resizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startSize:
        resolvedViewportMode === "mobile"
          ? effectiveMobileHeight
          : currentDesktopWidth,
    };

    const pointerId = event.pointerId;
    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId || !resizeRef.current) return;
      const resize = resizeRef.current;
      const delta =
        resolvedViewportMode === "mobile"
          ? resize.startY - moveEvent.clientY
          : resize.startX - moveEvent.clientX;
      updateSize(resize.startSize + delta);
    };
    const stopResize = (stopEvent: PointerEvent) => {
      if (stopEvent.pointerId !== pointerId) return;
      resizeRef.current = null;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopResize);
      window.removeEventListener("pointercancel", stopResize);
    };
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const increase =
      resolvedViewportMode === "mobile"
        ? event.key === "ArrowUp"
        : event.key === "ArrowLeft";
    const decrease =
      resolvedViewportMode === "mobile"
        ? event.key === "ArrowDown"
        : event.key === "ArrowRight";
    if (!increase && !decrease) return;
    event.preventDefault();
    const current =
      resolvedViewportMode === "mobile"
        ? currentMobileHeight
        : currentDesktopWidth;
    updateSize(current + (increase ? 24 : -24));
  };

  const currentSize =
    resolvedViewportMode === "mobile"
      ? effectiveMobileHeight
      : currentDesktopWidth;
  const minSize =
    resolvedViewportMode === "mobile"
      ? MOBILE_MIN_HEIGHT
      : currentDesktopMinWidth;
  const maxSize =
    resolvedViewportMode === "mobile"
      ? mobileMaxHeight
      : currentDesktopMaxWidth;

  return (
    <aside
      ref={hostRef}
      className={"panel-host" + (className ? " " + className : "")}
      role="dialog"
      aria-modal="false"
      aria-label={ariaLabel}
      style={
        resolvedViewportMode === "mobile"
          ? { height: `${effectiveMobileHeight}px` }
          : undefined
      }
    >
      <div
        className="panel-host__drag-handle"
        role="separator"
        tabIndex={0}
        aria-label={
          resolvedViewportMode === "mobile"
            ? "Resize panel height"
            : "Resize panel width"
        }
        aria-orientation={
          resolvedViewportMode === "mobile" ? "horizontal" : "vertical"
        }
        aria-valuemin={minSize}
        aria-valuemax={maxSize}
        aria-valuenow={currentSize}
        data-resize-axis={
          resolvedViewportMode === "mobile" ? "vertical" : "horizontal"
        }
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
      >
        <span />
      </div>
      {children}
    </aside>
  );
}
