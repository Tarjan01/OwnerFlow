import {
  type Agent,
  type Conversation,
  type PersistedOwnerV1,
  type PersistedCompactionMarkerV1,
  type PersistedProjectV1,
  type Project,
  type PersistedRetainedWorktreeV1,
  type TimelineItem,
} from "@ownerflow/shared";
import { createWorker, createWorkerAgent } from "../worker/state";
import { artifactStorageConfigForProject } from "../artifacts/config";

export function updateProject(
  projects: Array<Project>,
  projectId: string,
  updater: (project: Project) => Project,
): Array<Project> {
  return projects.map((project) =>
    project.id === projectId ? updater(project) : project,
  );
}

export function upsertConversation(
  project: Project,
  conversation: Conversation,
): Project {
  const index = project.conversations.findIndex(
    (entry) => entry.id === conversation.id,
  );

  if (index === -1) {
    return {
      ...project,
      conversations: [...project.conversations, conversation],
    };
  }

  const next = project.conversations.slice();
  next[index] = conversation;

  return {
    ...project,
    conversations: next,
  };
}

export function isProjectOpen(project: { open?: boolean }): boolean {
  return project.open !== false;
}

export function setProjectOpen<T extends { open?: boolean }>(
  project: T,
  open: boolean,
): T {
  if (open) {
    if (project.open === undefined) {
      return project;
    }

    const { open: _open, ...next } = project;
    return next as T;
  }

  if (project.open === false) {
    return project;
  }

  return { ...project, open: false } as T;
}

export function restoreProjectOpen<T extends { open?: boolean }>(
  project: T,
  open: boolean | undefined,
): T {
  if (open === undefined) {
    const { open: _open, ...next } = project;
    return next as T;
  }

  return { ...project, open };
}

export function createRetainedWorktree(
  owner: PersistedOwnerV1,
  project: PersistedProjectV1,
  removed = false,
): PersistedRetainedWorktreeV1 {
  return {
    worktreePath: owner.worktreePath,
    branch: owner.branch,
    repoRoot: project.repoRoot,
    gitCommonDir: project.gitCommonDir,
    ...(removed ? { removed: true } : {}),
  };
}

export function createWorkerConversation(
  conversationId: string,
  title: string,
  workerId: string,
): Conversation {
  return {
    id: conversationId,
    kind: "worker",
    title,
    origin: "live",
    agentId: workerId,
    messages: [],
    timelineItems: [],
  };
}

export function createCompactionActivity(
  marker: PersistedCompactionMarkerV1,
): TimelineItem {
  return {
    kind: "activity",
    id: marker.itemId,
    activityType: "compaction",
    title: "Context Compacted",
    status: "completed",
  };
}

export function createOwnerConversation(
  conversationId: string,
  title: string,
  ownerId: string,
  compactionMarkers: Array<PersistedCompactionMarkerV1> = [],
): Conversation {
  const timelineItems = compactionMarkers
    .filter((marker) => marker.completed)
    .map(createCompactionActivity);
  return {
    id: conversationId,
    kind: "owner",
    title,
    origin: "live",
    agentId: ownerId,
    messages: [],
    timelineItems,
  };
}

export function createOwnerAgent(
  owner: PersistedOwnerV1,
  conversationId: string,
  status: Agent["status"] = "Idle",
): Agent {
  return {
    id: owner.id,
    kind: "owner",
    name: owner.name,
    prompt: owner.prompt,
    presetId: owner.presetId,
    model: owner.model,
    effort: owner.effort,
    status: owner.recoveryError ? "Recovery failed" : status,
    origin: "live",
    conversationId,
    branch: owner.branch,
    worktreePath: owner.worktreePath,
    threadId: owner.threadId,
    worktreeOrigin: owner.worktreeOrigin,
    runtimeError: owner.recoveryError,
  };
}

