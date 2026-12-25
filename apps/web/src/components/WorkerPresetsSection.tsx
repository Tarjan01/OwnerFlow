import { Check, Pencil, Plus, RotateCcw, Save, Trash2, X } from "lucide-react";
import { useState } from "react";
import { WORKER_PRESET_INHERIT_OWNER } from "@ownerflow/shared";
import { Badge } from "./Badge";
import { SettingsCollapsibleSection } from "./SettingsCollapsibleSection";
import type {
  ModelCatalogState,
  WorkerPresetCatalogSnapshot,
  WorkerPresetCatalogItem,
  WorkerPresetDeleteRequest,
  WorkerPresetFields,
  WorkerPresetResetRequest,
  WorkerPresetUpdateRequest,
} from "../domain";

type FetchStatus = "loading" | "ready" | "error";

interface WorkerPresetsSectionProps {
  status: FetchStatus;
  snapshot: WorkerPresetCatalogSnapshot | null;
  error: string | null;
  models?: ModelCatalogState;
  onCreate: (request: WorkerPresetFields) => Promise<void>;
  onConfirmDraft: (id: string, expectedUpdatedAt: string) => Promise<void>;
  onUpdate: (
    currentName: string,
    request: WorkerPresetUpdateRequest,
  ) => Promise<void>;
  onDelete: (name: string, request: WorkerPresetDeleteRequest) => Promise<void>;
  onReset: (seedId: string, request: WorkerPresetResetRequest) => Promise<void>;
}

type Confirmation =
  | { kind: "delete"; preset: WorkerPresetCatalogItem }
  | {
      kind: "reset";
      seedId: string;
      name: string;
      expectedUpdatedAt?: string;
    };

const emptyDraft: WorkerPresetFields = {
  name: "",
  model: WORKER_PRESET_INHERIT_OWNER,
  effort: WORKER_PRESET_INHERIT_OWNER,
  prompt: "",
  ownerDescription: "",
  workspaceAccess: "read-only",
};

function parseOptionalTokenLimit(value: string): number | undefined {
  const trimmed = value.trim();
  return trimmed ? Number(trimmed) : undefined;
}

function fieldsForSave(fields: WorkerPresetFields): WorkerPresetFields {
  const {
    modelContextWindow,
    modelAutoCompactTokenLimit,
    ownerDescription,
    ...baseFields
  } = fields;
  return {
    ...baseFields,
    ...(ownerDescription?.trim()
      ? { ownerDescription: ownerDescription.trim() }
      : {}),
    ...(modelContextWindow === undefined ? {} : { modelContextWindow }),
    ...(modelAutoCompactTokenLimit === undefined
      ? {}
      : { modelAutoCompactTokenLimit }),
  };
}

function choiceLabel(value: string): string {
  return value === WORKER_PRESET_INHERIT_OWNER ? "Inherit Owner" : value;
}

function previewPrompt(prompt: string): string {
  const value = prompt.trim().replace(/\s+/g, " ");
  return value.length > 120 ? value.slice(0, 117) + "..." : value;
}

