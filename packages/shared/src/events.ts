import type {
  BrowserState,
  CoordinatorEvent,
  Conversation,
  Project,
  TimelineActionItem,
  TimelineItem,
} from "./api";
import { rebuildTimelineConversation, upsertTimelineItem } from "./timeline";

function upsertProject(
  projects: Array<Project>,
  nextProject: Project,
): Array<Project> {
  const index = projects.findIndex((project) => project.id === nextProject.id);

  if (index === -1) {
    return [...projects, nextProject];
  }

  const next = projects.slice();
  next[index] = nextProject;
  return next;
}

function upsertConversation(
  project: Project,
  conversationId: string,
  updater: (conversation: Conversation) => Conversation,
): Project {
  return {
    ...project,
    conversations: project.conversations.map((conversation) =>
      conversation.id === conversationId ? updater(conversation) : conversation,
    ),
  };
}

function updateConversationTokenUsage(
  conversation: Conversation,
  latestTokenUsage: CoordinatorEvent["latestTokenUsage"],
): Conversation {
  if (latestTokenUsage === null) {
    const { latestTokenUsage: _latestTokenUsage, ...withoutTokenUsage } =
      conversation;
    return withoutTokenUsage;
  }
  return latestTokenUsage === undefined
    ? conversation
    : { ...conversation, latestTokenUsage };
}

function upsertActionItem(
  conversation: Conversation,
  item: TimelineActionItem,
): Conversation {
  return upsertTimelineItem(conversation, item);
}

function upsertTemporaryConversation(
  sessions: NonNullable<BrowserState["temporarySessions"]>,
  sessionId: string,
  updater: (conversation: Conversation) => Conversation,
): NonNullable<BrowserState["temporarySessions"]> {
  return sessions.map((session) =>
    session.id === sessionId
      ? { ...session, conversation: updater(session.conversation) }
      : session,
  );
}

function appendConversationMessageText(
  conversation: Conversation,
  itemId: string,
  delta: string,
  turnId?: string,
): Conversation {
  const item = (conversation.timelineItems ?? conversation.messages).find(
    (entry) => entry.id === itemId,
  );
  if (item?.kind !== "message") {
    return conversation;
  }
  return upsertTimelineItem(conversation, {
    ...item,
    body: item.body + delta,
    ...(turnId ? { turnId } : {}),
  });
}

