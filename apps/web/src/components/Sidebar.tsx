import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FileText,
  Folder,
  FolderOpen,
  MessageSquare,
  Plus,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Agent, MemoryNode, Project } from "../domain";
import { PROJECT_DEVELOPMENT_STAGES } from "../domain";
import type {
  ArtifactArchiveMetadata,
  ArtifactDocumentMetadata,
  ArtifactStorageMode,
  PromptCatalogSnapshot,
  ProjectDevelopmentStage,
  ProjectResourceFileEntry,
  ProjectResourceListingResponse,
} from "../domain";
import {
  fetchProjectGitBranches,
  fetchProjectResourceListing,
} from "../coordinator";
import { ProjectWorktreeSettings } from "./ProjectWorktreeSettings";
import { getPresetLabel } from "../agentCatalog";
import {
  getOwnerAgents,
  getWorkerAttention,
  getWorkerAgents,
} from "../selectors";
import "./Sidebar.css";

interface SidebarProps {
  project: Project;
  promptCatalog?: PromptCatalogSnapshot | null;
  previewDocumentId?: string;
  onToggleFolder: (folderId: string) => void;
  onSelectDocument: (documentId: string) => void;
  onSelectConversation: (conversationId: string) => void;
  onOpenAddOwner: () => void;
  projectClosePending?: boolean;
  artifacts?: Array<ArtifactDocumentMetadata | ArtifactArchiveMetadata>;
  archivedArtifacts?: ArtifactArchiveMetadata[];
  artifactLoading?: boolean;
  artifactError?: string;
  selectedArtifactKey?: string;
  onSelectArtifact: (
    artifact: ArtifactDocumentMetadata | ArtifactArchiveMetadata,
  ) => void;
  onStorageModeChange?: (mode: ArtifactStorageMode) => Promise<void> | void;
  storageModePending?: boolean;
  storageModeError?: string;
  developmentStagePending?: boolean;
  developmentStageError?: string;
  onDevelopmentStageChange?: (
    stage: ProjectDevelopmentStage | null,
  ) => Promise<void> | void;
  defaultBranchPending?: boolean;
  defaultBranchError?: string;
  onDefaultBranchChange?: (branch: string) => Promise<void> | void;
  selectedResourcePath?: string;
  onSelectResource?: (resource: ProjectResourceFileEntry) => void;
}

interface MemoryTreeProps {
  nodes: MemoryNode[];
  expandedFolderIds: string[];
  selectedDocumentId?: string;
  onToggleFolder: (folderId: string) => void;
  onSelectDocument: (documentId: string) => void;
  depth?: number;
}

function MemoryTree({
  nodes,
  expandedFolderIds,
  selectedDocumentId,
  onToggleFolder,
  onSelectDocument,
  depth = 0,
}: MemoryTreeProps) {
  return (
    <>
      {nodes.map((node) => {
        const padding = { paddingInlineStart: `${12 + depth * 16}px` };

        if (node.type === "folder") {
          const isExpanded = expandedFolderIds.includes(node.id);

          return (
            <div key={node.id}>
              <div className="tree-row tree-row--folder" style={padding}>
                <button
                  type="button"
                  className="tree-row__disclosure"
                  aria-label={`${isExpanded ? "Collapse" : "Expand"} ${node.name}`}
                  onClick={() => onToggleFolder(node.id)}
                >
                  {isExpanded ? (
                    <ChevronDown size={16} />
                  ) : (
                    <ChevronRight size={16} />
                  )}
                </button>
                <button
                  type="button"
                  className="tree-row__button"
                  onClick={() => onToggleFolder(node.id)}
                >
                  {isExpanded ? <FolderOpen size={16} /> : <Folder size={16} />}
                  <span className="tree-row__label typography-large">
                    {node.name}
                  </span>
                </button>
              </div>
              {isExpanded ? (
                <MemoryTree
                  nodes={node.children}
                  expandedFolderIds={expandedFolderIds}
                  selectedDocumentId={selectedDocumentId}
                  onToggleFolder={onToggleFolder}
                  onSelectDocument={onSelectDocument}
                  depth={depth + 1}
                />
              ) : null}
            </div>
          );
        }

        const isSelected = node.id === selectedDocumentId;

        return (
          <div key={node.id} className="tree-row" style={padding}>
            <button
              type="button"
              className="tree-row__button"
              data-selected={isSelected}
              aria-current={isSelected ? "true" : undefined}
              onClick={() => onSelectDocument(node.id)}
            >
              <FileText size={16} />
              <span className="tree-row__label typography-large">
                {node.name}
              </span>
            </button>
          </div>
        );
      })}
    </>
  );
}

