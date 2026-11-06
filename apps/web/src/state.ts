import { resolveAgentDraft } from "./agentCatalog";
import type {
  Agent,
  AgentStatus,
  AppState,
  Conversation,
  OwnerRequest,
  Project,
} from "./domain";
import { createSeedProjects } from "./fixtures";

export type AppAction =
  | { type: "setActiveProject"; projectId: string }
  | { type: "selectDocument"; projectId: string; documentId: string }
  | { type: "selectConversation"; projectId: string; conversationId: string }
  | { type: "toggleFolder"; projectId: string; folderId: string }
  | { type: "closeProject"; projectId: string }
  | { type: "createPreviewProject"; repoPath: string; projectName: string }
  | {
      type: "addOwner";
      projectId: string;
      presetId?: string;
      name: string;
      prompt: string;
    }
  | {
      type: "appendMessage";
      projectId: string;
      conversationId: string;
      body: string;
    }
  | { type: "interruptAgent"; projectId: string; agentId: string };

export function createInitialState(includeFixtures = true): AppState {
  const projects = includeFixtures ? createSeedProjects() : [];

  return {
    projects,
    activeProjectId: projects[0]?.id ?? "",
    nextId: 1,
  };
}

function updateProject(
  state: AppState,
  projectId: string,
  updater: (project: Project) => Project,
): AppState {
  return {
    ...state,
    projects: state.projects.map((project) =>
      project.id === projectId ? updater(project) : project,
    ),
  };
}

function closeProject(state: AppState, projectId: string): AppState {
  const projects = state.projects.filter((project) => project.id !== projectId);
  return {
    ...state,
    projects,
    activeProjectId:
      state.activeProjectId === projectId
        ? (projects[0]?.id ?? "")
        : state.activeProjectId,
  };
}

function toggleFolderIds(folderIds: string[], folderId: string): string[] {
  return folderIds.includes(folderId)
    ? folderIds.filter((id) => id !== folderId)
    : [...folderIds, folderId];
}

function buildPreviewProject(
  projectId: string,
  repoPath: string,
  name: string,
): Project {
  return {
    id: projectId,
    name,
    repoPath,
    origin: "session",
    badge: "Demo",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [
      {
        id: projectId + "-group",
        kind: "group",
        title: "Owner + User",
        origin: "session",
        participantLabels: ["User"],
        messages: [],
      },
    ],
    agents: [],
    ownerRequests: [],
  };
}

function buildSessionOwner(
  agentId: string,
  conversationId: string,
  values: {
    name: string;
    prompt: string;
    presetId?: string;
  },
): Agent {
  return {
    id: agentId,
    kind: "owner",
    name: values.name,
    prompt: values.prompt,
    presetId: values.presetId,
    status: "Idle",
    origin: "session",
    conversationId,
  };
}

function createPreviewMessage(id: string, body: string) {
  return {
    id,
    authorKind: "user" as const,
    authorLabel: "User",
    kind: "message" as const,
    body,
    createdAt: "Now",
    deliveryStatus: "not-sent" as const,
  };
}

function createPreviewEvent(id: string, body: string) {
  return {
    id,
    authorKind: "system" as const,
    authorLabel: "System",
    kind: "event" as const,
    body,
    createdAt: "Now",
    deliveryStatus: "not-sent" as const,
  };
}

function findWorkerRequest(
  project: Project,
  workerId: string,
): { request: OwnerRequest; index: number } | undefined {
  const processingIndex = project.ownerRequests.findIndex(
    (request) =>
      request.workerId === workerId && request.status === "processing",
  );
  const index =
    processingIndex === -1
      ? project.ownerRequests.findIndex(
          (request) =>
            request.workerId === workerId && request.status === "queued",
        )
      : processingIndex;

  if (index === -1) {
    return undefined;
  }

  return { request: project.ownerRequests[index], index };
}

function promoteNextQueuedRequest(
  project: Project,
  ownerId: string,
): {
  ownerRequests: OwnerRequest[];
  promotedWorkerId?: string;
} {
  if (
    project.ownerRequests.some(
      (request) =>
        request.ownerId === ownerId && request.status === "processing",
    )
  ) {
    return { ownerRequests: project.ownerRequests };
  }

  const nextQueuedIndex = project.ownerRequests.findIndex(
    (request) => request.ownerId === ownerId && request.status === "queued",
  );

  if (nextQueuedIndex === -1) {
    return { ownerRequests: project.ownerRequests };
  }

  const promotedWorkerId = project.ownerRequests[nextQueuedIndex]?.workerId;

  return {
    ownerRequests: project.ownerRequests.map((request, index) =>
      index === nextQueuedIndex
        ? { ...request, status: "processing" }
        : request,
    ),
    promotedWorkerId,
  };
}

