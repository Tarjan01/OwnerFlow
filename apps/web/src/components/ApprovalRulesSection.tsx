import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { createClientId } from "../clientIds";
import type { ApprovalRulesSnapshot, GlobalApprovalRule } from "../domain";
import { Badge } from "./Badge";
import { SettingsCollapsibleSection } from "./SettingsCollapsibleSection";

export function ApprovalRulesSection({
  snapshot,
  onSave,
}: {
  snapshot: ApprovalRulesSnapshot | null;
  onSave: (rules: GlobalApprovalRule[]) => Promise<ApprovalRulesSnapshot>;
}) {
  const [rules, setRules] = useState<GlobalApprovalRule[]>([]);
  const [savedRules, setSavedRules] = useState<GlobalApprovalRule[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const next = snapshot?.rules ?? [];
    setRules(next);
    setSavedRules(next);
    setSaveError(snapshot?.error ?? null);
  }, [snapshot]);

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

  return (
    <SettingsCollapsibleSection
      title="Global Approval Rules"
      status={snapshot?.status ?? "loading"}
      message="Command rules are evaluated by Coordinator before the approval card. File path rules are stored for later path-aware matching and remain manual."
    >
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
