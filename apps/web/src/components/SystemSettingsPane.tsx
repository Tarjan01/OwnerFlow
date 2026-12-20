import { ArrowLeft, RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { BadgeTone } from "./Badge";
import { Badge } from "./Badge";
import { DiagnosticsPanel } from "./ContextInspector";
import { ApprovalRulesSection } from "./ApprovalRulesSection";
import {
  SettingsCollapsibleSection,
  settingsStatusLabel,
} from "./SettingsCollapsibleSection";
import { WorkerPresetsSection } from "./WorkerPresetsSection";
import type { AppearancePreference } from "../appearance";
import type {
  ModelCatalogModel,
  ModelCatalogState,
  PromptCatalogEntry,
  PromptCatalogSnapshot,
  SystemSettingsAccountSection,
  ApprovalRulesSnapshot,
  AutomaticCommandApprovalSettings,
  GlobalApprovalRule,
  UpdateAutomaticCommandApprovalRequest,
  SystemSettingsConfigSection,
  SystemSettingsMcpSection,
  SystemSettingsSnapshot,
  SystemSettingsSkillsSection,
  WorkerPresetCatalogSnapshot,
  WorkerPresetDeleteRequest,
  WorkerPresetFields,
  WorkerPresetResetRequest,
  WorkerPresetUpdateRequest,
} from "../domain";

type FetchStatus = "loading" | "ready" | "error";

interface SystemSettingsPaneProps {
  appearancePreference: AppearancePreference;
  onAppearanceChange: (preference: AppearancePreference) => void;
  notificationPermission: "default" | "granted" | "denied" | "unsupported";
  onEnableNotifications: () => void;
  runtimeBadgeTone?: BadgeTone;
  runtimeLabel?: string;
  status: FetchStatus;
  snapshot: SystemSettingsSnapshot | null;
  error: string | null;
  lastRefreshedAt: string | null;
  showBackButton: boolean;
  onBack: () => void;
  onClose: () => void;
  onRefresh: () => void;
  promptCatalogState: {
    status: FetchStatus;
    snapshot: PromptCatalogSnapshot | null;
    error: string | null;
  };
  onSavePrompt: (
    promptId: string,
    expectedText: string,
    text: string,
  ) => Promise<PromptCatalogEntry>;
  workerPresetCatalogState: {
    status: FetchStatus;
    snapshot: WorkerPresetCatalogSnapshot | null;
    error: string | null;
  };
  onCreateWorkerPreset: (request: WorkerPresetFields) => Promise<void>;
  onConfirmWorkerPresetDraft: (
    id: string,
    expectedUpdatedAt: string,
  ) => Promise<void>;
  onUpdateWorkerPreset: (
    currentName: string,
    request: WorkerPresetUpdateRequest,
  ) => Promise<void>;
  onDeleteWorkerPreset: (
    name: string,
    request: WorkerPresetDeleteRequest,
  ) => Promise<void>;
  onResetWorkerPreset: (
    seedId: string,
    request: WorkerPresetResetRequest,
  ) => Promise<void>;
  onSaveApprovalRules: (
    rules: GlobalApprovalRule[],
  ) => Promise<ApprovalRulesSnapshot>;
  onUpdateAutomaticCommandApproval: (
    request: UpdateAutomaticCommandApprovalRequest,
  ) => Promise<AutomaticCommandApprovalSettings>;
}

interface PromptOptionGroup {
  label: string;
  entries: PromptCatalogEntry[];
}

const promptGroupOrder = [
  "Owner instructions",
  "Worker instructions",
  "Temporary session",
  "MCP tool instructions",
];

const memoryPromptIds = new Set([
  "mcp-tool:memory_list",
  "mcp-tool:memory_commit",
]);

const documentPromptIds = new Set([
  "mcp-tool:document",
  "mcp-tool:document_create",
]);

const workerPromptIds = new Set([
  "mcp-tool:create_worker",
  "mcp-tool:worker_list",
  "mcp-tool:worker_preset_list",
  "mcp-tool:worker_read",
  "mcp-tool:worker_send",
  "mcp-tool:worker_interrupt",
  "mcp-tool:worker_notify_owner",
  "mcp-tool:artifact_submit",
]);

function promptGroupLabel(entry: PromptCatalogEntry): string {
  if (entry.kind === "owner") {
    return "Owner instructions";
  }
  if (entry.kind === "worker") {
    return "Worker instructions";
  }
  if (entry.kind === "temporary") {
    return "Temporary session";
  }
  return "MCP tool instructions";
}

function mcpPromptSubgroupLabel(entry: PromptCatalogEntry): string {
  if (memoryPromptIds.has(entry.id)) {
    return "Memory";
  }
  if (documentPromptIds.has(entry.id)) {
    return "Documents";
  }
  return workerPromptIds.has(entry.id) ? "Worker controls" : "Other";
}

function groupPromptEntries(
  entries: PromptCatalogEntry[],
): PromptOptionGroup[] {
  const grouped = new Map<string, PromptCatalogEntry[]>();
  for (const entry of entries) {
    const label = promptGroupLabel(entry);
    const groupEntries = grouped.get(label) ?? [];
    groupEntries.push(entry);
    grouped.set(label, groupEntries);
  }
  return promptGroupOrder.flatMap((label) => {
    const groupEntries = grouped.get(label);
    return groupEntries ? [{ label, entries: groupEntries }] : [];
  });
}

function promptOptionLabel(entry: PromptCatalogEntry): string {
  if (entry.kind === "mcp") {
    const readableLabel = entry.label
      .replaceAll("_", " ")
      .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    return mcpPromptSubgroupLabel(entry) + ": " + readableLabel;
  }
  return entry.kind === "owner" && entry.role === "profile"
    ? "Profile: " + entry.label
    : entry.label;
}

function formatLastRefreshed(value: string | null): string {
  if (!value) {
    return "Last refreshed never";
  }

  try {
    return "Last refreshed " + new Date(value).toISOString();
  } catch {
    return "Last refreshed";
  }
}

function FieldList({
  items,
}: {
  items: Array<{ label: string; value: string; source?: string }>;
}) {
  if (items.length === 0) {
    return <p className="settings-section__empty">No records.</p>;
  }

  return (
    <dl className="settings-record-list">
      {items.map((item) => (
        <div key={item.label} className="settings-record">
          <dt>{item.label}</dt>
          <dd>
            <span className="settings-record__value">{item.value}</span>
            {item.source ? (
              <span className="settings-record__source">{item.source}</span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AccountSection({
  section,
  loading,
}: {
  section: SystemSettingsAccountSection | null;
  loading: boolean;
}) {
  if (!section) {
    return (
      <SettingsCollapsibleSection
        title="Account and Authentication"
        status={loading ? "loading" : "error"}
        headingLevel={3}
        message={
          loading ? "Loading account state..." : "Account state is unavailable."
        }
      >
        <p className="settings-section__empty">No account data.</p>
      </SettingsCollapsibleSection>
    );
  }

  return (
    <SettingsCollapsibleSection
      title="Account and Authentication"
      status={section.status}
      headingLevel={3}
      message={section.message}
    >
      <FieldList items={section.items} />
    </SettingsCollapsibleSection>
  );
}

function ModelsSection({ models }: { models: ModelCatalogState | undefined }) {
  const catalog: ModelCatalogState = models ?? {
    status: "loading",
    models: [],
  };
  const status = catalog.status;
  const message =
    status === "loading"
      ? "Loading models..."
      : status === "error"
        ? (catalog.error ?? "Model catalog is unavailable.")
        : status === "empty"
          ? "No models were returned."
          : undefined;

  return (
    <SettingsCollapsibleSection
      title="Models"
      status={status}
      headingLevel={3}
      message={message}
    >
      {status === "ready" ? (
        catalog.models.length > 0 ? (
          <div className="settings-model-list">
            {catalog.models.map((model) => (
              <ModelRow key={model.id} model={model} />
            ))}
          </div>
        ) : (
          <p className="settings-section__empty">No models were returned.</p>
        )
      ) : null}
    </SettingsCollapsibleSection>
  );
}

function ModelRow({ model }: { model: ModelCatalogModel }) {
  return (
    <article className="settings-model">
      <strong>{model.displayName}</strong>
      <p className="settings-model__meta">
        Efforts:{" "}
        {model.supportedReasoningEfforts
          .map((entry) => entry.reasoningEffort)
          .join(", ") || "None"}
      </p>
    </article>
  );
}

function SkillsSection({
  section,
  loading,
}: {
  section: SystemSettingsSkillsSection | null;
  loading: boolean;
}) {
  if (!section) {
    return (
      <SettingsCollapsibleSection
        title="Skills"
        status={loading ? "loading" : "error"}
        message={loading ? "Loading skills..." : "Skills are unavailable."}
      >
        <p className="settings-section__empty">No skills data.</p>
      </SettingsCollapsibleSection>
    );
  }

  return (
    <SettingsCollapsibleSection
      title="Skills"
      status={section.status}
      message={section.message}
    >
      {section.items.length > 0 ? (
        <dl className="settings-record-list">
          {section.items.map((skill) => (
            <div
              key={skill.path + "\u0000" + skill.name}
              className="settings-record"
            >
              <dt>{skill.name}</dt>
              <dd>
                <span className="settings-record__value">{skill.path}</span>
                <span className="settings-record__source">{skill.source}</span>
                <span className="settings-record__source">{skill.scope}</span>
                <span className="settings-record__source">
                  {skill.enabled ? "Enabled" : "Disabled"}
                </span>
                {skill.description ? (
                  <span className="settings-record__source">
                    {skill.description}
                  </span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : section.status === "empty" ? (
        <p className="settings-section__empty">No skills were returned.</p>
      ) : null}
    </SettingsCollapsibleSection>
  );
}

function McpSection({
  section,
  loading,
}: {
  section: SystemSettingsMcpSection | null;
  loading: boolean;
}) {
  if (!section) {
    return (
      <SettingsCollapsibleSection
        title="MCP Servers"
        status={loading ? "loading" : "error"}
        message={
          loading ? "Loading MCP servers..." : "MCP servers are unavailable."
        }
      >
        <p className="settings-section__empty">No MCP data.</p>
      </SettingsCollapsibleSection>
    );
  }

  return (
    <SettingsCollapsibleSection
      title="MCP Servers"
      status={section.status}
      message={section.message}
    >
      {section.items.length > 0 ? (
        <dl className="settings-record-list">
          {section.items.map((server) => (
            <div key={server.name} className="settings-record">
              <dt>{server.title ?? server.name}</dt>
              <dd>
                <span className="settings-record__value">{server.name}</span>
                <span className="settings-record__source">
                  {server.authStatus}
                </span>
                {server.version ? (
                  <span className="settings-record__source">
                    v{server.version}
                  </span>
                ) : null}
                {server.tools.length > 0 ? (
                  <span className="settings-record__source">
                    Tools: {server.tools.map((tool) => tool.name).join(", ")}
                  </span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : section.status === "empty" ? (
        <p className="settings-section__empty">No MCP servers were returned.</p>
      ) : null}
    </SettingsCollapsibleSection>
  );
}

function ConfigSection({
  section,
  loading,
}: {
  section: SystemSettingsConfigSection | null;
  loading: boolean;
}) {
  if (!section) {
    return (
      <SettingsCollapsibleSection
        title="Effective Configuration"
        status={loading ? "loading" : "error"}
        headingLevel={3}
        message={
          loading
            ? "Loading effective configuration..."
            : "Configuration is unavailable."
        }
      >
        <p className="settings-section__empty">No config data.</p>
      </SettingsCollapsibleSection>
    );
  }

  return (
    <SettingsCollapsibleSection
      title="Effective Configuration"
      status={section.status}
      headingLevel={3}
      message={section.message}
    >
      {section.items.length > 0 ? (
        <FieldList
          items={section.items.map((item) => ({
            label: item.key,
            value: item.value,
            source: item.source,
          }))}
        />
      ) : section.status === "empty" ? (
        <p className="settings-section__empty">
          No approved config values were returned.
        </p>
      ) : null}
    </SettingsCollapsibleSection>
  );
}

function PromptSection({
  state,
  onSave,
}: {
  state: SystemSettingsPaneProps["promptCatalogState"];
  onSave: SystemSettingsPaneProps["onSavePrompt"];
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [expectedText, setExpectedText] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const selected = state.snapshot?.entries.find(
    (entry) => entry.id === selectedId,
  );

  useEffect(() => {
    const next = state.snapshot?.entries[0];
    if (!next) {
      setSelectedId(null);
      setDraft("");
      setExpectedText("");
      return;
    }
    const current = state.snapshot?.entries.find(
      (entry) => entry.id === selectedId,
    );
    if (current) {
      setDraft(current.text);
      setExpectedText(current.text);
      return;
    }
    setSelectedId(next.id);
    setDraft(next.text);
    setExpectedText(next.text);
  }, [selectedId, state.snapshot]);

  const selectPrompt = (entry: PromptCatalogEntry) => {
    setSelectedId(entry.id);
    setDraft(entry.text);
    setExpectedText(entry.text);
    setSaveError(null);
    setSaved(false);
  };

  const save = async () => {
    if (!selected) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      const next = await onSave(selected.id, expectedText, draft);
      setExpectedText(next.text);
      setDraft(next.text);
      setSaved(true);
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : "Prompt save failed",
      );
    } finally {
      setSaving(false);
    }
  };

  if (!state.snapshot) {
    return (
      <SettingsCollapsibleSection
        title="OwnerFlow Prompts"
        status={state.status}
        message={state.error ?? "Loading editable prompt files..."}
      >
        <p className="settings-section__empty">No prompt files loaded.</p>
      </SettingsCollapsibleSection>
    );
  }

  return (
    <SettingsCollapsibleSection
      title="OwnerFlow Prompts"
      status={state.snapshot.entries.length > 0 ? "available" : "empty"}
      message="These files are used for new Owner, Worker, and Temporary Session threads. Existing threads keep their exact saved instruction."
    >
      <div className="prompt-editor">
        <label className="prompt-editor__select">
          <span>Prompt file</span>
          <select
            className="text-field"
            value={selected?.id ?? ""}
            onChange={(event) => {
              const entry = state.snapshot?.entries.find(
                (candidate) => candidate.id === event.target.value,
              );
              if (entry) {
                selectPrompt(entry);
              }
            }}
            disabled={saving}
          >
            {groupPromptEntries(state.snapshot.entries).map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.entries.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {promptOptionLabel(entry)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {selected ? (
          <>
            <p className="settings-section__meta">{selected.path}</p>
            <textarea
              className="prompt-editor__input"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setSaved(false);
              }}
              rows={16}
              disabled={saving}
              aria-label="Prompt text"
            />
            <div className="prompt-editor__actions">
              <button
                type="button"
                className="command-button command-button--primary"
                onClick={() => void save()}
                disabled={saving || draft.trim() === expectedText.trim()}
              >
                {saving ? "Saving..." : "Save prompt"}
              </button>
              {saved ? <Badge label="Saved" tone="sent" /> : null}
            </div>
            {saveError ? (
              <p className="settings-banner settings-banner--error">
                {saveError}
              </p>
            ) : null}
          </>
        ) : (
          <p className="settings-section__empty">No prompt selected.</p>
        )}
      </div>
    </SettingsCollapsibleSection>
  );
}

function BrowserNotificationsSection({
  permission,
  onEnable,
}: {
  permission: SystemSettingsPaneProps["notificationPermission"];
  onEnable: SystemSettingsPaneProps["onEnableNotifications"];
}) {
  const status = permission === "unsupported" ? "unavailable" : "available";
  const message =
    permission === "unsupported"
      ? "This browser does not support notifications."
      : permission === "denied"
        ? "Notifications are blocked by the browser."
        : permission === "granted"
          ? "Approval and work group completion notifications are enabled."
          : "Allow approval and work group completion notifications for this page.";

  return (
    <SettingsCollapsibleSection
      title="Browser Notifications"
      status={status}
      message={message}
    >
      {permission === "default" ? (
        <button
          type="button"
          className="command-button command-button--primary"
          onClick={onEnable}
        >
          Enable notifications
        </button>
      ) : null}
    </SettingsCollapsibleSection>
  );
}

export function SystemSettingsPane({
  appearancePreference,
  onAppearanceChange,
  notificationPermission,
  onEnableNotifications,
  runtimeBadgeTone = "status",
  runtimeLabel,
  status,
  snapshot,
  error,
  lastRefreshedAt,
  showBackButton,
  onBack,
  onClose,
  onRefresh,
  promptCatalogState,
  onSavePrompt,
  workerPresetCatalogState,
  onCreateWorkerPreset,
  onConfirmWorkerPresetDraft,
  onUpdateWorkerPreset,
  onDeleteWorkerPreset,
  onResetWorkerPreset,
  onSaveApprovalRules,
  onUpdateAutomaticCommandApproval,
}: SystemSettingsPaneProps) {
  const isLoading = status === "loading";
  const account = snapshot?.account ?? null;
  const models = snapshot?.models;
  const skills = snapshot?.skills ?? null;
  const mcpServers = snapshot?.mcpServers ?? null;
  const effectiveConfig = snapshot?.effectiveConfig ?? null;

  return (
    <section className="settings-pane" aria-label="System Settings">
      <header className="settings-header">
        <div className="settings-header__main">
          {showBackButton ? (
            <button
              type="button"
              className="icon-button back-button"
              aria-label="Back to project navigation"
              title="Back to project navigation"
              onClick={onBack}
            >
              <ArrowLeft size={18} />
            </button>
          ) : null}
          <div
            className="settings-header__meta-row"
            role="group"
            aria-label="Settings refresh status"
          >
            <p className="settings-header__meta">
              {formatLastRefreshed(lastRefreshedAt)}
            </p>
            <Badge
              label={settingsStatusLabel(status)}
              tone={status === "error" ? "failed" : "status"}
            />
            {runtimeLabel ? (
              <Badge label={runtimeLabel} tone={runtimeBadgeTone} />
            ) : null}
          </div>
        </div>
        <div className="settings-header__actions">
          <button
            type="button"
            className="icon-button"
            aria-label="Refresh system settings"
            title="Refresh system settings"
            onClick={onRefresh}
            disabled={isLoading}
          >
            <RefreshCw size={18} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Close System Settings"
            title="Close System Settings"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
      </header>

      {error ? (
        <p className="settings-banner settings-banner--error">{error}</p>
      ) : null}

      <div className="settings-sections">
        <SettingsCollapsibleSection
          title="Appearance"
          status="Browser preference"
        >
          <label className="dialog__field">
            <span>Color theme</span>
            <select
              className="text-field"
              aria-label="Appearance"
              value={appearancePreference}
              onChange={(event) =>
                onAppearanceChange(event.target.value as AppearancePreference)
              }
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
        </SettingsCollapsibleSection>
        <SettingsCollapsibleSection
          title="Codex Configurations"
          status="Read-only"
        >
          <AccountSection section={account} loading={isLoading && !snapshot} />
          <ModelsSection models={models} />
          <ConfigSection
            section={effectiveConfig}
            loading={isLoading && !snapshot}
          />
        </SettingsCollapsibleSection>
        <SkillsSection section={skills} loading={isLoading && !snapshot} />
        <McpSection section={mcpServers} loading={isLoading && !snapshot} />
        <WorkerPresetsSection
          status={workerPresetCatalogState.status}
          snapshot={workerPresetCatalogState.snapshot}
          error={workerPresetCatalogState.error}
          models={models}
          onCreate={onCreateWorkerPreset}
          onConfirmDraft={onConfirmWorkerPresetDraft}
          onUpdate={onUpdateWorkerPreset}
          onDelete={onDeleteWorkerPreset}
          onReset={onResetWorkerPreset}
        />
        <PromptSection state={promptCatalogState} onSave={onSavePrompt} />
        <ApprovalRulesSection
          snapshot={snapshot?.approvalRules ?? null}
          automaticCommandApproval={snapshot?.automaticCommandApproval ?? null}
          onSave={onSaveApprovalRules}
          onUpdateAutomaticCommandApproval={onUpdateAutomaticCommandApproval}
        />
        <BrowserNotificationsSection
          permission={notificationPermission}
          onEnable={onEnableNotifications}
        />
        <SettingsCollapsibleSection title="Diagnostics" status="Read-only">
          <DiagnosticsPanel />
        </SettingsCollapsibleSection>
      </div>
    </section>
  );
}