function updateWorkerRequestStatus(
  project: Project,
  workerId: string,
  nextRequestStatus: OwnerRequest["status"],
  nextWorkerStatus: AgentStatus,
): Project {
  const found = findWorkerRequest(project, workerId);

  if (!found) {
    return project;
  }

  const ownerId = found.request.ownerId;
  const ownerRequests = project.ownerRequests.map((request, index) =>
    index === found.index ? { ...request, status: nextRequestStatus } : request,
  );
  const reconciled = promoteNextQueuedRequest(
    {
      ...project,
      ownerRequests,
    },
    ownerId,
  );

  return {
    ...project,
    ownerRequests: reconciled.ownerRequests,
    agents: project.agents.map((agent) => {
      if (agent.id === workerId) {
        return { ...agent, status: nextWorkerStatus };
      }

      if (agent.id === reconciled.promotedWorkerId) {
        return { ...agent, status: "Waiting for Owner" };
      }

      return agent;
    }),
  };
}

function interruptAgent(
  project: Project,
  agentId: string,
  messageId: string,
): Project {
  const agent = project.agents.find((entry) => entry.id === agentId);

  if (!agent || agent.status === "Interrupted") {
    return project;
  }

  const nextProject: Project =
    agent.kind === "worker" && agent.status === "Waiting for Owner"
      ? updateWorkerRequestStatus(project, agentId, "cancelled", "Interrupted")
      : {
          ...project,
          agents: project.agents.map((entry): Agent => {
            if (entry.id !== agentId) {
              return entry;
            }

            return { ...entry, status: "Interrupted" };
          }),
        };

  return {
    ...nextProject,
    conversations: nextProject.conversations.map((conversation) =>
      conversation.id === agent.conversationId
        ? {
            ...conversation,
            messages: [
              ...conversation.messages,
              createPreviewEvent(
                messageId,
                agent.name + " was interrupted in this preview session.",
              ),
            ],
          }
        : conversation,
    ),
  };
}

function createOwnerConversation(
  conversationId: string,
  name: string,
  agentId: string,
): Conversation {
  return {
    id: conversationId,
    kind: "owner",
    title: name,
    origin: "session",
    agentId,
    messages: [],
  };
}

function createResolvedOwner(values: {
  presetId?: string;
  name: string;
  prompt: string;
}) {
  return resolveAgentDraft({
    kind: "owner",
    ...values,
  });
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case "setActiveProject":
      return { ...state, activeProjectId: action.projectId };
    case "selectDocument":
      return updateProject(state, action.projectId, (project) => ({
        ...project,
        selection: { kind: "document", documentId: action.documentId },
      }));
    case "selectConversation":
      return updateProject(state, action.projectId, (project) => ({
        ...project,
        selection: {
          kind: "conversation",
          conversationId: action.conversationId,
        },
      }));
    case "toggleFolder":
      return updateProject(state, action.projectId, (project) => ({
        ...project,
        expandedFolderIds: toggleFolderIds(
          project.expandedFolderIds,
          action.folderId,
        ),
      }));
    case "closeProject":
      return closeProject(state, action.projectId);
    case "createPreviewProject": {
      const projectId = "project-session-" + state.nextId;
      const previewProject = buildPreviewProject(
        projectId,
        action.repoPath,
        action.projectName,
      );

      return {
        projects: [...state.projects, previewProject],
        activeProjectId: projectId,
        nextId: state.nextId + 1,
      };
    }
    case "addOwner": {
      const agentId = "agent-session-" + state.nextId;
      const conversationId = "conversation-session-" + (state.nextId + 1);
      const resolved = createResolvedOwner({
        presetId: action.presetId,
        name: action.name,
        prompt: action.prompt,
      });

      return {
        ...updateProject(state, action.projectId, (project) => ({
          ...project,
          selection: { kind: "conversation", conversationId },
          agents: [
            ...project.agents,
            buildSessionOwner(agentId, conversationId, resolved),
          ],
          conversations: [
            ...project.conversations,
            createOwnerConversation(conversationId, resolved.name, agentId),
          ],
        })),
        nextId: state.nextId + 2,
      };
    }
    case "appendMessage": {
      const messageId = "message-session-" + state.nextId;

      return {
        ...updateProject(state, action.projectId, (project) => {
          const conversation = project.conversations.find(
            (entry) => entry.id === action.conversationId,
          );
          const agent = conversation
            ? project.agents.find(
                (entry) => entry.conversationId === conversation.id,
              )
            : undefined;
          const shouldAdjustWorker =
            conversation?.kind === "worker" &&
            agent?.kind === "worker" &&
            agent.status === "Waiting for Owner";
          const nextProject = shouldAdjustWorker
            ? updateWorkerRequestStatus(
                project,
                agent.id,
                "superseded",
                "Active",
              )
            : project;

          return {
            ...nextProject,
            conversations: nextProject.conversations.map((entry) =>
              entry.id === action.conversationId
                ? {
                    ...entry,
                    messages: [
                      ...entry.messages,
                      createPreviewMessage(messageId, action.body),
                    ],
                  }
                : entry,
            ),
          };
        }),
        nextId: state.nextId + 1,
      };
    }
    case "interruptAgent":
      return {
        ...updateProject(state, action.projectId, (project) =>
          interruptAgent(
            project,
            action.agentId,
            "message-session-" + state.nextId,
          ),
        ),
        nextId: state.nextId + 1,
      };
    default:
      return state;
  }
}
