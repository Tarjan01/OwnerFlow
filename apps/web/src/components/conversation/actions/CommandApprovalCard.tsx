import { Ban, Check, CheckCheck, X } from "lucide-react";
import { useState } from "react";
import type {
  CommandExecutionApprovalDecision,
  CommandExecutionApprovalDecisionName,
} from "../../../domain";
import { displayCommand } from "../commandDisplay";
import { TimelineCardFrame } from "../TimelineCardFrame";
import { actionStatusMeta, useSubmissionState } from "./shared";
import type { CommandApprovalAction, RespondAction } from "./types";
import type { FormatPath } from "../../../displayPath";
import { FullPathDetails } from "./FullPathDetails";

const defaultCommandApprovalDecisions: Array<CommandExecutionApprovalDecisionName> =
  [
    "accept",
    "acceptForSession",
    "acceptWithExecpolicyAmendment",
    "applyNetworkPolicyAmendment",
    "decline",
    "cancel",
  ];

function commandDecisionAvailable(
  action: CommandApprovalAction,
  decision: CommandExecutionApprovalDecisionName,
): boolean {
  return action.availableDecisions
    ? action.availableDecisions.includes(decision)
    : defaultCommandApprovalDecisions.includes(decision);
}

export function CommandApprovalCard({
  action,
  onRespondAction,
  formatPath,
}: {
  action: CommandApprovalAction;
  onRespondAction: RespondAction;
  formatPath?: FormatPath;
}) {
  const { submitting, setSubmitting, error, setError } = useSubmissionState(
    action.id,
    action.status,
  );
  const [execpolicyJson, setExecpolicyJson] = useState("{}");
  const [networkJson, setNetworkJson] = useState("{}");

  const disabled = submitting || action.status !== "pending";
  const command = displayCommand(action.command);

  const submitDecision = async (decision: CommandExecutionApprovalDecision) => {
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

  const submitAdvancedDecision = async (
    field: "acceptWithExecpolicyAmendment" | "applyNetworkPolicyAmendment",
  ) => {
    try {
      const parsed = JSON.parse(
        field === "acceptWithExecpolicyAmendment"
          ? execpolicyJson || "{}"
          : networkJson || "{}",
      ) as unknown;
      if (
        field === "applyNetworkPolicyAmendment" &&
        (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      ) {
        setError("Network policy amendment JSON must be an object.");
        return;
      }

      await submitDecision(
        field === "acceptWithExecpolicyAmendment"
          ? {
              acceptWithExecpolicyAmendment: {
                execpolicy_amendment: parsed,
              },
            }
          : {
              applyNetworkPolicyAmendment: {
                network_policy_amendment: parsed as Record<string, unknown>,
              },
            },
      );
    } catch {
      setError("Amendment JSON must be valid JSON.");
    }
  };

  const showsAdvancedDecisions =
    commandDecisionAvailable(action, "acceptWithExecpolicyAmendment") ||
    commandDecisionAvailable(action, "applyNetworkPolicyAmendment");

  return (
    <TimelineCardFrame
      title={action.title}
      badge={actionStatusMeta(action.status)}
      ariaLabel={action.title}
      className="action-card"
    >
      <div className="timeline-card__content">
        <div>
          {command ? (
            <pre className="timeline-card__code">{command}</pre>
          ) : null}
          <div className="timeline-card__meta-grid">
            {action.cwd ? (
              <div className="timeline-card__meta-row">
                <span className="timeline-card__meta-label">Cwd</span>
                <code
                  className="timeline-card__meta-value"
                  title={action.cwd}
                  aria-label={action.cwd}
                >
                  {formatPath?.(action.cwd) ?? action.cwd}
                </code>
              </div>
            ) : null}
            {action.reason ? (
              <div className="timeline-card__meta-row">
                <span className="timeline-card__meta-label">Reason</span>
                <span className="timeline-card__meta-value">
                  {action.reason}
                </span>
              </div>
            ) : null}
          </div>
          {action.cwd ? (
            <FullPathDetails path={action.cwd} formatPath={formatPath} />
          ) : null}
        </div>

        <div className="action-card__button-row">
          {commandDecisionAvailable(action, "accept") ? (
            <button
              type="button"
              className="command-button"
              disabled={disabled}
              onClick={() => void submitDecision("accept")}
            >
              <Check size={16} />
              <span>Accept</span>
            </button>
          ) : null}
          {commandDecisionAvailable(action, "acceptForSession") ? (
            <button
              type="button"
              className="command-button"
              disabled={disabled}
              onClick={() => void submitDecision("acceptForSession")}
            >
              <CheckCheck size={16} />
              <span>Accept for session</span>
            </button>
          ) : null}
          {commandDecisionAvailable(action, "decline") ? (
            <button
              type="button"
              className="command-button"
              disabled={disabled}
              onClick={() => void submitDecision("decline")}
            >
              <X size={16} />
              <span>Decline</span>
            </button>
          ) : null}
          {commandDecisionAvailable(action, "cancel") ? (
            <button
              type="button"
              className="command-button"
              disabled={disabled}
              onClick={() => void submitDecision("cancel")}
            >
              <Ban size={16} />
              <span>Cancel</span>
            </button>
          ) : null}
        </div>

        {showsAdvancedDecisions ? (
          <details className="action-card__advanced">
            <summary>Advanced decisions</summary>
            <div className="timeline-card__stack">
              {commandDecisionAvailable(
                action,
                "acceptWithExecpolicyAmendment",
              ) ? (
                <>
                  <label className="dialog__field">
                    <span>Exec policy amendment JSON</span>
                    <textarea
                      className="text-field text-field--multiline"
                      value={execpolicyJson}
                      rows={4}
                      onChange={(event) =>
                        setExecpolicyJson(event.target.value)
                      }
                      disabled={disabled}
                    />
                  </label>
                  <button
                    type="button"
                    className="command-button"
                    disabled={disabled}
                    onClick={() =>
                      void submitAdvancedDecision(
                        "acceptWithExecpolicyAmendment",
                      )
                    }
                  >
                    <Check size={16} />
                    <span>Accept with exec policy amendment</span>
                  </button>
                </>
              ) : null}
              {commandDecisionAvailable(
                action,
                "applyNetworkPolicyAmendment",
              ) ? (
                <>
                  <label className="dialog__field">
                    <span>Network policy amendment JSON</span>
                    <textarea
                      className="text-field text-field--multiline"
                      value={networkJson}
                      rows={4}
                      onChange={(event) => setNetworkJson(event.target.value)}
                      disabled={disabled}
                    />
                  </label>
                  <button
                    type="button"
                    className="command-button"
                    disabled={disabled}
                    onClick={() =>
                      void submitAdvancedDecision("applyNetworkPolicyAmendment")
                    }
                  >
                    <Check size={16} />
                    <span>Apply network policy amendment</span>
                  </button>
                </>
              ) : null}
            </div>
          </details>
        ) : null}

        {error ? <p className="timeline-card__error">{error}</p> : null}
      </div>
    </TimelineCardFrame>
  );
}
