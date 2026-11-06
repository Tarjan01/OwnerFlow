import { useEffect, useId, useMemo, useState } from "react";
import {
  getPresetById,
  getPromptPresetCatalog,
  ownerPresetCatalog,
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
  CreateTemporarySessionRequest,
  ModelCatalogState,
  PromptCatalogSnapshot,
  TemporarySession,
} from "../../domain";
import { DialogFrame } from "./DialogFrame";

interface TemporarySessionDialogProps {
  open: boolean;
  modelCatalog?: ModelCatalogState;
  promptCatalog?: PromptCatalogSnapshot | null;
  onClose: () => void;
  onCreate: (request: CreateTemporarySessionRequest) => Promise<void>;
}

export function TemporarySessionDialog({
  open,
  modelCatalog,
  promptCatalog,
  onClose,
  onCreate,
}: TemporarySessionDialogProps) {
  const titleId = useId();
  const kindId = useId();
  const presetId = useId();
  const modelId = useId();
  const effortId = useId();
  const [presetKind, setPresetKind] = useState<"owner" | "worker">("owner");
  const [selectedPresetId, setSelectedPresetId] = useState(
    ownerPresetCatalog[0]?.id ?? "",
  );
  const [title, setTitle] = useState("");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [network, setNetwork] = useState(false);
  const [localRead, setLocalRead] = useState(false);
  const [localWrite, setLocalWrite] = useState(false);
  const [clientCreateTemporarySessionId, setClientCreateTemporarySessionId] =
    useState(() => createClientId("temporary-create"));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const presetCatalog = useMemo(
    () => getPromptPresetCatalog(presetKind, promptCatalog),
    [presetKind, promptCatalog],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    const firstPreset = getPromptPresetCatalog("owner", promptCatalog)[0];
    const defaultModel = getDefaultModel(modelCatalog)?.model ?? "";
    setPresetKind("owner");
    setSelectedPresetId(firstPreset?.id ?? "");
    setTitle("");
    setModel(defaultModel);
    setEffort(getDefaultEffort(modelCatalog, defaultModel) ?? "");
    setNetwork(false);
    setLocalRead(true);
    setLocalWrite(false);
    setClientCreateTemporarySessionId(createClientId("temporary-create"));
    setSubmitting(false);
    setError(null);
  }, [modelCatalog, open, promptCatalog]);

  useEffect(() => {
    if (!open || modelCatalog?.status !== "ready") {
      return;
    }
    const defaultModel = getDefaultModel(modelCatalog)?.model ?? "";
    if (!model || !findModelByValue(modelCatalog, model)) {
      setModel(defaultModel);
      setEffort(getDefaultEffort(modelCatalog, defaultModel) ?? "");
    }
  }, [model, modelCatalog, open]);

  if (!open) {
    return null;
  }

  const presetOptions = presetCatalog;
  const modelOptions = getModelSelectOptions(modelCatalog, model);
  const effortOptions = getEffortSelectOptions(modelCatalog, model, effort);
  const effortSelection = resolveEffortSelection(modelCatalog, model, effort);

  const submit = async () => {
    if (!title.trim()) {
      setError("Title is required.");
      return;
    }
    if (!model || !effortSelection.available) {
      setError("Select an available model and reasoning effort.");
      return;
    }
    if (!selectedPresetId) {
      setError("Select a preset.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onCreate({
        clientCreateTemporarySessionId,
        title: title.trim(),
        presetKind,
        presetId: selectedPresetId,
        model,
        effort: effortSelection.value,
        permissions: { network, localRead, localWrite },
      });
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Temporary session creation failed",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogFrame title="Temporary Session" onClose={onClose}>
      <div className="dialog__body">
        <label className="dialog__field" htmlFor={titleId}>
          <span>Session title</span>
          <input
            id={titleId}
            className="text-field"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            disabled={submitting}
          />
        </label>
        <label className="dialog__field" htmlFor={kindId}>
          <span>Preset kind</span>
          <select
            id={kindId}
            className="text-field"
            value={presetKind}
            onChange={(event) => {
              const nextKind = event.target.value as "owner" | "worker";
              setPresetKind(nextKind);
              setSelectedPresetId(
                getPromptPresetCatalog(nextKind, promptCatalog)[0]?.id ?? "",
              );
            }}
            disabled={submitting}
          >
            <option value="owner">Owner preset</option>
            <option value="worker">Worker preset</option>
          </select>
        </label>
        <label className="dialog__field" htmlFor={presetId}>
          <span>Preset</span>
          <select
            id={presetId}
            className="text-field"
            value={selectedPresetId}
            onChange={(event) => setSelectedPresetId(event.target.value)}
            disabled={submitting}
          >
            {presetOptions.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </select>
        </label>
        <label className="dialog__field" htmlFor={modelId}>
          <span>Model</span>
          <select
            id={modelId}
            className="text-field"
            value={model}
            onChange={(event) => {
              const nextModel = event.target.value;
              setModel(nextModel);
              setEffort(getDefaultEffort(modelCatalog, nextModel) ?? "");
            }}
            disabled={submitting || modelCatalog?.status !== "ready"}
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
        </label>
        <label className="dialog__field" htmlFor={effortId}>
          <span>Reasoning effort</span>
          <select
            id={effortId}
            className="text-field"
            value={effortSelection.value}
            onChange={(event) => setEffort(event.target.value)}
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
        </label>
        <fieldset className="dialog__fieldset">
          <legend>Permissions</legend>
          <label className="dialog__checkbox">
            <input
              type="checkbox"
              checked={network}
              onChange={(event) => setNetwork(event.target.checked)}
              disabled={submitting}
            />
            <span>Network and web search</span>
          </label>
          <label className="dialog__checkbox">
            <input type="checkbox" checked={localRead} disabled />
            <span>
              Local read access (provider default; restriction unavailable)
            </span>
          </label>
          <label className="dialog__checkbox">
            <input
              type="checkbox"
              checked={localWrite}
              onChange={(event) => setLocalWrite(event.target.checked)}
              disabled={submitting}
            />
            <span>Local write access in session scratch</span>
          </label>
        </fieldset>
        <p className="dialog__hint">
          This conversation has no repository, branch, worktree, Owner, or
          Worker resource. The installed App Server cannot restrict local read
          access for temporary sessions, so this capability stays enabled at the
          provider default.
        </p>
        {error ? <small className="dialog__error">{error}</small> : null}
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
          disabled={submitting || modelCatalog?.status !== "ready"}
        >
          Start session
        </button>
      </footer>
    </DialogFrame>
  );
}