export function WorkerPresetsSection({
  status,
  snapshot,
  error,
  models,
  onCreate,
  onConfirmDraft,
  onUpdate,
  onDelete,
  onReset,
}: WorkerPresetsSectionProps) {
  const [editingPreset, setEditingPreset] =
    useState<WorkerPresetCatalogItem | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<WorkerPresetFields>(emptyDraft);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const setField = <K extends keyof WorkerPresetFields>(
    key: K,
    value: WorkerPresetFields[K],
  ) => setDraft((current) => ({ ...current, [key]: value }));

  const startCreate = () => {
    setEditingPreset(null);
    setDraft(emptyDraft);
    setCreating(true);
    setLocalError(null);
  };

  const startEdit = (preset: WorkerPresetCatalogItem) => {
    setCreating(false);
    setEditingPreset(preset);
    setDraft({
      name: preset.name,
      model: preset.model,
      effort: preset.effort,
      prompt: preset.prompt,
      ownerDescription: preset.ownerDescription ?? "",
      workspaceAccess: preset.workspaceAccess,
      ...(preset.modelContextWindow === undefined
        ? {}
        : { modelContextWindow: preset.modelContextWindow }),
      ...(preset.modelAutoCompactTokenLimit === undefined
        ? {}
        : { modelAutoCompactTokenLimit: preset.modelAutoCompactTokenLimit }),
    });
    setLocalError(null);
  };

  const cancelEdit = () => {
    setCreating(false);
    setEditingPreset(null);
    setLocalError(null);
  };

  const save = async () => {
    setSaving(true);
    setLocalError(null);
    try {
      if (editingPreset) {
        await onUpdate(editingPreset.name, {
          ...fieldsForSave(draft),
          expectedUpdatedAt: editingPreset.updatedAt,
        });
      } else {
        await onCreate(fieldsForSave(draft));
      }
      cancelEdit();
    } catch (saveError) {
      setLocalError(
        saveError instanceof Error ? saveError.message : "Preset save failed",
      );
    } finally {
      setSaving(false);
    }
  };

  const confirmDraft = async (id: string, expectedUpdatedAt: string) => {
    setSaving(true);
    setLocalError(null);
    try {
      await onConfirmDraft(id, expectedUpdatedAt);
    } catch (confirmError) {
      setLocalError(
        confirmError instanceof Error
          ? confirmError.message
          : "Preset confirmation failed",
      );
    } finally {
      setSaving(false);
    }
  };

  const confirmAction = async () => {
    if (!confirmation) {
      return;
    }
    setSaving(true);
    setLocalError(null);
    try {
      if (confirmation.kind === "delete") {
        await onDelete(confirmation.preset.name, {
          expectedUpdatedAt: confirmation.preset.updatedAt,
        });
      } else {
        await onReset(confirmation.seedId, {
          ...(confirmation.expectedUpdatedAt
            ? { expectedUpdatedAt: confirmation.expectedUpdatedAt }
            : {}),
        });
      }
      setConfirmation(null);
    } catch (actionError) {
      setLocalError(
        actionError instanceof Error
          ? actionError.message
          : "Preset update failed",
      );
    } finally {
      setSaving(false);
    }
  };

  const modelOptions = models?.status === "ready" ? models.models : [];
  const visibleModels = modelOptions.filter((model) => !model.hidden);
  const selectedModel = modelOptions.find(
    (model) => model.model === draft.model,
  );
  const effortOptions =
    draft.model === WORKER_PRESET_INHERIT_OWNER
      ? Array.from(
          new Set(
            modelOptions.flatMap((model) =>
              model.supportedReasoningEfforts.map(
                (entry) => entry.reasoningEffort,
              ),
            ),
          ),
        ).sort()
      : (selectedModel?.supportedReasoningEfforts.map(
          (entry) => entry.reasoningEffort,
        ) ?? []);
  const currentModelOptionMissing =
    draft.model !== WORKER_PRESET_INHERIT_OWNER &&
    !visibleModels.some((model) => model.model === draft.model);

  return (
    <SettingsCollapsibleSection
      title="Worker Presets"
      status={
        error || localError
          ? "error"
          : status !== "ready"
            ? status
            : snapshot?.presets.length === 0 &&
                snapshot.pendingPresets.length === 0
              ? "empty"
              : "available"
      }
    >
      <div className="worker-presets__header-actions">
        <button
          type="button"
          className="icon-button"
          aria-label="Add Worker preset"
          title="Add Worker preset"
          onClick={startCreate}
          disabled={status !== "ready" || saving}
        >
          <Plus size={17} />
        </button>
      </div>

      {error ? (
        <p className="settings-banner settings-banner--error">{error}</p>
      ) : null}
      {localError ? (
        <p className="settings-banner settings-banner--error">{localError}</p>
      ) : null}
      {status === "loading" && !snapshot ? (
        <p className="settings-section__empty">Loading Worker presets...</p>
      ) : null}
      {status === "error" && !snapshot ? (
        <p className="settings-section__empty">
          Worker presets are unavailable.
        </p>
      ) : null}

      {snapshot?.pendingPresets.length ? (
        <section
          className="worker-preset-pending"
          aria-label="Pending Worker presets"
        >
          <h3>Pending confirmation</h3>
          {snapshot.pendingPresets.map((preset) => (
            <article className="worker-preset-row" key={preset.id}>
              <div className="worker-preset-row__content">
                <strong>{preset.name}</strong>
                <p className="worker-preset-row__meta">
                  {choiceLabel(preset.model)} · {choiceLabel(preset.effort)} ·{" "}
                  {preset.workspaceAccess}
                </p>
                <p className="worker-preset-row__prompt">
                  {previewPrompt(preset.prompt)}
                </p>
              </div>
              <div className="worker-preset-row__actions">
                <button
                  type="button"
                  className="command-button command-button--primary"
                  onClick={() => void confirmDraft(preset.id, preset.updatedAt)}
                  disabled={saving}
                >
                  <Check size={15} />
                  Confirm preset
                </button>
              </div>
            </article>
          ))}
        </section>
      ) : null}

      {creating || editingPreset ? (
        <div className="worker-preset-editor" aria-label="Worker preset editor">
          <label>
            <span>Name</span>
            <input
              className="text-field"
              value={draft.name}
              onChange={(event) => setField("name", event.target.value)}
              disabled={saving}
            />
          </label>
          <label>
            <span>Model</span>
            <select
              className="text-field"
              value={draft.model}
              onChange={(event) => setField("model", event.target.value)}
              disabled={saving}
            >
              <option value={WORKER_PRESET_INHERIT_OWNER}>Inherit Owner</option>
              {currentModelOptionMissing ? (
                <option value={draft.model}>{draft.model}</option>
              ) : null}
              {visibleModels.map((model) => (
                <option key={model.model} value={model.model}>
                  {model.displayName || model.model}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Reasoning effort</span>
            <select
              className="text-field"
              value={draft.effort}
              onChange={(event) => setField("effort", event.target.value)}
              disabled={saving}
            >
              <option value={WORKER_PRESET_INHERIT_OWNER}>Inherit Owner</option>
              {draft.effort !== WORKER_PRESET_INHERIT_OWNER &&
              !effortOptions.includes(draft.effort) ? (
                <option value={draft.effort}>{draft.effort}</option>
              ) : null}
              {effortOptions.map((effort) => (
                <option key={effort} value={effort}>
                  {effort}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Workspace access</span>
            <select
              className="text-field"
              value={draft.workspaceAccess}
              onChange={(event) =>
                setField(
                  "workspaceAccess",
                  event.target.value as WorkerPresetFields["workspaceAccess"],
                )
              }
              disabled={saving}
            >
              <option value="read-only">Read only</option>
              <option value="workspace-write">Workspace write</option>
            </select>
          </label>
          <label>
            <span>Context window (tokens)</span>
            <input
              className="text-field"
              type="number"
              min={1}
              step={1}
              value={draft.modelContextWindow ?? ""}
              onChange={(event) =>
                setField(
                  "modelContextWindow",
                  parseOptionalTokenLimit(event.target.value),
                )
              }
              disabled={saving}
            />
          </label>
          <label>
            <span>Auto compact limit (tokens)</span>
            <input
              className="text-field"
              type="number"
              min={1}
              max={1_000_000}
              step={1}
              value={draft.modelAutoCompactTokenLimit ?? ""}
              onChange={(event) =>
                setField(
                  "modelAutoCompactTokenLimit",
                  parseOptionalTokenLimit(event.target.value),
                )
              }
              disabled={saving}
            />
          </label>
          <label className="worker-preset-editor__prompt">
            <span>Owner description</span>
            <textarea
              className="prompt-editor__input"
              value={draft.ownerDescription ?? ""}
              onChange={(event) =>
                setField("ownerDescription", event.target.value)
              }
              rows={3}
              disabled={saving}
            />
          </label>
          <label className="worker-preset-editor__prompt">
            <span>Prompt</span>
            <textarea
              className="prompt-editor__input"
              value={draft.prompt}
              onChange={(event) => setField("prompt", event.target.value)}
              rows={10}
              disabled={saving}
            />
          </label>
          <div className="worker-preset-editor__actions">
            <button
              type="button"
              className="command-button command-button--primary"
              onClick={() => void save()}
              disabled={saving}
            >
              <Save size={15} />
              {saving ? "Saving..." : "Save preset"}
            </button>
            <button
              type="button"
              className="command-button"
              onClick={cancelEdit}
              disabled={saving}
            >
              <X size={15} />
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {snapshot?.presets.length ? (
        <div className="worker-preset-list">
          {snapshot.presets.map((preset) => (
            <article className="worker-preset-row" key={preset.name}>
              <div className="worker-preset-row__content">
                <div className="worker-preset-row__title">
                  <strong>{preset.name}</strong>
                  <Badge
                    label={preset.origin === "seed" ? "Seed" : "Custom"}
                    tone="status"
                  />
                </div>
                <p className="worker-preset-row__meta">
                  {choiceLabel(preset.model)} · {choiceLabel(preset.effort)} ·{" "}
                  {preset.workspaceAccess}
                  {preset.modelContextWindow === undefined
                    ? ""
                    : ` · context ${preset.modelContextWindow} tokens`}
                  {preset.modelAutoCompactTokenLimit === undefined
                    ? ""
                    : ` · compact ${preset.modelAutoCompactTokenLimit} tokens`}
                </p>
                <p className="worker-preset-row__prompt">
                  {preset.ownerDescription
                    ? `Owner: ${previewPrompt(preset.ownerDescription)}`
                    : null}
                </p>
                <p className="worker-preset-row__prompt">
                  {previewPrompt(preset.prompt)}
                </p>
              </div>
              <div className="worker-preset-row__actions">
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Edit ${preset.name}`}
                  title="Edit preset"
                  onClick={() => startEdit(preset)}
                  disabled={saving}
                >
                  <Pencil size={16} />
                </button>
                {preset.seedId ? (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Reset ${preset.name}`}
                    title="Reset to shipped seed"
                    onClick={() =>
                      setConfirmation({
                        kind: "reset",
                        seedId: preset.seedId!,
                        name: preset.name,
                        expectedUpdatedAt: preset.updatedAt,
                      })
                    }
                    disabled={saving}
                  >
                    <RotateCcw size={16} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Delete ${preset.name}`}
                  title="Delete preset"
                  onClick={() => setConfirmation({ kind: "delete", preset })}
                  disabled={saving}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : snapshot && !creating && !editingPreset ? (
        <p className="settings-section__empty">No Worker presets.</p>
      ) : null}

      {snapshot?.seeds.some((seed) => !seed.present) ? (
        <div className="worker-preset-seeds" aria-label="Deleted seed presets">
          <h3>Deleted seed presets</h3>
          {snapshot.seeds
            .filter((seed) => !seed.present)
            .map((seed) => (
              <div className="worker-preset-seed" key={seed.seedId}>
                <span>{seed.name}</span>
                <button
                  type="button"
                  className="command-button"
                  onClick={() =>
                    setConfirmation({
                      kind: "reset",
                      seedId: seed.seedId,
                      name: seed.name,
                    })
                  }
                  disabled={saving}
                >
                  <RotateCcw size={15} />
                  Restore
                </button>
              </div>
            ))}
        </div>
      ) : null}

      {confirmation ? (
        <div
          className="worker-preset-confirmation"
          role="alertdialog"
          aria-label={
            confirmation.kind === "delete"
              ? "Confirm preset deletion"
              : "Confirm preset reset"
          }
        >
          {confirmation.kind === "delete" ? (
            <>
              <h3>Delete {confirmation.preset.name}?</h3>
              <p>
                {confirmation.preset.workers.length} existing Worker
                {confirmation.preset.workers.length === 1 ? "" : "s"} use this
                preset.
              </p>
              {confirmation.preset.workers.length ? (
                <ul>
                  {confirmation.preset.workers.map((worker) => (
                    <li key={worker.projectId + ":" + worker.workerId}>
                      {worker.projectName} / {worker.workerName} (
                      {worker.workerId})
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : (
            <h3>Restore {confirmation.name} to its shipped preset?</h3>
          )}
          <div className="worker-preset-editor__actions">
            <button
              type="button"
              className="command-button command-button--primary"
              onClick={() => void confirmAction()}
              disabled={saving}
            >
              {confirmation.kind === "delete"
                ? "Delete preset"
                : "Restore preset"}
            </button>
            <button
              type="button"
              className="command-button"
              onClick={() => setConfirmation(null)}
              disabled={saving}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </SettingsCollapsibleSection>
  );
}
