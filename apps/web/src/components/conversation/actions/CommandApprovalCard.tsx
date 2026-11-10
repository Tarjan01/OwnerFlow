import { Ban, Check, CheckCheck, X } from "lucide-react";
import { useState } from "react";
import type {
  CommandExecutionApprovalDecision,
  CommandExecutionApprovalDecisionName,
} from "../../../domain";
import { TimelineCardFrame } from "../TimelineCardFrame";
import { actionStatusMeta, useSubmissionState } from "./shared";
import type { CommandApprovalAction, RespondAction } from "./types";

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
  overlay = false,
}: {
  action: CommandApprovalAction;
  onRespondAction: RespondAction;
  overlay?: boolean;
}) {
  const { submitting, setSubmitting, error, setError } = useSubmissionState(
    action.id,
    action.status,
  );
  const [execpolicyJson, setExecpolicyJson] = useState("{}");
  const [networkJson, setNetworkJson] = useState("{}");

  const disabled = submitting || action.status !== "pending";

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
  const commandSummary =
    overlay && action.command
      ? action.command.split(/\r?\n/, 1)[0] +
        (action.command.includes("\n") ? " …" : "")
      : action.command;

  return (
    <TimelineCardFrame
      title={action.title}
      summary={
        <span className="timeline-card__inline-summary">
          {commandSummary ? <code>{commandSummary}</code> : null}
          {action.cwd ? <code>{action.cwd}</code> : null}
          {action.reason ? <span>{action.reason}</span> : null}
        </span>
      }
      badge={actionStatusMeta(action.status)}
      ariaLabel={action.title}
      className={overlay ? "action-card action-card--overlay" : "action-card"}
      style={
        overlay
          ? {
              height: "100%",
              flex: "1 1 auto",
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }
          : undefined
      }
    >
      <div
        className="timeline-card__content"
        style={
          overlay
            ? {
                minHeight: 0,
                flex: "1 1 auto",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              }
            : undefined
        }
      >
        <div
          style={
            overlay
              ? {
                  minHeight: 0,
                  flex: "1 1 auto",
                  overflow: "auto",
                }
              : undefined
          }
        >
          {action.command ? (
            <pre className="timeline-card__code">{action.command}</pre>
          ) : null}
          <div className="timeline-card__meta-grid">
            {action.cwd ? (
              <div className="timeline-card__meta-row">
                <span className="timeline-card__meta-label">Cwd</span>
                <code className="timeline-card__meta-value">{action.cwd}</code>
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
        </div>

        <div
          className="action-card__button-row"
          style={
            overlay
              ? {
                  flex: "0 0 auto",
                  padding: "8px 0",
                  background: "var(--surface)",
                }
              : undefined
          }
        >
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
