import { useEffect, useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { fetchOwnerTodos, updateOwnerTodo } from "../coordinator";
import {
  getEffortSelectOptions,
  getModelSelectOptions,
  resolveEffortSelection,
  resolveModelSelection,
} from "../modelCatalog";
import type {
  Agent,
  ModelCatalogState,
  OwnerTodoItem,
  OwnerTodoStatus,
  Project,
  SyncSourceToOwnerResponse,
} from "../domain";
import { projectDocumentReference } from "../projectDocumentReference";
import type { ProjectDocumentReference } from "../projectDocumentReference";
import { Badge } from "./Badge";
import type { FormatPath } from "../displayPath";
import {
  formatDisplayPath,
  ownerWorktreeDisplayId,
  ownerWorktreePath,
} from "../displayPath";
import { GitStatusPanel } from "./conversation/panels/GitStatusPanel";
import { AuxiliarySection } from "./conversation/panels/AuxiliarySection";

const OWNER_TODO_STATUS_LABELS: Record<OwnerTodoStatus, string> = {
  pending: "Pending",
  in_progress: "In progress",
  completed: "Completed",
};

function OwnerTodoEditor({
  item,
  onSave,
  onOpenDocumentReference,
}: {
  item: OwnerTodoItem;
  onSave: (
    id: number,
    update: { title: string; status: OwnerTodoStatus },
  ) => Promise<void>;
  onOpenDocumentReference?: (reference: ProjectDocumentReference) => boolean;
}) {
  const [title, setTitle] = useState(item.title);
  const [status, setStatus] = useState(item.status);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const titleId = useId();
  const statusId = useId();
  const dirty = title !== item.title || status !== item.status;

  useEffect(() => {
    setTitle(item.title);
    setStatus(item.status);
  }, [item.title, item.status]);

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await onSave(item.id, { title, status });
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : "To-do update failed",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="owner-settings-panel__todo-item">
      <div className="owner-settings-panel__todo-title-field">
        <label htmlFor={titleId}>To-do {item.id}</label>
        <input
          id={titleId}
          className="text-field"
          aria-label={`To-do title ${item.id}`}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="owner-settings-panel__todo-status-row">
        <span id={statusId}>Status</span>
        <div
          className="owner-settings-panel__todo-status-options"
          role="group"
          aria-labelledby={statusId}
        >
          {Object.entries(OWNER_TODO_STATUS_LABELS).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="command-button owner-settings-panel__todo-status-button"
              aria-pressed={status === value}
              onClick={() => setStatus(value as OwnerTodoStatus)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {dirty ? (
        <button
          type="button"
          className="command-button owner-settings-panel__todo-save"
          aria-label={`Save To-do ${item.id}`}
          disabled={saving}
          onClick={() => void save()}
        >
          {saving ? "Saving..." : "Save"}
        </button>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {item.workers.length > 0 ? (
        <div className="owner-settings-panel__todo-workers">
          <strong>Workers</strong>
          <span>{item.workers.join(", ")}</span>
        </div>
      ) : null}
      {item.docs.length > 0 ? (
        <details className="owner-settings-panel__todo-docs">
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            <span>Docs ({item.docs.length})</span>
          </summary>
          <ul>
            {item.docs.map((doc) => {
              const reference = projectDocumentReference(doc);
              return (
                <li key={doc}>
                  {reference && onOpenDocumentReference ? (
                    <button
                      type="button"
                      className="owner-settings-panel__todo-doc-link"
                      onClick={() => onOpenDocumentReference(reference)}
                    >
                      {doc}
                    </button>
                  ) : (
                    doc
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

export function OwnerSettingsPanel({
  project,
  agent,
  modelCatalog,
  canChangeModel,
  ownerModelPending,
  onChangeOwnerModel,
  onOpenDiffReview,
  onOpenDocumentReference,
  onSyncSourceToOwner,
  homeDirectory,
}: {
  project: Project;
  agent: Agent;
  modelCatalog?: ModelCatalogState;
  canChangeModel: boolean;
  ownerModelPending?: boolean;
  onChangeOwnerModel: (model: string, effort: string) => Promise<void> | void;
  onOpenDiffReview?: (projectId: string, ownerId: string) => void;
  onOpenDocumentReference?: (reference: ProjectDocumentReference) => boolean;
  onSyncSourceToOwner?: (
    projectId: string,
    ownerId: string,
  ) => Promise<SyncSourceToOwnerResponse>;
  homeDirectory?: string;
}) {
  const ownerModelControlId = useId();
  const ownerEffortControlId = useId();
  const [todoItems, setTodoItems] = useState<OwnerTodoItem[]>([]);
  const [todoLoading, setTodoLoading] = useState(true);
  const [todoError, setTodoError] = useState<string>();
  const ownerModelSelection = resolveModelSelection(modelCatalog, agent.model);
  const ownerModelOptions = getModelSelectOptions(modelCatalog, agent.model);
  const ownerEffortSelection = resolveEffortSelection(
    modelCatalog,
    agent.model,
    agent.effort,
  );
  const ownerEffortOptions = getEffortSelectOptions(
    modelCatalog,
    agent.model,
    agent.effort,
  );
  const formatPath: FormatPath = (path) =>
    formatDisplayPath(path, {
      repositoryPath: project.repoPath,
      homeDirectory,
      worktreePath: ownerWorktreePath(project, agent),
      worktreeId: ownerWorktreeDisplayId(project, agent),
    });

  useEffect(() => {
    let cancelled = false;
    setTodoLoading(true);
    setTodoError(undefined);
    void fetchOwnerTodos(agent.id, project.id)
      .then((result) => {
        if (cancelled) return;
        if (result.status !== "succeeded") {
          setTodoError(result.message ?? "Failed to load Owner To-do list");
          return;
        }
        setTodoItems(result.items ?? []);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setTodoError(
            error instanceof Error
              ? error.message
              : "Failed to load Owner To-do list",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setTodoLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [agent.id, project.id]);

  const saveTodo = async (
    id: number,
    update: { title: string; status: OwnerTodoStatus },
  ) => {
    const result = await updateOwnerTodo(agent.id, id, update, project.id);
    if (result.status !== "succeeded") {
      throw new Error(result.message ?? "To-do update failed");
    }
    setTodoItems((current) =>
      current.map((item) => (item.id === id ? { ...item, ...update } : item)),
    );
  };
  const activeTodoItems = todoItems.filter(
    (item) => item.status !== "completed",
  );
  const completedTodoItems = todoItems.filter(
    (item) => item.status === "completed",
  );

  return (
    <div className="owner-settings-panel__body context-inspector__body">
      <section
        className="owner-settings-panel__models"
        aria-label="Model settings"
      >
        <label
          className="owner-settings-panel__field"
          htmlFor={ownerModelControlId}
        >
          <span>Model</span>
          {ownerModelOptions.length > 0 ? (
            <select
              id={ownerModelControlId}
              className="text-field"
              aria-label="Model"
              title={`Model: ${ownerModelSelection.label}`}
              value={ownerModelSelection.value}
              disabled={!canChangeModel}
              onChange={(event) => {
                if (event.target.value === ownerModelSelection.value) return;
                void onChangeOwnerModel(
                  event.target.value,
                  ownerEffortSelection.value,
                );
              }}
            >
              {ownerModelOptions.map((option) => (
                <option
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                >
                  {option.label}
                </option>
              ))}
            </select>
          ) : (
            <span
              className="owner-settings-panel__model-message"
              aria-label={`Model: ${modelCatalog?.status === "loading" ? "Loading models..." : modelCatalog?.status === "error" ? (modelCatalog.error ?? "Model catalog unavailable") : "No models available"}`}
              title="Model catalog status"
              data-status={modelCatalog?.status ?? "loading"}
            >
              {modelCatalog?.status === "loading"
                ? "Loading models..."
                : modelCatalog?.status === "error"
                  ? (modelCatalog.error ?? "Model catalog unavailable")
                  : "No models available"}
            </span>
          )}
          {ownerModelPending ? <Badge label="Saving" tone="queued" /> : null}
        </label>
        <label
          className="owner-settings-panel__field"
          htmlFor={ownerEffortControlId}
        >
          <span>Effort</span>
          {ownerEffortOptions.length > 0 ? (
            <select
              id={ownerEffortControlId}
              className="text-field"
              aria-label="Effort"
              title={`Effort: ${ownerEffortSelection.label}`}
              value={ownerEffortSelection.value}
              disabled={!canChangeModel}
              onChange={(event) => {
                if (event.target.value === ownerEffortSelection.value) return;
                void onChangeOwnerModel(
                  ownerModelSelection.value,
                  event.target.value,
                );
              }}
            >
              {ownerEffortOptions.map((option) => (
                <option
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                >
                  {option.label}
                </option>
              ))}
            </select>
          ) : null}
        </label>
      </section>
      <AuxiliarySection
        title={`To-do (${activeTodoItems.length})`}
        ariaLabel="To-do list"
        className="owner-settings-panel__todos"
      >
        {todoLoading ? <p>Loading To-do list...</p> : null}
        {todoError ? <p role="alert">{todoError}</p> : null}
        {!todoLoading && !todoError && todoItems.length === 0 ? (
          <p>No To-do items.</p>
        ) : null}
        {activeTodoItems.length > 0 ? (
          <ul>
            {activeTodoItems.map((item) => (
              <OwnerTodoEditor
                key={item.id}
                item={item}
                onSave={saveTodo}
                onOpenDocumentReference={onOpenDocumentReference}
              />
            ))}
          </ul>
        ) : null}
        {completedTodoItems.length > 0 ? (
          <details className="owner-settings-panel__todo-completed">
            <summary>
              <ChevronRight size={16} aria-hidden="true" />
              <span>Completed ({completedTodoItems.length})</span>
            </summary>
            <ul>
              {completedTodoItems.map((item) => (
                <OwnerTodoEditor
                  key={item.id}
                  item={item}
                  onSave={saveTodo}
                  onOpenDocumentReference={onOpenDocumentReference}
                />
              ))}
            </ul>
          </details>
        ) : null}
      </AuxiliarySection>
      <GitStatusPanel
        project={project}
        agent={agent}
        formatPath={formatPath}
        onOpenDiffReview={onOpenDiffReview}
        onSyncSourceToOwner={onSyncSourceToOwner}
      />
    </div>
  );
}
