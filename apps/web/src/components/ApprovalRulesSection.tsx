import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { createClientId } from "../clientIds";
import type {
  ApprovalRulesSnapshot,
  AutomaticCommandApprovalMode,
  AutomaticCommandApprovalSettings,
  GlobalApprovalRule,
  UpdateAutomaticCommandApprovalRequest,
} from "../domain";
import { Badge } from "./Badge";
import { SettingsCollapsibleSection } from "./SettingsCollapsibleSection";

const MAX_TIMEOUT_DELAY_MS = 2_147_483_647;

export function ApprovalRulesSection({
  snapshot,
  automaticCommandApproval,
  onSave,
  onUpdateAutomaticCommandApproval,
}: {
  snapshot: ApprovalRulesSnapshot | null;
  automaticCommandApproval: AutomaticCommandApprovalSettings | null;
  onSave: (rules: GlobalApprovalRule[]) => Promise<ApprovalRulesSnapshot>;
  onUpdateAutomaticCommandApproval: (
    request: UpdateAutomaticCommandApprovalRequest,
  ) => Promise<AutomaticCommandApprovalSettings>;
}) {
  const [rules, setRules] = useState<GlobalApprovalRule[]>([]);
  const [savedRules, setSavedRules] = useState<GlobalApprovalRule[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [effectiveApprovalSettings, setEffectiveApprovalSettings] =
    useState<AutomaticCommandApprovalSettings | null>(automaticCommandApproval);
  const [approvalMode, setApprovalMode] =
    useState<AutomaticCommandApprovalMode>("off");
  const [approvalHours, setApprovalHours] = useState("1");
  const [autoApproveMcpFormConfirmations, setAutoApproveMcpFormConfirmations] =
    useState(false);
  const [modeSaving, setModeSaving] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);
  const [modeSaved, setModeSaved] = useState(false);

  useEffect(() => {
    const next = snapshot?.rules ?? [];
    setRules(next);
    setSavedRules(next);
    setSaveError(snapshot?.error ?? null);
  }, [snapshot]);

  useEffect(() => {
    setEffectiveApprovalSettings(automaticCommandApproval);
    setApprovalMode(automaticCommandApproval?.mode ?? "off");
    setAutoApproveMcpFormConfirmations(
      automaticCommandApproval?.autoApproveMcpFormConfirmations ?? false,
    );
    setApprovalHours("1");
    setModeError(null);
  }, [
    automaticCommandApproval?.autoApproveMcpFormConfirmations,
    automaticCommandApproval?.expiresAt,
    automaticCommandApproval?.mode,
  ]);

  useEffect(() => {
    if (
      effectiveApprovalSettings?.mode !== "timed" ||
      !effectiveApprovalSettings.expiresAt
    ) {
      return;
    }

    const deadline = Date.parse(effectiveApprovalSettings.expiresAt);
    if (!Number.isFinite(deadline)) {
      return;
    }
    const showOff = () => {
      setEffectiveApprovalSettings({
        mode: "off",
        autoApproveMcpFormConfirmations: false,
      });
      setApprovalMode("off");
      setAutoApproveMcpFormConfirmations(false);
      setModeSaved(false);
      setModeError(null);
    };
    let timeoutId: number | undefined;
    const checkDeadline = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        showOff();
      } else {
        timeoutId = window.setTimeout(
          checkDeadline,
          Math.min(remaining, MAX_TIMEOUT_DELAY_MS),
        );
      }
    };
    checkDeadline();
    return () => {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [effectiveApprovalSettings?.expiresAt, effectiveApprovalSettings?.mode]);

  const changed = JSON.stringify(rules) !== JSON.stringify(savedRules);
  const updateRule = (index: number, patch: Partial<GlobalApprovalRule>) => {
    setRules((current) =>
      current.map((rule, ruleIndex) =>
        ruleIndex === index ? { ...rule, ...patch } : rule,
      ),
    );
    setSaved(false);
    setSaveError(null);
  };

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const next = await onSave(rules);
      setRules(next.rules);
      setSavedRules(next.rules);
      setSaved(true);
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : "Approval rule save failed",
      );
    } finally {
      setSaving(false);
    }
  };

  const saveAutomaticApprovalMode = async () => {
    let request: UpdateAutomaticCommandApprovalRequest;
    const autoApproveEligibleForms =
      approvalMode !== "off" && autoApproveMcpFormConfirmations;
    if (approvalMode === "timed") {
      const hours = Number(approvalHours);
      if (!Number.isFinite(hours) || hours <= 0) {
        setModeError("Enter a positive number of hours.");
        setModeSaved(false);
        return;
      }
      request = {
        mode: "timed",
        hours,
        autoApproveMcpFormConfirmations: autoApproveEligibleForms,
      };
    } else {
      request = {
        mode: approvalMode,
        autoApproveMcpFormConfirmations: autoApproveEligibleForms,
      };
    }

    setModeSaving(true);
    setModeError(null);
    setModeSaved(false);
    try {
      const updated = await onUpdateAutomaticCommandApproval(request);
      setEffectiveApprovalSettings(updated);
      setApprovalMode(updated.mode);
      setAutoApproveMcpFormConfirmations(
        updated.autoApproveMcpFormConfirmations ?? false,
      );
      setModeSaved(true);
    } catch (error) {
      setModeError(
        error instanceof Error
          ? error.message
          : "Automatic command approval update failed",
      );
    } finally {
      setModeSaving(false);
    }
  };

  return (
    <SettingsCollapsibleSection
      title="Global Approval Rules"
      status={snapshot?.status ?? "loading"}
      message="Decline rules take priority, then Always ask, then Accept. Global automatic approval also accepts unmatched commands while on. When it is off or expires, saved rules still apply and unmatched commands wait for review. The MCP checkbox auto-accepts forms with one required boolean confirmation; other forms stay manual. Automatic responses require the provider to offer that decision. Changes apply to new requests. File path rules remain manual."
    >
      <div className="approval-rules-editor__mode">
        <label className="dialog__field">
          <span>Automatic command approvals</span>
          <select
            className="text-field"
            aria-label="Automatic command approvals"
            value={approvalMode}
            onChange={(event) => {
              setApprovalMode(
                event.target.value as AutomaticCommandApprovalMode,
              );
              if (event.target.value === "off") {
                setAutoApproveMcpFormConfirmations(false);
              }
              setModeSaved(false);
              setModeError(null);
            }}
            disabled={modeSaving}
          >
            <option value="off">Off (rules only)</option>
            <option value="until-disabled">On until turned off</option>
            <option value="timed">On for a limited time</option>
          </select>
        </label>
        {approvalMode === "timed" ? (
          <label className="dialog__field approval-rules-editor__hours">
            <span>Hours</span>
            <input
              className="text-field"
              type="number"
              min="0.01"
              step="any"
              value={approvalHours}
              onChange={(event) => {
                setApprovalHours(event.target.value);
                setModeSaved(false);
                setModeError(null);
              }}
              aria-label="Automatic approval hours"
              disabled={modeSaving}
            />
          </label>
        ) : null}
        <div className="approval-rules-editor__mode-actions">
          <button
            type="button"
            className="command-button command-button--primary"
            onClick={() => void saveAutomaticApprovalMode()}
            disabled={
              modeSaving ||
              (approvalMode !== "timed" &&
                approvalMode === (effectiveApprovalSettings?.mode ?? "off") &&
                (approvalMode === "off" ||
                  autoApproveMcpFormConfirmations ===
                    (effectiveApprovalSettings?.autoApproveMcpFormConfirmations ??
                      false)))
            }
          >
            {modeSaving ? "Applying..." : "Apply command approval mode"}
          </button>
          <label className="dialog__checkbox">
            <input
              type="checkbox"
              checked={autoApproveMcpFormConfirmations}
              aria-label="Automatically approve eligible MCP form confirmations"
              title="Only forms with one required boolean field are auto-approved."
              onChange={(event) => {
                setAutoApproveMcpFormConfirmations(event.target.checked);
                setModeSaved(false);
                setModeError(null);
              }}
              disabled={modeSaving || approvalMode === "off"}
            />
            <span>Auto-approve eligible MCP confirmations</span>
          </label>
        </div>
        {modeSaved ? <Badge label="Saved" tone="sent" /> : null}
        {approvalMode === "timed" &&
        effectiveApprovalSettings?.mode === "timed" &&
        effectiveApprovalSettings.expiresAt ? (
          <p className="settings-section__meta" role="status">
            Expires at{" "}
            {new Date(effectiveApprovalSettings.expiresAt).toLocaleString()}.
          </p>
        ) : null}
        {modeError ? (
          <p className="settings-banner settings-banner--error" role="alert">
            {modeError}
          </p>
        ) : null}
      </div>
      {rules.length === 0 ? (
        <p className="settings-section__empty">No global approval rules.</p>
      ) : (
        <div className="approval-rules-editor">
          {rules.map((rule, index) => (
            <article className="approval-rules-editor__row" key={rule.id}>
              <div className="approval-rules-editor__fields">
                <label className="dialog__field">
                  <span>Rule type</span>
                  <select
                    className="text-field"
                    value={rule.kind}
                    onChange={(event) =>
                      updateRule(index, {
                        kind: event.target.value as GlobalApprovalRule["kind"],
                      })
                    }
                    disabled={saving}
                  >
                    <option value="command">Command</option>
                    <option value="file-path">File path (manual)</option>
                  </select>
                </label>
                <label className="dialog__field">
                  <span>Decision</span>
                  <select
                    className="text-field"
                    value={rule.decision}
                    onChange={(event) =>
                      updateRule(index, {
                        decision: event.target
                          .value as GlobalApprovalRule["decision"],
                      })
                    }
                    disabled={saving}
                  >
                    <option value="accept">Accept</option>
                    <option value="decline">Decline</option>
                    <option value="manual">Always ask</option>
                  </select>
                </label>
                <label className="dialog__field approval-rules-editor__wide">
                  <span>Regular expression</span>
                  <input
                    className="text-field"
                    value={rule.pattern}
                    onChange={(event) =>
                      updateRule(index, { pattern: event.target.value })
                    }
                    disabled={saving}
                  />
                </label>
                <label className="dialog__field approval-rules-editor__wide">
                  <span>Local reason</span>
                  <input
                    className="text-field"
                    value={rule.reason}
                    onChange={(event) =>
                      updateRule(index, { reason: event.target.value })
                    }
                    disabled={saving}
                  />
                </label>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label={"Remove approval rule " + rule.id}
                title="Remove approval rule"
                onClick={() => {
                  setRules((current) =>
                    current.filter((_, ruleIndex) => ruleIndex !== index),
                  );
                  setSaved(false);
                  setSaveError(null);
                }}
                disabled={saving}
              >
                <Trash2 size={16} />
              </button>
            </article>
          ))}
        </div>
      )}
      <div className="prompt-editor__actions">
        <button
          type="button"
          className="command-button"
          onClick={() => {
            setRules((current) => [
              ...current,
              {
                id: createClientId("approval-rule"),
                kind: "command",
                pattern: "^git\\s+status$",
                decision: "accept",
                reason: "Read-only command",
              },
            ]);
            setSaved(false);
            setSaveError(null);
          }}
          disabled={saving}
        >
          <Plus size={16} />
          <span>Add rule</span>
        </button>
        <button
          type="button"
          className="command-button command-button--primary"
          onClick={() => void save()}
          disabled={saving || !changed}
        >
          {saving ? "Saving..." : "Save approval rules"}
        </button>
        {saved ? <Badge label="Saved" tone="sent" /> : null}
      </div>
      {saveError ? (
        <p className="settings-banner settings-banner--error">{saveError}</p>
      ) : null}
    </SettingsCollapsibleSection>
  );
}
