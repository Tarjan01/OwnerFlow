import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import type { CoordinatorStreamHandlers } from "./coordinator";
import * as coordinator from "./coordinator";
import mermaid from "mermaid";
import { selectTimelinePage } from "@ownerflow/shared";
import { missingApprovals } from "./approvalTimeline";
import { APPEARANCE_STORAGE_KEY } from "./appearance";
import type {
  ActivityItem,
  Agent,
  ArtifactDocumentMetadata,
  Conversation,
  ConversationTimelinePage,
  CoordinatorEvent,
  GitCheckoutStatus,
  Message,
  Project,
  PromptCatalogEntry,
  RepositoryInspectionResponse,
  StateEnvelope,
  SystemSettingsSnapshot,
  TemporarySession,
  TimelineActionItem,
  TimelineItem,
  Worker,
  PromptCatalogSnapshot,
} from "./domain";
import { getPresetCatalog } from "./agentCatalog";
import App from "./App";

const originalViewportSize = {
  width: window.innerWidth,
  height: window.innerHeight,
};

const messageCardRenderCount = vi.hoisted(() => ({ count: 0 }));
const timelineListRenderCount = vi.hoisted(() => ({ count: 0 }));
let systemPrefersDark = false;
const systemAppearanceListeners = new Set<
  (event: MediaQueryListEvent) => void
>();

function mockSystemAppearance() {
  systemPrefersDark = false;
  systemAppearanceListeners.clear();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn((media: string) => ({
      media,
      get matches() {
        return systemPrefersDark;
      },
      onchange: null,
      addEventListener: (
        _type: string,
        listener: (event: MediaQueryListEvent) => void,
      ) => {
        systemAppearanceListeners.add(listener);
      },
      removeEventListener: (
        _type: string,
        listener: (event: MediaQueryListEvent) => void,
      ) => {
        systemAppearanceListeners.delete(listener);
      },
      dispatchEvent: vi.fn(() => true),
    })),
  });
}

function setSystemAppearance(prefersDark: boolean) {
  systemPrefersDark = prefersDark;
  for (const listener of systemAppearanceListeners) {
    listener({ matches: prefersDark } as MediaQueryListEvent);
  }
}

afterEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: originalViewportSize.width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: originalViewportSize.height,
  });
});

vi.mock("./coordinator", () => ({
  compactOwner: vi.fn(),
  compactWorker: vi.fn(),
  conversationMessageImageUrl: vi.fn(
    (conversationId: string, imageId: string) =>
      "/api/conversations/" +
      encodeURIComponent(conversationId) +
      "/images/" +
      encodeURIComponent(imageId),
  ),
  createOwner: vi.fn(),
  closeProject: vi.fn(),
  closeTemporarySession: vi.fn(),
  closeTerminalSession: vi.fn(),
  deleteOwner: vi.fn(),
  createTemporarySession: vi.fn(),
  createTerminalSession: vi.fn(),
  fetchCoordinatorState: vi.fn(),
  fetchConversationTimeline: vi.fn(),
  fetchOwnerDeletionWorktreeStatus: vi.fn(),
  fetchOwnerTodos: vi.fn(),
  updateOwnerTodo: vi.fn(),
  fetchOwnerCheckoutChanges: vi.fn(),
  repairCoordinatorRecovery: vi.fn(),
  fetchCoordinatorSettings: vi.fn(),
  fetchPromptCatalog: vi.fn(),
  fetchWorkerPresetCatalog: vi.fn(),
  createWorkerPresetRecord: vi.fn(),
  updateWorkerPresetRecord: vi.fn(),
  deleteWorkerPresetRecord: vi.fn(),
  resetWorkerPresetRecord: vi.fn(),
  fetchDiagnostics: vi.fn(),
  fetchOwnerContext: vi.fn(),
  fetchOwnerContextHistory: vi.fn(),
  fetchWorkerContext: vi.fn(),
  fetchWorkerContextHistory: vi.fn(),
  fetchProjectArtifacts: vi.fn(),
  fetchProjectResourceListing: vi.fn(),
  fetchProjectResourceContent: vi.fn(),
  fetchProjectTextReferenceContent: vi.fn(),
  fetchProjectGitBranches: vi.fn(),
  updateProjectDefaultBranch: vi.fn(),
  fetchOwnerDiffPreview: vi.fn(),
  mergeOwnerToDefaultBranch: vi.fn(),
  updateProjectDevelopmentStage: vi.fn(),
  uploadConversationMessageImage: vi.fn(),
  updateAutomaticCommandApproval: vi.fn(),
  reportWorkerApprovalRender: vi.fn(),
  fetchArtifact: vi.fn(),
  fetchProjectMemoryDocument: vi.fn(),
  fetchTemporarySessionContext: vi.fn(),
  fetchTemporarySessionContextHistory: vi.fn(),
  importProject: vi.fn(),
  inspectRepository: vi.fn(),
  interruptOwner: vi.fn(),
  interruptWorker: vi.fn(),
  interruptTemporarySession: vi.fn(),
  openCoordinatorEventStream: vi.fn(),
  respondAction: vi.fn(),
  removeQueuedMessage: vi.fn(),
  retryQueuedMessage: vi.fn(),
  revertOwnerConversation: vi.fn(),
  sendMessage: vi.fn(),
  sendWorkerMessage: vi.fn(),
  sendTemporarySessionMessage: vi.fn(),
  steerQueuedMessages: vi.fn(),
  resumeTemporarySession: vi.fn(),
  updateOwnerModel: vi.fn(),
  updatePrompt: vi.fn(),
}));

vi.mock("./components/terminal/TerminalWorkspace", () => ({
  TerminalWorkspace: ({
    tabs,
    activeSessionId,
  }: {
    tabs: Array<{ sessionId: string; title: string }>;
    activeSessionId: string | null;
  }) => (
    <div data-testid="terminal-workspace" data-active={activeSessionId ?? ""}>
      {tabs.map((tab) => (
        <span key={tab.sessionId}>{tab.title}</span>
      ))}
    </div>
  ),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg aria-hidden="true"></svg>' })),
  },
}));

vi.mock(
  "./components/conversation/timeline/TimelineList",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("./components/conversation/timeline/TimelineList")
      >();
    const { createElement } = await import("react");
    return {
      ...actual,
      TimelineList: (props: Parameters<typeof actual.TimelineList>[0]) => {
        timelineListRenderCount.count += 1;
        return createElement(actual.TimelineList, props);
      },
    };
  },
);

vi.mock(
  "./components/conversation/timeline/MessageCard",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("./components/conversation/timeline/MessageCard")
      >();
    const { createElement } = await import("react");
    return {
      ...actual,
      MessageCard: (props: Parameters<typeof actual.MessageCard>[0]) => {
        messageCardRenderCount.count += 1;
        return createElement(actual.MessageCard, props);
      },
    };
  },
);

const fetchCoordinatorStateMock = vi.mocked(coordinator.fetchCoordinatorState);
const fetchConversationTimelineMock = vi.mocked(
  coordinator.fetchConversationTimeline,
);
const fetchCoordinatorSettingsMock = vi.mocked(
  coordinator.fetchCoordinatorSettings,
);
const fetchPromptCatalogMock = vi.mocked(coordinator.fetchPromptCatalog);
const fetchWorkerPresetCatalogMock = vi.mocked(
  coordinator.fetchWorkerPresetCatalog,
);
const fetchProjectArtifactsMock = vi.mocked(coordinator.fetchProjectArtifacts);
const fetchProjectResourceListingMock = vi.mocked(
  coordinator.fetchProjectResourceListing,
);
const fetchProjectResourceContentMock = vi.mocked(
  coordinator.fetchProjectResourceContent,
);
const fetchProjectTextReferenceContentMock = vi.mocked(
  coordinator.fetchProjectTextReferenceContent,
);
const updateProjectDevelopmentStageMock = vi.mocked(
  coordinator.updateProjectDevelopmentStage,
);
const updateAutomaticCommandApprovalMock = vi.mocked(
  coordinator.updateAutomaticCommandApproval,
);
const fetchProjectGitBranchesMock = vi.mocked(
  coordinator.fetchProjectGitBranches,
);
const fetchOwnerDeletionWorktreeStatusMock = vi.mocked(
  coordinator.fetchOwnerDeletionWorktreeStatus,
);
const fetchOwnerTodosMock = vi.mocked(coordinator.fetchOwnerTodos);
const updateOwnerTodoMock = vi.mocked(coordinator.updateOwnerTodo);
const updateProjectDefaultBranchMock = vi.mocked(
  coordinator.updateProjectDefaultBranch,
);
const fetchOwnerDiffPreviewMock = vi.mocked(coordinator.fetchOwnerDiffPreview);
const fetchOwnerCheckoutChangesMock = vi.mocked(
  coordinator.fetchOwnerCheckoutChanges,
);
const mergeOwnerToDefaultBranchMock = vi.mocked(
  coordinator.mergeOwnerToDefaultBranch,
);
const reportWorkerApprovalRenderMock = vi.mocked(
  coordinator.reportWorkerApprovalRender,
);
const fetchArtifactMock = vi.mocked(coordinator.fetchArtifact);
const fetchProjectMemoryDocumentMock = vi.mocked(
  coordinator.fetchProjectMemoryDocument,
);
const fetchOwnerContextMock = vi.mocked(coordinator.fetchOwnerContext);
const fetchWorkerContextMock = vi.mocked(coordinator.fetchWorkerContext);
const fetchDiagnosticsMock = vi.mocked(coordinator.fetchDiagnostics);
const fetchTemporarySessionContextMock = vi.mocked(
  coordinator.fetchTemporarySessionContext,
);
const inspectRepositoryMock = vi.mocked(coordinator.inspectRepository);
const importProjectMock = vi.mocked(coordinator.importProject);
const createOwnerMock = vi.mocked(coordinator.createOwner);
const closeProjectMock = vi.mocked(coordinator.closeProject);
const closeTemporarySessionMock = vi.mocked(coordinator.closeTemporarySession);
const createTerminalSessionMock = vi.mocked(coordinator.createTerminalSession);
const closeTerminalSessionMock = vi.mocked(coordinator.closeTerminalSession);
const deleteOwnerMock = vi.mocked(coordinator.deleteOwner);
const compactOwnerMock = vi.mocked(coordinator.compactOwner);
const compactWorkerMock = vi.mocked(coordinator.compactWorker);
const uploadConversationMessageImageMock = vi.mocked(
  coordinator.uploadConversationMessageImage,
);
const sendMessageMock = vi.mocked(coordinator.sendMessage);
const revertOwnerConversationMock = vi.mocked(
  coordinator.revertOwnerConversation,
);
const sendWorkerMessageMock = vi.mocked(coordinator.sendWorkerMessage);
const interruptWorkerMock = vi.mocked(coordinator.interruptWorker);
const sendTemporarySessionMessageMock = vi.mocked(
  coordinator.sendTemporarySessionMessage,
);
const steerQueuedMessagesMock = vi.mocked(coordinator.steerQueuedMessages);
const createTemporarySessionMock = vi.mocked(
  coordinator.createTemporarySession,
);
const resumeTemporarySessionMock = vi.mocked(
  coordinator.resumeTemporarySession,
);
const updateOwnerModelMock = vi.mocked(coordinator.updateOwnerModel);
const updatePromptMock = vi.mocked(coordinator.updatePrompt);
const respondActionMock = vi.mocked(coordinator.respondAction);
const retryQueuedMessageMock = vi.mocked(coordinator.retryQueuedMessage);
const removeQueuedMessageMock = vi.mocked(coordinator.removeQueuedMessage);
const openCoordinatorEventStreamMock = vi.mocked(
  coordinator.openCoordinatorEventStream,
);

let autoReady = true;
let currentEnvelope: StateEnvelope;
let streamHandlers: CoordinatorStreamHandlers | null = null;

function messageItemsFromTimeline(items: TimelineItem[]): Message[] {
  return items.filter(
    (item): item is Message => item.kind === "message" || item.kind === "event",
  );
}

function createOwnerConversation(
  overrides: Partial<Conversation> & { timelineItems?: TimelineItem[] } = {},
): Conversation {
  const timelineItems = overrides.timelineItems ?? [];
  const messages =
    overrides.messages ?? messageItemsFromTimeline(timelineItems);

  return {
    id: overrides.id ?? "owner-1-conversation",
    kind: "owner",
    title: overrides.title ?? "Frontend Owner",
    origin: "live",
    agentId: overrides.agentId ?? "owner-1",
    messages,
    timelineItems,
    participantLabels: overrides.participantLabels,
  };
}

function createOwnerAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: overrides.id ?? "owner-1",
    kind: "owner",
    name: overrides.name ?? "Frontend Owner",
    prompt: overrides.prompt ?? "Keep the worktree focused and truthful.",
    presetId: overrides.presetId ?? "frontend-owner",
    status: overrides.status ?? "Idle",
    origin: "live",
    conversationId: overrides.conversationId ?? "owner-1-conversation",
    model: overrides.model,
    effort: overrides.effort,
    branch: overrides.branch ?? "owner/frontend-owner-1234",
    worktreePath:
      overrides.worktreePath ??
      "/tmp/ownerflow/projects/project-live-1/worktrees/owner-1",
    threadId: overrides.threadId ?? "thread-1",
    activeTurnId: overrides.activeTurnId,
    appendableTurnId: overrides.appendableTurnId,
    runtimeError: overrides.runtimeError,
    worktreeOrigin: overrides.worktreeOrigin,
    parentOwnerId: overrides.parentOwnerId,
    worktreeStatus: overrides.worktreeStatus,
  };
}

function createWorkerAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: overrides.id ?? "worker-1",
    kind: "worker",
    name: overrides.name ?? "Implementation Worker",
    prompt: overrides.prompt ?? "Keep the worktree focused and truthful.",
    presetId: overrides.presetId ?? "implementation-worker",
    status: overrides.status ?? "Completed",
    origin: "live",
    conversationId: overrides.conversationId ?? "worker-1-conversation",
    model: overrides.model ?? "gpt-5",
    effort: overrides.effort,
    branch: overrides.branch ?? "owner/frontend-owner-1234",
    worktreePath:
      overrides.worktreePath ??
      "/tmp/ownerflow/projects/project-live-1/worktrees/owner-1",
    threadId: overrides.threadId ?? "thread-worker-1",
    activeTurnId: overrides.activeTurnId,
    appendableTurnId: overrides.appendableTurnId,
    runtimeError: overrides.runtimeError,
    worktreeOrigin: overrides.worktreeOrigin,
    parentOwnerId: overrides.parentOwnerId ?? "owner-1",
    task: overrides.task ?? "Apply the requested change",
    workspaceAccess: overrides.workspaceAccess ?? "workspace-write",
    worktreeStatus: overrides.worktreeStatus,
  };
}

function createBlankLiveProject(overrides: Partial<Project> = {}): Project {
  return {
    id: overrides.id ?? "project-live-1",
    name: overrides.name ?? "Blank Live Repo",
    repoPath: overrides.repoPath ?? "/work/repos/blank-live-repo",
    origin: "live",
    badge: "Live",
    selection: overrides.selection ?? { kind: "empty" },
    memory: overrides.memory ?? [],
    memoryRevision: overrides.memoryRevision,
    expandedFolderIds: overrides.expandedFolderIds ?? [],
    conversations: overrides.conversations ?? [],
    agents: overrides.agents ?? [],
    ownerRequests: overrides.ownerRequests ?? [],
    gitCommonDir: overrides.gitCommonDir ?? "/work/repos/blank-live-repo/.git",
    baseCommit:
      overrides.baseCommit ?? "0123456789abcdef0123456789abcdef01234567",
    shortCommit: overrides.shortCommit ?? "0123456",
    importedAt: overrides.importedAt ?? "2026-08-18T00:00:00.000Z",
    trust: overrides.trust ?? "trusted",
    gitStatus: overrides.gitStatus,
    defaultBranch: overrides.defaultBranch,
    defaultBranchError: overrides.defaultBranchError,
    ...(overrides.open === undefined ? {} : { open: overrides.open }),
    retainedWorktrees: overrides.retainedWorktrees,
  };
}

function createLiveMemoryDocument(
  overrides: Partial<
    Extract<Project["memory"][number], { type: "document" }>
  > = {},
) {
  return {
    id: overrides.id ?? "memory-document-notes",
    type: "document" as const,
    name: overrides.name ?? "notes.md",
    title: overrides.title ?? "Notes",
    loadState: overrides.loadState ?? "unloaded",
    origin: "live" as const,
    ...overrides,
  };
}

function createLiveProjectWithOwner(
  overrides: Partial<Project> & {
    conversation?: Conversation;
    owner?: Agent;
  } = {},
): Project {
  const conversation =
    overrides.conversation ?? createOwnerConversation({ timelineItems: [] });
  const owner =
    overrides.owner ??
    createOwnerAgent({
      conversationId: conversation.id,
      name: conversation.title,
    });

  return {
    id: overrides.id ?? "project-live-1",
    name: overrides.name ?? "Live Repo",
    repoPath: overrides.repoPath ?? "/work/repos/live-repo",
    origin: "live",
    badge: "Live",
    selection: overrides.selection ?? {
      kind: "conversation",
      conversationId: conversation.id,
    },
    memory: overrides.memory ?? [],
    expandedFolderIds: overrides.expandedFolderIds ?? [],
    memoryRevision: overrides.memoryRevision,
    conversations: overrides.conversations ?? [conversation],
    agents: overrides.agents ?? [owner],
    workers: overrides.workers ?? [],
    ownerRequests: overrides.ownerRequests ?? [],
    gitCommonDir: overrides.gitCommonDir ?? "/work/repos/live-repo/.git",
    baseCommit:
      overrides.baseCommit ?? "0123456789abcdef0123456789abcdef01234567",
    shortCommit: overrides.shortCommit ?? "0123456",
    importedAt: overrides.importedAt ?? "2026-08-18T00:00:00.000Z",
    trust: overrides.trust ?? "trusted",
    gitStatus: overrides.gitStatus,
    defaultBranch: overrides.defaultBranch,
    defaultBranchError: overrides.defaultBranchError,
    ...(overrides.open === undefined ? {} : { open: overrides.open }),
    retainedWorktrees: overrides.retainedWorktrees,
  };
}

function withConversation(
  project: Project,
  conversation: Conversation,
  ownerOverrides: Partial<Agent> = {},
): Project {
  const owner = project.agents[0];

  return {
    ...project,
    selection: {
      kind: "conversation",
      conversationId: conversation.id,
    },
    conversations: [conversation],
    agents: owner
      ? [
          {
            ...owner,
            conversationId: conversation.id,
            name: conversation.title,
            ...ownerOverrides,
          },
        ]
      : project.agents,
  };
}

function createEnvelope(
  projects: Project[],
  activeProjectId = projects[0]?.id ?? "",
  revision = 1,
  temporarySessions: TemporarySession[] = [],
): StateEnvelope {
  return {
    revision,
    state: {
      revision,
      runtime: {
        status: "ready",
        message: "Coordinator ready",
        modelCatalog: {
          status: "ready",
          models: [
            {
              id: "model-default",
              model: "gpt-5",
              displayName: "GPT-5",
              description: "Test model",
              hidden: false,
              isDefault: true,
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: [
                { reasoningEffort: "medium", description: "Balanced" },
              ],
            },
            {
              id: "model-coding",
              model: "gpt-5-coding",
              displayName: "GPT-5 Coding",
              description: "Coding model",
              hidden: false,
              isDefault: false,
              defaultReasoningEffort: "high",
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "Fast" },
                { reasoningEffort: "high", description: "Deep" },
              ],
            },
          ],
        },
      },
      projects,
      activeProjectId,
      temporarySessions,
    },
  };
}

function createTemporarySession(
  overrides: Partial<TemporarySession> = {},
): TemporarySession {
  const conversation: Conversation = overrides.conversation ?? {
    id: "temporary-conversation-1",
    kind: "temporary",
    title: overrides.title ?? "Scratch session",
    origin: "live",
    messages: [],
    timelineItems: [],
  };
  return {
    id: overrides.id ?? "temporary-session-1",
    title: overrides.title ?? "Scratch session",
    threadId: Object.hasOwn(overrides, "threadId")
      ? overrides.threadId
      : "temporary-thread-1",
    scratchPath: overrides.scratchPath ?? "/ownerflow/temporary/scratch",
    presetKind: overrides.presetKind ?? "owner",
    presetId: overrides.presetId ?? "frontend-owner",
    model: overrides.model ?? "gpt-5",
    effort: overrides.effort ?? "medium",
    permissions: overrides.permissions ?? {
      network: false,
      localRead: true,
      localWrite: false,
    },
    effectivePolicy: overrides.effectivePolicy ?? {
      sandbox: "read-only",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
      summary:
        "Network/web search: off; local read: provider default (restriction unavailable); local write: off; sandbox: readOnly; writable roots: none",
    },
    createdAt: overrides.createdAt ?? "2026-08-22T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-08-22T00:00:00.000Z",
    open: overrides.open ?? true,
    status: overrides.status ?? "Idle",
    activeTurnId: overrides.activeTurnId,
    runtimeError: overrides.runtimeError,
    conversation,
  };
}

function createSettingsSnapshot(): SystemSettingsSnapshot {
  return {
    account: {
      status: "available",
      items: [
        { label: "Readiness", value: "Ready", source: "account/read" },
        { label: "OpenAI auth", value: "Required", source: "account/read" },
        { label: "Account type", value: "apiKey", source: "account/read" },
      ],
    },
    models: {
      status: "ready",
      models: [
        {
          id: "model-default",
          model: "gpt-5",
          displayName: "GPT-5",
          description: "Test model",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "medium", description: "Balanced" },
          ],
        },
      ],
    },
    skills: {
      status: "empty",
      items: [],
      message: "No skills were returned.",
    },
    mcpServers: {
      status: "empty",
      items: [],
      message: "No MCP servers were returned.",
    },
    effectiveConfig: {
      status: "available",
      items: [
        { key: "Sandbox mode", value: "workspace-write", source: "user" },
      ],
    },
    automaticCommandApproval: { mode: "off" },
  };
}

function createPromptCatalogSnapshot(): PromptCatalogSnapshot {
  const ownerPresets = getPresetCatalog("owner").map((preset) => ({
    id: preset.id,
    kind: "owner" as const,
    name: preset.name,
    prompt: preset.prompt,
  }));
  const workerPresets = getPresetCatalog("worker").map((preset) => ({
    id: preset.id,
    kind: "worker" as const,
    name: preset.name,
    prompt: preset.prompt,
    workspaceAccess: preset.workspaceAccess,
  }));
  const promptEntry = (
    id: string,
    kind: PromptCatalogEntry["kind"],
    role: PromptCatalogEntry["role"],
    label: string,
    path: string,
  ): PromptCatalogEntry => ({
    id,
    kind,
    role,
    label,
    path,
    text: "Current text for " + id,
  });
  const commonEntries = [
    promptEntry(
      "owner-system",
      "owner",
      "system",
      "Owner system guide",
      "prompts/system/owner.md",
    ),
    promptEntry(
      "owner-project-template",
      "owner",
      "template",
      "Owner project integration template",
      "prompts/build/single-owner-owner-developer-instruction.md",
    ),
    promptEntry(
      "worker-system",
      "worker",
      "system",
      "Worker system guide",
      "prompts/system/worker-prompt.md",
    ),
    promptEntry(
      "worker-task-template",
      "worker",
      "template",
      "Worker task template",
      "prompts/build/task-agent-template.md",
    ),
    promptEntry(
      "temporary-system",
      "temporary",
      "system",
      "Temporary session system guide",
      "prompts/build/temporary-session-developer-instruction.md",
    ),
  ];
  const memoryTools = ["memory_list", "memory_commit"];
  const documentTools = ["document", "document_create"];
  const ownerTools = ["todo", "worker_preset_list"];
  const workerTools = [
    "create_worker",
    "worker_list",
    "worker_read",
    "worker_send",
    "worker_interrupt",
    "worker_close",
  ];
  const mcpEntries = [
    ...memoryTools,
    ...documentTools,
    ...ownerTools,
    ...workerTools,
  ].map((name) =>
    promptEntry(
      "mcp-tool:" + name,
      "mcp",
      "tool",
      name,
      memoryTools.includes(name)
        ? "prompts/tools/memory/" + name.replaceAll("_", "-") + ".md"
        : "prompts/tools/owner/" + name.replaceAll("_", "-") + ".md",
    ),
  );
  return {
    entries: [
      ...commonEntries,
      ...ownerPresets.map((preset) => ({
        id: "owner-profile:" + preset.id,
        kind: "owner" as const,
        role: "profile" as const,
        label: preset.name + " profile",
        path: "prompts/profiles/owners/" + preset.id + ".md",
        text: preset.prompt,
      })),
      ...mcpEntries,
    ],
    ownerPresets,
    workerPresets,
  };
}

function createWorkerPresetCatalogSnapshot() {
  return {
    presets: getPresetCatalog("worker").map((preset) => ({
      name: preset.name,
      model: "inherit-owner",
      effort: "inherit-owner",
      prompt: preset.prompt,
      workspaceAccess: preset.workspaceAccess ?? "read-only",
      origin: "seed" as const,
      seedId: preset.seedId,
      createdAt: "2026-10-24T10:00:00.000Z",
      updatedAt: "2026-10-24T10:00:00.000Z",
      workers: [],
    })),
    pendingPresets: [],
    seeds: getPresetCatalog("worker").flatMap((preset) =>
      preset.seedId
        ? [{ seedId: preset.seedId, name: preset.name, present: true }]
        : [],
    ),
  };
}

function createInspection(
  overrides: Partial<RepositoryInspectionResponse> = {},
): RepositoryInspectionResponse {
  return {
    repoPath: overrides.repoPath ?? "/tmp/input/live-repo",
    canonicalRoot: overrides.canonicalRoot ?? "/canonical/live-repo",
    trustBackend: overrides.trustBackend ?? "app-server",
    commonDir: overrides.commonDir ?? "/canonical/live-repo/.git",
    currentBranch:
      overrides.currentBranch === undefined ? "main" : overrides.currentBranch,
    currentHead:
      overrides.currentHead === undefined
        ? "c0ffee1234567890abcdef1234567890abcdef12"
        : overrides.currentHead,
    shortHead:
      overrides.shortHead === undefined ? "c0ffee1" : overrides.shortHead,
    clean: overrides.clean ?? true,
    dirtyPaths: overrides.dirtyPaths ?? [],
    isBare: overrides.isBare ?? false,
    alreadyImported: overrides.alreadyImported ?? false,
    existingProjectId: overrides.existingProjectId,
    existingProjectName: overrides.existingProjectName,
    existingProjectOpen: overrides.existingProjectOpen,
    alreadyTrusted: overrides.alreadyTrusted ?? false,
    trustKeyPath:
      overrides.trustKeyPath ?? 'projects."/canonical/live-repo".trust_level',
  };
}

function createUserMessage(
  body: string,
  deliveryStatus: Message["deliveryStatus"],
): Message {
  return {
    id: "client-user-1",
    authorKind: "user",
    authorLabel: "User",
    kind: "message",
    body,
    createdAt: "2026-08-18T00:00:00.000Z",
    deliveryStatus,
  };
}

function createOwnerMessage(body: string): Message {
  return {
    id: "owner-message-1",
    authorKind: "owner",
    authorLabel: "Frontend Owner",
    kind: "message",
    body,
    createdAt: "2026-08-18T00:00:00.000Z",
    deliveryStatus: "sent",
  };
}

function createCommandActivity(): ActivityItem {
  return {
    kind: "activity",
    id: "command-1",
    activityType: "command",
    title: "Ran command",
    body: "pnpm test",
    detail: "PASS src/App.test.tsx",
    cwd: "/work/repos/live-repo",
    durationMs: 1200,
    exitCode: 0,
    status: "completed",
  };
}

function createCommandApprovalAction(
  overrides: Partial<TimelineActionItem> = {},
): TimelineActionItem {
  return {
    kind: "action",
    id: "action-command-1",
    actionKind: "item/commandExecution/requestApproval",
    status: "pending",
    title: "Command approval",
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "command-1",
    startedAtMs: 1723900000000,
    reason: "Tests need permission",
    command: "pnpm test",
    cwd: "/work/repos/live-repo",
    ...overrides,
  } as TimelineActionItem;
}

function createMcpFormAction(
  overrides: Partial<TimelineActionItem> = {},
): TimelineActionItem {
  return {
    kind: "action",
    id: "action-mcp-form-1",
    actionKind: "mcpServer/elicitation/request",
    status: "pending",
    title: "MCP form",
    threadId: "thread-1",
    turnId: "turn-1",
    serverName: "demo-server",
    mode: "form",
    message: "Provide the next values",
    requestedSchema: {
      type: "object",
      properties: {
        count: {
          type: "integer",
          title: "Count",
          minimum: 1,
          maximum: 3,
          enum: [1, 2, 3],
          enumTitles: ["One", "Two", "Three"],
        },
        mode: {
          type: "string",
          title: "Mode",
          enum: ["fast", "slow"],
          enumTitles: ["Fast mode", "Slow mode"],
        },
        targets: {
          type: "array",
          title: "Targets",
          items: {
            type: "string",
            enum: ["alpha", "beta"],
            enumTitles: ["Alpha", "Beta"],
          },
          minItems: 1,
        },
      },
      required: ["count", "mode", "targets"],
    },
    _meta: null,
    ...overrides,
  } as TimelineActionItem;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, resolve, reject };
}

async function emitEvent(event: CoordinatorEvent) {
  if (!streamHandlers) {
    throw new Error("Missing stream handlers");
  }

  await act(async () => {
    streamHandlers?.onEvent(event);
  });
}

async function waitForCoordinatorReady() {
  await waitFor(() => {
    expect(fetchCoordinatorStateMock).toHaveBeenCalled();
    expect(
      screen.queryByText("Connecting to Coordinator"),
    ).not.toBeInTheDocument();
  });
}

async function openSystemSettings(user = userEvent.setup()) {
  if (screen.queryByRole("region", { name: "System Settings" })) {
    return;
  }
  await user.click(screen.getByRole("button", { name: "Workspace actions" }));
  await user.click(screen.getByRole("menuitem", { name: "System Settings" }));
  await screen.findByRole("region", { name: "System Settings" });
}

async function openOwnerSettings(user = userEvent.setup()) {
  const existing = screen.queryByRole("dialog", { name: "Owner Settings" });
  if (existing) return existing;
  await waitForCoordinatorReady();
  await user.click(
    await screen.findByRole("button", { name: "Owner settings" }),
  );
  return screen.findByRole("dialog", { name: "Owner Settings" });
}

async function openSettingsSection(title: string, user = userEvent.setup()) {
  await openSystemSettings(user);
  if (
    title === "Account and Authentication" ||
    title === "Models" ||
    title === "Effective Configuration"
  ) {
    await openSettingsSection("Codex Configurations", user);
  }

  const section = screen.getByRole("region", { name: title });
  const details = section.querySelector("details");
  if (details && !details.open) {
    await user.click(within(section).getByRole("heading", { name: title }));
  }
  return section;
}

function getToolbarOpenRepositoryButton() {
  return screen.getByRole("button", { name: "Workspace actions" });
}

async function openToolbarRepository(user = userEvent.setup()) {
  await user.click(getToolbarOpenRepositoryButton());
  await user.click(screen.getByRole("menuitem", { name: "Import Repo" }));
}

function mockBrowserNotifications(
  permission: NotificationPermission = "granted",
) {
  type TestNotificationInstance = {
    title: string;
    options: NotificationOptions;
    onclick: ((this: TestNotificationInstance, event: Event) => unknown) | null;
    close: ReturnType<typeof vi.fn>;
  };
  const previousNotification = Object.getOwnPropertyDescriptor(
    window,
    "Notification",
  );
  const notifications: TestNotificationInstance[] = [];
  class TestNotification {
    static permission = permission;
    onclick: TestNotificationInstance["onclick"] = null;
    close = vi.fn();

    constructor(
      readonly title: string,
      readonly options: NotificationOptions = {},
    ) {
      notifications.push(this);
    }
  }
  Object.defineProperty(window, "Notification", {
    configurable: true,
    value: TestNotification,
  });
  onTestFinished(() => {
    if (previousNotification) {
      Object.defineProperty(window, "Notification", previousNotification);
    } else {
      Reflect.deleteProperty(window, "Notification");
    }
  });
  return notifications;
}

function setDocumentVisibility(visibilityState: DocumentVisibilityState) {
  const previousVisibility = Object.getOwnPropertyDescriptor(
    document,
    "visibilityState",
  );
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: visibilityState,
  });
  onTestFinished(() => {
    if (previousVisibility) {
      Object.defineProperty(document, "visibilityState", previousVisibility);
    }
  });
}

function createWorkgroupProject(options: {
  ownerStatus: Agent["status"];
  ownerTurnId?: string;
  ownerTimelineItems?: TimelineItem[];
  workerMembers?: Array<{
    id: string;
    name: string;
    status: Agent["status"];
    turnId?: string;
  }>;
}): Project {
  const owner = createOwnerAgent({
    id: "notification-owner",
    name: "Backend Owner",
    conversationId: "notification-owner-conversation",
    status: options.ownerStatus,
    activeTurnId: options.ownerTurnId,
  });
  const ownerConversation = createOwnerConversation({
    id: owner.conversationId,
    agentId: owner.id,
    title: owner.name,
    timelineItems: options.ownerTimelineItems ?? [],
  });
  const workers = (options.workerMembers ?? []).map((worker) =>
    createWorkerAgent({
      id: worker.id,
      name: worker.name,
      parentOwnerId: owner.id,
      conversationId: worker.id + "-conversation",
      status: worker.status,
      activeTurnId: worker.turnId,
    }),
  );
  const workerConversations: Conversation[] = workers.map((worker) => ({
    id: worker.conversationId,
    kind: "worker",
    title: worker.name,
    origin: "live",
    agentId: worker.id,
    messages: [],
    timelineItems: [],
  }));
  return createLiveProjectWithOwner({
    id: "notification-project",
    name: "Notification Repo",
    owner,
    conversation: ownerConversation,
    conversations: [ownerConversation, ...workerConversations],
    agents: [owner, ...workers],
    selection: { kind: "empty" },
  });
}

function finishWorkgroupProject(
  project: Project,
  statuses: Record<string, Agent["status"]>,
): Project {
  return {
    ...project,
    agents: project.agents.map((agent) => ({
      ...agent,
      status: statuses[agent.id] ?? agent.status,
      activeTurnId: undefined,
    })),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.removeItem(APPEARANCE_STORAGE_KEY);
  localStorage.removeItem("ownerflow:terminal-tabs");
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("data-theme");
  mockSystemAppearance();
  messageCardRenderCount.count = 0;
  timelineListRenderCount.count = 0;
  vi.mocked(coordinator.conversationMessageImageUrl).mockImplementation(
    (conversationId, imageId) =>
      "/api/conversations/" +
      encodeURIComponent(conversationId) +
      "/images/" +
      encodeURIComponent(imageId),
  );
  vi.mocked(mermaid.render).mockResolvedValue({
    svg: '<svg aria-hidden="true"></svg>',
    diagramType: "flowchart",
  });
  autoReady = true;
  createTerminalSessionMock.mockResolvedValue({
    sessionId: "terminal-session-a",
  });
  closeTerminalSessionMock.mockResolvedValue({ closed: true });
  currentEnvelope = createEnvelope([]);
  streamHandlers = null;

  fetchCoordinatorStateMock.mockImplementation(async () => currentEnvelope);
  fetchConversationTimelineMock.mockImplementation(async (request) => {
    const conversation = request.projectId
      ? currentEnvelope.state.projects
          .find((project) => project.id === request.projectId)
          ?.conversations.find((entry) => entry.id === request.conversationId)
      : currentEnvelope.state.temporarySessions?.find(
          (session) => session.id === request.sessionId,
        )?.conversation;
    const page = selectTimelinePage(
      conversation?.timelineItems ?? conversation?.messages ?? [],
      request.page,
      {
        ...(request.beforeItemId ? { beforeItemId: request.beforeItemId } : {}),
        ...(request.afterItemId ? { afterItemId: request.afterItemId } : {}),
      },
    );
    return { revision: currentEnvelope.revision, ...page };
  });
  fetchCoordinatorSettingsMock.mockResolvedValue({
    revision: 1,
    settings: createSettingsSnapshot(),
  });
  fetchOwnerTodosMock.mockResolvedValue({
    status: "succeeded",
    operation: "todo_list",
    items: [],
  });
  updateOwnerTodoMock.mockResolvedValue({
    status: "succeeded",
    operation: "todo_update",
  });
  fetchPromptCatalogMock.mockResolvedValue({
    prompts: createPromptCatalogSnapshot(),
  });
  fetchWorkerPresetCatalogMock.mockResolvedValue({
    catalog: createWorkerPresetCatalogSnapshot(),
  });
  fetchProjectArtifactsMock.mockResolvedValue({
    artifacts: [],
    archived: false,
  });
  fetchProjectResourceListingMock.mockResolvedValue({ path: "", entries: [] });
  fetchProjectResourceContentMock.mockResolvedValue({
    kind: "content",
    blob: new Blob([]),
  });
  updateProjectDevelopmentStageMock.mockResolvedValue({
    developmentStage: null,
  });
  fetchProjectGitBranchesMock.mockResolvedValue({
    branches: ["main", "release/next"],
    defaultBranch: "main",
  });
  updateProjectDefaultBranchMock.mockResolvedValue({
    defaultBranch: "release/next",
  });
  fetchOwnerDiffPreviewMock.mockResolvedValue({
    targetBranch: "main",
    targetHead: "1111111111111111111111111111111111111111",
    ownerHead: "2222222222222222222222222222222222222222",
    sourceClean: true,
    ownerClean: true,
    targetInOwnerHistory: true,
    mergeReady: true,
    reviewId: "review-clean-1",
    diff: [
      "diff --git a/file.txt b/file.txt",
      "index 123..456 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -1 +1 @@",
      "-before",
      "+owner change",
    ].join("\n"),
  });
  fetchOwnerCheckoutChangesMock.mockResolvedValue({
    baselineHead: "created-head",
    currentHead: "current-head",
    diff: [
      "diff --git a/shared.txt b/shared.txt",
      "index 123..456 100644",
      "--- a/shared.txt",
      "+++ b/shared.txt",
      "@@ -1 +1 @@",
      "-before",
      "+shared change",
    ].join("\n"),
  });
  mergeOwnerToDefaultBranchMock.mockResolvedValue({
    targetBranch: "main",
    targetHead: "2222222222222222222222222222222222222222",
    ownerHead: "2222222222222222222222222222222222222222",
    merged: true,
  });
  reportWorkerApprovalRenderMock.mockResolvedValue(undefined);
  fetchArtifactMock.mockResolvedValue({
    reference: "",
    metadata: {} as ArtifactDocumentMetadata,
    markdown: "",
  });
  inspectRepositoryMock.mockResolvedValue(createInspection());
  importProjectMock.mockResolvedValue({
    project: createBlankLiveProject(),
    inspection: createInspection(),
  });
  createOwnerMock.mockResolvedValue({
    project: createLiveProjectWithOwner(),
    owner: createOwnerAgent(),
  });
  deleteOwnerMock.mockResolvedValue({
    accepted: true,
    project: createBlankLiveProject(),
    ownerId: "owner-1",
    worktreeMode: "keep",
    worktreeRemoved: false,
  });
  fetchOwnerDeletionWorktreeStatusMock.mockResolvedValue({
    ownerId: "owner-1",
    worktreeStatus: {
      path: "/tmp/owner-worktree",
      availability: "available",
      branch: "owner/frontend-owner-1234",
      currentHead: "abcdef1234567890abcdef1234567890abcdef12",
      shortHead: "abcdef1",
      clean: true,
      changedPaths: [],
    },
  });
  compactOwnerMock.mockResolvedValue({
    accepted: true,
    ownerId: "owner-1",
    threadId: "thread-1",
    clientCompactionId: "compact-1",
  });
  compactWorkerMock.mockResolvedValue({
    accepted: true,
    ownerId: "worker-1",
    threadId: "thread-worker-1",
    clientCompactionId: "compact-worker-1",
  });
  sendMessageMock.mockResolvedValue({
    accepted: true,
    turnId: "turn-1",
    clientUserMessageId: "client-user-1",
  });
  sendWorkerMessageMock.mockResolvedValue({
    accepted: true,
    worker: {} as Worker,
    turnId: "worker-turn-1",
  });
  interruptWorkerMock.mockResolvedValue({
    accepted: true,
    worker: {} as Worker,
    turnId: "worker-turn-1",
  });
  createTemporarySessionMock.mockResolvedValue({
    session: createTemporarySession(),
  });
  sendTemporarySessionMessageMock.mockResolvedValue({
    accepted: true,
    turnId: "temporary-turn-1",
    clientUserMessageId: "temporary-message-1",
  });
  steerQueuedMessagesMock.mockResolvedValue([]);
  closeTemporarySessionMock.mockResolvedValue({
    accepted: true,
    session: createTemporarySession({ open: false, status: "Closed" }),
    clientCloseTemporarySessionId: "temporary-close-1",
  });
  resumeTemporarySessionMock.mockResolvedValue({
    accepted: true,
    session: createTemporarySession(),
    clientResumeTemporarySessionId: "temporary-resume-1",
  });
  respondActionMock.mockResolvedValue({
    actionId: "action-command-1",
    accepted: true,
  });
  updatePromptMock.mockImplementation(async (_promptId, request) => ({
    prompt: {
      id: _promptId,
      kind: "owner",
      role: "profile",
      label: "Prompt",
      path: "prompts/test.md",
      text: request.text,
    },
  }));
  openCoordinatorEventStreamMock.mockImplementation((handlers) => {
    streamHandlers = handlers;

    if (autoReady) {
      void handlers.onReady(0);
    }

    return () => {
      if (streamHandlers === handlers) {
        streamHandlers = null;
      }
    };
  });
});

describe("OwnerFlow live shell", () => {
  test("replays a settled workgroup turn against the initial active snapshot", async () => {
    const notifications = mockBrowserNotifications();
    setDocumentVisibility("hidden");
    const project = createWorkgroupProject({
      ownerStatus: "Running",
      ownerTurnId: "owner-turn",
    });
    const envelope = createEnvelope([project], project.id, 1);
    const snapshot = createDeferred<StateEnvelope>();
    currentEnvelope = envelope;
    fetchCoordinatorStateMock.mockReturnValueOnce(snapshot.promise);

    render(<App />);
    await waitFor(() => expect(streamHandlers).not.toBeNull());
    await emitEvent({
      revision: 2,
      type: "workgroup.turnSettled",
      projectId: project.id,
      ownerId: project.agents[0]!.id,
      agentId: project.agents[0]!.id,
      turnId: "owner-turn",
      project: finishWorkgroupProject(project, {
        [project.agents[0]!.id]: "Idle",
      }),
    });

    snapshot.resolve(envelope);
    await waitForCoordinatorReady();
    await waitFor(() => expect(notifications).toHaveLength(1));
    expect(notifications[0]?.options.body).toContain("Backend Owner completed");
  });

  test("notifies once after every current workgroup turn settles in the background", async () => {
    const notifications = mockBrowserNotifications();
    setDocumentVisibility("hidden");
    const focus = vi.spyOn(window, "focus").mockImplementation(() => undefined);
    onTestFinished(() => focus.mockRestore());
    const project = createWorkgroupProject({
      ownerStatus: "Running",
      ownerTurnId: "owner-turn",
      workerMembers: [
        {
          id: "worker-one",
          name: "Worker One",
          status: "Running",
          turnId: "worker-one-turn",
        },
        {
          id: "worker-two",
          name: "Worker Two",
          status: "Running",
          turnId: "worker-two-turn",
        },
      ],
    });
    const finishedProject = finishWorkgroupProject(project, {
      [project.agents[0]!.id]: "Error",
      "worker-one": "Idle",
      "worker-two": "Interrupted",
    });
    currentEnvelope = createEnvelope([project], project.id, 1);

    render(<App />);
    await waitForCoordinatorReady();
    expect(notifications).toHaveLength(0);

    await emitEvent({
      revision: 2,
      type: "workgroup.turnSettled",
      projectId: project.id,
      ownerId: project.agents[0]!.id,
      agentId: project.agents[0]!.id,
      turnId: "owner-turn",
      project: finishedProject,
    });
    expect(notifications).toHaveLength(0);
    await emitEvent({
      revision: 3,
      type: "workgroup.turnSettled",
      projectId: project.id,
      ownerId: project.agents[0]!.id,
      agentId: "worker-one",
      turnId: "worker-one-turn",
      project: finishedProject,
    });
    expect(notifications).toHaveLength(0);
    await emitEvent({
      revision: 4,
      type: "workgroup.turnSettled",
      projectId: project.id,
      ownerId: project.agents[0]!.id,
      agentId: "worker-two",
      turnId: "worker-two-turn",
      project: finishedProject,
    });

    await waitFor(() => expect(notifications).toHaveLength(1));
    expect(notifications[0]?.title).toBe("Notification Repo · Backend Owner");
    expect(notifications[0]?.options.body).toContain(
      "Backend Owner ended with an error",
    );
    expect(notifications[0]?.options.body).toContain("Worker One completed");
    expect(notifications[0]?.options.body).toContain(
      "Worker Two was interrupted",
    );

    await emitEvent({
      revision: 5,
      type: "workgroup.turnSettled",
      projectId: project.id,
      ownerId: project.agents[0]!.id,
      agentId: "worker-two",
      turnId: "worker-two-turn",
      project: finishedProject,
    });
    expect(notifications).toHaveLength(1);

    const completionNotification = notifications[0]!;
    await act(async () =>
      completionNotification.onclick?.call(
        completionNotification,
        new Event("click"),
      ),
    );
    expect(focus).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByRole("textbox", { name: "Message" }),
    ).toBeVisible();
    expect(notifications[0]?.close).toHaveBeenCalledTimes(1);
  });

  test("does not notify for an initially idle group", async () => {
    const notifications = mockBrowserNotifications();
    setDocumentVisibility("hidden");
    const idleProject = createWorkgroupProject({ ownerStatus: "Idle" });
    currentEnvelope = createEnvelope([idleProject], idleProject.id, 1);

    render(<App />);
    await waitForCoordinatorReady();
    await emitEvent({
      revision: 2,
      type: "workgroup.turnSettled",
      projectId: idleProject.id,
      ownerId: idleProject.agents[0]!.id,
      agentId: idleProject.agents[0]!.id,
      turnId: "old-idle-turn",
      project: idleProject,
    });
    expect(notifications).toHaveLength(0);
  });

  test("does not notify when the page is visible", async () => {
    const notifications = mockBrowserNotifications();
    setDocumentVisibility("visible");
    const activeProject = createWorkgroupProject({
      ownerStatus: "Running",
      ownerTurnId: "visible-turn",
    });
    currentEnvelope = createEnvelope([activeProject], activeProject.id, 1);
    render(<App />);
    await waitForCoordinatorReady();
    await emitEvent({
      revision: 2,
      type: "workgroup.turnSettled",
      projectId: activeProject.id,
      ownerId: activeProject.agents[0]!.id,
      agentId: activeProject.agents[0]!.id,
      turnId: "visible-turn",
      project: finishWorkgroupProject(activeProject, {
        [activeProject.agents[0]!.id]: "Idle",
      }),
    });
    expect(notifications).toHaveLength(0);
  });

  test("does not send a completion notification for a Blocked Owner", async () => {
    const notifications = mockBrowserNotifications();
    setDocumentVisibility("hidden");
    const project = createWorkgroupProject({
      ownerStatus: "Running",
      ownerTurnId: "blocked-turn",
    });
    currentEnvelope = createEnvelope([project], project.id, 1);

    render(<App />);
    await waitForCoordinatorReady();
    await emitEvent({
      revision: 2,
      type: "workgroup.turnSettled",
      projectId: project.id,
      ownerId: project.agents[0]!.id,
      agentId: project.agents[0]!.id,
      turnId: "blocked-turn",
      project: finishWorkgroupProject(project, {
        [project.agents[0]!.id]: "Blocked",
      }),
    });

    expect(notifications).toHaveLength(0);
  });

  test("keeps pending manual approvals actionable without a completion notice", async () => {
    const notifications = mockBrowserNotifications();
    setDocumentVisibility("hidden");
    const project = createWorkgroupProject({
      ownerStatus: "Running",
      ownerTurnId: "approval-turn",
    });
    currentEnvelope = createEnvelope([project], project.id, 1);

    render(<App />);
    await waitForCoordinatorReady();
    const action = createMcpFormAction({ id: "manual-pending-action" });
    const settledProject = finishWorkgroupProject(project, {
      [project.agents[0]!.id]: "Idle",
    });
    settledProject.conversations = settledProject.conversations.map(
      (conversation) =>
        conversation.id === project.agents[0]!.conversationId
          ? { ...conversation, timelineItems: [action] }
          : conversation,
    );
    await emitEvent({
      revision: 2,
      type: "workgroup.turnSettled",
      projectId: project.id,
      ownerId: project.agents[0]!.id,
      agentId: project.agents[0]!.id,
      turnId: "approval-turn",
      project: settledProject,
    });

    await waitFor(() => expect(notifications).toHaveLength(1));
    expect(notifications[0]?.options.body).toBe("Approval needed");
  });

  test("notifies for new manual actions but suppresses automatic approval checks", async () => {
    const notifications = mockBrowserNotifications();
    setDocumentVisibility("visible");
    const focus = vi.spyOn(window, "focus").mockImplementation(() => undefined);
    onTestFinished(() => focus.mockRestore());
    const initialAction = createMcpFormAction({ id: "initial-pending-action" });
    const conversation = createOwnerConversation({
      timelineItems: [initialAction],
    });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);

    render(<App />);
    await waitForCoordinatorReady();
    expect(notifications).toHaveLength(0);

    const automaticAction = createCommandApprovalAction({
      id: "automatic-command-action",
      automaticDecisionPending: true,
    });
    await emitEvent({
      revision: 2,
      type: "action.changed",
      projectId: project.id,
      conversationId: conversation.id,
      item: automaticAction,
    });
    expect(notifications).toHaveLength(0);

    await emitEvent({
      revision: 3,
      type: "action.changed",
      projectId: project.id,
      conversationId: conversation.id,
      item: createCommandApprovalAction({ id: "automatic-command-action" }),
    });
    await waitFor(() => expect(notifications).toHaveLength(1));

    const manualAction = createMcpFormAction({ id: "manual-mcp-action" });
    await emitEvent({
      revision: 4,
      type: "action.changed",
      projectId: project.id,
      conversationId: conversation.id,
      item: manualAction,
    });
    await waitFor(() => expect(notifications).toHaveLength(2));
    expect(notifications[0]?.options.body).toBe("Approval needed");
    expect(notifications[1]?.options.body).toBe("Approval needed");

    const approvalNotification = notifications[1]!;
    await act(async () =>
      approvalNotification.onclick?.call(
        approvalNotification,
        new Event("click"),
      ),
    );
    expect(focus).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByRole("textbox", { name: "Message" }),
    ).toBeVisible();
  });

  test("describes approval and workgroup completion in notification settings", async () => {
    mockBrowserNotifications();
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([], "");

    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);

    const section = await openSettingsSection("Browser Notifications", user);
    expect(
      within(section).getByText(
        "Approval and work group completion notifications are enabled.",
      ),
    ).toBeInTheDocument();
  });

  test("typing leaves history list renders, message items, and history DOM unchanged", async () => {
    const user = userEvent.setup();
    const history: Message[] = Array.from({ length: 256 }, (_, index) => ({
      ...createOwnerMessage("Baseline history " + index),
      id: "baseline-history-" + index,
    }));
    const conversation = createOwnerConversation({ timelineItems: history });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: history,
    });

    render(<App />);
    const timeline = await screen.findByLabelText("Conversation timeline");
    await waitFor(() => {
      expect(timelineListRenderCount.count).toBeGreaterThan(0);
      expect(messageCardRenderCount.count).toBeGreaterThanOrEqual(256);
    });
    const initialTimelineListRenders = timelineListRenderCount.count;
    const initialMessageCardRenders = messageCardRenderCount.count;
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) =>
      mutations.push(...records),
    );
    observer.observe(timeline, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });

    await user.type(screen.getByRole("textbox", { name: "Message" }), "typing");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    observer.disconnect();

    expect(timelineListRenderCount.count - initialTimelineListRenders).toBe(0);
    expect(messageCardRenderCount.count).toBe(initialMessageCardRenders);
    const mutationSummaries = Array.from(
      new Set(
        mutations.map((record) => {
          const target =
            record.target instanceof Element
              ? record.target
              : record.target.parentElement;
          return [
            record.type,
            target?.nodeName,
            target?.className,
            target?.getAttribute("aria-label"),
            record.attributeName,
          ].join("|");
        }),
      ),
    );
    expect(mutationSummaries, JSON.stringify(mutationSummaries)).toEqual([]);
  });

  test("typing in the composer does not rerender timeline message cards", async () => {
    const user = userEvent.setup();
    const message = {
      ...createOwnerMessage("Stable timeline message"),
      id: "stable-timeline-message",
    };
    const conversation = createOwnerConversation({ timelineItems: [message] });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);

    render(<App />);
    await waitForCoordinatorReady();
    expect(await screen.findByText("Stable timeline message")).toBeVisible();
    await waitFor(() =>
      expect(messageCardRenderCount.count).toBeGreaterThan(0),
    );
    const initialMessageCardRenders = messageCardRenderCount.count;

    await user.type(screen.getByRole("textbox", { name: "Message" }), "Typing");

    expect(messageCardRenderCount.count).toBe(initialMessageCardRenders);
  });

  test("typing in an async choice on a full page does not rerender history or message items", async () => {
    const activeTurnId = "async-choice-render-isolation-turn";
    const history: Message[] = Array.from({ length: 256 }, (_, index) => ({
      ...createOwnerMessage("Long history " + index),
      id: "long-history-" + index,
    }));
    history[255] = {
      ...history[255]!,
      turnId: activeTurnId,
      asyncQuestions: [
        {
          id: "async-choice-render-isolation-question",
          title: "What should be checked?",
          options: null,
        },
      ],
    };
    const conversation = createOwnerConversation({ timelineItems: history });
    const owner = createOwnerAgent({ status: "Running", activeTurnId });
    const project = createLiveProjectWithOwner({ conversation, owner });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: history,
    });
    const user = userEvent.setup();

    render(<App />);
    const question = await screen.findByRole("article", {
      name: "What should be checked?",
    });
    await waitFor(() =>
      expect(messageCardRenderCount.count).toBeGreaterThanOrEqual(256),
    );
    const timeline = screen.getByLabelText("Conversation timeline");
    const initialTimelineListRenders = timelineListRenderCount.count;
    const initialMessageCardRenders = messageCardRenderCount.count;
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) =>
      mutations.push(...records),
    );
    observer.observe(timeline, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    await user.type(
      within(question).getByRole("textbox", {
        name: "Answer: What should be checked?",
      }),
      "Inspect the latest value",
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    observer.disconnect();

    expect(timelineListRenderCount.count - initialTimelineListRenders).toBe(0);
    expect(messageCardRenderCount.count).toBe(initialMessageCardRenders);
    expect(
      mutations.filter((record) => question.contains(record.target)).length,
    ).toBeGreaterThan(0);
    expect(
      mutations.filter((record) => !question.contains(record.target)),
    ).toHaveLength(0);
  });

  test("refreshes the latest page and preserves relative scroll when away from the bottom", async () => {
    const history = Array.from({ length: 256 }, (_, index) => ({
      ...createOwnerMessage("Latest history " + index),
      id: "latest-history-" + index,
    }));
    const conversation = createOwnerConversation({ timelineItems: history });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);

    render(<App />);
    await waitForCoordinatorReady();
    expect(await screen.findByText("Latest history 255")).toBeVisible();
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(1);

    const timeline = screen.getByLabelText("Conversation timeline");
    Object.defineProperties(timeline, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 1200 },
      scrollTop: { configurable: true, writable: true, value: 100 },
    });
    Object.defineProperty(timeline, "scrollTo", {
      configurable: true,
      value: ({ top }: ScrollToOptions) => {
        timeline.scrollTop = top ?? 0;
      },
    });
    fireEvent.scroll(timeline);

    const newMessage = {
      ...createOwnerMessage("Latest streamed reply"),
      id: "latest-streamed-reply",
    };
    const updatedConversation = {
      ...conversation,
      messages: [...history, newMessage],
      timelineItems: [...history, newMessage],
    };
    currentEnvelope = createEnvelope(
      [withConversation(project, updatedConversation)],
      project.id,
      2,
    );
    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: project.id,
      conversationId: conversation.id,
      item: newMessage,
    });

    expect(await screen.findByText("Latest streamed reply")).toBeVisible();
    await waitFor(() => {
      expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Page 1 of 2")).toBeVisible();
      expect(timeline.scrollTop).toBe(100);
    });
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 0,
        projectId: project.id,
      },
      expect.any(AbortSignal),
    );
  });

  test("retains the loaded page until a settled turn refreshes its paged timeline", async () => {
    const message = createOwnerMessage("Before settlement");
    const conversation = createOwnerConversation({ timelineItems: [message] });
    const owner = createOwnerAgent({
      status: "Running",
      activeTurnId: "settling",
    });
    const project = createLiveProjectWithOwner({ conversation, owner });
    currentEnvelope = createEnvelope([project], project.id, 1);
    render(<App />);
    expect(await screen.findByText("Before settlement")).toBeVisible();

    const page = createDeferred<ConversationTimelinePage>();
    fetchConversationTimelineMock.mockReturnValueOnce(page.promise);
    await emitEvent({
      revision: 2,
      type: "workgroup.turnSettled",
      projectId: project.id,
      ownerId: owner.id,
      agentId: owner.id,
      turnId: "settling",
      project: withConversation(
        project,
        { ...conversation, messages: [], timelineItems: [] },
        { status: "Idle", activeTurnId: undefined },
      ),
    });
    expect(screen.getByText("Before settlement")).toBeVisible();
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(2);
    page.resolve({
      revision: 2,
      page: 0,
      pageCount: 3,
      items: [
        message,
        { ...createOwnerMessage("After settlement"), id: "final" },
      ],
    });
    expect(await screen.findByText("After settlement")).toBeVisible();
    expect(screen.getByText("Page 1 of 3")).toBeVisible();
  });

  test("keeps navigating beyond two server pages through the App page state", async () => {
    const history = Array.from({ length: 768 }, (_, index) => ({
      ...createOwnerMessage("Long history " + index),
      id: "long-history-" + index,
    }));
    const conversation = createOwnerConversation({ timelineItems: history });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    const user = userEvent.setup();

    render(<App />);
    expect(await screen.findByText("Long history 767")).toBeVisible();
    expect(screen.getByText("Page 1 of 3")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(await screen.findByText("Long history 511")).toBeVisible();
    expect(screen.getByText("Page 2 of 3")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(await screen.findByText("Long history 255")).toBeVisible();
    expect(screen.getByText("Page 3 of 3")).toBeVisible();
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 0,
        projectId: project.id,
        beforeItemId: "long-history-256",
      },
      expect.any(AbortSignal),
    );
  }, 15_000);

  test("refreshes only the active conversation page for new messages", async () => {
    const activeMessage = {
      ...createOwnerMessage("Active conversation message"),
      id: "active-conversation-message",
    };
    const inactiveMessage = {
      ...createOwnerMessage("Inactive conversation message"),
      id: "inactive-conversation-message",
    };
    const activeConversation = createOwnerConversation({
      id: "active-message-conversation",
      timelineItems: [activeMessage],
    });
    const inactiveConversation = createOwnerConversation({
      id: "inactive-message-conversation",
      timelineItems: [inactiveMessage],
    });
    const activeProject = createLiveProjectWithOwner({
      id: "active-message-project",
      conversation: activeConversation,
    });
    const inactiveProject = createLiveProjectWithOwner({
      id: "inactive-message-project",
      conversation: inactiveConversation,
    });
    currentEnvelope = createEnvelope(
      [activeProject, inactiveProject],
      activeProject.id,
      1,
    );

    render(<App />);
    await waitForCoordinatorReady();
    expect(
      await screen.findByText("Active conversation message"),
    ).toBeVisible();
    await waitFor(() =>
      expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(1),
    );

    const newMessage = {
      ...createOwnerMessage("Inactive conversation reply"),
      id: "inactive-conversation-reply",
    };
    const updatedInactiveConversation = {
      ...inactiveConversation,
      messages: [...inactiveConversation.messages, newMessage],
      timelineItems: [...inactiveConversation.timelineItems!, newMessage],
    };
    currentEnvelope = createEnvelope(
      [
        activeProject,
        withConversation(inactiveProject, updatedInactiveConversation),
      ],
      activeProject.id,
      2,
    );
    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: inactiveProject.id,
      conversationId: inactiveConversation.id,
      item: newMessage,
    });

    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(1);
  });

  test("does not request server history for a static fixture conversation", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([]);

    render(<App demoMode />);
    await waitForCoordinatorReady();
    await user.click(screen.getByRole("tab", { name: /Beacon Mobile/ }));
    expect(screen.getByLabelText("Conversation timeline")).toBeVisible();
    expect(fetchConversationTimelineMock).not.toHaveBeenCalled();

    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: "project-beacon-mobile",
      conversationId: "conversation-beacon-group",
      item: {
        ...createOwnerMessage("Static session event"),
        id: "static-session-event",
      },
    });

    expect(fetchConversationTimelineMock).not.toHaveBeenCalled();
  });

  test("refreshes the older server page count without moving its anchor", async () => {
    const user = userEvent.setup();
    const history = Array.from({ length: 512 }, (_, index) => ({
      ...createOwnerMessage("Anchored history " + index),
      id: "anchored-history-" + index,
    }));
    const conversation = createOwnerConversation({ timelineItems: history });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);

    render(<App />);
    await waitForCoordinatorReady();
    expect(await screen.findByText("Anchored history 511")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(await screen.findByText("Anchored history 0")).toBeVisible();
    expect(screen.getByText("Page 2 of 2")).toBeVisible();

    const timeline = screen.getByLabelText("Conversation timeline");
    Object.defineProperties(timeline, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 9000 },
      scrollTop: { configurable: true, writable: true, value: 320 },
    });
    fireEvent.scroll(timeline);

    const newMessage = {
      ...createOwnerMessage("Anchored history 512"),
      id: "anchored-history-512",
    };
    const updatedConversation = {
      ...conversation,
      messages: [...history, newMessage],
      timelineItems: [...history, newMessage],
    };
    currentEnvelope = createEnvelope(
      [withConversation(project, updatedConversation)],
      project.id,
      2,
    );
    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: project.id,
      conversationId: conversation.id,
      item: newMessage,
    });

    await waitFor(() => {
      expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(3);
      expect(screen.getByText("Page 2 of 3")).toBeVisible();
      expect(screen.getByText("Anchored history 255")).toBeVisible();
      expect(timeline.scrollTop).toBe(320);
    });
    expect(screen.queryByText("Anchored history 256")).toBeNull();
    expect(screen.queryByText("Anchored history 512")).toBeNull();
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 0,
        projectId: project.id,
        beforeItemId: "anchored-history-256",
      },
      expect.any(AbortSignal),
    );
  }, 10_000);

  test("refreshes the latest page after a streamed turn and preserves pinned rows", async () => {
    const history = Array.from({ length: 257 }, (_, index) => ({
      ...createOwnerMessage("Paged reply " + index),
      id: "paged-history-" + index,
    }));
    const pendingAction = createCommandApprovalAction({
      id: "paged-pending-action",
    });
    const queuedMessage: Message = {
      id: "paged-queued-message",
      authorKind: "user",
      authorLabel: "User",
      kind: "message",
      body: "Queued while the page is old",
      createdAt: "2026-11-01T00:00:00.000Z",
      deliveryStatus: "queued",
      dispatchMode: "queue",
    };
    const conversation = createOwnerConversation({
      messages: [],
      timelineItems: [pendingAction, queuedMessage],
    });
    const project = createLiveProjectWithOwner({ conversation });
    const streamedReply: Message = {
      ...createOwnerMessage("Turn arrived during page load"),
      id: "buffered-turn-reply",
    };
    currentEnvelope = createEnvelope([project], project.id, 1);
    const pageResponse = createDeferred<ConversationTimelinePage>();
    fetchConversationTimelineMock.mockImplementationOnce(
      async () => pageResponse.promise,
    );
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 2,
      items: [...history.slice(2), streamedReply],
    });
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 2,
      items: history.slice(0, 2),
    });

    render(<App />);
    await waitFor(() =>
      expect(fetchConversationTimelineMock).toHaveBeenCalledWith(
        {
          conversationId: conversation.id,
          page: 0,
          projectId: project.id,
        },
        expect.any(AbortSignal),
      ),
    );

    const updatedConversation = {
      ...conversation,
      messages: [...history, streamedReply],
      timelineItems: [...history, pendingAction, queuedMessage, streamedReply],
    };
    currentEnvelope = createEnvelope(
      [withConversation(project, updatedConversation)],
      project.id,
      2,
    );
    await emitEvent({
      revision: 2,
      type: "turn.updated",
      projectId: project.id,
      conversationId: conversation.id,
      items: [streamedReply],
      removedItemIds: [],
    });
    await act(async () => {
      pageResponse.resolve({
        revision: 1,
        page: 0,
        pageCount: 2,
        items: history.slice(1),
      });
      await pageResponse.promise;
    });

    expect(
      await screen.findByText("Turn arrived during page load"),
    ).toBeInTheDocument();
    expect(screen.getByText("Paged reply 256")).toBeInTheDocument();
    expect(screen.queryByText("Paged reply 0")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept" })).toBeEnabled();
    expect(
      within(screen.getByLabelText("Queued messages")).getByText(
        "Queued while the page is old",
      ),
    ).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(await screen.findByText("Paged reply 0")).toBeInTheDocument();
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 0,
        projectId: project.id,
        beforeItemId: "paged-history-2",
      },
      expect.any(AbortSignal),
    );

    const metadataOnlyConversation = {
      ...conversation,
      messages: [],
      timelineItems: [queuedMessage],
    };
    await emitEvent({
      revision: 3,
      type: "project.upserted",
      project: {
        ...project,
        conversations: [metadataOnlyConversation],
      },
    });
    expect(screen.getByText("Paged reply 0")).toBeInTheDocument();
    expect(
      screen.getByText("Approval request is no longer available."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Accept" }),
    ).not.toBeInTheDocument();
    await emitEvent({
      revision: 4,
      type: "action.resolved",
      projectId: project.id,
      conversationId: conversation.id,
      actionId: pendingAction.id,
    });
    expect(screen.getByText("Resolved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
    expect(fetchCoordinatorStateMock).toHaveBeenCalledTimes(1);
  }, 10_000);

  test("loads temporary conversation history with the session scope", async () => {
    const temporaryHistory: Message = {
      ...createOwnerMessage("Temporary page content"),
      id: "temporary-page-message",
    };
    const session = createTemporarySession({
      conversation: {
        id: "temporary-page-conversation",
        kind: "temporary",
        title: "Paged scratch session",
        origin: "live",
        messages: [temporaryHistory],
        timelineItems: [temporaryHistory],
      },
    });
    currentEnvelope = createEnvelope([], "", 1, [session]);

    render(<App />);

    expect(
      await screen.findByText("Temporary page content"),
    ).toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenCalledWith(
      {
        conversationId: session.conversation.id,
        page: 0,
        sessionId: session.id,
      },
      expect.any(AbortSignal),
    );
  });

  test("keeps a missing Temporary approval failed across first-page loading and session updates", async () => {
    const action = createCommandApprovalAction({ status: "responding" });
    const session = createTemporarySession();
    currentEnvelope = createEnvelope([], "", 1, [session]);
    const pageResponse = createDeferred<ConversationTimelinePage>();
    fetchConversationTimelineMock.mockReturnValueOnce(pageResponse.promise);

    render(<App />);
    expect(
      await screen.findByText("Loading conversation page..."),
    ).toBeVisible();
    await emitEvent({
      revision: 2,
      type: "temporarySession.upserted",
      session: {
        ...session,
        conversation: { ...session.conversation, timelineItems: [action] },
      },
    });
    expect(
      within(
        screen.getByRole("region", { name: "Pending conversation actions" }),
      ).getByRole("article", { name: action.title }),
    ).toBeVisible();

    await emitEvent({
      revision: 3,
      type: "temporarySession.upserted",
      session,
    });
    const reply = createOwnerMessage("Temporary history page");
    pageResponse.resolve({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [reply],
    });
    expect(await screen.findByText(reply.body)).toBeVisible();
    await emitEvent({
      revision: 4,
      type: "temporarySession.upserted",
      session,
    });

    const card = screen.getByRole("article", { name: action.title });
    expect(within(card).getByText("Failed")).toBeVisible();
    expect(
      within(card).getByText("Approval request is no longer available."),
    ).toBeVisible();
    expect(
      within(card).queryByRole("button", { name: "Accept" }),
    ).not.toBeInTheDocument();
  });

  test("does not request conversation pages while the mobile conversation view is hidden", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 844,
    });
    const message = {
      ...createOwnerMessage("Mobile page content"),
      id: "mobile-page-message",
    };
    const project = createLiveProjectWithOwner({
      name: "Mobile paged project",
      conversation: createOwnerConversation({ timelineItems: [message] }),
    });
    currentEnvelope = createEnvelope([project], project.id, 1);
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();
    expect(fetchConversationTimelineMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("tab", { name: /Mobile paged project/ }));
    await waitFor(() =>
      expect(document.querySelector(".workspace")).toHaveAttribute(
        "data-mobile-screen",
        "content",
      ),
    );
    await waitFor(() =>
      expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(1),
    );
    expect(fetchConversationTimelineMock).toHaveBeenCalledWith(
      {
        conversationId: project.conversations[0]!.id,
        page: 0,
        projectId: project.id,
      },
      expect.any(AbortSignal),
    );
  });

  test("drops a page response after the active conversation changes", async () => {
    const firstMessage = {
      ...createOwnerMessage("First project page"),
      id: "first-project-page",
    };
    const secondMessage = {
      ...createOwnerMessage("Second project page"),
      id: "second-project-page",
    };
    const firstProject = createLiveProjectWithOwner({
      id: "project-page-first",
      name: "First paged project",
      conversation: createOwnerConversation({
        id: "conversation-page-first",
        timelineItems: [firstMessage],
      }),
    });
    const secondProject = createLiveProjectWithOwner({
      id: "project-page-second",
      name: "Second paged project",
      conversation: createOwnerConversation({
        id: "conversation-page-second",
        timelineItems: [secondMessage],
      }),
    });
    currentEnvelope = createEnvelope(
      [firstProject, secondProject],
      firstProject.id,
      1,
    );
    const firstPageResponse = createDeferred<ConversationTimelinePage>();
    fetchConversationTimelineMock.mockImplementationOnce(
      async () => firstPageResponse.promise,
    );
    const user = userEvent.setup();

    render(<App />);
    await waitFor(() =>
      expect(fetchConversationTimelineMock).toHaveBeenCalledWith(
        {
          conversationId: "conversation-page-first",
          page: 0,
          projectId: firstProject.id,
        },
        expect.any(AbortSignal),
      ),
    );
    await user.click(screen.getByRole("tab", { name: /Second paged project/ }));
    expect(await screen.findByText("Second project page")).toBeInTheDocument();

    firstPageResponse.resolve({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [firstMessage],
    });
    await waitFor(() =>
      expect(screen.getByText("Second project page")).toBeInTheDocument(),
    );
    expect(screen.queryByText("First project page")).not.toBeInTheDocument();
  });

  test("reloads the selected page on reconnect without restoring history in the snapshot", async () => {
    const history: Message[] = Array.from({ length: 257 }, (_, index) => ({
      ...createOwnerMessage("Reconnect history " + index),
      id: "reconnect-history-" + index,
    }));
    const conversation = createOwnerConversation({ timelineItems: history });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 2,
      items: history.slice(1),
    });
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 2,
      items: [history[0]!],
    });
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 2,
      items: [history[0]!],
    });
    const user = userEvent.setup();

    render(<App />);
    await user.click(
      await screen.findByRole("button", { name: "Older messages" }),
    );
    expect(await screen.findByText("Page 2 of 2")).toBeInTheDocument();

    const metadataOnlyConversation = {
      ...conversation,
      messages: [],
      timelineItems: [],
    };
    currentEnvelope = createEnvelope(
      [
        {
          ...project,
          conversations: [metadataOnlyConversation],
        },
      ],
      project.id,
      2,
    );
    await act(async () => {
      await streamHandlers?.onReady(2, 2);
    });

    await waitFor(() =>
      expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(3),
    );
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 0,
        projectId: project.id,
        beforeItemId: "reconnect-history-1",
      },
      expect.any(AbortSignal),
    );
    expect(fetchCoordinatorStateMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Reconnect history 0")).toBeInTheDocument();
  });

  test("invalidates inactive pages on reconnect and refreshes after snapshot retry", async () => {
    const firstMessage = {
      ...createOwnerMessage("First cached page"),
      id: "first-cached-page",
    };
    const secondMessage = {
      ...createOwnerMessage("Second cached page"),
      id: "second-cached-page",
    };
    const secondRefreshedMessage = {
      ...createOwnerMessage("Second page refreshed on revisit"),
      id: "second-page-refreshed",
    };
    const firstConversation = createOwnerConversation({
      id: "first-cached-conversation",
      timelineItems: [firstMessage],
    });
    const secondConversation = createOwnerConversation({
      id: "second-cached-conversation",
      timelineItems: [secondMessage],
    });
    const firstProject = createLiveProjectWithOwner({
      id: "first-cached-project",
      name: "First cached project",
      conversation: firstConversation,
    });
    const secondProject = createLiveProjectWithOwner({
      id: "second-cached-project",
      name: "Second cached project",
      conversation: secondConversation,
    });
    currentEnvelope = createEnvelope(
      [firstProject, secondProject],
      firstProject.id,
      1,
    );
    const user = userEvent.setup();

    render(<App />);
    expect(await screen.findByText("First cached page")).toBeInTheDocument();
    await user.click(
      screen.getByRole("tab", { name: /Second cached project/ }),
    );
    expect(await screen.findByText("Second cached page")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /First cached project/ }));
    expect(await screen.findByText("First cached page")).toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(2);

    currentEnvelope = createEnvelope(
      [
        {
          ...firstProject,
          conversations: [
            { ...firstConversation, messages: [], timelineItems: [] },
          ],
        },
        {
          ...secondProject,
          conversations: [
            { ...secondConversation, messages: [], timelineItems: [] },
          ],
        },
      ],
      firstProject.id,
      2,
    );
    fetchCoordinatorStateMock.mockRejectedValueOnce(
      new Error("Transient reconnect snapshot failure"),
    );
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 1,
      items: [firstMessage],
    });
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 1,
      items: [secondRefreshedMessage],
    });
    await act(async () => {
      await streamHandlers?.onReady(2, 2);
    });

    await waitFor(
      () => expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(3),
      { timeout: 5000 },
    );
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: firstConversation.id,
        page: 0,
        projectId: firstProject.id,
      },
      expect.any(AbortSignal),
    );
    await user.click(
      screen.getByRole("tab", { name: /Second cached project/ }),
    );
    expect(
      await screen.findByText("Second page refreshed on revisit"),
    ).toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(4);
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: secondConversation.id,
        page: 0,
        projectId: secondProject.id,
      },
      expect.any(AbortSignal),
    );
    expect(fetchCoordinatorStateMock).toHaveBeenCalledTimes(3);
  }, 10_000);

  test("marks a missing pending approval failed when reconnect snapshot omits it", async () => {
    const reply = createOwnerMessage("History after reconnect");
    const pendingAction = createCommandApprovalAction({
      id: "approval-reconnect-action",
    });
    const conversation = createOwnerConversation({
      timelineItems: [pendingAction],
    });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [],
    });
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 1,
      items: [reply],
    });

    render(<App />);
    expect(await screen.findByRole("button", { name: "Accept" })).toBeEnabled();

    currentEnvelope = createEnvelope(
      [
        {
          ...project,
          conversations: [{ ...conversation, messages: [], timelineItems: [] }],
        },
      ],
      project.id,
      2,
    );
    await act(async () => {
      await streamHandlers?.onReady(2, 2);
    });

    expect(
      await screen.findByText("Approval request is no longer available."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Accept" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(await screen.findByText(reply.body)).toBeInTheDocument();
  });

  test("refreshes only the selected page after conversation history is replaced", async () => {
    const initialMessage = {
      ...createOwnerMessage("Before history rebuild"),
      id: "before-history-rebuild",
    };
    const rebuiltMessage = {
      ...createOwnerMessage("After history rebuild"),
      id: "after-history-rebuild",
    };
    const conversation = createOwnerConversation({
      timelineItems: [initialMessage],
    });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [initialMessage],
    });
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 3,
      page: 0,
      pageCount: 1,
      items: [rebuiltMessage],
    });

    render(<App />);
    expect(
      await screen.findByText("Before history rebuild"),
    ).toBeInTheDocument();
    await emitEvent({
      revision: 2,
      type: "conversation.historyReplaced",
      projectId: project.id,
      conversationId: conversation.id,
      scopedRevision: 7,
    });

    expect(
      await screen.findByText("After history rebuild"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Before history rebuild"),
    ).not.toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(2);
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 0,
        projectId: project.id,
      },
      expect.any(AbortSignal),
    );
  });

  test("restores the selected Owner message as the new draft and drops unavailable approvals", async () => {
    const olderMessage = {
      ...createOwnerMessage("History before selected turn"),
      id: "history-before-selected-turn",
    };
    const selectedMessage = {
      ...createUserMessage("Original Owner input", "sent"),
      id: "selected-user-message",
      clientUserMessageId: "selected-client-id",
      turnId: "selected-turn-id",
      itemId: "selected-provider-item",
    };
    const laterMessage = {
      ...createOwnerMessage("Later Owner reply"),
      id: "later-owner-reply",
    };
    const unavailableApproval = missingApprovals(
      [createCommandApprovalAction({ id: "missing-before-revert" })],
      [],
    )[0]!;
    const conversation = createOwnerConversation({
      timelineItems: [
        olderMessage,
        selectedMessage,
        unavailableApproval,
        laterMessage,
      ],
    });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [olderMessage, selectedMessage, unavailableApproval, laterMessage],
    });
    revertOwnerConversationMock.mockImplementationOnce(async () => {
      const rebuiltConversation = createOwnerConversation({
        timelineItems: [olderMessage],
      });
      currentEnvelope = createEnvelope(
        [
          {
            ...project,
            conversations: [rebuiltConversation],
          },
        ],
        project.id,
        2,
      );
      return {
        accepted: true,
        conversationId: conversation.id,
        threadId: "thread-1",
        clientUserMessageId: selectedMessage.clientUserMessageId!,
        beforeTurnId: selectedMessage.turnId!,
        restoredInput: selectedMessage.body,
        revision: 2,
      };
    });
    const user = userEvent.setup();

    render(<App />);
    expect(await screen.findByText("Later Owner reply")).toBeInTheDocument();
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "An existing unsent draft",
    );
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = screen.getByRole("dialog", {
      name: "Edit conversation message",
    });
    expect(dialog).toHaveTextContent(
      "remove its turn and all later conversation history",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Revert and edit" }),
    );

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
        "Original Owner input",
      ),
    );
    expect(revertOwnerConversationMock).toHaveBeenCalledWith("owner-1", {
      conversationId: conversation.id,
      threadId: "thread-1",
      clientUserMessageId: "selected-client-id",
    });
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Later Owner reply")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Approval request is no longer available."),
    ).not.toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      { conversationId: conversation.id, page: 0, projectId: project.id },
      expect.any(AbortSignal),
    );
  });

  test("restores a reverted message to its original conversation when selection changes in flight", async () => {
    const selectedMessage = {
      ...createUserMessage("Restored in the original conversation", "sent"),
      id: "selection-change-message",
      clientUserMessageId: "selection-change-client",
      turnId: "selection-change-turn",
      itemId: "selection-change-item",
    };
    const firstConversation = createOwnerConversation({
      id: "selection-change-conversation-a",
      title: "Owner A",
      timelineItems: [selectedMessage],
    });
    const secondConversation = createOwnerConversation({
      id: "selection-change-conversation-b",
      title: "Owner B",
      timelineItems: [],
    });
    const firstProject = createLiveProjectWithOwner({
      id: "selection-change-project-a",
      name: "Revert project A",
      conversation: firstConversation,
      owner: createOwnerAgent({
        id: "owner-a",
        conversationId: firstConversation.id,
        threadId: "thread-a",
      }),
    });
    const secondProject = createLiveProjectWithOwner({
      id: "selection-change-project-b",
      name: "Revert project B",
      conversation: secondConversation,
      owner: createOwnerAgent({
        id: "owner-b",
        conversationId: secondConversation.id,
        threadId: "thread-b",
      }),
    });
    currentEnvelope = createEnvelope(
      [firstProject, secondProject],
      firstProject.id,
      1,
    );
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [selectedMessage],
    });
    const revertResponse = createDeferred<{
      accepted: boolean;
      conversationId: string;
      threadId: string;
      clientUserMessageId: string;
      beforeTurnId: string;
      restoredInput: string;
      revision: number;
    }>();
    revertOwnerConversationMock.mockReturnValueOnce(revertResponse.promise);
    const user = userEvent.setup();

    render(<App />);
    expect(
      await screen.findByRole("button", { name: "Edit" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Revert and edit" }));
    await waitFor(() => expect(revertOwnerConversationMock).toHaveBeenCalled());

    await user.click(screen.getByRole("tab", { name: /Revert project B/ }));
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Draft for Owner B",
    );
    currentEnvelope = createEnvelope(
      [
        {
          ...firstProject,
          conversations: [
            createOwnerConversation({
              id: firstConversation.id,
              title: firstConversation.title,
              timelineItems: [],
            }),
          ],
        },
        secondProject,
      ],
      secondProject.id,
      2,
    );
    revertResponse.resolve({
      accepted: true,
      conversationId: firstConversation.id,
      threadId: "thread-a",
      clientUserMessageId: selectedMessage.clientUserMessageId!,
      beforeTurnId: selectedMessage.turnId!,
      restoredInput: selectedMessage.body,
      revision: 2,
    });

    expect(await screen.findByRole("textbox", { name: "Message" })).toHaveValue(
      "Draft for Owner B",
    );
    await user.click(screen.getByRole("tab", { name: /Revert project A/ }));
    expect(await screen.findByRole("textbox", { name: "Message" })).toHaveValue(
      "Restored in the original conversation",
    );
  });

  test("closes only current-turn async questions after an ordinary queued send and skips their answer recovery", async () => {
    const activeTurnId = "async-choice-active-turn";
    const questionMessage: Message = {
      ...createOwnerMessage("Please provide one detail"),
      id: "async-choice-message",
      turnId: activeTurnId,
      asyncQuestions: [
        {
          id: "async-choice-question",
          title: "What should the Owner inspect?",
          options: null,
        },
      ],
    };
    const conversation = createOwnerConversation({
      timelineItems: [questionMessage],
    });
    const owner = createOwnerAgent({
      status: "Running",
      activeTurnId,
    });
    const project = createLiveProjectWithOwner({ conversation, owner });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [questionMessage],
    });
    sendMessageMock.mockResolvedValueOnce({
      accepted: true,
      clientUserMessageId: "ordinary-reply-client",
      outcome: "queued",
    });
    const user = userEvent.setup();

    render(<App />);
    const question = await screen.findByRole("article", {
      name: "What should the Owner inspect?",
    });
    await user.type(
      within(question).getByRole("textbox", {
        name: "Answer: What should the Owner inspect?",
      }),
      "Inspect the request handler",
    );
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Continue with the review",
    );
    const composer = screen
      .getByRole("textbox", { name: "Message" })
      .closest("form");
    expect(composer).not.toBeNull();
    await user.click(
      within(composer as HTMLFormElement).getByRole("button", {
        name: "Queue",
      }),
    );

    expect(sendMessageMock).toHaveBeenCalledWith("owner-1", {
      body: "Continue with the review",
      clientUserMessageId: expect.any(String),
      dispatchMode: "queue",
    });
    expect(
      screen.queryByRole("article", {
        name: "What should the Owner inspect?",
      }),
    ).not.toBeInTheDocument();

    await emitEvent({
      revision: 2,
      type: "turn.updated",
      projectId: project.id,
      conversationId: conversation.id,
      agent: { ...owner, status: "Idle", activeTurnId: undefined },
      items: [],
      removedItemIds: [],
    });

    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    expect(
      screen.queryByText("> What should the Owner inspect?"),
    ).not.toBeInTheDocument();
  });

  test("syncs recovered async-choice answers into the active Composer", async () => {
    const activeTurnId = "async-choice-recovery-turn";
    const questionMessage: Message = {
      ...createOwnerMessage("Please provide one detail"),
      id: "async-choice-recovery-message",
      turnId: activeTurnId,
      asyncQuestions: [
        {
          id: "async-choice-recovery-question",
          title: "What should the Owner inspect?",
          options: null,
        },
      ],
    };
    const conversation = createOwnerConversation({
      timelineItems: [questionMessage],
    });
    const owner = createOwnerAgent({
      status: "Running",
      activeTurnId,
    });
    const project = createLiveProjectWithOwner({ conversation, owner });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [questionMessage],
    });
    const user = userEvent.setup();

    render(<App />);
    const question = await screen.findByRole("article", {
      name: "What should the Owner inspect?",
    });
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Keep this existing draft",
    );
    const answerInput = within(question).getByRole("textbox", {
      name: "Answer: What should the Owner inspect?",
    });
    await user.type(answerInput, "Inspect the request handler");
    expect(answerInput).toHaveFocus();

    await emitEvent({
      revision: 2,
      type: "turn.updated",
      projectId: project.id,
      conversationId: conversation.id,
      agent: { ...owner, status: "Idle", activeTurnId: undefined },
      items: [],
      removedItemIds: [],
    });

    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Keep this existing draft\n\n> What should the Owner inspect?\n\nInspect the request handler",
    );
  });

  test("sends async-choice replies with the Shared inputKind marker", async () => {
    const activeTurnId = "async-choice-input-kind-turn";
    const questionMessage: Message = {
      ...createOwnerMessage("Choose one value"),
      id: "async-choice-input-kind-message",
      turnId: activeTurnId,
      asyncQuestions: [
        {
          id: "async-choice-input-kind-question",
          title: "Which mode?",
          options: ["Fast", "Thorough"],
        },
      ],
    };
    const conversation = createOwnerConversation({
      timelineItems: [questionMessage],
    });
    const owner = createOwnerAgent({
      status: "Running",
      activeTurnId,
    });
    const project = createLiveProjectWithOwner({ conversation, owner });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [questionMessage],
    });
    sendMessageMock.mockResolvedValueOnce({
      accepted: true,
      clientUserMessageId: "async-answer-client",
      outcome: "accepted",
      turnId: "answer-turn",
    });
    const user = userEvent.setup();

    render(<App />);
    const question = await screen.findByRole("article", {
      name: "Which mode?",
    });
    await user.click(within(question).getByRole("button", { name: "Queue" }));

    expect(sendMessageMock).toHaveBeenCalledWith(
      "owner-1",
      expect.objectContaining({
        inputKind: "codex-async-question-reply",
        dispatchMode: "queue",
      }),
    );
    expect(
      screen.queryByRole("article", { name: "Which mode?" }),
    ).not.toBeInTheDocument();
  });

  test("async-choice Steer All drains the selected target queue before steering its answer", async () => {
    const activeTurnId = "async-choice-steer-all-turn";
    const queuedMessage: Message = {
      ...createUserMessage("Earlier queued request", "queued"),
      id: "async-choice-steer-all-queued",
      clientUserMessageId: "async-choice-steer-all-queued-client",
      dispatchMode: "queue",
    };
    const questionMessage: Message = {
      ...createOwnerMessage("Choose one value"),
      id: "async-choice-steer-all-question-message",
      turnId: activeTurnId,
      asyncQuestions: [
        {
          id: "async-choice-steer-all-question",
          title: "Which mode?",
          options: ["Fast", "Thorough"],
        },
      ],
    };
    const conversation = createOwnerConversation({
      timelineItems: [queuedMessage, questionMessage],
    });
    const owner = createOwnerAgent({ status: "Running", activeTurnId });
    const project = createLiveProjectWithOwner({ conversation, owner });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [queuedMessage, questionMessage],
    });
    steerQueuedMessagesMock.mockResolvedValueOnce([
      {
        accepted: true,
        clientUserMessageId: "async-choice-steer-all-queued-client",
        outcome: "accepted",
        turnId: "async-choice-steer-all-queued-turn",
      },
    ]);
    sendMessageMock.mockResolvedValueOnce({
      accepted: true,
      clientUserMessageId: "async-choice-steer-all-answer",
      outcome: "accepted",
      turnId: "async-choice-steer-all-answer-turn",
    });
    const user = userEvent.setup();

    render(<App />);
    const question = await screen.findByRole("article", {
      name: "Which mode?",
    });
    await user.click(
      within(question).getByRole("radio", { name: "Write an answer" }),
    );
    await user.type(
      within(question).getByRole("textbox", {
        name: "Answer: Which mode?",
      }),
      "Check the release",
    );
    await user.click(
      within(question).getByRole("button", { name: "Steer All" }),
    );

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    expect(steerQueuedMessagesMock).toHaveBeenCalledExactlyOnceWith({
      kind: "owner",
      id: owner.id,
      projectId: project.id,
    });
    expect(sendMessageMock).toHaveBeenCalledWith(
      owner.id,
      expect.objectContaining({
        body: expect.stringContaining("Check the release"),
        dispatchMode: "steer",
        inputKind: "codex-async-question-reply",
      }),
    );
    expect(steerQueuedMessagesMock.mock.invocationCallOrder[0]).toBeLessThan(
      sendMessageMock.mock.invocationCallOrder[0]!,
    );
  });

  test("discards an in-flight older page when history replacement arrives before revert response", async () => {
    const olderMessages: Message[] = Array.from(
      { length: 256 },
      (_, index) => ({
        ...createOwnerMessage("Existing history " + index),
        id: "existing-history-" + index,
      }),
    );
    const selectedMessage = {
      ...createUserMessage("Selected latest input", "sent"),
      id: "selected-latest-input",
      clientUserMessageId: "selected-latest-client",
      turnId: "selected-latest-turn",
      itemId: "selected-latest-provider-item",
    };
    const oldHistory = [...olderMessages, selectedMessage];
    const rebuiltMessage = {
      ...createOwnerMessage("Latest history after revert"),
      id: "latest-history-after-revert",
    };
    const staleOlderMessage = {
      ...createOwnerMessage("Stale older page result"),
      id: "stale-older-page-result",
    };
    const conversation = createOwnerConversation({ timelineItems: oldHistory });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 2,
      items: oldHistory.slice(1),
    });
    const staleOlderPage = createDeferred<ConversationTimelinePage>();
    fetchConversationTimelineMock.mockImplementationOnce(
      async () => staleOlderPage.promise,
    );
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 3,
      page: 0,
      pageCount: 1,
      items: [rebuiltMessage],
    });
    const revertResponse = createDeferred<{
      accepted: boolean;
      conversationId: string;
      threadId: string;
      clientUserMessageId: string;
      beforeTurnId: string;
      restoredInput: string;
      revision: number;
    }>();
    revertOwnerConversationMock.mockReturnValueOnce(revertResponse.promise);
    const user = userEvent.setup();

    render(<App />);
    await user.click(
      await screen.findByRole("button", { name: "Older messages" }),
    );
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Revert and edit" }));
    await waitFor(() => expect(revertOwnerConversationMock).toHaveBeenCalled());

    const rebuiltConversation = createOwnerConversation({
      timelineItems: [rebuiltMessage],
    });
    currentEnvelope = createEnvelope(
      [{ ...project, conversations: [rebuiltConversation] }],
      project.id,
      3,
    );
    await emitEvent({
      revision: 2,
      type: "conversation.historyReplaced",
      projectId: project.id,
      conversationId: conversation.id,
      scopedRevision: 2,
    });
    revertResponse.resolve({
      accepted: true,
      conversationId: conversation.id,
      threadId: "thread-1",
      clientUserMessageId: selectedMessage.clientUserMessageId!,
      beforeTurnId: selectedMessage.turnId!,
      restoredInput: selectedMessage.body,
      revision: 3,
    });

    expect(
      await screen.findByText("Latest history after revert"),
    ).toBeInTheDocument();
    staleOlderPage.resolve({
      revision: 2,
      page: 1,
      pageCount: 2,
      items: [staleOlderMessage],
    });
    expect(
      screen.queryByText("Stale older page result"),
    ).not.toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      { conversationId: conversation.id, page: 0, projectId: project.id },
      expect.any(AbortSignal),
    );
  }, 15_000);

  test("reloads the latest page when replacement SSE follows a successful revert response", async () => {
    const selectedMessage = {
      ...createUserMessage("Selected input before response", "sent"),
      id: "selected-before-response",
      clientUserMessageId: "selected-before-response-client",
      turnId: "selected-before-response-turn",
      itemId: "selected-before-response-provider-item",
    };
    const oldReply = {
      ...createOwnerMessage("Old reply after selected input"),
      id: "old-reply-after-selected-input",
    };
    const staleTail = {
      ...createOwnerMessage("Stale tail page"),
      id: "stale-tail-page",
    };
    const rebuiltMessage = {
      ...createOwnerMessage("Authoritative latest page"),
      id: "authoritative-latest-page",
    };
    const conversation = createOwnerConversation({
      timelineItems: [selectedMessage, oldReply],
    });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [selectedMessage, oldReply],
    });
    const staleTailPage = createDeferred<ConversationTimelinePage>();
    fetchConversationTimelineMock.mockImplementationOnce(
      async () => staleTailPage.promise,
    );
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 3,
      page: 0,
      pageCount: 1,
      items: [rebuiltMessage],
    });
    revertOwnerConversationMock.mockResolvedValueOnce({
      accepted: true,
      conversationId: conversation.id,
      threadId: "thread-1",
      clientUserMessageId: selectedMessage.clientUserMessageId!,
      beforeTurnId: selectedMessage.turnId!,
      restoredInput: selectedMessage.body,
      revision: 2,
    });
    const user = userEvent.setup();

    render(<App />);
    expect(
      await screen.findByText("Old reply after selected input"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Revert and edit" }));
    expect(await screen.findByRole("textbox", { name: "Message" })).toHaveValue(
      "Selected input before response",
    );
    await waitFor(() =>
      expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(2),
    );

    const rebuiltConversation = createOwnerConversation({
      timelineItems: [rebuiltMessage],
    });
    currentEnvelope = createEnvelope(
      [{ ...project, conversations: [rebuiltConversation] }],
      project.id,
      3,
    );
    await emitEvent({
      revision: 3,
      type: "conversation.historyReplaced",
      projectId: project.id,
      conversationId: conversation.id,
      scopedRevision: 3,
    });
    staleTailPage.resolve({
      revision: 2,
      page: 0,
      pageCount: 1,
      items: [staleTail],
    });

    expect(
      await screen.findByText("Authoritative latest page"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Stale tail page")).not.toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      { conversationId: conversation.id, page: 0, projectId: project.id },
      expect.any(AbortSignal),
    );
  });

  test("keeps Send blocked after an uncertain revert until replacement history is verified", async () => {
    const selectedMessage = {
      ...createUserMessage("Selected input may have been reverted", "sent"),
      id: "uncertain-revert-message",
      clientUserMessageId: "uncertain-revert-client",
      turnId: "uncertain-revert-turn",
      itemId: "uncertain-revert-item",
    };
    const oldReply = {
      ...createOwnerMessage("Reply after uncertain revert"),
      id: "uncertain-revert-old-reply",
    };
    const rebuiltMessage = {
      ...createOwnerMessage("History verified after uncertain revert"),
      id: "uncertain-revert-rebuilt-message",
    };
    const conversation = createOwnerConversation({
      timelineItems: [selectedMessage, oldReply],
    });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [selectedMessage, oldReply],
    });
    const firstVerificationPage = createDeferred<ConversationTimelinePage>();
    fetchConversationTimelineMock.mockImplementationOnce(
      async () => firstVerificationPage.promise,
    );
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 1,
      items: [rebuiltMessage],
    });
    revertOwnerConversationMock.mockRejectedValueOnce(
      Object.assign(new Error("History changed but refresh failed"), {
        requestOutcome: "uncertain",
      }),
    );
    const user = userEvent.setup();

    render(<App />);
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Keep this draft after uncertain revert",
    );
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Revert and edit" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "History changed but refresh failed",
    );
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();

    const rebuiltConversation = createOwnerConversation({
      timelineItems: [rebuiltMessage],
    });
    currentEnvelope = createEnvelope(
      [{ ...project, conversations: [rebuiltConversation] }],
      project.id,
      2,
    );
    await emitEvent({
      revision: 2,
      type: "conversation.historyReplaced",
      projectId: project.id,
      conversationId: conversation.id,
      scopedRevision: 2,
    });
    firstVerificationPage.resolve({
      revision: 1,
      page: 0,
      pageCount: 1,
      items: [selectedMessage, oldReply],
    });

    expect(
      await screen.findByText("History verified after uncertain revert"),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Keep this draft after uncertain revert",
    );
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  test("invalidates an inactive page when that conversation history is replaced", async () => {
    const firstMessage = {
      ...createOwnerMessage("Active project history"),
      id: "active-project-history",
    };
    const secondMessage = {
      ...createOwnerMessage("Inactive project history"),
      id: "inactive-project-history",
    };
    const rebuiltMessage = {
      ...createOwnerMessage("Inactive project rebuilt history"),
      id: "inactive-project-rebuilt-history",
    };
    const firstConversation = createOwnerConversation({
      id: "active-history-conversation",
      timelineItems: [firstMessage],
    });
    const secondConversation = createOwnerConversation({
      id: "inactive-history-conversation",
      timelineItems: [secondMessage],
    });
    const firstProject = createLiveProjectWithOwner({
      id: "active-history-project",
      name: "Active history project",
      conversation: firstConversation,
    });
    const secondProject = createLiveProjectWithOwner({
      id: "inactive-history-project",
      name: "Inactive history project",
      conversation: secondConversation,
    });
    currentEnvelope = createEnvelope(
      [firstProject, secondProject],
      firstProject.id,
      1,
    );
    const user = userEvent.setup();

    render(<App />);
    expect(
      await screen.findByText("Active project history"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("tab", { name: /Inactive history project/ }),
    );
    expect(
      await screen.findByText("Inactive project history"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("tab", { name: /Active history project/ }),
    );
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 1,
      items: [rebuiltMessage],
    });
    await emitEvent({
      revision: 2,
      type: "conversation.historyReplaced",
      projectId: secondProject.id,
      conversationId: secondConversation.id,
      scopedRevision: 4,
    });

    await user.click(
      screen.getByRole("tab", { name: /Inactive history project/ }),
    );
    expect(
      await screen.findByText("Inactive project rebuilt history"),
    ).toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(3);
  }, 10_000);

  test("drops a stale page anchor when history is rebuilt during navigation", async () => {
    const history: Message[] = Array.from({ length: 257 }, (_, index) => ({
      ...createOwnerMessage("Anchor history " + index),
      id: "anchor-history-" + index,
    }));
    const replacement = {
      ...createOwnerMessage("Rebuilt anchored page"),
      id: "rebuilt-anchor-history",
    };
    const conversation = createOwnerConversation({ timelineItems: history });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 2,
      items: history.slice(1),
    });
    const anchoredPage = createDeferred<ConversationTimelinePage>();
    fetchConversationTimelineMock.mockImplementationOnce(
      async () => anchoredPage.promise,
    );
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 1,
      items: [replacement],
    });
    const user = userEvent.setup();

    render(<App />);
    await user.click(
      await screen.findByRole("button", { name: "Older messages" }),
    );
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 0,
        projectId: project.id,
        beforeItemId: "anchor-history-1",
      },
      expect.any(AbortSignal),
    );
    await emitEvent({
      revision: 2,
      type: "conversation.historyReplaced",
      projectId: project.id,
      conversationId: conversation.id,
      scopedRevision: 5,
    });
    anchoredPage.reject(new Error("Timeline anchor not found"));

    expect(
      await screen.findByText("Rebuilt anchored page"),
    ).toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(3);
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 1,
        projectId: project.id,
      },
      expect.any(AbortSignal),
    );
  });

  test("uses the failed requested page without its stale anchor when rebuild SSE arrives later", async () => {
    const history: Message[] = Array.from({ length: 257 }, (_, index) => ({
      ...createOwnerMessage("Late rebuild history " + index),
      id: "late-rebuild-history-" + index,
    }));
    const rebuiltMessage = {
      ...createOwnerMessage("Late rebuild page result"),
      id: "late-rebuild-page-result",
    };
    const conversation = createOwnerConversation({ timelineItems: history });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id, 1);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 1,
      page: 0,
      pageCount: 2,
      items: history.slice(1),
    });
    const staleAnchorPage = createDeferred<ConversationTimelinePage>();
    fetchConversationTimelineMock.mockImplementationOnce(
      async () => staleAnchorPage.promise,
    );
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 1,
      items: [rebuiltMessage],
    });
    const user = userEvent.setup();

    render(<App />);
    await user.click(
      await screen.findByRole("button", { name: "Older messages" }),
    );
    staleAnchorPage.reject(new Error("Timeline anchor not found"));
    expect(
      await screen.findByText("Timeline anchor not found"),
    ).toBeInTheDocument();

    await emitEvent({
      revision: 2,
      type: "conversation.historyReplaced",
      projectId: project.id,
      conversationId: conversation.id,
      scopedRevision: 6,
    });

    expect(
      await screen.findByText("Late rebuild page result"),
    ).toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(3);
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 1,
        projectId: project.id,
      },
      expect.any(AbortSignal),
    );
  }, 10_000);

  test("refreshes artifacts after a same-project Worker artifact metadata upsert", async () => {
    const owner = createOwnerAgent();
    const workerConversation: Conversation = {
      id: "worker-artifact-refresh-conversation",
      kind: "worker",
      title: "Review Worker",
      origin: "live",
      agentId: "worker-artifact-refresh",
      messages: [],
      timelineItems: [],
    };
    const worker = createWorkerAgent({
      id: "worker-artifact-refresh",
      conversationId: workerConversation.id,
      parentOwnerId: owner.id,
      name: "Review Worker",
      status: "Error",
    });
    const workerRecord: Worker = {
      id: worker.id,
      ownerId: owner.id,
      clientCreateWorkerId: "worker-artifact-refresh-create",
      name: worker.name,
      task: "Submit a report",
      prompt: worker.prompt,
      presetId: worker.presetId ?? "implementation-worker",
      model: worker.model ?? "gpt-5",
      threadId: worker.threadId ?? "thread-worker-artifact-refresh",
      workspaceAccess: "workspace-write",
      status: "Error",
      createdAt: "2026-11-10T00:00:00.000Z",
      artifacts: [],
    };
    const project = createLiveProjectWithOwner({
      owner,
      agents: [owner, worker],
      conversations: [createOwnerConversation(), workerConversation],
      workers: [workerRecord],
    });
    const artifact: ArtifactDocumentMetadata = {
      ownerId: owner.id,
      workerId: worker.id,
      workerName: worker.name,
      documentName: "late-report.md",
      sourceFileName: "report.md",
      byteSize: 64,
      submittedAt: "2026-11-10T00:00:00.000Z",
    };
    let artifactAvailable = false;
    currentEnvelope = createEnvelope([project], project.id);
    fetchProjectArtifactsMock.mockImplementation(
      async (_projectId, options) => ({
        artifacts: artifactAvailable && !options?.archived ? [artifact] : [],
        archived: options?.archived ?? false,
      }),
    );

    render(<App />);
    await waitForCoordinatorReady();
    await waitFor(() => expect(fetchProjectArtifactsMock).toHaveBeenCalled());
    const initialFetchCount = fetchProjectArtifactsMock.mock.calls.length;
    expect(initialFetchCount).toBe(2);

    artifactAvailable = true;
    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: {
        ...project,
        workers: [{ ...workerRecord, artifacts: [artifact] }],
      },
    });

    await waitFor(() =>
      expect(fetchProjectArtifactsMock).toHaveBeenCalledTimes(
        initialFetchCount + 2,
      ),
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: "Expand artifacts for Review Worker",
      }),
    );
    expect(
      await screen.findByRole("button", { name: /late-report\.md/ }),
    ).toBeInTheDocument();
  });

  test("switching directly from an Artifact to Inspector keeps one panel", async () => {
    const owner = createOwnerAgent();
    const workerConversation: Conversation = {
      id: "worker-layout-conversation",
      kind: "worker",
      title: "Review Worker",
      origin: "live",
      agentId: "worker-layout",
      messages: [],
      timelineItems: [],
    };
    const worker = createWorkerAgent({
      id: "worker-layout",
      conversationId: workerConversation.id,
      parentOwnerId: owner.id,
      name: "Review Worker",
    });
    const artifact: ArtifactDocumentMetadata = {
      ownerId: owner.id,
      workerId: worker.id,
      workerName: worker.name,
      documentName: "report.md",
      sourceFileName: "report.md",
      byteSize: 32,
      submittedAt: "2026-11-10T00:00:00.000Z",
    };
    const workerRecord: Worker = {
      id: worker.id,
      ownerId: owner.id,
      clientCreateWorkerId: "worker-layout-create",
      name: worker.name,
      task: worker.task ?? "Review the layout",
      prompt: worker.prompt,
      presetId: worker.presetId ?? "implementation-worker",
      model: worker.model ?? "gpt-5",
      threadId: worker.threadId ?? "thread-worker-layout",
      workspaceAccess: "workspace-write",
      status: worker.status,
      createdAt: "2026-11-10T00:00:00.000Z",
    };
    const project = createLiveProjectWithOwner({
      owner,
      agents: [owner, worker],
      conversations: [createOwnerConversation(), workerConversation],
      workers: [{ ...workerRecord, artifacts: [artifact] }],
    });
    currentEnvelope = createEnvelope([project], project.id);
    fetchProjectArtifactsMock.mockImplementation(
      async (_projectId, options) => ({
        artifacts: options?.archived ? [] : [artifact],
        archived: options?.archived ?? false,
      }),
    );
    fetchOwnerContextMock.mockResolvedValue({
      ...({} as Awaited<ReturnType<typeof coordinator.fetchOwnerContext>>),
      target: {
        kind: "owner",
        id: owner.id,
        displayName: owner.name,
        threadId: owner.threadId,
      },
      developerInstructions: { status: "empty", records: [] },
      profilePrompt: { status: "empty", records: [] },
      applicationContext: { status: "empty", records: [] },
      runtimeInputs: { status: "empty", records: [] },
      projectMemory: { status: "empty", records: [] },
      skills: { status: "empty", records: [] },
      mcpServers: { status: "empty", records: [] },
      effectiveConfig: { status: "empty", records: [] },
      providerManagedInstructions: { status: "empty", records: [] },
    });
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(
      await screen.findByRole("button", {
        name: "Expand artifacts for Review Worker",
      }),
    );
    await user.click(screen.getByRole("button", { name: /report\.md/ }));
    expect(
      await screen.findByRole("dialog", { name: "Worker Artifact preview" }),
    ).toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: "Inspect Agent" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Agent Inspector" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Worker Artifact preview" }),
    ).not.toBeInTheDocument();
  });

  test("opens the Context Inspector and clears it when switching projects", async () => {
    const firstProject = createLiveProjectWithOwner({
      id: "project-first",
      name: "First project",
    });
    const secondProject = createLiveProjectWithOwner({
      id: "project-second",
      name: "Second project",
    });
    currentEnvelope = createEnvelope(
      [firstProject, secondProject],
      firstProject.id,
    );
    fetchOwnerContextMock.mockRejectedValue(new Error("context unavailable"));
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(
      await screen.findByRole("button", { name: "Inspect Agent" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Agent Inspector" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Second project/ }));
    expect(
      screen.queryByRole("dialog", { name: "Agent Inspector" }),
    ).not.toBeInTheDocument();
  });

  test("opens the Context Inspector for a Worker selection", async () => {
    const workerConversation: Conversation = {
      id: "worker-1-conversation",
      kind: "worker",
      title: "Implementation Worker",
      origin: "live",
      agentId: "worker-1",
      messages: [],
      timelineItems: [],
    };
    const owner = createOwnerAgent({
      id: "owner-1",
      conversationId: "owner-1-conversation",
    });
    const worker = createWorkerAgent({
      id: "worker-1",
      conversationId: workerConversation.id,
      parentOwnerId: owner.id,
    });
    const project = createLiveProjectWithOwner({
      agents: [owner, worker],
      conversations: [
        createOwnerConversation({
          agentId: owner.id,
          id: owner.conversationId,
        }),
        workerConversation,
      ],
      selection: {
        kind: "conversation",
        conversationId: workerConversation.id,
      },
    });
    currentEnvelope = createEnvelope([project], project.id);
    fetchWorkerContextMock.mockRejectedValue(new Error("context unavailable"));
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(screen.getByRole("button", { name: "Inspect Agent" }));

    expect(
      await screen.findByRole("dialog", { name: "Agent Inspector" }),
    ).toBeInTheDocument();
    expect(fetchWorkerContextMock).toHaveBeenCalledWith("worker-1", false);
  });

  test("switches to a live Worker and routes send and interrupt to that Worker", async () => {
    const workerConversation: Conversation = {
      id: "worker-1-conversation",
      kind: "worker",
      title: "Implementation Worker",
      origin: "live",
      agentId: "worker-1",
      messages: [],
      timelineItems: [],
    };
    const owner = createOwnerAgent();
    const worker = createWorkerAgent({
      status: "Running",
      activeTurnId: "worker-turn-1",
      conversationId: workerConversation.id,
      parentOwnerId: owner.id,
    });
    const project = createLiveProjectWithOwner({
      agents: [owner, worker],
      conversations: [
        createOwnerConversation({ agentId: owner.id }),
        workerConversation,
      ],
      selection: {
        kind: "conversation",
        conversationId: owner.conversationId,
      },
    });
    currentEnvelope = createEnvelope([project], project.id);
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();

    await user.click(
      screen.getByRole("button", { name: /Implementation Worker/ }),
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Implementation Worker",
    );
    expect(
      screen.getByRole("button", { name: /Implementation Worker/ }),
    ).toHaveAttribute("data-selected", "true");

    await user.type(screen.getByLabelText("Message"), "Add a focused test");
    await user.click(screen.getByRole("button", { name: "Queue" }));
    await waitFor(() =>
      expect(sendWorkerMessageMock).toHaveBeenCalledWith(
        worker.id,
        expect.objectContaining({ body: "Add a focused test" }),
      ),
    );
    expect(sendMessageMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Interrupt agent" }));
    await waitFor(() =>
      expect(interruptWorkerMock).toHaveBeenCalledWith(worker.id),
    );
    expect(coordinator.interruptOwner).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Frontend Owner/ }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Frontend Owner",
    );
  });

  test("keeps Worker selection across project updates and project tab switches", async () => {
    const workerConversation: Conversation = {
      id: "worker-selection-conversation",
      kind: "worker",
      title: "Research Worker",
      origin: "live",
      agentId: "worker-selection",
      messages: [],
      timelineItems: [],
    };
    const firstOwner = createOwnerAgent({ id: "owner-first" });
    const firstWorker = createWorkerAgent({
      id: "worker-selection",
      name: "Research Worker",
      conversationId: workerConversation.id,
      parentOwnerId: firstOwner.id,
      status: "Completed",
    });
    const firstProject = createLiveProjectWithOwner({
      id: "project-first",
      name: "First project",
      owner: firstOwner,
      agents: [firstOwner, firstWorker],
      conversations: [
        createOwnerConversation({
          id: firstOwner.conversationId,
          agentId: firstOwner.id,
          title: firstOwner.name,
        }),
        workerConversation,
      ],
    });
    const secondProject = createLiveProjectWithOwner({
      id: "project-second",
      name: "Second project",
    });
    currentEnvelope = createEnvelope(
      [firstProject, secondProject],
      firstProject.id,
    );
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(screen.getByRole("button", { name: /Research Worker/ }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Research Worker",
    );

    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: { ...firstProject, selection: { kind: "empty" } },
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Research Worker",
    );

    await user.click(screen.getByRole("tab", { name: /Second project/ }));
    await user.click(screen.getByRole("tab", { name: /First project/ }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Research Worker",
    );
  });

  test("keeps Worker approvals actionable in the selected Worker conversation", async () => {
    const action = createCommandApprovalAction({
      id: "worker-approval-action",
      threadId: "thread-worker-1",
      availableDecisions: ["accept", "decline"],
    });
    const workerConversation: Conversation = {
      id: "worker-approval-conversation",
      kind: "worker",
      title: "Implementation Worker",
      origin: "live",
      agentId: "worker-approval",
      messages: [],
      timelineItems: [action],
    };
    const owner = createOwnerAgent();
    const worker = createWorkerAgent({
      id: "worker-approval",
      conversationId: workerConversation.id,
      parentOwnerId: owner.id,
      status: "Action required",
      activeTurnId: "worker-turn-approval",
    });
    const project = createLiveProjectWithOwner({
      agents: [owner, worker],
      conversations: [
        createOwnerConversation({ agentId: owner.id }),
        workerConversation,
      ],
      selection: {
        kind: "conversation",
        conversationId: workerConversation.id,
      },
    });
    currentEnvelope = createEnvelope([project], project.id);
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();
    expect(screen.getByRole("button", { name: "Accept" })).toBeEnabled();
    expect(
      screen
        .getByLabelText("Conversation timeline")
        .contains(screen.getByRole("button", { name: "Accept" })),
    ).toBe(false);
    expect(screen.getByRole("button", { name: "Decline" })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Accept for session" }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(reportWorkerApprovalRenderMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: project.id,
          agentId: worker.id,
          conversationId: workerConversation.id,
          activeTurnId: "worker-turn-approval",
          agentStatus: "Action required",
          actionId: action.id,
          actionStatus: "pending",
          overlay: true,
          acceptButtonCount: 1,
        }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(respondActionMock).toHaveBeenCalledTimes(1));
    expect(fetchCoordinatorStateMock).toHaveBeenCalledTimes(1);

    await waitFor(() =>
      expect(respondActionMock).toHaveBeenCalledWith(
        "worker-approval-action",
        expect.objectContaining({
          actionKind: "item/commandExecution/requestApproval",
        }),
      ),
    );
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  test.each([
    ["Idle", "queued"],
    ["Running", "queued"],
    ["Error", "failed"],
  ] as const)(
    "shows a delivered Worker error in an %s Owner state with %s attention",
    async (ownerStatus, expectedTone) => {
      const user = userEvent.setup();
      const owner = createOwnerAgent({
        status: ownerStatus,
        runtimeError:
          ownerStatus === "Error" ? "Owner request failed" : undefined,
      });
      const worker = createWorkerAgent({
        status: "Error",
        runtimeError: "Worker request failed",
      });
      const workerConversation = createOwnerConversation({
        id: worker.conversationId,
        title: worker.name,
        agentId: worker.id,
      });
      const workerRecord: Worker = {
        id: worker.id,
        ownerId: owner.id,
        clientCreateWorkerId: "worker-create-1",
        name: worker.name,
        task: worker.task ?? "Apply the requested change",
        prompt: worker.prompt,
        presetId: worker.presetId ?? "implementation-worker",
        model: worker.model ?? "gpt-5",
        threadId: worker.threadId ?? "thread-worker-1",
        workspaceAccess: "workspace-write",
        status: "Error",
        createdAt: "2026-08-22T00:00:00.000Z",
      };
      const ownerConversation = createOwnerConversation({
        timelineItems: [
          {
            id: "worker-error-notice",
            authorKind: "worker",
            authorLabel: "Worker " + worker.name,
            source: {
              kind: "worker",
              name: worker.name,
              workerId: worker.id,
              workerError: true,
            },
            kind: "message",
            body: "Worker turn failed",
            createdAt: "2026-08-22T00:01:00.000Z",
            deliveryStatus: "sent",
          },
        ],
      });
      const project = createLiveProjectWithOwner({
        owner,
        agents: [owner, worker],
        conversations: [ownerConversation, workerConversation],
        workers: [workerRecord],
      });
      currentEnvelope = createEnvelope([project], project.id);

      render(<App />);
      await waitForCoordinatorReady();

      const attention = screen.getByRole("region", {
        name: "Worker attention",
      });
      await user.click(within(attention).getByText("Worker attention"));
      expect(
        within(attention).getByText("Error").closest(".badge"),
      ).toHaveAttribute("data-tone", expectedTone);
      const workerRow = within(screen.getByLabelText("Agents")).getByRole(
        "button",
        {
          name: /Implementation Worker · .* · (?:Action required|Error)/,
        },
      );
      expect(workerRow.querySelector(".status-dot")).toHaveAttribute(
        "data-status",
        expectedTone === "queued" ? "Needs Owner" : "Error",
      );
    },
  );

  test("shows Interrupted Workers with neutral status indicators", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent();
    const worker = createWorkerAgent({
      status: "Interrupted",
      name: "Interrupted Worker",
    });
    const workerConversation = createOwnerConversation({
      id: worker.conversationId,
      title: worker.name,
      agentId: worker.id,
    });
    const project = createLiveProjectWithOwner({
      owner,
      agents: [owner, worker],
      conversations: [createOwnerConversation(), workerConversation],
      workers: [
        {
          id: worker.id,
          ownerId: owner.id,
          clientCreateWorkerId: "worker-create-1",
          name: worker.name,
          task: worker.task ?? "Apply the requested change",
          prompt: worker.prompt,
          presetId: worker.presetId ?? "implementation-worker",
          model: worker.model ?? "gpt-5",
          threadId: worker.threadId ?? "thread-worker-1",
          workspaceAccess: "workspace-write",
          status: "Interrupted",
          createdAt: "2026-08-22T00:00:00.000Z",
        },
      ],
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await waitForCoordinatorReady();

    const agents = screen.getByLabelText("Agents");
    const workerRow = within(agents).getByRole("button", {
      name: /Interrupted Worker · .* · Interrupted/,
    });
    expect(workerRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Interrupted",
    );
    await user.click(workerRow);
    const workerHeader = screen
      .getByRole("heading", { name: "Interrupted Worker" })
      .closest("header");
    expect(
      within(workerHeader!).getByText("Interrupted").closest(".badge"),
    ).toHaveAttribute("data-tone", "status");
  });

  test("keeps sidebar Agent rows concise while the selected header carries details", async () => {
    const user = userEvent.setup();
    const ownerConversation = createOwnerConversation({
      id: "owner-density-conversation",
      title: "Owner Ops",
      agentId: "owner-density",
    });
    const owner = createOwnerAgent({
      id: "owner-density",
      name: "Owner Ops",
      conversationId: ownerConversation.id,
      status: "Idle",
    });
    const workerConversation: Conversation = {
      id: "worker-density-conversation",
      kind: "worker",
      title: "Test Worker",
      origin: "live",
      agentId: "worker-density",
      messages: [],
      timelineItems: [],
    };
    const worker = createWorkerAgent({
      id: "worker-density",
      name: "Test Worker",
      conversationId: workerConversation.id,
      parentOwnerId: owner.id,
      status: "Running",
      workspaceAccess: "workspace-write",
    });
    const workerRecord: Worker = {
      id: worker.id,
      ownerId: owner.id,
      clientCreateWorkerId: "worker-density-create",
      name: worker.name,
      task: "Implement a bounded task",
      prompt: worker.prompt,
      presetId: worker.presetId ?? "implementation-worker",
      model: worker.model ?? "gpt-5",
      threadId: worker.threadId ?? "thread-worker-density",
      workspaceAccess: "read-only",
      status: "Running",
      createdAt: "2026-08-22T00:00:00.000Z",
    };
    const project = createLiveProjectWithOwner({
      owner,
      agents: [owner, worker],
      conversations: [ownerConversation, workerConversation],
      workers: [workerRecord],
      selection: {
        kind: "conversation",
        conversationId: ownerConversation.id,
      },
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await waitForCoordinatorReady();

    const agents = screen.getByLabelText("Agents");
    const ownerRow = within(agents).getByRole("button", {
      name: /Owner Ops Owner · Idle/,
    });
    expect(ownerRow).toBeInTheDocument();
    expect(ownerRow).not.toHaveTextContent("Preset:");
    const ownerHeader = screen
      .getByRole("heading", { name: "Owner Ops" })
      .closest("header");
    expect(ownerHeader).not.toBeNull();
    expect(within(ownerHeader!).getByText("Idle")).toBeInTheDocument();
    expect(
      within(ownerHeader!).queryByText("Coordinate - Idle"),
    ).not.toBeInTheDocument();

    const workerRow = within(agents).getByRole("button", {
      name: /Test Worker · Implementation Worker · Working/,
    });
    expect(workerRow.querySelector(".tree-row__label")).toHaveTextContent(
      "Test Worker",
    );
    expect(
      workerRow.querySelector(".tree-row__meta--worker"),
    ).toHaveTextContent("Implementation Worker · Working");
    expect(workerRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Running",
    );
    expect(
      workerRow.querySelector(".tree-row__meta--working"),
    ).toHaveTextContent("Implementation Worker · Working");
    expect(workerRow).not.toHaveTextContent("Compact preset");
    expect(workerRow).not.toHaveTextContent("workspace-write");
    expect(workerRow).not.toHaveTextContent("released");
    await user.click(workerRow);

    const workerHeader = screen
      .getByRole("heading", { name: "Test Worker" })
      .closest("header");
    expect(workerHeader).not.toBeNull();
    expect(within(workerHeader!).getByText("Working")).toHaveAttribute(
      "data-tone",
      "working",
    );
    expect(workerHeader).toHaveTextContent(" · read-only");
    expect(workerHeader).not.toHaveTextContent("Workspace:");
    expect(workerHeader).not.toHaveTextContent("Project:");
    expect(
      within(workerHeader!).queryByText("Implement - Completed"),
    ).not.toBeInTheDocument();
  });

  test("shows working states, attention priority, and truthful Worker preset labels", async () => {
    const user = userEvent.setup();
    const catalog = createPromptCatalogSnapshot();
    fetchPromptCatalogMock.mockResolvedValueOnce({
      prompts: {
        ...catalog,
        workerPresets: [
          ...catalog.workerPresets,
          {
            id: "Release Worker",
            kind: "worker",
            name: "Release Worker",
            prompt: "Release safely.",
          },
        ],
      },
    });

    const owner = createOwnerAgent({
      id: "status-owner",
      name: "Status Owner",
    });
    const ownerConversation = createOwnerConversation({
      id: "status-owner-conversation",
      agentId: owner.id,
      title: owner.name,
    });
    const activeWorker = {
      ...createWorkerAgent({
        id: "status-active",
        name: "Active Release",
        parentOwnerId: owner.id,
        status: "Active",
        presetId: "implementation-worker",
        conversationId: "status-active-conversation",
      }),
      presetId: undefined,
    };
    const runningWorker = createWorkerAgent({
      id: "status-running",
      name: "Running Missing",
      parentOwnerId: owner.id,
      status: "Running",
      presetId: "missing-worker",
      conversationId: "status-running-conversation",
    });
    const idleWorker = createWorkerAgent({
      id: "status-idle",
      name: "Idle Custom",
      parentOwnerId: owner.id,
      status: "Idle",
      presetId: "custom",
      conversationId: "status-idle-conversation",
    });
    const attentionWorker = createWorkerAgent({
      id: "status-attention",
      name: "Attention Worker",
      parentOwnerId: owner.id,
      status: "Action required",
      presetId: "Release Worker",
      conversationId: "status-attention-conversation",
    });
    const errorWorker = createWorkerAgent({
      id: "status-error",
      name: "Error Worker",
      parentOwnerId: owner.id,
      status: "Error",
      runtimeError: "Worker request failed",
      presetId: "missing-error-worker",
      conversationId: "status-error-conversation",
    });
    const workers = [
      activeWorker,
      runningWorker,
      idleWorker,
      attentionWorker,
      errorWorker,
    ];
    const workerConversations = workers.map((worker) =>
      createOwnerConversation({
        id: worker.conversationId,
        title: worker.name,
        agentId: worker.id,
      }),
    );
    const workerRecords: Worker[] = workers.map((worker) => ({
      id: worker.id,
      ownerId: owner.id,
      clientCreateWorkerId: worker.id + "-create",
      name: worker.name,
      task: worker.task ?? "Apply the requested change",
      prompt: worker.prompt,
      presetId:
        worker.id === activeWorker.id
          ? "Release Worker"
          : (worker.presetId ?? "missing-worker"),
      model: worker.model ?? "gpt-5",
      threadId: worker.threadId ?? worker.id + "-thread",
      workspaceAccess: "workspace-write",
      status: worker.status,
      createdAt: "2026-08-22T00:00:00.000Z",
    }));
    const project = createLiveProjectWithOwner({
      owner,
      conversation: ownerConversation,
      agents: [owner, ...workers],
      conversations: [ownerConversation, ...workerConversations],
      workers: workerRecords,
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await waitForCoordinatorReady();

    const agents = screen.getByLabelText("Agents");
    const ownerRow = within(agents).getByRole("button", {
      name: /Status Owner Owner · Idle/,
    });
    expect(ownerRow).not.toHaveTextContent("Preset:");

    const activeRow = within(agents).getByRole("button", {
      name: /Active Release · Release Worker · Working/,
    });
    expect(activeRow.querySelector(".tree-row__label")).toHaveTextContent(
      "Active Release",
    );
    expect(
      activeRow.querySelector(".tree-row__meta--worker"),
    ).toHaveTextContent("Release Worker · Working");
    expect(activeRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Active",
    );
    expect(
      activeRow.querySelector(".tree-row__meta--working"),
    ).toHaveTextContent("Release Worker · Working");

    const runningRow = within(agents).getByRole("button", {
      name: /Running Missing · missing-worker · Working/,
    });
    expect(runningRow.querySelector(".tree-row__label")).toHaveTextContent(
      "Running Missing",
    );
    expect(
      runningRow.querySelector(".tree-row__meta--worker"),
    ).toHaveTextContent("missing-worker · Working");
    expect(runningRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Running",
    );
    expect(
      runningRow.querySelector(".tree-row__meta--working"),
    ).toHaveTextContent("missing-worker · Working");

    await user.click(
      within(agents).getByRole("button", { name: "Idle Worker (1)" }),
    );
    const idleRow = within(agents).getByRole("button", {
      name: /Idle Custom · Custom · Idle/,
    });
    expect(idleRow.querySelector(".tree-row__label")).toHaveTextContent(
      "Idle Custom",
    );
    expect(idleRow.querySelector(".tree-row__meta--worker")).toHaveTextContent(
      "Custom · Idle",
    );
    expect(idleRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Idle",
    );
    expect(idleRow.querySelector(".tree-row__meta--working")).toBeNull();

    const attentionRow = within(agents).getByRole("button", {
      name: /Attention Worker · Release Worker · Action required/,
    });
    expect(attentionRow.querySelector(".tree-row__label")).toHaveTextContent(
      "Attention Worker",
    );
    expect(
      attentionRow.querySelector(".tree-row__meta--worker"),
    ).toHaveTextContent("Release Worker · Action required");
    expect(attentionRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Needs Owner",
    );
    expect(attentionRow.querySelector(".tree-row__meta--working")).toBeNull();

    const errorRow = within(agents).getByRole("button", {
      name: /Error Worker · missing-error-worker · Error/,
    });
    expect(errorRow.querySelector(".tree-row__label")).toHaveTextContent(
      "Error Worker",
    );
    expect(errorRow.querySelector(".tree-row__meta--worker")).toHaveTextContent(
      "missing-error-worker · Error",
    );
    expect(errorRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Error",
    );
    expect(errorRow.querySelector(".tree-row__meta--working")).toBeNull();

    for (const [row, expectedLabel, expectedTone] of [
      [activeRow, "Active Release", "working"],
      [runningRow, "Running Missing", "working"],
      [idleRow, "Idle Custom", "status"],
      [attentionRow, "Attention Worker", "queued"],
      [errorRow, "Error Worker", "failed"],
    ] as const) {
      await user.click(row);
      const header = screen
        .getByRole("heading", { name: expectedLabel })
        .closest("header");
      expect(header).not.toBeNull();
      expect(
        within(header!).getByText(
          expectedTone === "working"
            ? "Working"
            : expectedTone === "status"
              ? "Idle"
              : expectedTone === "queued"
                ? "Action required"
                : "Error",
        ),
      ).toHaveAttribute("data-tone", expectedTone);
    }
  });

  test("keeps same-preset Workers visible and distinguishable in one line", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({ id: "same-preset-owner" });
    const ownerConversation = createOwnerConversation({
      id: owner.conversationId,
      agentId: owner.id,
      title: owner.name,
    });
    const workers = [
      createWorkerAgent({
        id: "same-preset-one",
        name: "Worker Alpha",
        parentOwnerId: owner.id,
        presetId: "implementation-worker",
        status: "Idle",
        conversationId: "same-preset-one-conversation",
      }),
      createWorkerAgent({
        id: "same-preset-two",
        name: "Worker Beta",
        parentOwnerId: owner.id,
        presetId: "implementation-worker",
        status: "Idle",
        conversationId: "same-preset-two-conversation",
      }),
    ];
    const conversations = workers.map((worker) =>
      createOwnerConversation({
        id: worker.conversationId,
        title: worker.name,
        agentId: worker.id,
        kind: "worker",
      }),
    );
    const workerRecords = workers.map((worker) => ({
      id: worker.id,
      ownerId: owner.id,
      clientCreateWorkerId: worker.id + "-create",
      name: worker.name,
      task: worker.task ?? "Apply the requested change",
      prompt: worker.prompt,
      presetId: "implementation-worker",
      model: worker.model ?? "gpt-5",
      threadId: worker.threadId ?? worker.id + "-thread",
      workspaceAccess: "workspace-write" as const,
      status:
        worker.status === "Idle" ? ("Idle" as const) : ("Running" as const),
      createdAt: "2026-08-22T00:00:00.000Z",
    }));
    const project = createLiveProjectWithOwner({
      owner,
      conversation: ownerConversation,
      agents: [owner, ...workers],
      conversations: [ownerConversation, ...conversations],
      workers: workerRecords,
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await waitForCoordinatorReady();

    const agents = screen.getByLabelText("Agents");
    await user.click(
      within(agents).getByRole("button", { name: "Idle Workers (2)" }),
    );
    const alpha = within(agents).getByRole("button", {
      name: /Worker Alpha · Implementation Worker · Idle/,
    });
    const beta = within(agents).getByRole("button", {
      name: /Worker Beta · Implementation Worker · Idle/,
    });
    expect(alpha.querySelector(".tree-row__label")).toHaveTextContent(
      "Worker Alpha",
    );
    expect(alpha.querySelector(".tree-row__meta--worker")).toHaveTextContent(
      "Implementation Worker · Idle",
    );
    expect(beta.querySelector(".tree-row__label")).toHaveTextContent(
      "Worker Beta",
    );
    expect(beta.querySelector(".tree-row__meta--worker")).toHaveTextContent(
      "Implementation Worker · Idle",
    );
  });

  test("loads Project Activity inside Inspect Agent and refreshes it", async () => {
    const project = createLiveProjectWithOwner({ memoryRevision: 1 });
    currentEnvelope = createEnvelope([project], project.id);
    fetchDiagnosticsMock.mockResolvedValue({
      records: [
        {
          timestamp: "2026-08-22T00:01:00.000Z",
          severity: "info",
          component: "runtime",
          event: "mcp.memory.operation",
          projectId: project.id,
          ownerId: "owner-1",
          threadId: "thread-1",
          operation: "create",
          actorKind: "owner",
          actorId: "owner-1",
          relativePath: "FlowMemory/decision.md",
          outcome: "succeeded",
        },
        {
          timestamp: "2026-08-22T00:02:00.000Z",
          severity: "warn",
          component: "runtime",
          event: "mcp.memory.operation",
          projectId: project.id,
          ownerId: "owner-1",
          threadId: "thread-worker-1",
          operation: "read",
          actorKind: "worker",
          actorId: "worker-1",
          relativePath: "FlowMemory/decision.md",
          outcome: "succeeded",
        },
      ],
      skippedRecordCount: 0,
      omittedRawTraceCount: 0,
      scannedByteCount: 512,
      tailWindowBytes: 256 * 1024,
    });
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(
      await screen.findByRole("button", { name: "Inspect Agent" }),
    );
    const inspector = await screen.findByRole("dialog", {
      name: "Agent Inspector",
    });
    const activity = screen.getByRole("region", { name: "Project Activity" });
    expect(fetchDiagnosticsMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ projectId: project.id }),
    );

    await user.click(within(activity).getByText("Project Activity"));
    await waitFor(() =>
      expect(fetchDiagnosticsMock).toHaveBeenCalledWith({
        projectId: project.id,
        limit: 100,
      }),
    );
    expect(
      within(activity).getAllByText(/FlowMemory\/decision\.md/),
    ).toHaveLength(2);
    expect(within(activity).getByText("create")).toBeInTheDocument();
    expect(within(activity).getByText(/Worker worker-1/)).toBeInTheDocument();

    fetchDiagnosticsMock.mockResolvedValueOnce({
      records: [
        {
          timestamp: "2026-08-22T00:03:00.000Z",
          severity: "error",
          component: "runtime",
          event: "mcp.memory.operation",
          projectId: project.id,
          ownerId: "owner-1",
          operation: "delete",
          actorKind: "owner",
          actorId: "owner-1",
          relativePath: "FlowMemory/decision.md",
          outcome: "failed",
        },
      ],
      skippedRecordCount: 0,
      omittedRawTraceCount: 0,
      scannedByteCount: 256,
      tailWindowBytes: 256 * 1024,
    });
    await user.click(
      within(activity).getByRole("button", {
        name: "Refresh Project Activity",
      }),
    );
    await waitFor(() =>
      expect(fetchDiagnosticsMock).toHaveBeenLastCalledWith({
        projectId: project.id,
        limit: 100,
      }),
    );
    expect(within(activity).getByText("Failed")).toBeInTheDocument();
    expect(inspector).toBeInTheDocument();
  });

  test("keeps historical Owner Git sync diagnostics readable in Project Activity", async () => {
    const project = createLiveProjectWithOwner();
    currentEnvelope = createEnvelope([project], project.id);
    fetchDiagnosticsMock.mockResolvedValue({
      records: [
        {
          timestamp: "2026-08-22T00:04:00.000Z",
          severity: "warn",
          component: "runtime",
          event: "mcp.owner.sync",
          projectId: project.id,
          ownerId: "owner-1",
          threadId: "thread-1",
          operation: "sync_owner_to_source",
          actorKind: "owner",
          actorId: "owner-1",
          outcome: "conflict",
          sourceBranch: "main",
          ownerBranch: "owner/frontend-owner-1234",
          sourceHeadBefore: "source-before",
          sourceHeadAfter: "source-after",
          ownerHead: "owner-head",
          memoryCommit: "memory-commit",
          changedPaths: ["FlowMemory/note.md"],
          conflicts: ["src/App.tsx"],
        },
      ],
      skippedRecordCount: 0,
      omittedRawTraceCount: 0,
      scannedByteCount: 512,
      tailWindowBytes: 256 * 1024,
    });

    render(<App />);
    await waitForCoordinatorReady();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Inspect Agent" }));
    await screen.findByRole("dialog", { name: "Agent Inspector" });
    const activity = screen.getByRole("region", { name: "Project Activity" });
    await userEvent
      .setup()
      .click(within(activity).getByText("Project Activity"));

    expect(within(activity).getByText("Conflict")).toBeInTheDocument();
    expect(
      within(activity).getByText("sync_owner_to_source"),
    ).toBeInTheDocument();
    expect(
      within(activity).getByText(/main.*owner\/frontend-owner-1234/),
    ).toBeInTheDocument();
    expect(
      within(activity).getByText(/source-before.*source-after.*owner-head/),
    ).toBeInTheDocument();
    expect(
      within(activity).getByText("Memory commit: memory-commit"),
    ).toBeInTheDocument();
    expect(
      within(activity).getByText("Changed: FlowMemory/note.md"),
    ).toBeInTheDocument();
    expect(
      within(activity).getByText("Conflicts: src/App.tsx"),
    ).toBeInTheDocument();
  });

  test("shows an explicit temporary session tab and no project sidebar", async () => {
    const session = createTemporarySession();
    currentEnvelope = createEnvelope([], "", 1, [session]);

    render(<App />);
    await waitForCoordinatorReady();

    expect(
      screen.getByRole("tab", { name: /Scratch session/ }),
    ).toHaveTextContent("Temporary");
    await userEvent
      .setup()
      .click(screen.getByRole("tab", { name: /Scratch session/ }));
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Inspect Agent" }));
    expect(
      await screen.findByRole("dialog", { name: "Agent Inspector" }),
    ).toBeInTheDocument();
    expect(fetchTemporarySessionContextMock).toHaveBeenCalledWith(
      session.id,
      false,
    );
    expect(screen.getByRole("main")).toHaveTextContent(
      "No repository, branch, worktree, or project resource",
    );
    expect(screen.getByRole("main")).toHaveTextContent(
      "Network/web search: off; local read: provider default (restriction unavailable); local write: off; sandbox: readOnly; writable roots: none",
    );
    expect(screen.queryByLabelText("Agents")).not.toBeInTheDocument();
  });

  test("switches between a Temporary session and a project as one view", async () => {
    const temporary = createTemporarySession({
      title: "Scratch only",
      status: "Not started",
      threadId: undefined,
      conversation: {
        id: "temporary-conversation-switch",
        kind: "temporary",
        title: "Scratch only",
        origin: "live",
        messages: [createUserMessage("Temporary message", "sent")],
        timelineItems: [createUserMessage("Temporary message", "sent")],
      },
    });
    const project = createLiveProjectWithOwner({
      name: "Project only",
      conversation: createOwnerConversation({
        title: "Owner conversation",
        messages: [createOwnerMessage("Project message")],
        timelineItems: [createOwnerMessage("Project message")],
      }),
    });
    currentEnvelope = createEnvelope([project], project.id, 1, [temporary]);
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(screen.getByRole("tab", { name: /Scratch only/ }));
    expect(screen.getByRole("main")).toHaveTextContent("Temporary message");
    expect(screen.getByRole("main")).toHaveTextContent("Not started");
    expect(screen.getByTitle("Model: gpt-5")).toHaveTextContent("gpt-5");
    expect(screen.getByTitle("Effort: medium")).toHaveTextContent("medium");
    expect(screen.getByTitle("Model: gpt-5")).not.toHaveTextContent("Model:");
    expect(screen.getByTitle("Effort: medium")).not.toHaveTextContent(
      "Effort:",
    );
    expect(screen.getByRole("main")).not.toHaveTextContent("Project message");
    expect(screen.queryByLabelText("Agents")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Project only/ }));
    expect(screen.getByRole("main")).toHaveTextContent("Project message");
    expect(screen.getByRole("main")).not.toHaveTextContent("Temporary message");
    expect(screen.getByRole("main")).not.toHaveTextContent(
      "No repository, branch, worktree, or project resource",
    );
    expect(screen.getByLabelText("Agents")).toBeInTheDocument();
  });

  test("creates a temporary session through the live API and exposes the three actions", async () => {
    const user = userEvent.setup();
    render(<App />);
    await waitForCoordinatorReady();

    await user.click(screen.getByRole("button", { name: "Workspace actions" }));
    expect(
      screen.getByRole("menuitem", { name: "Import Repo" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Temp Session" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Temporary Session",
    });
    expect(
      within(dialog).getByLabelText(
        /Local read access \(provider default; restriction unavailable\)/,
      ),
    ).toBeDisabled();
    expect(
      within(dialog).getByLabelText(
        /Local read access \(provider default; restriction unavailable\)/,
      ),
    ).toBeChecked();
    await user.type(
      within(dialog).getByLabelText("Session title"),
      "Quick scratch",
    );
    await user.click(screen.getByRole("button", { name: "Start session" }));

    expect(createTemporarySessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Quick scratch",
        presetKind: "owner",
        permissions: { network: false, localRead: true, localWrite: false },
      }),
    );
  });

  test("creates, restores, selects, and closes browser-local terminal tabs", async () => {
    const project = createLiveProjectWithOwner({
      id: "terminal-project",
      name: "Terminal Project",
    });
    currentEnvelope = createEnvelope([project], project.id);
    const user = userEvent.setup();
    const firstRender = render(<App />);
    await waitForCoordinatorReady();

    await user.click(screen.getByRole("button", { name: "Workspace actions" }));
    await user.click(screen.getByRole("menuitem", { name: "New Terminal" }));
    const terminalTab = await screen.findByRole("tab", { name: /Terminal 1/ });
    expect(terminalTab).toHaveAttribute("aria-selected", "true");
    expect(createTerminalSessionMock).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(localStorage.getItem("ownerflow:terminal-tabs")).toBe(
        JSON.stringify([
          { sessionId: "terminal-session-a", title: "Terminal 1" },
        ]),
      ),
    );

    await user.click(screen.getByRole("tab", { name: /Terminal Project/ }));
    expect(terminalTab).toHaveAttribute("aria-selected", "false");
    await user.click(terminalTab);
    expect(terminalTab).toHaveAttribute("aria-selected", "true");

    firstRender.unmount();
    render(<App />);
    await waitForCoordinatorReady();
    const restoredTab = await screen.findByRole("tab", {
      name: /Terminal 1/,
    });
    expect(createTerminalSessionMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Close Terminal 1" }));
    await waitFor(() =>
      expect(closeTerminalSessionMock).toHaveBeenCalledWith(
        "terminal-session-a",
      ),
    );
    expect(restoredTab).not.toBeInTheDocument();
    await waitFor(() =>
      expect(localStorage.getItem("ownerflow:terminal-tabs")).toBe("[]"),
    );
  });

  test("sends a temporary message through the live API and shows the stream state", async () => {
    const user = userEvent.setup();
    const session = createTemporarySession();
    currentEnvelope = createEnvelope([], "", 1, [session]);
    render(<App />);
    await waitForCoordinatorReady();
    await user.click(screen.getByRole("tab", { name: /Scratch session/ }));
    const input = screen.getByLabelText("Message");
    await user.type(input, "Hello temporary");
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(sendTemporarySessionMessageMock).toHaveBeenCalledWith(
      session.id,
      expect.objectContaining({ body: "Hello temporary" }),
    );
  });

  test("keeps closed sessions in the explicit resume dialog", async () => {
    const user = userEvent.setup();
    const closed = createTemporarySession({ open: false, status: "Closed" });
    currentEnvelope = createEnvelope([], "", 1, [closed]);
    render(<App />);
    await waitForCoordinatorReady();
    await user.click(screen.getByRole("button", { name: "Workspace actions" }));
    await user.click(
      screen.getByRole("menuitem", { name: "Resume Temp Session" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Resume Temporary Session" }),
    ).toHaveTextContent("Scratch session");
    await user.click(screen.getByRole("button", { name: "Resume" }));
    expect(resumeTemporarySessionMock).toHaveBeenCalledWith(
      closed.id,
      expect.objectContaining({
        clientResumeTemporarySessionId: expect.any(String),
      }),
    );
  });

  test("keeps a successful empty-session resume when the state refresh is stale", async () => {
    const user = userEvent.setup();
    const closed = createTemporarySession({
      open: false,
      status: "Closed",
      threadId: undefined,
    });
    const reopened = createTemporarySession({
      ...closed,
      open: true,
      status: "Not started",
      threadId: undefined,
    });
    currentEnvelope = createEnvelope([], "", 1, [closed]);
    resumeTemporarySessionMock.mockResolvedValueOnce({
      accepted: true,
      session: reopened,
      clientResumeTemporarySessionId: "temporary-resume-empty",
    });

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(screen.getByRole("button", { name: "Workspace actions" }));
    await user.click(
      screen.getByRole("menuitem", { name: "Resume Temp Session" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Resume Temporary Session",
    });
    await user.click(within(dialog).getByRole("button", { name: "Resume" }));

    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: /Scratch session/ }),
      ).toHaveTextContent("Temporary"),
    );
    expect(screen.getByRole("main")).toHaveTextContent("Not started");
    expect(
      screen.queryByRole("dialog", { name: "Resume Temporary Session" }),
    ).not.toBeInTheDocument();
    // The fixture envelope intentionally remains closed, modeling a stale
    // refresh response; the mutation result must still drive the visible tab.
    expect(fetchCoordinatorStateMock).toHaveBeenCalled();
  });

  test("loads a live document on selection and keeps cached content over later metadata", async () => {
    const document = createLiveMemoryDocument();
    const project = createBlankLiveProject({
      selection: { kind: "document", documentId: document.id },
      memory: [document],
    });
    currentEnvelope = createEnvelope([project], project.id);
    fetchProjectMemoryDocumentMock.mockResolvedValue({
      id: document.id,
      title: "Notes",
      markdown: "# Notes\n\nExact loaded body.",
    });

    render(<App />);

    expect(await screen.findByText("Exact loaded body.")).toBeInTheDocument();
    expect(fetchProjectMemoryDocumentMock).toHaveBeenCalledWith(
      project.id,
      document.id,
    );
    expect(fetchProjectMemoryDocumentMock).toHaveBeenCalledTimes(1);

    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: {
        ...project,
        memory: [
          {
            ...document,
            markdown: "Fabricated snapshot text",
            loadState: "unloaded",
          },
        ],
      },
    });

    expect(screen.getByText("Exact loaded body.")).toBeInTheDocument();
    expect(
      screen.queryByText("Fabricated snapshot text"),
    ).not.toBeInTheDocument();
    expect(fetchProjectMemoryDocumentMock).toHaveBeenCalledTimes(1);
  });

  test("revalidates a selected live document after a Memory revision SSE update", async () => {
    const document = createLiveMemoryDocument();
    const project = createBlankLiveProject({
      selection: { kind: "document", documentId: document.id },
      memory: [document],
    });
    currentEnvelope = createEnvelope([project], project.id);
    fetchProjectMemoryDocumentMock
      .mockResolvedValueOnce({
        id: document.id,
        title: "Notes",
        markdown: "# Notes\n\nOld body.",
      })
      .mockResolvedValueOnce({
        id: document.id,
        title: "Notes",
        markdown: "# Notes\n\nRefreshed body.",
      });

    render(<App />);
    expect(await screen.findByText("Old body.")).toBeInTheDocument();
    expect(fetchProjectMemoryDocumentMock).toHaveBeenCalledTimes(1);

    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: { ...project, memory: [{ ...document }], memoryRevision: 1 },
    });

    expect(await screen.findByText("Refreshed body.")).toBeInTheDocument();
    expect(fetchProjectMemoryDocumentMock).toHaveBeenCalledTimes(2);
  });

  test("invalidates a background project's cached Memory after its revision updates", async () => {
    const document = createLiveMemoryDocument();
    const firstProject = createBlankLiveProject({
      name: "First Live Repo",
      selection: { kind: "document", documentId: document.id },
      memory: [document],
    });
    const secondProject = createBlankLiveProject({
      id: "project-live-2",
      name: "Second Live Repo",
      repoPath: "/work/repos/second-live-repo",
      gitCommonDir: "/work/repos/second-live-repo/.git",
    });
    currentEnvelope = createEnvelope(
      [firstProject, secondProject],
      firstProject.id,
    );
    fetchProjectMemoryDocumentMock
      .mockResolvedValueOnce({
        id: document.id,
        title: "Notes",
        markdown: "# Notes\n\nOld body.",
      })
      .mockResolvedValueOnce({
        id: document.id,
        title: "Notes",
        markdown: "# Notes\n\nRefreshed body.",
      });
    const user = userEvent.setup();

    render(<App />);
    expect(await screen.findByText("Old body.")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Second Live Repo/ }));
    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: {
        ...firstProject,
        memory: [{ ...document }],
        memoryRevision: 1,
      },
    });
    await user.click(screen.getByRole("tab", { name: /First Live Repo/ }));

    expect(await screen.findByText("Refreshed body.")).toBeInTheDocument();
    expect(fetchProjectMemoryDocumentMock).toHaveBeenCalledTimes(2);
  });

  test("opens a live Memory preview drawer without replacing the conversation and reuses its cache", async () => {
    const user = userEvent.setup();
    const document = createLiveMemoryDocument({
      id: "memory-document-agents",
      name: "AGENTS.md",
      title: "Repository guidance",
      path: "AGENTS.md",
    });
    const conversation = createOwnerConversation({
      title: "Conversation remains visible",
    });
    const project = createLiveProjectWithOwner({
      selection: { kind: "conversation", conversationId: conversation.id },
      conversation,
      memory: [document],
    });
    currentEnvelope = createEnvelope([project], project.id);
    fetchProjectMemoryDocumentMock.mockResolvedValue({
      id: document.id,
      title: document.title,
      markdown:
        "# Repository guidance\n\nKeep the source checkout authoritative.",
    });

    render(<App />);
    await screen.findByRole("heading", {
      name: "Conversation remains visible",
    });

    await user.click(screen.getByRole("button", { name: "AGENTS.md" }));
    const preview = await screen.findByRole("dialog", {
      name: "Project Memory preview",
    });
    expect(preview).toHaveTextContent("AGENTS.md");
    expect(preview).toHaveTextContent("Live source");
    expect(preview).toHaveTextContent(
      "Keep the source checkout authoritative.",
    );
    expect(
      screen.getByRole("heading", { name: "Conversation remains visible" }),
    ).toBeInTheDocument();
    expect(preview).toHaveClass("memory-preview");
    expect(fetchProjectMemoryDocumentMock).toHaveBeenCalledWith(
      project.id,
      document.id,
    );
    expect(fetchProjectMemoryDocumentMock).toHaveBeenCalledTimes(1);

    await user.click(
      within(preview).getByRole("button", {
        name: "Close Project Memory preview",
      }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Project Memory preview" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Conversation remains visible" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "AGENTS.md" }));
    expect(
      await screen.findByRole("dialog", { name: "Project Memory preview" }),
    ).toHaveTextContent("Keep the source checkout authoritative.");
    expect(fetchProjectMemoryDocumentMock).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "Project Memory preview" }),
    ).not.toBeInTheDocument();
  });

  test("shows live Memory preview loading, unavailable, and empty states", async () => {
    const user = userEvent.setup();
    const document = createLiveMemoryDocument({
      id: "memory-document-empty",
      name: "empty.md",
      title: "Empty note",
      path: "FlowMemory/empty.md",
    });
    const project = createLiveProjectWithOwner({
      memory: [document],
    });
    currentEnvelope = createEnvelope([project], project.id);
    const deferred = createDeferred<{
      id: string;
      title: string;
      markdown: string;
    }>();
    deferred.promise.catch(() => undefined);
    fetchProjectMemoryDocumentMock.mockReturnValue(deferred.promise);

    render(<App />);
    await user.click(await screen.findByRole("button", { name: "empty.md" }));
    const preview = await screen.findByRole("dialog", {
      name: "Project Memory preview",
    });
    expect(
      await within(preview).findByText("Loading document..."),
    ).toBeInTheDocument();

    await act(async () => {
      deferred.reject(new Error("unavailable"));
      await deferred.promise.catch(() => undefined);
    });
    expect(await within(preview).findByRole("alert")).toHaveTextContent(
      "Document is unavailable",
    );

    await user.click(
      within(preview).getByRole("button", {
        name: "Close Project Memory preview",
      }),
    );
    const emptyDocument = createLiveMemoryDocument({
      id: "memory-document-empty-body",
      name: "empty-body.md",
      title: "Empty body",
      path: "FlowMemory/empty-body.md",
    });
    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: { ...project, memory: [emptyDocument] },
    });
    fetchProjectMemoryDocumentMock.mockResolvedValueOnce({
      id: emptyDocument.id,
      title: emptyDocument.title,
      markdown: "",
    });
    await user.click(
      await screen.findByRole("button", { name: "empty-body.md" }),
    );
    expect(
      await screen.findByText("This document is empty."),
    ).toBeInTheDocument();
  });

  test("shows loading and unavailable states for a live document", async () => {
    const document = createLiveMemoryDocument({
      id: "memory-document-broken",
      name: "broken.md",
      title: "Broken document",
    });
    const project = createBlankLiveProject({
      selection: { kind: "document", documentId: document.id },
      memory: [document],
    });
    currentEnvelope = createEnvelope([project], project.id);
    const deferred = createDeferred<{
      id: string;
      title: string;
      markdown: string;
    }>();
    deferred.promise.catch(() => undefined);
    fetchProjectMemoryDocumentMock.mockReturnValue(deferred.promise);

    render(<App />);

    expect(await screen.findByText("Loading document...")).toBeInTheDocument();
    deferred.reject(new Error("server detail must stay out of the UI"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Document is unavailable",
    );
  });

  test("loads file directories lazily and chooses preview from content response", async () => {
    const user = userEvent.setup();
    const project = createBlankLiveProject();
    currentEnvelope = createEnvelope([project], project.id);
    const readme = {
      kind: "file" as const,
      name: "README.md",
      path: "docs/README.md",
      sizeBytes: 10,
    };
    fetchProjectResourceListingMock
      .mockResolvedValueOnce({
        path: "",
        entries: [{ kind: "directory", name: "docs", path: "docs" }],
      })
      .mockResolvedValueOnce({
        path: "docs",
        entries: [
          readme,
          {
            kind: "file",
            name: "notes.txt",
            path: "docs/notes.txt",
            sizeBytes: 12,
          },
        ],
      });
    const markdown = new Blob(["# Project notes\n"], {
      type: "text/markdown",
    });
    fetchProjectResourceContentMock
      .mockResolvedValueOnce({
        kind: "content",
        blob: markdown,
        modifiedAt: new Date(2026, 11, 22, 10, 11, 12).toISOString(),
      })
      .mockRejectedValueOnce(
        new Error("File contents are not supported for preview"),
      );

    render(<App />);
    await user.click(await screen.findByRole("tab", { name: "Files" }));
    await screen.findByRole("button", { name: "docs" });
    expect(fetchProjectResourceListingMock).toHaveBeenCalledWith(
      project.id,
      "",
    );

    await user.click(screen.getByRole("button", { name: "Expand docs" }));
    await screen.findByRole("button", {
      name: "README.md, 10 B",
    });
    expect(fetchProjectResourceListingMock).toHaveBeenLastCalledWith(
      project.id,
      "docs",
    );
    expect(
      screen.getByRole("button", { name: "notes.txt, 12 B" }),
    ).toBeEnabled();
    expect(fetchProjectResourceContentMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "README.md, 10 B" }));
    expect(await screen.findByText("Project notes")).toBeInTheDocument();
    expect(screen.getByText("16 B · 26-12-22 10:11:12")).toBeInTheDocument();
    expect(fetchProjectResourceContentMock).toHaveBeenCalledWith(project.id, {
      path: "docs/README.md",
    });

    await user.click(screen.getByRole("button", { name: "notes.txt, 12 B" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "File contents are not supported for preview",
    );
    expect(fetchProjectResourceContentMock).toHaveBeenLastCalledWith(
      project.id,
      {
        path: "docs/notes.txt",
      },
    );
  });

  test("opens an Owner Markdown image link outside the repository in the file preview", async () => {
    const user = userEvent.setup();
    const message: Message = {
      id: "owner-image-message",
      authorKind: "owner",
      authorLabel: "Gameplay Owner",
      kind: "message",
      body: "[Gameplay](/tmp/codex/railway/gameplay.png)",
      createdAt: "2026-11-25T00:00:00.000Z",
      deliveryStatus: "sent",
    };
    const conversation = createOwnerConversation({ timelineItems: [message] });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id);
    fetchProjectResourceContentMock.mockResolvedValue({
      kind: "content",
      blob: new Blob([new Uint8Array([137, 80, 78, 71])], {
        type: "image/png",
      }),
    });
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const createObjectUrl = vi.fn(() => "blob:gameplay-image");
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectUrl,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectUrl,
    });

    try {
      render(<App />);
      await user.click(await screen.findByRole("button", { name: "Gameplay" }));

      expect(
        await screen.findByRole("dialog", { name: "Project file preview" }),
      ).toBeInTheDocument();
      expect(
        await screen.findByRole("img", { name: "gameplay.png" }),
      ).toHaveAttribute("src", "blob:gameplay-image");
      expect(fetchProjectResourceContentMock).toHaveBeenCalledWith(project.id, {
        path: "/tmp/codex/railway/gameplay.png",
      });
      expect(createObjectUrl).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      if (originalCreateObjectUrl) {
        Object.defineProperty(URL, "createObjectURL", {
          configurable: true,
          value: originalCreateObjectUrl,
        });
      } else {
        Reflect.deleteProperty(URL, "createObjectURL");
      }
      if (originalRevokeObjectUrl) {
        Object.defineProperty(URL, "revokeObjectURL", {
          configurable: true,
          value: originalRevokeObjectUrl,
        });
      } else {
        Reflect.deleteProperty(URL, "revokeObjectURL");
      }
    }
  });

  test("opens the original file for an absolute document link without showing the path in preview", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    });
    const relativePath = "FlowMemory/railway/signals-and-trial-runs.md";
    const worktreePath = "/home/tester/worktrees/gameplay";
    const referencePath = worktreePath + "/" + relativePath;
    const message: Message = {
      id: "owner-source-message",
      authorKind: "worker",
      authorLabel: "Implementation Worker",
      kind: "message",
      body: `[${referencePath}](${referencePath}:9)`,
      createdAt: "2026-11-25T00:00:00.000Z",
      deliveryStatus: "sent",
    };
    const ownerConversation = createOwnerConversation({
      id: "owner-source-conversation",
      title: "Gameplay Owner",
      agentId: "owner-1",
    });
    const conversation: Conversation = {
      id: "worker-source-conversation",
      kind: "worker",
      title: "Implementation Worker",
      origin: "live",
      agentId: "worker-1",
      messages: [message],
      timelineItems: [message],
    };
    const owner = createOwnerAgent({
      name: ownerConversation.title,
      conversationId: ownerConversation.id,
      worktreePath,
    });
    const worker = createWorkerAgent({
      id: "worker-1",
      name: "Implementation Worker",
      conversationId: conversation.id,
      parentOwnerId: owner.id,
      worktreePath: "/work/other-worker-root",
    });
    const reviewConversation = createOwnerConversation({
      id: "review-conversation",
      title: "Review Owner",
      agentId: "owner-review",
      timelineItems: [
        {
          ...message,
          id: "review-source-message",
          authorKind: "owner",
          authorLabel: "Review Owner",
        },
      ],
    });
    const reviewOwner = createOwnerAgent({
      id: reviewConversation.agentId,
      name: reviewConversation.title,
      conversationId: reviewConversation.id,
      worktreePath: "/home/tester/worktrees/review",
    });
    const project = createLiveProjectWithOwner({
      conversation: ownerConversation,
      owner,
      repoPath: "/home/tester/source",
      selection: { kind: "conversation", conversationId: conversation.id },
      conversations: [ownerConversation, conversation, reviewConversation],
      agents: [owner, worker, reviewOwner],
    });
    currentEnvelope = createEnvelope([project], project.id);
    currentEnvelope.state.homeDirectory = "/home/tester";
    fetchProjectTextReferenceContentMock
      .mockResolvedValueOnce({
        kind: "confirmation-required",
        confirmation: {
          confirmationRequired: true,
          path: referencePath,
          sizeBytes: 1_000_001,
          modifiedAt: new Date(2026, 11, 22, 10, 11, 12).toISOString(),
        },
      })
      .mockResolvedValueOnce({
        kind: "content",
        blob: new Blob(["\n".repeat(8) + "# Signal trial runs"], {
          type: "text/markdown",
        }),
        modifiedAt: new Date(2026, 11, 22, 10, 11, 12).toISOString(),
      });

    render(<App />);
    await user.click(
      await screen.findByRole("button", {
        name: /Implementation Worker/,
      }),
    );
    const referenceButton = await screen.findByRole("button", {
      name: "@1/" + relativePath,
    });
    expect(referenceButton).toHaveAttribute("title", referencePath);
    await user.click(referenceButton);

    await waitFor(() =>
      expect(fetchProjectTextReferenceContentMock).toHaveBeenCalledWith(
        project.id,
        { path: referencePath },
      ),
    );
    const preview = await screen.findByRole("dialog", {
      name: "Project file preview",
    });
    expect(
      within(preview).getByText("976.6 KB · 26-12-22 10:11:12"),
    ).toBeInTheDocument();
    await user.click(
      await screen.findByRole("button", { name: "Load 1000001 bytes" }),
    );
    expect(
      await within(preview).findByText("27 B · 26-12-22 10:11:12"),
    ).toBeInTheDocument();
    expect(within(preview).queryByText(referencePath)).not.toBeInTheDocument();
    const heading = await within(preview).findByRole("heading", {
      name: "Signal trial runs",
    });
    expect(heading).toHaveAttribute("data-source-line", "9");
    await waitFor(() =>
      expect(scrollIntoView.mock.contexts).toContain(heading),
    );
    expect(fetchProjectTextReferenceContentMock).toHaveBeenNthCalledWith(
      2,
      project.id,
      {
        path: referencePath,
        confirmedSizeBytes: 1_000_001,
      },
    );

    await user.click(screen.getByRole("button", { name: /Review Owner/ }));
    expect(
      await screen.findByRole("button", {
        name: "~/worktrees/gameplay/" + relativePath,
      }),
    ).toHaveAttribute("title", referencePath);
    expect(
      screen.queryByRole("dialog", { name: "Project file preview" }),
    ).not.toBeInTheDocument();
  });

  test("opens a Mermaid fence in the project resource preview", async () => {
    const user = userEvent.setup();
    const message: Message = {
      id: "owner-mermaid-message",
      authorKind: "owner",
      authorLabel: "Gameplay Owner",
      kind: "message",
      body: "```mermaid\ngraph TD\n  A-->B\n```",
      createdAt: "2026-11-25T00:00:00.000Z",
      deliveryStatus: "sent",
    };
    const conversation = createOwnerConversation({ timelineItems: [message] });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await user.click(
      await screen.findByRole("button", {
        name: "Open Mermaid diagram preview",
      }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Mermaid diagram preview" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("img", { name: "Mermaid diagram" }),
    ).toBeInTheDocument();
    expect(fetchProjectResourceContentMock).not.toHaveBeenCalled();
  });

  test("reconfirms the server's new exact size before reading a changed file", async () => {
    const user = userEvent.setup();
    const project = createBlankLiveProject();
    currentEnvelope = createEnvelope([project], project.id);
    fetchProjectResourceListingMock.mockResolvedValue({
      path: "",
      entries: [
        {
          kind: "file",
          name: "large.md",
          path: "large.md",
          sizeBytes: 1_000_001,
        },
      ],
    });
    fetchProjectResourceContentMock
      .mockResolvedValueOnce({
        kind: "confirmation-required",
        confirmation: {
          confirmationRequired: true,
          path: "large.md",
          sizeBytes: 1_000_001,
          modifiedAt: "2026-12-22T10:11:12.000Z",
        },
      })
      .mockResolvedValueOnce({
        kind: "confirmation-required",
        confirmation: {
          confirmationRequired: true,
          path: "large.md",
          sizeBytes: 1_000_002,
          modifiedAt: "2026-12-22T10:11:13.000Z",
        },
      })
      .mockResolvedValueOnce({
        kind: "content",
        blob: new Blob(["Confirmed contents."], { type: "text/plain" }),
        modifiedAt: "2026-12-22T10:11:14.000Z",
      });

    render(<App />);
    await user.click(await screen.findByRole("tab", { name: "Files" }));
    await user.click(
      await screen.findByRole("button", { name: "large.md, 976.6 KB" }),
    );
    expect(
      await screen.findByRole("button", { name: "Load 1000001 bytes" }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Load 1000001 bytes" }),
    );
    expect(
      await screen.findByRole("button", { name: "Load 1000002 bytes" }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Load 1000002 bytes" }),
    );

    expect(await screen.findByText("Confirmed contents.")).toBeInTheDocument();
    expect(fetchProjectResourceContentMock).toHaveBeenNthCalledWith(
      1,
      project.id,
      {
        path: "large.md",
      },
    );
    expect(fetchProjectResourceContentMock).toHaveBeenNthCalledWith(
      2,
      project.id,
      {
        path: "large.md",
        confirmedSizeBytes: 1_000_001,
      },
    );
    expect(fetchProjectResourceContentMock).toHaveBeenNthCalledWith(
      3,
      project.id,
      {
        path: "large.md",
        confirmedSizeBytes: 1_000_002,
      },
    );
  });

  test("keeps a live empty memory tree empty", async () => {
    const liveProject = createBlankLiveProject();
    currentEnvelope = createEnvelope([liveProject], liveProject.id);

    render(<App />);
    expect(
      await screen.findByText("No Markdown material yet."),
    ).toBeInTheDocument();
    expect(fetchProjectMemoryDocumentMock).not.toHaveBeenCalled();
  });

  test("persists project stages through HTTP and follows canonical project SSE updates", async () => {
    const user = userEvent.setup();
    const firstProject = createBlankLiveProject({ name: "First Stage Repo" });
    const secondProject = createBlankLiveProject({
      id: "project-live-2",
      name: "Second Stage Repo",
      repoPath: "/work/repos/second-stage-repo",
      gitCommonDir: "/work/repos/second-stage-repo/.git",
    });
    currentEnvelope = createEnvelope(
      [firstProject, secondProject],
      firstProject.id,
    );
    updateProjectDevelopmentStageMock
      .mockResolvedValueOnce({ developmentStage: "mvp" })
      .mockResolvedValueOnce({ developmentStage: null });

    render(<App />);
    const stage = await screen.findByLabelText("Development stage");
    expect(stage).toHaveValue("");

    await user.selectOptions(stage, "mvp");
    expect(updateProjectDevelopmentStageMock).toHaveBeenCalledWith(
      firstProject.id,
      "mvp",
    );
    expect(stage).toHaveValue("");

    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: { ...firstProject, developmentStage: "mvp" },
    });
    expect(screen.getByLabelText("Development stage")).toHaveValue("mvp");

    await user.click(screen.getByRole("tab", { name: /Second Stage Repo/ }));
    expect(screen.getByLabelText("Development stage")).toHaveValue("");

    await user.click(screen.getByRole("tab", { name: /First Stage Repo/ }));
    await user.selectOptions(screen.getByLabelText("Development stage"), "");
    expect(updateProjectDevelopmentStageMock).toHaveBeenLastCalledWith(
      firstProject.id,
      null,
    );
    await emitEvent({
      revision: 3,
      type: "project.upserted",
      project: { ...firstProject, developmentStage: null },
    });
    expect(screen.getByLabelText("Development stage")).toHaveValue("");
  });

  test("shows a project-scoped stage save error without rejecting the UI event", async () => {
    const user = userEvent.setup();
    const project = createBlankLiveProject({ name: "Stage Error Repo" });
    currentEnvelope = createEnvelope([project], project.id);
    updateProjectDevelopmentStageMock.mockRejectedValueOnce(
      new Error("stage save failed"),
    );

    render(<App />);
    await user.selectOptions(
      await screen.findByLabelText("Development stage"),
      "mmp",
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "stage save failed",
    );
  });

  test("does not fetch fixture documents in explicit demo mode", async () => {
    currentEnvelope = createEnvelope([]);
    render(<App demoMode />);
    expect(await screen.findByRole("main")).toHaveTextContent(
      "Workspace model",
    );
    expect(fetchProjectMemoryDocumentMock).not.toHaveBeenCalled();
  });

  test("explicit demo mode keeps fixture projects Demo while a live snapshot is Live", async () => {
    const user = userEvent.setup();
    const liveProject = createLiveProjectWithOwner({
      name: "Live Repo",
    });
    currentEnvelope = createEnvelope([liveProject], liveProject.id);

    render(<App demoMode />);

    const liveTab = await screen.findByRole("tab", { name: /Live Repo/ });
    expect(liveTab.textContent?.trim()).toBe("Live Repo");
    expect(screen.getByRole("tab", { name: /Acme Console/ })).toHaveTextContent(
      "Demo",
    );

    await user.click(screen.getByRole("tab", { name: /Live Repo/ }));
    await user.click(screen.getByRole("tab", { name: "Files" }));
    expect(await screen.findByText("No files in this folder.")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: /Acme Console/ }));

    expect(screen.getByRole("main")).toHaveTextContent("Sample data");
    expect(
      screen.queryByRole("tab", { name: "Files" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Project Memory" }),
    ).toBeInTheDocument();
  });

  test("shows independent source and Owner worktree Git status", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({
      gitStatus: {
        path: "/work/repos/live-repo",
        availability: "available",
        branch: "main",
        currentHead: null,
        shortHead: null,
        clean: true,
        changedPaths: [],
      },
      owner: createOwnerAgent({
        worktreeStatus: {
          path: "/tmp/ownerflow/worktree",
          availability: "available",
          branch: "owner/frontend-owner-1234",
          currentHead: "abcdef1234567890abcdef1234567890abcdef12",
          shortHead: "abcdef1",
          clean: false,
          changedPaths: [" M src/App.tsx", "?? notes.txt"],
        },
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const settings = await openOwnerSettings(user);
    const gitStatus = within(settings).getByRole("region", {
      name: "Git status",
    });
    expect(gitStatus.querySelector("details")).not.toHaveAttribute("open");
    await user.click(within(gitStatus).getByText("Git status"));
    expect(gitStatus.querySelector("details")).toHaveAttribute("open");
    expect(gitStatus).toHaveTextContent("Source checkout");
    expect(gitStatus).toHaveTextContent("No commits yet");
    expect(gitStatus).toHaveTextContent("Changed paths (2)");
    expect(gitStatus).not.toHaveTextContent("notes.txt");
    const changedPathsToggle = within(gitStatus).getByRole("button", {
      name: "Changed paths (2)",
    });
    expect(changedPathsToggle).toHaveAttribute("aria-expanded", "false");
    await user.click(changedPathsToggle);
    expect(changedPathsToggle).toHaveAttribute("aria-expanded", "true");
    expect(gitStatus).toHaveTextContent("notes.txt");
    expect(gitStatus).toHaveTextContent("owner/frontend-owner-1234");
    await user.click(changedPathsToggle);
    expect(changedPathsToggle).toHaveAttribute("aria-expanded", "false");
    expect(gitStatus).not.toHaveTextContent("notes.txt");

    await emitEvent({
      revision: 2,
      type: "runtime.changed",
      runtime: { status: "ready", message: "Coordinator ready" },
    });
    expect(gitStatus.querySelector("details")).toHaveAttribute("open");
  });

  test("selects a local project default branch through project settings", async () => {
    const user = userEvent.setup();
    const project = createBlankLiveProject({ defaultBranch: "main" });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    await user.click(
      await screen.findByRole("heading", { name: "Project settings" }),
    );
    const branchSelect = await screen.findByRole("combobox", {
      name: "Default target branch",
    });
    await waitFor(() => {
      expect(fetchProjectGitBranchesMock).toHaveBeenCalledWith(project.id);
      expect(
        within(branchSelect).getByRole("option", { name: "release/next" }),
      ).toBeInTheDocument();
    });
    await user.selectOptions(branchSelect, "release/next");

    await waitFor(() =>
      expect(updateProjectDefaultBranchMock).toHaveBeenCalledWith(
        project.id,
        "release/next",
      ),
    );
  });

  test("refreshes local branch choices when project settings reopen and retry", async () => {
    const user = userEvent.setup();
    fetchProjectGitBranchesMock
      .mockResolvedValueOnce({
        branches: ["main", "release/old"],
        defaultBranch: "main",
      })
      .mockResolvedValueOnce({
        branches: ["main", "release/opened"],
        defaultBranch: "main",
      })
      .mockResolvedValueOnce({
        branches: ["main", "release/retry"],
        defaultBranch: "main",
      });
    const project = createLiveProjectWithOwner({
      defaultBranch: "main",
      defaultBranchError: "Saved branch could not be restored",
    });
    currentEnvelope = createEnvelope([project], project.id);
    render(<App />);

    await waitFor(() =>
      expect(fetchProjectGitBranchesMock).toHaveBeenCalledTimes(1),
    );
    await user.click(
      await screen.findByRole("heading", { name: "Project settings" }),
    );
    const branchSelect = await screen.findByRole("combobox", {
      name: "Default target branch",
    });
    await waitFor(() =>
      expect(
        within(branchSelect).getByRole("option", { name: "release/opened" }),
      ).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: "Retry checkout" }));
    await waitFor(() => {
      expect(fetchProjectGitBranchesMock).toHaveBeenCalledTimes(3);
      expect(updateProjectDefaultBranchMock).toHaveBeenCalledWith(
        project.id,
        "main",
      );
    });
    await waitFor(() =>
      expect(
        within(branchSelect).getByRole("option", { name: "release/retry" }),
      ).toBeInTheDocument(),
    );
  });

  test("opens the workspace Diff Review tab and submits its displayed review", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({
      defaultBranch: "main",
      gitStatus: {
        path: "/work/repos/live-repo",
        availability: "available",
        branch: "main",
        currentHead: "1111111111111111111111111111111111111111",
        shortHead: "1111111",
        clean: true,
        changedPaths: [],
      },
      owner: createOwnerAgent({
        status: "Idle",
        worktreeStatus: {
          path: "/tmp/ownerflow/worktree",
          availability: "available",
          branch: "owner/frontend-owner-1234",
          currentHead: "2222222222222222222222222222222222222222",
          shortHead: "2222222",
          clean: true,
          changedPaths: [],
        },
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    const settings = await openOwnerSettings(user);
    const gitStatus = within(settings).getByRole("region", {
      name: "Git status",
    });
    await user.click(within(gitStatus).getByText("Git status"));
    await user.click(
      within(gitStatus).getByRole("button", { name: "Preview Diff" }),
    );

    const reviewTab = await screen.findByRole("tab", { name: "Diff Review" });
    expect(reviewTab).toHaveAttribute("aria-selected", "true");
    const diffReview = screen.getByRole("main", { name: "Diff Review" });
    expect(await within(diffReview).findByText(/Review ready/)).toBeVisible();
    expect(diffReview).toHaveTextContent("owner change");
    await user.click(
      within(diffReview).getByRole("button", { name: "Merge into main" }),
    );

    await waitFor(() =>
      expect(mergeOwnerToDefaultBranchMock).toHaveBeenCalledWith(
        project.id,
        "owner-1",
        {
          reviewId: "review-clean-1",
          targetBranch: "main",
          reviewedTargetHead: "1111111111111111111111111111111111111111",
          reviewedOwnerHead: "2222222222222222222222222222222222222222",
        },
      ),
    );
    expect(
      await within(diffReview).findByText("Owner changes merged into main"),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close Diff Review" }));
    expect(screen.getByRole("tab", { name: "Live Repo" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("opens source Owner Changes in the shared checkout without a merge action", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({
      gitStatus: {
        path: "/work/repos/live-repo",
        availability: "available",
        branch: "main",
        currentHead: "current-head",
        shortHead: "current",
        clean: false,
        changedPaths: ["shared.txt"],
      },
      owner: createOwnerAgent({
        worktreeOrigin: "source",
        worktreePath: "/work/repos/live-repo",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    const settings = await openOwnerSettings(user);
    const changes = within(settings).getByRole("region", { name: "Changes" });
    await user.click(
      within(changes).getByRole("button", { name: "View Changes" }),
    );

    const changesTab = await screen.findByRole("tab", { name: "Changes" });
    expect(changesTab).toHaveAttribute("aria-selected", "true");
    const panel = screen.getByRole("main", { name: "Changes" });
    expect(await within(panel).findByText("shared change")).toBeVisible();
    expect(panel).toHaveTextContent("Created at created-head");
    expect(panel).toHaveTextContent("Current current-head");
    expect(panel).not.toHaveTextContent("Diff against");
    expect(
      within(panel).queryByRole("button", { name: /Merge/ }),
    ).not.toBeInTheDocument();
    expect(fetchOwnerCheckoutChangesMock).toHaveBeenCalledWith(
      project.id,
      project.agents[0]?.id,
    );
    expect(mergeOwnerToDefaultBranchMock).not.toHaveBeenCalled();
  });

  test("retargets the singleton Diff Review tab to a second Owner", async () => {
    const user = userEvent.setup();
    const ownerAConversation = createOwnerConversation({
      id: "owner-a-conversation",
      agentId: "owner-a",
      title: "Owner A",
      timelineItems: [],
    });
    const ownerA = createOwnerAgent({
      id: "owner-a",
      name: "Owner A",
      conversationId: ownerAConversation.id,
      branch: "owner/a",
      worktreeStatus: {
        path: "/tmp/owner-a",
        availability: "available",
        branch: "owner/a",
        currentHead: "owner-a-head",
        shortHead: "owner-a",
        clean: true,
        changedPaths: [],
      },
    });
    const projectA = createLiveProjectWithOwner({
      id: "project-a",
      name: "Repo A",
      conversation: ownerAConversation,
      owner: ownerA,
      defaultBranch: "main",
      gitStatus: {
        path: "/repo-a",
        availability: "available",
        branch: "main",
        currentHead: "target-a-head",
        shortHead: "target-a",
        clean: true,
        changedPaths: [],
      },
    });
    const ownerBConversation = createOwnerConversation({
      id: "owner-b-conversation",
      agentId: "owner-b",
      title: "Owner B",
      timelineItems: [],
    });
    const ownerB = createOwnerAgent({
      id: "owner-b",
      name: "Owner B",
      conversationId: ownerBConversation.id,
      branch: "owner/b",
      worktreeStatus: {
        path: "/tmp/owner-b",
        availability: "available",
        branch: "owner/b",
        currentHead: "owner-b-head",
        shortHead: "owner-b",
        clean: true,
        changedPaths: [],
      },
    });
    const projectB = createLiveProjectWithOwner({
      id: "project-b",
      name: "Repo B",
      repoPath: "/repo-b",
      conversation: ownerBConversation,
      owner: ownerB,
      defaultBranch: "main",
      gitStatus: {
        path: "/repo-b",
        availability: "available",
        branch: "main",
        currentHead: "target-b-head",
        shortHead: "target-b",
        clean: true,
        changedPaths: [],
      },
    });
    fetchOwnerDiffPreviewMock.mockImplementation(
      async (projectId, ownerId) => ({
        targetBranch: "main",
        targetHead: projectId + "-target-head",
        ownerHead: ownerId + "-head",
        sourceClean: true,
        ownerClean: true,
        targetInOwnerHistory: true,
        mergeReady: true,
        reviewId: "review-" + ownerId,
        diff: [
          "=== Committed: target base -> Owner head ===",
          "diff --git a/src/app.ts b/src/app.ts",
          "--- a/src/app.ts",
          "+++ b/src/app.ts",
          "@@ -1 +1 @@",
          "-before",
          "+" +
            (ownerId === "owner-a"
              ? "first owner content"
              : "second owner content"),
        ].join("\n"),
      }),
    );
    currentEnvelope = createEnvelope([projectA, projectB], projectA.id);

    render(<App />);
    let settings = await openOwnerSettings(user);
    let gitStatus = within(settings).getByRole("region", {
      name: "Git status",
    });
    await user.click(within(gitStatus).getByText("Git status"));
    await user.click(
      within(gitStatus).getByRole("button", { name: "Preview Diff" }),
    );

    const reviewTab = await screen.findByRole("tab", { name: "Diff Review" });
    let diffReview = screen.getByRole("main", { name: "Diff Review" });
    expect(
      await within(diffReview).findByText("first owner content"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Repo B" }));
    await user.click(screen.getByRole("tab", { name: "Diff Review" }));
    diffReview = screen.getByRole("main", { name: "Diff Review" });
    expect(
      within(diffReview).getByText("first owner content"),
    ).toBeInTheDocument();
    expect(fetchOwnerDiffPreviewMock).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("tab", { name: "Repo B" }));
    settings = await openOwnerSettings(user);
    gitStatus = within(settings).getByRole("region", { name: "Git status" });
    await user.click(within(gitStatus).getByText("Git status"));
    await user.click(
      within(gitStatus).getByRole("button", { name: "Preview Diff" }),
    );

    diffReview = screen.getByRole("main", { name: "Diff Review" });
    expect(reviewTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByRole("tab", { name: "Diff Review" })).toHaveLength(1);
    expect(
      await within(diffReview).findByText("second owner content"),
    ).toBeInTheDocument();
    expect(diffReview).not.toHaveTextContent("first owner content");
    expect(fetchOwnerDiffPreviewMock).toHaveBeenLastCalledWith(
      projectB.id,
      ownerB.id,
    );
  });

  test("discards a late Diff Review response after checkout state changes", async () => {
    const user = userEvent.setup();
    const deferred =
      createDeferred<
        Awaited<ReturnType<typeof coordinator.fetchOwnerDiffPreview>>
      >();
    fetchOwnerDiffPreviewMock.mockReturnValueOnce(deferred.promise);
    const project = createLiveProjectWithOwner({
      defaultBranch: "main",
      gitStatus: {
        path: "/work/repos/live-repo",
        availability: "available",
        branch: "main",
        currentHead: "1111111111111111111111111111111111111111",
        shortHead: "1111111",
        clean: true,
        changedPaths: [],
      },
    });
    currentEnvelope = createEnvelope([project], project.id);
    render(<App />);

    const settings = await openOwnerSettings(user);
    const gitStatus = within(settings).getByRole("region", {
      name: "Git status",
    });
    await user.click(within(gitStatus).getByText("Git status"));
    await user.click(
      within(gitStatus).getByRole("button", { name: "Preview Diff" }),
    );
    const diffReview = await screen.findByRole("main", { name: "Diff Review" });
    expect(within(diffReview).getByText("Loading Diff...")).toBeVisible();
    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: {
        ...project,
        gitStatus: {
          ...project.gitStatus!,
          currentHead: "3333333333333333333333333333333333333333",
          shortHead: "3333333",
        },
      },
    });
    await act(async () => {
      deferred.resolve({
        targetBranch: "main",
        targetHead: "1111111111111111111111111111111111111111",
        ownerHead: "2222222222222222222222222222222222222222",
        sourceClean: true,
        ownerClean: true,
        targetInOwnerHistory: true,
        mergeReady: true,
        reviewId: "late-review",
        diff: "obsolete preview content",
      });
      await deferred.promise;
    });

    expect(diffReview).not.toHaveTextContent("obsolete preview content");
    expect(
      within(diffReview).queryByRole("button", { name: "Merge into main" }),
    ).not.toBeInTheDocument();
    expect(await within(diffReview).findByRole("alert")).toHaveTextContent(
      "Checkout state changed",
    );
  });

  test("discards a late Diff Review response after dirty paths change", async () => {
    const user = userEvent.setup();
    const deferred =
      createDeferred<
        Awaited<ReturnType<typeof coordinator.fetchOwnerDiffPreview>>
      >();
    fetchOwnerDiffPreviewMock.mockReturnValueOnce(deferred.promise);
    const project = createLiveProjectWithOwner({
      defaultBranch: "main",
      gitStatus: {
        path: "/work/repos/live-repo",
        availability: "available",
        branch: "main",
        currentHead: "1111111111111111111111111111111111111111",
        shortHead: "1111111",
        clean: false,
        changedPaths: ["?? first.txt"],
      },
    });
    currentEnvelope = createEnvelope([project], project.id);
    render(<App />);

    const settings = await openOwnerSettings(user);
    const gitStatus = within(settings).getByRole("region", {
      name: "Git status",
    });
    await user.click(within(gitStatus).getByText("Git status"));
    await user.click(
      within(gitStatus).getByRole("button", { name: "Preview Diff" }),
    );
    const diffReview = await screen.findByRole("main", { name: "Diff Review" });
    expect(within(diffReview).getByText("Loading Diff...")).toBeVisible();
    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: {
        ...project,
        gitStatus: {
          ...project.gitStatus!,
          changedPaths: ["?? second.txt"],
        },
      },
    });
    await act(async () => {
      deferred.resolve({
        targetBranch: "main",
        targetHead: "1111111111111111111111111111111111111111",
        ownerHead: "2222222222222222222222222222222222222222",
        sourceClean: false,
        ownerClean: true,
        targetInOwnerHistory: true,
        mergeReady: false,
        blockedReason: "Source checkout has changes",
        diff: "obsolete dirty preview content",
      });
      await deferred.promise;
    });

    expect(diffReview).not.toHaveTextContent("obsolete dirty preview content");
    expect(
      within(diffReview).queryByRole("button", { name: "Merge into main" }),
    ).not.toBeInTheDocument();
    expect(await within(diffReview).findByRole("alert")).toHaveTextContent(
      "Checkout state changed",
    );
  });

  test("does not offer merge for a dirty diff preview", async () => {
    const user = userEvent.setup();
    fetchOwnerDiffPreviewMock.mockResolvedValueOnce({
      targetBranch: "main",
      targetHead: "1111111111111111111111111111111111111111",
      ownerHead: "2222222222222222222222222222222222222222",
      sourceClean: true,
      ownerClean: false,
      targetInOwnerHistory: true,
      mergeReady: false,
      blockedReason:
        "Owner worktree has changes; commit or clean it, then preview again",
      diff: [
        "diff --git a/file.txt b/file.txt",
        "--- a/file.txt",
        "+++ b/file.txt",
        "@@ -1 +1 @@",
        "-before",
        "+uncommitted change",
      ].join("\n"),
    });
    const project = createLiveProjectWithOwner({
      defaultBranch: "main",
      gitStatus: {
        path: "/work/repos/live-repo",
        availability: "available",
        branch: "main",
        currentHead: "1111111111111111111111111111111111111111",
        shortHead: "1111111",
        clean: true,
        changedPaths: [],
      },
    });
    currentEnvelope = createEnvelope([project], project.id);
    render(<App />);
    const settings = await openOwnerSettings(user);
    const gitStatus = within(settings).getByRole("region", {
      name: "Git status",
    });
    await user.click(within(gitStatus).getByText("Git status"));
    await user.click(
      within(gitStatus).getByRole("button", { name: "Preview Diff" }),
    );
    const diffReview = await screen.findByRole("main", { name: "Diff Review" });
    expect(
      await within(diffReview).findByText(/Owner worktree has changes/),
    ).toBeVisible();
    expect(
      within(diffReview).getByRole("button", { name: "Merge into main" }),
    ).toBeDisabled();
  });

  test("shows the explicit diff size limit error from the Coordinator", async () => {
    const user = userEvent.setup();
    fetchOwnerDiffPreviewMock.mockRejectedValueOnce(
      new Error("Owner diff exceeds the 32 MiB preview limit"),
    );
    const project = createLiveProjectWithOwner({
      defaultBranch: "main",
      gitStatus: {
        path: "/work/repos/live-repo",
        availability: "available",
        branch: "main",
        currentHead: "1111111111111111111111111111111111111111",
        shortHead: "1111111",
        clean: true,
        changedPaths: [],
      },
      owner: createOwnerAgent({
        status: "Idle",
        worktreeStatus: {
          path: "/tmp/ownerflow/worktree",
          availability: "available",
          branch: "owner/frontend-owner-1234",
          currentHead: "2222222222222222222222222222222222222222",
          shortHead: "2222222",
          clean: true,
          changedPaths: [],
        },
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    render(<App />);

    const settings = await openOwnerSettings(user);
    const gitStatus = within(settings).getByRole("region", {
      name: "Git status",
    });
    await user.click(within(gitStatus).getByText("Git status"));
    await user.click(
      within(gitStatus).getByRole("button", { name: "Preview Diff" }),
    );

    const diffReview = await screen.findByRole("main", { name: "Diff Review" });
    expect(await within(diffReview).findByRole("alert")).toHaveTextContent(
      "Owner diff exceeds the 32 MiB preview limit",
    );
  });

  test("warns when an Owner worktree changes non-authoritative Project Memory", async () => {
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        worktreeStatus: {
          path: "/tmp/ownerflow/worktree",
          availability: "available",
          branch: "owner/frontend-owner-1234",
          currentHead: "abcdef1234567890abcdef1234567890abcdef12",
          shortHead: "abcdef1",
          clean: false,
          changedPaths: [" M FlowMemory/decision.md", " M src/App.tsx"],
        },
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const settings = await openOwnerSettings();
    const gitStatus = within(settings).getByRole("region", {
      name: "Git status",
    });
    expect(gitStatus.querySelector("details")).not.toHaveAttribute("open");
    await userEvent.setup().click(within(gitStatus).getByText("Git status"));
    const warning = await screen.findByRole("note", {
      name: "Non-authoritative Project Memory changes",
    });
    expect(warning).toHaveTextContent("Source FlowMemory/ is authoritative.");
    expect(warning).toHaveTextContent("branch copies");
  });

  test("ready Coordinator with no projects shows no fixture agents", async () => {
    currentEnvelope = createEnvelope([], "", 1);

    render(<App />);
    await waitForCoordinatorReady();

    expect(
      screen.queryByRole("tab", { name: /Acme Console/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "Open repository" }).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Sample data")).not.toBeInTheDocument();
    expect(screen.queryByText("Coordinator ready")).not.toBeInTheDocument();
  });

  test("shows Coordinator recovery errors over a ready snapshot and clears them on reconnect", async () => {
    const project = createLiveProjectWithOwner();
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await waitForCoordinatorReady();

    expect(screen.queryByText("Coordinator ready")).not.toBeInTheDocument();
    await act(async () => {
      streamHandlers?.onError("Coordinator event stream disconnected");
    });
    expect(
      screen.getByText("Coordinator event stream disconnected"),
    ).toBeInTheDocument();

    await act(async () => {
      await streamHandlers?.onReady(1);
    });
    expect(
      screen.queryByText("Coordinator event stream disconnected"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Coordinator ready")).not.toBeInTheDocument();
  });

  test("a live project never renders fixture agents in connected mode", async () => {
    const liveProject = createLiveProjectWithOwner({
      name: "Live Repo",
    });
    currentEnvelope = createEnvelope([liveProject], liveProject.id);

    render(<App />);

    const liveTab = await screen.findByRole("tab", { name: /Live Repo/ });
    expect(liveTab.textContent?.trim()).toBe("Live Repo");
    expect(
      screen.queryByRole("tab", { name: /Acme Console/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Sample data")).not.toBeInTheDocument();
  });

  test("opens System Settings from the menu and its close button returns to the prior view", async () => {
    const user = userEvent.setup();
    const alphaConversation = createOwnerConversation({
      id: "owner-alpha-conversation",
      title: "Alpha Conversation",
      agentId: "owner-alpha",
    });
    const betaConversation = createOwnerConversation({
      id: "owner-beta-conversation",
      title: "Beta Conversation",
      agentId: "owner-beta",
    });
    const alphaProject = createLiveProjectWithOwner({
      id: "project-alpha",
      name: "Alpha Repo",
      conversation: alphaConversation,
      owner: createOwnerAgent({
        id: "owner-alpha",
        name: "Alpha Conversation",
        conversationId: alphaConversation.id,
      }),
    });
    const betaProject = createLiveProjectWithOwner({
      id: "project-beta",
      name: "Beta Repo",
      conversation: betaConversation,
      owner: createOwnerAgent({
        id: "owner-beta",
        name: "Beta Conversation",
        conversationId: betaConversation.id,
      }),
    });
    currentEnvelope = createEnvelope(
      [alphaProject, betaProject],
      alphaProject.id,
    );

    render(<App />);
    await screen.findByRole("tab", { name: /Beta Repo/ });
    await user.click(screen.getByRole("tab", { name: /Beta Repo/ }));
    expect(
      screen.getByRole("heading", { name: "Beta Conversation" }),
    ).toBeInTheDocument();

    await openSystemSettings(user);
    expect(
      await screen.findByRole("region", { name: "System Settings" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "System Settings" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Diagnostics" }),
    ).toBeInTheDocument();
    expect(fetchDiagnosticsMock).toHaveBeenCalledWith({});
    expect(
      screen.getByRole("button", { name: "Refresh system settings" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("complementary", { name: "Project navigation" }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Close System Settings" }),
    );
    expect(
      screen.getByRole("heading", { name: "Beta Conversation" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("complementary", { name: "Project navigation" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Beta Repo/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.queryByRole("region", { name: "System Settings" }),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("tablist", { name: "Workspace" })).queryByRole(
        "tab",
        { name: /System Settings/ },
      ),
    ).not.toBeInTheDocument();
  });

  test("preserves an unsent draft when Settings temporarily unmounts the conversation", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({ name: "Draft Repo" });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await waitForCoordinatorReady();
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "Keep this draft");
    await openSystemSettings(user);
    await screen.findByRole("region", { name: "System Settings" });
    await user.click(screen.getByRole("tab", { name: /Draft Repo/ }));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Keep this draft",
    );
  });

  test("keeps image Blob drafts scoped to their conversation across switches", async () => {
    const user = userEvent.setup();
    const firstConversation = createOwnerConversation({
      id: "image-draft-conversation-a",
      title: "Image Draft Owner A",
    });
    const first = createLiveProjectWithOwner({
      id: "image-draft-project-a",
      name: "Image Draft Repo A",
      conversation: firstConversation,
      owner: createOwnerAgent({
        id: "image-draft-owner-a",
        conversationId: firstConversation.id,
      }),
    });
    const secondConversation = createOwnerConversation({
      id: "image-draft-conversation-b",
      title: "Image Draft Owner B",
    });
    const second = createLiveProjectWithOwner({
      id: "image-draft-project-b",
      name: "Image Draft Repo B",
      conversation: secondConversation,
      owner: createOwnerAgent({
        id: "image-draft-owner-b",
        conversationId: secondConversation.id,
      }),
    });
    const file = new File(["png bytes"], "draft.png", { type: "image/png" });
    currentEnvelope = createEnvelope([first, second], first.id);

    render(<App />);
    await waitForCoordinatorReady();
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "beforeafter");
    (composer as HTMLTextAreaElement).setSelectionRange(6, 6);
    await user.click(screen.getByRole("button", { name: "Add image" }));
    fireEvent.change(
      document.querySelector<HTMLInputElement>('input[type="file"]')!,
      {
        target: { files: [file] },
      },
    );

    await user.click(screen.getByRole("tab", { name: /Image Draft Repo B/ }));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    await user.click(screen.getByRole("tab", { name: /Image Draft Repo A/ }));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "before[Image #1]after",
    );
  });

  test("retries a failed multi-image send with every uploaded ID and Blob", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const files = [
      new File(["png bytes"], "first.png", { type: "image/png" }),
      new File(["jpeg bytes"], "second.jpg", { type: "image/jpeg" }),
    ];
    const events: string[] = [];
    currentEnvelope = createEnvelope([project], project.id);
    uploadConversationMessageImageMock.mockImplementation(
      async (_conversationId, imageId, blob) => {
        events.push("upload");
        return { id: imageId, mediaType: blob.type, byteSize: blob.size };
      },
    );
    sendMessageMock
      .mockImplementationOnce(async () => {
        events.push("send");
        throw new Error("Send failed");
      })
      .mockImplementationOnce(async (_ownerId, request) => {
        events.push("send");
        return {
          accepted: true,
          turnId: "image-send-turn",
          clientUserMessageId: request.clientUserMessageId,
        };
      });

    render(<App />);
    await waitForCoordinatorReady();
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "beforeafter");
    (composer as HTMLTextAreaElement).setSelectionRange(6, 6);
    await user.click(screen.getByRole("button", { name: "Add image" }));
    fireEvent.change(
      document.querySelector<HTMLInputElement>('input[type="file"]')!,
      {
        target: { files },
      },
    );

    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Failed: Send failed")).toBeInTheDocument();
    const renderedImages = await screen.findAllByRole("img");
    expect(renderedImages).toHaveLength(2);
    expect(renderedImages[0]).toHaveAccessibleName("Image #1");
    expect(renderedImages[0]).toHaveAttribute(
      "src",
      expect.stringContaining(
        "/api/conversations/owner-1-conversation/images/",
      ),
    );
    expect(renderedImages[1]).toHaveAccessibleName("Image #2");
    expect(renderedImages[1]).toHaveAttribute(
      "src",
      expect.stringContaining(
        "/api/conversations/owner-1-conversation/images/",
      ),
    );
    expect(composer).toHaveValue("before[Image #1][Image #2]after");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(2));
    expect(events).toEqual([
      "upload",
      "upload",
      "send",
      "upload",
      "upload",
      "send",
    ]);
    const uploads = uploadConversationMessageImageMock.mock.calls;
    expect(uploads).toHaveLength(4);
    expect(uploads[2]?.[1]).toBe(uploads[0]?.[1]);
    expect(uploads[3]?.[1]).toBe(uploads[1]?.[1]);
    expect(uploads[0]?.[2]).toBe(files[0]);
    expect(uploads[1]?.[2]).toBe(files[1]);
    expect(uploads[2]?.[2]).toBe(files[0]);
    expect(uploads[3]?.[2]).toBe(files[1]);
    expect(sendMessageMock.mock.calls[0]?.[1]?.inlineImages).toEqual(
      sendMessageMock.mock.calls[1]?.[1]?.inlineImages,
    );
    expect(sendMessageMock.mock.calls[0]?.[1]?.inlineImages).toMatchObject([
      {
        placeholder: "[Image #1]",
        start: 6,
        end: 16,
      },
      {
        placeholder: "[Image #2]",
        start: 16,
        end: 26,
      },
    ]);
    expect(composer).toHaveValue("");
  });

  test("does not resurrect a sent draft after switching conversations during a delayed send", async () => {
    const user = userEvent.setup();
    const first = createLiveProjectWithOwner({ name: "First Draft Repo" });
    const second = createLiveProjectWithOwner({
      id: "project-second-draft",
      name: "Second Draft Repo",
    });
    const sendDeferred = createDeferred<{
      accepted: boolean;
      turnId: string;
      clientUserMessageId: string;
    }>();
    currentEnvelope = createEnvelope([first, second], first.id);
    sendMessageMock.mockImplementationOnce(async () => sendDeferred.promise);

    render(<App />);
    await waitForCoordinatorReady();
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Send once",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));
    await user.click(screen.getByRole("tab", { name: /Second Draft Repo/ }));
    await act(async () => {
      sendDeferred.resolve({
        accepted: true,
        turnId: "delayed-turn",
        clientUserMessageId: "delayed-client-id",
      });
      await Promise.resolve();
    });
    await user.click(screen.getByRole("tab", { name: /First Draft Repo/ }));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  });

  test("clears only the submitted Owner draft after switching to a Worker and editing on return", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({
      id: "draft-owner",
      name: "Draft Owner",
      conversationId: "draft-owner-conversation",
    });
    const ownerConversation = createOwnerConversation({
      id: owner.conversationId,
      agentId: owner.id,
      title: owner.name,
    });
    const worker = createWorkerAgent({
      id: "draft-worker",
      name: "Draft Worker",
      parentOwnerId: owner.id,
      conversationId: "draft-worker-conversation",
    });
    const workerConversation = createOwnerConversation({
      id: worker.conversationId,
      agentId: worker.id,
      title: worker.name,
    });
    const project = createLiveProjectWithOwner({
      owner,
      agents: [owner, worker],
      conversations: [ownerConversation, workerConversation],
      workers: [
        {
          id: worker.id,
          ownerId: owner.id,
          clientCreateWorkerId: "draft-worker-create",
          name: worker.name,
          task: "Draft worker task",
          prompt: worker.prompt,
          presetId: worker.presetId ?? "implementation-worker",
          model: worker.model ?? "gpt-5",
          threadId: worker.threadId ?? "thread-draft-worker",
          workspaceAccess: "workspace-write",
          status: worker.status,
          createdAt: "2026-11-10T00:00:00.000Z",
        },
      ],
    });
    const sendDeferred = createDeferred<{
      accepted: boolean;
      turnId: string;
      clientUserMessageId: string;
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementationOnce(async () => sendDeferred.promise);

    render(<App />);
    await waitForCoordinatorReady();
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Submitted Owner draft",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));
    await user.click(
      within(screen.getByLabelText("Agents")).getByRole("button", {
        name: /Draft Worker · .* · Completed/,
      }),
    );
    await user.click(
      within(screen.getByLabelText("Agents")).getByRole("button", {
        name: /Draft Owner Owner/,
      }),
    );
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.clear(composer);
    await user.type(composer, "New Owner edit");
    await act(async () => {
      sendDeferred.resolve({
        accepted: true,
        turnId: "draft-owner-turn",
        clientUserMessageId: "draft-owner-client",
      });
      await Promise.resolve();
    });
    expect(composer).toHaveValue("New Owner edit");
  });

  test("keeps independent drafts across Agent switches", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({
      id: "draft-mode-owner",
      name: "Draft Mode Owner",
      status: "Running",
      conversationId: "draft-mode-owner-conversation",
    });
    const ownerConversation = createOwnerConversation({
      id: owner.conversationId,
      agentId: owner.id,
      title: owner.name,
    });
    const worker = createWorkerAgent({
      id: "draft-mode-worker",
      name: "Draft Mode Worker",
      status: "Running",
      parentOwnerId: owner.id,
      conversationId: "draft-mode-worker-conversation",
    });
    const workerConversation = createOwnerConversation({
      id: worker.conversationId,
      agentId: worker.id,
      title: worker.name,
      kind: "worker",
    });
    const project = createLiveProjectWithOwner({
      owner,
      agents: [owner, worker],
      conversations: [ownerConversation, workerConversation],
      workers: [
        {
          id: worker.id,
          ownerId: owner.id,
          clientCreateWorkerId: "draft-mode-worker-create",
          name: worker.name,
          task: "Draft mode worker task",
          prompt: worker.prompt,
          presetId: worker.presetId ?? "implementation-worker",
          model: worker.model ?? "gpt-5",
          threadId: worker.threadId ?? "thread-draft-mode-worker",
          workspaceAccess: "workspace-write",
          status: worker.status,
          createdAt: "2026-11-10T00:00:00.000Z",
        },
      ],
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await waitForCoordinatorReady();

    const ownerComposer = screen.getByRole("textbox", { name: "Message" });
    await user.type(ownerComposer, "Owner draft");
    expect(screen.getByRole("button", { name: "Queue" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Steer" })).toBeInTheDocument();

    await user.click(
      within(screen.getByLabelText("Agents")).getByRole("button", {
        name: /Draft Mode Worker · .* · Working/,
      }),
    );
    const workerComposer = screen.getByRole("textbox", { name: "Message" });
    await user.type(workerComposer, "Worker draft");
    expect(screen.getByRole("button", { name: "Queue" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Steer" })).toBeInTheDocument();

    await user.click(
      within(screen.getByLabelText("Agents")).getByRole("button", {
        name: /Draft Mode Owner Owner/,
      }),
    );
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Owner draft",
    );
    expect(screen.getByRole("button", { name: "Queue" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Steer" })).toBeInTheDocument();

    await user.click(
      within(screen.getByLabelText("Agents")).getByRole("button", {
        name: /Draft Mode Worker · .* · Working/,
      }),
    );
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Worker draft",
    );
    expect(screen.getByRole("button", { name: "Queue" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Steer" })).toBeInTheDocument();
  });

  test("exposes diagnostics filters in System Settings and changes requests", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([], "", 1);
    fetchDiagnosticsMock.mockResolvedValue({
      records: [],
      skippedRecordCount: 0,
      omittedRawTraceCount: 0,
      scannedByteCount: 0,
      tailWindowBytes: 256,
    });

    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);
    const diagnostics = await openSettingsSection("Diagnostics", user);
    const form = await screen.findByRole("form", {
      name: "Diagnostics filters",
    });
    await user.type(within(form).getByLabelText("Project ID"), "project-42");
    await user.click(
      within(form).getByRole("button", { name: "Apply filters" }),
    );
    await waitFor(() =>
      expect(fetchDiagnosticsMock).toHaveBeenLastCalledWith({
        projectId: "project-42",
      }),
    );
    expect(
      within(form).getByText("Active filters: projectId=project-42"),
    ).toBeInTheDocument();
    expect(diagnostics.querySelector("details")).toHaveAttribute("open");

    await user.click(
      within(form).getByRole("button", { name: "Clear filters" }),
    );
    await waitFor(() =>
      expect(fetchDiagnosticsMock).toHaveBeenLastCalledWith({}),
    );
  });

  test("shows project tab close controls and the System Settings close button", async () => {
    const user = userEvent.setup();
    const alphaConversation = createOwnerConversation({
      id: "owner-alpha-conversation",
      title: "Alpha Conversation",
      agentId: "owner-alpha",
    });
    const betaConversation = createOwnerConversation({
      id: "owner-beta-conversation",
      title: "Beta Conversation",
      agentId: "owner-beta",
    });
    const alphaProject = createLiveProjectWithOwner({
      id: "project-alpha",
      name: "Alpha Repo",
      conversation: alphaConversation,
      owner: createOwnerAgent({
        id: "owner-alpha",
        name: "Alpha Conversation",
        conversationId: alphaConversation.id,
      }),
    });
    const betaProject = createLiveProjectWithOwner({
      id: "project-beta",
      name: "Beta Repo",
      conversation: betaConversation,
      owner: createOwnerAgent({
        id: "owner-beta",
        name: "Beta Conversation",
        conversationId: betaConversation.id,
      }),
    });
    currentEnvelope = createEnvelope(
      [alphaProject, betaProject],
      alphaProject.id,
    );

    render(<App />);
    await openSystemSettings(user);

    expect(
      screen.getByRole("button", { name: "Close Alpha Repo" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Close Beta Repo" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Close System Settings" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("tablist", { name: "Workspace" })).queryByRole(
        "tab",
        { name: /System Settings/ },
      ),
    ).not.toBeInTheDocument();
  });

  test("closing the active live project selects another open project", async () => {
    const user = userEvent.setup();
    const alphaConversation = createOwnerConversation({
      id: "owner-alpha-conversation",
      title: "Alpha Conversation",
      agentId: "owner-alpha",
    });
    const betaConversation = createOwnerConversation({
      id: "owner-beta-conversation",
      title: "Beta Conversation",
      agentId: "owner-beta",
    });
    const alphaProject = createLiveProjectWithOwner({
      id: "project-alpha",
      name: "Alpha Repo",
      conversation: alphaConversation,
      owner: createOwnerAgent({
        id: "owner-alpha",
        name: "Alpha Conversation",
        conversationId: alphaConversation.id,
      }),
    });
    const betaProject = createLiveProjectWithOwner({
      id: "project-beta",
      name: "Beta Repo",
      conversation: betaConversation,
      owner: createOwnerAgent({
        id: "owner-beta",
        name: "Beta Conversation",
        conversationId: betaConversation.id,
      }),
    });
    const closedAlpha = createLiveProjectWithOwner({
      id: "project-alpha",
      name: "Alpha Repo",
      conversation: alphaConversation,
      owner: createOwnerAgent({
        id: "owner-alpha",
        name: "Alpha Conversation",
        conversationId: alphaConversation.id,
      }),
      open: false,
    });
    currentEnvelope = createEnvelope(
      [alphaProject, betaProject],
      alphaProject.id,
    );
    closeProjectMock.mockImplementationOnce(async (projectId, request) => {
      expect(projectId).toBe("project-alpha");
      currentEnvelope = createEnvelope(
        [closedAlpha, betaProject],
        betaProject.id,
        2,
      );
      return {
        accepted: true,
        project: closedAlpha,
        clientCloseProjectId: request.clientCloseProjectId,
      };
    });

    render(<App />);
    await screen.findByRole("tab", { name: /Alpha Repo/ });
    await user.click(screen.getByRole("button", { name: "Inspect Agent" }));
    await user.click(screen.getByRole("button", { name: "Close Alpha Repo" }));

    expect(closeProjectMock).not.toHaveBeenCalled();
    const closeDialog = await screen.findByRole("dialog", {
      name: "Close Alpha Repo",
    });
    expect(closeDialog).toHaveTextContent(
      "Closing the project does not interrupt a running Owner.",
    );
    expect(closeDialog).toHaveTextContent(
      "The project waits for the current turn to finish, then releases App Server resources.",
    );
    expect(closeDialog).toHaveTextContent(
      "If you do not want the Owner to continue, interrupt it first.",
    );
    expect(closeDialog).toHaveTextContent(
      "The worktree, branch, conversation history, and project configuration are retained for reopening.",
    );
    await user.click(
      within(closeDialog).getByRole("button", { name: "Close project" }),
    );

    await waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.queryByRole("tab", { name: /Alpha Repo/ }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("tab", { name: /Beta Repo/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: /System Settings/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Beta Conversation" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Agent Inspector" }),
    ).not.toBeInTheDocument();
  });

  test("keeps a live project visible while close waits for the Coordinator", async () => {
    const user = userEvent.setup();
    const deferred = createDeferred<{
      accepted: boolean;
      project: Project;
      clientCloseProjectId: string;
    }>();
    deferred.promise.catch(() => undefined);
    const project = createLiveProjectWithOwner({
      name: "Waiting Repo",
      owner: createOwnerAgent({
        status: "Running",
        activeTurnId: "turn-waiting",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    closeProjectMock.mockReturnValueOnce(deferred.promise);

    render(<App />);
    await screen.findByRole("tab", { name: /Waiting Repo/ });
    await user.click(
      screen.getByRole("button", { name: "Close Waiting Repo" }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Close Waiting Repo" }),
      ).getByRole("button", { name: "Close project" }),
    );

    expect(
      await screen.findByRole("tab", { name: /Waiting Repo/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Close Waiting Repo (waiting for turn)",
      }),
    ).toBeDisabled();
    expect(screen.getByText("Waiting")).toBeInTheDocument();
    expect(
      screen.getByText("Project is closing; reopen it before continuing."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Queue" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Steer" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Compact context" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete Owner" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Interrupt agent" }),
    ).toBeEnabled();

    deferred.resolve({
      accepted: true,
      project: { ...project, open: false },
      clientCloseProjectId: "close-waiting",
    });
    currentEnvelope = createEnvelope([{ ...project, open: false }], "", 2);
    await waitFor(() =>
      expect(
        screen.queryByRole("tab", { name: /Waiting Repo/ }),
      ).not.toBeInTheDocument(),
    );
  });

  test("shows a live project close failure and permits retry", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({ name: "Retry Repo" });
    currentEnvelope = createEnvelope([project], project.id);
    closeProjectMock
      .mockRejectedValueOnce(new Error("unsubscribe unavailable"))
      .mockImplementationOnce(async (_projectId, request) => {
        const closedProject = { ...project, open: false };
        currentEnvelope = createEnvelope([closedProject], "", 2);
        return {
          accepted: true,
          project: closedProject,
          clientCloseProjectId: request.clientCloseProjectId,
        };
      });

    render(<App />);
    await screen.findByRole("tab", { name: /Retry Repo/ });
    await user.click(screen.getByRole("button", { name: "Close Retry Repo" }));
    let dialog = await screen.findByRole("dialog", {
      name: "Close Retry Repo",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Close project" }),
    );
    expect(
      await within(dialog).findByText("unsubscribe unavailable"),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Retry Repo/ })).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("button", { name: "Close project" }),
    );
    await waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.queryByRole("tab", { name: /Retry Repo/ }),
      ).not.toBeInTheDocument(),
    );
  });

  test("treats Coordinator close cancellation as a quiet reopen race", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({ name: "Reopen Repo" });
    currentEnvelope = createEnvelope([project], project.id);
    closeProjectMock.mockResolvedValueOnce({
      accepted: false,
      project,
      clientCloseProjectId: "cancelled-close",
    });

    render(<App />);
    await screen.findByRole("tab", { name: /Reopen Repo/ });
    await user.click(screen.getByRole("button", { name: "Close Reopen Repo" }));
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "Close Reopen Repo" }),
      ).getByRole("button", { name: "Close project" }),
    );

    await waitFor(() => expect(closeProjectMock).toHaveBeenCalledTimes(1));
    expect(
      screen.getByRole("tab", { name: /Reopen Repo/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/close failed/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: "Close Reopen Repo (waiting for turn)",
      }),
    ).not.toBeInTheDocument();
  });

  test("reuses an already imported canonical project when reopening it", async () => {
    const user = userEvent.setup();
    const closedProject = createBlankLiveProject({
      id: "project-closed",
      name: "Closed Repo",
      repoPath: "/work/repos/closed-repo",
      gitCommonDir: "/work/repos/closed-repo/.git",
      open: false,
    });
    currentEnvelope = createEnvelope([closedProject], "", 1);
    const inspection = createInspection({
      repoPath: "/tmp/input/closed-repo",
      canonicalRoot: "/work/repos/closed-repo",
      currentBranch: "main",
      alreadyTrusted: true,
      alreadyImported: true,
      existingProjectId: closedProject.id,
      existingProjectName: closedProject.name,
      existingProjectOpen: false,
    });
    inspectRepositoryMock.mockResolvedValue(inspection);
    importProjectMock.mockImplementation(async () => {
      const reopenedProject = {
        ...closedProject,
        open: undefined,
      };
      currentEnvelope = createEnvelope(
        [reopenedProject],
        reopenedProject.id,
        2,
      );
      return {
        project: reopenedProject,
        inspection,
      };
    });

    render(<App />);
    await openToolbarRepository(user);
    const dialog = await screen.findByRole("dialog", {
      name: "Open repository",
    });
    await user.type(
      within(dialog).getAllByRole("textbox")[0],
      "/tmp/input/closed-repo",
    );
    await user.clear(within(dialog).getAllByRole("textbox")[1]);
    await user.type(within(dialog).getAllByRole("textbox")[1], "Closed Repo");
    await user.click(
      screen.getByRole("button", { name: "Inspect repository" }),
    );

    expect(await screen.findByText("Existing project")).toBeInTheDocument();
    expect(screen.getByText("Closed Repo")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reopen project" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reopen project" }));

    await waitFor(() => expect(importProjectMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getAllByRole("tab", { name: /Closed Repo/ })).toHaveLength(
        1,
      ),
    );
    expect(
      screen.getByRole("tab", { name: /Closed Repo/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Closed Repo" }),
    ).toBeInTheDocument();
  });

  test("keeps duplicate-name protection for a genuinely new repository", async () => {
    const user = userEvent.setup();
    const existingProject = createBlankLiveProject({ name: "Shared Name" });
    currentEnvelope = createEnvelope([existingProject], existingProject.id);
    inspectRepositoryMock.mockResolvedValue(
      createInspection({
        repoPath: "/tmp/input/new-repo",
        canonicalRoot: "/canonical/new-repo",
        alreadyImported: false,
      }),
    );

    render(<App />);
    await waitForCoordinatorReady();
    await openToolbarRepository(user);
    const dialog = await screen.findByRole("dialog", {
      name: "Open repository",
    });
    const fields = within(dialog).getAllByRole("textbox");
    await user.type(fields[0], "/tmp/input/new-repo");
    await user.clear(fields[1]);
    await user.type(fields[1], "Shared Name");
    await user.click(
      within(dialog).getByRole("button", { name: "Inspect repository" }),
    );
    // Inspection itself remains possible; the duplicate is enforced at the
    // mutation boundary once the repository is known to be new.
    await screen.findByText("/canonical/new-repo");
    await user.click(
      within(dialog).getByRole("button", { name: "Trust and import" }),
    );
    expect(
      await screen.findByText("Project name must be unique."),
    ).toBeInTheDocument();
    expect(importProjectMock).not.toHaveBeenCalled();
  });

  test("stores browser appearance locally and follows the system preference", async () => {
    systemPrefersDark = true;
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([]);

    render(<App />);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.matchMedia).toHaveBeenCalledTimes(1);
    expect(systemAppearanceListeners.size).toBe(1);
    await waitForCoordinatorReady();
    await openSystemSettings(user);

    const appearance = screen.getByRole("combobox", { name: "Appearance" });
    expect(appearance).toHaveValue("system");
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBeNull();

    await user.selectOptions(appearance, "light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBe("light");
    expect(systemAppearanceListeners.size).toBe(0);
    act(() => setSystemAppearance(false));
    expect(document.documentElement.dataset.theme).toBe("light");

    await user.selectOptions(appearance, "dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBe("dark");
    expect(systemAppearanceListeners.size).toBe(0);
    act(() => setSystemAppearance(true));
    expect(document.documentElement.dataset.theme).toBe("dark");

    await user.selectOptions(appearance, "system");
    expect(systemAppearanceListeners.size).toBe(1);
    expect(document.documentElement.dataset.theme).toBe("dark");
    act(() => setSystemAppearance(false));
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("light");
    });
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBe("system");
    expect(fetchCoordinatorSettingsMock).toHaveBeenCalledTimes(1);
  });

  test("loads settings even while Coordinator is still starting", async () => {
    const user = userEvent.setup();
    autoReady = false;

    const project = createLiveProjectWithOwner({ name: "Live Repo" });
    currentEnvelope = createEnvelope([project], project.id);

    const deferred = createDeferred<{
      revision: number;
      settings: SystemSettingsSnapshot;
    }>();
    deferred.promise.catch(() => undefined);
    fetchCoordinatorSettingsMock.mockReturnValueOnce(deferred.promise);

    render(<App />);
    await openSystemSettings(user);

    await waitFor(() => {
      expect(fetchCoordinatorSettingsMock).toHaveBeenCalledTimes(1);
    });
    await openSettingsSection("Account and Authentication", user);
    expect(screen.getByText("Loading account state...")).toBeInTheDocument();

    await act(async () => {
      deferred.resolve({ revision: 2, settings: createSettingsSnapshot() });
    });

    const account = await openSettingsSection(
      "Account and Authentication",
      user,
    );
    expect(await within(account).findByText("Readiness")).toBeInTheDocument();
  });

  test("renders settings loading, available, unavailable, and empty states and refreshes the snapshot", async () => {
    const user = userEvent.setup();
    const first = createDeferred<{
      revision: number;
      settings: SystemSettingsSnapshot;
    }>();
    first.promise.catch(() => undefined);
    fetchCoordinatorSettingsMock.mockReturnValue(first.promise);

    const project = createLiveProjectWithOwner({ name: "Live Repo" });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await openSystemSettings(user);

    expect(
      await screen.findByRole("region", { name: "System Settings" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Refresh system settings" }),
    ).toBeInTheDocument();
    await openSettingsSection("Account and Authentication", user);
    expect(screen.getByText("Loading account state...")).toBeInTheDocument();

    const firstSettings = createSettingsSnapshot();
    await act(async () => {
      first.resolve({ revision: 2, settings: firstSettings });
    });
    const account = await openSettingsSection(
      "Account and Authentication",
      user,
    );
    expect(await within(account).findByText("Readiness")).toBeInTheDocument();
    expect(screen.getByText("Sandbox mode")).toBeInTheDocument();
    expect(screen.getByText("workspace-write")).toBeInTheDocument();

    const secondSettings = createSettingsSnapshot();
    secondSettings.effectiveConfig = {
      status: "available",
      items: [{ key: "Sandbox mode", value: "read-only", source: "system" }],
    };
    fetchCoordinatorSettingsMock.mockResolvedValueOnce({
      revision: 3,
      settings: secondSettings,
    });

    await user.click(
      screen.getByRole("button", { name: "Refresh system settings" }),
    );
    expect(fetchCoordinatorSettingsMock).toHaveBeenCalledTimes(2);
    const config = await openSettingsSection("Effective Configuration", user);
    expect(within(config).getByText("read-only")).toBeInTheDocument();
  });

  test("keeps the settings header compact and all top-level sections collapsed", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([], "");

    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);

    const pane = screen.getByRole("region", { name: "System Settings" });
    expect(
      screen.queryByRole("tab", { name: /System Settings/ }),
    ).not.toBeInTheDocument();
    expect(
      within(pane).queryByRole("heading", { name: "System Settings" }),
    ).not.toBeInTheDocument();
    expect(within(pane).queryByText("Coordinator")).not.toBeInTheDocument();
    const refreshStatus = within(pane).getByRole("group", {
      name: "Settings refresh status",
    });
    expect(
      within(refreshStatus).getByText(/^Last refreshed /),
    ).toBeInTheDocument();
    expect(within(refreshStatus).getByText("Ready")).toBeInTheDocument();

    const sectionNames = [
      "Codex Configurations",
      "Skills",
      "MCP Servers",
      "Worker Presets",
      "OwnerFlow Prompts",
      "Diagnostics",
    ];
    for (const name of sectionNames) {
      const section = within(pane).getByRole("region", { name });
      expect(section.querySelector("details")).not.toHaveAttribute("open");
      expect(
        within(section).getByRole("heading", { name, level: 2 }),
      ).toBeInTheDocument();
    }
  });

  test("groups Codex configurations with independently collapsible subsections", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([], "");

    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);

    const group = screen.getByRole("region", { name: "Codex Configurations" });
    const groupDetails = group.querySelector("details");
    expect(groupDetails).not.toHaveAttribute("open");

    await user.click(
      within(group).getByRole("heading", {
        name: "Codex Configurations",
        level: 2,
      }),
    );
    expect(within(group).getByText("Read-only")).toBeInTheDocument();

    const account = within(group).getByRole("region", {
      name: "Account and Authentication",
    });
    const models = within(group).getByRole("region", { name: "Models" });
    const config = within(group).getByRole("region", {
      name: "Effective Configuration",
    });
    expect(
      within(account).getByRole("heading", {
        name: "Account and Authentication",
        level: 3,
      }),
    ).toBeInTheDocument();
    expect(
      within(models).getByRole("heading", { name: "Models", level: 3 }),
    ).toBeInTheDocument();
    expect(
      within(config).getByRole("heading", {
        name: "Effective Configuration",
        level: 3,
      }),
    ).toBeInTheDocument();
    for (const section of [account, models, config]) {
      expect(section.querySelector("details")).not.toHaveAttribute("open");
    }

    await user.click(
      within(account).getByRole("heading", {
        name: "Account and Authentication",
        level: 3,
      }),
    );
    await user.click(
      within(models).getByRole("heading", { name: "Models", level: 3 }),
    );
    expect(account.querySelector("details")).toHaveAttribute("open");
    expect(models.querySelector("details")).toHaveAttribute("open");
    expect(config.querySelector("details")).not.toHaveAttribute("open");

    await user.click(
      within(account).getByRole("heading", {
        name: "Account and Authentication",
        level: 3,
      }),
    );
    expect(account.querySelector("details")).not.toHaveAttribute("open");
    expect(models.querySelector("details")).toHaveAttribute("open");

    await user.click(
      within(group).getByRole("heading", {
        name: "Codex Configurations",
        level: 2,
      }),
    );
    expect(groupDetails).not.toHaveAttribute("open");
  });

  test("shows only model names and supported efforts after opening Models", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([], "");

    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);
    const models = await openSettingsSection("Models", user);

    expect(within(models).getByText("GPT-5")).toBeInTheDocument();
    expect(within(models).getByText("Efforts: medium")).toBeInTheDocument();
    expect(within(models).queryByText("Test model")).not.toBeInTheDocument();
    expect(
      within(models).queryByText(/Default effort/),
    ).not.toBeInTheDocument();
  });

  test("edits and saves an OwnerFlow prompt from System Settings", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([], "");

    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);
    await openSettingsSection("OwnerFlow Prompts", user);
    const editor = await screen.findByLabelText("Prompt text");
    await waitFor(() =>
      expect(editor).toHaveValue("Current text for owner-system"),
    );
    await user.clear(editor);
    await user.type(editor, "Updated OwnerFlow instruction");
    await user.click(screen.getByRole("button", { name: "Save prompt" }));

    await waitFor(() => expect(updatePromptMock).toHaveBeenCalledTimes(1));
    expect(updatePromptMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ text: "Updated OwnerFlow instruction" }),
    );
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  test("sets runtime command approval mode and displays its timed expiry", async () => {
    const user = userEvent.setup();
    updateAutomaticCommandApprovalMock
      .mockResolvedValueOnce({
        automaticCommandApproval: {
          mode: "timed",
          expiresAt: "2030-01-02T03:04:05.000Z",
        },
      })
      .mockResolvedValueOnce({
        automaticCommandApproval: { mode: "off" },
      });
    currentEnvelope = createEnvelope([], "");

    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);
    const account = await openSettingsSection(
      "Account and Authentication",
      user,
    );
    await within(account).findByText("Readiness");
    const section = await openSettingsSection("Global Approval Rules", user);
    expect(
      within(section).getByText(
        /saved rules still apply and unmatched commands wait for review/,
      ),
    ).toBeInTheDocument();

    const mode = within(section).getByLabelText("Automatic command approvals");
    await user.selectOptions(mode, "timed");
    await user.clear(
      within(section).getByLabelText("Automatic approval hours"),
    );
    await user.type(
      within(section).getByLabelText("Automatic approval hours"),
      "2.5",
    );
    await user.click(
      within(section).getByRole("button", {
        name: "Apply command approval mode",
      }),
    );
    await waitFor(() =>
      expect(updateAutomaticCommandApprovalMock).toHaveBeenNthCalledWith(1, {
        mode: "timed",
        hours: 2.5,
        autoApproveMcpFormConfirmations: false,
      }),
    );
    expect(await within(section).findByText(/Expires at/)).toBeInTheDocument();

    await user.selectOptions(mode, "off");
    await user.click(
      within(section).getByRole("button", {
        name: "Apply command approval mode",
      }),
    );
    await waitFor(() =>
      expect(updateAutomaticCommandApprovalMock).toHaveBeenNthCalledWith(2, {
        mode: "off",
        autoApproveMcpFormConfirmations: false,
      }),
    );
  });

  test("groups runtime prompts and saves a selected entry with its expected text", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([], "");

    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);
    await openSettingsSection("OwnerFlow Prompts", user);
    const selector = await screen.findByLabelText("Prompt file");
    const groups = Array.from(selector.querySelectorAll("optgroup")).map(
      (group) => group.label,
    );
    expect(groups).toEqual([
      "Owner instructions",
      "Worker instructions",
      "Temporary session",
      "MCP tool instructions",
    ]);
    expect(selector.querySelectorAll("option")).toHaveLength(20);
    expect(
      selector.querySelector('option[value="mcp-tool:todo"]'),
    ).toBeInTheDocument();
    expect(
      selector.querySelector('option[value="mcp-tool:worker_preset_read"]'),
    ).toBeNull();
    expect(
      screen.getByRole("option", {
        name: "Worker controls: Worker List",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", {
        name: "Memory: Memory List",
      }),
    ).toBeInTheDocument();
    const profileOption = screen.getAllByRole("option", {
      name: /^Profile:/,
    })[0];
    expect(profileOption.closest("optgroup")).toHaveAttribute(
      "label",
      "Owner instructions",
    );
    expect(
      Array.from(selector.querySelectorAll("option")).some((option) =>
        option.textContent?.includes("prompts/"),
      ),
    ).toBe(false);
    expect(
      selector.querySelector(
        'option[value="worker-profile:implementation-worker"]',
      ),
    ).toBeNull();
    expect(
      screen.getByRole("region", { name: "Worker Presets" }),
    ).toBeInTheDocument();

    const expectedText = "Current text for mcp-tool:worker_list";
    await user.selectOptions(selector, "mcp-tool:worker_list");
    expect(
      screen.getByText("prompts/tools/owner/worker-list.md"),
    ).toBeInTheDocument();
    const editor = screen.getByLabelText("Prompt text");
    await waitFor(() => expect(editor).toHaveValue(expectedText));
    await user.clear(editor);
    await user.type(editor, "Updated Worker list instructions");
    await user.click(screen.getByRole("button", { name: "Save prompt" }));

    await waitFor(() => expect(updatePromptMock).toHaveBeenCalledTimes(1));
    expect(updatePromptMock).toHaveBeenCalledWith("mcp-tool:worker_list", {
      expectedText,
      text: "Updated Worker list instructions",
    });
  });

  test("shows prompt catalog loading and error states", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([], "");
    let rejectPromptCatalog!: (reason: Error) => void;
    const pendingPromptCatalog = new Promise<
      Awaited<ReturnType<typeof coordinator.fetchPromptCatalog>>
    >((_resolve, reject) => {
      rejectPromptCatalog = reject;
    });
    fetchPromptCatalogMock.mockReturnValue(pendingPromptCatalog);

    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);
    const prompts = await openSettingsSection("OwnerFlow Prompts");
    expect(
      await screen.findByText("Loading editable prompt files..."),
    ).toBeInTheDocument();
    await act(async () => {
      rejectPromptCatalog(new Error("Prompt catalog unavailable"));
    });
    expect(
      await screen.findByText("Prompt catalog unavailable"),
    ).toBeInTheDocument();
    expect(
      within(prompts).getByText("No prompt files loaded."),
    ).toBeInTheDocument();
  });

  test("renders unavailable and empty settings sections without fake records", async () => {
    const user = userEvent.setup();
    fetchCoordinatorSettingsMock.mockResolvedValue({
      revision: 2,
      settings: {
        account: {
          status: "empty",
          items: [
            {
              label: "Readiness",
              value: "Sign in required",
              source: "account/read",
            },
            { label: "OpenAI auth", value: "Required", source: "account/read" },
            { label: "Account type", value: "None", source: "account/read" },
          ],
          message: "Sign in with the normal Codex client.",
        },
        models: {
          status: "ready",
          models: [
            {
              id: "model-default",
              model: "gpt-5",
              displayName: "GPT-5",
              description: "Test model",
              hidden: false,
              isDefault: true,
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: [
                { reasoningEffort: "medium", description: "Balanced" },
              ],
            },
          ],
        },
        skills: {
          status: "unavailable",
          items: [],
          message: "Current App Server does not expose skills/list.",
        },
        mcpServers: {
          status: "error",
          items: [],
          message: "mcpServerStatus/list failed",
        },
        effectiveConfig: {
          status: "empty",
          items: [],
          message: "No approved config values were returned.",
        },
        automaticCommandApproval: { mode: "off" },
      },
    });

    const project = createLiveProjectWithOwner({ name: "Live Repo" });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await openSystemSettings(user);

    await openSettingsSection("Skills", user);
    await openSettingsSection("MCP Servers", user);
    await openSettingsSection("Effective Configuration", user);

    expect(
      await screen.findByText(
        "Current App Server does not expose skills/list.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("mcpServerStatus/list failed")).toBeInTheDocument();
    expect(
      screen.getByText("No approved config values were returned.", {
        selector: ".settings-section__empty",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Skill A")).not.toBeInTheDocument();
    expect(screen.queryByText("Server A")).not.toBeInTheDocument();
  });

  test("inspects a repository and shows canonical path, detached state, commit, dirtiness, and trust disclosure", async () => {
    const user = userEvent.setup();
    const inspection = createInspection({
      repoPath: "/tmp/input/live-repo",
      canonicalRoot: "/canonical/live-repo",
      currentBranch: null,
      clean: false,
      dirtyPaths: ["?? scratch.txt", " M src/App.tsx"],
    });
    inspectRepositoryMock.mockResolvedValue(inspection);

    render(<App />);
    await waitForCoordinatorReady();

    await openToolbarRepository(user);
    const dialog = await screen.findByRole("dialog", {
      name: "Open repository",
    });
    await user.type(
      within(dialog).getAllByRole("textbox")[0],
      "/tmp/input/live-repo",
    );
    await user.click(
      screen.getByRole("button", { name: "Inspect repository" }),
    );

    expect(await screen.findByText("/canonical/live-repo")).toBeInTheDocument();
    expect(screen.getByText("Detached HEAD")).toBeInTheDocument();
    expect(
      screen.getByText(inspection.shortHead + " " + inspection.currentHead),
    ).toBeInTheDocument();
    expect(screen.getByText("Dirty")).toBeInTheDocument();
    expect(screen.getByText("Trust confirmation required")).toBeInTheDocument();
    expect(screen.getByText(/scratch\.txt/)).toBeInTheDocument();
    expect(screen.getByText(/src\/App\.tsx/)).toBeInTheDocument();
  });

  test("displays no commits yet for an empty unborn repository", async () => {
    const user = userEvent.setup();
    inspectRepositoryMock.mockResolvedValue(
      createInspection({
        currentBranch: "main",
        currentHead: null,
        shortHead: null,
      }),
    );

    render(<App />);
    await waitForCoordinatorReady();
    await openToolbarRepository(user);
    const dialog = await screen.findByRole("dialog", {
      name: "Open repository",
    });
    await user.type(
      within(dialog).getAllByRole("textbox")[0],
      "/tmp/input/empty-repo",
    );
    await user.click(
      screen.getByRole("button", { name: "Inspect repository" }),
    );

    expect(await screen.findByText("main")).toBeInTheDocument();
    expect(screen.getByText("No commits yet")).toBeInTheDocument();
  });

  test("cancelled trust creates no project, and confirmed import creates a blank Live project", async () => {
    const user = userEvent.setup();
    const inspection = createInspection({
      repoPath: "/tmp/input/blank-live-repo",
      canonicalRoot: "/canonical/blank-live-repo",
      currentBranch: "main",
      clean: true,
    });
    const blankProject = createBlankLiveProject({
      name: "Blank Live Repo",
      repoPath: "/canonical/blank-live-repo",
      gitCommonDir: "/canonical/blank-live-repo/.git",
    });

    const existingProject = createLiveProjectWithOwner({
      id: "existing-project",
      name: "Existing project",
    });
    currentEnvelope = createEnvelope([existingProject], existingProject.id, 1);
    inspectRepositoryMock.mockResolvedValue(inspection);
    importProjectMock.mockImplementation(async () => {
      currentEnvelope = createEnvelope([blankProject], blankProject.id, 2);
      return {
        project: blankProject,
        inspection,
      };
    });

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(screen.getByRole("button", { name: "Inspect Agent" }));
    await screen.findByRole("dialog", { name: "Agent Inspector" });

    await openToolbarRepository(user);
    let dialog = await screen.findByRole("dialog", { name: "Open repository" });
    await user.type(
      within(dialog).getAllByRole("textbox")[0],
      "/tmp/input/blank-live-repo",
    );
    await user.click(
      screen.getByRole("button", { name: "Inspect repository" }),
    );
    await screen.findByText("/canonical/blank-live-repo");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(importProjectMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("tab", { name: /Blank Live Repo/ }),
    ).not.toBeInTheDocument();

    await openToolbarRepository(user);
    dialog = await screen.findByRole("dialog", { name: "Open repository" });
    await user.type(
      within(dialog).getAllByRole("textbox")[0],
      "/tmp/input/blank-live-repo",
    );
    await user.click(
      screen.getByRole("button", { name: "Inspect repository" }),
    );
    await screen.findByText("/canonical/blank-live-repo");
    await user.click(screen.getByRole("button", { name: "Trust and import" }));

    const liveTab = await screen.findByRole("tab", { name: /Blank Live Repo/ });
    expect(liveTab.textContent?.trim()).toBe("Blank Live Repo");
    expect(screen.getByRole("main")).toHaveTextContent("No Owner yet.");
    expect(
      screen.queryByRole("dialog", { name: "Agent Inspector" }),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByLabelText("Agents")).queryByText("Owner + User"),
    ).not.toBeInTheDocument();
  });

  test("live Add Owner uses the coordinator request and enables a second live Owner", async () => {
    const user = userEvent.setup();
    const blankProject = createBlankLiveProject();
    currentEnvelope = createEnvelope([blankProject], blankProject.id);

    createOwnerMock.mockImplementation(async (_projectId, request) => {
      const conversation = createOwnerConversation({
        id: "owner-1-conversation",
        title: request.name,
      });
      const owner = createOwnerAgent({
        id: "owner-1",
        name: request.name,
        prompt: request.prompt,
        presetId: request.presetId,
        conversationId: conversation.id,
      });
      const liveProject = createLiveProjectWithOwner({
        id: blankProject.id,
        name: blankProject.name,
        repoPath: blankProject.repoPath,
        gitCommonDir: blankProject.gitCommonDir,
        baseCommit: blankProject.baseCommit,
        shortCommit: blankProject.shortCommit,
        importedAt: blankProject.importedAt,
        trust: blankProject.trust,
        selection: {
          kind: "conversation",
          conversationId: conversation.id,
        },
        conversation,
        owner,
      });

      currentEnvelope = createEnvelope([liveProject], liveProject.id, 2);

      return {
        project: liveProject,
        owner,
      };
    });

    render(<App />);
    await screen.findByRole("tab", { name: /Blank Live Repo/ });

    await user.click(
      within(screen.getByLabelText("Project navigation")).getByRole("button", {
        name: "Add Owner",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add Owner" });

    expect(screen.getByLabelText(/^Name/i)).toHaveValue("Frontend Owner");
    expect(screen.queryByLabelText(/^Role/i)).not.toBeInTheDocument();

    fetchCoordinatorStateMock.mockRejectedValueOnce(
      new Error("Post-create refresh failed"),
    );
    await user.click(within(dialog).getByRole("button", { name: "Add Owner" }));

    expect(
      await screen.findByRole("button", { name: /Frontend Owner/ }),
    ).toBeInTheDocument();
    expect(createOwnerMock).toHaveBeenCalledWith(
      blankProject.id,
      expect.objectContaining({
        clientCreateOwnerId: expect.any(String),
        model: "gpt-5",
        effort: "medium",
        name: "Frontend Owner",
        presetId: "frontend-owner",
        worktree: { kind: "new" },
      }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Add Owner" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByText("Post-create refresh failed"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByLabelText("Project navigation")).getAllByRole(
        "button",
        {
          name: "Add Owner",
        },
      )[0],
    ).toBeEnabled();
  });

  test("live Add Owner shows retained worktree status and sends the selected path", async () => {
    const user = userEvent.setup();
    const retainedPath = "/tmp/retained-owner";
    const activePath =
      "/tmp/ownerflow/projects/project-live-1/worktrees/owner-1";
    const project = createLiveProjectWithOwner({
      retainedWorktrees: [
        {
          worktreePath: retainedPath,
          branch: "owner/saved-work",
          repoRoot: "/work/repos/live-repo",
          gitCommonDir: "/work/repos/live-repo/.git",
          status: {
            path: retainedPath,
            availability: "available",
            branch: "owner/saved-work",
            currentHead: "abcdef1234567890abcdef1234567890abcdef12",
            shortHead: "abcdef1",
            clean: false,
            changedPaths: ["?? notes.txt"],
          },
        },
        {
          worktreePath: activePath,
          branch: "owner/active",
          repoRoot: "/work/repos/live-repo",
          gitCommonDir: "/work/repos/live-repo/.git",
          status: {
            path: activePath,
            availability: "available",
            branch: "owner/active",
            currentHead: "abcdef1234567890abcdef1234567890abcdef12",
            shortHead: "abcdef1",
            clean: true,
            changedPaths: [],
          },
        },
        {
          worktreePath: "/tmp/removed-owner",
          branch: "owner/removed",
          repoRoot: "/work/repos/live-repo",
          gitCommonDir: "/work/repos/live-repo/.git",
          removed: true,
        },
        {
          worktreePath: "/tmp/missing-owner",
          branch: "owner/missing",
          repoRoot: "/work/repos/live-repo",
          gitCommonDir: "/work/repos/live-repo/.git",
          status: {
            path: "/tmp/missing-owner",
            availability: "missing",
            branch: null,
            currentHead: null,
            shortHead: null,
            clean: null,
            changedPaths: [],
          },
        },
      ],
    });
    const secondConversation = createOwnerConversation({
      id: "owner-2-conversation",
      title: "Second Owner",
    });
    const secondOwner = createOwnerAgent({
      id: "owner-2",
      name: "Second Owner",
      conversationId: secondConversation.id,
      worktreePath: retainedPath,
      threadId: "thread-2",
    });
    const projectWithSecondOwner = {
      ...project,
      selection: {
        kind: "conversation" as const,
        conversationId: secondConversation.id,
      },
      conversations: [...project.conversations, secondConversation],
      agents: [...project.agents, secondOwner],
    };
    currentEnvelope = createEnvelope([project], project.id);
    currentEnvelope.state.homeDirectory = "/tmp";
    createOwnerMock.mockImplementationOnce(async () => {
      currentEnvelope = createEnvelope([projectWithSecondOwner], project.id, 2);
      return {
        project: projectWithSecondOwner,
        owner: secondOwner,
      };
    });

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(
      within(screen.getByLabelText("Project navigation")).getByRole("button", {
        name: "Add Owner",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add Owner" });
    const worktreeSelect = within(dialog).getByLabelText("Worktree");
    const retainedOption = within(dialog).getByRole("option", {
      name: /owner\/saved-work.*Changed/,
    });
    const activeOption = within(dialog).getByRole("option", {
      name: /owner\/active.*assigned to a live Owner/i,
    });
    const removedOption = within(dialog).getByRole("option", {
      name: /owner\/removed.*Removed/,
    });
    const missingOption = within(dialog).getByRole("option", {
      name: /owner\/missing.*missing/,
    });

    expect(retainedOption.textContent).toContain("~/retained-owner");
    expect(retainedOption.textContent).not.toContain("@/");
    expect(retainedOption).toHaveAttribute("value", retainedPath);
    expect(retainedOption).toBeEnabled();
    expect(activeOption).toBeDisabled();
    expect(removedOption).toBeDisabled();
    expect(missingOption).toBeDisabled();
    await user.selectOptions(worktreeSelect, retainedPath);
    await user.click(within(dialog).getByRole("button", { name: "Add Owner" }));

    expect(createOwnerMock).toHaveBeenCalledWith(
      project.id,
      expect.objectContaining({
        name: "Frontend Owner",
        worktree: { kind: "retained", worktreePath: retainedPath },
      }),
    );
    expect(
      await screen.findByRole("button", { name: /Second Owner/ }),
    ).toBeInTheDocument();
  });

  test("failed Add Owner keeps form values and reuses its creation id", async () => {
    const user = userEvent.setup();
    const blankProject = createBlankLiveProject();
    currentEnvelope = createEnvelope([blankProject], blankProject.id);
    createOwnerMock.mockRejectedValueOnce(new Error("Owner creation failed"));

    render(<App />);
    await screen.findByRole("tab", { name: /Blank Live Repo/ });
    await user.click(
      within(screen.getByLabelText("Project navigation")).getByRole("button", {
        name: "Add Owner",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add Owner" });
    const nameField = within(dialog).getByLabelText(/^Name/i);

    await user.click(within(dialog).getByRole("button", { name: "Add Owner" }));

    expect(
      await screen.findByText("Owner creation failed"),
    ).toBeInTheDocument();
    expect(nameField).toHaveValue("Frontend Owner");
    const firstRequest = createOwnerMock.mock.calls[0]?.[1];
    expect(firstRequest?.clientCreateOwnerId).toEqual(expect.any(String));

    await user.click(within(dialog).getByRole("button", { name: "Add Owner" }));

    await waitFor(() => expect(createOwnerMock).toHaveBeenCalledTimes(2));
    expect(createOwnerMock.mock.calls[1]?.[1]?.clientCreateOwnerId).toBe(
      firstRequest?.clientCreateOwnerId,
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Add Owner" }),
      ).not.toBeInTheDocument(),
    );
  });

  test("live Add Owner defaults effort from the selected model and updates it when the model changes", async () => {
    const user = userEvent.setup();
    const blankProject = createBlankLiveProject();
    currentEnvelope = createEnvelope([blankProject], blankProject.id);
    createOwnerMock.mockResolvedValueOnce({
      project: createLiveProjectWithOwner(),
      owner: createOwnerAgent({ model: "gpt-5-coding", effort: "high" }),
    });

    render(<App />);
    await screen.findByRole("tab", { name: /Blank Live Repo/ });
    await user.click(
      within(screen.getByLabelText("Project navigation")).getByRole("button", {
        name: "Add Owner",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Add Owner" });

    const modelSelect = within(dialog).getByLabelText("Model");
    const effortSelect = within(dialog).getByLabelText(/Reasoning effort/i);
    expect(effortSelect).toHaveValue("medium");
    expect(within(dialog).getByText("Balanced")).toBeInTheDocument();

    await user.selectOptions(modelSelect, "gpt-5-coding");
    expect(effortSelect).toHaveValue("high");
    expect(within(dialog).getByText("Deep")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Add Owner" }));

    expect(createOwnerMock).toHaveBeenCalledWith(
      blankProject.id,
      expect.objectContaining({
        model: "gpt-5-coding",
        effort: "high",
      }),
    );
  });

  test("opens Owner model and To-do controls from the header gear", async () => {
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({ model: "gpt-5-coding", effort: "high" }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    const user = userEvent.setup();

    render(<App />);
    await waitForCoordinatorReady();
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
    await openOwnerSettings(user);

    expect(screen.getByLabelText("Model")).toBeInTheDocument();
    expect(screen.getByLabelText("Effort")).toBeInTheDocument();
    expect(await screen.findByText("No To-do items.")).toBeInTheDocument();
    expect(fetchOwnerTodosMock).toHaveBeenCalledWith(
      project.agents[0]?.id,
      project.id,
    );
  });

  test("shows an unavailable persisted Owner model without silently replacing it", async () => {
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({ model: "removed-model" }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const user = userEvent.setup();
    await openOwnerSettings(user);
    const modelSelect = screen.getByLabelText("Model");
    expect(modelSelect).toHaveValue("removed-model");
    expect(
      within(modelSelect).getByRole("option", {
        name: "removed-model (Unavailable)",
      }),
    ).toBeDisabled();
  });

  test("shows No model for a live Owner without a saved model", async () => {
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({ model: undefined }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const user = userEvent.setup();
    await openOwnerSettings(user);
    const modelSelect = screen.getByLabelText("Model");
    expect(modelSelect).toHaveValue("");
    expect(
      within(modelSelect).getByRole("option", { name: "No model" }),
    ).toBeDisabled();
    expect(
      within(modelSelect).getByRole("option", { name: "GPT-5" }),
    ).toBeEnabled();
  });

  test("shows an unavailable persisted Owner effort without silently replacing it", async () => {
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({ model: "gpt-5", effort: "extreme" }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const user = userEvent.setup();
    await openOwnerSettings(user);
    const effortSelect = screen.getByLabelText("Effort");
    expect(effortSelect).toHaveValue("extreme");
    expect(
      within(effortSelect).getByRole("option", {
        name: "extreme (Unavailable)",
      }),
    ).toBeDisabled();
  });

  test.each(["Idle", "Interrupted"] as const)(
    "changes the model from the live %s Owner settings through the Coordinator API",
    async (status) => {
      const project = createLiveProjectWithOwner({
        owner: createOwnerAgent({
          model: "gpt-5-coding",
          effort: "high",
          status,
        }),
      });
      currentEnvelope = createEnvelope([project], project.id);
      const modelCatalog = currentEnvelope.state.runtime.modelCatalog;
      if (modelCatalog?.status === "ready") {
        const targetModel = modelCatalog.models.find(
          (model) => model.model === "gpt-5",
        );
        if (targetModel) {
          targetModel.supportedReasoningEfforts.push({
            reasoningEffort: "high",
            description: "Deep",
          });
        }
      }
      updateOwnerModelMock.mockResolvedValue({
        accepted: true,
        project: createLiveProjectWithOwner({
          owner: createOwnerAgent({ model: "gpt-5", effort: "high" }),
        }),
        owner: {
          ...project.agents[0],
          model: "gpt-5",
          effort: "high",
        },
        clientSetOwnerModelId: "owner-model-1",
        model: "gpt-5",
        effort: "high",
      });

      const user = userEvent.setup();
      render(<App />);

      const settings = await openOwnerSettings(user);
      const modelSelect = within(settings).getByLabelText("Model");
      const effortSelect = within(settings).getByLabelText("Effort");
      const header = screen
        .getByRole("heading", { name: "Frontend Owner", level: 1 })
        .closest("header");
      expect(header).not.toBeNull();
      const headerModelControl = header?.querySelector(
        ".content-header__model-control",
      );
      expect(headerModelControl).toBeNull();
      expect(modelSelect).toHaveAccessibleName("Model");
      expect(modelSelect).toHaveAttribute("title", "Model: GPT-5 Coding");
      expect(effortSelect).toHaveAccessibleName("Effort");
      expect(effortSelect).toHaveAttribute("title", "Effort: high");
      await user.selectOptions(modelSelect, "gpt-5");

      await waitFor(() =>
        expect(updateOwnerModelMock).toHaveBeenCalledWith(
          project.agents[0].id,
          expect.objectContaining({
            clientSetOwnerModelId: expect.any(String),
            model: "gpt-5",
            effort: "high",
          }),
        ),
      );
    },
  );

  test("changes the live Owner effort without changing its model", async () => {
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({ model: "gpt-5-coding", effort: "high" }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    updateOwnerModelMock.mockResolvedValue({
      accepted: true,
      project: createLiveProjectWithOwner({
        owner: createOwnerAgent({ model: "gpt-5-coding", effort: "low" }),
      }),
      owner: {
        ...project.agents[0],
        model: "gpt-5-coding",
        effort: "low",
      },
      clientSetOwnerModelId: "owner-model-2",
      model: "gpt-5-coding",
      effort: "low",
    });

    const user = userEvent.setup();
    render(<App />);

    const settings = await openOwnerSettings(user);
    const modelSelect = within(settings).getByLabelText("Model");
    const effortSelect = within(settings).getByLabelText("Effort");
    await user.selectOptions(effortSelect, "low");

    await waitFor(() =>
      expect(updateOwnerModelMock).toHaveBeenCalledWith(
        project.agents[0].id,
        expect.objectContaining({
          clientSetOwnerModelId: expect.any(String),
          model: "gpt-5-coding",
          effort: "low",
        }),
      ),
    );
    expect(modelSelect).toHaveValue("gpt-5-coding");
  });

  test("shows Received for accepted live Owner messages", async () => {
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({
        timelineItems: [
          createUserMessage("User sent", "sent"),
          createOwnerMessage("Owner sent"),
        ],
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const userMessage = await screen.findByRole("article", {
      name: "User message",
    });
    const ownerMessage = screen.getByRole("article", {
      name: "Frontend Owner message",
    });

    expect(within(userMessage).getByText("Sent")).toBeInTheDocument();
    expect(within(ownerMessage).getByText("Received")).toBeInTheDocument();
  });

  test("shows Queue and Steer for a working conversation and sends the selected mode", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        status: "Running",
        activeTurnId: "turn-working",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockResolvedValue({
      accepted: true,
      turnId: "turn-steered",
      clientUserMessageId: "mode-message",
      dispatchMode: "steer",
      outcome: "accepted",
    });

    render(<App />);
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Change direction",
    );
    expect(screen.getByRole("button", { name: "Queue" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Steer" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Steer" }));

    await waitFor(() =>
      expect(sendMessageMock).toHaveBeenCalledWith(
        project.agents[0].id,
        expect.objectContaining({
          body: "Change direction",
          dispatchMode: "steer",
        }),
      ),
    );
  });

  test("Steer All waits for the queue batch before sending the Composer draft", async () => {
    const user = userEvent.setup();
    const firstQueued = {
      ...createUserMessage("First queued message", "queued"),
      id: "steer-all-first",
      clientUserMessageId: "steer-all-first",
      dispatchMode: "queue" as const,
    };
    const secondQueued = {
      ...createUserMessage("Second queued message", "queued"),
      id: "steer-all-second",
      clientUserMessageId: "steer-all-second",
      dispatchMode: "queue" as const,
    };
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        status: "Running",
        activeTurnId: "turn-steer-all",
      }),
      conversation: createOwnerConversation({
        timelineItems: [firstQueued, secondQueued],
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    steerQueuedMessagesMock.mockResolvedValueOnce([
      {
        accepted: true,
        clientUserMessageId: firstQueued.clientUserMessageId,
        outcome: "accepted",
        turnId: "steer-all-first-turn",
      },
      {
        accepted: true,
        clientUserMessageId: secondQueued.clientUserMessageId,
        outcome: "accepted",
        turnId: "steer-all-second-turn",
      },
    ]);
    sendMessageMock.mockResolvedValueOnce({
      accepted: true,
      turnId: "steer-all-draft-turn",
      clientUserMessageId: "steer-all-draft-accepted",
      dispatchMode: "steer",
      outcome: "accepted",
    });

    render(<App />);
    await screen.findByText("First queued message");
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Composer draft",
    );
    await user.click(screen.getByRole("button", { name: "Steer All" }));

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    expect(steerQueuedMessagesMock).toHaveBeenCalledExactlyOnceWith({
      kind: "owner",
      id: project.agents[0].id,
      projectId: project.id,
    });
    expect(sendMessageMock).toHaveBeenCalledWith(
      project.agents[0].id,
      expect.objectContaining({
        body: "Composer draft",
        dispatchMode: "steer",
      }),
    );
    expect(steerQueuedMessagesMock.mock.invocationCallOrder[0]).toBeLessThan(
      sendMessageMock.mock.invocationCallOrder[0]!,
    );
  });

  test("offers Retry and Remove for a failed queued message", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({
        timelineItems: [
          {
            ...createUserMessage("Retry this later", "failed"),
            clientUserMessageId: "failed-queue-web",
            requiresRetry: true,
            deliveryError: "Previous turn failed",
          },
        ],
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    retryQueuedMessageMock.mockResolvedValue({
      accepted: true,
      clientUserMessageId: "failed-queue-web",
      dispatchMode: "queue",
      outcome: "queued",
      queued: true,
    });
    removeQueuedMessageMock.mockResolvedValue({
      accepted: true,
      clientUserMessageId: "failed-queue-web",
      removed: true,
    });

    render(<App />);
    await screen.findByText("Retry this later");
    expect(
      screen.queryByRole("button", { name: "Steer queued messages" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(retryQueuedMessageMock).toHaveBeenCalledWith(
        {
          kind: "owner",
          id: project.agents[0].id,
          projectId: project.id,
        },
        "failed-queue-web",
      ),
    );
  });

  test("scopes Worker queue actions to the selected project", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({ id: "owner-for-shared-worker" });
    const workerConversation: Conversation = {
      id: "shared-worker-conversation",
      kind: "worker",
      title: "Shared ID Worker",
      origin: "live",
      agentId: "worker-shared-id",
      messages: [],
      timelineItems: [
        {
          ...createUserMessage("Retry this Worker message", "failed"),
          clientUserMessageId: "failed-worker-queue-web",
          requiresRetry: true,
          deliveryError: "Previous turn failed",
        },
      ],
    };
    const worker = createWorkerAgent({
      id: "worker-shared-id",
      conversationId: workerConversation.id,
      parentOwnerId: owner.id,
      name: workerConversation.title,
    });
    const project = createLiveProjectWithOwner({
      id: "project-with-shared-worker",
      owner,
      agents: [owner, worker],
      conversations: [createOwnerConversation(), workerConversation],
      selection: {
        kind: "conversation",
        conversationId: workerConversation.id,
      },
    });
    currentEnvelope = createEnvelope([project], project.id);
    retryQueuedMessageMock.mockResolvedValue({
      accepted: true,
      clientUserMessageId: "failed-worker-queue-web",
      dispatchMode: "queue",
      outcome: "queued",
      queued: true,
    });

    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(retryQueuedMessageMock).toHaveBeenCalledExactlyOnceWith(
        {
          kind: "worker",
          id: "worker-shared-id",
          projectId: project.id,
        },
        "failed-worker-queue-web",
      ),
    );
  });

  test("steers the queue once and removes only the confirmed message", async () => {
    const user = userEvent.setup();
    const queuedUserMessage: Message = {
      ...createUserMessage("Remove this queued message", "queued"),
      clientUserMessageId: "ordinary-queue-web",
      dispatchMode: "queue",
    };
    const queuedWorkerMessage: Message = {
      ...createOwnerMessage("Keep this queued Worker report"),
      authorKind: "worker",
      authorLabel: "Worker Alice",
      source: { kind: "worker", name: "Alice", workerId: "worker-alice" },
      clientUserMessageId: "worker-queue-web",
      deliveryStatus: "queued",
      dispatchMode: "queue",
    };
    const conversation = createOwnerConversation({
      timelineItems: [queuedUserMessage, queuedWorkerMessage],
    });
    const project = createLiveProjectWithOwner({
      conversation,
    });
    currentEnvelope = createEnvelope([project], project.id);
    removeQueuedMessageMock.mockImplementation(async () => {
      const refreshedProject = withConversation(project, {
        ...conversation,
        timelineItems: [queuedWorkerMessage],
      });
      currentEnvelope = createEnvelope([refreshedProject], project.id, 2);
      return {
        accepted: true,
        clientUserMessageId: "ordinary-queue-web",
        removed: true,
      };
    });

    render(<App />);
    const queue = await screen.findByRole("region", {
      name: "Queued messages",
    });
    const row = within(queue).getByRole("article", {
      name: "User queued message",
    });
    const queueRow = row.closest(".queue-drawer__row") as HTMLElement;
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      within(queueRow).getByRole("button", { name: "Steer User messages" }),
    ).toBeEnabled();
    await user.click(
      within(queueRow).getByRole("button", { name: "Steer User messages" }),
    );
    await waitFor(() =>
      expect(steerQueuedMessagesMock).toHaveBeenCalledWith(
        { kind: "owner", id: project.agents[0].id, projectId: project.id },
        { kind: "user" },
      ),
    );
    expect(steerQueuedMessagesMock).toHaveBeenCalledExactlyOnceWith(
      { kind: "owner", id: project.agents[0].id, projectId: project.id },
      { kind: "user" },
    );
    const remove = within(row).getByRole("button", { name: "Remove" });
    await user.click(remove);
    const dialog = screen.getByRole("dialog", {
      name: "Remove queued message",
    });
    expect(removeQueuedMessageMock).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(dialog).not.toBeInTheDocument();
    expect(removeQueuedMessageMock).not.toHaveBeenCalled();

    await user.click(remove);
    await user.click(screen.getByRole("button", { name: "Remove message" }));

    expect(removeQueuedMessageMock).toHaveBeenCalledExactlyOnceWith(
      {
        kind: "owner",
        id: project.agents[0].id,
        projectId: project.id,
      },
      "ordinary-queue-web",
    );
    await waitFor(() => expect(row).not.toBeInTheDocument());
    expect(
      within(queue).getByText("Keep this queued Worker report"),
    ).toBeVisible();
    await user.click(
      within(queue).getByRole("button", {
        name: "Collapse queued messages, 1",
      }),
    );
    expect(
      within(queue).getByRole("button", {
        name: "Expand queued messages, 1",
      }),
    ).toHaveTextContent("Queue (1)");
  });

  test("steers a temporary session queue through its session target", async () => {
    const user = userEvent.setup();
    const queuedMessage: Message = {
      ...createUserMessage("Temporary queued message", "queued"),
      id: "temporary-queued-message",
      clientUserMessageId: "temporary-queued-client",
      dispatchMode: "queue",
    };
    const session = createTemporarySession({
      title: "Queued scratch session",
      conversation: {
        id: "queued-scratch-conversation",
        kind: "temporary",
        title: "Queued scratch session",
        origin: "live",
        messages: [queuedMessage],
        timelineItems: [queuedMessage],
      },
    });
    currentEnvelope = createEnvelope([], "", 1, [session]);

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(
      screen.getByRole("tab", { name: /Queued scratch session/ }),
    );
    const queue = await screen.findByRole("region", {
      name: "Queued messages",
    });
    await user.click(
      within(queue).getByRole("button", { name: "Steer User messages" }),
    );

    await waitFor(() =>
      expect(steerQueuedMessagesMock).toHaveBeenCalledExactlyOnceWith(
        { kind: "temporary-session", id: session.id },
        { kind: "user" },
      ),
    );
  });

  test("reports partial queue steer failures globally and refreshes queued rows", async () => {
    const user = userEvent.setup();
    const firstQueued = {
      ...createUserMessage("Steer first", "queued"),
      id: "queued-first",
      clientUserMessageId: "queued-first",
      dispatchMode: "queue" as const,
    };
    const secondQueued = {
      ...createUserMessage("Steer second", "queued"),
      id: "queued-second",
      clientUserMessageId: "queued-second",
      dispatchMode: "queue" as const,
    };
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({
        timelineItems: [firstQueued, secondQueued],
      }),
    });
    const initialEnvelope = createEnvelope([project], project.id);
    const failedSecond = {
      ...secondQueued,
      deliveryStatus: "failed" as const,
      requiresRetry: true,
      deliveryError: "Second message rejected",
    };
    const refreshedProject = withConversation(
      project,
      createOwnerConversation({
        ...project.conversations[0],
        timelineItems: [failedSecond],
      }),
      { status: "Idle" },
    );
    const refreshedEnvelope = createEnvelope([refreshedProject], project.id, 2);
    currentEnvelope = initialEnvelope;
    fetchCoordinatorStateMock
      .mockImplementationOnce(async () => initialEnvelope)
      .mockImplementation(async () => refreshedEnvelope);
    steerQueuedMessagesMock.mockResolvedValueOnce([
      {
        accepted: true,
        clientUserMessageId: firstQueued.clientUserMessageId,
        outcome: "accepted",
        turnId: "steered-first",
      },
      {
        accepted: false,
        clientUserMessageId: secondQueued.clientUserMessageId,
        error: "Second message rejected",
      },
    ]);

    render(<App />);
    await screen.findByText("Steer first");
    const firstRow = screen
      .getByText("Steer first")
      .closest(".queue-drawer__row") as HTMLElement;
    await user.click(
      within(firstRow).getByRole("button", { name: "Steer User messages" }),
    );

    await waitFor(() =>
      expect(
        screen.getByText("Queue steer failed: Second message rejected"),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText("Steer first")).not.toBeInTheDocument();
    const secondRow = screen
      .getByText("Steer second")
      .closest("article") as HTMLElement;
    expect(
      within(secondRow).getByText("Failed: Second message rejected"),
    ).toBeInTheDocument();
    expect(
      within(secondRow).getByRole("button", { name: "Retry" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Queue action failed")).not.toBeInTheDocument();
    expect(fetchCoordinatorStateMock).toHaveBeenCalledTimes(2);
  });

  test("Steer All preserves its draft and reports a partial queue failure", async () => {
    const user = userEvent.setup();
    const firstQueued = {
      ...createUserMessage("First queue item", "queued"),
      id: "steer-all-accepted",
      clientUserMessageId: "steer-all-accepted",
      dispatchMode: "queue" as const,
    };
    const failedQueued = {
      ...createUserMessage("Failed queue item", "queued"),
      id: "steer-all-failed",
      clientUserMessageId: "steer-all-failed",
      dispatchMode: "queue" as const,
    };
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        status: "Running",
        activeTurnId: "turn-steer-all-failure",
      }),
      conversation: createOwnerConversation({
        timelineItems: [firstQueued, failedQueued],
      }),
    });
    const initialEnvelope = createEnvelope([project], project.id);
    const refreshedProject = withConversation(
      project,
      createOwnerConversation({
        ...project.conversations[0],
        timelineItems: [
          {
            ...failedQueued,
            deliveryStatus: "failed" as const,
            requiresRetry: true,
            deliveryError: "Queue item rejected",
          },
        ],
      }),
      { status: "Idle" },
    );
    const refreshedEnvelope = createEnvelope([refreshedProject], project.id, 2);
    currentEnvelope = initialEnvelope;
    fetchCoordinatorStateMock
      .mockImplementationOnce(async () => initialEnvelope)
      .mockImplementation(async () => refreshedEnvelope);
    steerQueuedMessagesMock.mockResolvedValueOnce([
      {
        accepted: true,
        clientUserMessageId: firstQueued.clientUserMessageId,
        outcome: "accepted",
        turnId: "steer-all-first-turn",
      },
      {
        accepted: false,
        clientUserMessageId: failedQueued.clientUserMessageId,
        error: "Queue item rejected",
      },
    ]);

    render(<App />);
    await screen.findByText("First queue item");
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "Retain this draft");
    await user.click(screen.getByRole("button", { name: "Steer All" }));

    await screen.findByText("Queue steer failed: Queue item rejected");
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(composer).toHaveValue("Retain this draft");
    expect(screen.getByText("Failed: Queue item rejected")).toBeInTheDocument();
  });

  test("Steer All preserves its draft when refreshing the queue fails", async () => {
    const user = userEvent.setup();
    const queuedMessage = {
      ...createUserMessage("Refresh failure queue", "queued"),
      id: "steer-all-refresh-failure",
      clientUserMessageId: "steer-all-refresh-failure",
      dispatchMode: "queue" as const,
    };
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        status: "Running",
        activeTurnId: "turn-steer-all-refresh-failure",
      }),
      conversation: createOwnerConversation({
        timelineItems: [queuedMessage],
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    steerQueuedMessagesMock.mockResolvedValueOnce([
      {
        accepted: true,
        clientUserMessageId: queuedMessage.clientUserMessageId,
        outcome: "accepted",
        turnId: "steer-all-refresh-turn",
      },
    ]);

    render(<App />);
    await screen.findByText("Refresh failure queue");
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "Draft survives refresh failure");
    fetchCoordinatorStateMock.mockRejectedValueOnce(
      new Error("Queue refresh failed"),
    );
    await user.click(screen.getByRole("button", { name: "Steer All" }));

    await screen.findByText("Queue refresh failed");
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(composer).toHaveValue("Draft survives refresh failure");
  });

  test("warns before retrying a Worker message with an uncertain outcome", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({
        timelineItems: [
          {
            ...createUserMessage("Worker report may have arrived", "uncertain"),
            authorKind: "worker",
            authorLabel: "Worker Alice",
            source: {
              kind: "worker",
              name: "Alice",
              workerId: "worker-alice",
              workerError: true,
            },
            clientUserMessageId: "worker-uncertain-message",
            requiresRetry: true,
            deliveryError: "Connection closed before response",
          },
        ],
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    retryQueuedMessageMock.mockResolvedValue({
      accepted: true,
      clientUserMessageId: "worker-uncertain-message",
      dispatchMode: "queue",
      outcome: "queued",
      queued: true,
    });
    removeQueuedMessageMock.mockResolvedValue({
      accepted: true,
      clientUserMessageId: "worker-uncertain-message",
      removed: true,
    });

    render(<App />);
    await screen.findByText("Worker report may have arrived");
    expect(screen.getByText("Delivery uncertain")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Send again (may duplicate)" }),
    );
    await waitFor(() =>
      expect(retryQueuedMessageMock).toHaveBeenCalledWith(
        {
          kind: "owner",
          id: project.agents[0].id,
          projectId: project.id,
        },
        "worker-uncertain-message",
      ),
    );
  });

  test("disables Send while an Owner is Interrupting", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        status: "Interrupting",
        activeTurnId: "turn-interrupting",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Do not send during interrupt",
    );
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  test("live messages move from Sending to Sent only after acceptance", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const messageBody = "Please keep the header compact.";
    const sendingMessage = createUserMessage(messageBody, "sending");
    const sentMessage = {
      ...sendingMessage,
      deliveryStatus: "sent" as const,
      itemId: "turn-1",
    };
    currentEnvelope = createEnvelope([project], project.id);

    const sendDeferred = createDeferred<{
      accepted: boolean;
      turnId: string;
      clientUserMessageId: string;
    }>();
    sendMessageMock.mockImplementation(async () => sendDeferred.promise);

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(screen.getByRole("tab", { name: /Live Repo/ }));

    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      messageBody,
    );
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(sendMessageMock).toHaveBeenCalledWith(
      project.agents[0].id,
      expect.objectContaining({
        clientUserMessageId: expect.any(String),
        body: messageBody,
      }),
    );

    const sendingConversation = createOwnerConversation({
      ...project.conversations[0],
      timelineItems: [sendingMessage],
    });
    currentEnvelope = createEnvelope(
      [withConversation(project, sendingConversation, { status: "Running" })],
      project.id,
      2,
    );
    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: project.id,
      conversationId: sendingConversation.id,
      item: sendingMessage,
    });

    expect(await screen.findByText("Sending")).toBeInTheDocument();

    const sentConversation = createOwnerConversation({
      ...sendingConversation,
      timelineItems: [sentMessage],
    });
    currentEnvelope = createEnvelope(
      [withConversation(project, sentConversation, { status: "Running" })],
      project.id,
      3,
    );
    await act(async () => {
      sendDeferred.resolve({
        accepted: true,
        turnId: "turn-1",
        clientUserMessageId: sendingMessage.id,
      });
      await Promise.resolve();
    });

    expect(await screen.findByText("Sent")).toBeInTheDocument();
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
  });

  test("appends assistant message text from incremental stream events", async () => {
    const conversation = createOwnerConversation({ timelineItems: [] });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await waitForCoordinatorReady();

    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: project.id,
      conversationId: conversation.id,
      item: {
        ...createOwnerMessage(""),
        id: "incremental-reply",
      },
    });
    await emitEvent({
      revision: 3,
      type: "timeline.delta",
      projectId: project.id,
      conversationId: conversation.id,
      itemId: "incremental-reply",
      delta: "First part ",
    });
    await emitEvent({
      revision: 4,
      type: "timeline.delta",
      projectId: project.id,
      conversationId: conversation.id,
      itemId: "incremental-reply",
      delta: "second part.",
    });

    expect(
      await screen.findByText("First part second part."),
    ).toBeInTheDocument();
  });

  test("shows accepted send feedback without waiting for an SSE timeline event", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const body = "Accepted without stream feedback";
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockResolvedValueOnce({
      accepted: true,
      turnId: "accepted-without-sse",
      clientUserMessageId: "accepted-without-sse-id",
      outcome: "accepted",
    });

    render(<App />);
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      body,
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    const timeline = screen.getByLabelText("Conversation timeline");
    expect(await within(timeline).findByText(body)).toBeInTheDocument();
    expect(within(timeline).getByText("Sent")).toBeInTheDocument();
  });

  test("shows the next reply after sending from an older page while idle", async () => {
    const user = userEvent.setup();
    const history: Message[] = Array.from({ length: 257 }, (_, index) => ({
      ...createUserMessage("History " + index, "sent"),
      id: "history-" + index,
    }));
    const conversation = createOwnerConversation({ timelineItems: history });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementationOnce(async (_ownerId, request) => ({
      accepted: true,
      outcome: "accepted",
      turnId: "new-turn",
      clientUserMessageId: request.clientUserMessageId,
    }));

    render(<App />);
    await waitForCoordinatorReady();
    await user.click(
      await screen.findByRole("button", { name: "Older messages" }),
    );
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Next");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: project.id,
      conversationId: conversation.id,
      item: {
        ...createOwnerMessage("Reply for the new turn"),
        turnId: "new-turn",
      },
    });

    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Reply for the new turn")).toBeInTheDocument();
  });

  test.each(["accepted", "queued"] as const)(
    "clears the composer after a %s send outcome",
    async (outcome) => {
      const user = userEvent.setup();
      const project = createLiveProjectWithOwner({
        owner: createOwnerAgent({
          status: outcome === "queued" ? "Running" : "Idle",
          activeTurnId: outcome === "queued" ? "existing-turn" : undefined,
        }),
      });
      const body = "Clear this confirmed message";
      currentEnvelope = createEnvelope([project], project.id);
      sendMessageMock.mockResolvedValueOnce({
        accepted: true,
        clientUserMessageId: "confirmed-message-id",
        dispatchMode: "queue",
        outcome,
        queued: outcome === "queued",
        ...(outcome === "accepted" ? { turnId: "confirmed-turn" } : {}),
      });

      render(<App />);
      const composer = await screen.findByRole("textbox", { name: "Message" });
      await user.type(composer, body);
      await user.click(
        screen.getByRole("button", {
          name: outcome === "queued" ? "Queue" : "Send",
        }),
      );

      await waitFor(() => expect(composer).toHaveValue(""));
    },
  );

  test("shows failed send feedback without waiting for an SSE timeline event", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const body = "Rejected without stream feedback";
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockResolvedValueOnce({
      accepted: false,
      clientUserMessageId: "rejected-without-sse-id",
      error: "Coordinator rejected the request",
    });

    render(<App />);
    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      body,
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    const timeline = screen.getByLabelText("Conversation timeline");
    expect(
      await within(timeline).findByText(
        "Failed: Coordinator rejected the request",
      ),
    ).toBeInTheDocument();
    expect(within(timeline).getByText(body)).toBeInTheDocument();
  });

  test("keeps an authoritative uncertain send warning through rejection and refresh", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const body = "May have been sent before the connection closed";
    const uncertainMessage: Message = {
      ...createUserMessage(body, "uncertain"),
      id: "uncertain-message-id",
      clientUserMessageId: "uncertain-message-id",
      requiresRetry: true,
      deliveryError: "Connection closed before response",
    };
    const uncertainConversation = createOwnerConversation({
      ...project.conversations[0],
      timelineItems: [uncertainMessage],
    });
    const uncertainProject = withConversation(project, uncertainConversation, {
      status: "Idle",
    });
    const rejection = createDeferred<never>();
    sendMessageMock.mockImplementationOnce(async () => rejection.promise);
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    const composer = await screen.findByRole("textbox", { name: "Message" });
    await user.type(composer, body);
    await user.click(screen.getByRole("button", { name: "Send" }));

    currentEnvelope = createEnvelope([uncertainProject], project.id, 2);
    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: project.id,
      conversationId: uncertainConversation.id,
      item: uncertainMessage,
    });
    // The authoritative SSE item must win even if the late HTTP failure does
    // not carry outcome metadata and would otherwise create a failed overlay.
    rejection.reject(new Error("Connection closed before response"));

    const timeline = screen.getByLabelText("Conversation timeline");
    await waitFor(() => {
      expect(
        within(timeline).getByText("Delivery uncertain"),
      ).toBeInTheDocument();
      expect(
        within(timeline).getByRole("button", {
          name: "Send again (may duplicate)",
        }),
      ).toBeInTheDocument();
      expect(
        within(timeline).queryByRole("button", { name: /^Retry$/ }),
      ).not.toBeInTheDocument();
    });
    await waitFor(() =>
      expect(fetchCoordinatorStateMock).toHaveBeenCalledTimes(2),
    );
  });

  test("shows uncertain metadata directly when no SSE timeline event arrives", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const body = "Uncertain without an event";
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockRejectedValueOnce(
      Object.assign(new Error("Connection closed before response"), {
        requestOutcome: "uncertain" as const,
      }),
    );

    render(<App />);
    const composer = await screen.findByRole("textbox", { name: "Message" });
    await user.type(composer, body);
    await user.click(screen.getByRole("button", { name: "Send" }));

    const timeline = screen.getByLabelText("Conversation timeline");
    await waitFor(() => {
      expect(
        within(timeline).getByText("Delivery uncertain"),
      ).toBeInTheDocument();
      expect(
        within(timeline).getByRole("button", {
          name: "Send again (may duplicate)",
        }),
      ).toBeInTheDocument();
    });
    expect(composer).toHaveValue(body);
  });

  test("keeps the composer after an explicitly rejected send outcome", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const body = "Keep this rejected message";
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockResolvedValueOnce({
      accepted: false,
      clientUserMessageId: "rejected-message-id",
      error: "Coordinator rejected the request",
    });

    render(<App />);
    const composer = await screen.findByRole("textbox", { name: "Message" });
    await user.type(composer, body);
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(composer).toHaveValue(body));
  });

  test("does not let a send finally refresh replace a newer reconnect snapshot", async () => {
    const user = userEvent.setup();
    const initial = createLiveProjectWithOwner({
      id: "project-send-refresh-initial",
      name: "Send Refresh Initial",
      repoPath: "/work/repos/send-refresh-initial",
      gitCommonDir: "/work/repos/send-refresh-initial/.git",
    });
    currentEnvelope = createEnvelope([initial], initial.id, 1);
    render(<App />);
    await screen.findByRole("tab", { name: /Send Refresh Initial/ });

    const staleRefresh = createDeferred<StateEnvelope>();
    const reconnected = createLiveProjectWithOwner({
      id: "project-send-refresh-new",
      name: "Send Refresh New",
      repoPath: "/work/repos/send-refresh-new",
      gitCommonDir: "/work/repos/send-refresh-new/.git",
    });
    fetchCoordinatorStateMock
      .mockImplementationOnce(() => staleRefresh.promise)
      .mockResolvedValueOnce(createEnvelope([reconnected], reconnected.id, 2));
    sendMessageMock.mockResolvedValueOnce({
      accepted: true,
      turnId: "send-refresh-turn",
      clientUserMessageId: "send-refresh-message",
      outcome: "accepted",
    });

    await user.type(
      await screen.findByRole("textbox", { name: "Message" }),
      "Refresh race",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(fetchCoordinatorStateMock).toHaveBeenCalledTimes(2),
    );

    const reconnectReady = streamHandlers?.onReady(1);
    await act(async () => {
      await reconnectReady;
    });
    expect(
      await screen.findByRole("tab", { name: /Send Refresh New/ }),
    ).toBeInTheDocument();

    staleRefresh.resolve(createEnvelope([initial], initial.id, 999));
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.getByRole("tab", { name: /Send Refresh New/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: /Send Refresh Initial/ }),
    ).not.toBeInTheDocument();
  });

  test("does not offer Send Again for a delivered user message", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const delivered: Message = {
      ...createUserMessage("Send this once more", "sent"),
      id: "original-delivery-id",
      clientUserMessageId: "original-delivery-id",
      itemId: "turn-original-delivery",
    };
    const conversation = createOwnerConversation({
      ...project.conversations[0],
      timelineItems: [delivered],
    });
    currentEnvelope = createEnvelope(
      [withConversation(project, conversation)],
      project.id,
    );
    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(screen.getByRole("tab", { name: /Live Repo/ }));
    expect(
      screen.queryByRole("button", { name: "Send again (may duplicate)" }),
    ).not.toBeInTheDocument();
  });

  test("does not offer Send Again for an accepted Worker report", async () => {
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({
        timelineItems: [
          {
            ...createUserMessage("Report saved in Alice/report", "sent"),
            id: "worker-report-message",
            clientUserMessageId: "worker-report-message",
            authorKind: "worker",
            authorLabel: "Worker Alice",
            source: {
              kind: "worker",
              name: "Alice",
              workerId: "worker-alice",
            },
          },
        ],
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    render(<App />);
    await screen.findByText("Report saved in Alice/report");
    expect(
      screen.queryByRole("button", { name: "Send again (may duplicate)" }),
    ).not.toBeInTheDocument();
  });

  test("failed live messages retain the draft and retry with the same id", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const messageBody = "Please keep the header compact.";
    currentEnvelope = createEnvelope([project], project.id);

    sendMessageMock.mockImplementationOnce(async (_ownerId, request) => {
      const failedMessage: Message = {
        ...createUserMessage(messageBody, "failed"),
        id: request.clientUserMessageId,
        clientUserMessageId: request.clientUserMessageId,
        deliveryError: "Server said no",
      };
      const failedConversation = createOwnerConversation({
        ...project.conversations[0],
        timelineItems: [failedMessage],
      });
      currentEnvelope = createEnvelope(
        [withConversation(project, failedConversation)],
        project.id,
        2,
      );
      throw new Error("Server said no");
    });

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(screen.getByRole("tab", { name: /Live Repo/ }));

    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      messageBody,
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText("Failed: Server said no"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Not sent")).not.toBeInTheDocument();
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      messageBody,
    );

    const firstRequest = sendMessageMock.mock.calls[0]?.[1];
    sendMessageMock.mockImplementationOnce(async (_ownerId, request) => {
      const sentMessage: Message = {
        ...createUserMessage(messageBody, "sent"),
        id: request.clientUserMessageId,
        clientUserMessageId: request.clientUserMessageId,
      };
      currentEnvelope = createEnvelope(
        [
          withConversation(
            project,
            createOwnerConversation({
              ...project.conversations[0],
              timelineItems: [sentMessage],
            }),
          ),
        ],
        project.id,
        3,
      );
      return {
        accepted: true,
        turnId: "turn-1",
        clientUserMessageId: request.clientUserMessageId,
      };
    });

    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(2));
    expect(sendMessageMock.mock.calls[1]?.[1]?.clientUserMessageId).toBe(
      firstRequest?.clientUserMessageId,
    );
    expect(await screen.findByText("Sent")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  });

  test("rapid live Send clicks issue one browser request while it is pending", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const sendDeferred = createDeferred<{
      accepted: boolean;
      turnId: string;
      clientUserMessageId: string;
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementation(async () => sendDeferred.promise);

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Ship it",
    );

    await user.dblClick(screen.getByRole("button", { name: "Send" }));

    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Requesting")).toBeInTheDocument();
    expect(
      screen
        .getByLabelText("Conversation timeline")
        .querySelector(".timeline-list__working-indicator"),
    ).not.toBeNull();
    await act(async () => {
      sendDeferred.resolve({
        accepted: true,
        turnId: "turn-1",
        clientUserMessageId: "client-user-1",
      });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen
          .getByLabelText("Conversation timeline")
          .querySelector(".timeline-list__working-indicator"),
      ).toBeNull(),
    );
  });

  test("preserves a draft edited while an earlier Send is requesting", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const sendDeferred = createDeferred<{
      accepted: boolean;
      turnId: string;
      clientUserMessageId: string;
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementation(async () => sendDeferred.promise);

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    const composer = screen.getByRole("textbox", { name: "Message" });

    await user.type(composer, "Message A");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await user.clear(composer);
    await user.type(composer, "Message B");

    await act(async () => {
      sendDeferred.resolve({
        accepted: true,
        turnId: "turn-1",
        clientUserMessageId: "client-user-1",
      });
      await Promise.resolve();
    });

    expect(composer).toHaveValue("Message B");
  });

  test("allows an append draft while the first Owner request is pending and settles each ID independently", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({
      status: "Running",
      activeTurnId: "append-turn-1",
      appendableTurnId: "append-turn-1",
    });
    const project = createLiveProjectWithOwner({ owner });
    const firstSend = createDeferred<{
      accepted: boolean;
      turnId?: string;
      clientUserMessageId: string;
      error?: string;
    }>();
    const appendSend = createDeferred<{
      accepted: boolean;
      turnId?: string;
      clientUserMessageId: string;
      outcome?: "queued" | "accepted";
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementation(async (_ownerId, request) =>
      request.appendToTurnId ? appendSend.promise : firstSend.promise,
    );

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "Initial text");
    await user.click(screen.getByRole("button", { name: "Queue" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    const firstRequest = sendMessageMock.mock.calls[0]?.[1];
    expect(firstRequest).toMatchObject({
      body: "Initial text",
      dispatchMode: "queue",
    });
    expect(firstRequest).not.toHaveProperty("appendToTurnId");

    await user.clear(composer);
    await user.type(composer, "Follow-up text");
    const appendButton = screen.getByRole("button", { name: "Append next" });
    expect(appendButton).toBeEnabled();
    await user.dblClick(appendButton);

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Queue" })).toBeDisabled();
    expect(composer).toHaveValue("");
    const appendRequest = sendMessageMock.mock.calls[1]?.[1];
    expect(appendRequest).toMatchObject({
      body: "Follow-up text",
      dispatchMode: "queue",
      appendToTurnId: "append-turn-1",
    });
    expect(appendRequest?.clientUserMessageId).not.toBe(
      firstRequest?.clientUserMessageId,
    );

    await act(async () => {
      firstSend.resolve({
        accepted: false,
        clientUserMessageId: firstRequest!.clientUserMessageId,
        error: "First request rejected",
      });
      await Promise.resolve();
    });
    expect(composer).toHaveValue("");

    await act(async () => {
      appendSend.resolve({
        accepted: true,
        clientUserMessageId: appendRequest!.clientUserMessageId,
        outcome: "queued",
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(composer).toHaveValue(""));
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
  });

  test("typing after turn appendability sends only the new text", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({ status: "Idle" });
    const project = createLiveProjectWithOwner({ owner });
    const firstSend = createDeferred<{
      accepted: boolean;
      turnId?: string;
      clientUserMessageId: string;
      error?: string;
    }>();
    const appendSend = createDeferred<{
      accepted: boolean;
      clientUserMessageId: string;
      outcome?: "queued" | "accepted";
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementation(async (_ownerId, request) =>
      request.appendToTurnId ? appendSend.promise : firstSend.promise,
    );

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "First prompt.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    const firstRequest = sendMessageMock.mock.calls[0]?.[1];
    expect(firstRequest?.body).toBe("First prompt.");

    const appendableOwner = {
      ...owner,
      status: "Running" as const,
      activeTurnId: "append-turn-first",
      appendableTurnId: "append-turn-first",
    };
    await emitEvent({
      revision: 2,
      type: "turn.updated",
      projectId: project.id,
      conversationId: owner.conversationId,
      agent: appendableOwner,
      items: [],
      removedItemIds: [],
    });

    const appendButton = screen.getByRole("button", { name: "Append next" });
    await user.type(composer, "Follow-up.");
    await user.click(appendButton);
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(2));
    expect(composer).toHaveValue("");

    const appendRequest = sendMessageMock.mock.calls[1]?.[1];
    expect(appendRequest).toMatchObject({
      body: "Follow-up.",
      dispatchMode: "queue",
      appendToTurnId: "append-turn-first",
    });
    expect(appendRequest?.clientUserMessageId).not.toBe(
      firstRequest?.clientUserMessageId,
    );
    await user.type(composer, "Another draft.");

    await act(async () => {
      firstSend.resolve({
        accepted: true,
        turnId: "append-turn-first",
        clientUserMessageId: firstRequest!.clientUserMessageId,
      });
      await Promise.resolve();
    });
    expect(composer).toHaveValue("Another draft.");
    await act(async () => {
      appendSend.resolve({
        accepted: true,
        clientUserMessageId: appendRequest!.clientUserMessageId,
        outcome: "queued",
      });
      await Promise.resolve();
    });
    expect(composer).toHaveValue("Another draft.");
  });

  test("Append stays disabled when no new draft text was entered", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({ status: "Idle" });
    const project = createLiveProjectWithOwner({ owner });
    const firstSend = createDeferred<{
      accepted: boolean;
      clientUserMessageId: string;
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementation(async () => firstSend.promise);

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "First prompt.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    await emitEvent({
      revision: 2,
      type: "turn.updated",
      projectId: project.id,
      conversationId: owner.conversationId,
      agent: {
        ...owner,
        status: "Running",
        activeTurnId: "append-turn-empty",
        appendableTurnId: "append-turn-empty",
      },
      items: [],
      removedItemIds: [],
    });

    expect(composer).toHaveValue("");
    expect(screen.getByRole("button", { name: "Append next" })).toBeDisabled();
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
  });

  test("a late first-send error does not overwrite the separate follow-up draft", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({ status: "Idle" });
    const project = createLiveProjectWithOwner({ owner });
    const firstSend = createDeferred<{
      accepted: boolean;
      clientUserMessageId: string;
      error?: string;
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementation(async () => firstSend.promise);

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "First prompt.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    const firstRequest = sendMessageMock.mock.calls[0]?.[1];
    const appendableOwner = {
      ...owner,
      status: "Running" as const,
      activeTurnId: "append-turn-error",
      appendableTurnId: "append-turn-error",
    };
    await emitEvent({
      revision: 2,
      type: "turn.updated",
      projectId: project.id,
      conversationId: owner.conversationId,
      agent: appendableOwner,
      items: [],
      removedItemIds: [],
    });
    await user.type(composer, "Follow-up.");

    await act(async () => {
      firstSend.resolve({
        accepted: false,
        clientUserMessageId: firstRequest!.clientUserMessageId,
        error: "First prompt rejected",
      });
      await Promise.resolve();
    });
    expect(composer).toHaveValue("Follow-up.");
  });

  test("a failed first request restores its original snapshot when no new text was entered", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({ status: "Idle" });
    const project = createLiveProjectWithOwner({ owner });
    const firstSend = createDeferred<{
      accepted: boolean;
      clientUserMessageId: string;
      error?: string;
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementationOnce(async () => firstSend.promise);
    sendMessageMock.mockImplementationOnce(async (_ownerId, request) => ({
      accepted: true,
      clientUserMessageId: request.clientUserMessageId,
    }));

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "Keep this first prompt.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    const firstClientId =
      sendMessageMock.mock.calls[0]?.[1]?.clientUserMessageId;
    const appendableOwner = {
      ...owner,
      status: "Running" as const,
      activeTurnId: "append-turn-failure",
      appendableTurnId: "append-turn-failure",
    };
    await emitEvent({
      revision: 2,
      type: "turn.updated",
      projectId: project.id,
      conversationId: owner.conversationId,
      agent: appendableOwner,
      items: [],
      removedItemIds: [],
    });
    expect(composer).toHaveValue("");

    await act(async () => {
      firstSend.resolve({
        accepted: false,
        clientUserMessageId: firstClientId!,
        error: "First prompt rejected",
      });
      await Promise.resolve();
    });
    expect(composer).toHaveValue("Keep this first prompt.");
    await user.click(screen.getByRole("button", { name: "Queue" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(2));
    expect(sendMessageMock.mock.calls[1]?.[1]).toMatchObject({
      body: "Keep this first prompt.",
      clientUserMessageId: firstClientId,
      dispatchMode: "queue",
    });
    expect(sendMessageMock.mock.calls[1]?.[1]).not.toHaveProperty(
      "appendToTurnId",
    );
  });

  test("retains a separated Agent draft when appendability arrives in another project", async () => {
    const user = userEvent.setup();
    const ownerAConversation = createOwnerConversation({
      id: "append-session-a-conversation",
      title: "Append Session A",
      agentId: "append-session-a-owner",
    });
    const ownerA = createOwnerAgent({
      id: "append-session-a-owner",
      name: ownerAConversation.title,
      conversationId: ownerAConversation.id,
    });
    const projectA = createLiveProjectWithOwner({
      id: "append-session-a-project",
      name: "Append Session A Repo",
      owner: ownerA,
      conversation: ownerAConversation,
    });
    const ownerBConversation = createOwnerConversation({
      id: "append-session-b-conversation",
      title: "Append Session B",
      agentId: "append-session-b-owner",
    });
    const ownerB = createOwnerAgent({
      id: "append-session-b-owner",
      name: ownerBConversation.title,
      conversationId: ownerBConversation.id,
    });
    const projectB = createLiveProjectWithOwner({
      id: "append-session-b-project",
      name: "Append Session B Repo",
      owner: ownerB,
      conversation: ownerBConversation,
    });
    const firstSend = createDeferred<{
      accepted: boolean;
      clientUserMessageId: string;
      turnId?: string;
    }>();
    currentEnvelope = createEnvelope([projectA, projectB], projectA.id);
    sendMessageMock.mockImplementation(async (ownerId, request) =>
      ownerId === ownerA.id && request.appendToTurnId
        ? {
            accepted: true,
            clientUserMessageId: request.clientUserMessageId,
            outcome: "queued",
          }
        : firstSend.promise,
    );

    render(<App />);
    await screen.findByRole("tab", { name: /Append Session A Repo/ });
    const composerA = screen.getByRole("textbox", { name: "Message" });
    await user.type(composerA, "A first prompt.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    const firstRequest = sendMessageMock.mock.calls[0]?.[1];

    await user.click(
      screen.getByRole("tab", { name: /Append Session B Repo/ }),
    );
    const composerB = screen.getByRole("textbox", { name: "Message" });
    await user.type(composerB, "B draft remains here.");
    await emitEvent({
      revision: 2,
      type: "turn.updated",
      projectId: projectA.id,
      conversationId: ownerA.conversationId,
      agent: {
        ...ownerA,
        status: "Running",
        activeTurnId: "append-session-a-turn",
        appendableTurnId: "append-session-a-turn",
      },
      items: [],
      removedItemIds: [],
    });

    await user.click(
      screen.getByRole("tab", { name: /Append Session A Repo/ }),
    );
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    const append = screen.getByRole("button", { name: "Append next" });
    expect(append).toBeDisabled();
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "A follow-up.",
    );
    await user.click(append);
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(2));
    expect(sendMessageMock.mock.calls[1]?.[1]).toMatchObject({
      body: "A follow-up.",
      appendToTurnId: "append-session-a-turn",
      dispatchMode: "queue",
    });
    expect(sendMessageMock.mock.calls[1]?.[1]?.clientUserMessageId).not.toBe(
      firstRequest?.clientUserMessageId,
    );

    await user.click(
      screen.getByRole("tab", { name: /Append Session B Repo/ }),
    );
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "B draft remains here.",
    );
    await act(async () => {
      firstSend.resolve({
        accepted: true,
        clientUserMessageId: firstRequest!.clientUserMessageId,
        turnId: "append-session-a-turn",
      });
      await Promise.resolve();
    });
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "B draft remains here.",
    );
  });

  test("separates text typed before the appendability event without prefix inference", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent({ status: "Idle" });
    const project = createLiveProjectWithOwner({ owner });
    const firstSend = createDeferred<{
      accepted: boolean;
      clientUserMessageId: string;
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    sendMessageMock.mockImplementation(async (_ownerId, request) =>
      request.appendToTurnId
        ? {
            accepted: true,
            clientUserMessageId: request.clientUserMessageId,
            outcome: "queued",
          }
        : firstSend.promise,
    );

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "Original prompt.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    await user.type(composer, "Follow-up typed before event.");
    expect(composer).toHaveValue("Follow-up typed before event.");

    await emitEvent({
      revision: 2,
      type: "turn.updated",
      projectId: project.id,
      conversationId: owner.conversationId,
      agent: {
        ...owner,
        status: "Running",
        activeTurnId: "append-before-event-turn",
        appendableTurnId: "append-before-event-turn",
      },
      items: [],
      removedItemIds: [],
    });
    await user.click(screen.getByRole("button", { name: "Append next" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(2));
    expect(sendMessageMock.mock.calls[1]?.[1]).toMatchObject({
      body: "Follow-up typed before event.",
      appendToTurnId: "append-before-event-turn",
      dispatchMode: "queue",
    });
  });

  test("a late first-send failure preserves an edited draft across project switches", async () => {
    const user = userEvent.setup();
    const ownerAConversation = createOwnerConversation({
      id: "late-failure-a-conversation",
      title: "Late Failure A",
      agentId: "late-failure-a-owner",
    });
    const ownerA = createOwnerAgent({
      id: "late-failure-a-owner",
      name: ownerAConversation.title,
      conversationId: ownerAConversation.id,
    });
    const projectA = createLiveProjectWithOwner({
      id: "late-failure-a-project",
      name: "Late Failure A Repo",
      owner: ownerA,
      conversation: ownerAConversation,
    });
    const ownerBConversation = createOwnerConversation({
      id: "late-failure-b-conversation",
      title: "Late Failure B",
      agentId: "late-failure-b-owner",
    });
    const ownerB = createOwnerAgent({
      id: "late-failure-b-owner",
      name: ownerBConversation.title,
      conversationId: ownerBConversation.id,
    });
    const projectB = createLiveProjectWithOwner({
      id: "late-failure-b-project",
      name: "Late Failure B Repo",
      owner: ownerB,
      conversation: ownerBConversation,
    });
    const firstSend = createDeferred<{
      accepted: boolean;
      clientUserMessageId: string;
      error?: string;
    }>();
    currentEnvelope = createEnvelope([projectA, projectB], projectA.id);
    sendMessageMock.mockImplementationOnce(async () => firstSend.promise);

    render(<App />);
    await screen.findByRole("tab", { name: /Late Failure A Repo/ });
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "A first.",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("tab", { name: /Late Failure B Repo/ }));
    const composerB = screen.getByRole("textbox", { name: "Message" });
    await user.type(composerB, "B draft is independent.");
    await user.click(screen.getByRole("tab", { name: /Late Failure A Repo/ }));
    const composerA = screen.getByRole("textbox", { name: "Message" });
    expect(composerA).toHaveValue("");
    await user.type(composerA, "A newer draft.");
    await user.click(screen.getByRole("tab", { name: /Late Failure B Repo/ }));

    await act(async () => {
      firstSend.resolve({
        accepted: false,
        clientUserMessageId:
          sendMessageMock.mock.calls[0]?.[1]?.clientUserMessageId ?? "missing",
        error: "Late first request rejected",
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "B draft is independent.",
    );
    await user.click(screen.getByRole("tab", { name: /Late Failure A Repo/ }));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "A newer draft.",
    );
    await user.click(screen.getByRole("tab", { name: /Late Failure B Repo/ }));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "B draft is independent.",
    );
  });

  test("routes an appended Worker draft with its current turn ID", async () => {
    const user = userEvent.setup();
    const ownerConversation = createOwnerConversation({
      id: "append-worker-owner-conversation",
      agentId: "append-worker-owner",
      title: "Append Worker Owner",
    });
    const owner = createOwnerAgent({
      id: "append-worker-owner",
      conversationId: ownerConversation.id,
      name: ownerConversation.title,
    });
    const workerConversation: Conversation = {
      id: "append-worker-conversation",
      kind: "worker",
      title: "Append Worker",
      origin: "live",
      agentId: "append-worker",
      messages: [],
      timelineItems: [],
    };
    const worker = createWorkerAgent({
      id: "append-worker",
      name: workerConversation.title,
      conversationId: workerConversation.id,
      status: "Running",
      activeTurnId: "worker-append-turn",
      appendableTurnId: "worker-append-turn",
      parentOwnerId: owner.id,
    });
    const project = createLiveProjectWithOwner({
      owner,
      agents: [owner, worker],
      conversations: [ownerConversation, workerConversation],
      selection: {
        kind: "conversation",
        conversationId: workerConversation.id,
      },
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "Worker follow-up");
    await user.click(screen.getByRole("button", { name: "Append next" }));

    await waitFor(() =>
      expect(sendWorkerMessageMock).toHaveBeenCalledExactlyOnceWith(
        worker.id,
        expect.objectContaining({
          body: "Worker follow-up",
          dispatchMode: "queue",
          appendToTurnId: "worker-append-turn",
          clientUserMessageId: expect.any(String),
        }),
      ),
    );
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  test("shows only the newest reasoning item until later activity arrives", async () => {
    const olderReasoning: ActivityItem = {
      kind: "activity",
      id: "reasoning-old",
      activityType: "reasoning",
      title: "Reasoning",
      body: "older summary",
    };
    const latestReasoning: ActivityItem = {
      kind: "activity",
      id: "reasoning-latest",
      activityType: "reasoning",
      title: "Reasoning",
      body: "latest summary",
    };
    const conversation = createOwnerConversation({
      timelineItems: [
        olderReasoning,
        createOwnerMessage("Earlier reply"),
        latestReasoning,
      ],
    });
    const project = createLiveProjectWithOwner({ conversation });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    expect(
      (await screen.findAllByText("latest summary")).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("older summary")).not.toBeInTheDocument();

    const laterMessage = {
      ...createOwnerMessage("Final reply"),
      id: "owner-message-2",
    };
    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: project.id,
      conversationId: conversation.id,
      item: laterMessage,
    });

    expect(await screen.findByText("Final reply")).toBeInTheDocument();
    expect(screen.queryByText("latest summary")).not.toBeInTheDocument();
  });

  test("follows new timeline content near the bottom and preserves scrolled history", async () => {
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({ timelineItems: [] }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    await screen.findByRole("tab", { name: /Live Repo/ });
    const timeline = screen.getByLabelText("Conversation timeline");
    const scrollTo = vi.fn();
    Object.defineProperties(timeline, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, value: 200 },
      scrollTop: { configurable: true, writable: true, value: 100 },
      scrollTo: { configurable: true, value: scrollTo },
    });

    fireEvent.scroll(timeline);
    await emitEvent({
      revision: 2,
      type: "timeline.upserted",
      projectId: project.id,
      conversationId: project.conversations[0].id,
      item: {
        ...createOwnerMessage("Near the bottom"),
        id: "owner-message-near-bottom",
      },
    });

    expect(scrollTo).toHaveBeenCalledWith({ top: 200 });

    Object.defineProperty(timeline, "scrollTop", {
      configurable: true,
      writable: true,
      value: 20,
    });
    Object.defineProperty(timeline, "scrollHeight", {
      configurable: true,
      value: 300,
    });
    fireEvent.scroll(timeline);
    scrollTo.mockClear();

    await emitEvent({
      revision: 3,
      type: "timeline.upserted",
      projectId: project.id,
      conversationId: project.conversations[0].id,
      item: {
        ...createOwnerMessage("Older history remains inspectable"),
        id: "owner-message-scrolled-up",
      },
    });

    expect(scrollTo).not.toHaveBeenCalled();
    expect(timeline.scrollTop).toBe(20);
  });

  test("expands command and file changes independently in the timeline", async () => {
    const user = userEvent.setup();
    const longCommandBody =
      "pnpm test --run --reporter=verbose --coverage --project web --watch=false";
    const command: ActivityItem = {
      kind: "activity",
      id: "command-1",
      activityType: "command",
      title: "Ran command",
      body: longCommandBody,
      detail:
        "PASS src/App.test.tsx\nPASS src/modelCatalog.test.ts\nPASS src/state.test.ts",
      cwd: "/work/repos/live-repo",
      durationMs: 1200,
      status: "completed",
    };
    const fileChange: ActivityItem = {
      kind: "activity",
      id: "file-change-1",
      activityType: "fileChange",
      title: "Edited files",
      body: "src/App.tsx",
      paths: ["src/App.tsx"],
      detail: "@@ patch @@",
      status: "completed",
    };
    const mcpTool: ActivityItem = {
      kind: "activity",
      id: "mcp-tool-1",
      activityType: "mcpTool",
      title: "MCP tool",
      body: "local/tool",
      detail: "completed",
      status: "completed",
    };
    const webSearch: ActivityItem = {
      kind: "activity",
      id: "web-search-1",
      activityType: "webSearch",
      title: "Web search",
      body: "OwnerFlow docs",
      status: "completed",
    };
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({
        timelineItems: [command, fileChange, mcpTool, webSearch],
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const commandGroupToggle = await screen.findByRole("button", {
      name: "Ran commands: pnpm*1",
    });
    const commandCard = commandGroupToggle.closest("article");
    expect(commandCard).not.toBeNull();
    await user.click(commandGroupToggle);
    const webSearchCard = screen.getByRole("article", { name: "Web search" });
    expect(webSearchCard).not.toHaveClass("timeline-card--expandable");
    const webSearchDisclosure = within(webSearchCard).getByRole("button", {
      name: "Show details",
    });
    expect(
      screen.getAllByRole("button", { name: "Show details" }),
    ).toHaveLength(1);
    expect(webSearchDisclosure).toHaveAttribute("aria-expanded", "false");
    await user.click(webSearchDisclosure);
    expect(webSearchDisclosure).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText("PASS src/App.test.tsx")).not.toBeInTheDocument();
    expect(screen.getAllByText(longCommandBody)).toHaveLength(2);
    const commandBubble = within(commandCard!).getByRole("button", {
      name: longCommandBody,
    });
    expect(commandBubble).toHaveAttribute("aria-expanded", "false");
    expect(
      commandCard!.querySelectorAll(".timeline-card__content"),
    ).toHaveLength(0);

    await user.click(commandBubble);

    await waitFor(() =>
      expect(commandCard).toHaveTextContent("PASS src/App.test.tsx"),
    );
    expect(commandBubble).toHaveAttribute("aria-expanded", "true");
    expect(
      commandCard!.querySelectorAll(".timeline-card__content"),
    ).toHaveLength(1);
    expect(screen.getAllByText(longCommandBody)).toHaveLength(3);

    const fileChangeCard = screen.getByRole("article", {
      name: "Edited files",
    });
    const fileChangeBubble = within(fileChangeCard).getByRole("button", {
      name: "Edited files src/App.tsx",
    });
    expect(fileChangeBubble).toHaveAttribute("aria-expanded", "false");
    await user.click(within(fileChangeBubble).getByText("src/App.tsx"));
    expect(fileChangeBubble).toHaveAttribute("aria-expanded", "true");
    expect(fileChangeCard).toHaveTextContent("@@ patch @@");
    expect(commandBubble).toHaveAttribute("aria-expanded", "true");

    await user.click(commandBubble);
    await waitFor(() =>
      expect(commandBubble).toHaveAttribute("aria-expanded", "false"),
    );
    expect(fileChangeBubble).toHaveAttribute("aria-expanded", "true");
  });

  test("renders one truthful Project Memory MCP result card with expandable safe details", async () => {
    const mcpTool: ActivityItem = {
      kind: "activity",
      id: "memory-mcp-1",
      activityType: "mcpTool",
      title: "MCP tool",
      body: "owner/document - FlowMemory/decision.md",
      status: "failed",
      detail: JSON.stringify(
        {
          phase: "result",
          request: {
            mode: "modify",
            path: "FlowMemory/decision.md",
            startLine: 1,
            confirmPrefix: "old marker",
            endLine: 2,
            endSuffix: "end marker",
            content: "replacement\n",
          },
          result: {
            status: "failed",
            operation: "document",
            mode: "modify",
            message: "confirmPrefix was not found on startLine",
          },
        },
        null,
        2,
      ),
    };
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({ timelineItems: [mcpTool] }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    const user = userEvent.setup();

    render(<App />);

    const card = await screen.findByRole("article", { name: "MCP tool" });
    expect(card).toHaveTextContent("Failed");
    expect(card).toHaveTextContent("FlowMemory/decision.md");
    expect(card).not.toHaveTextContent("external change");
    const mcpBubble = within(card).getByRole("button", {
      name: "MCP tool " + mcpTool.body + ", Failed",
    });
    expect(mcpBubble).toHaveAttribute("aria-expanded", "false");
    await user.click(mcpBubble);
    expect(card).toHaveTextContent("confirmPrefix was not found");
    expect(mcpBubble).toHaveAttribute("aria-expanded", "true");
  });

  test("renders Project Memory MCP request, progress, and result states", async () => {
    const statuses = [
      ["memory-request", "queued", "Queued"],
      ["memory-progress", "inProgress", "Running"],
      ["memory-success", "succeeded", "Succeeded"],
      ["memory-conflict", "conflict", "Conflict"],
      ["memory-approval", "awaiting_approval", "Awaiting approval"],
      ["memory-failure", "failed", "Failed"],
    ] as const;
    const activities: ActivityItem[] = statuses.map(([id, status]) => ({
      kind: "activity",
      id,
      activityType: "mcpTool",
      title: "MCP tool",
      body: "owner/document - FlowMemory/decision.md",
      status,
      detail: JSON.stringify({ status }, null, 2),
    }));
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({ timelineItems: activities }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const cards = await screen.findAllByRole("article", { name: "MCP tool" });
    expect(cards).toHaveLength(statuses.length);
    statuses.forEach(([, status, label], index) => {
      if (status === "succeeded") {
        expect(
          within(cards[index] as HTMLElement).queryByText(label),
        ).toBeNull();
        return;
      }
      expect(within(cards[index] as HTMLElement).getByText(label)).toHaveClass(
        "badge",
      );
    });
  });

  test("renders the exact Project Memory delete approval and accepts its confirmation", async () => {
    const user = userEvent.setup();
    const action = createMcpFormAction({
      id: "memory-delete-approval",
      title: "Project Memory approval",
      serverName: "owner",
      message:
        "Approve deleting only source-root FlowMemory/decision.md. No other file will be deleted.",
      requestedSchema: {
        type: "object",
        properties: {
          confirm: {
            type: "boolean",
            title: "Delete this exact FlowMemory file",
            description: "Approve only the relative path shown above.",
          },
        },
        required: ["confirm"],
      },
    });
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({ timelineItems: [action] }),
      owner: createOwnerAgent({ status: "Action required" }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const card = await screen.findByRole("article", {
      name: "Project Memory approval",
    });
    expect(card).toHaveTextContent("FlowMemory/decision.md");
    expect(card).toHaveTextContent("No other file will be deleted.");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await user.click(
      within(card).getByRole("checkbox", {
        name: /^Delete this exact FlowMemory file/,
      }),
    );
    await user.click(within(card).getByRole("button", { name: "Accept" }));

    await waitFor(() =>
      expect(respondActionMock).toHaveBeenCalledWith(
        action.id,
        expect.objectContaining({
          actionKind: "mcpServer/elicitation/request",
          response: {
            action: "accept",
            content: { confirm: true },
            _meta: null,
          },
        }),
      ),
    );
  });

  test("places the idle Owner status badge in the conversation header", async () => {
    const project = createLiveProjectWithOwner();
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const heading = await screen.findByRole("heading", {
      name: "Frontend Owner",
    });
    const header = heading.closest("header");
    expect(header).not.toBeNull();
    expect(within(header as HTMLElement).getByText("Idle")).toHaveClass(
      "badge",
    );
    expect(
      within(header as HTMLElement).queryByText("Status"),
    ).not.toBeInTheDocument();
  });

  test("shows the Working badge and dots for an active live Owner turn", async () => {
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        status: "Running",
        activeTurnId: "turn-1",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    const heading = await screen.findByRole("heading", {
      name: "Frontend Owner",
    });
    const header = heading.closest("header");
    expect(header).not.toBeNull();
    const workingBadge = within(header as HTMLElement).getByText("Working");
    expect(workingBadge).toHaveClass("badge");
    expect(workingBadge).toHaveAttribute("data-tone", "working");

    const timeline = screen.getByLabelText("Conversation timeline");
    const workingIndicator = timeline.querySelector(
      ".timeline-list__working-indicator",
    );
    expect(workingIndicator).not.toBeNull();
    expect(timeline.lastElementChild).toBe(workingIndicator);
  });

  test.each(["Action required", "Interrupted", "Error"] as const)(
    "hides the working indicator while the Owner is %s",
    async (status) => {
      const project = createLiveProjectWithOwner({
        owner: createOwnerAgent({
          status,
          activeTurnId: "turn-1",
        }),
      });
      currentEnvelope = createEnvelope([project], project.id);

      render(<App />);

      expect(
        await screen.findByRole("heading", { name: "Frontend Owner" }),
      ).toBeInTheDocument();
      expect(screen.queryByText("Working")).not.toBeInTheDocument();
      expect(
        screen
          .getByLabelText("Conversation timeline")
          .querySelector(".timeline-list__working-indicator"),
      ).toBeNull();
    },
  );

  test("renders streamed markdown, activity, and action cards, disables Send while pending, and resolves on the resolved event", async () => {
    const user = userEvent.setup();
    const ownerMessage = createOwnerMessage("## Plan\n- Verify the layout");
    const commandActivity = createCommandActivity();
    const pendingAction = createCommandApprovalAction();
    const conversation = createOwnerConversation({
      timelineItems: [ownerMessage, commandActivity, pendingAction],
    });
    const project = createLiveProjectWithOwner({
      conversation,
      owner: createOwnerAgent({
        status: "Action required",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    const responseDeferred = createDeferred<{
      actionId: string;
      accepted: boolean;
    }>();
    respondActionMock.mockImplementation(async () => responseDeferred.promise);

    render(<App />);

    expect(await screen.findByText("Plan")).toBeInTheDocument();
    expect(screen.getByText("Verify the layout")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Ran commands: pnpm*1" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("pnpm test").length).toBeGreaterThan(0);

    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Can I send this?",
    );
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Interrupt agent" }),
    ).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Accept" }));
    await user.click(screen.getByRole("button", { name: "Accept" }));

    const respondingAction = {
      ...pendingAction,
      status: "responding" as const,
    };
    const respondingConversation = createOwnerConversation({
      ...conversation,
      timelineItems: [ownerMessage, commandActivity, respondingAction],
    });
    currentEnvelope = createEnvelope(
      [
        withConversation(project, respondingConversation, {
          status: "Action required",
        }),
      ],
      project.id,
      2,
    );
    await emitEvent({
      revision: 2,
      type: "action.changed",
      projectId: project.id,
      conversationId: respondingConversation.id,
      item: respondingAction,
    });

    expect(respondActionMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Responding")).toBeInTheDocument();

    const resolvedConversation = createOwnerConversation({
      ...conversation,
      timelineItems: [
        ownerMessage,
        commandActivity,
        { ...pendingAction, status: "resolved" as const },
      ],
    });
    currentEnvelope = createEnvelope(
      [
        withConversation(project, resolvedConversation, {
          status: "Running",
        }),
      ],
      project.id,
      3,
    );
    await emitEvent({
      revision: 3,
      type: "action.resolved",
      projectId: project.id,
      conversationId: resolvedConversation.id,
      actionId: pendingAction.id,
    });
    await emitEvent({
      revision: 4,
      type: "turn.updated",
      projectId: project.id,
      conversationId: resolvedConversation.id,
      agent: createOwnerAgent({
        status: "Running",
        activeTurnId: "turn-after-approval",
      }),
      items: [],
      removedItemIds: [],
    });

    await act(async () => {
      responseDeferred.resolve({
        actionId: pendingAction.id,
        accepted: true,
      });
      await Promise.resolve();
    });

    expect(await screen.findByText("Resolved")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Queue" })).toBeEnabled();
    expect(fetchCoordinatorStateMock).toHaveBeenCalledTimes(1);
  });

  test("keeps Send disabled while an errored turn is awaiting completion", async () => {
    const user = userEvent.setup();
    const conversation = createOwnerConversation();
    const project = createLiveProjectWithOwner({
      conversation,
      owner: createOwnerAgent({
        status: "Error",
        activeTurnId: "turn-1",
        runtimeError: "Provider rejected the request",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Retry");

    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  test("renders a failed action as terminal and shows its transport error", async () => {
    const failedAction = createCommandApprovalAction({
      status: "failed",
      error: "App Server exited: code=9 signal=null",
    });
    const conversation = createOwnerConversation({
      timelineItems: [failedAction],
    });
    const project = createLiveProjectWithOwner({
      conversation,
      owner: createOwnerAgent({ status: "Error" }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    expect(await screen.findByText("Failed")).toBeInTheDocument();
    expect(
      screen.getByText("App Server exited: code=9 signal=null"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Accept" }),
    ).not.toBeInTheDocument();
  });

  test("reconnect ready fetches a fresh snapshot and clears the disconnect error", async () => {
    const initialProject = createBlankLiveProject({
      id: "project-live-1",
      name: "Initial Live Repo",
      repoPath: "/work/repos/initial-live-repo",
      gitCommonDir: "/work/repos/initial-live-repo/.git",
    });
    currentEnvelope = createEnvelope([initialProject], initialProject.id, 1);

    render(<App />);

    expect(
      await screen.findByRole("tab", { name: /Initial Live Repo/ }),
    ).toBeInTheDocument();

    await act(async () => {
      streamHandlers?.onError("Coordinator event stream disconnected");
    });

    expect(
      screen.getByText("Coordinator event stream disconnected"),
    ).toBeInTheDocument();

    const reconnectedProject = createBlankLiveProject({
      id: "project-live-2",
      name: "Reconnected Live Repo",
      repoPath: "/work/repos/reconnected-live-repo",
      gitCommonDir: "/work/repos/reconnected-live-repo/.git",
    });
    currentEnvelope = createEnvelope(
      [reconnectedProject],
      reconnectedProject.id,
      3,
    );

    await act(async () => {
      await streamHandlers?.onReady(3);
    });

    expect(
      await screen.findByRole("tab", { name: /Reconnected Live Repo/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Coordinator event stream disconnected"),
    ).not.toBeInTheDocument();
  });

  test("refreshes runtime command approval mode on reconnect without replacing rule drafts", async () => {
    const user = userEvent.setup();
    const enabledSettings = createSettingsSnapshot();
    enabledSettings.approvalRules = {
      status: "available",
      rules: [
        {
          id: "draft-rule",
          kind: "command",
          pattern: "initial",
          decision: "accept",
          reason: "Initial rule",
        },
      ],
    };
    enabledSettings.automaticCommandApproval = { mode: "until-disabled" };
    const resetSettings = createSettingsSnapshot();
    resetSettings.approvalRules = enabledSettings.approvalRules;
    resetSettings.automaticCommandApproval = { mode: "off" };
    fetchCoordinatorSettingsMock
      .mockResolvedValueOnce({ revision: 1, settings: enabledSettings })
      .mockResolvedValueOnce({ revision: 2, settings: resetSettings });

    currentEnvelope = createEnvelope([], "", 1);
    render(<App />);
    await waitForCoordinatorReady();
    await openSystemSettings(user);
    const section = await openSettingsSection("Global Approval Rules", user);
    const mode = within(section).getByLabelText("Automatic command approvals");
    await waitFor(() => expect(mode).toHaveValue("until-disabled"));

    const regularExpression =
      within(section).getByLabelText("Regular expression");
    await user.clear(regularExpression);
    await user.type(regularExpression, "draft rule");

    await act(async () => {
      streamHandlers?.onError("Coordinator event stream disconnected");
      await streamHandlers?.onReady(1, 2);
    });

    await waitFor(() => {
      expect(fetchCoordinatorSettingsMock).toHaveBeenCalledTimes(2);
      expect(mode).toHaveValue("off");
    });
    expect(regularExpression).toHaveValue("draft rule");
  });

  test("accepts lower and equal revisions from a new Coordinator stream and applies its events", async () => {
    const initialProject = createBlankLiveProject({
      id: "project-old-instance",
      name: "Old Instance",
      repoPath: "/work/repos/old-instance",
      gitCommonDir: "/work/repos/old-instance/.git",
    });
    currentEnvelope = createEnvelope([initialProject], initialProject.id, 100);
    render(<App />);
    await screen.findByRole("tab", { name: /Old Instance/ });

    const snapshot = createEnvelope([], "", 1);
    const snapshotDeferred = createDeferred<StateEnvelope>();
    fetchCoordinatorStateMock.mockImplementationOnce(
      () => snapshotDeferred.promise,
    );
    const reconnectedProject = createBlankLiveProject({
      id: "project-new-instance",
      name: "New Instance",
      repoPath: "/work/repos/new-instance",
      gitCommonDir: "/work/repos/new-instance/.git",
    });
    const ready = streamHandlers?.onReady(1);
    await act(async () => {
      streamHandlers?.onEvent({
        revision: 2,
        type: "project.upserted",
        project: reconnectedProject,
      });
      snapshotDeferred.resolve(snapshot);
      await ready;
    });
    expect(
      await screen.findByRole("tab", { name: /New Instance/ }),
    ).toBeInTheDocument();

    currentEnvelope = createEnvelope(
      [
        createBlankLiveProject({
          id: "project-equal-instance",
          name: "Equal Instance",
          repoPath: "/work/repos/equal-instance",
          gitCommonDir: "/work/repos/equal-instance/.git",
        }),
      ],
      "project-equal-instance",
      2,
    );
    await act(async () => {
      await streamHandlers?.onReady(2);
    });
    expect(
      await screen.findByRole("tab", { name: /Equal Instance/ }),
    ).toBeInTheDocument();
  });

  test("ignores superseded snapshot success and failure responses", async () => {
    const initial = createBlankLiveProject({
      id: "project-snapshot-initial",
      name: "Snapshot Initial",
      repoPath: "/work/repos/snapshot-initial",
      gitCommonDir: "/work/repos/snapshot-initial/.git",
    });
    currentEnvelope = createEnvelope([initial], initial.id, 10);
    render(<App />);
    await screen.findByRole("tab", { name: /Snapshot Initial/ });

    const stale = createDeferred<StateEnvelope>();
    const current = createDeferred<StateEnvelope>();
    fetchCoordinatorStateMock
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => current.promise);
    const staleReady = streamHandlers?.onReady(1);
    const currentReady = streamHandlers?.onReady(2);
    current.resolve(
      createEnvelope(
        [
          createBlankLiveProject({
            id: "project-current-snapshot",
            name: "Current Snapshot",
            repoPath: "/work/repos/current-snapshot",
            gitCommonDir: "/work/repos/current-snapshot/.git",
          }),
        ],
        "project-current-snapshot",
        2,
      ),
    );
    await act(async () => {
      await currentReady;
    });
    stale.reject(new Error("stale snapshot failed"));
    await expect(staleReady).resolves.toBeUndefined();
    expect(
      await screen.findByRole("tab", { name: /Current Snapshot/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText("stale snapshot failed")).not.toBeInTheDocument();
  });

  test("retries a failed snapshot while the stream remains open and cleans the retry on unmount", async () => {
    const initial = createBlankLiveProject({
      id: "project-retry-initial",
      name: "Retry Initial",
      repoPath: "/work/repos/retry-initial",
      gitCommonDir: "/work/repos/retry-initial/.git",
    });
    currentEnvelope = createEnvelope([initial], initial.id, 1);
    const { unmount } = render(<App />);
    await screen.findByRole("tab", { name: /Retry Initial/ });
    vi.useFakeTimers();
    const recovered = createBlankLiveProject({
      id: "project-retry-recovered",
      name: "Retry Recovered",
      repoPath: "/work/repos/retry-recovered",
      gitCommonDir: "/work/repos/retry-recovered/.git",
    });
    fetchCoordinatorStateMock
      .mockRejectedValueOnce(new Error("snapshot unavailable"))
      .mockResolvedValueOnce(createEnvelope([recovered], recovered.id, 2));
    const failedReady = streamHandlers?.onReady(1);
    await act(async () => {
      await failedReady;
    });
    expect(screen.getByText("snapshot unavailable")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(
      screen.getByRole("tab", { name: /Retry Recovered/ }),
    ).toBeInTheDocument();
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    vi.useRealTimers();
  });

  test("accepts an authoritative same-revision snapshot on a new stream", async () => {
    const initialProject = createLiveProjectWithOwner({
      name: "Erroring Live Repo",
    });
    currentEnvelope = createEnvelope([initialProject], initialProject.id, 1);

    render(<App />);

    await screen.findByRole("tab", { name: /Erroring Live Repo/ });

    const failedConversation = createOwnerConversation({
      timelineItems: [
        {
          kind: "activity",
          id: "provider-error-1",
          activityType: "error",
          title: "App Server failure",
          body: "Provider rejected the request",
        },
      ],
    });
    const failedProject = withConversation(initialProject, failedConversation, {
      status: "Error",
      runtimeError: "Provider rejected the request",
    });

    await emitEvent({
      revision: 2,
      type: "project.upserted",
      project: failedProject,
      projectId: failedProject.id,
    });

    expect(
      screen.getAllByText("Provider rejected the request", { exact: false }),
    ).not.toHaveLength(0);

    currentEnvelope = createEnvelope([initialProject], initialProject.id, 2);
    await act(async () => {
      await streamHandlers?.onReady(2);
    });

    expect(
      screen.queryByText("Provider rejected the request", { exact: false }),
    ).not.toBeInTheDocument();
  });

  test("command approval honors available decisions and re-enables on response failure", async () => {
    const user = userEvent.setup();
    const pendingAction = createCommandApprovalAction({
      availableDecisions: ["decline"],
    });
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({
        timelineItems: [pendingAction],
      }),
      owner: createOwnerAgent({
        status: "Action required",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    respondActionMock.mockRejectedValueOnce(new Error("Server said no"));

    render(<App />);

    expect(await screen.findByText("Command approval")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Accept" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Accept for session" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Cancel" }),
    ).not.toBeInTheDocument();

    const declineButton = screen.getByRole("button", { name: "Decline" });
    await user.click(declineButton);

    expect(await screen.findByText("Server said no")).toBeInTheDocument();
    await waitFor(() => expect(declineButton).toBeEnabled());
    await user.click(declineButton);
    expect(respondActionMock).toHaveBeenCalledTimes(2);
  });

  test("MCP form supports integer fields, titled enums, and multi-select arrays", async () => {
    const user = userEvent.setup();
    const action = createMcpFormAction();
    const project = createLiveProjectWithOwner({
      conversation: createOwnerConversation({
        timelineItems: [action],
      }),
      owner: createOwnerAgent({
        status: "Action required",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    expect(await screen.findByText("MCP form")).toBeInTheDocument();

    await user.clear(screen.getByRole("spinbutton", { name: "Count" }));
    await user.type(screen.getByRole("spinbutton", { name: "Count" }), "2");
    await user.selectOptions(screen.getByRole("combobox", { name: "Mode" }), [
      "fast",
    ]);
    await user.click(screen.getByRole("checkbox", { name: "Beta" }));
    await user.click(screen.getByRole("button", { name: "Accept" }));

    expect(respondActionMock).toHaveBeenCalledWith(
      action.id,
      expect.objectContaining({
        response: expect.objectContaining({
          action: "accept",
          content: {
            count: 2,
            mode: "fast",
            targets: ["beta"],
          },
        }),
      }),
    );
  });

  test("buffers SSE updates until the initial snapshot loads", async () => {
    autoReady = false;
    const bufferedProject = createBlankLiveProject({
      id: "project-buffered-1",
      name: "Buffered Live Repo",
      repoPath: "/work/repos/buffered-live-repo",
      gitCommonDir: "/work/repos/buffered-live-repo/.git",
    });
    const snapshot = createEnvelope([], "", 1);
    const deferredSnapshot = createDeferred<StateEnvelope>();

    fetchCoordinatorStateMock.mockImplementationOnce(
      () => deferredSnapshot.promise,
    );

    render(<App />);

    await act(async () => {
      streamHandlers?.onEvent({
        revision: 2,
        type: "project.upserted",
        project: bufferedProject,
      });
    });

    const readyTask = streamHandlers?.onReady(1);
    deferredSnapshot.resolve(snapshot);
    await act(async () => {
      await readyTask;
    });

    const liveTab = await screen.findByRole("tab", {
      name: /Buffered Live Repo/,
    });
    expect(liveTab.textContent?.trim()).toBe("Buffered Live Repo");
  });

  test("keeps a Recovery failed Owner visible and disables Send", async () => {
    const user = userEvent.setup();
    const conversation = createOwnerConversation();
    const project = createLiveProjectWithOwner({
      conversation,
      owner: createOwnerAgent({
        status: "Recovery failed",
        runtimeError: "thread/resume failed",
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    expect(
      (await screen.findAllByText(/Recovery failed/)).length,
    ).toBeGreaterThan(0);
    await user.type(screen.getByLabelText("Message"), "Try again");

    expect(
      screen.getByRole("button", { name: /Frontend Owner/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  test("offers Repair only for a supported Coordinator recovery and applies the repaired snapshot", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([]);
    currentEnvelope.state.runtime = {
      status: "recovery-failed",
      message: "Persisted project recovery failed",
      repair: { kind: "worker-initial-message-conflict", messageCount: 2 },
    };
    let finishRepair!: (value: StateEnvelope) => void;
    vi.mocked(coordinator.repairCoordinatorRecovery).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishRepair = resolve;
        }),
    );
    render(<App />);
    const repair = await screen.findByRole("button", { name: "Repair" });
    await user.click(repair);
    expect(screen.getByRole("button", { name: "Repairing…" })).toBeDisabled();
    expect(coordinator.repairCoordinatorRecovery).toHaveBeenCalledTimes(1);
    currentEnvelope = createEnvelope([]);
    currentEnvelope.revision += 10;
    currentEnvelope.state.revision = currentEnvelope.revision;
    await act(async () => finishRepair(currentEnvelope));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /Repair/ }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByText("Persisted project recovery failed"),
    ).not.toBeInTheDocument();
  });

  test("revalidates the selected page after a same-generation recovery repair advances history", async () => {
    const user = userEvent.setup();
    const beforeRepair = {
      ...createOwnerMessage("Before repair rebuild"),
      id: "before-repair-rebuild",
    };
    const afterRepair = {
      ...createOwnerMessage("After repair rebuild"),
      id: "after-repair-rebuild",
    };
    const conversation = createOwnerConversation({
      timelineItems: [beforeRepair],
    });
    const project = createLiveProjectWithOwner({
      conversation,
      owner: createOwnerAgent({ status: "Recovery failed" }),
    });
    currentEnvelope = createEnvelope([project], project.id, 1);
    currentEnvelope.state.runtime = {
      status: "recovery-failed",
      message: "Persisted project recovery failed",
      repair: { kind: "worker-initial-message-conflict", messageCount: 1 },
    };

    render(<App />);
    expect(
      await screen.findByText("Before repair rebuild"),
    ).toBeInTheDocument();

    const repairedProject = {
      ...project,
      conversations: [{ ...conversation, messages: [], timelineItems: [] }],
    };
    const repairedEnvelope = createEnvelope([repairedProject], project.id, 2);
    fetchConversationTimelineMock.mockResolvedValueOnce({
      revision: 2,
      page: 0,
      pageCount: 1,
      items: [afterRepair],
    });
    vi.mocked(coordinator.repairCoordinatorRecovery).mockResolvedValueOnce(
      repairedEnvelope,
    );

    await user.click(screen.getByRole("button", { name: "Repair" }));
    expect(await screen.findByText("After repair rebuild")).toBeInTheDocument();
    expect(fetchConversationTimelineMock).toHaveBeenCalledTimes(2);
    expect(fetchConversationTimelineMock).toHaveBeenLastCalledWith(
      {
        conversationId: conversation.id,
        page: 0,
        projectId: project.id,
      },
      expect.any(AbortSignal),
    );
  });

  test.each(["recovery-failed", "error"] as const)(
    "hides Repair for unsupported %s errors",
    async (status) => {
      const project = createLiveProjectWithOwner();
      currentEnvelope = createEnvelope([project], project.id);
      currentEnvelope.state.runtime = {
        status,
        message: "Unsupported Coordinator failure",
      };
      render(<App />);
      await screen.findByText("Unsupported Coordinator failure");
      expect(
        screen.queryByRole("button", { name: "Repair" }),
      ).not.toBeInTheDocument();
    },
  );

  test("refreshes repair capability after failure and keeps the error visible", async () => {
    const user = userEvent.setup();
    currentEnvelope = createEnvelope([]);
    currentEnvelope.state.runtime = {
      status: "recovery-failed",
      message: "Persisted project recovery failed",
      repair: { kind: "worker-initial-message-conflict", messageCount: 1 },
    };
    vi.mocked(coordinator.repairCoordinatorRecovery).mockImplementation(
      async () => {
        currentEnvelope = {
          ...currentEnvelope,
          revision: 10,
          state: {
            ...currentEnvelope.state,
            revision: 10,
            runtime: {
              status: "recovery-failed",
              message: "Persisted project recovery failed",
            },
          },
        };
        throw new Error("Repair no longer available");
      },
    );
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Repair" }));
    expect(
      (await screen.findAllByText("Repair no longer available")).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "Repair" }),
    ).not.toBeInTheDocument();
  });

  test("failed Owner deletion keeps the Owner visible and retryable", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    currentEnvelope = createEnvelope([project], project.id);
    deleteOwnerMock.mockRejectedValueOnce(new Error("thread delete failed"));

    render(<App />);

    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(screen.getByRole("button", { name: "Delete Owner" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Owner" });
    expect(deleteOwnerMock).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /deletes the current Owner/,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Delete Owner" }),
    );

    expect(
      await within(dialog).findByText("thread delete failed"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Frontend Owner/ }),
    ).toBeInTheDocument();
    expect(deleteOwnerMock).toHaveBeenCalledWith(
      "owner-1",
      expect.objectContaining({
        worktreeMode: "keep",
      }),
    );
  });

  test("uses strict deletion status when the project snapshot hides nested submodule changes", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        worktreeStatus: {
          path: "/tmp/owner-worktree",
          availability: "available",
          branch: "owner/frontend-owner-1234",
          currentHead: "abcdef1234567890abcdef1234567890abcdef12",
          shortHead: "abcdef1",
          clean: true,
          changedPaths: [],
        },
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    const strictWorktreeStatus: GitCheckoutStatus = {
      path: "/tmp/owner-worktree",
      availability: "available",
      branch: "owner/frontend-owner-1234",
      currentHead: "abcdef1234567890abcdef1234567890abcdef12",
      shortHead: "abcdef1",
      clean: false,
      changedPaths: ["nested/child/entry.txt"],
    };
    fetchOwnerDeletionWorktreeStatusMock.mockResolvedValueOnce({
      ownerId: "owner-1",
      worktreeStatus: strictWorktreeStatus,
    });

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(screen.getByRole("button", { name: "Delete Owner" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Owner" });

    await user.click(
      within(dialog).getByRole("radio", {
        name: "Remove managed worktree, retain branch",
      }),
    );
    expect(fetchOwnerDeletionWorktreeStatusMock).toHaveBeenCalledWith(
      "owner-1",
    );
    expect(
      within(dialog).getByText(
        "I understand the managed worktree will be removed.",
      ),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByText(
        "I understand that uncommitted changes will be discarded.",
      ),
    ).toBeInTheDocument();
    const submit = within(dialog).getByRole("button", { name: "Delete Owner" });
    expect(submit).toBeDisabled();

    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /managed worktree will be removed/,
      }),
    );
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /uncommitted changes will be discarded/,
      }),
    );
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /deletes the current Owner/,
      }),
    );
    expect(submit).toBeEnabled();
    await user.click(submit);

    expect(deleteOwnerMock).toHaveBeenCalledWith(
      "owner-1",
      expect.objectContaining({
        worktreeMode: "remove",
        confirmRemoval: true,
        confirmDiscardChanges: true,
      }),
    );
  });

  test("blocks worktree removal when strict status inspection fails", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    currentEnvelope = createEnvelope([project], project.id);
    fetchOwnerDeletionWorktreeStatusMock.mockRejectedValueOnce(
      new Error("fatal: nested submodule status failed"),
    );

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(screen.getByRole("button", { name: "Delete Owner" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Owner" });
    await user.click(
      within(dialog).getByRole("radio", {
        name: "Remove managed worktree, retain branch",
      }),
    );

    expect(
      await within(dialog).findByText("fatal: nested submodule status failed"),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /managed worktree will be removed/,
      }),
    );
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /deletes the current Owner/,
      }),
    );
    expect(
      within(dialog).getByRole("button", { name: "Delete Owner" }),
    ).toBeDisabled();
    expect(deleteOwnerMock).not.toHaveBeenCalled();
  });

  test("allows the existing removal confirmation when the worktree is already missing", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        worktreeStatus: {
          path: "/tmp/owner-worktree",
          availability: "available",
          branch: "owner/frontend-owner-1234",
          currentHead: "abcdef1234567890abcdef1234567890abcdef12",
          shortHead: "abcdef1",
          clean: false,
          changedPaths: ["nested/child/entry.txt"],
        },
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);
    fetchOwnerDeletionWorktreeStatusMock.mockResolvedValueOnce({
      ownerId: "owner-1",
      worktreeStatus: {
        path: "/tmp/owner-worktree",
        availability: "missing",
        branch: null,
        currentHead: null,
        shortHead: null,
        clean: null,
        changedPaths: [],
      },
    });

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(screen.getByRole("button", { name: "Delete Owner" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Owner" });
    await user.click(
      within(dialog).getByRole("radio", {
        name: "Remove managed worktree, retain branch",
      }),
    );

    expect(
      await within(dialog).findByText(
        "I understand the managed worktree will be removed.",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByText(
        "I understand that uncommitted changes will be discarded.",
      ),
    ).not.toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /managed worktree will be removed/,
      }),
    );
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /deletes the current Owner/,
      }),
    );
    const submit = within(dialog).getByRole("button", { name: "Delete Owner" });
    expect(submit).toBeEnabled();
    await user.click(submit);

    expect(deleteOwnerMock).toHaveBeenCalledWith(
      "owner-1",
      expect.objectContaining({
        worktreeMode: "remove",
        confirmRemoval: true,
      }),
    );
  });

  test("removes an Owner only after the server accepts deletion and keeps the project open", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const blankProject = createBlankLiveProject({ id: project.id });
    currentEnvelope = createEnvelope([project], project.id);
    deleteOwnerMock.mockResolvedValueOnce({
      accepted: true,
      project: blankProject,
      ownerId: "owner-1",
      worktreeMode: "keep",
      worktreeRemoved: false,
    });

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(screen.getByRole("button", { name: "Inspect Agent" }));
    await user.click(screen.getByRole("button", { name: "Delete Owner" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Owner" });
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /deletes the current Owner/,
      }),
    );
    currentEnvelope = createEnvelope([blankProject], blankProject.id, 2);
    await user.click(
      within(dialog).getByRole("button", { name: "Delete Owner" }),
    );

    expect(
      (await screen.findAllByRole("button", { name: "Add Owner" })).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: /Frontend Owner/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Agent Inspector" }),
    ).not.toBeInTheDocument();
  });

  test("disables the header delete action while deletion is pending", async () => {
    const user = userEvent.setup();
    const project = createLiveProjectWithOwner();
    const deleteDeferred = createDeferred<{
      accepted: boolean;
      project: Project;
      ownerId: string;
      worktreeMode: "keep";
      worktreeRemoved: boolean;
    }>();
    currentEnvelope = createEnvelope([project], project.id);
    deleteOwnerMock.mockReturnValueOnce(deleteDeferred.promise);

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.click(screen.getByRole("button", { name: "Delete Owner" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Owner" });
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /deletes the current Owner/,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Delete Owner" }),
    );

    const deleteButtons = screen.getAllByRole("button", {
      name: "Delete Owner",
    });
    expect(deleteButtons[0]).toBeDisabled();

    deleteDeferred.resolve({
      accepted: true,
      project: createBlankLiveProject({ id: project.id }),
      ownerId: "owner-1",
      worktreeMode: "keep",
      worktreeRemoved: false,
    });
    await waitFor(() => expect(deleteOwnerMock).toHaveBeenCalledTimes(1));
  });

  test.each(["Idle", "Interrupted"] as const)(
    "compacts from %s in the background and locks the selected Owner send",
    async (status) => {
      const user = userEvent.setup();
      const project = createLiveProjectWithOwner({
        owner: createOwnerAgent({ status }),
      });
      const compactDeferred = createDeferred<{
        accepted: boolean;
        ownerId: string;
        threadId: string;
        clientCompactionId: string;
      }>();
      currentEnvelope = createEnvelope([project], project.id);
      compactOwnerMock.mockReturnValueOnce(compactDeferred.promise);

      render(<App />);
      await screen.findByRole("tab", { name: /Live Repo/ });
      const compactButton = screen.getByRole("button", {
        name: "Compact context",
      });
      expect(compactButton).toHaveAttribute("title", "Compact context");
      expect(
        screen.getByRole("button", { name: "Delete Owner" }),
      ).toHaveAttribute("title", "Delete Owner; retain worktree by default");
      await user.type(screen.getByRole("textbox", { name: "Message" }), "Wait");
      expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
      expect(compactButton).toBeEnabled();
      await user.click(compactButton);
      const compactDialog = screen.getByRole("dialog", {
        name: "Compact context",
      });
      expect(compactOwnerMock).not.toHaveBeenCalled();
      expect(
        within(compactDialog).getByText(
          /visible conversation history remains available/i,
        ),
      ).toBeInTheDocument();
      await user.click(
        within(compactDialog).getByRole("button", { name: "Compact context" }),
      );
      expect(compactButton).toBeDisabled();
      expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Compact context" }),
        ).not.toBeInTheDocument(),
      );
      compactDeferred.resolve({
        accepted: true,
        ownerId: "owner-1",
        threadId: "thread-1",
        clientCompactionId: "compact-1",
      });
      await waitFor(() => expect(compactOwnerMock).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(compactButton).toBeEnabled());
      expect(
        screen.queryByRole("dialog", { name: "Compact context" }),
      ).not.toBeInTheDocument();
    },
  );

  test.each(["Idle", "Interrupted"] as const)(
    "offers Worker compaction from %s with the selected Worker confirmation and lock",
    async (status) => {
      const user = userEvent.setup();
      const owner = createOwnerAgent();
      const workerConversation = createOwnerConversation({
        id: "worker-compact-conversation",
        kind: "worker",
        title: "Review Worker",
        agentId: "worker-compact",
      });
      const worker = createWorkerAgent({
        id: "worker-compact",
        name: "Review Worker",
        conversationId: workerConversation.id,
        parentOwnerId: owner.id,
        status,
        threadId: "thread-worker-compact",
      });
      const workerRecord: Worker = {
        id: worker.id,
        ownerId: owner.id,
        clientCreateWorkerId: "create-worker-compact",
        name: worker.name,
        task: worker.task ?? "Review the implementation",
        prompt: worker.prompt,
        presetId: worker.presetId ?? "implementation-worker",
        model: worker.model ?? "gpt-5",
        threadId: worker.threadId ?? "thread-worker-compact",
        workspaceAccess: "workspace-write",
        status,
        createdAt: "2026-12-15T00:00:00.000Z",
      };
      const project = createLiveProjectWithOwner({
        owner,
        agents: [owner, worker],
        conversations: [
          createOwnerConversation({ agentId: owner.id }),
          workerConversation,
        ],
        workers: [workerRecord],
        selection: {
          kind: "conversation",
          conversationId: workerConversation.id,
        },
      });
      const compactDeferred = createDeferred<{
        accepted: boolean;
        ownerId: string;
        threadId: string;
        clientCompactionId: string;
      }>();
      currentEnvelope = createEnvelope([project], project.id);
      compactWorkerMock.mockReturnValueOnce(compactDeferred.promise);

      render(<App />);
      await waitForCoordinatorReady();
      await user.type(
        screen.getByRole("textbox", { name: "Message" }),
        "Continue after compaction",
      );

      const compactButton = screen.getByRole("button", {
        name: "Compact context",
      });
      expect(compactButton).toBeEnabled();
      await user.click(compactButton);
      const compactDialog = screen.getByRole("dialog", {
        name: "Compact context",
      });
      expect(compactDialog).toHaveTextContent("Worker “Review Worker”");
      expect(
        within(compactDialog).getByText(
          /visible conversation history remains available/i,
        ),
      ).toBeInTheDocument();
      await user.click(
        within(compactDialog).getByRole("button", { name: "Compact context" }),
      );

      expect(compactOwnerMock).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(compactWorkerMock).toHaveBeenCalledWith(
          worker.id,
          expect.objectContaining({
            clientCompactionId: expect.stringMatching(/^worker-compact-/),
          }),
        ),
      );
      expect(compactButton).toBeDisabled();
      expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
      expect(
        screen.queryByRole("dialog", { name: "Compact context" }),
      ).not.toBeInTheDocument();

      compactDeferred.resolve({
        accepted: true,
        ownerId: worker.id,
        threadId: worker.threadId!,
        clientCompactionId: "compact-worker-1",
      });
      await waitFor(() => expect(compactButton).toBeEnabled());
      expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    },
  );

  test("locks the selected conversation from the runtime compaction state", async () => {
    const user = userEvent.setup();
    const owner = createOwnerAgent();
    owner.pendingCompaction = true;
    const project = createLiveProjectWithOwner({ owner });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);
    await screen.findByRole("tab", { name: /Live Repo/ });
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Wait");

    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Compact context" }),
    ).toBeDisabled();
  });

  test("renders one centered Context Compacted divider and identifies adopted worktrees", async () => {
    const project = createLiveProjectWithOwner({
      owner: createOwnerAgent({
        worktreeOrigin: "adopted",
        worktreeStatus: {
          path: "/tmp/retained-owner",
          availability: "available",
          branch: "owner/retained",
          currentHead: "abcdef1234567890abcdef1234567890abcdef12",
          shortHead: "abcdef1",
          clean: true,
          changedPaths: [],
        },
      }),
      conversation: createOwnerConversation({
        timelineItems: [
          createUserMessage("Before", "sent"),
          {
            kind: "activity",
            id: "compaction-1",
            activityType: "compaction",
            title: "Context Compacted",
            status: "completed",
          },
          createOwnerMessage("After"),
        ],
      }),
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    expect(
      await screen.findByRole("separator", { name: "Context Compacted" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Context Compacted")).toHaveLength(1);
    expect(
      screen.queryByRole("region", { name: "Git status" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Before")).toBeInTheDocument();
    expect(screen.getByText("After")).toBeInTheDocument();
  });

  test("shows retained worktree status in the empty project state", async () => {
    const project = createBlankLiveProject({
      retainedWorktrees: [
        {
          worktreePath: "/tmp/retained-owner",
          branch: "owner/retained",
          repoRoot: "/work/repos/live-repo",
          gitCommonDir: "/work/repos/live-repo/.git",
          status: {
            path: "/tmp/retained-owner",
            availability: "available",
            branch: "owner/retained",
            currentHead: "abcdef1234567890abcdef1234567890abcdef12",
            shortHead: "abcdef1",
            clean: false,
            changedPaths: ["?? notes.txt"],
          },
        },
      ],
    });
    currentEnvelope = createEnvelope([project], project.id);

    render(<App />);

    expect(await screen.findByText("Worktree retained")).toBeInTheDocument();
    expect(screen.getByText("Changed")).toBeInTheDocument();
  });
});
