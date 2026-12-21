import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import type { Origin, Project, TemporarySession } from "../domain";
import { Badge, type BadgeTone } from "./Badge";
import { WorkingStatusBadge } from "./WorkingStatusBadge";

export function ContentHeader({
  title,
  project,
  temporarySession,
  showBackButton,
  onBack,
  sampleOrigin,
  actions,
  subtitle,
  workingDirectory,
  status,
  activeTurnStartedAt,
  runtimeError,
  formatPath,
}: {
  title: string;
  project?: Project;
  temporarySession?: TemporarySession;
  showBackButton: boolean;
  onBack: () => void;
  sampleOrigin?: Origin;
  contextLabel?: string;
  actions?: ReactNode;
  subtitle?: string;
  workingDirectory?: string;
  status?: { label: string; tone: BadgeTone };
  activeTurnStartedAt?: string;
  runtimeError?: string;
  formatPath?: (path: string) => string;
}) {
  return (
    <header className="content-header">
      <div className="content-header__main">
        {showBackButton ? (
          <button
            type="button"
            className="icon-button back-button"
            aria-label="Back to project navigation"
            title="Back to project navigation"
            onClick={onBack}
          >
            <ArrowLeft size={18} />
          </button>
        ) : null}
        <div className="content-header__titles">
          <div className="content-header__title-row">
            <h1>{title}</h1>
            <Badge
              label={
                temporarySession ? "Temporary" : (project?.badge ?? "Live")
              }
              tone={
                temporarySession
                  ? "status"
                  : project?.badge === "Demo"
                    ? "demo"
                    : "live"
              }
            />
            {sampleOrigin === "fixture" ? (
              <Badge label="Sample data" tone="sample" />
            ) : null}
            {status ? (
              <span className="content-header__status" aria-live="polite">
                {status.label === "Working" && activeTurnStartedAt ? (
                  <WorkingStatusBadge
                    startedAt={activeTurnStartedAt}
                    tone={status.tone}
                  />
                ) : (
                  <Badge label={status.label} tone={status.tone} />
                )}
              </span>
            ) : null}
          </div>
          <p
            className="content-header__meta"
            title={temporarySession ? undefined : project?.repoPath}
          >
            {temporarySession
              ? "No repository, branch, worktree, or project resource"
              : (workingDirectory ??
                "Project: " +
                  project?.name +
                  " - " +
                  (project?.repoPath
                    ? (formatPath?.(project.repoPath) ?? project.repoPath)
                    : ""))}
          </p>
          {subtitle ? <p className="content-header__meta">{subtitle}</p> : null}
          {runtimeError ? (
            <p className="content-header__error" role="alert">
              {runtimeError}
            </p>
          ) : null}
        </div>
      </div>
      {actions ? (
        <div className="content-header__actions">{actions}</div>
      ) : null}
    </header>
  );
}
