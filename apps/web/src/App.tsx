import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { CSSProperties } from "react";
import { PanelLeftOpen } from "lucide-react";
import { AddOwnerDialog } from "./components/dialogs/AddOwnerDialog";
import { CloseWorkerDialog } from "./components/dialogs/CloseWorkerDialog";
import { CloseProjectDialog } from "./components/dialogs/CloseProjectDialog";
import { CompactContextDialog } from "./components/dialogs/CompactContextDialog";
import { DeleteOwnerDialog } from "./components/dialogs/DeleteOwnerDialog";
import { OpenRepositoryDialog } from "./components/dialogs/OpenRepositoryDialog";
import {
  ResumeTemporarySessionDialog,
  TemporarySessionDialog,
} from "./components/dialogs/TemporarySessionDialogs";
import { ContentPane } from "./components/ContentPane";
import type {
  ConversationDraftState,
  ComposerImageAttachment,
  MessageSendOutcome,
  AsyncChoiceQuestionViewState,
  ContentPaneProps,
} from "./components/contentPaneTypes";
import { ArtifactPreview } from "./components/preview/ArtifactPreview";
import { MemoryPreview } from "./components/preview/MemoryPreview";
import { ProjectResourcePreview } from "./components/preview/ProjectResourcePreview";
import { ContextInspector } from "./components/ContextInspector";
import { timelineItemsForConversation } from "./components/conversation/timeline/selector";
import {
  OwnerDiffReviewPanel,
  type DiffReviewTarget,
} from "./components/git/OwnerDiffReviewPanel";
import { SystemSettingsPane } from "./components/SystemSettingsPane";
import { createClientId } from "./clientIds";
import {
  formatAsyncQuestionReply,
  parseAsyncQuestionReplies,
} from "./asyncQuestionReply";
import { isUnavailableApproval, missingApprovals } from "./approvalTimeline";
import { ProjectTabs } from "./components/ProjectTabs";
import { Sidebar } from "./components/Sidebar";
import { TerminalWorkspace } from "./components/terminal/TerminalWorkspace";
import {
  nextTerminalNumber,
  readTerminalTabs,
  writeTerminalTabs,
  type TerminalTabReference,
} from "./components/terminal/terminalTabs";
import type { TerminalSurfaceTransport } from "./components/terminal/types";
import { WorkerAttentionNotice } from "./components/WorkerAttentionNotice";
import { Badge } from "./components/Badge";
import {
  createOwner,
  compactOwner,
  compactWorker,
  deleteOwner,
  closeWorker,
  closeProject,
  closeTemporarySession,
  closeTerminalSession,
  createTemporarySession,
  createTerminalSession,
  fetchCoordinatorState,
  fetchConversationTimeline,
  fetchOwnerDeletionWorktreeStatus,
  repairCoordinatorRecovery,
  fetchCoordinatorSettings,
  updateAutomaticCommandApproval,
  fetchProjectResourceContent,
  fetchProjectTextReferenceContent,
  updateProjectDevelopmentStage,
  updateProjectDefaultBranch,
  fetchPromptCatalog,
  fetchWorkerPresetCatalog,
  fetchProjectMemoryDocument,
  fetchProjectArtifacts,
  uploadConversationMessageImage,
  fetchArtifact,
  importProject,
  inspectRepository,
  interruptOwner,
  interruptWorker,
  interruptTemporarySession,
  openCoordinatorEventStream,
  respondAction,
  removeQueuedMessage,
  retryQueuedMessage,
  revertOwnerConversation,
  sendMessage,
  sendWorkerMessage,
  sendTemporarySessionMessage,
  steerQueuedMessages,
  resumeTemporarySession,
  updateOwnerModel,
  syncSourceToOwner,
  updatePrompt,
  updateApprovalRules,
  createWorkerPresetRecord,
  confirmWorkerPresetDraft,
  updateWorkerPresetRecord,
  deleteWorkerPresetRecord,
  resetWorkerPresetRecord,
} from "./coordinator";
import type { BadgeTone } from "./components/Badge";
import {
  applyCoordinatorEvent,
  isPendingTimelineAction,
  type AsyncChoiceQuestion,
  type CoordinatorEvent,
  type BrowserState,
  type CreateOwnerRequest,
  type DeleteOwnerRequest,
  type CloseWorkerRequest,
  type ArtifactArchiveMetadata,
  type ArtifactDocumentContent,
  type ArtifactDocumentMetadata,
  type ApprovalRulesSnapshot,
  type AutomaticCommandApprovalSettings,
  type GlobalApprovalRule,
  type MemoryDocument,
  type ModelCatalogState,
  type Message,
  type Conversation,
  isPinnedTimelineItem,
  rebuildTimelineConversation,
  type Agent,
  type PromptCatalogEntry,
  type PromptCatalogSnapshot,
  type SystemSettingsSnapshot,
  type Project,
  type ProjectDevelopmentStage,
  type ProjectResourceConfirmationRequiredResponse,
  type ProjectResourceFileEntry,
  type RevertOwnerConversationResponse,
  type SteerQueuedMessageAuthor,
  type SteerQueuedMessagesTarget,
  type CreateTemporarySessionRequest,
  type RuntimeState,
  type Selection,
  type TimelineActionItem,
  type TimelineItem,
  type TimelinePageAnchor,
  type UserDispatchMode,
  type UserMessageInputKind,
  type UpdateAutomaticCommandApprovalRequest,
  type SyncSourceToOwnerResponse,
  type WorkerPresetCatalogSnapshot,
  type WorkerPresetFields,
  type WorkerPresetUpdateRequest,
  type WorkerPresetDeleteRequest,
  type WorkerPresetResetRequest,
} from "./domain";
import {
  findDocument,
  getAgentByConversation,
  getSelectedConversation,
  getSelectedDocument,
} from "./selectors";
import { appReducer, createInitialState } from "./state";
import type { TimelinePageViewState } from "./components/contentPaneTypes";
import { imageReferencePath } from "./projectImageReference";
import {
  applyAppearanceTheme,
  readAppearancePreference,
  resolveAppearance,
  writeAppearancePreference,
} from "./appearance";
import type { AppearancePreference } from "./appearance";
import type { ProjectDocumentReference } from "./projectDocumentReference";
import { ownerWorktreePath } from "./displayPath";

type MobileScreen = "navigation" | "content";

export function isMobileViewport(width: number, height: number): boolean {
  return height > width;
}

interface AppProps {
  demoMode?: boolean;
}

type LiveSendPhase =
  | {
      phase: "requesting";
      clientUserMessageId: string;
      body: string;
    }
  | {
      phase: "working";
      clientUserMessageId: string;
      body: string;
    };

type BrowserNotificationPermission = NotificationPermission | "unsupported";

interface PendingApprovalNotice {
  actionId: string;
  projectId?: string;
  conversationId: string;
  sessionId?: string;
  contextLabel: string;
}

interface NotificationNavigationTarget {
  projectId?: string;
  conversationId: string;
  sessionId?: string;
}

interface WorkgroupNotificationRun {
  pendingTurns: Set<string>;
}

const activeWorkgroupStatuses = new Set<Agent["status"]>([
  "Active",
  "Running",
  "Interrupting",
]);
const finishedWorkgroupStatuses = new Set<Agent["status"]>([
  "Idle",
  "Completed",
  "Error",
  "Interrupted",
]);

function workgroupKey(projectId: string, ownerId: string): string {
  return projectId + "\0" + ownerId;
}

function workgroupTurnKey(agentId: string, turnId: string): string {
  return agentId + "\0" + turnId;
}

function workgroupMembers(project: Project, owner: Agent): Agent[] {
  return [
    owner,
    ...project.agents.filter(
      (agent) => agent.kind === "worker" && agent.parentOwnerId === owner.id,
    ),
  ];
}

function agentIsWorking(agent: Agent): boolean {
  return (
    agent.activeTurnId !== undefined ||
    activeWorkgroupStatuses.has(agent.status)
  );
}

function trackActiveWorkgroups(
  state: BrowserState,
  runs: Map<string, WorkgroupNotificationRun>,
): void {
  const currentMembersByGroup = new Map<string, Set<string>>();
  for (const project of state.projects) {
    for (const owner of project.agents.filter(
      (agent) => agent.kind === "owner",
    )) {
      const key = workgroupKey(project.id, owner.id);
      const members = workgroupMembers(project, owner);
      currentMembersByGroup.set(
        key,
        new Set(members.map((member) => member.id)),
      );
      const workingMembers = members.filter(agentIsWorking);
      if (workingMembers.length === 0) continue;
      let run = runs.get(key);
      if (!run) {
        run = { pendingTurns: new Set() };
        runs.set(key, run);
      }
      for (const member of workingMembers) {
        run.pendingTurns.add(
          workgroupTurnKey(member.id, member.activeTurnId ?? "*"),
        );
      }
    }
  }
  for (const [key, run] of runs) {
    const currentMembers = currentMembersByGroup.get(key);
    if (!currentMembers) {
      runs.delete(key);
      continue;
    }
    for (const pendingTurn of run.pendingTurns) {
      const agentId = pendingTurn.slice(0, pendingTurn.indexOf("\0"));
      if (!currentMembers.has(agentId)) run.pendingTurns.delete(pendingTurn);
    }
  }
}

function workgroupCompletionBody(
  project: Project,
  owner: Agent,
): string | null {
  const members = workgroupMembers(project, owner);
  if (
    members.some(
      (member) =>
        !finishedWorkgroupStatuses.has(member.status) ||
        member.activeTurnId !== undefined ||
        member.pendingCompaction === true,
    )
  ) {
    return null;
  }
  const memberConversationIds = new Set(
    members.map((member) => member.conversationId),
  );
  for (const conversation of project.conversations) {
    if (!memberConversationIds.has(conversation.id)) continue;
    for (const item of conversation.timelineItems ?? conversation.messages) {
      if (
        item.kind === "action" &&
        (item.status === "pending" || item.status === "responding")
      ) {
        return null;
      }
      if (
        item.kind === "message" &&
        (item.deliveryStatus === "queued" ||
          item.deliveryStatus === "sending" ||
          item.deliveryStatus === "uncertain")
      ) {
        return null;
      }
    }
  }
  if (
    project.ownerRequests?.some(
      (request) =>
        request.ownerId === owner.id &&
        (request.status === "queued" || request.status === "processing"),
    )
  ) {
    return null;
  }

  return (
    "Work group finished: " +
    members
      .map((member) => {
        const outcome =
          member.status === "Error"
            ? "ended with an error"
            : member.status === "Interrupted"
              ? "was interrupted"
              : "completed";
        return member.name + " " + outcome;
      })
      .join("; ") +
    "."
  );
}

type ProjectResourcePreviewMode = "project" | "text" | "mermaid";

function readBrowserNotificationPermission(): BrowserNotificationPermission {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  return window.Notification.permission;
}

function pendingApprovalNotices(
  state: BrowserState | null,
): PendingApprovalNotice[] {
  if (!state) {
    return [];
  }
  const notices: PendingApprovalNotice[] = [];
  for (const project of state.projects) {
    for (const conversation of project.conversations) {
      for (const item of conversation.timelineItems ?? conversation.messages) {
        if (
          item.kind !== "action" ||
          item.status !== "pending" ||
          item.automaticDecisionPending
        ) {
          continue;
        }
        const action = item as TimelineActionItem;
        const agent = project.agents.find(
          (candidate) => candidate.conversationId === conversation.id,
        );
        notices.push({
          actionId: action.id,
          projectId: project.id,
          conversationId: conversation.id,
          contextLabel: agent
            ? project.name + " · " + agent.name
            : project.name,
        });
      }
    }
  }
  for (const session of state.temporarySessions ?? []) {
    for (const item of session.conversation.timelineItems ?? []) {
      if (
        item.kind !== "action" ||
        item.status !== "pending" ||
        item.automaticDecisionPending
      ) {
        continue;
      }
      notices.push({
        actionId: item.id,
        conversationId: session.conversation.id,
        sessionId: session.id,
        contextLabel: session.title,
      });
    }
  }
  return notices;
}

interface LocalSendTarget {
  projectId?: string;
  sessionId?: string;
  conversationId: string;
}

interface PendingSendMessage {
  clientUserMessageId: string;
  body: string;
  dispatchMode: UserDispatchMode;
  appendToTurnId?: string;
  inputKind?: UserMessageInputKind;
  imageIds: string[];
  promise: Promise<MessageSendOutcome | undefined>;
}

interface SubmittedDraftRecovery {
  conversationId: string;
  snapshot: ConversationDraftState;
  freshDraftClientUserMessageId: string;
}

type ComposerSendMessageRequest = Parameters<
  ContentPaneProps["onSendMessage"]
>[0];

interface TimelineScope {
  projectId?: string;
  sessionId?: string;
  conversationId: string;
}

interface StoredTimelinePageState extends TimelinePageViewState {
  scope: TimelineScope;
}

interface TimelinePageRequestContext {
  scope: TimelineScope;
  generation: number;
  minimumRevision: number;
  controller: AbortController;
  events: CoordinatorEvent[];
  pinnedActionIds: string[];
}

interface AsyncChoiceUiState extends AsyncChoiceQuestionViewState {
  dismissed?: boolean;
}

function timelineScopeKey(scope: TimelineScope): string {
  return [
    scope.projectId ?? "",
    scope.sessionId ?? "",
    scope.conversationId,
  ].join("\u0000");
}

function eventMatchesTimelineScope(
  event: CoordinatorEvent,
  scope: TimelineScope,
): boolean {
  return (
    event.type === "conversation.historyReplaced" &&
    eventMatchesConversationScope(event, scope)
  );
}

function eventMatchesConversationScope(
  event: CoordinatorEvent,
  scope: TimelineScope,
): boolean {
  return (
    event.conversationId === scope.conversationId &&
    (scope.projectId
      ? event.projectId === scope.projectId
      : event.sessionId === scope.sessionId)
  );
}

function eventRelevantToTimelineScope(
  event: CoordinatorEvent,
  scope: TimelineScope,
): boolean {
  if (eventMatchesConversationScope(event, scope)) {
    return true;
  }
  return scope.projectId
    ? (event.type === "project.upserted" ||
        event.type === "workgroup.turnSettled") &&
        event.project?.id === scope.projectId
    : event.type === "temporarySession.upserted" &&
        event.session?.id === scope.sessionId;
}

function timelineSnapshotConversation(
  event: CoordinatorEvent,
  scope: TimelineScope,
): Conversation | undefined {
  if (
    scope.projectId &&
    (event.type === "project.upserted" ||
      event.type === "workgroup.turnSettled") &&
    event.project?.id === scope.projectId
  ) {
    return event.project.conversations.find(
      (conversation) => conversation.id === scope.conversationId,
    );
  }
  if (
    scope.sessionId &&
    event.type === "temporarySession.upserted" &&
    event.session?.id === scope.sessionId &&
    event.session.conversation.id === scope.conversationId
  ) {
    return event.session.conversation;
  }
  return undefined;
}

function timelineActionIdsFromEvent(
  event: CoordinatorEvent,
  scope: TimelineScope,
): string[] {
  if (!eventMatchesConversationScope(event, scope)) {
    const conversation = timelineSnapshotConversation(event, scope);
    return (conversation?.timelineItems ?? conversation?.messages ?? [])
      .filter(isPendingTimelineAction)
      .map((item) => item.id);
  }
  const ids: string[] = [];
  if (event.type === "action.resolved" && event.actionId) {
    ids.push(event.actionId);
  }
  if (event.item?.kind === "action") {
    ids.push(event.item.id);
  }
  for (const item of event.items ?? []) {
    if (item.kind === "action") {
      ids.push(item.id);
    }
  }
  return ids;
}

function pendingTimelineActionIds(
  state: BrowserState | null,
  scope: TimelineScope,
): string[] {
  const conversation = state
    ? findTimelineConversation(state, scope)
    : undefined;
  return conversation
    ? (conversation.timelineItems ?? conversation.messages)
        .filter(isPendingTimelineAction)
        .map((item) => item.id)
    : [];
}

function findTimelineConversation(
  state: BrowserState,
  scope: TimelineScope,
): Conversation | undefined {
  if (scope.projectId) {
    return state.projects
      .find((project) => project.id === scope.projectId)
      ?.conversations.find(
        (conversation) => conversation.id === scope.conversationId,
      );
  }
  if (scope.sessionId) {
    return state.temporarySessions?.find(
      (session) => session.id === scope.sessionId,
    )?.conversation;
  }
  return undefined;
}

function eventAddsNewHistoryMessage(
  state: BrowserState,
  event: CoordinatorEvent,
  scope: TimelineScope,
): boolean {
  if (!eventMatchesConversationScope(event, scope)) {
    return false;
  }

  const conversation = findTimelineConversation(state, scope);
  if (!conversation) {
    return false;
  }

  const existingMessageIds = new Set<string>();
  for (const item of conversation.timelineItems ?? conversation.messages) {
    if (item.kind === "message") {
      existingMessageIds.add(item.id);
      if (item.clientUserMessageId) {
        existingMessageIds.add(item.clientUserMessageId);
      }
    }
  }

  const incomingItems =
    event.type === "timeline.upserted" && event.item
      ? [event.item]
      : event.type === "turn.updated"
        ? (event.items ?? [])
        : [];

  return incomingItems.some(
    (item) =>
      item.kind === "message" &&
      !(item.dispatchMode === "queue" && item.deliveryStatus !== "sent") &&
      !existingMessageIds.has(item.id) &&
      !existingMessageIds.has(item.clientUserMessageId ?? ""),
  );
}

function asyncQuestionsInConversation(conversation: Conversation): Array<{
  item: Message;
  question: AsyncChoiceQuestion;
}> {
  return (conversation.timelineItems ?? conversation.messages).flatMap(
    (item) =>
      item.kind === "message"
        ? (item.asyncQuestions ?? []).map((question) => ({ item, question }))
        : [],
  );
}

interface ActiveChoiceTurn {
  scope: TimelineScope;
  turnId: string;
}

function activeTurnByTimelineScope(
  state: BrowserState | null,
): Record<string, ActiveChoiceTurn> {
  if (!state) {
    return {};
  }
  const activeTurns: Record<string, ActiveChoiceTurn> = {};
  for (const project of state.projects) {
    for (const conversation of project.conversations) {
      const agent = project.agents.find(
        (candidate) => candidate.conversationId === conversation.id,
      );
      if (agent?.activeTurnId) {
        const scope = {
          projectId: project.id,
          conversationId: conversation.id,
        };
        activeTurns[timelineScopeKey(scope)] = {
          scope,
          turnId: agent.activeTurnId,
        };
      }
    }
  }
  for (const session of state.temporarySessions ?? []) {
    if (session.activeTurnId) {
      const scope = {
        sessionId: session.id,
        conversationId: session.conversation.id,
      };
      activeTurns[timelineScopeKey(scope)] = {
        scope,
        turnId: session.activeTurnId,
      };
    }
  }
  return activeTurns;
}

function replaceTimelineConversation(
  state: BrowserState,
  scope: TimelineScope,
  conversation: Conversation,
): BrowserState {
  if (scope.projectId) {
    return {
      ...state,
      projects: state.projects.map((project) =>
        project.id === scope.projectId
          ? {
              ...project,
              conversations: project.conversations.map((entry) =>
                entry.id === scope.conversationId ? conversation : entry,
              ),
            }
          : project,
      ),
    };
  }
  if (scope.sessionId) {
    return {
      ...state,
      temporarySessions: (state.temporarySessions ?? []).map((session) =>
        session.id === scope.sessionId &&
        session.conversation.id === scope.conversationId
          ? { ...session, conversation }
          : session,
      ),
    };
  }
  return state;
}

function replaceTimelineItems(
  state: BrowserState,
  scope: TimelineScope,
  items: TimelineItem[],
): BrowserState {
  const conversation = findTimelineConversation(state, scope);
  if (!conversation) {
    return state;
  }
  return replaceTimelineConversation(
    state,
    scope,
    rebuildTimelineConversation({ ...conversation, timelineItems: items }),
  );
}

function removeUnavailableApprovalsFromTimeline(
  state: BrowserState,
  scope: TimelineScope,
): BrowserState {
  const conversation = findTimelineConversation(state, scope);
  if (!conversation) {
    return state;
  }
  const items = conversation.timelineItems ?? conversation.messages;
  const nextItems = items.filter((item) => !isUnavailableApproval(item));
  return nextItems.length === items.length
    ? state
    : replaceTimelineItems(state, scope, nextItems);
}

function reconcileSnapshotApprovals(
  previousState: BrowserState | null,
  nextState: BrowserState,
): BrowserState {
  if (!previousState) {
    return nextState;
  }

  const reconcileConversation = (
    previous: Conversation | undefined,
    current: Conversation,
  ): Conversation => {
    if (!previous || previous === current) {
      return current;
    }
    const currentItems = current.timelineItems ?? current.messages;
    const unavailable = missingApprovals(
      previous.timelineItems ?? previous.messages,
      currentItems,
    );
    return unavailable.length
      ? rebuildTimelineConversation({
          ...current,
          timelineItems: [...currentItems, ...unavailable],
        })
      : current;
  };

  return {
    ...nextState,
    projects: nextState.projects.map((project) => {
      const previous = previousState.projects.find(
        (entry) => entry.id === project.id,
      );
      if (!previous || previous === project) {
        return project;
      }
      return {
        ...project,
        conversations: project.conversations.map((conversation) =>
          reconcileConversation(
            previous.conversations.find(
              (entry) => entry.id === conversation.id,
            ),
            conversation,
          ),
        ),
      };
    }),
    temporarySessions: nextState.temporarySessions?.map((session) => {
      const previous = previousState.temporarySessions?.find(
        (entry) => entry.id === session.id,
      );
      if (!previous || previous.conversation.id !== session.conversation.id) {
        return session;
      }
      const conversation = reconcileConversation(
        previous.conversation,
        session.conversation,
      );
      return conversation === session.conversation
        ? session
        : { ...session, conversation };
    }),
  };
}

