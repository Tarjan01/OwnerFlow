import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import type { BadgeTone } from "./Badge";
import { Badge } from "./Badge";

function statusTone(status: string): BadgeTone {
  switch (status) {
    case "available":
    case "ready":
      return "sent";
    case "error":
      return "failed";
    default:
      return "status";
  }
}

export function settingsStatusLabel(status: string): string {
  switch (status) {
    case "available":
      return "Available";
    case "empty":
      return "Empty";
    case "unavailable":
      return "Unavailable";
    case "error":
      return "Error";
    case "loading":
      return "Loading";
    case "ready":
      return "Ready";
    default:
      return status;
  }
}

export function SettingsCollapsibleSection({
  title,
  status,
  message,
  children,
  headingLevel = 2,
}: {
  title: string;
  status: string;
  message?: string;
  children: ReactNode;
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";

  return (
    <section className="settings-section" aria-label={title}>
      <details>
        <summary className="settings-section__summary">
          <span className="settings-section__summary-title">
            <ChevronRight size={16} aria-hidden="true" />
            <Heading>{title}</Heading>
          </span>
          <Badge
            label={settingsStatusLabel(status)}
            tone={statusTone(status)}
          />
        </summary>
        {message ? <p className="settings-section__note">{message}</p> : null}
        <div className="settings-section__body">{children}</div>
      </details>
    </section>
  );
}
