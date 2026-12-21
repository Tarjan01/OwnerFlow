import type {
  PersistedOwnerDeletionV1,
  PersistedRetainedWorktreeV1,
  PersistedStateV1,
  Project,
} from "@ownerflow/shared";

export function projectAfterOwnerDetach(
  project: Project,
  ownerId: string,
  retainedWorktree?: PersistedRetainedWorktreeV1,
): Project {
  const owner = project.agents.find((agent) => agent.id === ownerId);
  const retainedStatus = retainedWorktree
    ? project.retainedWorktrees?.find(
        (entry) => entry.worktreePath === retainedWorktree.worktreePath,
      )?.status
    : undefined;
  return {
    ...project,
    agents: project.agents.filter((agent) => agent.id !== ownerId),
    conversations: owner
      ? project.conversations.filter(
          (conversation) => conversation.id !== owner.conversationId,
        )
      : project.conversations,
    ...(retainedWorktree
      ? {
          retainedWorktrees: [
            ...(project.retainedWorktrees ?? []).filter(
              (entry) => entry.worktreePath !== retainedWorktree.worktreePath,
            ),
            {
              ...retainedWorktree,
              ...(retainedStatus ? { status: retainedStatus } : {}),
            },
          ],
        }
      : {}),
    selection:
      owner &&
      project.selection.kind === "conversation" &&
      project.selection.conversationId === owner.conversationId
        ? { kind: "empty" }
        : project.selection,
  };
}

export function projectWithoutOwnerWorkers(
  project: Project,
  ownerId: string,
): Project | undefined {
  const workerIds = (project.workers ?? [])
    .filter((worker) => worker.ownerId === ownerId)
    .map((worker) => worker.id);
  if (workerIds.length === 0) {
    return undefined;
  }
  return {
    ...project,
    workers: (project.workers ?? []).filter(
      (worker) => worker.ownerId !== ownerId,
    ),
    agents: project.agents.filter(
      (agent) =>
        agent.id !== ownerId &&
        !(agent.kind === "worker" && workerIds.includes(agent.id)),
    ),
    conversations: project.conversations.filter(
      (conversation) =>
        conversation.id !== ownerId + "-conversation" &&
        !workerIds.includes(conversation.id.replace(/-conversation$/, "")),
    ),
  };
}

export function projectWithRetainedWorktreeStatus(
  project: Project,
  worktreePath: string,
  removed: boolean,
): Project {
  return {
    ...project,
    retainedWorktrees: (project.retainedWorktrees ?? []).map((worktree) =>
      worktree.worktreePath === worktreePath
        ? { ...worktree, removed }
        : worktree,
    ),
  };
}

export function persistedStateAfterOwnerDetach(
  state: PersistedStateV1,
  input: {
    projectId: string;
    ownerId: string;
    ownerWorktreePath: string;
    retainedWorktree?: PersistedRetainedWorktreeV1;
    deletion: PersistedOwnerDeletionV1;
  },
): PersistedStateV1 {
  const { projectId, ownerId, ownerWorktreePath, retainedWorktree, deletion } =
    input;
  const projectState = state.projects.find((entry) => entry.id === projectId);
  const deletedAgentIds = new Set([
    ownerId,
    ...(projectState?.workers ?? [])
      .filter((worker) => worker.ownerId === ownerId)
      .map((worker) => worker.id),
  ]);
  const queuedMessages = (state.queuedMessages ?? []).filter(
    (entry) =>
      !(
        entry.targetKind === "agent" &&
        entry.projectId === projectId &&
        deletedAgentIds.has(entry.targetId)
      ),
  );
  return {
    ...state,
    activeProjectId: projectId,
    projects: state.projects.map((project) =>
      project.id === projectId
        ? {
            ...project,
            owners: project.owners.filter((entry) => entry.id !== ownerId),
            workers: (project.workers ?? []).filter(
              (worker) => worker.ownerId !== ownerId,
            ),
            artifactArchives: (project.artifactArchives ?? []).filter(
              (archive) => archive.ownerId !== ownerId,
            ),
            ...(retainedWorktree
              ? {
                  retainedWorktrees: [
                    ...(project.retainedWorktrees ?? []).filter(
                      (entry) => entry.worktreePath !== ownerWorktreePath,
                    ),
                    retainedWorktree,
                  ],
                }
              : {}),
          }
        : project,
    ),
    ...(queuedMessages.length > 0
      ? { queuedMessages }
      : { queuedMessages: undefined }),
    ownerDeletions: [...(state.ownerDeletions ?? []), deletion],
  };
}
