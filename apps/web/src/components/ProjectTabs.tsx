import { Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Project, TemporarySession } from "../domain";
import { Badge } from "./Badge";

interface ProjectTabsProps {
  projects: Project[];
  temporarySessions?: TemporarySession[];
  activeTabId: string;
  diffReviewOpen?: boolean;
  diffReviewLabel?: string;
  onSelectDiffReview?: () => void;
  onCloseDiffReview?: () => void;
  onSelectProject: (projectId: string) => void;
  onCloseProject: (projectId: string) => void;
  pendingProjectIds?: Record<string, boolean>;
  onOpenSettings: () => void;
  onOpenRepository: () => void;
  onSelectTemporarySession?: (sessionId: string) => void;
  onCloseTemporarySession?: (sessionId: string) => void;
  terminals?: Array<{ sessionId: string; title: string }>;
  onSelectTerminal?: (sessionId: string) => void;
  onCloseTerminal?: (sessionId: string) => void;
  onOpenTemporarySession?: () => void;
  onOpenResumeTemporarySession?: () => void;
  onOpenNewTerminal?: () => void;
}

interface WorkspaceTab {
  key: string;
  kind: "project" | "temporary" | "terminal" | "diff-review";
  label: string;
  selected: boolean;
  content: ReactNode;
  onSelect: () => void;
  close?: {
    label: string;
    title: string;
    disabled?: boolean;
    onClick: () => void;
  };
}

type DropIndicator = {
  key: string;
  position: "before" | "after";
};

interface PointerDragState {
  key: string;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  startedAt: number;
  pointerType: string;
  mode: "pending" | "scrolling" | "native-scroll" | "dragging";
  dropIndicator: DropIndicator | null;
}

const POINTER_MOVE_THRESHOLD = 6;
const TOUCH_DRAG_DELAY_MS = 350;

function reconcileTabOrder(previous: string[], current: string[]): string[] {
  const currentSet = new Set(current);
  const retained = previous.filter((key) => currentSet.has(key));
  const retainedSet = new Set(retained);
  return [...retained, ...current.filter((key) => !retainedSet.has(key))];
}

function moveTab(
  order: string[],
  key: string,
  targetKey: string,
  position: DropIndicator["position"],
): string[] {
  const sourceIndex = order.indexOf(key);
  if (sourceIndex < 0 || key === targetKey) {
    return order;
  }

  const next = order.slice();
  next.splice(sourceIndex, 1);
  const targetIndex = next.indexOf(targetKey);
  if (targetIndex < 0) {
    return order;
  }
  next.splice(targetIndex + (position === "after" ? 1 : 0), 0, key);
  return next;
}

function shiftTab(order: string[], key: string, offset: -1 | 1): string[] {
  const currentIndex = order.indexOf(key);
  const nextIndex = currentIndex + offset;
  if (currentIndex < 0 || nextIndex < 0 || nextIndex >= order.length) {
    return order;
  }
  const next = order.slice();
  [next[currentIndex], next[nextIndex]] = [next[nextIndex], next[currentIndex]];
  return next;
}

