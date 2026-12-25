import { useEffect, useId, useMemo, useState } from "react";
import {
  getPromptPresetCatalog,
  ownerPresetCatalog,
  resolveAgentDraft,
} from "../../agentCatalog";
import { createClientId } from "../../clientIds";
import {
  findModelByValue,
  getDefaultEffort,
  getDefaultModel,
  getEffortSelectOptions,
  getModelSelectOptions,
  resolveEffortSelection,
} from "../../modelCatalog";
import type {
  CreateOwnerRequest,
  ModelCatalogState,
  Project,
  PromptCatalogSnapshot,
  RetainedWorktree,
} from "../../domain";
import { DialogFrame } from "./DialogFrame";
import { formatDisplayPath } from "../../displayPath";

function retainedWorktreeStatusLabel(worktree: RetainedWorktree): string {
  if (worktree.removed) return "Removed";
  if (!worktree.status) return "Status not checked";
  if (worktree.status.availability !== "available") {
    return worktree.status.availability;
  }
  if (worktree.status.clean === null) return "Status not checked";
  return worktree.status.clean ? "Clean" : "Changed";
}

const sourceCheckoutOptionValue = "__source_checkout__";

interface AddOwnerDialogProps {
  open: boolean;
  liveMode?: boolean;
  project?: Project;
  homeDirectory?: string;
  modelCatalog?: ModelCatalogState;
  promptCatalog?: PromptCatalogSnapshot | null;
  onClose: () => void;
  onAddOwner: (values: {
    clientCreateOwnerId: string;
    model?: string;
    effort?: string;
    modelAutoCompactTokenLimit?: number;
    presetId?: string;
    name: string;
    prompt: string;
    worktree: CreateOwnerRequest["worktree"];
  }) => Promise<void> | void;
}

