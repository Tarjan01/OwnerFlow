import type {
  BrowserState,
  CoordinatorEvent,
  Conversation,
  Project,
  TimelineActionItem,
  TimelineItem,
} from "./api";
import { upsertTimelineItem } from "./timeline";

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
    case "project.removed":
      return {
        ...state,
        revision: event.revision,
        projects: state.projects.filter(
          (project) => project.id !== event.projectId,
        ),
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
            ? upsertConversation(project, event.conversationId, (conversation) =>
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