export function ProjectTabs({
  projects,
  temporarySessions = [],
  activeTabId,
  diffReviewOpen = false,
  diffReviewLabel = "Diff Review",
  onSelectDiffReview,
  onCloseDiffReview,
  onSelectProject,
  onCloseProject,
  pendingProjectIds = {},
  onOpenSettings,
  onOpenRepository,
  onSelectTemporarySession,
  onCloseTemporarySession,
  terminals = [],
  onSelectTerminal,
  onCloseTerminal,
  onOpenTemporarySession,
  onOpenResumeTemporarySession,
  onOpenNewTerminal,
}: ProjectTabsProps) {
  const helpId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const [tabOrder, setTabOrder] = useState<string[]>([]);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(
    null,
  );
  const [announcement, setAnnouncement] = useState("");
  const tabList = useRef<HTMLDivElement | null>(null);
  const pointerDrag = useRef<PointerDragState | null>(null);

  const currentTabs: WorkspaceTab[] = [
    ...projects.map((project) => {
      const closePending = pendingProjectIds[project.id] === true;
      return {
        key: `project:${project.id}`,
        kind: "project" as const,
        label: project.name,
        selected: project.id === activeTabId,
        content: (
          <>
            <span className="project-tab__label">{project.name}</span>
            {project.badge === "Demo" ? (
              <Badge label="Demo" tone="demo" />
            ) : null}
            {closePending ? (
              <span className="project-tab__pending">Waiting</span>
            ) : null}
          </>
        ),
        onSelect: () => onSelectProject(project.id),
        close: {
          label: closePending
            ? `Close ${project.name} (waiting for turn)`
            : `Close ${project.name}`,
          title: closePending
            ? "Waiting for the current turn to finish"
            : `Close ${project.name}`,
          disabled: closePending,
          onClick: () => onCloseProject(project.id),
        },
      };
    }),
    ...temporarySessions
      .filter((session) => session.open)
      .map((session) => ({
        key: `temporary:${session.id}`,
        kind: "temporary" as const,
        label: session.title,
        selected: session.id === activeTabId,
        content: (
          <>
            <span className="project-tab__label">{session.title}</span>
            <Badge label="Temporary" tone="status" />
          </>
        ),
        onSelect: () => onSelectTemporarySession?.(session.id),
        close: {
          label: `Close ${session.title}`,
          title: `Close ${session.title}`,
          onClick: () => onCloseTemporarySession?.(session.id),
        },
      })),
    ...terminals.map((terminal) => ({
      key: `terminal:${terminal.sessionId}`,
      kind: "terminal" as const,
      label: terminal.title,
      selected: `terminal:${terminal.sessionId}` === activeTabId,
      content: (
        <>
          <span className="project-tab__label">{terminal.title}</span>
          <Badge label="Terminal" tone="status" />
        </>
      ),
      onSelect: () => onSelectTerminal?.(terminal.sessionId),
      close: {
        label: `Close ${terminal.title}`,
        title: `Close ${terminal.title}`,
        onClick: () => onCloseTerminal?.(terminal.sessionId),
      },
    })),
    ...(diffReviewOpen
      ? [
          {
            key: "diff-review",
            kind: "diff-review" as const,
            label: diffReviewLabel,
            selected: activeTabId === "diff-review",
            content: (
              <span className="project-tab__label">{diffReviewLabel}</span>
            ),
            onSelect: () => onSelectDiffReview?.(),
            close: {
              label: `Close ${diffReviewLabel}`,
              title: `Close ${diffReviewLabel}`,
              onClick: () => onCloseDiffReview?.(),
            },
          },
        ]
      : []),
  ];
  const currentKeys = currentTabs.map((tab) => tab.key);
  const currentKeysSignature = JSON.stringify(currentKeys);
  const orderedKeys = reconcileTabOrder(tabOrder, currentKeys);
  const tabsByKey = new Map(currentTabs.map((tab) => [tab.key, tab]));
  const orderedTabs = orderedKeys.flatMap((key) => {
    const tab = tabsByKey.get(key);
    return tab ? [tab] : [];
  });

  useEffect(() => {
    setTabOrder((current) => {
      const next = reconcileTabOrder(current, currentKeys);
      return current.length === next.length &&
        current.every((key, index) => key === next[index])
        ? current
        : next;
    });
  }, [currentKeysSignature]);

  const announcePosition = (key: string, nextOrder: string[]) => {
    const label = tabsByKey.get(key)?.label ?? "Workspace tab";
    const index = nextOrder.indexOf(key);
    if (index >= 0) {
      setAnnouncement(
        `${label} moved to position ${index + 1} of ${nextOrder.length}.`,
      );
    }
  };

  const reorderByKeyboard = (key: string, label: string, offset: -1 | 1) => {
    const next = shiftTab(orderedKeys, key, offset);
    if (next === orderedKeys) {
      setAnnouncement(
        `${label} is already at the ${offset < 0 ? "start" : "end"} of Workspace tabs.`,
      );
      return;
    }
    setTabOrder(next);
    announcePosition(key, next);
  };

  const findDropIndicator = (
    clientX: number,
    clientY: number,
  ): DropIndicator | null => {
    const element = document.elementFromPoint?.(clientX, clientY);
    const shell = element?.closest<HTMLElement>("[data-workspace-tab-key]");
    const key = shell?.dataset.workspaceTabKey;
    if (!shell || !key || !currentKeys.includes(key)) {
      return null;
    }
    const rect = shell.getBoundingClientRect();
    return {
      key,
      position: clientX < rect.left + rect.width / 2 ? "before" : "after",
    };
  };

  const beginPointerDrag = (
    event: React.PointerEvent<HTMLButtonElement>,
    key: string,
  ) => {
    if (event.button > 0) {
      return;
    }
    const pointerId = event.pointerId ?? 0;
    pointerDrag.current = {
      key,
      pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      startedAt: event.timeStamp,
      pointerType: event.pointerType,
      mode: "pending",
      dropIndicator: null,
    };
    if (Number.isFinite(event.pointerId)) {
      event.currentTarget.setPointerCapture?.(pointerId);
    }
  };

  const updatePointerDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const current = pointerDrag.current;
    if (!current || current.pointerId !== (event.pointerId ?? 0)) {
      return;
    }

    if (current.mode === "scrolling") {
      if (tabList.current) {
        tabList.current.scrollLeft += current.lastX - event.clientX;
      }
      pointerDrag.current = { ...current, lastX: event.clientX };
      return;
    }
    if (current.mode === "native-scroll") {
      return;
    }

    const deltaX = event.clientX - current.startX;
    const deltaY = event.clientY - current.startY;
    const moved = Math.hypot(deltaX, deltaY);
    const isTouch = current.pointerType === "touch";
    const heldLongEnough =
      event.timeStamp - current.startedAt >= TOUCH_DRAG_DELAY_MS;
    if (isTouch && !heldLongEnough) {
      if (moved < POINTER_MOVE_THRESHOLD) {
        return;
      }
      const mode =
        Math.abs(deltaX) >= Math.abs(deltaY) ? "scrolling" : "native-scroll";
      if (mode === "scrolling" && tabList.current) {
        tabList.current.scrollLeft += current.startX - event.clientX;
      }
      pointerDrag.current = {
        ...current,
        lastX: event.clientX,
        mode,
      };
      return;
    }

    if (moved < POINTER_MOVE_THRESHOLD) {
      return;
    }

    const nextIndicator = findDropIndicator(event.clientX, event.clientY);
    pointerDrag.current = {
      ...current,
      mode: "dragging",
      dropIndicator: nextIndicator,
    };
    setDraggingKey(current.key);
    setDropIndicator(nextIndicator);
  };

  const finishPointerDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const current = pointerDrag.current;
    if (!current || current.pointerId !== (event.pointerId ?? 0)) {
      return;
    }

    if (current.mode === "dragging") {
      const destination = findDropIndicator(event.clientX, event.clientY);
      if (destination) {
        const next = moveTab(
          orderedKeys,
          current.key,
          destination.key,
          destination.position,
        );
        if (next !== orderedKeys) {
          setTabOrder(next);
          announcePosition(current.key, next);
        }
      }
    }

    pointerDrag.current = null;
    setDraggingKey(null);
    setDropIndicator(null);
  };

  const cancelPointerDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointerDrag.current?.pointerId !== (event.pointerId ?? 0)) {
      return;
    }
    pointerDrag.current = null;
    setDraggingKey(null);
    setDropIndicator(null);
  };

  const renderTab = (tab: WorkspaceTab) => {
    const pointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button > 0) {
        return;
      }
      beginPointerDrag(event, tab.key);
      tab.onSelect();
    };
    const click = (event: React.MouseEvent<HTMLButtonElement>) => {
      if (event.detail === 0) {
        tab.onSelect();
      }
    };
    const keyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        event.preventDefault();
        reorderByKeyboard(
          tab.key,
          tab.label,
          event.key === "ArrowLeft" ? -1 : 1,
        );
      }
    };
    const tabAttributes = {
      "aria-describedby": helpId,
      "aria-keyshortcuts": "Alt+ArrowLeft Alt+ArrowRight",
      "aria-selected": tab.selected,
      className: "project-tab",
      "data-active": tab.selected,
      onKeyDown: keyDown,
      role: "tab" as const,
      type: "button" as const,
    };
    const shellProps = {
      className: "project-tab-shell",
      "data-workspace-tab-key": tab.key,
      "data-dragging": draggingKey === tab.key ? "true" : undefined,
      "data-drop-position":
        dropIndicator?.key === tab.key ? dropIndicator.position : undefined,
    };

    return (
      <div key={tab.key} {...shellProps}>
        <button {...tabAttributes} onClick={click} onPointerDown={pointerDown}>
          {tab.content}
        </button>
        {tab.close ? (
          <button
            type="button"
            className="icon-button project-tab__close"
            aria-label={tab.close.label}
            title={tab.close.title}
            disabled={tab.close.disabled}
            onClick={tab.close.onClick}
          >
            <X size={16} />
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <div className="tabs-bar">
      <div
        ref={tabList}
        className="tabs-bar__list"
        role="tablist"
        aria-label="Workspace"
        onPointerMove={updatePointerDrag}
        onPointerUp={finishPointerDrag}
        onPointerCancel={cancelPointerDrag}
      >
        {orderedTabs.map(renderTab)}
      </div>
      <span className="workspace-tab-reorder-help" id={helpId}>
        Drag a tab by its surface. With a tab focused, press Alt+Left Arrow or
        Alt+Right Arrow to move it.
      </span>
      <span
        className="workspace-tab-reorder-help"
        role="status"
        aria-live="polite"
      >
        {announcement}
      </span>
      <div className="tabs-bar__actions">
        <div className="tabs-bar__menu-wrap">
          <button
            type="button"
            className="icon-button"
            aria-label="Workspace actions"
            title="Workspace actions"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((current) => !current)}
          >
            <Plus size={18} />
          </button>
          {menuOpen ? (
            <div className="tabs-bar__menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenRepository();
                }}
              >
                Import Repo
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenTemporarySession?.();
                }}
              >
                Temp Session
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenResumeTemporarySession?.();
                }}
              >
                Resume Temp Session
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenNewTerminal?.();
                }}
              >
                New Terminal
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenSettings();
                }}
              >
                System Settings
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
