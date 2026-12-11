import type {
  ActivityItem,
  BrowserState,
  Conversation,
  CoordinatorEvent,
  ConversationTimelinePage,
  Project,
  StateEnvelope,
  TemporarySession,
  TimelineItem,
} from "@ownerflow/shared";
import { timelinePinnedItems } from "@ownerflow/shared";

interface ActivityScope {
  projectId?: string;
  sessionId?: string;
  conversationId: string;
}

const FINAL_ACTIVITY_STATUSES = new Set([
  "completed",
  "done",
  "success",
  "succeeded",
  "failed",
  "error",
  "rejected",
  "declined",
  "cancelled",
  "cancelled-by-user",
]);

function projectItem(item: TimelineItem, scope: ActivityScope): TimelineItem {
  if (
    item.kind !== "activity" ||
    !["command", "fileChange", "mcpTool", "webSearch"].includes(
      item.activityType,
    ) ||
    !item.detail ||
    !FINAL_ACTIVITY_STATUSES.has(item.status?.toLowerCase() ?? "")
  ) {
    return item;
  }
  const query = new URLSearchParams({
    conversationId: scope.conversationId,
    itemId: item.id,
  });
  if (scope.projectId) query.set("projectId", scope.projectId);
  if (scope.sessionId) query.set("sessionId", scope.sessionId);
  const { detail: _detail, ...summary } = item;
  return { ...summary, detailUrl: "/api/activity-details?" + query.toString() };
}

function projectConversation(
  conversation: Conversation,
  scope: Omit<ActivityScope, "conversationId">,
  lazyDetails: boolean,
  pagedTimeline: boolean,
): Conversation {
  const sourceItems = conversation.timelineItems ?? conversation.messages;
  const timelineItems = pagedTimeline
    ? timelinePinnedItems(sourceItems)
    : conversation.timelineItems;
  return {
    ...conversation,
    ...(pagedTimeline ? { messages: [] } : {}),
    timelineItems: timelineItems?.map((item) =>
      lazyDetails
        ? projectItem(item, { ...scope, conversationId: conversation.id })
        : item,
    ),
  };
}

function projectProject(
  project: Project,
  lazyDetails: boolean,
  pagedTimeline: boolean,
): Project {
  return {
    ...project,
    conversations: project.conversations.map((conversation) =>
      projectConversation(
        conversation,
        { projectId: project.id },
        lazyDetails,
        pagedTimeline,
      ),
    ),
  };
}

function projectSession(
  session: TemporarySession,
  lazyDetails: boolean,
  pagedTimeline: boolean,
): TemporarySession {
  return {
    ...session,
    conversation: projectConversation(
      session.conversation,
      {
        sessionId: session.id,
      },
      lazyDetails,
      pagedTimeline,
    ),
  };
}

export function serializeActivityDetails(
  body: unknown,
  lazy: boolean,
  pagedTimeline = false,
): string {
  if (Array.isArray(body)) {
    return JSON.stringify(body);
  }
  if ((!lazy && !pagedTimeline) || !body || typeof body !== "object") {
    return JSON.stringify(body);
  }
  const source = body as Partial<StateEnvelope & CoordinatorEvent>;
  const result = { ...source };
  if (source.state) {
    result.state = {
      ...source.state,
      projects: source.state.projects.map((project) =>
        projectProject(project, lazy, pagedTimeline),
      ),
      temporarySessions: source.state.temporarySessions?.map((session) =>
        projectSession(session, lazy, pagedTimeline),
      ),
    };
  }
  if (source.project)
    result.project = projectProject(source.project, lazy, pagedTimeline);
  if (source.session)
    result.session = projectSession(source.session, lazy, pagedTimeline);
  if (lazy && source.item && source.conversationId) {
    result.item = projectItem(source.item, {
      projectId: source.projectId,
      sessionId: source.sessionId,
      conversationId: source.conversationId,
    });
  }
  if (lazy && source.items && source.conversationId) {
    const conversationId = source.conversationId;
    result.items = source.items.map((item) =>
      projectItem(item, {
        projectId: source.projectId,
        sessionId: source.sessionId,
        conversationId,
      }),
    );
  }
  return JSON.stringify(result);
}

export function projectConversationTimelinePage(
  page: ConversationTimelinePage,
  scope: ActivityScope,
): ConversationTimelinePage {
  return {
    ...page,
    items: page.items.map((item) => projectItem(item, scope)),
  };
}

export function findActivityDetail(
  state: BrowserState,
  scope: ActivityScope,
  itemId: string,
): ActivityItem | undefined {
  const conversation = scope.sessionId
    ? state.temporarySessions?.find((session) => session.id === scope.sessionId)
        ?.conversation
    : state.projects
        .find((project) => project.id === scope.projectId)
        ?.conversations.find((entry) => entry.id === scope.conversationId);
  if (conversation?.id !== scope.conversationId) return undefined;
  return conversation.timelineItems?.find(
    (item): item is ActivityItem =>
      item.id === itemId && item.kind === "activity",
  );
}
