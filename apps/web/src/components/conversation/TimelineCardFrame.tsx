import type { ReactNode } from "react";
import { Badge, type BadgeTone } from "../Badge";

export function TimelineCardFrame({
  title,
  summary,
  badge,
  ariaLabel,
  className,
  headerControl,
  children,
}: {
  title: string;
  summary?: ReactNode;
  badge?: { label: string; tone: BadgeTone };
  ariaLabel: string;
  className?: string;
  headerControl?: ReactNode;
  children: ReactNode;
}) {
  return (
    <article
      className={className ? "timeline-card " + className : "timeline-card"}
      aria-label={ariaLabel}
    >
      <div className="timeline-card__header">
        <div className="timeline-card__header-main">
          <div className="timeline-card__title">{title}</div>
          {summary ? (
            <div className="timeline-card__summary">{summary}</div>
          ) : null}
        </div>
        {headerControl || badge ? (
          <div className="timeline-card__header-side">
            {headerControl}
            {badge ? <Badge label={badge.label} tone={badge.tone} /> : null}
          </div>
        ) : null}
      </div>
      {children}
    </article>
  );
}
