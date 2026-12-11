import { MoreHorizontal, Plus, Settings2, X } from "lucide-react";
import { useState } from "react";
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
  onOpenTemporarySession?: () => void;
  onOpenResumeTemporarySession?: () => void;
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
  onOpenTemporarySession,
  onOpenResumeTemporarySession,
}: ProjectTabsProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="tabs-bar">
      <div className="tabs-bar__list" role="tablist" aria-label="Workspace">
        {projects.map((project) => {
          const closePending = pendingProjectIds[project.id] === true;
          return (
            <div key={project.id} className="project-tab-shell">
              <button
                type="button"
                role="tab"
                aria-selected={project.id === activeTabId}
                className="project-tab"
                data-active={project.id === activeTabId}
                onClick={() => onSelectProject(project.id)}
              >
                <span className="project-tab__label">{project.name}</span>
                {project.badge === "Demo" ? (
                  <Badge label="Demo" tone="demo" />
                ) : null}
                {closePending ? (
                  <span className="project-tab__pending">Waiting</span>
                ) : null}
              </button>
              <button
                type="button"
                className="icon-button project-tab__close"
                aria-label={
                  closePending
                    ? "Close " + project.name + " (waiting for turn)"
                    : "Close " + project.name
                }
                title={
                  closePending
                    ? "Waiting for the current turn to finish"
                    : "Close " + project.name
                }
                disabled={closePending}
                onClick={() => onCloseProject(project.id)}
              >
                <X size={16} />
              </button>
            </div>
          );
        })}
        {temporarySessions
          .filter((session) => session.open)
          .map((session) => (
            <div key={session.id} className="project-tab-shell">
              <button
                type="button"
                role="tab"
                aria-selected={session.id === activeTabId}
                className="project-tab"
                data-active={session.id === activeTabId}
                onClick={() => onSelectTemporarySession?.(session.id)}
              >
                <span className="project-tab__label">{session.title}</span>
                <Badge label="Temporary" tone="status" />
              </button>
              <button
                type="button"
                className="icon-button project-tab__close"
                aria-label={"Close " + session.title}
                title={"Close " + session.title}
                onClick={() => onCloseTemporarySession?.(session.id)}
              >
                <X size={16} />
              </button>
            </div>
          ))}
        {diffReviewOpen ? (
          <div className="project-tab-shell" key="diff-review">
            <button
              type="button"
              role="tab"
              aria-selected={activeTabId === "diff-review"}
              className="project-tab"
              data-active={activeTabId === "diff-review"}
              onClick={onSelectDiffReview}
            >
              <span className="project-tab__label">{diffReviewLabel}</span>
            </button>
            <button
              type="button"
              className="icon-button project-tab__close"
              aria-label={`Close ${diffReviewLabel}`}
              title={`Close ${diffReviewLabel}`}
              onClick={onCloseDiffReview}
            >
              <X size={16} />
            </button>
          </div>
        ) : null}
        <button
          type="button"
          role="tab"
          aria-selected={activeTabId === "system-settings"}
          className="project-tab project-tab--system"
          data-active={activeTabId === "system-settings"}
          onClick={onOpenSettings}
        >
          <Settings2 size={16} />
          <span className="project-tab__label">System Settings</span>
        </button>
      </div>
      <div className="tabs-bar__actions">
        <button
          type="button"
          className="icon-button"
          aria-label="Open repository"
          title="Open repository"
          onClick={onOpenRepository}
        >
          <Plus size={18} />
        </button>
        <div className="tabs-bar__menu-wrap">
          <button
            type="button"
            className="icon-button"
            aria-label="More workspace actions"
            title="More workspace actions"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((current) => !current)}
          >
            <MoreHorizontal size={18} />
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
                Import Repository
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenTemporarySession?.();
                }}
              >
                Temporary Session
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenResumeTemporarySession?.();
                }}
              >
                Resume Temporary Session
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