function installTimelinePage(
  state: BrowserState,
  scope: TimelineScope,
  pageItems: TimelineItem[],
  pinnedActionIds: readonly string[] = [],
): BrowserState {
  const conversation = findTimelineConversation(state, scope);
  if (!conversation) {
    return state;
  }
  const currentItems = conversation.timelineItems ?? conversation.messages;
  const preservedActions = new Set(pinnedActionIds);
  const seenIds = new Set<string>();
  const nextItems: TimelineItem[] = [];
  for (const item of [
    ...pageItems,
    ...currentItems.filter((entry) => preservedActions.has(entry.id)),
    ...currentItems.filter(isPinnedTimelineItem),
    ...currentItems.filter(isUnavailableApproval),
  ]) {
    if (seenIds.has(item.id)) {
      continue;
    }
    seenIds.add(item.id);
    nextItems.push(item);
  }
  return replaceTimelineItems(state, scope, nextItems);
}

function preserveLoadedTimelinePages(
  previousState: BrowserState | null,
  nextState: BrowserState,
  pageStates: Record<string, StoredTimelinePageState>,
  replacement?: CoordinatorEvent,
): BrowserState {
  if (!previousState) {
    return nextState;
  }
  let next = reconcileSnapshotApprovals(previousState, nextState);
  for (const pageState of Object.values(pageStates)) {
    if (
      !pageState.page ||
      (replacement &&
        !eventRelevantToTimelineScope(replacement, pageState.scope))
    ) {
      continue;
    }
    const previousConversation = findTimelineConversation(
      previousState,
      pageState.scope,
    );
    const nextConversation = findTimelineConversation(next, pageState.scope);
    if (!previousConversation || !nextConversation) {
      continue;
    }
    const snapshotItems = (
      nextConversation.timelineItems ?? nextConversation.messages
    ).filter((item) => isPinnedTimelineItem(item) || item.kind === "action");
    const snapshotIds = new Set(snapshotItems.map((item) => item.id));
    const history = (
      previousConversation.timelineItems ?? previousConversation.messages
    ).filter(
      (item) => !isPinnedTimelineItem(item) && !snapshotIds.has(item.id),
    );
    next = replaceTimelineItems(next, pageState.scope, [
      ...history,
      ...snapshotItems,
    ]);
  }
  return next;
}

function invalidateTimelinePage(
  pageState: StoredTimelinePageState,
): StoredTimelinePageState {
  return {
    ...pageState,
    page: undefined,
    itemIds: [],
    anchor: undefined,
    pinnedActionIds: [],
    loading: false,
    requestedPage: undefined,
    requestedAnchor: undefined,
    error: undefined,
  };
}

function invalidateInactiveTimelinePages(
  pageStates: Record<string, StoredTimelinePageState>,
  activeKey: string | null,
): Record<string, StoredTimelinePageState> {
  let next = pageStates;
  for (const [key, pageState] of Object.entries(pageStates)) {
    if (key === activeKey || !pageState.page) {
      continue;
    }
    next = { ...next, [key]: invalidateTimelinePage(pageState) };
  }
  return next;
}

function invalidateInactiveHistoryPage(
  pageStates: Record<string, StoredTimelinePageState>,
  event: CoordinatorEvent,
  activeKey: string | null,
): Record<string, StoredTimelinePageState> {
  if (event.type !== "conversation.historyReplaced") {
    return pageStates;
  }
  let next = pageStates;
  for (const [key, pageState] of Object.entries(pageStates)) {
    if (
      key !== activeKey &&
      pageState.page &&
      eventMatchesTimelineScope(event, pageState.scope)
    ) {
      next = { ...next, [key]: invalidateTimelinePage(pageState) };
    }
  }
  return next;
}

function applyPagedCoordinatorEvent(
  state: BrowserState,
  event: CoordinatorEvent,
  pageStates: Record<string, StoredTimelinePageState>,
): BrowserState {
  const next = applyCoordinatorEvent(state, event);
  if (
    next !== state &&
    (event.type === "project.upserted" ||
      event.type === "workgroup.turnSettled" ||
      event.type === "temporarySession.upserted")
  ) {
    return preserveLoadedTimelinePages(state, next, pageStates, event);
  }
  return next;
}

function preservePinnedActionsInPages(
  pageStates: Record<string, StoredTimelinePageState>,
  event: CoordinatorEvent,
): Record<string, StoredTimelinePageState> {
  let next = pageStates;
  for (const [key, pageState] of Object.entries(pageStates)) {
    if (!pageState.page) {
      continue;
    }
    const actionIds = timelineActionIdsFromEvent(event, pageState.scope);
    if (actionIds.length === 0) {
      continue;
    }
    const pinnedActionIds = new Set(pageState.pinnedActionIds ?? []);
    for (const id of actionIds) {
      pinnedActionIds.add(id);
    }
    if (pinnedActionIds.size === (pageState.pinnedActionIds ?? []).length) {
      continue;
    }
    next = {
      ...next,
      [key]: { ...pageState, pinnedActionIds: [...pinnedActionIds] },
    };
  }
  return next;
}

interface LocalSendResult {
  accepted: boolean;
  clientUserMessageId?: string;
  turnId?: string;
  outcome?: "queued" | "accepted";
  queued?: boolean;
  error?: string;
  requestOutcome?: "rejected" | "uncertain";
}

interface LocalSendOverlay {
  target: LocalSendTarget;
  message: Message;
}

function composerImageIds(
  images: ComposerImageAttachment[] | undefined,
): string[] {
  return images?.map((image) => image.reference.id) ?? [];
}

function localSendKey(target: LocalSendTarget, messageId: string): string {
  return [
    target.projectId ?? "",
    target.sessionId ?? "",
    target.conversationId,
    messageId,
  ].join("\u0000");
}

function messageMatchesLocalSend(message: Message, messageId: string): boolean {
  return message.id === messageId || message.clientUserMessageId === messageId;
}

function shouldKeepAuthoritativeMessage(
  existing: Message,
  overlay: Message,
): boolean {
  if (
    existing.deliveryStatus === "uncertain" &&
    overlay.deliveryStatus === "failed"
  ) {
    return true;
  }
  if (existing.deliveryStatus === "sent") {
    return true;
  }
  return (
    existing.deliveryStatus === overlay.deliveryStatus &&
    existing.deliveryError === overlay.deliveryError
  );
}

function mergeLocalSendOverlays(
  state: BrowserState,
  overlays: Map<string, LocalSendOverlay>,
): BrowserState {
  let nextState = state;

  for (const [key, overlay] of overlays) {
    const applyToConversation = (conversation: Conversation): Conversation => {
      const timelineItems = conversation.timelineItems ?? [];
      const index = timelineItems.findIndex(
        (item) =>
          item.kind === "message" &&
          messageMatchesLocalSend(item, overlay.message.clientUserMessageId!),
      );
      const existing =
        index >= 0 && timelineItems[index]?.kind === "message"
          ? timelineItems[index]
          : undefined;
      if (
        existing &&
        shouldKeepAuthoritativeMessage(existing, overlay.message)
      ) {
        overlays.delete(key);
        return conversation;
      }
      const nextItems = timelineItems.slice();
      if (index >= 0) {
        const mergedMessage: Message = {
          ...(existing as Message),
          ...overlay.message,
        };
        nextItems[index] = mergedMessage;
      } else {
        nextItems.push(overlay.message);
      }
      return { ...conversation, timelineItems: nextItems };
    };

    if (overlay.target.sessionId) {
      const sessions = nextState.temporarySessions ?? [];
      const nextSessions = sessions.map((session) =>
        session.id === overlay.target.sessionId &&
        session.conversation.id === overlay.target.conversationId
          ? {
              ...session,
              conversation: applyToConversation(session.conversation),
            }
          : session,
      );
      if (nextSessions !== sessions) {
        nextState = { ...nextState, temporarySessions: nextSessions };
      }
      continue;
    }

    if (!overlay.target.projectId) {
      continue;
    }
    nextState = {
      ...nextState,
      projects: nextState.projects.map((project) =>
        project.id === overlay.target.projectId
          ? {
              ...project,
              conversations: project.conversations.map((conversation) =>
                conversation.id === overlay.target.conversationId
                  ? applyToConversation(conversation)
                  : conversation,
              ),
            }
          : project,
      ),
    };
  }

  return nextState;
}

function requestOutcomeFromError(
  error: unknown,
): LocalSendResult["requestOutcome"] {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const outcome = (error as { requestOutcome?: unknown }).requestOutcome;
  return outcome === "rejected" || outcome === "uncertain"
    ? outcome
    : undefined;
}

function mergeProjects(
  fixtureProjects: Project[],
  liveProjects: Project[],
  liveSelectionOverrides: Record<string, Selection>,
): Project[] {
  const merged = new Map<string, Project>();

  for (const project of fixtureProjects) {
    merged.set(project.id, project);
  }

  for (const project of liveProjects) {
    const selection = liveSelectionOverrides[project.id];
    merged.set(project.id, selection ? { ...project, selection } : project);
  }

  return Array.from(merged.values());
}

function bannerTone(
  runtime: RuntimeState,
  coordinatorError: string | null,
): BadgeTone {
  if (coordinatorError) {
    return "failed";
  }

  switch (runtime.status) {
    case "ready":
      return "sent";
    case "error":
    case "auth-required":
    case "recovery-failed":
      return "failed";
    default:
      return "status";
  }
}

function liveBannerLabel(
  runtime: RuntimeState,
  coordinatorError: string | null,
): string {
  if (coordinatorError) {
    return coordinatorError;
  }
  return runtime.detail
    ? runtime.message + ": " + runtime.detail
    : runtime.message;
}

