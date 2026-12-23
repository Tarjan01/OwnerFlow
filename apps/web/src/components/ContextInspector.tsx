import { NativeContext } from "./NativeContext";
import { ChevronDown, ChevronUp, RefreshCw, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  fetchDiagnostics,
  fetchOwnerContext,
  fetchOwnerContextHistory,
  fetchTemporarySessionContext,
  fetchTemporarySessionContextHistory,
  fetchWorkerContext,
  fetchWorkerContextHistory,
} from "../coordinator";
import type {
  Agent,
  ContextHistoryResponse,
  ContextRecord,
  ContextSection,
  ContextSnapshotResponse,
  DiagnosticsResponse,
  ModelCatalogState,
  Project,
  SyncSourceToOwnerResponse,
} from "../domain";
import type { ProjectDocumentReference } from "../projectDocumentReference";
import { Badge } from "./Badge";
import { ProjectActivityPanel } from "./conversation/panels/ProjectActivityPanel";
import { OwnerSettingsPanel } from "./OwnerSettingsPanel";
import { PanelHost } from "./preview/PanelHost";

type InspectorTarget = {
  kind: "owner" | "worker" | "temporary-session";
  id: string;
  projectId?: string;
  threadId?: string;
  view?: "context" | "settings";
};

type LoadState<T> = {
  loading: boolean;
  data: T | null;
  error: string | null;
};

type DiagnosticsFilters = {
  projectId?: string;
  ownerId?: string;
  sessionId?: string;
  threadId?: string;
};

const DIAGNOSTICS_FILTER_KEYS = [
  "projectId",
  "ownerId",
  "sessionId",
  "threadId",
] as const;

function normalizeDiagnosticsFilters(
  filters: DiagnosticsFilters,
): DiagnosticsFilters {
  const normalized: DiagnosticsFilters = {};
  for (const key of DIAGNOSTICS_FILTER_KEYS) {
    const value = filters[key]?.trim();
    if (value) {
      normalized[key] = value;
    }
  }
  return normalized;
}

function diagnosticsFilterKey(filters: DiagnosticsFilters): string {
  return JSON.stringify(normalizeDiagnosticsFilters(filters));
}

