import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Badge, type BadgeTone } from "../../Badge";

export function AuxiliarySection({
  title,
  ariaLabel,
  count,
  badge,
  className,
  defaultOpen,
  children,
}: {
  title: string;
  ariaLabel: string;
  count?: number;
  badge?: { label: string; tone: BadgeTone };
  className?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={
        className ? "auxiliary-section " + className : "auxiliary-section"
      }
      aria-label={ariaLabel}
    >
      <details open={defaultOpen}>
        <summary className="auxiliary-section__summary">
          <span className="auxiliary-section__summary-main">
            <ChevronRight size={16} aria-hidden="true" />
            <strong>{title}</strong>
            {count !== undefined ? (
              <span className="auxiliary-section__count">{count}</span>
            ) : null}
          </span>
          {badge ? <Badge label={badge.label} tone={badge.tone} /> : null}
        </summary>
        <div className="auxiliary-section__body">{children}</div>
      </details>
    </section>
  );
}
