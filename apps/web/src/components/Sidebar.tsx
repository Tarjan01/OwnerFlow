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
import { useState } from "react";
import type { Agent, MemoryNode, Project } from "../domain";
import type {
  ArtifactArchiveMetadata,
  ArtifactDocumentMetadata,
  ArtifactStorageMode,
  PromptCatalogSnapshot,
} from "../domain";
import { getPresetLabel } from "../agentCatalog";
import {
  getOwnerAgents,
  getWorkerAttention,
  getWorkerAgents,
} from "../selectors";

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
                  <span className="tree-row__label">{node.name}</span>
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
              <span className="tree-row__label">{node.name}</span>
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
    : indicatorStatus === "Needs Owner"
      ? "Action required"
      : indicatorStatus;
  const workerPresetLabel =
    agent.kind === "worker"
      ? getPresetLabel("worker", presetId, promptCatalog)
      : undefined;
  const workerMetadata =
    agent.kind === "worker"
      ? ["Worker", workerPresetLabel, displayStatus].filter(Boolean).join(" · ")
      : undefined;
  const workerSummary = workerMetadata
    ? `${agent.name} · ${workerMetadata}`
    : undefined;
  return (
    <div
      className="tree-row"
      style={{ paddingInlineStart: `${12 + depth * 16}px` }}
    >
      {onToggleArtifacts ? (
        <button
          type="button"
          className="tree-row__disclosure"
          aria-label={`${expanded ? "Collapse" : "Expand"} artifacts for ${agent.name}`}
          onClick={onToggleArtifacts}
        >
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </button>
      ) : null}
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
          {workerSummary ? (
            <>
              <span className="tree-row__label">{agent.name}</span>
              <span
                className={
                  "tree-row__meta tree-row__meta--worker" +
                  (isWorking ? " tree-row__meta--working" : "")
                }
              >
                {workerMetadata}
              </span>
            </>
          ) : (
            <>
              <span className="tree-row__label">{agent.name}</span>
              <span className="tree-row__meta">Owner · {agent.status}</span>
            </>
          )}
        </span>
      </button>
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
          <span className="tree-row__label">{artifact.documentName}</span>
          <span className="tree-row__meta">
            {artifact.byteSize} bytes ·{" "}
            {"archiveReference" in artifact
              ? artifact.archivedAt
              : artifact.submittedAt}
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
}: SidebarProps) {
  const [expandedWorkerIds, setExpandedWorkerIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedArchivedOwners, setExpandedArchivedOwners] = useState<
    Set<string>
  >(() => new Set());
  const [collapsedSections, setCollapsedSections] = useState({
    memory: false,
    agents: false,
  });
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
  const canAddOwner =
    !projectClosePending &&
    (project.origin !== "live" || ownerAgents.length === 0);
  const groupConversation = project.conversations.find(
    (conversation) => conversation.kind === "group",
  );
  const toggleSection = (section: "memory" | "agents") => {
    setCollapsedSections((current) => ({
      ...current,
      [section]: !current[section],
    }));
  };

  return (
    <aside className="sidebar" aria-label="Project navigation">
      <section
        className="sidebar-section"
        data-collapsed={collapsedSections.memory}
      >
        <header className="section-header">
          <h2>Project Memory</h2>
          <button
            type="button"
            className="icon-button sidebar-section__collapse"
            aria-expanded={!collapsedSections.memory}
            aria-label={`${collapsedSections.memory ? "Expand" : "Collapse"} Project Memory`}
            title={`${collapsedSections.memory ? "Expand" : "Collapse"} Project Memory`}
            onClick={() => toggleSection("memory")}
          >
            {collapsedSections.memory ? (
              <ChevronDown size={17} />
            ) : (
              <ChevronUp size={17} />
            )}
          </button>
        </header>
        <div className="section-body" aria-label="Project memory">
          {project.memory.length > 0 ? (
            <MemoryTree
              nodes={project.memory}
              expandedFolderIds={project.expandedFolderIds}
              selectedDocumentId={selectedDocumentId}
              onToggleFolder={onToggleFolder}
              onSelectDocument={onSelectDocument}
            />
          ) : (
            <p className="sidebar-empty">No Markdown material yet.</p>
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
                  <span className="tree-row__label">Owner + User</span>
                  <span className="tree-row__meta">Group conversation</span>
                </span>
              </button>
            </div>
          ) : null}

          {ownerAgents.length > 0 ? (
            ownerAgents.map((owner) => (
              <div key={owner.id}>
                <AgentRow
                  project={project}
                  agent={owner}
                  promptCatalog={promptCatalog}
                  depth={0}
                  isSelected={selectedConversationId === owner.conversationId}
                  onSelectConversation={onSelectConversation}
                />
                {getWorkerAgents(project, owner.id).map((worker) => (
                  <div key={worker.id}>
                    <AgentRow
                      project={project}
                      agent={worker}
                      promptCatalog={promptCatalog}
                      depth={1}
                      isSelected={
                        selectedConversationId === worker.conversationId
                      }
                      onSelectConversation={onSelectConversation}
                      expanded={expandedWorkerIds.has(worker.id)}
                      onToggleArtifacts={
                        artifacts.some(
                          (artifact) =>
                            "workerId" in artifact &&
                            artifact.workerId === worker.id,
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
                              "workerId" in artifact &&
                              artifact.workerId === worker.id,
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
                ))}
                {archivedArtifacts.some(
                  (artifact) => artifact.ownerId === owner.id,
                ) ? (
                  <div>
                    <button
                      type="button"
                      className="tree-row__button tree-row__button--agent"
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
                      {expandedArchivedOwners.has(owner.id) ? (
                        <ChevronDown size={16} />
                      ) : (
                        <ChevronRight size={16} />
                      )}
                      <span className="tree-row__content">
                        <span className="tree-row__label">
                          Archived Workers
                        </span>
                        <span className="tree-row__meta">
                          Submitted documents
                        </span>
                      </span>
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
                                <span className="tree-row__label">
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
      <section className="sidebar-section">
        <details className="sidebar-details">
          <summary className="section-header">
            <h2>Artifact storage</h2>
          </summary>
          <div className="section-body" aria-label="Artifact storage settings">
            <label className="sidebar-setting">
              <span className="tree-row__meta">Storage location</span>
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