export function applyInitialLiveSelection(project: Project): Project {
  return projectOwnerAgents(project).length > 0 &&
    project.selection.kind === "empty" &&
    project.conversations.length > 0
    ? {
        ...project,
        selection: {
          kind: "conversation",
          conversationId: project.conversations[0].id,
        },
      }
    : project;
}

export function createLiveProject(
  id: string,
  name: string,
  repoRoot: string,
  gitCommonDir: string,
  baseCommit: string | null,
  importedAt: string,
  defaultBranch?: string,
): Project {
  return {
    id,
    name,
    repoPath: repoRoot,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    workers: [],
    ownerRequests: [],
    retainedWorktrees: [],
    artifactStorage: { mode: "app-data" },
    ...(defaultBranch ? { defaultBranch } : {}),
    gitCommonDir,
    ...(baseCommit === null
      ? {}
      : { baseCommit, shortCommit: baseCommit.slice(0, 7) }),
    importedAt,
    trust: "trusted",
  };
}

export function createLiveProjectSkeleton(
  project: PersistedProjectV1,
): Project {
  const workers = (project.workers ?? []).map((worker) => createWorker(worker));
  const agents = [
    ...project.owners.map((owner) =>
      createOwnerAgent(owner, owner.id + "-conversation"),
    ),
    ...workers.map((worker) =>
      createWorkerAgent(
        worker,
        project.owners.find((owner) => owner.id === worker.ownerId),
        worker.status,
      ),
    ),
  ];

  return {
    id: project.id,
    name: project.name,
    repoPath: project.repoRoot,
    origin: "live",
    badge: "Live",
    selection: project.selection ?? { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    ...(project.open === false ? { open: false } : {}),
    conversations: [
      ...project.owners.map((owner) =>
        createOwnerConversation(
          owner.id + "-conversation",
          owner.name,
          owner.id,
          (project.compactionMarkers ?? []).filter(
            (marker) => marker.ownerId === owner.id,
          ),
        ),
      ),
      ...workers.map((worker) =>
        createWorkerConversation(
          worker.id + "-conversation",
          worker.name,
          worker.id,
        ),
      ),
    ],
    agents,
    workers,
    ownerRequests: [],
    ...(project.developmentStage === undefined
      ? {}
      : { developmentStage: project.developmentStage }),
    ...(project.defaultBranch === undefined
      ? {}
      : { defaultBranch: project.defaultBranch }),
    gitCommonDir: project.gitCommonDir,
    baseCommit: project.baseCommit,
    shortCommit: project.baseCommit?.slice(0, 7),
    importedAt: project.importedAt,
    trust: project.trust,
    retainedWorktrees: (project.retainedWorktrees ?? []).map((worktree) => ({
      ...worktree,
    })),
    artifactStorage: artifactStorageConfigForProject(project),
  };
}

export function projectHasOwner(project: Project): boolean {
  return project.agents.some((agent) => agent.kind === "owner");
}

function projectOwnerAgents(project: Project): Agent[] {
  return project.agents.filter((agent) => agent.kind === "owner");
}

export function findAgentById(
  project: Project,
  agentId: string,
): Agent | undefined {
  return project.agents.find((agent) => agent.id === agentId);
}

export function findProjectById(
  projects: Array<Project>,
  projectId: string,
): Project | undefined {
  return projects.find((project) => project.id === projectId);
}

export function findProjectByOwnerId(
  projects: Array<Project>,
  ownerId: string,
): Project | undefined {
  return projects.find((project) =>
    project.agents.some((agent) => agent.id === ownerId),
  );
}

export function findProjectByAgentId(
  projects: Array<Project>,
  agentId: string,
): Project | undefined {
  return projects.find((project) =>
    project.agents.some((agent) => agent.id === agentId),
  );
}

export function findConversation(
  project: Project,
  conversationId: string,
): Conversation | undefined {
  return project.conversations.find(
    (conversation) => conversation.id === conversationId,
  );
}
