import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import type { PermissionsApprovalResponse } from "../../../domain";
import { TimelineCardFrame } from "../TimelineCardFrame";
import { actionStatusMeta, useSubmissionState } from "./shared";
import type { PermissionsApprovalAction, RespondAction } from "./types";
import type { FormatPath } from "../../../displayPath";
import { FullPathDetails } from "./FullPathDetails";

export function PermissionsApprovalCard({
  action,
  onRespondAction,
  formatPath,
}: {
  action: PermissionsApprovalAction;
  onRespondAction: RespondAction;
  formatPath?: FormatPath;
}) {
  const { submitting, setSubmitting, error, setError } = useSubmissionState(
    action.id,
    action.status,
  );
  const [scope, setScope] =
    useState<PermissionsApprovalResponse["scope"]>("turn");
  const disabled = submitting || action.status !== "pending";

  useEffect(() => {
    setScope("turn");
  }, [action.id]);

  const submit = async () => {
    setSubmitting(true);
    setError(null);

    try {
      await Promise.resolve(
        onRespondAction(action.id, {
          actionKind: action.actionKind,
          response: {
            permissions: {
              network: action.permissions.network ?? undefined,
              fileSystem: action.permissions.fileSystem ?? undefined,
            },
            scope,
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
          <span title={action.cwd} aria-label={action.cwd}>
            {formatPath?.(action.cwd) ?? action.cwd}
          </span>
          {action.reason ? <span>{action.reason}</span> : null}
        </span>
      }
      badge={actionStatusMeta(action.status)}
      ariaLabel={action.title}
      className="action-card"
    >
      <div className="timeline-card__content">
        <pre className="timeline-card__detail">
          {JSON.stringify(action.permissions, null, 2)}
        </pre>
        <FullPathDetails path={action.cwd} formatPath={formatPath} />

        <fieldset className="action-card__scope">
          <legend>Scope</legend>
          <label>
            <input
              type="radio"
              name={action.id + "-scope"}
              value="turn"
              checked={scope === "turn"}
              disabled={disabled}
              onChange={() => setScope("turn")}
            />
            <span>Turn</span>
          </label>
          <label>
            <input
              type="radio"
              name={action.id + "-scope"}
              value="session"
              checked={scope === "session"}
              disabled={disabled}
              onChange={() => setScope("session")}
            />
            <span>Session</span>
          </label>
        </fieldset>

        <div className="action-card__button-row">
          <button
            type="button"
            className="command-button command-button--primary"
            disabled={disabled}
            onClick={() => void submit()}
          >
            <Check size={16} />
            <span>Approve</span>
          </button>
        </div>

        {error ? <p className="timeline-card__error">{error}</p> : null}
      </div>
    </TimelineCardFrame>
  );
}