export function applyCoordinatorEvent(
  state: BrowserState,
  event: CoordinatorEvent,
): BrowserState {
  if (event.revision <= state.revision) {
    return state;
  }

  switch (event.type) {
    case "runtime.changed":
      return {
        ...state,
        revision: event.revision,
        runtime: event.runtime ?? state.runtime,
      };
    case "project.upserted":
      return {
        ...state,
        revision: event.revision,
        projects: event.project
          ? upsertProject(state.projects, event.project)
          : state.projects,
      };
    case "workgroup.turnSettled":
      return {
        ...state,
        revision: event.revision,
        projects: event.project
          ? upsertProject(state.projects, event.project)
          : state.projects,
      };
    case "project.removed":
      return {
        ...state,
        revision: event.revision,
        projects: state.projects.filter(
          (project) => project.id !== event.projectId,
        ),
      };
    case "conversation.historyReplaced":
      return {
        ...state,
        revision: Math.max(state.revision, event.revision),
      };
    case "turn.updated":
      if (event.sessionId) {
        return {
          ...state,
          revision: event.revision,
          temporarySessions: (state.temporarySessions ?? []).map((session) => {
            if (session.id !== event.sessionId) {
              return session;
            }
            const removedItemIds = new Set(event.removedItemIds ?? []);
            let conversation =
              event.conversationId === session.conversation.id
                ? rebuildTimelineConversation({
                    ...session.conversation,
                    timelineItems: (
                      session.conversation.timelineItems ??
                      session.conversation.messages
                    ).filter((item) => !removedItemIds.has(item.id)),
                  })
                : session.conversation;
            for (const item of event.items ?? []) {
              conversation = upsertTimelineItem(conversation, item);
            }
            const temporarySessionState = event.temporarySession;
            const activeTurnStartedAt =
              temporarySessionState === undefined
                ? session.activeTurnStartedAt
                : temporarySessionState.activeTurnStartedAt === undefined
                  ? temporarySessionState.activeTurnId === session.activeTurnId
                    ? session.activeTurnStartedAt
                    : undefined
                  : (temporarySessionState.activeTurnStartedAt ?? undefined);
            return {
              ...session,
              ...(temporarySessionState
                ? {
                    open: temporarySessionState.open,
                    status: temporarySessionState.status,
                    activeTurnId:
                      temporarySessionState.activeTurnId ?? undefined,
                    activeTurnStartedAt,
                    runtimeError:
                      temporarySessionState.runtimeError ?? undefined,
                    updatedAt: temporarySessionState.updatedAt,
                  }
                : {}),
              conversation,
            };
          }),
        };
      }
      return {
        ...state,
        revision: event.revision,
        projects: state.projects.map((project) => {
          if (project.id !== event.projectId) {
            return project;
          }
          const conversation = project.conversations.find(
            (entry) => entry.id === event.conversationId,
          );
          const removedItemIds = new Set(event.removedItemIds ?? []);
          let updatedConversation = conversation
            ? rebuildTimelineConversation({
                ...conversation,
                timelineItems: (
                  conversation.timelineItems ?? conversation.messages
                ).filter((item) => !removedItemIds.has(item.id)),
              })
            : undefined;
          for (const item of event.items ?? []) {
            if (updatedConversation) {
              updatedConversation = upsertTimelineItem(
                updatedConversation,
                item,
              );
            }
          }
          return {
            ...project,
            agents: event.agent
              ? project.agents.map((agent) =>
                  agent.id === event.agent?.id ? event.agent! : agent,
                )
              : project.agents,
            workers: event.worker
              ? project.workers?.map((worker) =>
                  worker.id === event.worker?.id ? event.worker! : worker,
                )
              : project.workers,
            conversations:
              updatedConversation && event.conversationId
                ? project.conversations.map((entry) =>
                    entry.id === event.conversationId
                      ? updatedConversation!
                      : entry,
                  )
                : project.conversations,
          };
        }),
      };
    case "selection.changed":
      return {
        ...state,
        revision: event.revision,
        projects: state.projects.map((project) => {
          if (!event.selection || project.id !== event.selection.projectId) {
            return project;
          }

          return {
            ...project,
            selection: event.selection.selection,
          };
        }),
      };
    case "timeline.upserted":
      if (event.sessionId && event.conversationId && event.item) {
        return {
          ...state,
          revision: event.revision,
          temporarySessions: upsertTemporaryConversation(
            state.temporarySessions ?? [],
            event.sessionId,
            (conversation) =>
              conversation.id === event.conversationId
                ? upsertTimelineItem(conversation, event.item as TimelineItem)
                : conversation,
          ),
        };
      }
      return {
        ...state,
        revision: event.revision,
        projects: state.projects.map((project) => {
          if (
            project.id !== event.projectId ||
            !event.conversationId ||
            !event.item
          ) {
            return project;
          }

          return upsertConversation(
            project,
            event.conversationId,
            (conversation) =>
              upsertTimelineItem(conversation, event.item as TimelineItem),
          );
        }),
      };
    case "timeline.delta": {
      const itemId = event.itemId;
      const delta = event.delta;
      if (!itemId || delta === undefined) {
        return { ...state, revision: event.revision };
      }
      if (event.sessionId && event.conversationId) {
        return {
          ...state,
          revision: event.revision,
          temporarySessions: upsertTemporaryConversation(
            state.temporarySessions ?? [],
            event.sessionId,
            (conversation) =>
              conversation.id === event.conversationId
                ? appendConversationMessageText(
                    conversation,
                    itemId,
                    delta,
                    event.turnId,
                  )
                : conversation,
          ),
        };
      }
      return {
        ...state,
        revision: event.revision,
        projects: state.projects.map((project) =>
          project.id === event.projectId && event.conversationId
            ? upsertConversation(
                project,
                event.conversationId,
                (conversation) =>
                  appendConversationMessageText(
                    conversation,
                    itemId,
                    delta,
                    event.turnId,
                  ),
              )
            : project,
        ),
      };
    }
    case "conversation.tokenUsage.changed":
      if (event.sessionId && event.conversationId) {
        return {
          ...state,
          revision: event.revision,
          temporarySessions: (state.temporarySessions ?? []).map((session) =>
            session.id === event.sessionId &&
            session.conversation.id === event.conversationId
              ? {
                  ...session,
                  conversation: updateConversationTokenUsage(
                    session.conversation,
                    event.latestTokenUsage,
                  ),
                }
              : session,
          ),
        };
      }
      return {
        ...state,
        revision: event.revision,
        projects: state.projects.map((project) =>
          project.id === event.projectId && event.conversationId
            ? upsertConversation(
                project,
                event.conversationId,
                (conversation) =>
                  updateConversationTokenUsage(
                    conversation,
                    event.latestTokenUsage,
                  ),
              )
            : project,
        ),
      };
    case "action.changed":
      if (event.sessionId && event.conversationId && event.item) {
        return {
          ...state,
          revision: event.revision,
          temporarySessions: upsertTemporaryConversation(
            state.temporarySessions ?? [],
            event.sessionId,
            (conversation) =>
              conversation.id === event.conversationId
                ? upsertActionItem(
                    conversation,
                    event.item as TimelineActionItem,
                  )
                : conversation,
          ),
        };
      }
      return {
        ...state,
        revision: event.revision,
        projects: state.projects.map((project) => {
          if (
            project.id !== event.projectId ||
            !event.conversationId ||
            !event.item
          ) {
            return project;
          }

          return upsertConversation(
            project,
            event.conversationId,
            (conversation) =>
              upsertActionItem(conversation, event.item as TimelineActionItem),
          );
        }),
      };
    case "action.resolved":
      if (event.sessionId && event.conversationId && event.actionId) {
        return {
          ...state,
          revision: event.revision,
          temporarySessions: upsertTemporaryConversation(
            state.temporarySessions ?? [],
            event.sessionId,
            (conversation) =>
              conversation.id === event.conversationId
                ? {
                    ...conversation,
                    timelineItems: (conversation.timelineItems ?? []).map(
                      (item) =>
                        item.kind === "action" && item.id === event.actionId
                          ? { ...item, status: "resolved" as const }
                          : item,
                    ),
                  }
                : conversation,
          ),
        };
      }
      return {
        ...state,
        revision: event.revision,
        projects: state.projects.map((project) => {
          if (
            project.id !== event.projectId ||
            !event.conversationId ||
            !event.actionId
          ) {
            return project;
          }

          return upsertConversation(
            project,
            event.conversationId,
            (conversation) => {
              const timelineItems = (conversation.timelineItems ?? []).map(
                (item) =>
                  item.kind === "action" && item.id === event.actionId
                    ? { ...item, status: "resolved" as const }
                    : item,
              );

              return {
                ...conversation,
                timelineItems,
              };
            },
          );
        }),
      };
    case "temporarySession.upserted":
      return {
        ...state,
        revision: event.revision,
        temporarySessions: event.session
          ? (state.temporarySessions ?? []).some(
              (session) => session.id === event.session?.id,
            )
            ? (state.temporarySessions ?? []).map((session) =>
                session.id === event.session?.id ? event.session : session,
              )
            : [...(state.temporarySessions ?? []), event.session]
          : state.temporarySessions,
      };
    case "temporarySession.removed":
      return {
        ...state,
        revision: event.revision,
        temporarySessions: (state.temporarySessions ?? []).filter(
          (session) => session.id !== event.sessionId,
        ),
      };
    default:
      return state;
  }
}