interface ResumeTemporarySessionDialogProps {
  open: boolean;
  sessions: TemporarySession[];
  onClose: () => void;
  onResume: (sessionId: string) => Promise<void>;
}

export function ResumeTemporarySessionDialog({
  open,
  sessions,
  onClose,
  onResume,
}: ResumeTemporarySessionDialogProps) {
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return null;
  }
  return (
    <DialogFrame title="Resume Temporary Session" onClose={onClose}>
      <div className="dialog__body">
        {sessions.length === 0 ? (
          <p className="dialog__hint">No closed temporary sessions.</p>
        ) : (
          <ul className="dialog__option-list">
            {sessions.map((session) => (
              <li key={session.id} className="dialog__option">
                <div>
                  <strong>{session.title}</strong>
                  <small>
                    {getPresetById(session.presetKind, session.presetId)
                      ?.name ?? "Custom"}{" "}
                    - {new Date(session.updatedAt).toLocaleString()}
                  </small>
                  <small>
                    {(session.permissions.localRead
                      ? session.effectivePolicy?.summary
                      : undefined) ??
                      "Network " +
                        (session.permissions.network ? "on" : "off") +
                        "; read provider default (restriction unavailable)" +
                        "; write " +
                        (session.permissions.localWrite ? "on" : "off")}
                  </small>
                </div>
                <button
                  type="button"
                  className="command-button"
                  disabled={submittingId !== null}
                  onClick={() => {
                    setSubmittingId(session.id);
                    setError(null);
                    void onResume(session.id)
                      .then(onClose)
                      .catch((resumeError) =>
                        setError(
                          resumeError instanceof Error
                            ? resumeError.message
                            : "Temporary session resume failed",
                        ),
                      )
                      .finally(() => setSubmittingId(null));
                  }}
                >
                  Resume
                </button>
              </li>
            ))}
          </ul>
        )}
        {error ? <small className="dialog__error">{error}</small> : null}
      </div>
      <footer className="dialog__footer">
        <button type="button" className="command-button" onClick={onClose}>
          Cancel
        </button>
      </footer>
    </DialogFrame>
  );
}
