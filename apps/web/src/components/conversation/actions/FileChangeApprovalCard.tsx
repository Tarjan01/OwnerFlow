import { Ban, Check, CheckCheck, X } from "lucide-react";
import type { FileChangeApprovalDecision } from "../../../domain";
import { TimelineCardFrame } from "../TimelineCardFrame";
import { actionStatusMeta, useSubmissionState } from "./shared";
import type { FileChangeApprovalAction, RespondAction } from "./types";
import type { FormatPath } from "../../../displayPath";
import { FullPathDetails } from "./FullPathDetails";

export function FileChangeApprovalCard({
  action,
  filePaths,
  onRespondAction,
  formatPath,
}: {
  action: FileChangeApprovalAction;
  filePaths?: string[];
  onRespondAction: RespondAction;
  formatPath?: FormatPath;
}) {
  const { submitting, setSubmitting, error, setError } = useSubmissionState(
    action.id,
    action.status,
  );
  const disabled = submitting || action.status !== "pending";

  const submitDecision = async (decision: FileChangeApprovalDecision) => {
    setSubmitting(true);
    setError(null);

    try {
      await Promise.resolve(
        onRespondAction(action.id, {
          actionKind: action.actionKind,
          response: { decision },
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
          {action.grantRoot ? (
            <code title={action.grantRoot} aria-label={action.grantRoot}>
              {formatPath?.(action.grantRoot) ?? action.grantRoot}
            </code>
          ) : null}
          {action.reason ? <span>{action.reason}</span> : null}
        </span>
      }
      badge={actionStatusMeta(action.status)}
      ariaLabel={action.title}
      className="action-card"
    >
      <div className="timeline-card__content">
        <div className="timeline-card__meta-grid">
          {action.grantRoot ? (
            <div className="timeline-card__meta-row">
              <span className="timeline-card__meta-label">Grant root</span>
              <code
                className="timeline-card__meta-value"
                title={action.grantRoot}
                aria-label={action.grantRoot}
              >
                {formatPath?.(action.grantRoot) ?? action.grantRoot}
              </code>
            </div>
          ) : null}
          {action.reason ? (
            <div className="timeline-card__meta-row">
              <span className="timeline-card__meta-label">Reason</span>
              <span className="timeline-card__meta-value">{action.reason}</span>
            </div>
          ) : null}
          {filePaths?.length ? (
            <div className="timeline-card__meta-row">
              <span className="timeline-card__meta-label">Files to change</span>
              <ul className="timeline-card__path-list">
                {filePaths.map((path) => (
                  <li key={path} className="timeline-card__path">
                    <code
                      className="timeline-card__meta-value"
                      title={path}
                      aria-label={path}
                    >
                      {formatPath?.(path) ?? path}
                    </code>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        {action.grantRoot ? (
          <FullPathDetails path={action.grantRoot} formatPath={formatPath} />
        ) : null}

        <div className="action-card__button-row">
          <button
            type="button"
            className="command-button"
            disabled={disabled}
            onClick={() => void submitDecision("accept")}
          >
            <Check size={16} />
            <span>Accept</span>
          </button>
          <button
            type="button"
            className="command-button"
            disabled={disabled}
            onClick={() => void submitDecision("acceptForSession")}
          >
            <CheckCheck size={16} />
            <span>Accept for session</span>
          </button>
          <button
            type="button"
            className="command-button"
            disabled={disabled}
            onClick={() => void submitDecision("decline")}
          >
            <X size={16} />
            <span>Decline</span>
          </button>
          <button
            type="button"
            className="command-button"
            disabled={disabled}
            onClick={() => void submitDecision("cancel")}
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