function App({ demoMode = false }: AppProps) {
  const [appearancePreference, setAppearancePreference] = useState(
    readAppearancePreference,
  );
  const [systemAppearanceMedia] = useState(() =>
    window.matchMedia("(prefers-color-scheme: dark)"),
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState(
    () => systemAppearanceMedia.matches,
  );
  const resolvedAppearance = resolveAppearance(
    appearancePreference,
    systemPrefersDark,
  );

  useEffect(() => {
    if (appearancePreference !== "system") return;

    const updateSystemAppearance = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
    };
    systemAppearanceMedia.addEventListener("change", updateSystemAppearance);
    setSystemPrefersDark(systemAppearanceMedia.matches);
    return () =>
      systemAppearanceMedia.removeEventListener(
        "change",
        updateSystemAppearance,
      );
  }, [appearancePreference, systemAppearanceMedia]);

  useLayoutEffect(() => {
    applyAppearanceTheme(document.documentElement, resolvedAppearance);
  }, [resolvedAppearance]);

  const handleAppearanceChange = useCallback(
    (preference: AppearancePreference) => {
      writeAppearancePreference(preference);
      setAppearancePreference(preference);
    },
    [],
  );

  const [fixtureState, dispatch] = useReducer(appReducer, undefined, () =>
    createInitialState(demoMode),
  );
  const [coordinatorState, setCoordinatorState] = useState<BrowserState | null>(
    null,
  );
  const [terminalTabs, setTerminalTabs] =
    useState<TerminalTabReference[]>(readTerminalTabs);
  const [selectedTerminalSessionId, setSelectedTerminalSessionId] = useState<
    string | null
  >(null);
  const [terminalError, setTerminalError] = useState<string | null>(null);
  const terminalNumberRef = useRef(nextTerminalNumber(terminalTabs));
  const terminalTransportsRef = useRef(
    new Map<string, TerminalSurfaceTransport>(),
  );
  const terminalTransportStatusUnsubscribersRef = useRef(
    new Map<string, () => void>(),
  );
  const newlyCreatedTerminalIdsRef = useRef(new Set<string>());
  const [timelinePagesByKey, setTimelinePagesByKey] = useState<
    Record<string, StoredTimelinePageState>
  >({});
  const timelinePagesRef = useRef(timelinePagesByKey);
  timelinePagesRef.current = timelinePagesByKey;
  const timelinePageRequestsRef = useRef(
    new Map<string, TimelinePageRequestContext>(),
  );
  const timelineHistoryRevisionByKeyRef = useRef(new Map<string, number>());
  const activeTimelineKeyRef = useRef<string | null>(null);
  const activeTimelineScopeRef = useRef<TimelineScope | null>(null);
  const timelinePageLoaderRef = useRef<
    | ((
        scope: TimelineScope,
        pageIndex: number,
        anchor?: TimelinePageAnchor,
        trigger?: CoordinatorEvent,
      ) => void)
    | null
  >(null);
  const coordinatorStreamUsableRef = useRef(false);
  const coordinatorStateRef = useRef(coordinatorState);
  coordinatorStateRef.current = coordinatorState;
  useEffect(() => {
    try {
      writeTerminalTabs(terminalTabs);
    } catch {
      setTerminalError("Terminal tabs could not be saved in this browser");
    }
  }, [terminalTabs]);
  const [notificationPermission, setNotificationPermission] =
    useState<BrowserNotificationPermission>(readBrowserNotificationPermission);
  const [coordinatorError, setCoordinatorError] = useState<string | null>(null);
  const [repairingRecovery, setRepairingRecovery] = useState(false);
  const recoveryRepairInFlight = useRef(false);
  const [, setSendError] = useState<string | null>(null);
  const conversationDraftsRef = useRef<Record<string, ConversationDraftState>>(
    {},
  );
  const [, setConversationDraftRevision] = useState(0);
  const [asyncChoiceStatesByScope, setAsyncChoiceStatesByScope] = useState<
    Record<string, Record<string, AsyncChoiceUiState>>
  >({});
  const asyncChoiceStatesByScopeRef = useRef(asyncChoiceStatesByScope);
  asyncChoiceStatesByScopeRef.current = asyncChoiceStatesByScope;
  const asyncChoiceAnswerDraftsByScopeRef = useRef<
    Record<string, Record<string, string>>
  >({});
  const [revertVerificationByScope, setRevertVerificationByScope] = useState<
    Record<string, number>
  >({});
  const revertVerificationByScopeRef = useRef(revertVerificationByScope);
  revertVerificationByScopeRef.current = revertVerificationByScope;
  const updateRevertVerification = (key: string, revision?: number) => {
    setRevertVerificationByScope((current) => {
      const next = { ...current };
      if (revision === undefined) {
        delete next[key];
      } else {
        next[key] = revision;
      }
      revertVerificationByScopeRef.current = next;
      return next;
    });
  };
  const previousActiveChoiceTurnsRef = useRef<Record<string, ActiveChoiceTurn>>(
    {},
  );
  const [systemSettingsState, setSystemSettingsState] = useState<{
    status: "loading" | "ready" | "error";
    snapshot: SystemSettingsSnapshot | null;
    error: string | null;
    lastRefreshedAt: string | null;
  }>({
    status: "loading",
    snapshot: null,
    error: null,
    lastRefreshedAt: null,
  });
  const [coordinatorReconnectVersion, setCoordinatorReconnectVersion] =
    useState(0);
  const [workerPresetCatalogState, setWorkerPresetCatalogState] = useState<{
    status: "loading" | "ready" | "error";
    snapshot: WorkerPresetCatalogSnapshot | null;
    error: string | null;
  }>({
    status: "loading",
    snapshot: null,
    error: null,
  });
  const [promptCatalogState, setPromptCatalogState] = useState<{
    status: "loading" | "ready" | "error";
    snapshot: PromptCatalogSnapshot | null;
    error: string | null;
  }>({
    status: "loading",
    snapshot: null,
    error: null,
  });
  const [memoryDocumentCache, setMemoryDocumentCache] = useState<
    Record<string, MemoryDocument>
  >({});
  const [memoryDocumentLoadingKey, setMemoryDocumentLoadingKey] = useState<
    string | null
  >(null);
  const [memoryPreviewDocumentId, setMemoryPreviewDocumentId] = useState<
    string | null
  >(null);
  const [artifactDataByProjectId, setArtifactDataByProjectId] = useState<
    Record<
      string,
      {
        active: ArtifactDocumentMetadata[];
        archived: ArtifactArchiveMetadata[];
        loading: boolean;
        error?: string;
      }
    >
  >({});
  const [selectedArtifact, setSelectedArtifact] = useState<{
    projectId: string;
    ownerId: string;
    reference: string;
    metadata: ArtifactDocumentMetadata | ArtifactArchiveMetadata;
  } | null>(null);
  const [selectedResource, setSelectedResource] = useState<{
    projectId: string;
    resource: ProjectResourceFileEntry;
    mode: ProjectResourcePreviewMode;
    lineTarget?: { line: number };
    mermaidSource?: string;
    confirmedSizeBytes?: number;
  } | null>(null);
  const [resourceContentCache, setResourceContentCache] = useState<
    Record<
      string,
      {
        blob?: Blob;
        modifiedAt?: string;
        confirmation?: ProjectResourceConfirmationRequiredResponse;
        error?: string;
      }
    >
  >({});
  const [resourceContentLoadingKey, setResourceContentLoadingKey] = useState<
    string | null
  >(null);
  const selectedResourceCacheKey =
    selectedResource && selectedResource.mode !== "mermaid"
      ? selectedResource.projectId +
        "\u0000" +
        selectedResource.mode +
        "\u0000" +
        selectedResource.resource.path
      : undefined;
  const selectedResourceContent = selectedResourceCacheKey
    ? resourceContentCache[selectedResourceCacheKey]
    : undefined;
  const [artifactContentCache, setArtifactContentCache] = useState<
    Record<string, ArtifactDocumentContent>
  >({});
  const [artifactContentLoadingKey, setArtifactContentLoadingKey] = useState<
    string | null
  >(null);
  const [artifactContentError, setArtifactContentError] = useState<
    Record<string, string>
  >({});
  const [contextInspectorTarget, setContextInspectorTarget] = useState<{
    kind: "owner" | "worker" | "temporary-session";
    id: string;
    projectId?: string;
    threadId?: string;
    view?: "context" | "settings";
  } | null>(null);
  const [liveSelectionOverrides, setLiveSelectionOverrides] = useState<
    Record<string, Selection>
  >({});
  const [isRepositoryDialogOpen, setRepositoryDialogOpen] = useState(false);
  const [isOwnerDialogOpen, setOwnerDialogOpen] = useState(false);
  const [isTemporarySessionDialogOpen, setTemporarySessionDialogOpen] =
    useState(false);
  const [
    isResumeTemporarySessionDialogOpen,
    setResumeTemporarySessionDialogOpen,
  ] = useState(false);
  const [deleteOwnerId, setDeleteOwnerId] = useState<string | null>(null);
  const [closeWorkerId, setCloseWorkerId] = useState<string | null>(null);
  const [compactConfirmAgentId, setCompactConfirmAgentId] = useState<
    string | null
  >(null);
  const [deleteOwnerPending, setDeleteOwnerPending] = useState(false);
  const [closeWorkerPending, setCloseWorkerPending] = useState(false);
  const [
    developmentStagePendingByProjectId,
    setDevelopmentStagePendingByProjectId,
  ] = useState<Record<string, boolean>>({});
  const [
    developmentStageErrorByProjectId,
    setDevelopmentStageErrorByProjectId,
  ] = useState<Record<string, string>>({});
  const [defaultBranchPendingByProjectId, setDefaultBranchPendingByProjectId] =
    useState<Record<string, boolean>>({});
  const [defaultBranchErrorByProjectId, setDefaultBranchErrorByProjectId] =
    useState<Record<string, string>>({});
  const [compactPendingByAgentId, setCompactPendingByAgentId] = useState<
    Record<string, boolean>
  >({});
  const [closeProjectTargetId, setCloseProjectTargetId] = useState<
    string | null
  >(null);
  const [pendingProjectCloses, setPendingProjectCloses] = useState<
    Record<string, boolean>
  >({});
  const [ownerModelPendingByOwnerId, setOwnerModelPendingByOwnerId] = useState<
    Record<string, boolean>
  >({});
  const [liveSendPhases, setLiveSendPhases] = useState<
    Record<string, LiveSendPhase>
  >({});
  const [mobileScreen, setMobileScreen] = useState<MobileScreen>("navigation");
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window === "undefined" ? 1200 : window.innerWidth,
    height: typeof window === "undefined" ? 800 : window.innerHeight,
  }));
  const [desktopPanelWidth, setDesktopPanelWidth] = useState(420);
  const [mobilePanelHeight, setMobilePanelHeight] = useState(640);
  const [mobileViewport, setMobileViewport] = useState(() =>
    typeof window !== "undefined"
      ? isMobileViewport(window.innerWidth, window.innerHeight)
      : false,
  );
  const [selectedProjectId, setSelectedProjectId] = useState(
    fixtureState.activeProjectId,
  );
  const [selectedView, setSelectedView] = useState<
    "project" | "temporary" | "settings" | "diff-review"
  >("project");
  const settingsReturnState = useRef<{
    view: "project" | "temporary" | "diff-review";
    mobileScreen: MobileScreen;
  } | null>(null);
  const [diffReviewTarget, setDiffReviewTarget] =
    useState<DiffReviewTarget | null>(null);
  const diffReviewRequestId = useRef(0);
  const [selectedTemporarySessionId, setSelectedTemporarySessionId] = useState<
    string | null
  >(null);
  const hasUserSelectedProject = useRef(false);
  const streamGenerationRef = useRef(0);
  const stateRefreshRequestId = useRef(0);
  const localSendOverlays = useRef(new Map<string, LocalSendOverlay>());
  const systemSettingsRequestId = useRef(0);
  const workerPresetCatalogRequestId = useRef(0);
  const memoryRevisionByProjectId = useRef<Record<string, number>>({});
  const pendingSendPromises = useRef(
    new Map<string, Map<string, PendingSendMessage>>(),
  );
  const temporaryCloseRequestIds = useRef(new Map<string, string>());
  const temporaryResumeRequestIds = useRef(new Map<string, string>());
  const knownPendingApprovalIds = useRef(new Set<string>());
  const notificationStateInitialized = useRef(false);
  const workgroupNotificationRuns = useRef(
    new Map<string, WorkgroupNotificationRun>(),
  );
  const pendingWorkgroupSettlements = useRef<CoordinatorEvent[]>([]);
  const knownWorkgroupSettlementIds = useRef(new Set<string>());
  const [workgroupSettlementRevision, setWorkgroupSettlementRevision] =
    useState(0);
  const notificationNavigationRef = useRef<
    (target: NotificationNavigationTarget) => void
  >(() => undefined);

  const queueWorkgroupSettlement = (event: CoordinatorEvent) => {
    if (
      event.type !== "workgroup.turnSettled" ||
      !event.projectId ||
      !event.ownerId ||
      !event.agentId ||
      !event.turnId
    ) {
      return;
    }
    const id = [
      event.projectId,
      event.ownerId,
      event.agentId,
      event.turnId,
    ].join("\0");
    if (knownWorkgroupSettlementIds.current.has(id)) return;
    knownWorkgroupSettlementIds.current.add(id);
    pendingWorkgroupSettlements.current.push(event);
    setWorkgroupSettlementRevision((revision) => revision + 1);
  };
  useEffect(() => {
    const updateViewportMode = () => {
      setMobileViewport(
        isMobileViewport(window.innerWidth, window.innerHeight),
      );
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    updateViewportMode();
    window.addEventListener("resize", updateViewportMode);
    return () => window.removeEventListener("resize", updateViewportMode);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let snapshotLoaded = false;
    let activeGeneration = 0;
    let previousStreamGeneration: number | undefined;
    let reconnectTimelineRefreshPending = false;
    let snapshotRequestId = 0;
    let snapshotRetryAttempt = 0;
    let snapshotRetryTimer: ReturnType<typeof setTimeout> | undefined;
    let bufferedEvents: Array<{
      event: CoordinatorEvent;
      generation: number;
    }> = [];

    const clearSnapshotRetry = () => {
      if (snapshotRetryTimer !== undefined) {
        clearTimeout(snapshotRetryTimer);
        snapshotRetryTimer = undefined;
      }
    };

    const scheduleSnapshotRetry = (generation: number) => {
      if (cancelled || generation !== activeGeneration) {
        return;
      }
      clearSnapshotRetry();
      const delay = Math.min(500 * 2 ** snapshotRetryAttempt, 5000);
      snapshotRetryAttempt += 1;
      snapshotRetryTimer = setTimeout(() => {
        snapshotRetryTimer = undefined;
        void loadSnapshot(generation);
      }, delay);
    };

    const loadSnapshot = async (generation: number): Promise<void> => {
      if (cancelled || generation !== activeGeneration) {
        return;
      }
      const requestId = ++snapshotRequestId;

      try {
        const envelope = await fetchCoordinatorState();
        if (
          cancelled ||
          generation !== activeGeneration ||
          requestId !== snapshotRequestId
        ) {
          return;
        }

        snapshotLoaded = true;
        snapshotRetryAttempt = 0;
        clearSnapshotRetry();
        const selectedKeyAtSnapshot = activeTimelineKeyRef.current;
        let pageStatesForSnapshot = reconnectTimelineRefreshPending
          ? Object.fromEntries(
              Object.entries(timelinePagesRef.current).filter(
                ([key]) => key === selectedKeyAtSnapshot,
              ),
            )
          : timelinePagesRef.current;
        // A ready event identifies a new stream generation. Its snapshot is
        // authoritative even when Coordinator revisions restarted lower.
        let nextState = preserveLoadedTimelinePages(
          coordinatorStateRef.current,
          envelope.state,
          pageStatesForSnapshot,
        );
        if (!notificationStateInitialized.current) {
          for (const notice of pendingApprovalNotices(nextState)) {
            knownPendingApprovalIds.current.add(notice.actionId);
          }
          trackActiveWorkgroups(nextState, workgroupNotificationRuns.current);
          notificationStateInitialized.current = true;
        }
        const pendingEvents = bufferedEvents
          .filter(
            (entry) =>
              entry.generation === generation &&
              entry.event.revision > envelope.revision,
          )
          .map((entry) => entry.event)
          .sort((left, right) => left.revision - right.revision);

        for (const event of pendingEvents) {
          nextState = applyPagedCoordinatorEvent(
            nextState,
            event,
            pageStatesForSnapshot,
          );
          if (notificationStateInitialized.current) {
            trackActiveWorkgroups(nextState, workgroupNotificationRuns.current);
          }
          queueWorkgroupSettlement(event);
          const pageStates = preservePinnedActionsInPages(
            pageStatesForSnapshot,
            event,
          );
          if (pageStates !== pageStatesForSnapshot) {
            pageStatesForSnapshot = pageStates;
            timelinePagesRef.current = reconnectTimelineRefreshPending
              ? { ...timelinePagesRef.current, ...pageStates }
              : pageStates;
            setTimelinePagesByKey(timelinePagesRef.current);
          }
        }
        bufferedEvents = bufferedEvents.filter(
          (entry) => entry.generation !== generation,
        );

        nextState = mergeLocalSendOverlays(
          nextState,
          localSendOverlays.current,
        );
        coordinatorStateRef.current = nextState;
        coordinatorStreamUsableRef.current = true;
        setCoordinatorState(nextState);
        setMemoryDocumentCache({});
        setCoordinatorError(null);
        if (reconnectTimelineRefreshPending) {
          reconnectTimelineRefreshPending = false;
          const scope = activeTimelineScopeRef.current;
          const activeKey = activeTimelineKeyRef.current;
          const pageStates = invalidateInactiveTimelinePages(
            timelinePagesRef.current,
            activeKey,
          );
          timelinePagesRef.current = pageStates;
          setTimelinePagesByKey(pageStates);
          if (scope) {
            const pageState = pageStates[timelineScopeKey(scope)];
            timelinePageLoaderRef.current?.(
              scope,
              pageState?.page ? pageState.pageIndex : 0,
              pageState?.page ? pageState.anchor : undefined,
            );
          }
        }
      } catch (error) {
        if (
          !cancelled &&
          generation === activeGeneration &&
          requestId === snapshotRequestId
        ) {
          setCoordinatorError(
            error instanceof Error
              ? error.message
              : "Coordinator state load failed",
          );
          scheduleSnapshotRetry(generation);
        }
      }
    };

    const closeStream = openCoordinatorEventStream({
      onReady: async (_revision, generation) => {
        if (cancelled) {
          return;
        }

        const nextGeneration = generation ?? activeGeneration + 1;
        if (nextGeneration < activeGeneration) {
          return;
        }
        activeGeneration = nextGeneration;
        streamGenerationRef.current = nextGeneration;
        coordinatorStreamUsableRef.current = false;
        const isReconnect =
          previousStreamGeneration !== undefined &&
          previousStreamGeneration !== nextGeneration;
        reconnectTimelineRefreshPending ||= isReconnect;
        if (isReconnect) {
          timelineHistoryRevisionByKeyRef.current.clear();
          setCoordinatorReconnectVersion((current) => current + 1);
        }
        previousStreamGeneration = nextGeneration;
        snapshotLoaded = false;
        snapshotRetryAttempt = 0;
        clearSnapshotRetry();
        bufferedEvents =
          generation === undefined
            ? bufferedEvents.map((entry) => ({
                ...entry,
                generation: nextGeneration,
              }))
            : [];
        for (const [key, request] of timelinePageRequestsRef.current) {
          request.controller.abort();
          timelinePageRequestsRef.current.delete(key);
          setTimelinePagesByKey((current) => {
            const existing = current[key];
            return existing?.loading
              ? { ...current, [key]: { ...existing, loading: false } }
              : current;
          });
        }
        await loadSnapshot(activeGeneration);
      },
      onEvent: (event, generation = activeGeneration) => {
        if (generation !== activeGeneration) {
          return;
        }
        if (
          event.type === "conversation.historyReplaced" &&
          event.conversationId
        ) {
          const scope = event.projectId
            ? {
                projectId: event.projectId,
                conversationId: event.conversationId,
              }
            : event.sessionId
              ? {
                  sessionId: event.sessionId,
                  conversationId: event.conversationId,
                }
              : undefined;
          if (scope) {
            const key = timelineScopeKey(scope);
            timelineHistoryRevisionByKeyRef.current.set(
              key,
              Math.max(
                timelineHistoryRevisionByKeyRef.current.get(key) ?? 0,
                event.revision,
              ),
            );
          }
        }
        for (const request of timelinePageRequestsRef.current.values()) {
          if (
            request.generation === generation &&
            eventRelevantToTimelineScope(event, request.scope)
          ) {
            request.events.push(event);
          }
        }
        const pageStates = invalidateInactiveHistoryPage(
          preservePinnedActionsInPages(timelinePagesRef.current, event),
          event,
          activeTimelineKeyRef.current,
        );
        if (pageStates !== timelinePagesRef.current) {
          timelinePagesRef.current = pageStates;
          setTimelinePagesByKey(pageStates);
        }
        if (!snapshotLoaded) {
          bufferedEvents.push({ event, generation });
          return;
        }

        const activeMessageScope = activeTimelineScopeRef.current;
        const activeMessageKey = activeTimelineKeyRef.current;
        const refreshActiveMessagePage = Boolean(
          activeMessageScope &&
          activeMessageKey === timelineScopeKey(activeMessageScope) &&
          coordinatorStateRef.current &&
          ((event.type === "workgroup.turnSettled" &&
            event.projectId === activeMessageScope.projectId &&
            event.agentId ===
              findTimelineConversation(
                coordinatorStateRef.current,
                activeMessageScope,
              )?.agentId) ||
            eventAddsNewHistoryMessage(
              coordinatorStateRef.current,
              event,
              activeMessageScope,
            )),
        );

        queueWorkgroupSettlement(event);

        setCoordinatorState((current) => {
          if (!current) {
            return current;
          }
          const next = mergeLocalSendOverlays(
            applyPagedCoordinatorEvent(
              current,
              event,
              timelinePagesRef.current,
            ),
            localSendOverlays.current,
          );
          if (notificationStateInitialized.current) {
            trackActiveWorkgroups(next, workgroupNotificationRuns.current);
          }
          coordinatorStateRef.current = next;
          return next;
        });
        if (event.type === "conversation.historyReplaced") {
          const scope = activeTimelineScopeRef.current;
          if (
            scope &&
            eventMatchesTimelineScope(event, scope) &&
            !timelinePageRequestsRef.current.has(timelineScopeKey(scope))
          ) {
            const pageState = timelinePagesRef.current[timelineScopeKey(scope)];
            const requestedPage =
              pageState?.requestedPage ?? pageState?.pageIndex;
            if (
              pageState &&
              requestedPage !== undefined &&
              (pageState.page || pageState.requestedPage !== undefined)
            ) {
              timelinePageLoaderRef.current?.(scope, requestedPage);
            }
          }
        }
        if (
          refreshActiveMessagePage &&
          activeMessageScope &&
          activeMessageKey
        ) {
          const pageState = timelinePagesRef.current[activeMessageKey];
          const requestedPage =
            pageState?.requestedPage ?? pageState?.pageIndex ?? 0;
          const anchor =
            requestedPage === 0
              ? undefined
              : pageState?.requestedPage !== undefined
                ? pageState.requestedAnchor
                : pageState?.anchor;
          timelinePageLoaderRef.current?.(
            activeMessageScope,
            requestedPage,
            anchor,
            event,
          );
        }
      },
      onError: (detail) => {
        if (!cancelled) {
          snapshotLoaded = false;
          coordinatorStreamUsableRef.current = false;
          streamGenerationRef.current = Math.max(
            streamGenerationRef.current + 1,
            activeGeneration + 1,
          );
          // Do not let a snapshot from the disconnected stream replace the
          // state that the next stream will reconcile.
          snapshotRequestId += 1;
          clearSnapshotRetry();
          for (const [key, request] of timelinePageRequestsRef.current) {
            request.controller.abort();
            timelinePageRequestsRef.current.delete(key);
            setTimelinePagesByKey((current) => {
              const existing = current[key];
              return existing?.loading
                ? { ...current, [key]: { ...existing, loading: false } }
                : current;
            });
          }
          setCoordinatorError(detail);
        }
      },
    });

    return () => {
      cancelled = true;
      coordinatorStreamUsableRef.current = false;
      for (const request of timelinePageRequestsRef.current.values()) {
        request.controller.abort();
      }
      timelinePageRequestsRef.current.clear();
      clearSnapshotRetry();
      closeStream();
    };
  }, []);

  const runtime = coordinatorState?.runtime ?? {
    status: "starting",
    message: coordinatorError ?? "Connecting to Coordinator",
  };

  const liveModelCatalog: ModelCatalogState | undefined =
    coordinatorState?.runtime.modelCatalog;

  const allProjects = useMemo(() => {
    const liveProjects =
      coordinatorState?.projects.filter(
        (project) => project.origin === "live",
      ) ?? [];

    const selectedLiveProjects = liveProjects.map((project) => {
      const selection = liveSelectionOverrides[project.id];
      return selection ? { ...project, selection } : project;
    });

    if (!demoMode) {
      return selectedLiveProjects;
    }

    return mergeProjects(
      fixtureState.projects,
      selectedLiveProjects,
      liveSelectionOverrides,
    );
  }, [
    coordinatorState?.projects,
    demoMode,
    fixtureState.projects,
    liveSelectionOverrides,
  ]);

  const projects = useMemo(
    () => allProjects.filter((project) => project.open !== false),
    [allProjects],
  );

  const temporarySessions = useMemo(
    () => coordinatorState?.temporarySessions ?? [],
    [coordinatorState?.temporarySessions],
  );
  const openTemporarySessions = useMemo(
    () => temporarySessions.filter((session) => session.open),
    [temporarySessions],
  );
  const resumableTemporarySessions = useMemo(
    () => temporarySessions.filter((session) => !session.open),
    [temporarySessions],
  );

  useEffect(() => {
    if (projects.length === 0 && runtime.status === "starting") {
      return;
    }

    if (projects.length === 0 && openTemporarySessions.length > 0) {
      if (
        selectedView !== "temporary" &&
        selectedView !== "settings" &&
        selectedView !== "diff-review" &&
        !hasUserSelectedProject.current
      ) {
        setSelectedTemporarySessionId(openTemporarySessions[0]?.id ?? null);
        setSelectedView("temporary");
      }
      if (selectedProjectId) {
        setSelectedProjectId("");
      }
      return;
    }

    if (projects.length === 0 && openTemporarySessions.length === 0) {
      if (selectedView !== "settings" && selectedView !== "diff-review") {
        setSelectedView("project");
      }
      if (selectedProjectId) {
        setSelectedProjectId("");
      }
      return;
    }

    if (
      selectedView === "temporary" ||
      selectedView === "settings" ||
      selectedView === "diff-review" ||
      projects.some((project) => project.id === selectedProjectId)
    ) {
      return;
    }

    if (
      !hasUserSelectedProject.current &&
      coordinatorState?.activeProjectId &&
      projects.some(
        (project) => project.id === coordinatorState.activeProjectId,
      )
    ) {
      setSelectedProjectId(coordinatorState.activeProjectId);
      return;
    }

    if (projects[0]) {
      setSelectedProjectId(projects[0].id);
    }
  }, [
    coordinatorState?.activeProjectId,
    openTemporarySessions.length,
    projects,
    selectedProjectId,
    selectedView,
  ]);

  const activeProject = useMemo(
    () =>
      selectedView === "project"
        ? (projects.find((project) => project.id === selectedProjectId) ??
          projects[0])
        : undefined,
    [projects, selectedProjectId, selectedView],
  );
  const diffReviewProject = diffReviewTarget
    ? projects.find((project) => project.id === diffReviewTarget.projectId)
    : undefined;
  const diffReviewOwner = diffReviewTarget
    ? diffReviewProject?.agents.find(
        (agent) => agent.id === diffReviewTarget.ownerId,
      )
    : undefined;
  const workerArtifactMetadataSignature = JSON.stringify(
    activeProject?.workers?.map((worker) => [
      worker.id,
      worker.artifacts ?? [],
    ]) ?? [],
  );

  const refreshProjectArtifacts = useCallback(async (projectId: string) => {
    setArtifactDataByProjectId((current) => ({
      ...current,
      [projectId]: {
        active: current[projectId]?.active ?? [],
        archived: current[projectId]?.archived ?? [],
        loading: true,
      },
    }));
    try {
      const [active, archived] = await Promise.all([
        fetchProjectArtifacts(projectId, { archived: false }),
        fetchProjectArtifacts(projectId, { archived: true }),
      ]);
      setArtifactDataByProjectId((current) => ({
        ...current,
        [projectId]: {
          active: active.artifacts.filter(
            (artifact): artifact is ArtifactDocumentMetadata =>
              "workerId" in artifact,
          ),
          archived: archived.artifacts.filter(
            (artifact): artifact is ArtifactArchiveMetadata =>
              "archiveReference" in artifact,
          ),
          loading: false,
        },
      }));
    } catch (error) {
      setArtifactDataByProjectId((current) => ({
        ...current,
        [projectId]: {
          active: current[projectId]?.active ?? [],
          archived: current[projectId]?.archived ?? [],
          loading: false,
          error:
            error instanceof Error ? error.message : "Failed to load artifacts",
        },
      }));
    }
  }, []);

  useEffect(() => {
    if (!activeProject || activeProject.origin !== "live") {
      setSelectedArtifact(null);
      return;
    }
    setSelectedArtifact((current) =>
      current?.projectId === activeProject.id ? current : null,
    );
    void refreshProjectArtifacts(activeProject.id);
  }, [
    activeProject?.id,
    activeProject?.origin,
    refreshProjectArtifacts,
    workerArtifactMetadataSignature,
  ]);

  useEffect(() => {
    setSelectedResource((current) =>
      current?.projectId === activeProject?.id ? current : null,
    );
  }, [activeProject?.id]);

  useEffect(() => {
    if (selectedView !== "project") {
      setSelectedResource(null);
    }
  }, [selectedView]);

  useEffect(() => {
    const selectedKey = selectedResourceCacheKey;
    setResourceContentCache((current) => {
      if (selectedKey && current[selectedKey]) {
        if (Object.keys(current).length === 1) return current;
        return { [selectedKey]: current[selectedKey] };
      }
      return Object.keys(current).length === 0 ? current : {};
    });
  }, [selectedResourceCacheKey]);

  useEffect(() => {
    if (!selectedResource || !selectedResourceCacheKey) {
      setResourceContentLoadingKey(null);
      return;
    }
    const cacheKey = selectedResourceCacheKey;
    if (selectedResourceContent) {
      setResourceContentLoadingKey(null);
      return;
    }

    let cancelled = false;
    setResourceContentLoadingKey(cacheKey);
    const request = {
      path: selectedResource.resource.path,
      ...(selectedResource.confirmedSizeBytes === undefined
        ? {}
        : { confirmedSizeBytes: selectedResource.confirmedSizeBytes }),
    };
    const loadResource =
      selectedResource.mode === "text"
        ? fetchProjectTextReferenceContent
        : fetchProjectResourceContent;
    void loadResource(selectedResource.projectId, request)
      .then((result) => {
        if (cancelled) return;
        setResourceContentCache((current) => ({
          ...current,
          [cacheKey]:
            result.kind === "content"
              ? { blob: result.blob, modifiedAt: result.modifiedAt }
              : { confirmation: result.confirmation },
        }));
      })
      .catch((error) => {
        if (cancelled) return;
        setResourceContentCache((current) => ({
          ...current,
          [cacheKey]: {
            error:
              error instanceof Error
                ? error.message
                : "Project file unavailable",
          },
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setResourceContentLoadingKey((current) =>
            current === cacheKey ? null : current,
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    selectedResourceCacheKey,
    selectedResource?.projectId,
    selectedResource?.mode,
    selectedResource?.resource.path,
    selectedResource?.confirmedSizeBytes,
    selectedResourceContent,
  ]);

  useEffect(() => {
    if (!selectedArtifact) {
      setArtifactContentLoadingKey(null);
      return;
    }
    const cacheKey =
      selectedArtifact.projectId +
      "\u0000" +
      selectedArtifact.ownerId +
      "\u0000" +
      selectedArtifact.reference;
    if (artifactContentCache[cacheKey]) {
      setArtifactContentLoadingKey(null);
      setArtifactContentError((current) => {
        if (!(cacheKey in current)) return current;
        const next = { ...current };
        delete next[cacheKey];
        return next;
      });
      return;
    }
    let cancelled = false;
    setArtifactContentLoadingKey(cacheKey);
    void fetchArtifact(
      selectedArtifact.projectId,
      selectedArtifact.ownerId,
      selectedArtifact.reference,
    )
      .then((content) => {
        if (cancelled) return;
        setArtifactContentCache((current) => ({
          ...current,
          [cacheKey]: content,
        }));
        setArtifactContentError((current) => {
          if (!(cacheKey in current)) return current;
          const next = { ...current };
          delete next[cacheKey];
          return next;
        });
      })
      .catch((error) => {
        if (cancelled) return;
        setArtifactContentError((current) => ({
          ...current,
          [cacheKey]:
            error instanceof Error ? error.message : "Artifact is unavailable",
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setArtifactContentLoadingKey((current) =>
            current === cacheKey ? null : current,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [artifactContentCache, selectedArtifact]);

  const activeTemporarySession = useMemo(
    () =>
      selectedView === "temporary"
        ? (openTemporarySessions.find(
            (session) => session.id === selectedTemporarySessionId,
          ) ?? openTemporarySessions[0])
        : undefined,
    [openTemporarySessions, selectedTemporarySessionId, selectedView],
  );

  const selectedDocumentMetadata = activeProject
    ? getSelectedDocument(activeProject)
    : undefined;
  const selectedDocumentCacheKey =
    activeProject && selectedDocumentMetadata
      ? activeProject.id + "\u0000" + selectedDocumentMetadata.id
      : undefined;
  const selectedDocument = selectedDocumentMetadata
    ? selectedDocumentCacheKey && memoryDocumentCache[selectedDocumentCacheKey]
      ? {
          ...selectedDocumentMetadata,
          ...memoryDocumentCache[selectedDocumentCacheKey],
        }
      : selectedDocumentMetadata
    : undefined;

  useEffect(() => {
    const invalidatedPrefixes = new Set<string>();
    for (const project of coordinatorState?.projects ?? []) {
      if (project.origin !== "live" || project.memoryRevision === undefined) {
        continue;
      }
      const previousRevision = memoryRevisionByProjectId.current[project.id];
      memoryRevisionByProjectId.current[project.id] = project.memoryRevision;
      if (previousRevision !== project.memoryRevision) {
        invalidatedPrefixes.add(project.id + "\u0000");
      }
    }
    if (invalidatedPrefixes.size === 0) {
      return;
    }
    const prefixes = Array.from(invalidatedPrefixes);
    setMemoryDocumentCache((current) => {
      const keys = Object.keys(current).filter((key) =>
        prefixes.some((prefix) => key.startsWith(prefix)),
      );
      if (keys.length === 0) {
        return current;
      }
      const next = { ...current };
      keys.forEach((key) => delete next[key]);
      return next;
    });
  }, [coordinatorState?.projects]);

  const previewDocumentMetadata =
    activeProject?.origin === "live" && memoryPreviewDocumentId
      ? findDocument(activeProject.memory, memoryPreviewDocumentId)
      : undefined;
  const previewDocumentCacheKey =
    activeProject && previewDocumentMetadata
      ? activeProject.id + "\u0000" + previewDocumentMetadata.id
      : undefined;
  const previewDocument = previewDocumentMetadata
    ? previewDocumentCacheKey && memoryDocumentCache[previewDocumentCacheKey]
      ? {
          ...previewDocumentMetadata,
          ...memoryDocumentCache[previewDocumentCacheKey],
        }
      : previewDocumentMetadata
    : undefined;
  const selectedConversation = activeProject
    ? (getSelectedConversation(activeProject) ??
      (activeProject.origin === "live"
        ? activeProject.conversations[0]
        : undefined))
    : undefined;
  const activeConversation =
    selectedView === "temporary"
      ? activeTemporarySession?.conversation
      : selectedConversation;
  const timelineContentVisible =
    (selectedView === "project" || selectedView === "temporary") &&
    (!mobileViewport || mobileScreen === "content");
  const activeConversationScope: TimelineScope | null = activeConversation
    ? selectedView === "temporary" && activeTemporarySession
      ? {
          sessionId: activeTemporarySession.id,
          conversationId: activeConversation.id,
        }
      : activeProject?.origin === "live"
        ? {
            projectId: activeProject.id,
            conversationId: activeConversation.id,
          }
        : null
    : null;
  const activeTimelineScope = timelineContentVisible
    ? activeConversationScope
    : null;
  const activeTimelineKey = activeTimelineScope
    ? timelineScopeKey(activeTimelineScope)
    : null;
  activeTimelineKeyRef.current = activeTimelineKey;
  activeTimelineScopeRef.current = activeTimelineScope;
  const activeLocalSendOverlayIds = activeTimelineScope
    ? Array.from(localSendOverlays.current.values())
        .filter(
          ({ target, message }) =>
            target.projectId === activeTimelineScope.projectId &&
            target.sessionId === activeTimelineScope.sessionId &&
            target.conversationId === activeTimelineScope.conversationId &&
            (message.deliveryStatus === "failed" ||
              message.deliveryStatus === "uncertain"),
        )
        .map(({ message }) => message.id)
    : [];
  const activeStoredTimelinePage = activeTimelineKey
    ? timelinePagesByKey[activeTimelineKey]
    : undefined;
  const activeTimelinePage =
    activeTimelineKey &&
    (activeStoredTimelinePage || activeLocalSendOverlayIds.length > 0)
      ? {
          ...(activeStoredTimelinePage ?? {
            pageIndex: 0,
            itemIds: [],
            loading: false,
          }),
          localSendOverlayIds: activeLocalSendOverlayIds,
        }
      : undefined;
  const activeAsyncChoiceScopeKey = activeConversationScope
    ? timelineScopeKey(activeConversationScope)
    : undefined;
  const storedActiveAsyncChoiceStates = activeAsyncChoiceScopeKey
    ? asyncChoiceStatesByScope[activeAsyncChoiceScopeKey]
    : undefined;
  const activeAsyncChoiceAnswerDrafts = activeAsyncChoiceScopeKey
    ? asyncChoiceAnswerDraftsByScopeRef.current[activeAsyncChoiceScopeKey]
    : undefined;
  const activeAsyncChoiceStates = activeAsyncChoiceAnswerDrafts
    ? Object.entries(activeAsyncChoiceAnswerDrafts).reduce<
        Record<string, AsyncChoiceUiState>
      >(
        (states, [questionId, answer]) => ({
          ...states,
          [questionId]: {
            ...states[questionId],
            answer,
            touched: true,
          },
        }),
        { ...(storedActiveAsyncChoiceStates ?? {}) },
      )
    : storedActiveAsyncChoiceStates;
  const updateAsyncChoiceState = (
    scope: TimelineScope,
    questionId: string,
    update: Partial<AsyncChoiceUiState>,
  ) => {
    const scopeKey = timelineScopeKey(scope);
    setAsyncChoiceStatesByScope((current) => {
      const next = {
        ...current,
        [scopeKey]: {
          ...current[scopeKey],
          [questionId]: {
            ...current[scopeKey]?.[questionId],
            ...update,
          },
        },
      };
      asyncChoiceStatesByScopeRef.current = next;
      return next;
    });
  };
  const updateAsyncChoiceAnswerDraft = (
    scope: TimelineScope,
    questionId: string,
    answer: string,
  ) => {
    const scopeKey = timelineScopeKey(scope);
    asyncChoiceAnswerDraftsByScopeRef.current = {
      ...asyncChoiceAnswerDraftsByScopeRef.current,
      [scopeKey]: {
        ...asyncChoiceAnswerDraftsByScopeRef.current[scopeKey],
        [questionId]: answer,
      },
    };
  };
  const clearAsyncChoiceAnswerDrafts = (
    scopeKey: string,
    questionIds?: string[],
  ) => {
    const current = asyncChoiceAnswerDraftsByScopeRef.current;
    const scoped = current[scopeKey];
    if (!scoped) {
      return;
    }
    const next = { ...current };
    if (questionIds === undefined) {
      delete next[scopeKey];
    } else {
      const nextScoped = { ...scoped };
      for (const questionId of questionIds) {
        delete nextScoped[questionId];
      }
      if (Object.keys(nextScoped).length === 0) {
        delete next[scopeKey];
      } else {
        next[scopeKey] = nextScoped;
      }
    }
    asyncChoiceAnswerDraftsByScopeRef.current = next;
  };
  const loadTimelinePage = useCallback(
    (
      scope: TimelineScope,
      requestedPageIndex: number,
      anchor?: TimelinePageAnchor,
      trigger?: CoordinatorEvent,
    ) => {
      const key = timelineScopeKey(scope);
      if (
        activeTimelineKeyRef.current !== key ||
        !coordinatorStreamUsableRef.current
      ) {
        return;
      }
      timelinePageRequestsRef.current.get(key)?.controller.abort();
      const generation = streamGenerationRef.current;
      const controller = new AbortController();
      const requestContext: TimelinePageRequestContext = {
        scope,
        generation,
        minimumRevision: timelineHistoryRevisionByKeyRef.current.get(key) ?? 0,
        controller,
        // A page snapshot may predate the SSE event that prompted the refresh.
        events: trigger ? [trigger] : [],
        pinnedActionIds: [
          ...new Set([
            ...(timelinePagesRef.current[key]?.pinnedActionIds ?? []),
            ...pendingTimelineActionIds(coordinatorStateRef.current, scope),
          ]),
        ],
      };
      timelinePageRequestsRef.current.set(key, requestContext);
      const existingPageState = timelinePagesRef.current[key];
      const loadingPageState: StoredTimelinePageState = {
        scope,
        page: existingPageState?.page,
        pageIndex: existingPageState?.pageIndex ?? 0,
        itemIds: existingPageState?.itemIds ?? [],
        anchor: existingPageState?.anchor,
        pinnedActionIds: requestContext.pinnedActionIds,
        loading: true,
        requestedPage: requestedPageIndex,
        requestedAnchor: anchor,
      };
      timelinePagesRef.current = {
        ...timelinePagesRef.current,
        [key]: loadingPageState,
      };
      setTimelinePagesByKey((current) => ({
        ...current,
        [key]: loadingPageState,
      }));

      const hasAnchor = Boolean(anchor?.beforeItemId || anchor?.afterItemId);
      void fetchConversationTimeline(
        {
          ...scope,
          page: hasAnchor ? 0 : requestedPageIndex,
          ...(anchor ?? {}),
        },
        controller.signal,
      )
        .then((page) => {
          const isCurrentRequest = () =>
            !controller.signal.aborted &&
            timelinePageRequestsRef.current.get(key) === requestContext &&
            streamGenerationRef.current === generation &&
            activeTimelineKeyRef.current === key;
          if (!isCurrentRequest()) {
            return;
          }

          const bufferedEvents = requestContext.events
            .slice()
            .sort((left, right) => left.revision - right.revision);
          const minimumRevision = Math.max(
            requestContext.minimumRevision,
            timelineHistoryRevisionByKeyRef.current.get(key) ?? 0,
          );
          if (page.revision < minimumRevision) {
            timelinePageRequestsRef.current.delete(key);
            timelinePageLoaderRef.current?.(scope, requestedPageIndex);
            return;
          }
          const verificationStartRevision =
            revertVerificationByScopeRef.current[key];
          if (
            verificationStartRevision !== undefined &&
            minimumRevision > verificationStartRevision &&
            page.revision >= minimumRevision
          ) {
            updateRevertVerification(key);
          }

          const pinnedActionIds = new Set(requestContext.pinnedActionIds);
          for (const event of bufferedEvents) {
            for (const id of timelineActionIdsFromEvent(event, scope)) {
              pinnedActionIds.add(id);
            }
          }
          const pinnedActionIdList = [...pinnedActionIds];
          const logicalPageIndex = hasAnchor
            ? Math.min(requestedPageIndex, page.pageCount - 1)
            : page.page;
          const projectionPageStates = {
            ...timelinePagesRef.current,
            [key]: {
              scope,
              page,
              pageIndex: logicalPageIndex,
              itemIds: page.items.map((item) => item.id),
              anchor,
              pinnedActionIds: pinnedActionIdList,
              loading: false,
            },
          };
          setCoordinatorState((current) => {
            if (!current) {
              return current;
            }
            let latestState = current;
            for (const event of bufferedEvents) {
              if (event.revision > latestState.revision) {
                latestState = applyPagedCoordinatorEvent(
                  latestState,
                  event,
                  timelinePagesRef.current,
                );
              }
            }

            let pageProjection = installTimelinePage(
              latestState,
              scope,
              page.items,
              pinnedActionIdList,
            );
            pageProjection = { ...pageProjection, revision: page.revision };
            for (const event of bufferedEvents) {
              if (event.revision > page.revision) {
                pageProjection = applyPagedCoordinatorEvent(
                  pageProjection,
                  event,
                  projectionPageStates,
                );
              }
            }
            const projectedConversation = findTimelineConversation(
              pageProjection,
              scope,
            );
            return projectedConversation
              ? mergeLocalSendOverlays(
                  replaceTimelineItems(
                    latestState,
                    scope,
                    projectedConversation.timelineItems ??
                      projectedConversation.messages,
                  ),
                  localSendOverlays.current,
                )
              : latestState;
          });
          timelinePageRequestsRef.current.delete(key);
          const nextPageState: StoredTimelinePageState = {
            scope,
            page,
            pageIndex: logicalPageIndex,
            itemIds: page.items.map((item) => item.id),
            anchor,
            pinnedActionIds: pinnedActionIdList,
            loading: false,
          };
          timelinePagesRef.current = {
            ...timelinePagesRef.current,
            [key]: nextPageState,
          };
          setTimelinePagesByKey((current) => ({
            ...current,
            [key]: nextPageState,
          }));
        })
        .catch((error: unknown) => {
          if (
            controller.signal.aborted ||
            timelinePageRequestsRef.current.get(key) !== requestContext ||
            streamGenerationRef.current !== generation ||
            activeTimelineKeyRef.current !== key
          ) {
            return;
          }
          if (
            requestContext.events.some((event) =>
              eventMatchesTimelineScope(event, scope),
            )
          ) {
            timelinePageRequestsRef.current.delete(key);
            timelinePageLoaderRef.current?.(scope, requestedPageIndex);
            return;
          }
          timelinePageRequestsRef.current.delete(key);
          const existingPageState = timelinePagesRef.current[key];
          const errorPageState: StoredTimelinePageState = {
            scope,
            page: existingPageState?.page,
            pageIndex: existingPageState?.pageIndex ?? 0,
            itemIds: existingPageState?.itemIds ?? [],
            anchor: existingPageState?.anchor,
            pinnedActionIds:
              existingPageState?.pinnedActionIds ??
              requestContext.pinnedActionIds,
            loading: false,
            requestedPage: requestedPageIndex,
            requestedAnchor: anchor,
            error:
              error instanceof Error
                ? error.message
                : "Conversation page load failed",
          };
          timelinePagesRef.current = {
            ...timelinePagesRef.current,
            [key]: errorPageState,
          };
          setTimelinePagesByKey((current) => ({
            ...current,
            [key]: errorPageState,
          }));
        });
    },
    [],
  );
  timelinePageLoaderRef.current = loadTimelinePage;
  const requestActiveTimelinePage = useCallback(
    (pageIndex: number, anchor?: TimelinePageAnchor) => {
      const scope = activeTimelineScopeRef.current;
      if (scope) {
        timelinePageLoaderRef.current?.(scope, pageIndex, anchor);
      }
    },
    [activeTimelineKey],
  );

  const clearRevertedTimelineScope = (
    scope: TimelineScope,
    revision: number,
  ) => {
    const key = timelineScopeKey(scope);
    const request = timelinePageRequestsRef.current.get(key);
    request?.controller.abort();
    timelinePageRequestsRef.current.delete(key);
    timelineHistoryRevisionByKeyRef.current.set(
      key,
      Math.max(timelineHistoryRevisionByKeyRef.current.get(key) ?? 0, revision),
    );
    updateRevertVerification(key);

    const pageState: StoredTimelinePageState = {
      scope,
      pageIndex: 0,
      itemIds: [],
      loading: false,
    };
    timelinePagesRef.current = {
      ...timelinePagesRef.current,
      [key]: pageState,
    };
    setTimelinePagesByKey((current) => ({
      ...current,
      [key]: pageState,
    }));

    const nextChoiceStates = { ...asyncChoiceStatesByScopeRef.current };
    delete nextChoiceStates[key];
    asyncChoiceStatesByScopeRef.current = nextChoiceStates;
    setAsyncChoiceStatesByScope(nextChoiceStates);
    clearAsyncChoiceAnswerDrafts(key);
    delete previousActiveChoiceTurnsRef.current[key];

    for (const [overlayKey, overlay] of localSendOverlays.current) {
      if (
        overlay.target.projectId === scope.projectId &&
        overlay.target.sessionId === scope.sessionId &&
        overlay.target.conversationId === scope.conversationId
      ) {
        localSendOverlays.current.delete(overlayKey);
      }
    }

    const currentState = coordinatorStateRef.current;
    if (currentState) {
      const nextState = removeUnavailableApprovalsFromTimeline(
        currentState,
        scope,
      );
      coordinatorStateRef.current = nextState;
      setCoordinatorState(nextState);
    }
  };

  useEffect(() => {
    for (const [key, request] of timelinePageRequestsRef.current) {
      if (key === activeTimelineKey) {
        continue;
      }
      request.controller.abort();
      timelinePageRequestsRef.current.delete(key);
      setTimelinePagesByKey((current) => {
        const existing = current[key];
        return existing?.loading
          ? {
              ...current,
              [key]: { ...existing, loading: false },
            }
          : current;
      });
    }
  }, [activeTimelineKey]);

  const emptyConversationDraft = useMemo<ConversationDraftState>(
    () => ({
      draft: "",
      clientUserMessageId: createClientId("user-message"),
      dispatchMode: "queue",
    }),
    [activeConversation?.id],
  );
  const activeDraftState = activeConversation
    ? (conversationDraftsRef.current[activeConversation.id] ??
      emptyConversationDraft)
    : undefined;
  const updateActiveDraft = (next: ConversationDraftState) => {
    if (!activeConversation) {
      return;
    }
    conversationDraftsRef.current[activeConversation.id] = next;
  };
  const separateSubmittedConversationDraft = (
    conversationId: string,
    request: ComposerSendMessageRequest,
  ): SubmittedDraftRecovery | undefined => {
    const current = conversationDraftsRef.current[conversationId];
    if (
      request.inputKind ||
      request.inlineImages?.length ||
      !current ||
      current.clientUserMessageId !== request.clientUserMessageId ||
      current.draft.trim() !== request.body ||
      current.inlineImageDrafts?.length
    ) {
      return undefined;
    }
    const freshDraft: ConversationDraftState = {
      draft: "",
      clientUserMessageId: createClientId("user-message"),
      dispatchMode: current.dispatchMode,
    };
    conversationDraftsRef.current[conversationId] = freshDraft;
    setConversationDraftRevision((revision) => revision + 1);
    return {
      conversationId,
      snapshot: current,
      freshDraftClientUserMessageId: freshDraft.clientUserMessageId,
    };
  };
  const restoreSubmittedConversationDraftIfUntouched = (
    recovery: SubmittedDraftRecovery,
  ) => {
    const current = conversationDraftsRef.current[recovery.conversationId];
    if (
      current?.clientUserMessageId !== recovery.freshDraftClientUserMessageId ||
      current.draft !== ""
    ) {
      return;
    }
    conversationDraftsRef.current[recovery.conversationId] = recovery.snapshot;
    setConversationDraftRevision((revision) => revision + 1);
  };
  const clearActiveDraftIfCurrent = (input: {
    clientUserMessageId: string;
    body: string;
  }) => {
    if (!activeConversation) {
      return;
    }
    const existing = conversationDraftsRef.current[activeConversation.id];
    if (
      !existing ||
      existing.clientUserMessageId !== input.clientUserMessageId ||
      existing.draft !== input.body
    ) {
      return;
    }
    delete conversationDraftsRef.current[activeConversation.id];
    setConversationDraftRevision((revision) => revision + 1);
  };
  const selectedAgent =
    activeProject && selectedConversation
      ? getAgentByConversation(activeProject, selectedConversation.id)
      : undefined;
  const selectedConversationWorktreePath = ownerWorktreePath(
    activeProject,
    selectedAgent,
  );

  useEffect(() => {
    const activeTurns = activeTurnByTimelineScope(coordinatorState);
    const previousTurns = previousActiveChoiceTurnsRef.current;
    const endedTurns = Object.entries(previousTurns).flatMap(
      ([key, previous]) =>
        activeTurns[key]?.turnId === previous.turnId ? [] : [previous],
    );
    previousActiveChoiceTurnsRef.current = activeTurns;
    if (endedTurns.length === 0 || !coordinatorState) {
      return;
    }

    for (const ended of endedTurns) {
      const conversation = findTimelineConversation(
        coordinatorState,
        ended.scope,
      );
      if (!conversation) {
        continue;
      }
      const endedQuestions = asyncQuestionsInConversation(conversation).filter(
        ({ item }) => item.turnId === ended.turnId,
      );
      if (endedQuestions.length === 0) {
        continue;
      }

      const scopeKey = timelineScopeKey(ended.scope);
      const currentQuestionStates =
        asyncChoiceStatesByScopeRef.current[scopeKey] ?? {};
      const latestAnswerDrafts =
        asyncChoiceAnswerDraftsByScopeRef.current[scopeKey] ?? {};
      setAsyncChoiceStatesByScope((current) => {
        const next = { ...current };
        const scoped = { ...current[scopeKey] };
        for (const { question } of endedQuestions) {
          const latestAnswer = latestAnswerDrafts[question.id];
          scoped[question.id] = {
            ...scoped[question.id],
            ...(latestAnswer !== undefined
              ? { answer: latestAnswer, touched: true }
              : {}),
            dismissed: true,
          };
        }
        next[scopeKey] = scoped;
        asyncChoiceStatesByScopeRef.current = next;
        return next;
      });

      const recoveredAnswers = endedQuestions.flatMap(({ question }) => {
        const state = currentQuestionStates[question.id];
        if (state?.dismissed) {
          return [];
        }
        const latestAnswer = latestAnswerDrafts[question.id];
        const touched = latestAnswer !== undefined || state?.touched;
        const answer = touched
          ? (latestAnswer ?? state?.answer)?.trim()
          : undefined;
        return answer ? ["> " + question.title + "\n\n" + answer] : [];
      });
      clearAsyncChoiceAnswerDrafts(
        scopeKey,
        endedQuestions.map(({ question }) => question.id),
      );
      if (recoveredAnswers.length === 0) {
        continue;
      }
      const existing = conversationDraftsRef.current[conversation.id];
      const recovered = recoveredAnswers.join("\n\n");
      const draft = existing?.draft
        ? existing.draft + "\n\n" + recovered
        : recovered;
      conversationDraftsRef.current[conversation.id] = {
        draft,
        clientUserMessageId: createClientId("user-message"),
        dispatchMode: existing?.dispatchMode ?? "queue",
        ...(existing?.inlineImageDrafts
          ? { inlineImageDrafts: existing.inlineImageDrafts }
          : {}),
      };
      setConversationDraftRevision((revision) => revision + 1);
    }
  }, [coordinatorState]);

  const applyLocalSendResult = (
    target: LocalSendTarget,
    request: {
      body: string;
      clientUserMessageId: string;
      dispatchMode: UserDispatchMode;
      appendToTurnId?: string;
      inputKind?: UserMessageInputKind;
      inlineImages?: ComposerImageAttachment[];
    },
    result?: LocalSendResult,
    error?: string,
    requestOutcome?: LocalSendResult["requestOutcome"],
  ) => {
    const deliveryError = error ?? result?.error;
    const messageId =
      result?.clientUserMessageId ?? request.clientUserMessageId;
    const uncertain =
      requestOutcome === "uncertain" || result?.requestOutcome === "uncertain";
    const deliveryStatus = uncertain
      ? ("uncertain" as const)
      : deliveryError
        ? ("failed" as const)
        : result?.outcome === "queued" || result?.queued
          ? ("queued" as const)
          : ("sent" as const);
    const message: Message = {
      id: messageId,
      authorKind: "user",
      authorLabel: "User",
      kind: "message",
      body: request.body,
      createdAt: new Date().toISOString(),
      deliveryStatus,
      ...(deliveryError ? { deliveryError } : {}),
      ...(uncertain ? { requiresRetry: true } : {}),
      clientUserMessageId: messageId,
      dispatchMode: request.dispatchMode,
      ...(request.inputKind ? { inputKind: request.inputKind } : {}),
      ...(request.inlineImages?.length
        ? { inlineImages: request.inlineImages.map((image) => image.reference) }
        : {}),
      ...(result?.turnId ? { turnId: result.turnId } : {}),
    };
    localSendOverlays.current.set(localSendKey(target, messageId), {
      target,
      message,
    });
    setCoordinatorState((current) =>
      current
        ? mergeLocalSendOverlays(current, localSendOverlays.current)
        : current,
    );
  };

  const dismissAsyncChoicesAfterSend = (
    target: LocalSendTarget,
    body: string,
    inputKind?: UserMessageInputKind,
  ) => {
    const scope: TimelineScope = {
      ...(target.projectId ? { projectId: target.projectId } : {}),
      ...(target.sessionId ? { sessionId: target.sessionId } : {}),
      conversationId: target.conversationId,
    };
    const conversation =
      (coordinatorStateRef.current
        ? findTimelineConversation(coordinatorStateRef.current, scope)
        : undefined) ??
      (activeConversation?.id === target.conversationId
        ? activeConversation
        : undefined);
    const replies =
      inputKind === "codex-async-question-reply"
        ? parseAsyncQuestionReplies(body)
        : undefined;
    const activeTurnId = activeTurnByTimelineScope(coordinatorStateRef.current)[
      timelineScopeKey(scope)
    ]?.turnId;
    const questionIds =
      inputKind === "codex-async-question-reply"
        ? (replies?.map((reply) => reply.questionItemId) ?? [])
        : conversation
          ? asyncQuestionsInConversation(conversation)
              .filter(
                ({ item }) =>
                  activeTurnId !== undefined && item.turnId === activeTurnId,
              )
              .map(({ question }) => question.id)
          : [];
    if (questionIds.length === 0) {
      return;
    }
    const scopeKey = timelineScopeKey(scope);
    setAsyncChoiceStatesByScope((current) => {
      const scoped = { ...current[scopeKey] };
      for (const questionId of questionIds) {
        scoped[questionId] = {
          ...scoped[questionId],
          dismissed: true,
        };
      }
      const next = { ...current, [scopeKey]: scoped };
      asyncChoiceStatesByScopeRef.current = next;
      return next;
    });
    clearAsyncChoiceAnswerDrafts(scopeKey, questionIds);
  };

  useEffect(() => {
    if (!activeProject || activeProject.origin !== "live") {
      setMemoryPreviewDocumentId(null);
      setContextInspectorTarget(null);
      return;
    }

    const selectedDocumentId =
      activeProject.selection.kind === "document"
        ? activeProject.selection.documentId
        : undefined;
    setMemoryPreviewDocumentId(selectedDocumentId ?? null);
  }, [activeProject?.id]);

  useEffect(() => {
    if (!activeProject || activeProject.origin !== "live") {
      setMemoryDocumentLoadingKey(null);
      return;
    }

    const document = previewDocumentMetadata;
    if (!document || !previewDocumentCacheKey) {
      setMemoryDocumentLoadingKey(null);
      return;
    }
    if (memoryDocumentCache[previewDocumentCacheKey]) {
      setMemoryDocumentLoadingKey(null);
      return;
    }
    if (document.loadState === "unavailable") {
      setMemoryDocumentLoadingKey(null);
      return;
    }

    let cancelled = false;
    setMemoryDocumentLoadingKey(previewDocumentCacheKey);
    void fetchProjectMemoryDocument(activeProject.id, document.id)
      .then((response) => {
        if (cancelled) {
          return;
        }
        setMemoryDocumentCache((current) => ({
          ...current,
          [previewDocumentCacheKey]: {
            ...document,
            id: response.id,
            title: response.title,
            markdown: response.markdown,
            loadState: "loaded",
            error: undefined,
          },
        }));
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        setMemoryDocumentCache((current) => ({
          ...current,
          [previewDocumentCacheKey]: {
            ...document,
            markdown: undefined,
            loadState: "unavailable",
            error: "Document is unavailable",
          },
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setMemoryDocumentLoadingKey((current) =>
            current === previewDocumentCacheKey ? null : current,
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeProject?.id,
    activeProject?.origin,
    previewDocumentCacheKey,
    previewDocumentMetadata,
    memoryDocumentCache,
  ]);

  useEffect(() => {
    if (!coordinatorState) {
      return;
    }

    setLiveSendPhases((current) => {
      let changed = false;
      const next = { ...current };

      for (const [ownerId, phase] of Object.entries(current)) {
        if (phase.phase !== "working") {
          continue;
        }

        const owner = coordinatorState.projects
          .flatMap((project) => project.agents)
          .find((agent) => agent.id === ownerId);
        const session = (coordinatorState.temporarySessions ?? []).find(
          (entry) => entry.id === ownerId,
        );

        if (
          (!owner || owner.status !== "Running") &&
          (!session || session.status !== "Running")
        ) {
          delete next[ownerId];
          changed = true;
        }
      }

      return changed ? next : current;
    });
  }, [coordinatorState]);

  const refreshCoordinatorState = async (): Promise<string | undefined> => {
    const requestId = ++stateRefreshRequestId.current;
    const generation = streamGenerationRef.current;
    try {
      const envelope = await fetchCoordinatorState();
      if (
        requestId !== stateRefreshRequestId.current ||
        generation !== streamGenerationRef.current
      ) {
        return;
      }
      setCoordinatorState((current) => {
        if (current && current.revision > envelope.state.revision) {
          return current;
        }
        const next = mergeLocalSendOverlays(
          preserveLoadedTimelinePages(
            current,
            envelope.state,
            timelinePagesRef.current,
          ),
          localSendOverlays.current,
        );
        coordinatorStateRef.current = next;
        return next;
      });
      setCoordinatorError(null);
      return undefined;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Coordinator state load failed";
      if (
        requestId !== stateRefreshRequestId.current ||
        generation !== streamGenerationRef.current
      ) {
        return message;
      }
      setCoordinatorError(message);
      return message;
    }
  };

  const handleRepairRecovery = async () => {
    if (recoveryRepairInFlight.current) return;
    recoveryRepairInFlight.current = true;
    setRepairingRecovery(true);
    try {
      const envelope = await repairCoordinatorRecovery();
      setCoordinatorState((current) => {
        if (current && current.revision > envelope.state.revision) {
          return current;
        }
        const next = mergeLocalSendOverlays(
          preserveLoadedTimelinePages(
            current,
            envelope.state,
            timelinePagesRef.current,
          ),
          localSendOverlays.current,
        );
        coordinatorStateRef.current = next;
        return next;
      });
      const scope = activeTimelineScopeRef.current;
      if (scope && coordinatorStreamUsableRef.current) {
        const key = timelineScopeKey(scope);
        const pageState = timelinePagesRef.current[key];
        if (
          !timelinePageRequestsRef.current.has(key) &&
          (!pageState?.page || pageState.page.revision < envelope.revision)
        ) {
          timelinePageLoaderRef.current?.(
            scope,
            pageState?.pageIndex ?? 0,
            pageState?.page ? pageState.anchor : undefined,
          );
        }
      }
      setCoordinatorError(null);
    } catch (error) {
      await refreshCoordinatorState();
      setCoordinatorError(
        error instanceof Error
          ? error.message
          : "Coordinator recovery repair failed",
      );
    } finally {
      recoveryRepairInFlight.current = false;
      setRepairingRecovery(false);
    }
  };

  const refreshSystemSettings = useCallback(
    async (preserveApprovalRuleDrafts = false) => {
      const requestId = ++systemSettingsRequestId.current;
      setSystemSettingsState((current) => ({
        ...current,
        status: current.snapshot
          ? "loading"
          : current.status === "error"
            ? "error"
            : "loading",
        error: null,
      }));

      try {
        const envelope = await fetchCoordinatorSettings();
        if (requestId !== systemSettingsRequestId.current) {
          return;
        }

        setSystemSettingsState((current) => ({
          status: "ready",
          snapshot:
            preserveApprovalRuleDrafts && current.snapshot
              ? {
                  ...current.snapshot,
                  automaticCommandApproval:
                    envelope.settings.automaticCommandApproval,
                }
              : envelope.settings,
          error: null,
          lastRefreshedAt: new Date().toISOString(),
        }));
      } catch (error) {
        if (requestId !== systemSettingsRequestId.current) {
          return;
        }

        const message =
          error instanceof Error
            ? error.message
            : "System settings load failed";
        setSystemSettingsState((current) => ({
          status: current.snapshot ? "ready" : "error",
          snapshot: current.snapshot,
          error: message,
          lastRefreshedAt: current.lastRefreshedAt,
        }));
      }
    },
    [],
  );

  useEffect(() => {
    if (coordinatorReconnectVersion === 0) {
      return;
    }
    void refreshSystemSettings(true);
  }, [coordinatorReconnectVersion, refreshSystemSettings]);

  const refreshWorkerPresetCatalog = useCallback(async () => {
    const requestId = ++workerPresetCatalogRequestId.current;
    setWorkerPresetCatalogState((current) => ({
      ...current,
      status: "loading",
      error: null,
    }));
    try {
      const envelope = await fetchWorkerPresetCatalog();
      if (requestId !== workerPresetCatalogRequestId.current) {
        return;
      }
      setWorkerPresetCatalogState({
        status: "ready",
        snapshot: envelope.catalog,
        error: null,
      });
    } catch (error) {
      if (requestId !== workerPresetCatalogRequestId.current) {
        return;
      }
      setWorkerPresetCatalogState((current) => ({
        status: current.snapshot ? "ready" : "error",
        snapshot: current.snapshot,
        error:
          error instanceof Error
            ? error.message
            : "Worker preset catalog load failed",
      }));
    }
  }, []);

  const refreshPromptCatalog = useCallback(async () => {
    setPromptCatalogState((current) => ({
      ...current,
      status: current.snapshot ? "ready" : "loading",
      error: null,
    }));
    try {
      const envelope = await fetchPromptCatalog();
      setPromptCatalogState({
        status: "ready",
        snapshot: envelope.prompts,
        error: null,
      });
    } catch (error) {
      setPromptCatalogState((current) => ({
        ...current,
        status: current.snapshot ? "ready" : "error",
        error:
          error instanceof Error
            ? error.message
            : "OwnerFlow prompts unavailable",
      }));
    }
  }, []);

  useEffect(() => {
    void refreshPromptCatalog();
  }, [refreshPromptCatalog]);

  useEffect(() => {
    if (selectedView !== "settings") {
      return;
    }

    void refreshSystemSettings();
    void refreshPromptCatalog();
    void refreshWorkerPresetCatalog();
  }, [
    selectedView,
    refreshPromptCatalog,
    refreshSystemSettings,
    refreshWorkerPresetCatalog,
  ]);

  const handleSavePrompt = async (
    promptId: string,
    expectedText: string,
    text: string,
  ): Promise<PromptCatalogEntry> => {
    const result = await updatePrompt(promptId, { expectedText, text });
    setPromptCatalogState((current) =>
      current.snapshot
        ? {
            ...current,
            snapshot: {
              ...current.snapshot,
              entries: current.snapshot.entries.map((entry) =>
                entry.id === result.prompt.id ? result.prompt : entry,
              ),
              ownerPresets: current.snapshot.ownerPresets.map((preset) =>
                "owner-profile:" + preset.id === result.prompt.id
                  ? { ...preset, prompt: result.prompt.text }
                  : preset,
              ),
            },
          }
        : current,
    );
    return result.prompt;
  };

  const handleSaveApprovalRules = async (
    rules: GlobalApprovalRule[],
  ): Promise<ApprovalRulesSnapshot> => {
    const result = await updateApprovalRules({ rules });
    setSystemSettingsState((current) =>
      current.snapshot
        ? {
            ...current,
            snapshot: {
              ...current.snapshot,
              approvalRules: result.approvalRules,
            },
          }
        : current,
    );
    return result.approvalRules;
  };

  const handleUpdateAutomaticCommandApproval = async (
    request: UpdateAutomaticCommandApprovalRequest,
  ): Promise<AutomaticCommandApprovalSettings> => {
    const result = await updateAutomaticCommandApproval(request);
    setSystemSettingsState((current) =>
      current.snapshot
        ? {
            ...current,
            snapshot: {
              ...current.snapshot,
              automaticCommandApproval: result.automaticCommandApproval,
            },
          }
        : current,
    );
    return result.automaticCommandApproval;
  };

  const acceptWorkerPresetMutation = async (
    result: Awaited<ReturnType<typeof createWorkerPresetRecord>>,
  ) => {
    setWorkerPresetCatalogState({
      status: "ready",
      snapshot: result.catalog,
      error: null,
    });
    await refreshPromptCatalog();
  };

  const handleCreateWorkerPreset = async (request: WorkerPresetFields) => {
    await acceptWorkerPresetMutation(await createWorkerPresetRecord(request));
  };

  const handleConfirmWorkerPresetDraft = async (
    id: string,
    expectedUpdatedAt: string,
  ) => {
    await acceptWorkerPresetMutation(
      await confirmWorkerPresetDraft(id, { expectedUpdatedAt }),
    );
  };

  const handleUpdateWorkerPreset = async (
    currentName: string,
    request: WorkerPresetUpdateRequest,
  ) => {
    await acceptWorkerPresetMutation(
      await updateWorkerPresetRecord(currentName, request),
    );
  };

  const handleDeleteWorkerPreset = async (
    name: string,
    request: WorkerPresetDeleteRequest,
  ) => {
    await acceptWorkerPresetMutation(
      await deleteWorkerPresetRecord(name, request),
    );
  };

  const handleResetWorkerPreset = async (
    seedId: string,
    request: WorkerPresetResetRequest,
  ) => {
    await acceptWorkerPresetMutation(
      await resetWorkerPresetRecord(seedId, request),
    );
  };

  const removeTerminalTab = useCallback((sessionId: string) => {
    newlyCreatedTerminalIdsRef.current.delete(sessionId);
    terminalTransportStatusUnsubscribersRef.current.get(sessionId)?.();
    terminalTransportStatusUnsubscribersRef.current.delete(sessionId);
    terminalTransportsRef.current.delete(sessionId);
    setTerminalTabs((current) =>
      current.filter((terminal) => terminal.sessionId !== sessionId),
    );
    setSelectedTerminalSessionId((current) =>
      current === sessionId ? null : current,
    );
  }, []);

  const handleOpenNewTerminal = useCallback(async () => {
    setTerminalError(null);
    const title = "Terminal " + terminalNumberRef.current;
    terminalNumberRef.current += 1;
    try {
      const result = await createTerminalSession();
      newlyCreatedTerminalIdsRef.current.add(result.sessionId);
      setTerminalTabs((current) => [
        ...current,
        { sessionId: result.sessionId, title },
      ]);
      setSelectedTerminalSessionId(result.sessionId);
      setMobileScreen("content");
    } catch (error) {
      setTerminalError(
        error instanceof Error ? error.message : "Terminal could not be opened",
      );
    }
  }, []);

  const handleCloseTerminal = useCallback(
    async (sessionId: string) => {
      const closedOverSocket =
        terminalTransportsRef.current.get(sessionId)?.closeSession() ?? false;
      try {
        await closeTerminalSession(sessionId);
      } catch (error) {
        if (!closedOverSocket) {
          setTerminalError(
            error instanceof Error
              ? error.message
              : "Terminal could not be closed",
          );
          return;
        }
      }
      removeTerminalTab(sessionId);
    },
    [removeTerminalTab],
  );

  const handleTerminalUnavailable = useCallback(
    (sessionId: string) => {
      if (!newlyCreatedTerminalIdsRef.current.has(sessionId)) return;
      void closeTerminalSession(sessionId)
        .then(() => removeTerminalTab(sessionId))
        .catch((error: unknown) => {
          newlyCreatedTerminalIdsRef.current.delete(sessionId);
          setTerminalError(
            error instanceof Error
              ? error.message
              : "Terminal session cleanup failed",
          );
        });
    },
    [removeTerminalTab],
  );

  const registerTerminalTransport = useCallback(
    (sessionId: string, transport: TerminalSurfaceTransport) => {
      terminalTransportStatusUnsubscribersRef.current.get(sessionId)?.();
      terminalTransportStatusUnsubscribersRef.current.set(
        sessionId,
        transport.subscribeStatus((status) => {
          if (status === "connected") {
            newlyCreatedTerminalIdsRef.current.delete(sessionId);
          }
        }),
      );
      terminalTransportsRef.current.set(sessionId, transport);
    },
    [],
  );

  const unregisterTerminalTransport = useCallback((sessionId: string) => {
    terminalTransportStatusUnsubscribersRef.current.get(sessionId)?.();
    terminalTransportStatusUnsubscribersRef.current.delete(sessionId);
    terminalTransportsRef.current.delete(sessionId);
  }, []);

  const selectTerminalTab = useCallback((sessionId: string) => {
    setTerminalError(null);
    setSelectedTerminalSessionId(sessionId);
    setMobileScreen("content");
  }, []);

  const selectProject = (projectId: string) => {
    hasUserSelectedProject.current = true;
    setSelectedTerminalSessionId(null);
    setContextInspectorTarget(null);
    setSelectedProjectId(projectId);
    setSelectedView("project");
    setMobileScreen("content");
    dispatch({ type: "setActiveProject", projectId });
  };

  const selectTemporarySession = (sessionId: string) => {
    hasUserSelectedProject.current = true;
    setSelectedTerminalSessionId(null);
    setContextInspectorTarget(null);
    setSelectedTemporarySessionId(sessionId);
    setSelectedView("temporary");
    setMobileScreen("content");
  };

  const selectSettings = () => {
    if (selectedView !== "settings") {
      settingsReturnState.current = { view: selectedView, mobileScreen };
    }
    setSelectedTerminalSessionId(null);
    setContextInspectorTarget(null);
    setSelectedView("settings");
    setMobileScreen("content");
  };

  const closeSettings = () => {
    const returnState = settingsReturnState.current;
    settingsReturnState.current = null;
    setSelectedView(
      returnState?.view === "diff-review" && !diffReviewTarget
        ? "project"
        : (returnState?.view ?? "project"),
    );
    setMobileScreen(returnState?.mobileScreen ?? "content");
  };

  const openDiffReview = (projectId: string, ownerId: string) => {
    const project = projects.find((candidate) => candidate.id === projectId);
    const owner = project?.agents.find((candidate) => candidate.id === ownerId);
    if (!project || owner?.kind !== "owner") {
      return;
    }
    diffReviewRequestId.current += 1;
    setDiffReviewTarget({
      projectId,
      ownerId,
      requestId: diffReviewRequestId.current,
    });
    setSelectedProjectId(projectId);
    dispatch({ type: "setActiveProject", projectId });
    setSelectedTerminalSessionId(null);
    setContextInspectorTarget(null);
    setSelectedTemporarySessionId(null);
    setSelectedArtifact(null);
    setSelectedResource(null);
    setMemoryPreviewDocumentId(null);
    setSelectedView("diff-review");
    setMobileScreen("content");
  };

  const handleSyncSourceToOwner = async (
    projectId: string,
    ownerId: string,
  ): Promise<SyncSourceToOwnerResponse> => {
    const result = await syncSourceToOwner(projectId, ownerId);
    await refreshCoordinatorState();
    return result;
  };

  const selectDiffReview = () => {
    if (!diffReviewTarget) {
      return;
    }
    setSelectedTerminalSessionId(null);
    setContextInspectorTarget(null);
    setSelectedView("diff-review");
    setMobileScreen("content");
  };

  const closeDiffReview = () => {
    const targetProject = diffReviewTarget
      ? projects.find((project) => project.id === diffReviewTarget.projectId)
      : undefined;
    const fallbackProject =
      targetProject ??
      projects.find((project) => project.id === selectedProjectId) ??
      projects[0];
    setDiffReviewTarget(null);
    if (fallbackProject) {
      selectProject(fallbackProject.id);
    } else {
      selectSettings();
    }
  };

  const handleCreateTemporarySession = async (
    request: CreateTemporarySessionRequest,
  ) => {
    const result = await createTemporarySession(request);
    setCoordinatorState((current) =>
      current
        ? {
            ...current,
            temporarySessions: [
              ...(current.temporarySessions ?? []).filter(
                (session) => session.id !== result.session.id,
              ),
              result.session,
            ],
          }
        : current,
    );
    setSelectedTemporarySessionId(result.session.id);
    setSelectedTerminalSessionId(null);
    setContextInspectorTarget(null);
    setSelectedView("temporary");
    setMobileScreen("content");
  };

  const handleCloseTemporarySession = async (sessionId: string) => {
    const session = temporarySessions.find((entry) => entry.id === sessionId);
    if (!session) {
      return;
    }
    const clientCloseTemporarySessionId =
      temporaryCloseRequestIds.current.get(sessionId) ??
      createClientId("temporary-close");
    temporaryCloseRequestIds.current.set(
      sessionId,
      clientCloseTemporarySessionId,
    );
    try {
      await closeTemporarySession(sessionId, {
        clientCloseTemporarySessionId,
      });
      temporaryCloseRequestIds.current.delete(sessionId);
      await refreshCoordinatorState();
      if (selectedTemporarySessionId === sessionId) {
        setSelectedTemporarySessionId(null);
        if (projects.length > 0) {
          selectProject(projects[0].id);
        } else {
          selectSettings();
        }
      }
    } catch (error) {
      setCoordinatorError(
        error instanceof Error
          ? error.message
          : "Temporary session close failed",
      );
      throw error;
    }
  };

  const handleResumeTemporarySession = async (sessionId: string) => {
    const clientResumeTemporarySessionId =
      temporaryResumeRequestIds.current.get(sessionId) ??
      createClientId("temporary-resume");
    temporaryResumeRequestIds.current.set(
      sessionId,
      clientResumeTemporarySessionId,
    );
    const result = await resumeTemporarySession(sessionId, {
      clientResumeTemporarySessionId,
    });
    temporaryResumeRequestIds.current.delete(sessionId);
    // The response is the authoritative result of this mutation.  Do not
    // immediately replace it with a potentially older /api/state snapshot:
    // the SSE update and persistence write can arrive just after the HTTP
    // response, especially for an empty draft that never contacts App Server.
    setCoordinatorState((current) =>
      current
        ? {
            ...current,
            temporarySessions: [
              ...(current.temporarySessions ?? []).filter(
                (session) => session.id !== result.session.id,
              ),
              result.session,
            ],
          }
        : current,
    );
    setContextInspectorTarget(null);
    setSelectedTemporarySessionId(result.session.id);
    setSelectedTerminalSessionId(null);
    setSelectedView("temporary");
    setMobileScreen("content");
  };

  const setLocalSelection = (projectId: string, selection: Selection) => {
    setContextInspectorTarget(null);
    setMobileScreen("content");
    dispatch({ type: "setActiveProject", projectId });

    const project = projects.find((entry) => entry.id === projectId);
    if (!project) {
      return;
    }

    if (project.origin === "live") {
      setLiveSelectionOverrides((current) => ({
        ...current,
        [projectId]: selection,
      }));
      return;
    }

    if (selection.kind === "document") {
      dispatch({
        type: "selectDocument",
        projectId,
        documentId: selection.documentId,
      });
    } else if (selection.kind === "conversation") {
      dispatch({
        type: "selectConversation",
        projectId,
        conversationId: selection.conversationId,
      });
    }
  };

  const selectWorkerConversation = (
    projectId: string,
    conversationId: string,
  ) => {
    selectProject(projectId);
    setSelectedArtifact(null);
    setSelectedResource(null);
    setLocalSelection(projectId, { kind: "conversation", conversationId });
  };

  notificationNavigationRef.current = (notice) => {
    setSelectedTerminalSessionId(null);
    setContextInspectorTarget(null);
    setMobileScreen("content");
    if (notice.projectId) {
      setSelectedTemporarySessionId(null);
      setSelectedProjectId(notice.projectId);
      setSelectedView("project");
      setLiveSelectionOverrides((current) => ({
        ...current,
        [notice.projectId as string]: {
          kind: "conversation",
          conversationId: notice.conversationId,
        },
      }));
      dispatch({ type: "setActiveProject", projectId: notice.projectId });
      return;
    }
    if (notice.sessionId) {
      setSelectedTemporarySessionId(notice.sessionId);
      setSelectedView("temporary");
    }
  };

  const handleEnableNotifications = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setNotificationPermission("unsupported");
      return;
    }
    const permission = await window.Notification.requestPermission();
    setNotificationPermission(permission);
  };

  useEffect(() => {
    if (!coordinatorState) {
      return;
    }
    const notices = pendingApprovalNotices(coordinatorState);
    if (!notificationStateInitialized.current) {
      for (const notice of notices) {
        knownPendingApprovalIds.current.add(notice.actionId);
      }
      trackActiveWorkgroups(
        coordinatorState,
        workgroupNotificationRuns.current,
      );
      notificationStateInitialized.current = true;
    }
    trackActiveWorkgroups(coordinatorState, workgroupNotificationRuns.current);
    for (const notice of notices) {
      if (knownPendingApprovalIds.current.has(notice.actionId)) {
        continue;
      }
      knownPendingApprovalIds.current.add(notice.actionId);
      if (
        notificationPermission !== "granted" ||
        typeof window === "undefined" ||
        !("Notification" in window)
      ) {
        continue;
      }
      try {
        const notification = new window.Notification(notice.contextLabel, {
          body: "Approval needed",
        });
        notification.onclick = () => {
          window.focus();
          notificationNavigationRef.current(notice);
          notification.close();
        };
      } catch {
        // Browser notification construction can fail after permission changes.
      }
    }
    const settlements = pendingWorkgroupSettlements.current.splice(0);
    for (const settlement of settlements) {
      const projectId = settlement.projectId;
      const ownerId = settlement.ownerId;
      const agentId = settlement.agentId;
      const turnId = settlement.turnId;
      if (!projectId || !ownerId || !agentId || !turnId) continue;
      const key = workgroupKey(projectId, ownerId);
      const run = workgroupNotificationRuns.current.get(key);
      if (!run) continue;
      run.pendingTurns.delete(workgroupTurnKey(agentId, turnId));
      run.pendingTurns.delete(workgroupTurnKey(agentId, "*"));
      if (run.pendingTurns.size > 0) continue;

      const project = coordinatorState.projects.find(
        (entry) => entry.id === projectId,
      );
      const owner = project?.agents.find(
        (agent) => agent.id === ownerId && agent.kind === "owner",
      );
      if (!project || !owner) {
        workgroupNotificationRuns.current.delete(key);
        continue;
      }
      const body = workgroupCompletionBody(project, owner);
      if (body === null) continue;
      workgroupNotificationRuns.current.delete(key);

      if (
        notificationPermission !== "granted" ||
        document.visibilityState !== "hidden" ||
        typeof window === "undefined" ||
        !("Notification" in window)
      ) {
        continue;
      }
      try {
        const notification = new window.Notification(
          project.name + " · " + owner.name,
          { body },
        );
        notification.onclick = () => {
          window.focus();
          notificationNavigationRef.current({
            projectId,
            conversationId: owner.conversationId,
          });
          notification.close();
        };
      } catch {
        // Browser notification construction can fail after permission changes.
      }
    }
  }, [coordinatorState, notificationPermission, workgroupSettlementRevision]);

  const selectMemoryDocument = (projectId: string, documentId: string) => {
    const project = projects.find((entry) => entry.id === projectId);
    if (project?.origin === "live") {
      setContextInspectorTarget(null);
      setSelectedArtifact(null);
      setSelectedResource(null);
      setMemoryPreviewDocumentId(documentId);
      return;
    }

    setLocalSelection(projectId, { kind: "document", documentId });
  };

  const toggleFolder = (projectId: string, folderId: string) => {
    const project = projects.find((entry) => entry.id === projectId);
    if (!project) {
      return;
    }

    if (project.origin === "live") {
      const expandedFolderIds = project.expandedFolderIds.includes(folderId)
        ? project.expandedFolderIds.filter((id) => id !== folderId)
        : [...project.expandedFolderIds, folderId];
      setCoordinatorState((current) =>
        current
          ? {
              ...current,
              projects: current.projects.map((entry) =>
                entry.id === projectId
                  ? {
                      ...entry,
                      expandedFolderIds,
                    }
                  : entry,
              ),
            }
          : current,
      );
      return;
    }

    dispatch({
      type: "toggleFolder",
      projectId,
      folderId,
    });
  };

  const selectArtifact = (
    projectId: string,
    artifact: ArtifactDocumentMetadata | ArtifactArchiveMetadata,
  ) => {
    setMemoryPreviewDocumentId(null);
    setContextInspectorTarget(null);
    setSelectedResource(null);
    setSelectedArtifact({
      projectId,
      ownerId: artifact.ownerId,
      reference:
        "archiveReference" in artifact
          ? artifact.archiveReference
          : artifact.workerName + "/" + artifact.documentName,
      metadata: artifact,
    });
  };

  const selectProjectResource = (
    projectId: string,
    resource: ProjectResourceFileEntry,
    options: {
      mode?: ProjectResourcePreviewMode;
      sourceLine?: number;
      mermaidSource?: string;
    } = {},
  ) => {
    setContextInspectorTarget(null);
    setMemoryPreviewDocumentId(null);
    setSelectedArtifact(null);
    setSelectedResource({
      projectId,
      resource,
      mode: options.mode ?? "project",
      ...(options.sourceLine === undefined
        ? {}
        : { lineTarget: { line: options.sourceLine } }),
      ...(options.mermaidSource === undefined
        ? {}
        : { mermaidSource: options.mermaidSource }),
    });
    setMobileScreen("content");
  };

  const openProjectImageReference = (source: string) => {
    if (!activeProject || activeProject.origin !== "live") return false;
    const path = imageReferencePath(source);
    if (!path) return false;
    selectProjectResource(activeProject.id, {
      kind: "file",
      name: path.split("/").at(-1) ?? path,
      path,
      sizeBytes: 0,
    });
    return true;
  };

  const openProjectTextReference = (reference: ProjectDocumentReference) => {
    if (!activeProject || activeProject.origin !== "live") return false;
    selectProjectResource(
      activeProject.id,
      {
        kind: "file",
        name: reference.path.split("/").at(-1) ?? reference.path,
        path: reference.path,
        sizeBytes: 0,
      },
      { mode: "text", sourceLine: reference.lineNumber },
    );
    return true;
  };

  const openMermaidDiagram = (source: string) => {
    if (!activeProject || activeProject.origin !== "live") return false;
    selectProjectResource(
      activeProject.id,
      {
        kind: "file",
        name: "Mermaid diagram",
        path: "Mermaid diagram",
        sizeBytes: 0,
      },
      { mode: "mermaid", mermaidSource: source },
    );
    return true;
  };

  const handleInspectRepository = async (repoPath: string) => {
    return inspectRepository({ repoPath });
  };

  const handleImportProject = async (request: {
    repoPath: string;
    projectName: string;
    canonicalRoot: string;
    expectedHead: string | null;
  }) => {
    const result = await importProject(request);
    hasUserSelectedProject.current = true;
    setSelectedTerminalSessionId(null);
    setContextInspectorTarget(null);
    setSelectedProjectId(result.project.id);
    setSelectedView("project");
    setMobileScreen("content");
    await refreshCoordinatorState();
    return result;
  };

  const handleCloseProject = async (projectId: string) => {
    const project = allProjects.find((entry) => entry.id === projectId);
    if (!project) {
      return;
    }

    if (project.origin !== "live") {
      if (!demoMode) {
        return;
      }

      dispatch({ type: "closeProject", projectId });
      setContextInspectorTarget(null);
      return;
    }

    setPendingProjectCloses((current) => ({
      ...current,
      [projectId]: true,
    }));
    try {
      const response = await closeProject(projectId, {
        clientCloseProjectId: createClientId("project-close"),
      });
      if (!response.accepted) {
        await refreshCoordinatorState();
        return;
      }
      setContextInspectorTarget(null);
      await refreshCoordinatorState();
    } catch (error) {
      setCoordinatorError(
        error instanceof Error ? error.message : "Project close failed",
      );
      throw error;
    } finally {
      setPendingProjectCloses((current) => {
        const next = { ...current };
        delete next[projectId];
        return next;
      });
    }
  };

  const handleRequestCloseProject = (projectId: string) => {
    const project = allProjects.find((entry) => entry.id === projectId);
    if (!project) {
      return;
    }

    if (project.origin !== "live") {
      if (demoMode) {
        dispatch({ type: "closeProject", projectId });
      }
      return;
    }

    if (!pendingProjectCloses[projectId]) {
      setCloseProjectTargetId(projectId);
    }
  };

  const handleAddOwner = async (values: {
    clientCreateOwnerId: string;
    model?: string;
    effort?: string;
    modelAutoCompactTokenLimit?: number;
    presetId?: string;
    name: string;
    prompt: string;
    worktree: CreateOwnerRequest["worktree"];
  }) => {
    if (!activeProject) {
      return;
    }

    if (activeProject.origin !== "live") {
      if (!demoMode) {
        return;
      }

      dispatch({
        type: "addOwner",
        projectId: activeProject.id,
        presetId: values.presetId,
        name: values.name,
        prompt: values.prompt,
      });
      return;
    }

    if (!values.model) {
      throw new Error("Model selection is required");
    }
    if (!values.effort) {
      throw new Error("Reasoning effort selection is required");
    }

    const model = values.model;
    const effort = values.effort;
    const result = await createOwner(activeProject.id, {
      ...values,
      model,
      effort,
    });
    setCoordinatorState((current) =>
      current
        ? {
            ...current,
            projects: current.projects.map((project) =>
              project.id === result.project.id ? result.project : project,
            ),
          }
        : current,
    );
    hasUserSelectedProject.current = true;
    setSelectedProjectId(result.project.id);
    void refreshCoordinatorState();
  };

  const prepareApiMessageRequest = async (
    conversationId: string,
    request: ComposerSendMessageRequest,
  ) => {
    const { inlineImages, ...messageRequest } = request;
    if (!inlineImages?.length) return messageRequest;
    await Promise.all(
      inlineImages.map(({ reference, blob }) =>
        blob
          ? uploadConversationMessageImage(conversationId, reference.id, blob)
          : Promise.resolve(undefined),
      ),
    );
    return {
      ...messageRequest,
      inlineImages: inlineImages.map((image) => image.reference),
    };
  };

  const settlePendingSend = (
    targetKey: string,
    phaseKey: string,
    clientUserMessageId: string,
  ) => {
    const pending = pendingSendPromises.current.get(targetKey);
    pending?.delete(clientUserMessageId);
    const nextPending = pending?.values().next().value;
    if (pending?.size === 0) {
      pendingSendPromises.current.delete(targetKey);
    }
    setLiveSendPhases((current) => {
      if (nextPending) {
        return {
          ...current,
          [phaseKey]: {
            phase: "requesting",
            clientUserMessageId: nextPending.clientUserMessageId,
            body: nextPending.body,
          },
        };
      }
      if (current[phaseKey]?.clientUserMessageId !== clientUserMessageId) {
        return current;
      }
      if (current[phaseKey]?.phase !== "requesting") return current;
      const next = { ...current };
      delete next[phaseKey];
      return next;
    });
  };

  const handleSendMessage = async (request: ComposerSendMessageRequest) => {
    if (
      request.appendToTurnId &&
      (activeTemporarySession ||
        selectedAgent?.appendableTurnId !== request.appendToTurnId ||
        request.dispatchMode !== "queue" ||
        request.inlineImages?.length)
    ) {
      return;
    }
    if (activeTemporarySession && activeConversation) {
      const sessionId = activeTemporarySession.id;
      const pendingTargetKey = `session:${sessionId}`;
      const sendTarget: LocalSendTarget = {
        sessionId,
        conversationId: activeConversation.id,
      };
      const pendingByMessageId =
        pendingSendPromises.current.get(pendingTargetKey);
      const existingPending = pendingByMessageId?.get(
        request.clientUserMessageId,
      );
      if (existingPending) {
        if (
          existingPending.clientUserMessageId === request.clientUserMessageId &&
          existingPending.body === request.body &&
          existingPending.dispatchMode === request.dispatchMode &&
          existingPending.appendToTurnId === request.appendToTurnId &&
          existingPending.inputKind === request.inputKind &&
          existingPending.imageIds.join("\0") ===
            composerImageIds(request.inlineImages).join("\0")
        ) {
          return existingPending.promise;
        }
        throw new Error(
          "clientUserMessageId conflicts with another in-flight message",
        );
      }
      if (pendingByMessageId?.size) {
        throw new Error(
          "clientUserMessageId conflicts with another in-flight message",
        );
      }
      setLiveSendPhases((current) => ({
        ...current,
        [sessionId]: {
          phase: "requesting",
          clientUserMessageId: request.clientUserMessageId,
          body: request.body,
        },
      }));
      const promise = (async () => {
        let resultForError: LocalSendResult | undefined;
        let requestForOverlay: typeof request = {
          ...request,
          inlineImages: undefined,
        };
        try {
          const apiRequest = await prepareApiMessageRequest(
            activeConversation.id,
            request,
          );
          requestForOverlay = request;
          const result = await sendTemporarySessionMessage(
            sessionId,
            apiRequest,
          );
          resultForError = result;
          if (!result.accepted) {
            const message = result.error ?? "Message was not accepted";
            throw new Error(message);
          }
          applyLocalSendResult(sendTarget, request, result);
          dismissAsyncChoicesAfterSend(
            sendTarget,
            request.body,
            request.inputKind,
          );
          setSendError(null);
          setLiveSendPhases((current) => ({
            ...current,
            [sessionId]: {
              phase: "working",
              clientUserMessageId: request.clientUserMessageId,
              body: request.body,
            },
          }));
          return result.outcome ?? (result.queued ? "queued" : "accepted");
        } catch (error) {
          applyLocalSendResult(
            sendTarget,
            requestForOverlay,
            resultForError,
            error instanceof Error ? error.message : "Send message failed",
            requestOutcomeFromError(error),
          );
          setSendError(
            error instanceof Error ? error.message : "Send message failed",
          );
          throw error;
        } finally {
          settlePendingSend(
            pendingTargetKey,
            sessionId,
            request.clientUserMessageId,
          );
          void refreshCoordinatorState();
        }
      })();
      const pending =
        pendingSendPromises.current.get(pendingTargetKey) ?? new Map();
      pending.set(request.clientUserMessageId, {
        clientUserMessageId: request.clientUserMessageId,
        body: request.body,
        dispatchMode: request.dispatchMode,
        appendToTurnId: request.appendToTurnId,
        inputKind: request.inputKind,
        imageIds: composerImageIds(request.inlineImages),
        promise,
      });
      pendingSendPromises.current.set(pendingTargetKey, pending);
      return promise;
    }

    if (!activeProject || !selectedConversation) {
      return;
    }

    if (activeProject.origin !== "live") {
      if (!demoMode) {
        return;
      }

      dispatch({
        type: "appendMessage",
        projectId: activeProject.id,
        conversationId: selectedConversation.id,
        body: request.body,
      });
      return "accepted";
    }

    if (!selectedAgent) {
      return;
    }

    const pendingTargetKey = `agent:${activeProject.id}:${selectedAgent.id}`;
    const pendingByMessageId =
      pendingSendPromises.current.get(pendingTargetKey);
    const existingPending = pendingByMessageId?.get(
      request.clientUserMessageId,
    );
    if (existingPending) {
      if (
        existingPending.clientUserMessageId === request.clientUserMessageId &&
        existingPending.body === request.body &&
        existingPending.dispatchMode === request.dispatchMode &&
        existingPending.appendToTurnId === request.appendToTurnId &&
        existingPending.inputKind === request.inputKind &&
        existingPending.imageIds.join("\0") ===
          composerImageIds(request.inlineImages).join("\0")
      ) {
        return existingPending.promise;
      }

      throw new Error(
        "clientUserMessageId conflicts with another in-flight message",
      );
    }
    if (pendingByMessageId?.size && !request.appendToTurnId) {
      throw new Error(
        "clientUserMessageId conflicts with another in-flight message",
      );
    }
    const draftRecovery = separateSubmittedConversationDraft(
      selectedConversation.id,
      request,
    );

    setLiveSendPhases((current) => ({
      ...current,
      [selectedAgent.id]: {
        phase: "requesting",
        clientUserMessageId: request.clientUserMessageId,
        body: request.body,
      },
    }));

    const agentId = selectedAgent.id;
    const sendTarget: LocalSendTarget = {
      projectId: activeProject.id,
      conversationId: selectedConversation.id,
    };
    const promise = (async () => {
      let resultForError: LocalSendResult | undefined;
      let requestForOverlay: typeof request = {
        ...request,
        inlineImages: undefined,
      };
      try {
        const apiRequest = await prepareApiMessageRequest(
          selectedConversation.id,
          request,
        );
        requestForOverlay = request;
        const result =
          selectedAgent.kind === "worker"
            ? await sendWorkerMessage(agentId, apiRequest)
            : await sendMessage(agentId, apiRequest);
        resultForError = result;
        if (!result.accepted) {
          const message = result.error ?? "Message was not accepted";
          throw new Error(message);
        }
        applyLocalSendResult(sendTarget, request, result);
        dismissAsyncChoicesAfterSend(
          sendTarget,
          request.body,
          request.inputKind,
        );
        setSendError(null);
        setLiveSendPhases((current) => ({
          ...current,
          [agentId]: {
            phase: "working",
            clientUserMessageId: request.clientUserMessageId,
            body: request.body,
          },
        }));
        return result.outcome ?? (result.queued ? "queued" : "accepted");
      } catch (error) {
        applyLocalSendResult(
          sendTarget,
          requestForOverlay,
          resultForError,
          error instanceof Error ? error.message : "Send message failed",
          requestOutcomeFromError(error),
        );
        if (draftRecovery) {
          restoreSubmittedConversationDraftIfUntouched(draftRecovery);
        }
        setSendError(
          error instanceof Error ? error.message : "Send message failed",
        );
        throw error;
      } finally {
        settlePendingSend(
          pendingTargetKey,
          agentId,
          request.clientUserMessageId,
        );
        void refreshCoordinatorState();
      }
    })();

    const pending = pendingByMessageId ?? new Map();
    pending.set(request.clientUserMessageId, {
      clientUserMessageId: request.clientUserMessageId,
      body: request.body,
      dispatchMode: request.dispatchMode,
      appendToTurnId: request.appendToTurnId,
      inputKind: request.inputKind,
      imageIds: composerImageIds(request.inlineImages),
      promise,
    });
    pendingSendPromises.current.set(pendingTargetKey, pending);

    return promise;
  };

  const handleChangeAsyncChoiceAnswer = (
    questionId: string,
    answer: string,
  ) => {
    if (!activeConversationScope) {
      return;
    }
    updateAsyncChoiceState(activeConversationScope, questionId, {
      answer,
      touched: true,
    });
  };

  const handleDraftAsyncChoiceAnswer = (questionId: string, answer: string) => {
    if (!activeConversationScope) {
      return;
    }
    updateAsyncChoiceAnswerDraft(activeConversationScope, questionId, answer);
  };

  const handleRevertMessage = async (message: Message) => {
    const scope = activeConversationScope
      ? { ...activeConversationScope }
      : undefined;
    const owner = selectedAgent;
    const clientUserMessageId = message.clientUserMessageId;
    if (
      !scope ||
      selectedView !== "project" ||
      !activeProject ||
      activeProject.origin !== "live" ||
      !activeConversation ||
      activeConversation.origin !== "live" ||
      !owner ||
      owner.kind !== "owner" ||
      owner.origin !== "live" ||
      owner.status !== "Idle" ||
      owner.activeTurnId ||
      !owner.threadId ||
      !clientUserMessageId ||
      !message.turnId ||
      !message.itemId ||
      message.dispatchMode === "steer"
    ) {
      throw new Error("This Owner conversation cannot be reverted right now");
    }
    const ownerId = owner.id;
    const threadId = owner.threadId;
    const key = timelineScopeKey(scope);
    const verificationStartRevision =
      timelineHistoryRevisionByKeyRef.current.get(key) ?? 0;
    let response: RevertOwnerConversationResponse;
    try {
      response = await revertOwnerConversation(ownerId, {
        conversationId: scope.conversationId,
        threadId,
        clientUserMessageId,
      });
    } catch (error) {
      if (requestOutcomeFromError(error) === "uncertain") {
        const replacementRevision =
          timelineHistoryRevisionByKeyRef.current.get(key) ?? 0;
        const currentPage = timelinePagesRef.current[key]?.page;
        const alreadyVerified =
          replacementRevision > verificationStartRevision &&
          currentPage !== undefined &&
          currentPage.revision >= replacementRevision;
        if (!alreadyVerified) {
          updateRevertVerification(key, verificationStartRevision);
          if (activeTimelineKeyRef.current === key) {
            timelinePageLoaderRef.current?.(scope, 0);
          }
          void refreshCoordinatorState();
        }
      }
      throw error;
    }
    if (
      !response.accepted ||
      response.conversationId !== scope.conversationId ||
      response.threadId !== threadId ||
      response.clientUserMessageId !== clientUserMessageId
    ) {
      throw new Error(response.error ?? "Conversation revert was not accepted");
    }

    clearRevertedTimelineScope(scope, response.revision);
    const existing = conversationDraftsRef.current[scope.conversationId];
    conversationDraftsRef.current[scope.conversationId] = {
      draft: response.restoredInput,
      clientUserMessageId: createClientId("user-message"),
      dispatchMode: existing?.dispatchMode ?? "queue",
      ...(message.inlineImages?.length
        ? {
            inlineImageDrafts: message.inlineImages.map((image) => ({
              id: image.id,
              placeholder: image.placeholder,
            })),
          }
        : {}),
    };
    setConversationDraftRevision((revision) => revision + 1);
    if (activeTimelineKeyRef.current === key) {
      timelinePageLoaderRef.current?.(scope, 0);
    }
  };

  const handleSubmitAsyncChoice = async (
    question: AsyncChoiceQuestion,
    answer: string,
    dispatchMode: UserDispatchMode,
    inputKind: UserMessageInputKind,
  ) => {
    if (!activeConversationScope) {
      throw new Error("Conversation is no longer selected");
    }
    const outcome = await handleSendMessage({
      body: formatAsyncQuestionReply({
        questionItemId: question.id,
        question: question.title,
        answer,
      }),
      clientUserMessageId: createClientId("user-message"),
      dispatchMode,
      inputKind,
    });
    if (outcome !== "accepted" && outcome !== "queued") {
      throw new Error("Answer was not accepted");
    }
  };

  const selectedQueueTarget = () => {
    if (activeTemporarySession) {
      return {
        kind: "temporary-session" as const,
        id: activeTemporarySession.id,
      };
    }
    if (selectedAgent?.kind === "worker" && activeProject) {
      return {
        kind: "worker" as const,
        id: selectedAgent.id,
        projectId: activeProject.id,
      };
    }
    if (selectedAgent?.kind === "owner" && activeProject) {
      return {
        kind: "owner" as const,
        id: selectedAgent.id,
        projectId: activeProject.id,
      };
    }
    return undefined;
  };

  const handleRetryQueuedMessage = async (clientUserMessageId: string) => {
    const target = selectedQueueTarget();
    if (!target) {
      return;
    }
    try {
      await retryQueuedMessage(target, clientUserMessageId);
      setSendError(null);
      await refreshCoordinatorState();
    } catch (error) {
      setCoordinatorError(
        error instanceof Error ? error.message : "Retry queued message failed",
      );
      throw error;
    }
  };

  const handleRemoveQueuedMessage = async (clientUserMessageId: string) => {
    const target = selectedQueueTarget();
    if (!target) {
      return;
    }
    try {
      await removeQueuedMessage(target, clientUserMessageId);
      setSendError(null);
      await refreshCoordinatorState();
    } catch (error) {
      setCoordinatorError(
        error instanceof Error ? error.message : "Remove queued message failed",
      );
      throw error;
    }
  };

  const handleSteerQueuedMessages = async (
    target: SteerQueuedMessagesTarget,
    author?: SteerQueuedMessageAuthor,
  ): Promise<boolean> => {
    try {
      const results = author
        ? await steerQueuedMessages(target, author)
        : await steerQueuedMessages(target);
      const failure = results.find((result) => !result.accepted);
      const refreshError = await refreshCoordinatorState();
      if (refreshError) {
        setCoordinatorError(refreshError);
        return false;
      }
      if (failure) {
        setCoordinatorError(
          "Queue steer failed: " + (failure.error ?? "queued steer rejected"),
        );
        return false;
      }
      return true;
    } catch (error) {
      setCoordinatorError(
        "Queue steer failed: " +
          (error instanceof Error ? error.message : "request failed"),
      );
      return false;
    }
  };

  const handleInterruptAgent = async () => {
    if (activeTemporarySession) {
      try {
        await interruptTemporarySession(activeTemporarySession.id);
      } catch (error) {
        setCoordinatorError(
          error instanceof Error ? error.message : "Interrupt failed",
        );
      } finally {
        await refreshCoordinatorState();
      }
      return;
    }

    if (!activeProject || !selectedAgent) {
      return;
    }

    if (activeProject.origin !== "live") {
      if (!demoMode) {
        return;
      }

      dispatch({
        type: "interruptAgent",
        projectId: activeProject.id,
        agentId: selectedAgent.id,
      });
      return;
    }

    try {
      if (selectedAgent.kind === "worker") {
        await interruptWorker(selectedAgent.id);
      } else {
        await interruptOwner(selectedAgent.id);
      }
    } catch (error) {
      setCoordinatorError(
        error instanceof Error ? error.message : "Interrupt failed",
      );
    } finally {
      await refreshCoordinatorState();
    }
  };

  const handleUpdateOwnerModel = async (
    ownerId: string,
    model: string,
    effort: string,
  ) => {
    if (ownerModelPendingByOwnerId[ownerId]) {
      return;
    }

    setOwnerModelPendingByOwnerId((current) => ({
      ...current,
      [ownerId]: true,
    }));
    try {
      await updateOwnerModel(ownerId, {
        clientSetOwnerModelId: createClientId("owner-model"),
        model,
        effort,
      });
      await refreshCoordinatorState();
    } catch (error) {
      setCoordinatorError(
        error instanceof Error ? error.message : "Owner model update failed",
      );
      throw error;
    } finally {
      setOwnerModelPendingByOwnerId((current) => {
        const next = { ...current };
        delete next[ownerId];
        return next;
      });
    }
  };

  const handleRespondAction = async (
    actionId: string,
    request: Parameters<typeof respondAction>[1],
  ) => {
    let refreshAfterResponse = true;
    try {
      const result = await respondAction(actionId, request);
      refreshAfterResponse =
        !result.accepted || !coordinatorStreamUsableRef.current;
    } catch (error) {
      setCoordinatorError(
        error instanceof Error ? error.message : "Action response failed",
      );
      throw error;
    } finally {
      if (refreshAfterResponse) {
        await refreshCoordinatorState();
      }
    }
  };

  const handleDeleteOwner = async (request: DeleteOwnerRequest) => {
    if (!deleteOwnerId) {
      return;
    }

    setDeleteOwnerPending(true);
    try {
      const result = await deleteOwner(deleteOwnerId, request);
      setContextInspectorTarget(null);
      setCoordinatorState((current) =>
        current
          ? {
              ...current,
              activeProjectId: result.project.id,
              projects: current.projects.map((project) =>
                project.id === result.project.id ? result.project : project,
              ),
            }
          : current,
      );
      setDeleteOwnerId(null);
      await refreshCoordinatorState();
    } catch (error) {
      setCoordinatorError(
        error instanceof Error ? error.message : "Delete Owner failed",
      );
      throw error;
    } finally {
      setDeleteOwnerPending(false);
    }
  };

  const handleCloseWorker = async (request: CloseWorkerRequest) => {
    if (!closeWorkerId) {
      return;
    }
    setCloseWorkerPending(true);
    try {
      const result = await closeWorker(closeWorkerId, request);
      setContextInspectorTarget(null);
      setCoordinatorState((current) =>
        current
          ? {
              ...current,
              activeProjectId: result.project.id,
              projects: current.projects.map((project) =>
                project.id === result.project.id ? result.project : project,
              ),
            }
          : current,
      );
      setSelectedArtifact(null);
      setCloseWorkerId(null);
      void refreshProjectArtifacts(result.project.id);
      await refreshCoordinatorState();
    } catch (error) {
      setCoordinatorError(
        error instanceof Error ? error.message : "Close Worker failed",
      );
      throw error;
    } finally {
      setCloseWorkerPending(false);
    }
  };

  const handleDevelopmentStageChange = async (
    developmentStage: ProjectDevelopmentStage | null,
  ) => {
    if (!activeProject || activeProject.origin !== "live") {
      return;
    }
    const projectId = activeProject.id;
    setDevelopmentStagePendingByProjectId((current) => ({
      ...current,
      [projectId]: true,
    }));
    setDevelopmentStageErrorByProjectId((current) => {
      const next = { ...current };
      delete next[projectId];
      return next;
    });
    try {
      await updateProjectDevelopmentStage(projectId, developmentStage);
    } catch (error) {
      setDevelopmentStageErrorByProjectId((current) => ({
        ...current,
        [projectId]:
          error instanceof Error
            ? error.message
            : "Development stage update failed",
      }));
    } finally {
      setDevelopmentStagePendingByProjectId((current) => ({
        ...current,
        [projectId]: false,
      }));
    }
  };

  const handleDefaultBranchChange = async (defaultBranch: string) => {
    if (!activeProject || activeProject.origin !== "live") {
      return;
    }
    const projectId = activeProject.id;
    setDefaultBranchPendingByProjectId((current) => ({
      ...current,
      [projectId]: true,
    }));
    setDefaultBranchErrorByProjectId((current) => {
      const next = { ...current };
      delete next[projectId];
      return next;
    });
    try {
      await updateProjectDefaultBranch(projectId, defaultBranch);
      await refreshCoordinatorState();
    } catch (error) {
      setDefaultBranchErrorByProjectId((current) => ({
        ...current,
        [projectId]:
          error instanceof Error
            ? error.message
            : "Default branch update failed",
      }));
      await refreshCoordinatorState();
    } finally {
      setDefaultBranchPendingByProjectId((current) => ({
        ...current,
        [projectId]: false,
      }));
    }
  };

  const handleCompactAgent = async (agentId: string) => {
    const targetAgent = projects
      .flatMap((project) => project.agents)
      .find((agent) => agent.id === agentId);
    if (
      !targetAgent ||
      targetAgent.origin !== "live" ||
      (targetAgent.kind !== "owner" && targetAgent.kind !== "worker")
    ) {
      return;
    }

    if (compactPendingByAgentId[agentId]) {
      return;
    }

    setCompactPendingByAgentId((current) => ({ ...current, [agentId]: true }));
    const request = {
      clientCompactionId: createClientId(
        targetAgent.kind === "worker" ? "worker-compact" : "owner-compact",
      ),
    };
    const compact =
      targetAgent.kind === "worker"
        ? compactWorker(agentId, request)
        : compactOwner(agentId, request);
    void compact
      .then(() => refreshCoordinatorState())
      .catch((error: unknown) => {
        setCoordinatorError(
          error instanceof Error ? error.message : "Context compaction failed",
        );
      })
      .finally(() => {
        setCompactPendingByAgentId((current) => {
          const next = { ...current };
          delete next[agentId];
          return next;
        });
      });
  };

  const deleteTargetProject = deleteOwnerId
    ? projects.find((project) =>
        project.agents.some((agent) => agent.id === deleteOwnerId),
      )
    : undefined;
  const deleteTargetOwner = deleteTargetProject?.agents.find(
    (agent) => agent.id === deleteOwnerId,
  );
  const closeWorkerTargetProject = closeWorkerId
    ? projects.find((project) =>
        project.agents.some((agent) => agent.id === closeWorkerId),
      )
    : undefined;
  const closeWorkerTarget = closeWorkerTargetProject?.agents.find(
    (agent) => agent.id === closeWorkerId && agent.kind === "worker",
  );
  const compactTargetProject = compactConfirmAgentId
    ? projects.find((project) =>
        project.agents.some((agent) => agent.id === compactConfirmAgentId),
      )
    : undefined;
  const compactTargetAgent = compactTargetProject?.agents.find(
    (agent) => agent.id === compactConfirmAgentId,
  );
  const closeProjectTarget = closeProjectTargetId
    ? allProjects.find((project) => project.id === closeProjectTargetId)
    : undefined;

  const runtimeBadgeTone = bannerTone(runtime, coordinatorError);
  const runtimeLabel = liveBannerLabel(runtime, coordinatorError);
  const activeTabId = selectedTerminalSessionId
    ? `terminal:${selectedTerminalSessionId}`
    : selectedView === "diff-review" ||
        (selectedView === "settings" &&
          settingsReturnState.current?.view === "diff-review")
      ? "diff-review"
      : selectedView === "temporary" ||
          (selectedView === "settings" &&
            settingsReturnState.current?.view === "temporary")
        ? (selectedTemporarySessionId ?? "")
        : selectedProjectId;
  const targetCompactionPending =
    selectedView === "temporary"
      ? activeTemporarySession?.pendingCompaction === true
      : selectedAgent?.pendingCompaction === true;
  const hasSidebar = selectedView === "project" && Boolean(activeProject);
  const hasMemoryPreview = Boolean(
    selectedView === "project" && previewDocument,
  );
  const hasResourcePreview = Boolean(
    selectedView === "project" &&
    selectedResource &&
    selectedResource.projectId === activeProject?.id,
  );
  const artifactTreeData = activeProject
    ? (artifactDataByProjectId[activeProject.id] ?? {
        active: [],
        archived: [],
        loading: false,
      })
    : { active: [], archived: [], loading: false };
  const selectedArtifactCacheKey = selectedArtifact
    ? selectedArtifact.projectId +
      "\u0000" +
      selectedArtifact.ownerId +
      "\u0000" +
      selectedArtifact.reference
    : undefined;
  const selectedArtifactContent = selectedArtifactCacheKey
    ? artifactContentCache[selectedArtifactCacheKey]
    : undefined;
  const hasArtifactPreview = Boolean(
    selectedView === "project" &&
    selectedArtifact &&
    selectedArtifact.projectId === activeProject?.id,
  );
  const ownerSettingsTarget =
    contextInspectorTarget?.kind === "owner" &&
    contextInspectorTarget.view === "settings"
      ? contextInspectorTarget
      : undefined;
  const ownerSettingsProject =
    ownerSettingsTarget?.projectId === activeProject?.id
      ? activeProject
      : undefined;
  const ownerSettingsAgent = ownerSettingsProject?.agents.find(
    (candidate) =>
      candidate.id === ownerSettingsTarget?.id && candidate.kind === "owner",
  );
  const ownerSettingsConversation = ownerSettingsProject?.conversations.find(
    (conversation) => conversation.id === ownerSettingsAgent?.conversationId,
  );
  const ownerSettingsHasBlockingAction =
    ownerSettingsConversation !== undefined &&
    timelineItemsForConversation(ownerSettingsConversation).some(
      (item) =>
        item.kind === "action" &&
        (item.status === "pending" || item.status === "responding"),
    );
  const canChangeOwnerSettings = Boolean(
    ownerSettingsProject?.origin === "live" &&
    ownerSettingsAgent?.origin === "live" &&
    (ownerSettingsAgent.status === "Idle" ||
      ownerSettingsAgent.status === "Interrupted") &&
    !ownerSettingsAgent.activeTurnId &&
    !ownerSettingsHasBlockingAction &&
    !ownerSettingsAgent.pendingCompaction &&
    !compactPendingByAgentId[ownerSettingsAgent.id] &&
    !ownerModelPendingByOwnerId[ownerSettingsAgent.id] &&
    !pendingProjectCloses[ownerSettingsProject.id] &&
    liveModelCatalog?.status === "ready",
  );
  const hasContextInspector = Boolean(contextInspectorTarget);
  const effectiveDesktopPanelMaxWidth = Math.min(
    640,
    Math.max(180, Math.min(640, viewportSize.width * 0.5)),
    Math.max(180, viewportSize.width - (hasSidebar ? 320 : 0) - 280),
  );
  const effectiveDesktopPanelWidth = Math.min(
    desktopPanelWidth,
    effectiveDesktopPanelMaxWidth,
  );
  const effectiveDesktopPanelMinWidth = Math.min(
    260,
    effectiveDesktopPanelMaxWidth,
  );
  const workspaceStyle = {
    "--panel-width": `${effectiveDesktopPanelWidth}px`,
    "--panel-min-width": `${effectiveDesktopPanelMinWidth}px`,
  } as CSSProperties;

  return (
    <div className="app-shell">
      {runtime.status !== "ready" || coordinatorError ? (
        <div className="demo-banner">
          <span className="demo-banner__label">Coordinator</span>
          <Badge label={runtime.status} tone={runtimeBadgeTone} />
          <span className="demo-banner__text">{runtimeLabel}</span>
          {runtime.status === "recovery-failed" &&
          runtime.repair?.kind === "worker-initial-message-conflict" ? (
            <button
              type="button"
              className="command-button"
              disabled={repairingRecovery}
              onClick={() => void handleRepairRecovery()}
            >
              {repairingRecovery ? "Repairing…" : "Repair"}
            </button>
          ) : null}
        </div>
      ) : null}

      <ProjectTabs
        projects={projects}
        temporarySessions={openTemporarySessions}
        activeTabId={activeTabId}
        diffReviewOpen={diffReviewTarget !== null}
        diffReviewLabel={
          diffReviewOwner?.worktreeOrigin === "source"
            ? "Changes"
            : "Diff Review"
        }
        onSelectDiffReview={selectDiffReview}
        onCloseDiffReview={closeDiffReview}
        onSelectProject={selectProject}
        onCloseProject={handleRequestCloseProject}
        pendingProjectIds={pendingProjectCloses}
        onOpenSettings={selectSettings}
        onOpenRepository={() => setRepositoryDialogOpen(true)}
        onSelectTemporarySession={selectTemporarySession}
        onCloseTemporarySession={(sessionId) => {
          void handleCloseTemporarySession(sessionId);
        }}
        terminals={terminalTabs}
        onSelectTerminal={selectTerminalTab}
        onCloseTerminal={(sessionId) => {
          void handleCloseTerminal(sessionId);
        }}
        onOpenTemporarySession={() => setTemporarySessionDialogOpen(true)}
        onOpenResumeTemporarySession={() =>
          setResumeTemporarySessionDialogOpen(true)
        }
        onOpenNewTerminal={() => {
          void handleOpenNewTerminal();
        }}
      />

      {terminalError ? (
        <div className="terminal-error" role="alert">
          {terminalError}
        </div>
      ) : null}

      <WorkerAttentionNotice
        projects={projects}
        onSelectWorker={selectWorkerConversation}
      />

      <div
        className="workspace"
        style={workspaceStyle}
        data-mobile-screen={mobileScreen}
        data-viewport-mode={mobileViewport ? "mobile" : "desktop"}
        data-selected-view={
          selectedTerminalSessionId ? "terminal" : selectedView
        }
        data-has-sidebar={hasSidebar}
        data-has-memory-preview={hasMemoryPreview}
        data-has-resource-preview={hasResourcePreview}
        data-has-artifact-preview={hasArtifactPreview}
        data-has-context-inspector={hasContextInspector}
      >
        {mobileViewport &&
        mobileScreen === "content" &&
        selectedView === "project" &&
        hasSidebar ? (
          <button
            type="button"
            className="mobile-navigation-edge-control"
            aria-label="Open project navigation"
            title="Open project navigation"
            onClick={() => setMobileScreen("navigation")}
          >
            <PanelLeftOpen size={18} />
          </button>
        ) : null}
        {selectedView === "project" && activeProject ? (
          <Sidebar
            project={activeProject}
            promptCatalog={promptCatalogState.snapshot}
            previewDocumentId={
              activeProject.origin === "live"
                ? (memoryPreviewDocumentId ?? undefined)
                : undefined
            }
            selectedResourcePath={
              selectedResource?.projectId === activeProject.id &&
              selectedResource.mode !== "mermaid"
                ? selectedResource.resource.path
                : undefined
            }
            onSelectResource={(resource) =>
              selectProjectResource(activeProject.id, resource)
            }
            onToggleFolder={(folderId) =>
              toggleFolder(activeProject.id, folderId)
            }
            onSelectDocument={(documentId) =>
              selectMemoryDocument(activeProject.id, documentId)
            }
            onSelectConversation={(conversationId) => {
              setSelectedArtifact(null);
              setSelectedResource(null);
              setLocalSelection(activeProject.id, {
                kind: "conversation",
                conversationId,
              });
            }}
            onOpenAddOwner={() => setOwnerDialogOpen(true)}
            artifacts={artifactTreeData.active}
            archivedArtifacts={artifactTreeData.archived}
            artifactLoading={artifactTreeData.loading}
            artifactError={artifactTreeData.error}
            selectedArtifactKey={
              selectedArtifact
                ? selectedArtifact.ownerId +
                  "\u0000" +
                  selectedArtifact.reference
                : undefined
            }
            onSelectArtifact={(artifact) =>
              selectArtifact(activeProject.id, artifact)
            }
            developmentStagePending={
              developmentStagePendingByProjectId[activeProject.id] === true
            }
            developmentStageError={
              developmentStageErrorByProjectId[activeProject.id]
            }
            onDevelopmentStageChange={handleDevelopmentStageChange}
            defaultBranchPending={
              defaultBranchPendingByProjectId[activeProject.id] === true
            }
            defaultBranchError={defaultBranchErrorByProjectId[activeProject.id]}
            onDefaultBranchChange={handleDefaultBranchChange}
            projectClosePending={
              pendingProjectCloses[activeProject.id] === true
            }
          />
        ) : null}

        {diffReviewTarget ? (
          <div
            className="owner-diff-review-host"
            hidden={selectedView !== "diff-review"}
          >
            <OwnerDiffReviewPanel
              key={
                diffReviewTarget.projectId +
                ":" +
                diffReviewTarget.ownerId +
                ":" +
                diffReviewTarget.requestId
              }
              target={diffReviewTarget}
              project={diffReviewProject}
              agent={diffReviewOwner}
              onProjectRefresh={async () => {
                await refreshCoordinatorState();
              }}
            />
          </div>
        ) : null}

        {selectedView === "diff-review" ? null : selectedView === "settings" ? (
          <SystemSettingsPane
            appearancePreference={appearancePreference}
            onAppearanceChange={handleAppearanceChange}
            notificationPermission={notificationPermission}
            onEnableNotifications={() => {
              void handleEnableNotifications();
            }}
            runtimeBadgeTone={runtimeBadgeTone}
            runtimeLabel={
              runtime.status === "ready" && !coordinatorError
                ? undefined
                : runtimeLabel
            }
            status={systemSettingsState.status}
            snapshot={systemSettingsState.snapshot}
            error={systemSettingsState.error}
            lastRefreshedAt={systemSettingsState.lastRefreshedAt}
            showBackButton={mobileScreen === "content"}
            onBack={() => setMobileScreen("navigation")}
            onClose={closeSettings}
            onRefresh={() => {
              void refreshSystemSettings();
              void refreshPromptCatalog();
              void refreshWorkerPresetCatalog();
            }}
            promptCatalogState={promptCatalogState}
            onSavePrompt={handleSavePrompt}
            workerPresetCatalogState={workerPresetCatalogState}
            onCreateWorkerPreset={handleCreateWorkerPreset}
            onConfirmWorkerPresetDraft={handleConfirmWorkerPresetDraft}
            onUpdateWorkerPreset={handleUpdateWorkerPreset}
            onDeleteWorkerPreset={handleDeleteWorkerPreset}
            onResetWorkerPreset={handleResetWorkerPreset}
            onSaveApprovalRules={handleSaveApprovalRules}
            onUpdateAutomaticCommandApproval={
              handleUpdateAutomaticCommandApproval
            }
          />
        ) : (
          <ContentPane
            project={selectedView === "project" ? activeProject : undefined}
            temporarySession={
              selectedView === "temporary" ? activeTemporarySession : undefined
            }
            document={
              selectedView === "project" && activeProject?.origin !== "live"
                ? selectedDocument
                : undefined
            }
            documentLoading={
              selectedDocumentCacheKey !== undefined &&
              memoryDocumentLoadingKey === selectedDocumentCacheKey
            }
            conversation={activeConversation}
            timelinePage={activeTimelinePage}
            modelCatalog={liveModelCatalog}
            onRequestTimelinePage={requestActiveTimelinePage}
            onOpenImageReference={
              selectedView === "project" ? openProjectImageReference : undefined
            }
            onOpenDocumentReference={
              selectedView === "project" ? openProjectTextReference : undefined
            }
            onOpenMermaidDiagram={
              selectedView === "project" ? openMermaidDiagram : undefined
            }
            homeDirectory={coordinatorState?.homeDirectory}
            worktreePath={
              selectedView === "project"
                ? selectedConversationWorktreePath
                : undefined
            }
            asyncChoiceStates={activeAsyncChoiceStates}
            onChangeAsyncChoiceAnswer={handleChangeAsyncChoiceAnswer}
            onDraftAsyncChoiceAnswer={handleDraftAsyncChoiceAnswer}
            onSubmitAsyncChoice={handleSubmitAsyncChoice}
            onRevertMessage={handleRevertMessage}
            revertVerificationPending={
              activeConversationScope
                ? revertVerificationByScope[
                    timelineScopeKey(activeConversationScope)
                  ] !== undefined
                : false
            }
            draftState={activeDraftState}
            onDraftChange={updateActiveDraft}
            onClearDraftIfCurrent={clearActiveDraftIfCurrent}
            agent={selectedView === "project" ? selectedAgent : undefined}
            liveSendPhase={
              selectedView === "temporary" && activeTemporarySession
                ? liveSendPhases[activeTemporarySession.id]
                : selectedAgent
                  ? liveSendPhases[selectedAgent.id]
                  : undefined
            }
            showBackButton={
              mobileScreen === "content" &&
              (!mobileViewport || selectedView !== "project")
            }
            onBack={() => setMobileScreen("navigation")}
            onOpenRepository={() => setRepositoryDialogOpen(true)}
            onOpenAddOwner={() => setOwnerDialogOpen(true)}
            onOpenOwnerSettings={() => {
              if (selectedAgent?.kind === "owner" && activeProject) {
                setMemoryPreviewDocumentId(null);
                setSelectedArtifact(null);
                setSelectedResource(null);
                setContextInspectorTarget({
                  kind: "owner",
                  id: selectedAgent.id,
                  projectId: activeProject.id,
                  threadId: selectedAgent.threadId ?? "",
                  view: "settings",
                });
              }
            }}
            onOpenDeleteOwner={() => {
              if (
                selectedAgent?.kind === "owner" &&
                selectedAgent.origin === "live"
              ) {
                setDeleteOwnerId(selectedAgent.id);
                return;
              }
              if (
                selectedAgent?.kind === "worker" &&
                selectedAgent.origin === "live"
              ) {
                setCloseWorkerId(selectedAgent.id);
              }
            }}
            deleteOwnerPending={deleteOwnerPending || closeWorkerPending}
            projectClosePending={
              selectedView === "project" && activeProject
                ? pendingProjectCloses[activeProject.id] === true
                : false
            }
            onCompactAgent={() => {
              if (
                selectedAgent?.origin === "live" &&
                (selectedAgent.kind === "owner" ||
                  selectedAgent.kind === "worker")
              ) {
                setCompactConfirmAgentId(selectedAgent.id);
              }
            }}
            compactPending={
              targetCompactionPending ||
              (selectedAgent
                ? compactPendingByAgentId[selectedAgent.id] === true
                : false)
            }
            ownerModelPending={
              selectedAgent
                ? ownerModelPendingByOwnerId[selectedAgent.id]
                : false
            }
            onSendMessage={handleSendMessage}
            onInterruptAgent={() => {
              void handleInterruptAgent();
            }}
            onRespondAction={handleRespondAction}
            onSelectConversation={(conversationId) => {
              if (activeProject) {
                setLocalSelection(activeProject.id, {
                  kind: "conversation",
                  conversationId,
                });
              }
            }}
            onRetryQueuedMessage={handleRetryQueuedMessage}
            onRemoveQueuedMessage={handleRemoveQueuedMessage}
            onSteerQueuedMessages={handleSteerQueuedMessages}
            onInspectContext={() => {
              if (selectedView === "temporary" && activeTemporarySession) {
                setMemoryPreviewDocumentId(null);
                setSelectedArtifact(null);
                setContextInspectorTarget({
                  kind: "temporary-session",
                  id: activeTemporarySession.id,
                  threadId: activeTemporarySession.threadId,
                });
              } else if (selectedAgent?.kind === "owner" && activeProject) {
                setMemoryPreviewDocumentId(null);
                setSelectedArtifact(null);
                setSelectedResource(null);
                setContextInspectorTarget({
                  kind: "owner",
                  id: selectedAgent.id,
                  projectId: activeProject.id,
                  threadId: selectedAgent.threadId ?? "",
                  view: "context",
                });
              } else if (selectedAgent?.kind === "worker" && activeProject) {
                setMemoryPreviewDocumentId(null);
                setSelectedArtifact(null);
                setSelectedResource(null);
                setContextInspectorTarget({
                  kind: "worker",
                  id: selectedAgent.id,
                  projectId: activeProject.id,
                  threadId: selectedAgent.threadId ?? "",
                });
              }
            }}
          />
        )}

        {hasArtifactPreview && selectedArtifact ? (
          <ArtifactPreview
            artifact={selectedArtifact.metadata}
            markdown={selectedArtifactContent?.markdown}
            onOpenImageReference={openProjectImageReference}
            loading={
              selectedArtifactCacheKey !== undefined &&
              artifactContentLoadingKey === selectedArtifactCacheKey
            }
            error={
              selectedArtifactCacheKey
                ? artifactContentError[selectedArtifactCacheKey]
                : undefined
            }
            onClose={() => setSelectedArtifact(null)}
            viewportMode={mobileViewport ? "mobile" : "desktop"}
            desktopWidth={effectiveDesktopPanelWidth}
            desktopMinWidth={effectiveDesktopPanelMinWidth}
            desktopMaxWidth={effectiveDesktopPanelMaxWidth}
            onDesktopWidthChange={setDesktopPanelWidth}
            mobileHeight={mobilePanelHeight}
            onMobileHeightChange={setMobilePanelHeight}
            onRetry={() => {
              if (!selectedArtifactCacheKey) return;
              setArtifactContentCache((current) => {
                const next = { ...current };
                delete next[selectedArtifactCacheKey];
                return next;
              });
            }}
          />
        ) : hasMemoryPreview && previewDocument && previewDocumentCacheKey ? (
          <MemoryPreview
            memoryDocument={previewDocument}
            documentPath={previewDocument.path ?? previewDocument.name}
            loading={memoryDocumentLoadingKey === previewDocumentCacheKey}
            onClose={() => setMemoryPreviewDocumentId(null)}
            viewportMode={mobileViewport ? "mobile" : "desktop"}
            desktopWidth={effectiveDesktopPanelWidth}
            desktopMinWidth={effectiveDesktopPanelMinWidth}
            desktopMaxWidth={effectiveDesktopPanelMaxWidth}
            onDesktopWidthChange={setDesktopPanelWidth}
            mobileHeight={mobilePanelHeight}
            onMobileHeightChange={setMobilePanelHeight}
          />
        ) : hasResourcePreview && selectedResource ? (
          <ProjectResourcePreview
            key={selectedResourceCacheKey}
            resource={selectedResource.resource}
            blob={selectedResourceContent?.blob}
            modifiedAt={selectedResourceContent?.modifiedAt}
            confirmation={selectedResourceContent?.confirmation}
            error={selectedResourceContent?.error}
            loading={resourceContentLoadingKey === selectedResourceCacheKey}
            lineTarget={selectedResource.lineTarget}
            mermaidSource={selectedResource.mermaidSource}
            onConfirmLoad={(sizeBytes) => {
              if (!selectedResourceCacheKey) return;
              setResourceContentCache((current) => {
                const next = { ...current };
                delete next[selectedResourceCacheKey];
                return next;
              });
              setSelectedResource((current) =>
                current
                  ? { ...current, confirmedSizeBytes: sizeBytes }
                  : current,
              );
            }}
            onClose={() => setSelectedResource(null)}
            onRetry={() => {
              if (!selectedResourceCacheKey) return;
              setResourceContentCache((current) => {
                const next = { ...current };
                delete next[selectedResourceCacheKey];
                return next;
              });
              setSelectedResource((current) =>
                current ? { ...current } : current,
              );
            }}
            viewportMode={mobileViewport ? "mobile" : "desktop"}
            desktopWidth={effectiveDesktopPanelWidth}
            desktopMinWidth={effectiveDesktopPanelMinWidth}
            desktopMaxWidth={effectiveDesktopPanelMaxWidth}
            onDesktopWidthChange={setDesktopPanelWidth}
            mobileHeight={mobilePanelHeight}
            onMobileHeightChange={setMobilePanelHeight}
          />
        ) : null}
        {contextInspectorTarget ? (
          <ContextInspector
            key={
              contextInspectorTarget.kind +
              ":" +
              contextInspectorTarget.id +
              ":" +
              contextInspectorTarget.threadId +
              ":" +
              (contextInspectorTarget.view ?? "context")
            }
            target={contextInspectorTarget}
            homeDirectory={coordinatorState?.homeDirectory}
            project={
              contextInspectorTarget.projectId === activeProject?.id
                ? activeProject
                : undefined
            }
            agent={
              contextInspectorTarget.projectId === activeProject?.id
                ? activeProject?.agents.find(
                    (candidate) => candidate.id === contextInspectorTarget.id,
                  )
                : undefined
            }
            modelCatalog={liveModelCatalog}
            canChangeOwnerModel={canChangeOwnerSettings}
            ownerModelPending={
              ownerSettingsAgent
                ? ownerModelPendingByOwnerId[ownerSettingsAgent.id]
                : false
            }
            onChangeOwnerModel={(model, effort) => {
              if (
                ownerSettingsAgent?.kind === "owner" &&
                ownerSettingsAgent.origin === "live"
              ) {
                return handleUpdateOwnerModel(
                  ownerSettingsAgent.id,
                  model,
                  effort,
                );
              }
            }}
            onClose={() => setContextInspectorTarget(null)}
            onOpenDiffReview={openDiffReview}
            onOpenDocumentReference={openProjectTextReference}
            onSyncSourceToOwner={handleSyncSourceToOwner}
            viewportMode={mobileViewport ? "mobile" : "desktop"}
            desktopWidth={effectiveDesktopPanelWidth}
            desktopMinWidth={effectiveDesktopPanelMinWidth}
            desktopMaxWidth={effectiveDesktopPanelMaxWidth}
            onDesktopWidthChange={setDesktopPanelWidth}
            mobileHeight={mobilePanelHeight}
            onMobileHeightChange={setMobilePanelHeight}
            onPreviewMemory={(documentId) => {
              if (activeProject) {
                setContextInspectorTarget(null);
                setSelectedArtifact(null);
                setSelectedResource(null);
                setMemoryPreviewDocumentId(documentId);
              }
            }}
          />
        ) : null}
        <TerminalWorkspace
          tabs={terminalTabs}
          activeSessionId={selectedTerminalSessionId}
          onTransportReady={registerTerminalTransport}
          onTransportDisposed={unregisterTerminalTransport}
          onUnavailable={handleTerminalUnavailable}
        />
      </div>

      <OpenRepositoryDialog
        open={isRepositoryDialogOpen}
        existingProjectNames={allProjects.map((project) => project.name)}
        homeDirectory={coordinatorState?.homeDirectory}
        onClose={() => setRepositoryDialogOpen(false)}
        onInspectRepository={handleInspectRepository}
        onImportProject={handleImportProject}
      />

      <AddOwnerDialog
        open={isOwnerDialogOpen}
        liveMode={activeProject?.origin === "live"}
        project={activeProject}
        homeDirectory={coordinatorState?.homeDirectory}
        modelCatalog={liveModelCatalog}
        promptCatalog={promptCatalogState.snapshot}
        onClose={() => setOwnerDialogOpen(false)}
        onAddOwner={(values) => handleAddOwner(values)}
      />

      {closeProjectTarget && closeProjectTarget.origin === "live" ? (
        <CloseProjectDialog
          open={Boolean(closeProjectTargetId)}
          project={closeProjectTarget}
          onClose={() => setCloseProjectTargetId(null)}
          onConfirm={() => handleCloseProject(closeProjectTarget.id)}
        />
      ) : null}

      <TemporarySessionDialog
        open={isTemporarySessionDialogOpen}
        modelCatalog={liveModelCatalog}
        promptCatalog={promptCatalogState.snapshot}
        onClose={() => setTemporarySessionDialogOpen(false)}
        onCreate={handleCreateTemporarySession}
      />

      <ResumeTemporarySessionDialog
        open={isResumeTemporarySessionDialogOpen}
        sessions={resumableTemporarySessions}
        onClose={() => setResumeTemporarySessionDialogOpen(false)}
        onResume={handleResumeTemporarySession}
      />

      {compactTargetAgent ? (
        <CompactContextDialog
          open={Boolean(compactConfirmAgentId)}
          agent={compactTargetAgent}
          onClose={() => setCompactConfirmAgentId(null)}
          onConfirm={() =>
            compactConfirmAgentId
              ? handleCompactAgent(compactConfirmAgentId)
              : Promise.resolve()
          }
        />
      ) : null}

      {deleteTargetProject && deleteTargetOwner ? (
        <DeleteOwnerDialog
          open={Boolean(deleteOwnerId)}
          project={deleteTargetProject}
          owner={deleteTargetOwner}
          onClose={() => setDeleteOwnerId(null)}
          onDelete={handleDeleteOwner}
          onLoadWorktreeStatus={fetchOwnerDeletionWorktreeStatus}
        />
      ) : null}
      {closeWorkerTargetProject && closeWorkerTarget ? (
        <CloseWorkerDialog
          open={Boolean(closeWorkerId)}
          project={closeWorkerTargetProject}
          worker={closeWorkerTarget}
          onClose={() => setCloseWorkerId(null)}
          onCloseWorker={handleCloseWorker}
        />
      ) : null}
    </div>
  );
}

export default App;