export function AddOwnerDialog({
  open,
  liveMode = false,
  project,
  homeDirectory,
  modelCatalog,
  promptCatalog,
  onClose,
  onAddOwner,
}: AddOwnerDialogProps) {
  const modelId = useId();
  const presetIdId = useId();
  const nameId = useId();
  const promptId = useId();
  const effortId = useId();
  const compactLimitId = useId();
  const worktreeId = useId();
  const customPresetId = "custom";
  const [selectedModel, setSelectedModel] = useState("");
  const [selectedEffort, setSelectedEffort] = useState("");
  const [modelAutoCompactTokenLimit, setModelAutoCompactTokenLimit] =
    useState("");
  const [selectedWorktree, setSelectedWorktree] = useState<
    CreateOwnerRequest["worktree"]
  >({ kind: "new" });
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [selectedPresetId, setSelectedPresetId] = useState(
    ownerPresetCatalog[0]?.id ?? customPresetId,
  );
  const [attemptId, setAttemptId] = useState("");
  const [errors, setErrors] = useState<{
    model?: string;
    effort?: string;
    modelAutoCompactTokenLimit?: string;
    name?: string;
    prompt?: string;
    submit?: string;
  }>({});
  const [submitting, setSubmitting] = useState(false);

  const ownerPresets = useMemo(
    () =>
      liveMode
        ? getPromptPresetCatalog("owner", promptCatalog)
        : ownerPresetCatalog,
    [liveMode, promptCatalog],
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    setSelectedModel("");
    setSelectedEffort("");
    setModelAutoCompactTokenLimit("");
    setSelectedWorktree({ kind: "new" });
    const preset = ownerPresets[0];
    setSelectedPresetId(preset?.id ?? customPresetId);
    setName(preset?.name ?? "");
    setPrompt(preset?.prompt ?? "");
    setAttemptId(createClientId("owner-create"));
    setErrors({});
    setSubmitting(false);
  }, [liveMode, open, ownerPresets]);

  useEffect(() => {
    if (!open || !liveMode || modelCatalog?.status !== "ready") {
      return;
    }

    const currentModel = findModelByValue(modelCatalog, selectedModel);
    const nextModel =
      currentModel?.model ?? getDefaultModel(modelCatalog)?.model ?? "";
    if (nextModel !== selectedModel) {
      setSelectedModel(nextModel);
    }
    const nextEffort = resolveEffortSelection(
      modelCatalog,
      nextModel,
      selectedEffort,
    );
    if (nextEffort.available && nextEffort.value !== selectedEffort) {
      setSelectedEffort(nextEffort.value);
    }
  }, [liveMode, modelCatalog, open, selectedEffort, selectedModel]);

  if (!open) {
    return null;
  }

  const activePreset =
    selectedPresetId === customPresetId
      ? undefined
      : ownerPresets.find((preset) => preset.id === selectedPresetId);
  const modelOptions = getModelSelectOptions(modelCatalog, selectedModel);
  const effortOptions = getEffortSelectOptions(
    modelCatalog,
    selectedModel,
    selectedEffort,
  );
  const selectedEffortSelection = resolveEffortSelection(
    modelCatalog,
    selectedModel,
    selectedEffort,
  );
  const liveModelStatus = modelCatalog?.status ?? "loading";
  const liveModelError =
    liveModelStatus === "error"
      ? (modelCatalog?.error ?? "Model catalog is not available.")
      : undefined;
  const canSubmitLiveModel =
    liveModelStatus === "ready" &&
    Boolean(selectedModel) &&
    selectedEffortSelection.available;
  const activeOwnerWorktreePaths = new Set(
    project?.agents
      .filter((agent) => agent.kind === "owner" && agent.worktreePath)
      .map((agent) => agent.worktreePath),
  );
  const retainedWorktrees = project?.retainedWorktrees ?? [];

  const handlePresetChange = (value: string) => {
    setSelectedPresetId(value);
    setAttemptId(createClientId("owner-create"));

    if (value === customPresetId) {
      setName("");
      setPrompt("");
      return;
    }

    const preset = ownerPresets.find((entry) => entry.id === value);

    if (preset) {
      setName(preset.name);
      setPrompt(preset.prompt);
    }
  };

  const submit = async () => {
    const nextName = name.trim();
    const nextPrompt = prompt.trim();
    const nextErrors: {
      model?: string;
      effort?: string;
      modelAutoCompactTokenLimit?: string;
      name?: string;
      prompt?: string;
    } = {};

    if (liveMode && !canSubmitLiveModel) {
      nextErrors.model =
        liveModelStatus === "loading"
          ? "Model catalog is still loading."
          : (liveModelError ?? "No models are available.");
    }
    if (liveMode && !selectedEffortSelection.available) {
      nextErrors.effort = selectedEffortSelection.value
        ? "Selected reasoning effort is unavailable."
        : "Reasoning effort is required.";
    }
    if (!nextName) {
      nextErrors.name = "Name is required.";
    }

    if (!nextPrompt) {
      nextErrors.prompt = "Prompt is required.";
    }

    const compactLimit = modelAutoCompactTokenLimit.trim()
      ? Number(modelAutoCompactTokenLimit)
      : undefined;
    if (
      compactLimit !== undefined &&
      (!Number.isSafeInteger(compactLimit) ||
        compactLimit < 1 ||
        compactLimit > 1_000_000)
    ) {
      nextErrors.modelAutoCompactTokenLimit =
        "Auto-compact limit must be an integer from 1 to 1,000,000.";
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    setErrors({});
    setSubmitting(true);

    try {
      const resolved = resolveAgentDraft({
        kind: "owner",
        presetId: activePreset?.id,
        catalog: promptCatalog,
        name: nextName,
        prompt: nextPrompt,
      });
      await Promise.resolve(
        onAddOwner({
          clientCreateOwnerId: attemptId || createClientId("owner-create"),
          ...(liveMode
            ? { model: selectedModel, effort: selectedEffortSelection.value }
            : {}),
          ...(liveMode && compactLimit !== undefined
            ? { modelAutoCompactTokenLimit: compactLimit }
            : {}),
          ...resolved,
          worktree: selectedWorktree,
        }),
      );
      onClose();
    } catch (error) {
      setErrors({
        submit: error instanceof Error ? error.message : "Add Owner failed",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogFrame
      title="Add Owner"
      onClose={() => {
        if (!submitting) {
          onClose();
        }
      }}
    >
      <div className="dialog__body">
        {liveMode ? (
          <label className="dialog__field" htmlFor={modelId}>
            <span>Model</span>
            {liveModelStatus === "ready" ? (
              <select
                id={modelId}
                className="text-field"
                value={selectedModel}
                onChange={(event) => {
                  const nextModel = event.target.value;
                  setSelectedModel(nextModel);
                  setSelectedEffort(
                    getDefaultEffort(modelCatalog, nextModel) ?? "",
                  );
                  setAttemptId(createClientId("owner-create"));
                }}
                disabled={submitting}
              >
                {modelOptions.map((option) => (
                  <option
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled}
                  >
                    {option.label}
                  </option>
                ))}
              </select>
            ) : liveModelStatus === "loading" ? (
              <small className="dialog__hint">Loading models...</small>
            ) : liveModelStatus === "empty" ? (
              <small className="dialog__hint">No models available.</small>
            ) : (
              <small className="dialog__error">{liveModelError}</small>
            )}
            {errors.model ? (
              <small className="dialog__error">{errors.model}</small>
            ) : null}
          </label>
        ) : null}

        {liveMode ? (
          <label className="dialog__field" htmlFor={effortId}>
            <span>Reasoning effort</span>
            {liveModelStatus === "ready" ? (
              <>
                <select
                  id={effortId}
                  className="text-field"
                  value={selectedEffortSelection.value}
                  onChange={(event) => {
                    setSelectedEffort(event.target.value);
                    setAttemptId(createClientId("owner-create"));
                  }}
                  disabled={submitting || effortOptions.length === 0}
                >
                  {effortOptions.map((option) => (
                    <option
                      key={option.value}
                      value={option.value}
                      disabled={option.disabled}
                    >
                      {option.label}
                    </option>
                  ))}
                </select>
                {selectedEffortSelection.description ? (
                  <small className="dialog__hint">
                    {selectedEffortSelection.description}
                  </small>
                ) : null}
              </>
            ) : (
              <small className="dialog__hint">Select a model first.</small>
            )}
            {errors.effort ? (
              <small className="dialog__error">{errors.effort}</small>
            ) : null}
          </label>
        ) : null}

        {liveMode ? (
          <label className="dialog__field" htmlFor={compactLimitId}>
            <span>Auto-compact soft limit (tokens)</span>
            <input
              id={compactLimitId}
              className="text-field"
              type="number"
              min={1}
              max={1_000_000}
              step={1}
              value={modelAutoCompactTokenLimit}
              aria-label="Auto-compact soft limit (tokens)"
              onChange={(event) => {
                setModelAutoCompactTokenLimit(event.target.value);
                setAttemptId(createClientId("owner-create"));
              }}
              disabled={submitting}
            />
            <small className="dialog__hint">
              Leave blank for the 272,000-token default. Maximum 1,000,000.
            </small>
            {errors.modelAutoCompactTokenLimit ? (
              <small className="dialog__error">
                {errors.modelAutoCompactTokenLimit}
              </small>
            ) : null}
          </label>
        ) : null}

        {liveMode ? (
          <label className="dialog__field" htmlFor={worktreeId}>
            <span>Worktree</span>
            <select
              id={worktreeId}
              className="text-field"
              value={
                selectedWorktree.kind === "source"
                  ? sourceCheckoutOptionValue
                  : selectedWorktree.kind === "retained"
                    ? selectedWorktree.worktreePath
                    : ""
              }
              onChange={(event) => {
                const value = event.target.value;
                setSelectedWorktree(
                  value === sourceCheckoutOptionValue
                    ? { kind: "source" }
                    : value
                      ? { kind: "retained", worktreePath: value }
                      : { kind: "new" },
                );
                setAttemptId(createClientId("owner-create"));
              }}
              disabled={submitting}
            >
              <option value="">Create a new worktree</option>
              <option value={sourceCheckoutOptionValue}>
                Use project checkout
              </option>
              {retainedWorktrees.map((worktree) => {
                const assigned = activeOwnerWorktreePaths.has(
                  worktree.worktreePath,
                );
                const unavailable =
                  worktree.removed === true ||
                  assigned ||
                  worktree.status?.availability === "missing" ||
                  worktree.status?.availability === "unavailable";
                const status = retainedWorktreeStatusLabel(worktree);
                return (
                  <option
                    key={worktree.worktreePath}
                    value={worktree.worktreePath}
                    disabled={unavailable}
                    title={worktree.worktreePath}
                    aria-label={`${worktree.branch} - ${worktree.worktreePath} (${status}${assigned ? "; assigned to a live Owner" : ""})`}
                  >
                    {worktree.branch} -{" "}
                    {formatDisplayPath(worktree.worktreePath, {
                      homeDirectory,
                    })}{" "}
                    ({status}
                    {assigned ? "; assigned to a live Owner" : ""})
                  </option>
                );
              })}
            </select>
            {selectedWorktree.kind === "source" ? (
              <small className="dialog__hint" role="note">
                Owners using this checkout share its files and Git changes.
              </small>
            ) : null}
          </label>
        ) : null}

        <label className="dialog__field" htmlFor={presetIdId}>
          <span>Owner preset</span>
          <select
            id={presetIdId}
            className="text-field"
            value={selectedPresetId}
            required
            onChange={(event) => handlePresetChange(event.target.value)}
          >
            {ownerPresets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
            <option value={customPresetId}>Custom</option>
          </select>
        </label>

        <label className="dialog__field" htmlFor={nameId}>
          <span>Name</span>
          <input
            id={nameId}
            className="text-field"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setAttemptId(createClientId("owner-create"));
            }}
          />
          {errors.name ? (
            <small className="dialog__error">{errors.name}</small>
          ) : null}
        </label>

        <label className="dialog__field" htmlFor={promptId}>
          <span>Prompt</span>
          <textarea
            id={promptId}
            className="text-field text-field--multiline"
            value={prompt}
            rows={6}
            readOnly={Boolean(activePreset)}
            onChange={(event) => {
              setPrompt(event.target.value);
              setAttemptId(createClientId("owner-create"));
            }}
          />
          {errors.prompt ? (
            <small className="dialog__error">{errors.prompt}</small>
          ) : null}
        </label>

        {errors.submit ? (
          <small className="dialog__error">{errors.submit}</small>
        ) : null}
      </div>

      <footer className="dialog__footer">
        <button
          type="button"
          className="command-button"
          onClick={onClose}
          disabled={submitting}
        >
          Cancel
        </button>
        <button
          type="button"
          className="command-button command-button--primary"
          onClick={() => void submit()}
          disabled={submitting || (liveMode && !canSubmitLiveModel)}
        >
          Add Owner
        </button>
      </footer>
    </DialogFrame>
  );
}