function ProjectResourceTree({
  projectId,
  directoryPath,
  listings,
  loadingPaths,
  errors,
  expandedPaths,
  selectedResourcePath,
  onToggleDirectory,
  onSelectResource,
  onRetry,
  depth = 0,
}: {
  projectId: string;
  directoryPath: string;
  listings: Record<string, ProjectResourceListingResponse>;
  loadingPaths: Record<string, boolean>;
  errors: Record<string, string>;
  expandedPaths: Set<string>;
  selectedResourcePath?: string;
  onToggleDirectory: (path: string) => void;
  onSelectResource: (resource: ProjectResourceFileEntry) => void;
  onRetry: (path: string) => void;
  depth?: number;
}) {
  const key = projectId + "\u0000" + directoryPath;
  const listing = listings[key];
  if (!listing) {
    if (loadingPaths[key]) {
      return <p className="sidebar-empty">Loading files...</p>;
    }
    if (errors[key]) {
      return (
        <div className="sidebar-resource-error">
          <p role="alert">{errors[key]}</p>
          <button
            type="button"
            className="command-button"
            onClick={() => onRetry(directoryPath)}
          >
            Retry
          </button>
        </div>
      );
    }
    return null;
  }
  if (listing.entries.length === 0) {
    return <p className="sidebar-empty">No files in this folder.</p>;
  }

  return (
    <>
      {listing.entries.map((entry) => {
        const padding = { paddingInlineStart: `${12 + depth * 16}px` };
        const entryKey = projectId + "\u0000" + entry.path;
        if (entry.kind === "directory") {
          const expanded = expandedPaths.has(entryKey);
          return (
            <div key={entry.path}>
              <div className="tree-row tree-row--folder" style={padding}>
                <button
                  type="button"
                  className="tree-row__disclosure"
                  aria-label={`${expanded ? "Collapse" : "Expand"} ${entry.name}`}
                  aria-expanded={expanded}
                  onClick={() => onToggleDirectory(entry.path)}
                >
                  {expanded ? (
                    <ChevronDown size={16} />
                  ) : (
                    <ChevronRight size={16} />
                  )}
                </button>
                <button
                  type="button"
                  className="tree-row__button"
                  aria-expanded={expanded}
                  onClick={() => onToggleDirectory(entry.path)}
                >
                  {expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
                  <span className="tree-row__label typography-large">
                    {entry.name}
                  </span>
                </button>
              </div>
              {expanded ? (
                <ProjectResourceTree
                  projectId={projectId}
                  directoryPath={entry.path}
                  listings={listings}
                  loadingPaths={loadingPaths}
                  errors={errors}
                  expandedPaths={expandedPaths}
                  selectedResourcePath={selectedResourcePath}
                  onToggleDirectory={onToggleDirectory}
                  onSelectResource={onSelectResource}
                  onRetry={onRetry}
                  depth={depth + 1}
                />
              ) : null}
            </div>
          );
        }

        const formattedSize = formatFileSize(entry.sizeBytes);

        return (
          <div key={entry.path} className="tree-row" style={padding}>
            <button
              type="button"
              className="tree-row__button tree-row__button--resource"
              data-selected={selectedResourcePath === entry.path}
              aria-current={
                selectedResourcePath === entry.path ? "true" : undefined
              }
              aria-label={`${entry.name}, ${formattedSize}`}
              title={`${entry.name} · ${formattedSize}`}
              onClick={() => onSelectResource(entry)}
            >
              <FileText size={16} />
              <span className="tree-row__content">
                <span className="tree-row__label typography-large">
                  {entry.name}
                </span>
                <span className="tree-row__meta typography-small">
                  {formattedSize}
                </span>
              </span>
            </button>
          </div>
        );
      })}
    </>
  );
}

function AgentRow({
  project,
  agent,
  promptCatalog,
  depth,
  isSelected,
  onSelectConversation,
  expanded = false,
  onToggleArtifacts,
}: {
  project: Project;
  agent: Agent;
  promptCatalog?: PromptCatalogSnapshot | null;
  depth: number;
  isSelected: boolean;
  onSelectConversation: (conversationId: string) => void;
  expanded?: boolean;
  onToggleArtifacts?: () => void;
}) {
  const indicatorStatus = agentIndicatorStatus(project, agent);
  const workerRecord =
    agent.kind === "worker"
      ? project.workers?.find((worker) => worker.id === agent.id)
      : undefined;
  const presetId = agent.presetId ?? workerRecord?.presetId;
  const isWorking =
    indicatorStatus === "Active" || indicatorStatus === "Running";
  const displayStatus = isWorking
    ? "Working"
    : agent.kind === "worker" && indicatorStatus === "Needs Owner"
      ? "Action required"
      : indicatorStatus;
  const workerPresetLabel =
    agent.kind === "worker"
      ? getPresetLabel("worker", presetId, promptCatalog)
      : undefined;
  const workerMetadata =
    agent.kind === "worker"
      ? [workerPresetLabel, displayStatus].filter(Boolean).join(" · ")
      : undefined;
  const rowMetadata =
    agent.kind === "worker" ? workerMetadata : `Owner · ${displayStatus}`;
  const workerSummary =
    rowMetadata && agent.kind === "worker"
      ? `${agent.name} · ${rowMetadata}`
      : undefined;
  return (
    <div
      className="tree-row sidebar-agent-row"
      style={{ paddingInlineStart: `${12 + depth * 16}px` }}
    >
      <button
        type="button"
        className="tree-row__button tree-row__button--agent"
        data-selected={isSelected}
        aria-current={isSelected ? "true" : undefined}
        aria-label={workerSummary}
        title={workerSummary ?? agent.name}
        onClick={() => onSelectConversation(agent.conversationId)}
      >
        <span
          className="status-dot"
          data-status={indicatorStatus}
          aria-hidden="true"
        />
        <span className="tree-row__content">
          <span className="tree-row__label typography-large">{agent.name}</span>
          <span
            className={
              "tree-row__meta typography-small" +
              (agent.kind === "worker" ? " tree-row__meta--worker" : "") +
              (isWorking ? " tree-row__meta--working" : "")
            }
          >
            {rowMetadata}
          </span>
        </span>
      </button>
      {onToggleArtifacts ? (
        <button
          type="button"
          className="tree-row__disclosure sidebar-agent-row__disclosure"
          aria-label={`${expanded ? "Collapse" : "Expand"} artifacts for ${agent.name}`}
          aria-expanded={expanded}
          onClick={onToggleArtifacts}
        >
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </button>
      ) : null}
    </div>
  );
}

function agentIndicatorStatus(project: Project, agent: Agent): string {
  const attention = getWorkerAttention(project, agent);
  if (attention?.level === "error") {
    return "Error";
  }
  if (attention) {
    return "Needs Owner";
  }
  return agent.status;
}

function workerDisplayPriority(project: Project, worker: Agent): number {
  const status = agentIndicatorStatus(project, worker);
  if (status === "Error" || status === "Needs Owner") return 0;
  if (status === "Active" || status === "Running") return 1;
  if (status === "Idle") return 3;
  return 2;
}

const FILE_SIZE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];

