import { Ban, Check, ExternalLink, X } from "lucide-react";
import { TimelineCardFrame } from "../TimelineCardFrame";
import { actionStatusMeta, useSubmissionState } from "./shared";
import type { McpUrlAction, RespondAction } from "./types";

export function McpUrlActionCard({
  action,
  onRespondAction,
}: {
  action: McpUrlAction;
  onRespondAction: RespondAction;
}) {
  const { submitting, setSubmitting, error, setError } = useSubmissionState(
    action.id,
    action.status,
  );
  const disabled = submitting || action.status !== "pending";

  const submit = async (decision: "accept" | "decline" | "cancel") => {
    setSubmitting(true);
    setError(null);

    try {
      await Promise.resolve(
        onRespondAction(action.id, {
          actionKind: action.actionKind,
          response: {
            action: decision,
            content: null,
            _meta: action._meta ?? null,
          },
        }),
      );
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : "Response failed",
      );
      setSubmitting(false);
    }
  };

  return (
    <TimelineCardFrame
      title={action.title}
      summary={
        <span className="timeline-card__inline-summary">
          <span>{action.serverName}</span>
          <code>{action.url}</code>
        </span>
      }
      badge={actionStatusMeta(action.status)}
      ariaLabel={action.title}
      className="action-card"
    >
      <div className="timeline-card__content">
        <div className="timeline-card__meta-grid">
          <div className="timeline-card__meta-row">
            <span className="timeline-card__meta-label">Server</span>
            <span className="timeline-card__meta-value">
              {action.serverName}
            </span>
          </div>
          {action.message ? (
            <div className="timeline-card__meta-row">
              <span className="timeline-card__meta-label">Message</span>
              <span className="timeline-card__meta-value">
                {action.message}
              </span>
            </div>
          ) : null}
          <div className="timeline-card__meta-row">
            <span className="timeline-card__meta-label">URL</span>
            <code className="timeline-card__meta-value">{action.url}</code>
          </div>
        </div>

        <div className="action-card__button-row">
          <button
            type="button"
            className="command-button"
            disabled={disabled}
            onClick={() => {
              window.open(action.url, "_blank", "noopener,noreferrer");
            }}
          >
            <ExternalLink size={16} />
            <span>Open URL</span>
          </button>
          <button
            type="button"
            className="command-button command-button--primary"
            disabled={disabled}
            onClick={() => void submit("accept")}
          >
            <Check size={16} />
            <span>Accept</span>
          </button>
          <button
            type="button"
            className="command-button"
            disabled={disabled}
            onClick={() => void submit("decline")}
          >
            <X size={16} />
            <span>Decline</span>
          </button>
          <button
            type="button"
            className="command-button"
            disabled={disabled}
            onClick={() => void submit("cancel")}
          >
            <Ban size={16} />
            <span>Cancel</span>
          </button>
        </div>

        {error ? <p className="timeline-card__error">{error}</p> : null}
      </div>
    </TimelineCardFrame>
  );
}