function describeDiagnosticsFilters(filters: DiagnosticsFilters): string {
  const normalized = normalizeDiagnosticsFilters(filters);
  const entries = DIAGNOSTICS_FILTER_KEYS.flatMap((key) =>
    normalized[key] ? [`${key}=${normalized[key]}`] : [],
  );
  return entries.length > 0 ? entries.join(" · ") : "None";
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function recordText(record: ContextRecord): string {
  return typeof record.value === "string"
    ? record.value
    : JSON.stringify(record.value, null, 2);
}

function InspectorDisclosure({
  summary,
  ariaLabel,
  className,
  heading = false,
  children,
}: {
  summary: ReactNode;
  ariaLabel: string;
  className: string;
  heading?: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const toggle = (
    <button
      type="button"
      className="inspector-disclosure__toggle timeline-activity-bubble"
      aria-label={ariaLabel}
      aria-expanded={expanded}
      aria-controls={detailsId}
      onClick={() => setExpanded((current) => !current)}
    >
      <span className="timeline-activity-bubble__summary">
        <span className="inspector-disclosure__summary">{summary}</span>
        {expanded ? (
          <ChevronUp size={16} aria-hidden="true" />
        ) : (
          <ChevronDown size={16} aria-hidden="true" />
        )}
      </span>
    </button>
  );

  return (
    <div className={className}>
      {heading ? (
        <h3 className="inspector-section__heading">{toggle}</h3>
      ) : (
        toggle
      )}
      <div
        id={detailsId}
        className="inspector-disclosure__content"
        hidden={!expanded}
      >
        {expanded ? children : null}
      </div>
    </div>
  );
}

function ContextSectionView({
  title,
  section,
  onPreviewMemory,
}: {
  title: string;
  section: ContextSection;
  onPreviewMemory?: (documentId: string) => void;
}) {
  const providerManaged = title === "Provider-managed instructions";
  const statusLabel = section.status[0].toUpperCase() + section.status.slice(1);

  return (
    <InspectorDisclosure
      className="inspector-section"
      ariaLabel={`${title}, ${statusLabel}`}
      heading
      summary={
        <span className="inspector-section__summary">
          <span className="inspector-section__title">{title}</span>
          <Badge
            label={statusLabel}
            tone={section.status === "error" ? "failed" : "status"}
          />
        </span>
      }
    >
      <div className="inspector-section__content">
        {!providerManaged && section.message ? (
          <p className="inspector-section__message">{section.message}</p>
        ) : null}
        {!providerManaged
          ? section.records.map((record, index) => {
              const text = recordText(record);
              const documentId =
                record.role === "project-instruction" &&
                typeof record.value === "object" &&
                record.value !== null &&
                !Array.isArray(record.value) &&
                typeof record.value.id === "string"
                  ? record.value.id
                  : undefined;
              return (
                <InspectorDisclosure
                  className="inspector-record"
                  key={record.label + "-" + String(index)}
                  ariaLabel={record.label}
                  summary={<strong>{record.label}</strong>}
                >
                  <div className="inspector-record__content">
                    {record.detail ? <p>{record.detail}</p> : null}
                    {documentId && onPreviewMemory ? (
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => onPreviewMemory(documentId)}
                      >
                        Preview
                      </button>
                    ) : null}
                    {record.value !== undefined ? (
                      record.role === "developer-instruction" ||
                      record.role === "profile-prompt" ||
                      record.role === "application-context" ||
                      typeof record.value === "object" ? (
                        <details>
                          <summary>Show value</summary>
                          <pre>{text}</pre>
                        </details>
                      ) : (
                        <p className="inspector-record__value">{text}</p>
                      )
                    ) : null}
                  </div>
                </InspectorDisclosure>
              );
            })
          : null}
      </div>
    </InspectorDisclosure>
  );
}

export function DiagnosticsPanel({
  filters = {},
}: {
  filters?: DiagnosticsFilters;
}) {
  const [state, setState] = useState<LoadState<DiagnosticsResponse>>({
    loading: true,
    data: null,
    error: null,
  });
  const [appliedFilters, setAppliedFilters] = useState<DiagnosticsFilters>(() =>
    normalizeDiagnosticsFilters(filters),
  );
  const [draftFilters, setDraftFilters] = useState<DiagnosticsFilters>(() =>
    normalizeDiagnosticsFilters(filters),
  );
  const requestSequence = useRef(0);

  const load = async (nextFilters: DiagnosticsFilters = appliedFilters) => {
    const sequence = ++requestSequence.current;
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const data = await fetchDiagnostics(
        normalizeDiagnosticsFilters(nextFilters),
      );
      if (sequence !== requestSequence.current) {
        return;
      }
      setState({ loading: false, data, error: null });
    } catch (error) {
      if (sequence !== requestSequence.current) {
        return;
      }
      setState((current) => ({
        ...current,
        loading: false,
        error: errorMessage(error, "Diagnostics load failed"),
      }));
    }
  };

  const applyFilters = () => {
    const nextFilters = normalizeDiagnosticsFilters(draftFilters);
    setAppliedFilters(nextFilters);
    void load(nextFilters);
  };

  const clearFilters = () => {
    setDraftFilters({});
    setAppliedFilters({});
    void load({});
  };

  const updateDraftFilter = (
    key: (typeof DIAGNOSTICS_FILTER_KEYS)[number],
    value: string,
  ) => {
    setDraftFilters((current) => ({ ...current, [key]: value }));
  };

  const filterKey = diagnosticsFilterKey(filters);

  useEffect(() => {
    const nextFilters = normalizeDiagnosticsFilters(filters);
    setAppliedFilters(nextFilters);
    setDraftFilters(nextFilters);
    setState({ loading: true, data: null, error: null });
    void load(nextFilters);
    // A new target mounts a new panel; the serialized key avoids object churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  return (
    <div className="diagnostics-panel">
      <form
        className="diagnostics-filters"
        onSubmit={(event) => {
          event.preventDefault();
          applyFilters();
        }}
        aria-label="Diagnostics filters"
      >
        <div className="diagnostics-filters__fields">
          {DIAGNOSTICS_FILTER_KEYS.map((key) => (
            <label key={key} className="diagnostics-filter">
              <span>
                {key === "projectId"
                  ? "Project ID"
                  : key === "ownerId"
                    ? "Owner ID"
                    : key === "sessionId"
                      ? "Session ID"
                      : "Thread ID"}
              </span>
              <input
                className="text-field"
                name={key}
                value={draftFilters[key] ?? ""}
                onChange={(event) => updateDraftFilter(key, event.target.value)}
                placeholder="Any"
              />
            </label>
          ))}
        </div>
        <div className="diagnostics-filters__actions">
          <button type="submit" className="command-button">
            Apply filters
          </button>
          <button
            type="button"
            className="command-button"
            onClick={clearFilters}
            disabled={DIAGNOSTICS_FILTER_KEYS.every(
              (key) => !draftFilters[key]?.trim() && !appliedFilters[key],
            )}
          >
            Clear filters
          </button>
        </div>
        <p className="diagnostics-filters__active" role="status">
          Active filters: {describeDiagnosticsFilters(appliedFilters)}
        </p>
      </form>
      <div className="inspector-toolbar">
        <p>Coordinator log tail</p>
        <button
          type="button"
          className="icon-button"
          aria-label="Refresh diagnostics"
          title="Refresh diagnostics"
          disabled={state.loading}
          onClick={() => void load()}
        >
          <RefreshCw size={17} />
        </button>
      </div>
      {state.error ? <p role="alert">{state.error}</p> : null}
      {state.loading && !state.data ? <p>Loading diagnostics...</p> : null}
      {state.data ? (
        <>
          <p className="inspector-section__message">
            Scanned {state.data.scannedByteCount} bytes of the bounded{" "}
            {state.data.tailWindowBytes}-byte tail window.
          </p>
          {state.data.skippedRecordCount > 0 ? (
            <p role="status">
              Skipped malformed records: {state.data.skippedRecordCount}
            </p>
          ) : null}
          {state.data.omittedRawTraceCount > 0 ? (
            <p role="status">
              Raw trace records omitted: {state.data.omittedRawTraceCount}. Raw
              trace remains in local JSONL only when explicitly enabled.
            </p>
          ) : null}
          {state.data.records.length === 0 ? (
            <p>No diagnostic records.</p>
          ) : (
            <ol className="diagnostics-list">
              {state.data.records.map((record, index) => (
                <li key={record.timestamp + record.event + String(index)}>
                  <InspectorDisclosure
                    className="diagnostics-list__record"
                    ariaLabel={`${record.timestamp}, ${record.severity}, ${record.component} / ${record.event}`}
                    summary={
                      <span className="diagnostics-record__summary">
                        <time>{record.timestamp}</time>
                        <Badge
                          label={record.severity}
                          tone={
                            record.severity === "error" ? "failed" : "status"
                          }
                        />
                        <strong>
                          {record.component} / {record.event}
                        </strong>
                      </span>
                    }
                  >
                    <p className="inspector-record__meta">
                      {[
                        record.projectId,
                        record.ownerId,
                        record.sessionId,
                        record.threadId,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "No target correlation"}
                    </p>
                    <details>
                      <summary>Details</summary>
                      <pre>{JSON.stringify(record, null, 2)}</pre>
                    </details>
                  </InspectorDisclosure>
                </li>
              ))}
            </ol>
          )}
        </>
      ) : null}
    </div>
  );
}

export function ContextInspector({
  target,
  project,
  agent,
  modelCatalog,
  canChangeOwnerModel = false,
  ownerModelPending,
  onChangeOwnerModel,
  homeDirectory,
  onClose,
  onPreviewMemory,
  onOpenDiffReview,
  onOpenDocumentReference,
  onSyncSourceToOwner,
  viewportMode,
  desktopWidth,
  desktopMinWidth,
  desktopMaxWidth,
  onDesktopWidthChange,
  mobileHeight,
  onMobileHeightChange,
}: {
  target: InspectorTarget;
  project?: Project;
  agent?: Agent;
  modelCatalog?: ModelCatalogState;
  canChangeOwnerModel?: boolean;
  ownerModelPending?: boolean;
  onChangeOwnerModel?: (model: string, effort: string) => Promise<void> | void;
  homeDirectory?: string;
  onClose: () => void;
  onPreviewMemory?: (documentId: string) => void;
  onOpenDiffReview?: (projectId: string, ownerId: string) => void;
  onOpenDocumentReference?: (reference: ProjectDocumentReference) => boolean;
  onSyncSourceToOwner?: (
    projectId: string,
    ownerId: string,
  ) => Promise<SyncSourceToOwnerResponse>;
  viewportMode?: "mobile" | "desktop";
  desktopWidth?: number;
  desktopMinWidth?: number;
  desktopMaxWidth?: number;
  onDesktopWidthChange?: (width: number) => void;
  mobileHeight?: number;
  onMobileHeightChange?: (height: number) => void;
}) {
  const settingsMode = target.kind === "owner" && target.view === "settings";
  const [tab, setTab] = useState<"context" | "diagnostics">("context");
  const activeTab = tab;
  const [context, setContext] = useState<LoadState<ContextSnapshotResponse>>({
    loading: true,
    data: null,
    error: null,
  });
  const [history, setHistory] = useState<LoadState<ContextHistoryResponse>>({
    loading: false,
    data: null,
    error: null,
  });
  const contextRequestSequence = useRef(0);
  const historyRequestSequence = useRef(0);

  const loadContext = async (refresh: boolean) => {
    const sequence = ++contextRequestSequence.current;
    setContext((current) => ({ ...current, loading: true, error: null }));
    try {
      const data =
        target.kind === "owner"
          ? await fetchOwnerContext(target.id, refresh)
          : target.kind === "worker"
            ? await fetchWorkerContext(target.id, refresh)
            : await fetchTemporarySessionContext(target.id, refresh);
      if (sequence !== contextRequestSequence.current) {
        return;
      }
      setContext({ loading: false, data, error: null });
    } catch (error) {
      if (sequence !== contextRequestSequence.current) {
        return;
      }
      setContext((current) => ({
        ...current,
        loading: false,
        error: errorMessage(error, "Context load failed"),
      }));
    }
  };

  const loadHistory = async () => {
    const sequence = ++historyRequestSequence.current;
    setHistory((current) => ({ ...current, loading: true, error: null }));
    try {
      const data =
        target.kind === "owner"
          ? await fetchOwnerContextHistory(target.id)
          : target.kind === "worker"
            ? await fetchWorkerContextHistory(target.id)
            : await fetchTemporarySessionContextHistory(target.id);
      if (sequence !== historyRequestSequence.current) {
        return;
      }
      setHistory({ loading: false, data, error: null });
    } catch (error) {
      if (sequence !== historyRequestSequence.current) {
        return;
      }
      setHistory((current) => ({
        ...current,
        loading: false,
        error: errorMessage(error, "Stored history load failed"),
      }));
    }
  };

  useEffect(() => {
    contextRequestSequence.current += 1;
    historyRequestSequence.current += 1;
    setContext({ loading: true, data: null, error: null });
    setHistory({ loading: false, data: null, error: null });
    if (!settingsMode) {
      void loadContext(false);
    }
    // The Inspector is keyed by target in App and mounts once per open target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.kind, target.id, target.threadId, settingsMode]);

  const sections = context.data
    ? ([
        ["Developer instruction", context.data.developerInstructions],
        ["Profile prompt", context.data.profilePrompt],
        ["OwnerFlow application context", context.data.applicationContext],
        ["OwnerFlow inputs", context.data.runtimeInputs],
        ["Project Memory", context.data.projectMemory],
        ["Skills", context.data.skills],
        ["MCP servers and tools", context.data.mcpServers],
        ["Effective configuration", context.data.effectiveConfig],
        [
          "Provider-managed instructions",
          context.data.providerManagedInstructions,
        ],
      ] as const)
    : [];
  const diagnosticsFilters =
    target.kind === "owner"
      ? {
          projectId: target.projectId,
          ownerId: target.id,
          threadId: target.threadId,
        }
      : target.kind === "worker"
        ? {
            projectId: target.projectId,
            threadId: target.threadId,
          }
        : { sessionId: target.id, threadId: target.threadId };

  return (
    <PanelHost
      className="context-inspector"
      ariaLabel={settingsMode ? "Owner Settings" : "Agent Inspector"}
      onClose={onClose}
      viewportMode={viewportMode}
      desktopWidth={desktopWidth}
      desktopMinWidth={desktopMinWidth}
      desktopMaxWidth={desktopMaxWidth}
      onDesktopWidthChange={onDesktopWidthChange}
      mobileHeight={mobileHeight}
      onMobileHeightChange={onMobileHeightChange}
    >
      <header className="context-inspector__header">
        <div>
          <span className="memory-preview__eyebrow">
            {settingsMode ? "Owner Settings" : "Agent Inspector"}
          </span>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={
            settingsMode ? "Close Owner Settings" : "Close Agent Inspector"
          }
          title={
            settingsMode ? "Close Owner Settings" : "Close Agent Inspector"
          }
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      {settingsMode && project && agent?.kind === "owner" ? (
        <OwnerSettingsPanel
          key={project.id + ":" + agent.id}
          project={project}
          agent={agent}
          modelCatalog={modelCatalog}
          canChangeModel={canChangeOwnerModel}
          ownerModelPending={ownerModelPending}
          onChangeOwnerModel={onChangeOwnerModel!}
          homeDirectory={homeDirectory}
          onOpenDiffReview={onOpenDiffReview}
          onOpenDocumentReference={onOpenDocumentReference}
          onSyncSourceToOwner={onSyncSourceToOwner}
        />
      ) : (
        <>
          <div className="context-inspector__tabs" role="tablist">
            {(["context", "diagnostics"] as const).map((value) => (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === value}
                key={value}
                onClick={() => setTab(value)}
              >
                {value === "context" ? "Context" : "Diagnostics"}
              </button>
            ))}
          </div>
          <div className="context-inspector__body">
            {activeTab === "context" ? (
              <>
                <section className="stored-history inspector-section">
                  <header className="inspector-section__header">
                    <h3>Stored history</h3>
                    {!history.data ? (
                      <button
                        type="button"
                        className="command-button"
                        disabled={history.loading}
                        onClick={() => void loadHistory()}
                      >
                        {history.loading
                          ? "Loading stored history..."
                          : "Load stored history"}
                      </button>
                    ) : null}
                  </header>
                  {history.error ? (
                    <>
                      <p role="alert">{history.error}</p>
                      <button
                        type="button"
                        className="command-button"
                        onClick={() => void loadHistory()}
                      >
                        Retry
                      </button>
                    </>
                  ) : null}
                  {history.data ? (
                    <>
                      <p>Thread: {history.data.threadId ?? "Not started"}</p>
                      <NativeContext
                        key={history.data.threadId}
                        data={history.data.data}
                      />
                      <button
                        type="button"
                        className="command-button"
                        disabled={history.loading}
                        onClick={() => void loadHistory()}
                      >
                        Refresh history
                      </button>
                      <Badge
                        label={history.data.status}
                        tone={
                          history.data.status === "error" ? "failed" : "status"
                        }
                      />
                      {history.data.message ? (
                        <p>{history.data.message}</p>
                      ) : null}
                      {history.data.data !== undefined ? (
                        <details>
                          <summary>Stored history JSON</summary>
                          <pre>
                            {JSON.stringify(history.data.data, null, 2)}
                          </pre>
                        </details>
                      ) : null}
                    </>
                  ) : null}
                </section>
                {target.projectId && target.kind !== "temporary-session" ? (
                  <ProjectActivityPanel projectId={target.projectId} />
                ) : null}
                <div className="inspector-toolbar">
                  <p>Persisted facts and current observations</p>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Refresh agent context"
                    title="Refresh current context"
                    disabled={context.loading}
                    onClick={() => void loadContext(true)}
                  >
                    <RefreshCw size={17} />
                  </button>
                </div>
                {context.error ? <p role="alert">{context.error}</p> : null}
                {context.loading && !context.data ? (
                  <p>Loading context...</p>
                ) : null}
                <div className="context-inspector__sections">
                  {sections.map(([title, section]) => (
                    <ContextSectionView
                      key={title}
                      title={title}
                      section={section}
                      onPreviewMemory={onPreviewMemory}
                    />
                  ))}
                </div>
              </>
            ) : (
              <DiagnosticsPanel filters={diagnosticsFilters} />
            )}
          </div>
        </>
      )}
    </PanelHost>
  );
}