function formatFileSize(byteSize: number): string {
  let value = byteSize;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < FILE_SIZE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  let roundedValue = Math.round(value * 10) / 10;
  if (roundedValue >= 1000 && unitIndex < FILE_SIZE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
    roundedValue = Math.round(value * 10) / 10;
  }

  const formattedValue = Number.isInteger(roundedValue)
    ? String(roundedValue)
    : roundedValue.toFixed(1);
  return `${formattedValue} ${FILE_SIZE_UNITS[unitIndex]}`;
}

function formatArchivedAt(timestamp: string): string {
  const date = new Date(timestamp);
  const twoDigits = (value: number) => String(value).padStart(2, "0");
  return `${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())} ${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

function ArtifactRow({
  artifact,
  depth,
  selected,
  onSelect,
}: {
  artifact: ArtifactDocumentMetadata | ArtifactArchiveMetadata;
  depth: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const isArchive = "archiveReference" in artifact;
  const timestamp = isArchive
    ? formatArchivedAt(artifact.archivedAt)
    : artifact.submittedAt;

  return (
    <div
      className="tree-row"
      style={{ paddingInlineStart: `${12 + depth * 16}px` }}
    >
      <button
        type="button"
        className="tree-row__button"
        data-selected={selected}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
      >
        <FileText size={16} />
        <span className="tree-row__content">
          <span
            className={`tree-row__label ${isArchive ? "typography-medium" : "typography-large"}`}
          >
            {artifact.documentName}
          </span>
          <span className="tree-row__meta typography-small">
            {formatFileSize(artifact.byteSize)} · {timestamp}
          </span>
        </span>
      </button>
    </div>
  );
}

export function Sidebar({
  project,
  promptCatalog,
  previewDocumentId,
  onToggleFolder,
  onSelectDocument,
  onSelectConversation,
  onOpenAddOwner,
  projectClosePending = false,
  artifacts = [],
  archivedArtifacts = [],
  artifactLoading = false,
  artifactError,
  selectedArtifactKey,
  onSelectArtifact,
  onStorageModeChange,
  storageModePending = false,
  storageModeError,
  developmentStagePending = false,
  developmentStageError,
  onDevelopmentStageChange,
  defaultBranchPending = false,
  defaultBranchError,
  onDefaultBranchChange,
  selectedResourcePath,
  onSelectResource,
}: SidebarProps) {
  const [expandedWorkerIds, setExpandedWorkerIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedIdleOwnerIds, setExpandedIdleOwnerIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedArchivedOwners, setExpandedArchivedOwners] = useState<
    Set<string>
  >(() => new Set());
  const [collapsedSections, setCollapsedSections] = useState({
    memory: false,
    agents: false,
  });
  const [resourceTab, setResourceTab] = useState<"memory" | "files">("memory");
  const [resourceListings, setResourceListings] = useState<
    Record<string, ProjectResourceListingResponse>
  >({});
  const [resourceLoadingPaths, setResourceLoadingPaths] = useState<
    Record<string, boolean>
  >({});
  const [resourceErrors, setResourceErrors] = useState<Record<string, string>>(
    {},
  );
  const [expandedResourcePaths, setExpandedResourcePaths] = useState<
    Set<string>
  >(() => new Set());
  const [branchSettings, setBranchSettings] = useState<{
    projectId: string;
    branches: string[];
    loading: boolean;
    error?: string;
  }>();
  const branchSettingsGeneration = useRef(0);
  const effectiveResourceTab =
    project.origin === "live" && resourceTab === "files" ? "files" : "memory";
  const selectedDocumentId =
    previewDocumentId ??
    (project.selection.kind === "document"
      ? project.selection.documentId
      : undefined);
  const selectedConversationId =
    project.selection.kind === "conversation"
      ? project.selection.conversationId
      : undefined;
  const ownerAgents = getOwnerAgents(project);
  const ownerWorkerGroups = ownerAgents.map((owner) => {
    const workers = getWorkerAgents(project, owner.id)
      .map((worker, index) => ({
        worker,
        index,
        priority: workerDisplayPriority(project, worker),
      }))
      .sort(
        (left, right) =>
          left.priority - right.priority || left.index - right.index,
      );
    return {
      owner,
      visibleWorkers: workers
        .filter((entry) => entry.priority !== 3)
        .map((entry) => entry.worker),
      idleWorkers: workers
        .filter((entry) => entry.priority === 3)
        .map((entry) => entry.worker),
    };
  });
  const canAddOwner = !projectClosePending;
  const groupConversation = project.conversations.find(
    (conversation) => conversation.kind === "group",
  );
  const refreshBranchSettings = useCallback(async () => {
    if (project.origin !== "live") return;
    const generation = ++branchSettingsGeneration.current;
    setBranchSettings({ projectId: project.id, branches: [], loading: true });
    try {
      const response = await fetchProjectGitBranches(project.id);
      if (branchSettingsGeneration.current === generation) {
        setBranchSettings({
          projectId: project.id,
          branches: response.branches,
          loading: false,
        });
      }
    } catch (error: unknown) {
      if (branchSettingsGeneration.current === generation) {
        setBranchSettings({
          projectId: project.id,
          branches: [],
          loading: false,
          error:
            error instanceof Error
              ? error.message
              : "Local branches unavailable",
        });
      }
    }
  }, [project.id, project.origin]);
  useEffect(() => {
    void refreshBranchSettings();
    return () => {
      branchSettingsGeneration.current += 1;
    };
  }, [refreshBranchSettings]);
  const toggleSection = (section: "memory" | "agents") => {
    setCollapsedSections((current) => ({
      ...current,
      [section]: !current[section],
    }));
  };
  const loadResourceDirectory = useCallback(
    async (path: string, retry = false) => {
      const key = project.id + "\u0000" + path;
      if (
        !retry &&
        (resourceListings[key] !== undefined ||
          resourceLoadingPaths[key] === true ||
          resourceErrors[key] !== undefined)
      ) {
        return;
      }
      setResourceLoadingPaths((current) => ({ ...current, [key]: true }));
      setResourceErrors((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      try {
        const listing = await fetchProjectResourceListing(project.id, path);
        setResourceListings((current) => ({ ...current, [key]: listing }));
      } catch (error) {
        setResourceErrors((current) => ({
          ...current,
          [key]:
            error instanceof Error
              ? error.message
              : "Project files unavailable",
        }));
      } finally {
        setResourceLoadingPaths((current) => ({ ...current, [key]: false }));
      }
    },
    [project.id, resourceErrors, resourceListings, resourceLoadingPaths],
  );
  useEffect(() => {
    if (effectiveResourceTab === "files") {
      void loadResourceDirectory("");
    }
  }, [effectiveResourceTab, loadResourceDirectory]);
  const toggleResourceDirectory = (path: string) => {
    const key = project.id + "\u0000" + path;
    const expanded = expandedResourcePaths.has(key);
    setExpandedResourcePaths((current) => {
      const next = new Set(current);
      if (expanded) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
    if (!expanded) {
      void loadResourceDirectory(path);
    }
  };
  const renderWorkerRows = (workers: Agent[]) =>
    workers.map((worker) => (
      <div key={worker.id}>
        <AgentRow
          project={project}
          agent={worker}
          promptCatalog={promptCatalog}
          depth={1}
          isSelected={selectedConversationId === worker.conversationId}
          onSelectConversation={onSelectConversation}
          expanded={expandedWorkerIds.has(worker.id)}
          onToggleArtifacts={
            artifacts.some(
              (artifact) =>
                "workerId" in artifact && artifact.workerId === worker.id,
            )
              ? () =>
                  setExpandedWorkerIds((current) => {
                    const next = new Set(current);
                    if (next.has(worker.id)) next.delete(worker.id);
                    else next.add(worker.id);
                    return next;
                  })
              : undefined
          }
        />
        {expandedWorkerIds.has(worker.id)
          ? artifacts
              .filter(
                (artifact) =>
                  "workerId" in artifact && artifact.workerId === worker.id,
              )
              .map((artifact) => (
                <ArtifactRow
                  key={artifact.documentName}
                  artifact={artifact}
                  depth={2}
                  selected={
                    selectedArtifactKey ===
                    artifact.ownerId +
                      "\u0000" +
                      ("archiveReference" in artifact
                        ? artifact.archiveReference
                        : worker.name + "/" + artifact.documentName)
                  }
                  onSelect={() => onSelectArtifact(artifact)}
                />
              ))
          : null}
      </div>
    ));

  return (
    <aside className="sidebar" aria-label="Project navigation">
      <section
        className="sidebar-section"
        data-collapsed={collapsedSections.memory}
      >
        <header className="section-header">
          <h2>
            {effectiveResourceTab === "memory"
              ? "Project Memory"
              : "Project Files"}
          </h2>
          <button
            type="button"
            className="icon-button sidebar-section__collapse"
            aria-expanded={!collapsedSections.memory}
            aria-label={`${collapsedSections.memory ? "Expand" : "Collapse"} ${effectiveResourceTab === "memory" ? "Project Memory" : "Project Files"}`}
            title={`${collapsedSections.memory ? "Expand" : "Collapse"} ${effectiveResourceTab === "memory" ? "Project Memory" : "Project Files"}`}
            onClick={() => toggleSection("memory")}
          >
            {collapsedSections.memory ? (
              <ChevronDown size={17} />
            ) : (
              <ChevronUp size={17} />
            )}
          </button>
        </header>
        <div
          className="sidebar-resource-tabs"
          role="tablist"
          aria-label="Project resources"
          hidden={collapsedSections.memory}
        >
          <button
            type="button"
            role="tab"
            aria-selected={effectiveResourceTab === "memory"}
            className="sidebar-resource-tab"
            data-active={effectiveResourceTab === "memory"}
            onClick={() => setResourceTab("memory")}
          >
            Memory
          </button>
          {project.origin === "live" ? (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveResourceTab === "files"}
              className="sidebar-resource-tab"
              data-active={effectiveResourceTab === "files"}
              onClick={() => setResourceTab("files")}
            >
              Files
            </button>
          ) : null}
        </div>
        <div
          className="section-body"
          aria-label={
            effectiveResourceTab === "memory"
              ? "Project memory"
              : "Project files"
          }
          hidden={collapsedSections.memory}
        >
          {effectiveResourceTab === "memory" ? (
            project.memory.length > 0 ? (
              <MemoryTree
                nodes={project.memory}
                expandedFolderIds={project.expandedFolderIds}
                selectedDocumentId={selectedDocumentId}
                onToggleFolder={onToggleFolder}
                onSelectDocument={onSelectDocument}
              />
            ) : (
              <p className="sidebar-empty">No Markdown material yet.</p>
            )
          ) : (
            <ProjectResourceTree
              projectId={project.id}
              directoryPath=""
              listings={resourceListings}
              loadingPaths={resourceLoadingPaths}
              errors={resourceErrors}
              expandedPaths={expandedResourcePaths}
              selectedResourcePath={selectedResourcePath}
              onToggleDirectory={toggleResourceDirectory}
              onSelectResource={(resource) => onSelectResource?.(resource)}
              onRetry={(path) => void loadResourceDirectory(path, true)}
            />
          )}
        </div>
      </section>

      <section
        className="sidebar-section"
        data-collapsed={collapsedSections.agents}
      >
        <header className="section-header">
          <h2>Agents</h2>
          <div className="section-header__actions">
            <button
              type="button"
              className="icon-button"
              aria-label="Add Owner"
              title="Add Owner"
              onClick={onOpenAddOwner}
              disabled={!canAddOwner}
            >
              <Plus size={18} />
            </button>
            <button
              type="button"
              className="icon-button sidebar-section__collapse"
              aria-expanded={!collapsedSections.agents}
              aria-label={`${collapsedSections.agents ? "Expand" : "Collapse"} Agents`}
              title={`${collapsedSections.agents ? "Expand" : "Collapse"} Agents`}
              onClick={() => toggleSection("agents")}
            >
              {collapsedSections.agents ? (
                <ChevronDown size={17} />
              ) : (
                <ChevronUp size={17} />
              )}
            </button>
          </div>
        </header>
        <div className="section-body" aria-label="Agents">
          {artifactLoading ? (
            <p className="sidebar-empty">Loading Worker Artifacts...</p>
          ) : artifactError ? (
            <p className="sidebar-empty" role="alert">
              {artifactError}
            </p>
          ) : null}
          {groupConversation ? (
            <div className="tree-row">
              <button
                type="button"
                className="tree-row__button tree-row__button--agent"
                data-selected={selectedConversationId === groupConversation.id}
                aria-current={
                  selectedConversationId === groupConversation.id
                    ? "true"
                    : undefined
                }
                onClick={() => onSelectConversation(groupConversation.id)}
              >
                <MessageSquare size={16} />
                <span className="tree-row__content">
                  <span className="tree-row__label typography-large">
                    Owner + User
                  </span>
                  <span className="tree-row__meta typography-small">
                    Group conversation
                  </span>
                </span>
              </button>
            </div>
          ) : null}

          {ownerAgents.length > 0 ? (
            ownerWorkerGroups.map(({ owner, visibleWorkers, idleWorkers }) => (
              <div key={owner.id}>
                <AgentRow
                  project={project}
                  agent={owner}
                  promptCatalog={promptCatalog}
                  depth={0}
                  isSelected={selectedConversationId === owner.conversationId}
                  onSelectConversation={onSelectConversation}
                />
                {renderWorkerRows(visibleWorkers)}
                {idleWorkers.length > 0 ? (
                  <div>
                    <button
                      type="button"
                      className="tree-row__button tree-row__button--agent sidebar-idle-workers"
                      aria-expanded={expandedIdleOwnerIds.has(owner.id)}
                      style={{ paddingInlineStart: "28px" }}
                      onClick={() =>
                        setExpandedIdleOwnerIds((current) => {
                          const next = new Set(current);
                          if (next.has(owner.id)) next.delete(owner.id);
                          else next.add(owner.id);
                          return next;
                        })
                      }
                    >
                      <span className="tree-row__content">
                        <span className="tree-row__label typography-large">
                          Idle Worker{idleWorkers.length === 1 ? "" : "s"} (
                          {idleWorkers.length})
                        </span>
                      </span>
                      {expandedIdleOwnerIds.has(owner.id) ? (
                        <ChevronDown size={16} />
                      ) : (
                        <ChevronRight size={16} />
                      )}
                    </button>
                    {expandedIdleOwnerIds.has(owner.id)
                      ? renderWorkerRows(idleWorkers)
                      : null}
                  </div>
                ) : null}
                {archivedArtifacts.some(
                  (artifact) => artifact.ownerId === owner.id,
                ) ? (
                  <div>
                    <button
                      type="button"
                      className="tree-row__button tree-row__button--agent sidebar-archived-workers"
                      aria-expanded={expandedArchivedOwners.has(owner.id)}
                      style={{ paddingInlineStart: "28px" }}
                      onClick={() =>
                        setExpandedArchivedOwners((current) => {
                          const next = new Set(current);
                          if (next.has(owner.id)) next.delete(owner.id);
                          else next.add(owner.id);
                          return next;
                        })
                      }
                    >
                      <span className="tree-row__content">
                        <span className="tree-row__label typography-large">
                          {`Archived docs (${archivedArtifacts.filter((artifact) => artifact.ownerId === owner.id).length})`}
                        </span>
                      </span>
                      {expandedArchivedOwners.has(owner.id) ? (
                        <ChevronDown size={16} />
                      ) : (
                        <ChevronRight size={16} />
                      )}
                    </button>
                    {expandedArchivedOwners.has(owner.id)
                      ? Array.from(
                          new Set(
                            archivedArtifacts
                              .filter(
                                (artifact) => artifact.ownerId === owner.id,
                              )
                              .map((artifact) => artifact.workerName),
                          ),
                        ).map((workerName) => (
                          <div key={workerName}>
                            <div
                              className="tree-row tree-row--folder"
                              style={{ paddingInlineStart: "44px" }}
                            >
                              <span className="tree-row__button">
                                <Folder size={16} />
                                <span className="tree-row__label typography-large">
                                  {workerName}
                                </span>
                              </span>
                            </div>
                            {archivedArtifacts
                              .filter(
                                (artifact) =>
                                  artifact.ownerId === owner.id &&
                                  artifact.workerName === workerName,
                              )
                              .map((artifact) => (
                                <ArtifactRow
                                  key={artifact.archiveReference}
                                  artifact={artifact}
                                  depth={3}
                                  selected={
                                    selectedArtifactKey ===
                                    artifact.ownerId +
                                      "\u0000" +
                                      artifact.archiveReference
                                  }
                                  onSelect={() => onSelectArtifact(artifact)}
                                />
                              ))}
                          </div>
                        ))
                      : null}
                  </div>
                ) : null}
              </div>
            ))
          ) : (
            <p className="sidebar-empty">No Owners yet.</p>
          )}
        </div>
      </section>
      {project.origin === "live" ? (
        <section className="sidebar-section">
          <details
            className="sidebar-details"
            onToggle={(event) => {
              if (event.currentTarget.open) void refreshBranchSettings();
            }}
          >
            <summary className="section-header">
              <h2>Project settings</h2>
            </summary>
            <div className="section-body" aria-label="Project settings">
              <label className="sidebar-setting">
                <span className="tree-row__meta typography-small">
                  Development stage
                </span>
                <select
                  className="text-field"
                  value={project.developmentStage ?? ""}
                  disabled={
                    !onDevelopmentStageChange || developmentStagePending
                  }
                  onChange={(event) =>
                    void onDevelopmentStageChange?.(
                      event.target.value === ""
                        ? null
                        : (event.target.value as ProjectDevelopmentStage),
                    )
                  }
                >
                  <option value="">Unset</option>
                  {PROJECT_DEVELOPMENT_STAGES.map((stage) => (
                    <option key={stage} value={stage}>
                      {stage.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
              {developmentStagePending ? (
                <p className="sidebar-empty">Saving development stage...</p>
              ) : null}
              {developmentStageError ? (
                <p className="sidebar-empty" role="alert">
                  {developmentStageError}
                </p>
              ) : null}
              <label className="sidebar-setting">
                <span className="tree-row__meta typography-small">
                  Default target branch
                </span>
                <select
                  className="text-field"
                  aria-label="Default target branch"
                  value={project.defaultBranch ?? ""}
                  disabled={
                    !onDefaultBranchChange ||
                    defaultBranchPending ||
                    branchSettings?.projectId !== project.id ||
                    branchSettings?.loading === true
                  }
                  onChange={(event) =>
                    void onDefaultBranchChange?.(event.target.value)
                  }
                >
                  <option value="" disabled>
                    Select a local branch
                  </option>
                  {project.defaultBranch &&
                  !branchSettings?.branches.includes(project.defaultBranch) ? (
                    <option value={project.defaultBranch} disabled>
                      {project.defaultBranch} (unavailable)
                    </option>
                  ) : null}
                  {(branchSettings?.projectId === project.id
                    ? branchSettings.branches
                    : []
                  ).map((branch) => (
                    <option key={branch} value={branch}>
                      {branch}
                    </option>
                  ))}
                </select>
              </label>
              {defaultBranchPending || branchSettings?.loading ? (
                <p className="sidebar-empty">Checking default branch...</p>
              ) : null}
              {project.defaultBranchError || defaultBranchError ? (
                <div className="sidebar-resource-error" role="alert">
                  <p>{project.defaultBranchError ?? defaultBranchError}</p>
                  {project.defaultBranch ? (
                    <button
                      type="button"
                      className="command-button"
                      disabled={defaultBranchPending || !onDefaultBranchChange}
                      onClick={() => {
                        void refreshBranchSettings();
                        void onDefaultBranchChange?.(project.defaultBranch!);
                      }}
                    >
                      Retry checkout
                    </button>
                  ) : null}
                </div>
              ) : null}
              {branchSettings?.projectId === project.id &&
              branchSettings.error ? (
                <p className="sidebar-empty" role="alert">
                  {branchSettings.error}
                </p>
              ) : null}
              <ProjectWorktreeSettings projectId={project.id} />
            </div>
          </details>
        </section>
      ) : null}
      <section className="sidebar-section">
        <details className="sidebar-details">
          <summary className="section-header">
            <h2>Artifact storage</h2>
          </summary>
          <div className="section-body" aria-label="Artifact storage settings">
            <label className="sidebar-setting">
              <span className="tree-row__meta typography-small">
                Storage location
              </span>
              <select
                className="text-field"
                value={project.artifactStorage?.mode ?? "app-data"}
                disabled={
                  !onStorageModeChange ||
                  storageModePending ||
                  Boolean(project.artifactStorage?.lockedAt)
                }
                onChange={(event) =>
                  void onStorageModeChange?.(
                    event.target.value as ArtifactStorageMode,
                  )
                }
              >
                <option value="app-data">Application data</option>
                <option value="project-local">Project-local data</option>
              </select>
            </label>
            <p className="sidebar-empty">
              {project.artifactStorage?.mode === "project-local"
                ? "Artifacts stay in the project-local OwnerFlow data directory."
                : "Artifacts stay in the application data directory."}
            </p>
            {project.artifactStorage?.lockedAt ? (
              <p className="sidebar-empty">
                Storage location is locked after the first Worker is created.
              </p>
            ) : null}
            {storageModePending ? (
              <p className="sidebar-empty">Saving storage location...</p>
            ) : null}
            {storageModeError ? (
              <p className="sidebar-empty" role="alert">
                {storageModeError}
              </p>
            ) : null}
          </div>
        </details>
      </section>
    </aside>
  );
}
