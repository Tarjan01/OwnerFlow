import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  ActionResponseRequest,
  ActionResponseResult,
  Agent,
  ActivityItem,
  ArtifactArchiveMetadata,
  ArtifactDocumentContent,
  ArtifactDocumentMetadata,
  CloseWorkerRequest,
  CloseWorkerResponse,
  BrowserState,
  Conversation,
  ConversationTokenUsageSample,
  ProviderTokenUsageBreakdown,
  CompactOwnerRequest,
  CompactOwnerResponse,
  CloseProjectRequest,
  CloseProjectResponse,
  CreateOwnerRequest,
  CreateOwnerResponse,
  CreateWorkerRequest,
  DeleteOwnerRequest,
  DeleteOwnerResponse,
  OwnerDeletionWorktreeStatusResponse,
  GitCheckoutStatus,
  MergeOwnerToDefaultBranchRequest,
  MergeOwnerToDefaultBranchResponse,
  SyncSourceToOwnerResponse,
  OwnerCheckoutChangesResponse,
  OwnerDiffPreviewResponse,
  ImportProjectRequest,
  ImportProjectResponse,
  InterruptOwnerResponse,
  Message,
  MessageImageAttachmentReference,
  ModelCatalogState,
  AutomaticCommandApprovalSettings,
  SystemSettingsSnapshot,
  ProjectMemoryDocumentResponse,
  ProjectDevelopmentStage,
  UpdateProjectDevelopmentStageResponse,
  UpdateProjectDefaultBranchResponse,
  ProjectGitBranchesResponse,
  ProjectWorktreesResponse,
  RemoveProjectWorktreeRequest,
  RemoveProjectWorktreeResponse,
  ProjectResourceContentRequest,
  ProjectResourceListingResponse,
  PromptCatalogEntry,
  PromptCatalogSnapshot,
  PersistedOwnerV1,
  PersistedOwnerContextLifecycleV1,
  PersistedProjectV1,
  PersistedStateV1,
  PersistedWorkerV1,
  PersistedUserMessageAttemptV1,
  Project,
  RepositoryInspectionRequest,
  RepositoryInspectionResponse,
  RemoveQueuedMessageResponse,
  RevertOwnerConversationRequest,
  RevertOwnerConversationResponse,
  RetryQueuedMessageResponse,
  RuntimeState,
  SendMessageRequest,
  SendMessageResponse,
  SendTemporarySessionMessageRequest,
  SendTemporarySessionMessageResponse,
  CreateTemporarySessionRequest,
  CreateTemporarySessionResponse,
  InterruptTemporarySessionResponse,
  CloseTemporarySessionRequest,
  CloseTemporarySessionResponse,
  ResumeTemporarySessionRequest,
  ResumeTemporarySessionResponse,
  TemporarySession,
  TemporarySessionTurnState,
  UpdateOwnerModelRequest,
  UpdateOwnerModelResponse,
  TimelineActionItem,
  TimelineItem,
  Worker,
  WorkerPreset,
  WorkerPresetCatalogSnapshot,
  WorkerPresetFields,
  WorkerPresetUsage,
  WorkerInterruptResponse,
  WorkerSendResponse,
  CoordinatorEvent,
  ContextHistoryResponse,
  ContextSnapshotResponse,
  DiagnosticsResponse,
  UserDispatchMode,
  UpdateApprovalRulesRequest,
  UpdateApprovalRulesResponse,
  UpdateAutomaticCommandApprovalRequest,
  UpdateAutomaticCommandApprovalResponse,
  WorkerApprovalRenderDiagnostic,
  OwnerTodoOperationResult,
  UpdateOwnerTodoRequest,
  TerminalClientMessage,
  TerminalServerMessage,
  TerminalSessionId,
} from "@ownerflow/shared";
import { isProjectDevelopmentStage, workerNameKey } from "@ownerflow/shared";
import { workerNameReference } from "@ownerflow/shared";
import type {
  ProtocolEventV1,
  ProtocolSessionRefV1,
  ProtocolToolCallEventV1,
  ProtocolToolResultV1,
  ProtocolTurnInputV1,
  ProtocolContextEntryV1,
} from "@ownerflow/agent-protocol";
import {
  activeProtocolContextEntries,
  appendProtocolContextEntries,
  assertProtocolContextReplayable,
  cloneProtocolContextCheckpoint,
  createProtocolContextCheckpoint,
  markProtocolContextCompleted,
  materializeProtocolContextEntries,
  planProtocolCompactionHistory,
  protocolContextCompletedThroughCursor,
  shouldCompactBeforeNextRequest,
  updateProtocolContextUsageBaseline,
  updateProtocolContextInstructions,
  estimateProtocolTextTokens,
} from "@ownerflow/agent-protocol";
import type {
  PersistedCompactionMarkerV1,
  PersistedOwnerDeletionV1,
  PersistedRetainedWorktreeV1,
  PersistedTemporarySessionV1,
  PersistedQueuedMessageV1,
  PersistedMessageSenderV1,
  SteerQueuedMessageAuthor,
} from "@ownerflow/shared";
import {
  AppServerClient,
  AppServerRequestError,
  formatAppServerError,
  formatAppServerErrorInfo,
  getAppServerErrorInfo,
  type AppServerHandlers,
} from "./app-server/client";
import {
  GitError,
  inspectManagedWorktree,
  inspectProjectSource,
  inspectRepository,
  listLocalBranches,
  listProjectGitWorktrees,
  mergeSourceToOwner,
  mergeOwnerToSource,
  readOwnerCheckoutChanges,
  readOwnerDiffPreview,
  readGitCheckoutStatus,
  readProjectSourceCheckoutStatus,
  removeManagedWorktree,
  switchProjectSourceBranch,
} from "./git/repository";
import {
  CoordinatorLogger,
  readCoordinatorDiagnostics,
  type CoordinatorLogRecord,
  type DiagnosticsQuery,
} from "./diagnostics/logger";
import {
  createEmptyPersistedState,
  getOwnerFlowDataDir,
  getOwnerFlowResearchRepositoriesDir,
  readPersistedState,
  writePersistedState,
} from "./storage/persistence";
import { migrateLegacyArtifacts } from "./artifacts/migration";
import type { DocumentOperationResult } from "./document/types";
import { projectMemoryDocumentPath } from "./memory/store";
import { TemporaryDocumentStore } from "./storage/temporaryDocuments";
import { TerminalSessionManager } from "./terminal/sessionManager";
import { OwnerFileStore } from "./storage/ownerFiles";
import { OwnerTodoStore } from "./todo/store";
import { textLineRanges } from "./support/textLines";
import { getPromptCatalog, writePrompt } from "./promptCatalog";
import { resolveTemporarySessionPrompt } from "./promptRegistry";
import { WorkerPresetCatalog } from "./worker/presetCatalog";
import {
  buildOwnerCycleContext,
  ownerContextEntries,
  ownerTemporaryDocumentsContextEntry,
} from "./owner/applicationContext";
import {
  ProjectDevelopmentStageDeliveryCache,
  ProjectDevelopmentStageOrdering,
  type ProjectDevelopmentStageSelection,
} from "./project/developmentStage";
import {
  ContextService,
  ContextTargetNotFoundError,
  type ContextTargetSnapshot,
} from "./settings/context";
import { SettingsService } from "./settings/service";
import {
  ApprovalRulesCatalog,
  ApprovalRulesValidationError,
  type ApprovalRuleMatch,
} from "./approval/rules";
import {
  assertWorkerPresetSettings,
  resolveCreateOwnerSettings,
  resolveOwnerEffort,
  resolveUpdatedOwnerSettings,
  resolveWorkerCreationSettings,
  sameModelCatalog,
} from "./settings/modelSelection";
import {
  getArray,
  getString,
  getRecord,
  sameJsonValue,
  clipText,
  normalizeRequestId,
  type JsonRecord,
} from "./support/json";
import { nowIso, sameSendIdentity } from "./support/identity";
import { sameCanonicalRoot, projectNameKey } from "./support/paths";
import {
  createDeferredPromise,
  type DeferredPromise,
} from "./support/deferred";
import {
  isProjectOpen,
  setProjectOpen,
  restoreProjectOpen,
  createRetainedWorktree,
  createOwnerConversation,
  createCompactionActivity,
  createLiveProjectSkeleton,
  createOwnerAgent,
  applyInitialLiveSelection,
  findAgentById,
  findProjectById,
  findProjectByOwnerId,
  findProjectByAgentId,
  findConversation,
  updateProject,
  upsertConversation,
} from "./project/state";
import { restorePersistedProjectClose } from "./project/closeState";
import {
  appendMcpActivityProgress,
  appendText,
  createMessageDraft,
  mergeCommandActivityItems,
  mergeMcpActivityItems,
  preserveTrustedMessageTimestamp,
  rebuildConversationMessages,
  sameSnapshotTimelineItem,
  updateTimelineItem,
  upsertTimelineItem,
} from "./messaging/conversation";
import { samePersistedMessageIdentity } from "./messaging/identity";
import {
  detectInitialMessageRepairs,
  repairInitialMessageIdentities,
  type InitialMessageRepair,
} from "./messaging/recovery";
import {
  ArtifactProjectNotFoundError,
  ArtifactService,
  type ArtifactListEntry,
} from "./artifacts/service";
import { chooseWorkerName } from "./worker/namePool";
import { archiveFileName } from "./artifacts/store";
import { WorkerTerminalAttention } from "./worker/terminalAttention";
import {
  applyWorkerRuntimeRecord,
  applyPersistedWorkerRuntimeRecord,
  applyWorkerRuntimeAgent,
  createWorkerAgent,
} from "./worker/state";
import { isOwnerTurnBusy, ownerTurnSandboxPolicy } from "./owner/state";
import {
  CoordinatorProtocolRuntime,
  PROTOCOL_REF_PERSISTENCE_FAILED,
  protocolErrorMessage,
  protocolLogicalThreadId,
  type CoordinatorProtocolFactory,
} from "./protocol/runtime";
import {
  EXEC_COMMAND_TOOL,
  executeExecCommand,
  execCommandOutput,
  resolveConfinedMemoryRoot,
  type CommandSandboxRoot,
  type ExecCommandContext,
} from "./protocol/execCommand";
import {
  replaceProtocolPathAliases,
  type ProtocolPathAliases,
} from "./protocol/pathAliases";
import {
  updateFileChangeItem,
  isAccountReady,
  parseStartedThreadResponse,
} from "./app-server/protocol";
import { getConfigProjects } from "./app-server/config";
import {
  projectThreadSnapshot,
  type TerminalErrorState,
} from "./app-server/threadSnapshot";
import { projectTurnSnapshot } from "./app-server/turnSnapshot";
import {
  findSoleThreadContext,
  findThreadContextByItemId,
  findThreadContextByThreadId,
  findThreadContextByTurnId,
  getActiveTurnId,
  type ThreadContext,
} from "./app-server/threadContext";
import {
  TemporarySessionController,
  type TemporarySessionControllerHost,
  type TemporarySessionQueueAdapter,
} from "./temporary/controller";
import {
  ProjectLifecycleController,
  type ProjectCloseCommit,
  type ProjectLifecycleAppServerLease,
  type ProjectLifecycleControllerHost,
  type ProjectOperationHandle,
  type ProjectTrustStore,
} from "./project/lifecycle";
import { NativeProjectTrustStore } from "./project/nativeTrust";
import { buildNativeModelCatalog } from "./settings/nativeModelCatalog";
import { parseProtocolModelCapabilities } from "./settings/protocolModelCapabilities";
import {
  ProjectGitMemoryController,
  type ProjectGitMemoryControllerHost,
} from "./project/gitMemory";
import {
  listProjectResources as listProjectResourcesFromRoot,
  readLocalImage,
  readLocalTextResource,
  readProjectResource as readProjectResourceFromRoot,
  type ProjectResourceReadResult,
} from "./project/resources";
import {
  MessageDispatchController,
  type MessageDispatchControllerHost,
  type MessageDispatchMessageTarget,
  type MessageDispatchProjectOperation,
  type MessageDispatchTarget,
  type OwnerContextAttemptCommit,
  type ProtocolAppendBatchClaim,
  type QueuedMessageBatchDispatch,
  type QueueReadiness,
  type QueueRetryReadiness,
  type QueueTargetSnapshot,
  type QueueTerminalErrorSnapshot,
} from "./messaging/dispatch";
import {
  renderMessageInput,
  renderSingleMessageInput,
} from "./messaging/render";
import { renderOwnerDeveloperInstruction } from "./promptRegistry";
import {
  buildMessageAppServerInput,
  MessageAttachmentStore,
  MessageImageStoreError,
  shiftMessageImageReferences,
  validateMessageImageReferences,
  type StoredMessageImage,
} from "./messaging/attachments";
import { projectUserMessageEcho as expandUserMessageEcho } from "./messaging/projection";
import {
  CompactionController,
  type CompactionControllerHost,
} from "./owner/compaction";
import {
  WorkerController,
  type WorkerControllerHost,
  type WorkerRuntimeUpdate,
} from "./worker/controller";
import {
  createWorkerCreationTransport,
  createWorkerRecoveryTransport,
  type WorkerTransportHost,
} from "./worker/transport";
import type { WorkerCloseTransportLease } from "./worker/close";
import {
  projectAfterWorkerClose,
  removePersistedWorker,
  type WorkerCloseStateInput,
} from "./worker/closeState";
import {
  workerPermissionForPreset,
  type WorkerPermissionPolicy,
} from "./worker/permissions";
import {
  AppServerRouter,
  type AutomaticCompactionIdentity,
  type AutomaticCompactionTarget,
  type AutomaticCompactionTerminalIdentity,
  type AppServerOwnerContext,
  type AppServerRouterHost,
} from "./app-server/router";
import {
  createTransportFailureActivity,
  projectTransportFailure,
} from "./app-server/transportFailure";
import {
  AgentInterruptController,
  type AgentInterruptAppServerLease,
  type AgentInterruptControllerHost,
} from "./messaging/interrupt";
import {
  McpBridgeController,
  type McpBridgeControllerHost,
} from "./mcp/bridge";
import {
  OwnerModelController,
  type OwnerModelControllerHost,
} from "./owner/model";
import {
  OwnerCreationController,
  type OwnerCreationControllerHost,
} from "./owner/creation";
import {
  OwnerDeletionController,
  type OwnerDeletionAppServerLease,
  type OwnerDeletionControllerHost,
} from "./owner/deletion";
import {
  persistedStateAfterOwnerDetach,
  projectAfterOwnerDetach,
  projectWithoutOwnerWorkers,
  projectWithRetainedWorktreeStatus,
} from "./owner/deletionState";
import {
  OwnerRecoveryController,
  type OwnerRecoveryAppServerLease,
  type OwnerRecoveryControllerHost,
} from "./owner/recovery";

export { ContextTargetNotFoundError } from "./settings/context";
export { McpUnauthorizedError } from "./mcp/bridge";
export {
  ArtifactNotFoundError,
  ArtifactProjectNotFoundError,
} from "./artifacts/service";

export class ProjectResourceProjectNotFoundError extends Error {
  constructor() {
    super("Project not found");
    this.name = "ProjectResourceProjectNotFoundError";
  }
}

const PROTOCOL_REF_FAILURE_QUEUE_ERROR =
  "Protocol session ref persistence failed; recovery is required before retrying";

export interface AppServerTransport {
  initialize(params: unknown): Promise<unknown>;
  request<T = unknown>(method: string, params: unknown): Promise<T>;
  notify(method: string, params?: unknown): Promise<void>;
  respond(id: string | number, result: unknown): Promise<void>;
  reject(
    id: string | number,
    error: { code: number; message: string; data?: unknown },
  ): Promise<void>;
  stop(): void;
  waitForExit?: () => Promise<void>;
}

export interface CoordinatorOptions {
  runtimeKind?: "app-server" | "protocol";
  nativeTrustStore?: ProjectTrustStore;
  createAppServer?: (handlers: AppServerHandlers) => AppServerTransport;
  appServerEnv?: NodeJS.ProcessEnv;
  protocolEnv?: NodeJS.ProcessEnv;
  createProtocol?: CoordinatorProtocolFactory;
  protocolFetch?: import("@ownerflow/agent-protocol").ProtocolFetch;
  logger?: CoordinatorLogger;
  now?: () => Date;
  mcpEndpoint?: string;
  persistedStateReader?: () => Promise<PersistedStateV1>;
  persistedStateWriter?: (state: PersistedStateV1) => Promise<void>;
}

type WorkerRuntimeValues = WorkerRuntimeUpdate;

interface PendingActionRecord {
  actionId: string;
  projectId: string;
  ownerId: string;
  conversationId: string;
  requestId: string | number;
  requestKind: TimelineActionItem["actionKind"];
}

type AutomaticApprovalWarningTarget =
  | { kind: "conversation"; projectId: string; conversationId: string }
  | { kind: "temporary-session"; sessionId: string };

type RuntimeAutomaticCommandApproval = {
  autoApproveMcpFormConfirmations: boolean;
} & (
  | { mode: "off" }
  | { mode: "until-disabled" }
  | { mode: "timed"; deadlineMs: number }
);

function automaticMcpFormConfirmationContent(
  action: TimelineActionItem,
): Record<string, true> | undefined {
  if (
    action.actionKind !== "mcpServer/elicitation/request" ||
    action.mode !== "form"
  ) {
    return undefined;
  }
  const schemaProperties = action.requestedSchema?.properties;
  if (!schemaProperties || typeof schemaProperties !== "object") {
    return undefined;
  }
  const properties = Object.entries(schemaProperties);
  const required = action.requestedSchema.required;
  if (
    properties.length !== 1 ||
    !Array.isArray(required) ||
    required.length !== 1
  ) {
    return undefined;
  }
  const [name, property] = properties[0]!;
  if (
    required[0] !== name ||
    !property ||
    typeof property !== "object" ||
    property.type !== "boolean"
  ) {
    return undefined;
  }
  return { [name]: true };
}

function formatDocumentContentWithLineNumbers(
  content: string,
  startLine: number,
): string {
  return textLineRanges(content)
    .map(
      (range, index) =>
        String(startLine + index) +
        " | " +
        content.slice(range.start, range.contentEnd) +
        content.slice(range.contentEnd, range.end),
    )
    .join("");
}

interface PendingMessageRecord {
  clientUserMessageId: string;
  projectId: string;
  conversationId: string;
  ownerId: string;
  body: string;
  inlineImages?: MessageImageAttachmentReference[];
  inputKind?: SendMessageRequest["inputKind"];
  dispatchMode: UserDispatchMode;
  sender?: PersistedMessageSenderV1;
  expectedTurnId?: string;
  memberClientUserMessageIds?: string[];
}

interface PendingSendOperationRecord {
  ownerId: string;
  clientUserMessageId: string;
  body: string;
  inlineImages?: MessageImageAttachmentReference[];
  inputKind?: SendMessageRequest["inputKind"];
  dispatchMode: UserDispatchMode;
  promise: Promise<SendMessageResponse>;
}

type ProjectOperationWaiter = ProjectOperationHandle;

interface ProjectStageDispatch {
  projectId: string;
  threadId: string;
  current: ProjectDevelopmentStageSelection;
  generation: number;
  context: PersistedUserMessageAttemptV1["additionalContext"];
  release: () => void;
}

interface OwnerTurnWaiter {
  projectId: string;
  ownerId: string;
  turnId: string;
  deferred: DeferredPromise<void>;
}

interface PendingOwnerRevert {
  threadId: string;
  deferred: DeferredPromise<void>;
}

const OWNER_REVERT_NOTIFICATION_TIMEOUT_MS = 10_000;

interface AutomaticCompactionRecord {
  target: AutomaticCompactionTarget;
  threadId: string;
  turnId: string;
  itemId: string;
}

interface RequestContext {
  requestId?: string;
  dispatchQueued?: boolean;
  sender?: PersistedMessageSenderV1;
  artifactReferences?: string[];
  expectedSteerTurnId?: string;
  queuedBatch?: QueuedMessageBatchDispatch;
}

interface ProtocolSteerRequest {
  clientUserMessageId: string;
  body: string;
  promise: Promise<{ turnId: string; acceptedAt: string }>;
  resolve: (value: { turnId: string; acceptedAt: string }) => void;
  reject: (error: unknown) => void;
}

interface ActiveProtocolTurn {
  projectId: string;
  agentId: string;
  turnId: string;
  currentRef: { value: ProtocolSessionRefV1 };
  requests: ProtocolSteerRequest[];
  inFlight: ProtocolSteerRequest[];
  appendableClientUserMessageIds: Set<string>;
  appendInFlight: Array<{ messageId: string; text: string }>;
  pendingAppendClaims: ProtocolAppendBatchClaim[];
  steering: boolean;
  acceptingSteer: boolean;
  acceptingAppend: boolean;
  finished: boolean;
  wakeQueueAfterRelease: boolean;
  terminalCompletion?: Promise<void>;
}

interface OwnerDiffReview {
  projectId: string;
  ownerId: string;
  targetBranch: string;
  targetHead: string;
  ownerHead: string;
}

async function sameFilesystemRoot(
  left: string,
  right: string,
): Promise<boolean> {
  try {
    const [leftRoot, rightRoot] = await Promise.all([
      realpath(resolve(left)),
      realpath(resolve(right)),
    ]);
    return leftRoot === rightRoot;
  } catch {
    return sameCanonicalRoot(left, right);
  }
}

function pickActiveProjectId(
  projects: Array<{ id: string; open?: boolean }>,
  preferredProjectId?: string,
): string {
  const preferred = preferredProjectId
    ? projects.find(
        (project) =>
          project.id === preferredProjectId && isProjectOpen(project),
      )
    : undefined;

  if (preferred) {
    return preferred.id;
  }

  return projects.find(isProjectOpen)?.id ?? "";
}

function createRuntimeError(
  message: string,
  detail?: string,
  modelCatalog?: ModelCatalogState,
): RuntimeState {
  return {
    status: "error",
    message,
    detail,
    ...(modelCatalog ? { modelCatalog } : {}),
  };
}

function createRecoveryFailed(message: string, detail?: string): RuntimeState {
  return {
    status: "recovery-failed",
    message,
    detail,
  };
}

function createReadyRuntime(
  message = "Coordinator ready",
  modelCatalog?: ModelCatalogState,
): RuntimeState {
  return {
    status: "ready",
    message,
    ...(modelCatalog ? { modelCatalog } : {}),
  };
}

export class Coordinator {
  private readonly runtimeKind: "app-server" | "protocol";
  private readonly nativeTrustStore?: ProjectTrustStore;
  private readonly nativeTrustedProjectIds = new Set<string>();
  private readonly protocolEnv: NodeJS.ProcessEnv;
  private readonly createAppServer: NonNullable<
    CoordinatorOptions["createAppServer"]
  >;
  private readonly protocolRuntime: CoordinatorProtocolRuntime;
  private readonly now: () => Date;
  private readonly logger: CoordinatorLogger;
  private readonly workerPresetCatalog: WorkerPresetCatalog;
  private readonly terminalSessionManager = new TerminalSessionManager();
  private readonly artifactService: ArtifactService;
  private readonly temporaryDocumentStore: TemporaryDocumentStore;
  private readonly ownerFileStore: OwnerFileStore;
  private readonly ownerTodoStore: OwnerTodoStore;
  private readonly settingsService: SettingsService;
  private readonly approvalRulesCatalog: ApprovalRulesCatalog;
  private automaticCommandApproval: RuntimeAutomaticCommandApproval = {
    mode: "off",
    autoApproveMcpFormConfirmations: false,
  };
  private readonly projectDevelopmentStageDeliveryCache =
    new ProjectDevelopmentStageDeliveryCache();
  private readonly projectDevelopmentStageOrdering =
    new ProjectDevelopmentStageOrdering();
  private readonly projectSourceMutationOrdering =
    new ProjectDevelopmentStageOrdering();
  private readonly ownerTurnOrdering = new ProjectDevelopmentStageOrdering();
  private readonly ownerDiffReviewsById = new Map<string, OwnerDiffReview>();
  private readonly currentOwnerDiffReviewIdByKey = new Map<string, string>();
  private readonly ownerDiffPreviewGenerationByKey = new Map<string, number>();
  private readonly finalizedProtocolTurnKeys = new Set<string>();
  private readonly activeProtocolTurns = new Map<string, ActiveProtocolTurn>();
  private readonly protocolAppendTurnByClientId = new Map<string, string>();
  private readonly contextService: ContextService;
  private readonly temporarySessionController: TemporarySessionController;
  private readonly projectLifecycleController: ProjectLifecycleController;
  private readonly projectGitMemoryController: ProjectGitMemoryController;
  private readonly workerController: WorkerController;
  private readonly agentInterruptController: AgentInterruptController;
  private readonly mcpBridgeController: McpBridgeController;
  private readonly ownerModelController: OwnerModelController;
  private readonly ownerCreationController: OwnerCreationController;
  private readonly ownerDeletionController: OwnerDeletionController;
  private readonly ownerRecoveryController: OwnerRecoveryController;
  private readonly appServerRouter: AppServerRouter;
  private readonly persistedStateReader: NonNullable<
    CoordinatorOptions["persistedStateReader"]
  >;
  private readonly persistedStateWriter: NonNullable<
    CoordinatorOptions["persistedStateWriter"]
  >;
  private appServer: AppServerTransport | null = null;
  private appServerFailed = false;
  private appServerFailureReason: string | undefined;
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | null = null;
  private persistedMutationChain: Promise<void> = Promise.resolve();
  private persistedWriteChain: Promise<void> = Promise.resolve();
  private readonly messageAttachmentStore = new MessageAttachmentStore();
  private readonly workerNameReservations = new Set<string>();
  private bootPromise: Promise<void> | null = null;
  private recoveryRepairPromise: Promise<void> | null = null;
  private initialMessageRepairCheckpoint = false;
  private bootstrappingPersistedProjects = false;
  private bootstrapDispatchBlocked = false;
  private readonly deferredOwnerRecoveryDispatches = new Map<
    string,
    {
      target: MessageDispatchTarget;
      recoveredPauseSources: Set<"recovered-interrupted" | "turn-failure">;
      isCurrent: () => boolean;
    }
  >();
  private readonly recoveredOwnerQueueStates = new Map<
    string,
    { isCurrent: () => boolean }
  >();
  private readonly listeners = new Set<(event: CoordinatorEvent) => void>();
  private persistedState: PersistedStateV1 = createEmptyPersistedState();
  private state: BrowserState = {
    revision: 0,
    homeDirectory: homedir(),
    runtime: {
      status: "starting",
      message: "Starting Coordinator",
    },
    projects: [],
    activeProjectId: "",
    temporarySessions: [],
  };
  private readonly compactionController: CompactionController;
  private readonly pendingActionsByRequestId = new Map<
    string,
    PendingActionRecord
  >();
  private readonly pendingActionsByActionId = new Map<
    string,
    PendingActionRecord
  >();
  private readonly pendingMessagesByClientId = new Map<
    string,
    PendingMessageRecord
  >();
  private readonly messageDispatchController: MessageDispatchController;
  private readonly pendingSendOperationsById = new Map<
    string,
    PendingSendOperationRecord
  >();
  private readonly pendingOwnerRevertsByThreadId = new Map<
    string,
    PendingOwnerRevert
  >();
  private readonly ownerRevertRecoveryRequired = new Set<string>();
  private readonly ownerTurnWaiters = new Map<string, OwnerTurnWaiter>();
  private readonly terminalErrorByOwnerId = new Map<
    string,
    TerminalErrorState
  >();
  private readonly automaticCompactionsByTarget = new Map<
    string,
    AutomaticCompactionRecord
  >();
  private readonly completedAutomaticCompactionItems = new Set<string>();
  private readonly completedAutomaticCompactionTurns = new Set<string>();
  private readonly workerTerminalAttention: WorkerTerminalAttention;
  private readonly projectCloseCommitIdentitiesById = new Map<
    string,
    {
      projectId: string;
      persistedProject: PersistedProjectV1;
      browserProject: Project;
    }
  >();

  constructor(options: CoordinatorOptions = {}) {
    this.runtimeKind = options.runtimeKind ?? "app-server";
    this.protocolEnv =
      options.protocolEnv ?? options.appServerEnv ?? process.env;
    this.nativeTrustStore =
      this.runtimeKind === "protocol"
        ? (options.nativeTrustStore ?? new NativeProjectTrustStore())
        : undefined;
    this.now = options.now ?? (() => new Date());
    this.logger =
      options.logger ??
      new CoordinatorLogger({
        now: this.now,
        onWriteError: (error) => {
          console.error("OwnerFlow Coordinator logger failed:", error.message);
        },
      });
    this.persistedStateReader =
      options.persistedStateReader ?? readPersistedState;
    this.persistedStateWriter =
      options.persistedStateWriter ?? writePersistedState;
    this.workerPresetCatalog = new WorkerPresetCatalog(this.now);
    this.temporaryDocumentStore = new TemporaryDocumentStore();
    this.ownerFileStore = new OwnerFileStore(this.temporaryDocumentStore);
    this.ownerTodoStore = new OwnerTodoStore(this.temporaryDocumentStore);
    this.workerTerminalAttention = new WorkerTerminalAttention({
      getProject: (projectId) =>
        findProjectById(this.state.projects, projectId),
      updateAgentError: (projectId, workerId, patch) => {
        this.state = {
          ...this.state,
          projects: updateProject(
            this.state.projects,
            projectId,
            (project) => ({
              ...project,
              agents: project.agents.map((agent) =>
                agent.id === workerId ? { ...agent, ...patch } : agent,
              ),
            }),
          ),
          revision: this.nextRevision(),
        };
        this.emitAgentTurnUpdate(projectId, workerId);
      },
    });
    this.artifactService = new ArtifactService({
      getProject: (projectId) =>
        findProjectById(this.state.projects, projectId),
      getOwnerRoot: (projectId, ownerId) =>
        this.temporaryDocumentStore.ownerRoot(projectId, ownerId),
      getArchives: (projectId) =>
        this.persistedState.projects.find((project) => project.id === projectId)
          ?.artifactArchives ?? [],
      persistSubmittedArtifact: (projectId, workerId, metadata) =>
        this.persistSubmittedArtifact(projectId, workerId, metadata),
    });
    this.createAppServer =
      options.createAppServer ??
      ((handlers: AppServerHandlers) =>
        new AppServerClient(handlers, {
          env: options.appServerEnv,
          traceRawProtocol:
            (options.appServerEnv ?? process.env)
              .OWNERFLOW_APP_SERVER_RAW_TRACE === "1",
        }));
    this.protocolRuntime = new CoordinatorProtocolRuntime({
      env: this.protocolEnv,
      factory: options.createProtocol,
      fetch: options.protocolFetch,
    });
    this.settingsService = new SettingsService({
      isAppServerAvailable: () => this.appServer !== null,
      appServerUnavailableMessage: (fallback) =>
        this.appServerUnavailableMessage(fallback),
      ...(this.runtimeKind === "protocol"
        ? { loadNativeModelCatalog: () => this.loadNativeModelCatalog() }
        : {}),
      requestAppServer: (method, params) => {
        const appServer = this.appServer;
        if (!appServer) {
          return Promise.reject(new Error(this.appServerUnavailableMessage()));
        }
        return appServer.request(method, params);
      },
    });
    this.contextService = new ContextService({
      isAppServerAvailable: () => this.appServer !== null,
      appServerUnavailableMessage: (fallback) =>
        this.appServerUnavailableMessage(fallback),
      getOwnerContextDelivery: (clientUserMessageId) => {
        const accepted =
          this.messageDispatchController.acceptedMessageForResend(
            clientUserMessageId,
          );
        return accepted
          ? { state: "accepted", turnId: accepted.turnId }
          : {
              state:
                this.messageDispatchController.isMessageDispatchInFlight(
                  clientUserMessageId,
                ) || this.pendingSendOperationsById.has(clientUserMessageId)
                  ? "in-flight"
                  : "uncertain",
            };
      },
      getOwnerContextAdditionalContext: (clientUserMessageId) =>
        [...(this.persistedState.userMessageAttempts ?? [])]
          .reverse()
          .find((entry) =>
            entry.members.some(
              (member) => member.clientUserMessageId === clientUserMessageId,
            ),
          )?.additionalContext,
      readThread: (threadId) => {
        const protocolOwner = this.state.projects
          .flatMap((project) =>
            project.agents.map((agent) => ({ project, agent })),
          )
          .find(
            ({ project, agent }) =>
              agent.threadId === threadId &&
              this.protocolRuntimeKind(project.id, agent.id),
          );
        if (protocolOwner) {
          return Promise.reject(
            new Error(
              "Protocol thread history is unsupported in this MVP slice",
            ),
          );
        }
        const appServer = this.appServer;
        if (!appServer) {
          return Promise.reject(
            new Error(
              this.appServerUnavailableMessage("App Server is not available."),
            ),
          );
        }
        return appServer.request("thread/read", {
          threadId,
          includeTurns: true,
        });
      },
      getWorkerArtifactStagingPath: (projectId, workerId) => {
        const project = findProjectById(this.state.projects, projectId);
        const worker = project?.workers?.find((entry) => entry.id === workerId);
        return project && worker
          ? this.workerArtifactStagingPath(project, worker)
          : undefined;
      },
      getWorkerTemporaryDocumentsPath: (projectId, workerId) => {
        const project = findProjectById(this.state.projects, projectId);
        const worker = project?.workers?.find((entry) => entry.id === workerId);
        return project && worker
          ? this.temporaryDocumentStore.workerDirectory(
              projectId,
              worker.ownerId,
              worker.id,
            )
          : undefined;
      },
      loadContextSections: (options) =>
        this.settingsService.loadContextSections(options),
    });
    this.approvalRulesCatalog = new ApprovalRulesCatalog();
    this.projectGitMemoryController = new ProjectGitMemoryController(
      this.createProjectGitMemoryControllerHost(),
    );
    this.compactionController = new CompactionController(
      this.createCompactionControllerHost(),
    );
    this.messageDispatchController = new MessageDispatchController(
      this.createMessageDispatchControllerHost(),
    );
    this.projectLifecycleController = new ProjectLifecycleController(
      this.createProjectLifecycleControllerHost(),
      this.nativeTrustStore,
    );
    this.temporarySessionController = new TemporarySessionController(
      this.createTemporarySessionControllerHost(),
    );
    this.workerController = new WorkerController(
      this.createWorkerControllerHost(),
    );
    this.agentInterruptController = new AgentInterruptController(
      this.createAgentInterruptControllerHost(),
    );
    this.mcpBridgeController = new McpBridgeController(
      this.createMcpBridgeControllerHost(),
      options.mcpEndpoint,
    );
    this.ownerModelController = new OwnerModelController(
      this.createOwnerModelControllerHost(),
    );
    this.ownerCreationController = new OwnerCreationController(
      this.createOwnerCreationControllerHost(),
    );
    this.ownerDeletionController = new OwnerDeletionController(
      this.createOwnerDeletionControllerHost(),
    );
    this.ownerRecoveryController = new OwnerRecoveryController(
      this.createOwnerRecoveryControllerHost(),
    );
    this.appServerRouter = new AppServerRouter(
      this.createAppServerRouterHost(),
    );
  }

  private createProtocolSession(model: string): ProtocolSessionRefV1 {
    return this.protocolRuntime.startSession(model);
  }

  private protocolTurnKey(projectId: string, agentId: string): string {
    return projectId + "\u0000" + agentId;
  }

  private activeProtocolTurn(
    projectId: string,
    agentId: string,
  ): ActiveProtocolTurn | undefined {
    return this.activeProtocolTurns.get(
      this.protocolTurnKey(projectId, agentId),
    );
  }

  private enqueueProtocolSteer(
    projectId: string,
    agentId: string,
    request: Omit<ProtocolSteerRequest, "promise" | "resolve" | "reject">,
  ): Promise<{ turnId: string; acceptedAt: string }> {
    const active = this.activeProtocolTurn(projectId, agentId);
    if (!active) {
      throw new Error("Target Protocol turn is not active");
    }
    if (!active.acceptingSteer) {
      throw new Error("Target turn is not active");
    }
    if (!this.protocolRuntime.supportsSameTurnSteer(active.currentRef.value)) {
      throw new Error(
        "The current Protocol adapter does not support same-turn Steer",
      );
    }
    if (
      this.protocolRuntime.isFenced(active.currentRef.value) ||
      this.protocolRefPersistenceFailed(
        projectId,
        agentId,
        this.persistedProtocolRefOrUndefined(projectId, agentId),
      )
    ) {
      throw new Error(
        "Protocol session is fenced because its latest session ref was not persisted",
      );
    }
    const duplicate = [...active.requests, ...active.inFlight].find(
      (entry) => entry.clientUserMessageId === request.clientUserMessageId,
    );
    if (duplicate) {
      if (duplicate.body !== request.body) {
        throw new Error(
          "clientUserMessageId conflicts with another in-flight message",
        );
      }
      return duplicate.promise;
    }
    const deferred = createDeferredPromise<{
      turnId: string;
      acceptedAt: string;
    }>();
    active.requests.push({
      ...request,
      promise: deferred.promise,
      resolve: deferred.resolve,
      reject: deferred.reject,
    });
    active.steering = true;
    this.protocolRuntime.requestSteer(active.currentRef.value);
    return deferred.promise;
  }

  private async sendProtocolSteerMessage(input: {
    project: Project;
    owner: Agent;
    conversation: Conversation;
    request: SendMessageRequest;
    context: RequestContext;
    requestedDispatchMode: UserDispatchMode;
  }): Promise<SendMessageResponse> {
    const { project, owner, conversation, request, context } = input;
    if (request.inlineImages?.length || request.inputKind) {
      throw new Error(
        "Protocol Steer input metadata is unsupported in this MVP slice",
      );
    }
    this.assertProjectLifecycleAllowsMutation(project.id);
    const steer = this.enqueueProtocolSteer(project.id, owner.id, {
      clientUserMessageId: request.clientUserMessageId,
      body: this.protocolRuntime.sanitizeContextText(
        this.messageBodyForAgent(
          request.body,
          context.sender,
          request.inputKind,
        ),
      ),
    });
    if (context.dispatchQueued) {
      const accepted = await steer;
      await this.messageDispatchController.persistAcceptedUserMessage({
        version: 1,
        clientUserMessageId: request.clientUserMessageId,
        targetKind: "agent",
        targetId: owner.id,
        projectId: project.id,
        body: request.body,
        ...(context.sender ? { sender: context.sender } : {}),
        dispatchMode: "steer",
        requestedDispatchMode: input.requestedDispatchMode,
        ...(context.artifactReferences
          ? { artifactReferences: [...context.artifactReferences] }
          : {}),
        outcome: "accepted",
        turnId: accepted.turnId,
        createdAt: nowIso(this.now),
        acceptedAt: accepted.acceptedAt,
      });
      return {
        accepted: true,
        turnId: accepted.turnId,
        clientUserMessageId: request.clientUserMessageId,
        dispatchMode: "steer",
        outcome: "accepted",
        queued: false,
      };
    }
    const draft = createMessageDraft(
      request.clientUserMessageId,
      request.body,
      "sending",
      "steer",
      "Now",
      false,
      context.sender,
      request.inputKind,
      request.inlineImages,
    );
    this.upsertConversationItem(project.id, conversation.id, draft);
    this.pendingMessagesByClientId.set(request.clientUserMessageId, {
      clientUserMessageId: request.clientUserMessageId,
      projectId: project.id,
      conversationId: conversation.id,
      ownerId: owner.id,
      body: request.body,
      inputKind: request.inputKind,
      dispatchMode: "steer",
      sender: context.sender,
      expectedTurnId: owner.activeTurnId,
    });
    const deferred = createDeferredPromise<SendMessageResponse>();
    this.pendingSendOperationsById.set(request.clientUserMessageId, {
      ownerId: owner.id,
      clientUserMessageId: request.clientUserMessageId,
      body: request.body,
      inputKind: request.inputKind,
      dispatchMode: "steer",
      promise: deferred.promise,
    });
    void steer
      .then(async (accepted) => {
        const acceptedAt = accepted.acceptedAt;
        this.markMessageAccepted(request.clientUserMessageId, acceptedAt);
        await this.messageDispatchController.persistAcceptedUserMessage({
          version: 1,
          clientUserMessageId: request.clientUserMessageId,
          targetKind: "agent",
          targetId: owner.id,
          projectId: project.id,
          body: request.body,
          ...(context.sender ? { sender: context.sender } : {}),
          dispatchMode: "steer",
          requestedDispatchMode: input.requestedDispatchMode,
          ...(context.artifactReferences
            ? { artifactReferences: [...context.artifactReferences] }
            : {}),
          outcome: "accepted",
          turnId: accepted.turnId,
          createdAt: nowIso(this.now),
          acceptedAt,
        });
        deferred.resolve({
          accepted: true,
          turnId: accepted.turnId,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode: "steer",
          outcome: "accepted",
          queued: false,
        });
      })
      .catch((error: unknown) => {
        const visible = protocolErrorMessage(error);
        if (
          !context.dispatchQueued &&
          error instanceof AppServerRequestError &&
          error.requestOutcome === "uncertain"
        ) {
          void this.messageDispatchController
            .persistUncertainAgentMessage({
              project,
              owner,
              conversationId: conversation.id,
              clientUserMessageId: request.clientUserMessageId,
              body: request.body,
              dispatchMode: "steer",
              ...(context.sender ? { sender: context.sender } : {}),
              error: visible,
            })
            .catch(() => undefined);
        } else {
          this.markMessageFailed(request.clientUserMessageId, visible);
        }
        deferred.reject(error);
      })
      .finally(() => {
        this.pendingSendOperationsById.delete(request.clientUserMessageId);
      });
    return deferred.promise;
  }

  private resumeProtocolSession(
    ref: ProtocolSessionRefV1,
    model: string,
  ): void {
    for (const project of this.persistedState.projects) {
      const owner = project.owners.find(
        (entry) => entry.protocolRef?.runtimeId === ref.runtimeId,
      );
      const worker = project.workers?.find(
        (entry) => entry.protocolRef?.runtimeId === ref.runtimeId,
      );
      const agentId = owner?.id ?? worker?.id;
      const persistedRef = owner?.protocolRef ?? worker?.protocolRef;
      if (
        agentId &&
        this.protocolRefPersistenceFailed(project.id, agentId, persistedRef)
      ) {
        throw new Error(
          "Protocol session is fenced because its latest session ref was not persisted",
        );
      }
    }
    this.protocolRuntime.resumeSession(ref, model);
  }

  private isProtocolSessionCurrent(ref: ProtocolSessionRefV1): boolean {
    if (this.shuttingDown || !this.protocolRuntime.hasSession(ref))
      return false;
    for (const project of this.persistedState.projects) {
      const owner = project.owners.find(
        (entry) => entry.protocolRef?.runtimeId === ref.runtimeId,
      );
      const worker = project.workers?.find(
        (entry) => entry.protocolRef?.runtimeId === ref.runtimeId,
      );
      const agentId = owner?.id ?? worker?.id;
      if (
        agentId &&
        this.protocolRefPersistenceFailed(
          project.id,
          agentId,
          owner?.protocolRef ?? worker?.protocolRef,
        )
      ) {
        return false;
      }
    }
    return true;
  }

  private discardProtocolSession(ref: ProtocolSessionRefV1): void {
    this.protocolRuntime.discardSession(ref);
  }

  private protocolRuntimeKind(projectId: string, agentId: string): boolean {
    const project = this.persistedState.projects.find(
      (entry) => entry.id === projectId,
    );
    const owner = project?.owners.find((entry) => entry.id === agentId);
    const worker = project?.workers?.find((entry) => entry.id === agentId);
    return (owner ?? worker)?.runtimeKind === "protocol";
  }

  private protocolInstructionsForAgent(
    projectId: string,
    agent: Agent,
  ): string | undefined {
    if (agent.kind === "owner") {
      return renderOwnerDeveloperInstruction({
        ownerName: agent.name,
        resolvedProfilePrompt: agent.prompt,
      });
    }
    const worker = this.persistedState.projects
      .find((project) => project.id === projectId)
      ?.workers?.find((entry) => entry.id === agent.id);
    const instructions = worker?.developerContext?.developerInstructions;
    return instructions ? instructions : undefined;
  }

  private protocolProviderExtensions(
    effort: string | undefined,
    existing?: ProtocolTurnInputV1["providerExtensions"],
  ): ProtocolTurnInputV1["providerExtensions"] {
    if (!effort) return existing;
    const existingReasoning = getRecord(existing?.reasoning) ?? {};
    return {
      ...(existing ?? {}),
      reasoning: { ...existingReasoning, effort },
    };
  }

  private persistedProtocolRef(
    projectId: string,
    agentId: string,
  ): ProtocolSessionRefV1 {
    const project = this.persistedState.projects.find(
      (entry) => entry.id === projectId,
    );
    const owner = project?.owners.find((entry) => entry.id === agentId);
    const worker = project?.workers?.find((entry) => entry.id === agentId);
    const record = owner ?? worker;
    if (record?.runtimeKind !== "protocol" || !record.protocolRef) {
      throw new Error("Protocol runtime session reference is unavailable");
    }
    if (
      this.protocolRefPersistenceFailed(projectId, agentId, record.protocolRef)
    ) {
      throw new Error(
        "Protocol session is fenced because its latest session ref was not persisted",
      );
    }
    return record.protocolRef;
  }

  private persistedProtocolRefOrUndefined(
    projectId: string,
    agentId: string,
  ): ProtocolSessionRefV1 | undefined {
    const project = this.persistedState.projects.find(
      (entry) => entry.id === projectId,
    );
    return (
      project?.owners.find((entry) => entry.id === agentId)?.protocolRef ??
      project?.workers?.find((entry) => entry.id === agentId)?.protocolRef
    );
  }

  private protocolContextParent(
    parent: import("@ownerflow/agent-protocol").ProtocolContextParentV1,
  ): ProtocolSessionRefV1["contextCheckpoint"] {
    for (const project of this.persistedState.projects) {
      for (const owner of project.owners) {
        const candidate = owner.protocolRef?.contextCheckpoint;
        if (
          candidate?.contextId === parent.contextId &&
          candidate.lineageId === parent.lineageId
        ) {
          return candidate;
        }
      }
      for (const worker of project.workers ?? []) {
        const candidate = worker.protocolRef?.contextCheckpoint;
        if (
          candidate?.contextId === parent.contextId &&
          candidate.lineageId === parent.lineageId
        ) {
          return candidate;
        }
      }
    }
    return undefined;
  }

  private materializedProtocolEntries(
    checkpoint: NonNullable<ProtocolSessionRefV1["contextCheckpoint"]>,
  ): ProtocolContextEntryV1[] {
    return materializeProtocolContextEntries(checkpoint, (parent) =>
      this.protocolContextParent(parent),
    );
  }

  private activeCompletedThroughCursor(
    entries: readonly ProtocolContextEntryV1[],
    completedThroughCursor: number | undefined,
  ): number | undefined {
    if (completedThroughCursor === undefined) return undefined;
    return activeProtocolContextEntries(entries).reduce(
      (cursor, active) =>
        cursor +
        (active.entry.kind === "compaction_summary"
          ? Number(active.entry.throughCursor <= completedThroughCursor)
          : Number(active.cursor < completedThroughCursor)),
      0,
    );
  }

  private protocolContextEntryEstimate(entry: ProtocolContextEntryV1): number {
    if (
      entry.kind === "user_message" ||
      entry.kind === "assistant_message" ||
      entry.kind === "reasoning_summary" ||
      entry.kind === "compaction_summary"
    ) {
      return estimateProtocolTextTokens(entry.text);
    }
    if (entry.kind === "tool_call") {
      return (
        estimateProtocolTextTokens(entry.name) +
        estimateProtocolTextTokens(
          typeof entry.arguments === "string"
            ? entry.arguments
            : (JSON.stringify(entry.arguments) ?? ""),
        )
      );
    }
    if (entry.kind === "tool_output") {
      return estimateProtocolTextTokens(entry.output);
    }
    return 0;
  }

  private protocolContextBudgetInput(input: {
    ref: ProtocolSessionRefV1;
    model: string;
    instructions: string;
    newInputText: string;
  }): {
    contextTokens: number;
    postSampleAdditionalTokens: number;
  } {
    const checkpoint = input.ref.contextCheckpoint;
    const entries = checkpoint
      ? this.materializedProtocolEntries(checkpoint)
      : [];
    const activeEntries = activeProtocolContextEntries(entries);
    const baseline = checkpoint?.usageBaseline;
    const generation =
      checkpoint?.cache?.generation ??
      checkpoint?.cache?.key ??
      input.ref.cache?.key;
    if (
      baseline &&
      generation &&
      baseline.model === input.model &&
      baseline.cacheGeneration === generation &&
      baseline.coveredThroughCursor <= entries.length &&
      checkpoint?.instructions === input.instructions
    ) {
      return {
        contextTokens: baseline.totalTokens,
        postSampleAdditionalTokens:
          estimateProtocolTextTokens(input.newInputText) +
          activeEntries
            .filter((active) => active.cursor >= baseline.coveredThroughCursor)
            .reduce(
              (total, active) =>
                total + this.protocolContextEntryEstimate(active.entry),
              0,
            ),
      };
    }
    return {
      contextTokens:
        estimateProtocolTextTokens(input.instructions) +
        estimateProtocolTextTokens(JSON.stringify([EXEC_COMMAND_TOOL])) +
        activeEntries.reduce(
          (total, active) =>
            total + this.protocolContextEntryEstimate(active.entry),
          0,
        ),
      postSampleAdditionalTokens: estimateProtocolTextTokens(
        input.newInputText,
      ),
    };
  }

  private async summarizeProtocolContextPrefix(input: {
    model: string;
    instructions: string;
    entries: readonly ProtocolContextEntryV1[];
  }): Promise<string> {
    const sessionRef = this.protocolRuntime.startSession(input.model);
    const contextEntries = input.entries.map((entry) =>
      entry.kind === "compaction_summary"
        ? { kind: "assistant_message" as const, text: entry.text }
        : entry,
    );
    let checkpoint = createProtocolContextCheckpoint({
      contextId: "protocol-summary-context-" + randomUUID(),
      lineageId: "protocol-summary-lineage-" + randomUUID(),
      instructions: input.instructions,
      cache: {
        ...(sessionRef.cache?.key === undefined
          ? {}
          : { key: sessionRef.cache.key }),
        generation: "summary-" + randomUUID(),
      },
    });
    checkpoint = appendProtocolContextEntries(checkpoint, contextEntries);
    try {
      const result = await this.protocolRuntime.runTurn(
        sessionRef,
        {
          model: input.model,
          tools: [],
          contextCheckpoint: checkpoint,
          input:
            "Summarize the preceding conversation history. Preserve user goals, decisions, constraints, and relevant tool results. Do not invent facts.",
        },
        {
          onAccepted: () => undefined,
          onEvent: () => undefined,
          onRef: () => undefined,
          onTool: async () => {
            throw new Error("Protocol context summary does not permit tools");
          },
          onToolResultsPrepared: () => {
            throw new Error("Protocol context summary does not permit tools");
          },
        },
      );
      const terminal = [...result.events]
        .reverse()
        .find((event) => event.type === "turn_terminal");
      if (
        result.outcome !== "accepted" ||
        result.error ||
        !terminal ||
        terminal.type !== "turn_terminal" ||
        terminal.status !== "completed"
      ) {
        throw new Error(
          "Protocol context compaction summary failed: " +
            (result.error?.message ?? "summary request did not complete"),
        );
      }
      if (result.events.some((event) => event.type === "tool_call")) {
        throw new Error("Protocol context compaction summary attempted a tool");
      }
      const summary = result.events
        .filter((event) => event.type === "text")
        .map((event) => event.delta)
        .join("")
        .trim();
      if (!summary) {
        throw new Error("Protocol context compaction summary was empty");
      }
      return this.protocolRuntime.sanitizeContextText(summary);
    } finally {
      this.protocolRuntime.discardSession(sessionRef);
    }
  }

  private async compactProtocolContextBeforeRequest(input: {
    projectId: string;
    agent: Agent;
    ref: ProtocolSessionRefV1;
    instructions: string;
    newInputText: string;
    preparedToolResults?: readonly ProtocolToolResultV1[];
  }): Promise<ProtocolSessionRefV1 | undefined> {
    const model = input.agent.model;
    if (!model) throw new Error("Protocol model is not configured");
    const capabilities = this.protocolRuntime.resolveModelCapabilities(model);
    const softThresholdTokens = input.agent.modelAutoCompactTokenLimit;
    if (
      softThresholdTokens !== undefined &&
      (!Number.isSafeInteger(softThresholdTokens) || softThresholdTokens < 1)
    ) {
      throw new Error("modelAutoCompactTokenLimit must be a positive integer");
    }
    const checkpoint = input.ref.contextCheckpoint;
    const rawEntries = checkpoint
      ? this.materializedProtocolEntries(checkpoint)
      : [];
    assertProtocolContextReplayable(rawEntries, input.preparedToolResults);
    const budget = this.protocolContextBudgetInput({
      ref: input.ref,
      model,
      instructions: input.instructions,
      newInputText: input.newInputText,
    });
    if (
      !shouldCompactBeforeNextRequest({
        ...budget,
        modelContextWindowTokens: capabilities.contextWindowTokens,
        reservedTokens: capabilities.outputReserveTokens,
        ...(softThresholdTokens === undefined ? {} : { softThresholdTokens }),
      })
    ) {
      return undefined;
    }
    if (!checkpoint) {
      throw new Error(
        "Protocol context reached its compaction budget before a checkpoint was available",
      );
    }
    const activeEntries = activeProtocolContextEntries(rawEntries);
    const completedThroughCursor =
      protocolContextCompletedThroughCursor(checkpoint);
    const activeCompletedCursor = this.activeCompletedThroughCursor(
      rawEntries,
      completedThroughCursor,
    );
    if (activeCompletedCursor === undefined) {
      throw new Error(
        "Protocol context has no persisted completed-turn boundary for compaction",
      );
    }
    const plan = planProtocolCompactionHistory(
      activeEntries.map((entry) => entry.entry),
      activeCompletedCursor,
    );
    if (plan.kind !== "split") {
      throw new Error(
        "Protocol context cannot be compacted safely: " + plan.reason,
      );
    }
    const rawBoundary =
      activeEntries[plan.summaryThroughCursor]?.cursor ?? rawEntries.length;
    const previousSummary = [...rawEntries]
      .reverse()
      .find(
        (
          entry,
        ): entry is Extract<
          ProtocolContextEntryV1,
          { kind: "compaction_summary" }
        > => entry.kind === "compaction_summary",
      );
    if (previousSummary && rawBoundary <= previousSummary.throughCursor) {
      throw new Error(
        "Protocol context compaction has no newer safe history boundary",
      );
    }
    const summary = await this.summarizeProtocolContextPrefix({
      model,
      instructions: input.instructions,
      entries: activeEntries
        .slice(0, plan.summaryThroughCursor)
        .map((entry) => entry.entry),
    });
    const compacted = appendProtocolContextEntries(checkpoint, [
      {
        kind: "compaction_summary",
        throughCursor: rawBoundary,
        text: summary,
      },
    ]);
    const cacheKey = randomUUID();
    const cacheGeneration = randomUUID();
    const nextCheckpoint = cloneProtocolContextCheckpoint({
      ...compacted,
      cache: {
        ...(compacted.cache ?? {}),
        key: cacheKey,
        generation: cacheGeneration,
      },
      continuation: undefined,
      usageBaseline: undefined,
    });
    const postCompactionBudget = this.protocolContextBudgetInput({
      ref: { ...input.ref, contextCheckpoint: nextCheckpoint },
      model,
      instructions: input.instructions,
      newInputText: input.newInputText,
    });
    if (
      shouldCompactBeforeNextRequest({
        ...postCompactionBudget,
        modelContextWindowTokens: capabilities.contextWindowTokens,
        reservedTokens: capabilities.outputReserveTokens,
        ...(softThresholdTokens === undefined ? {} : { softThresholdTokens }),
      })
    ) {
      throw new Error(
        "Protocol context compaction summary did not reduce the active context below its budget",
      );
    }
    return this.persistProtocolRef(input.projectId, input.agent.id, {
      ...input.ref,
      responseId: undefined,
      continuationId: undefined,
      cache: {
        ...(input.ref.cache ?? {}),
        key: cacheKey,
      },
      contextCheckpoint: nextCheckpoint,
    });
  }

  private protocolCheckpointForReplay(
    checkpoint: ProtocolSessionRefV1["contextCheckpoint"],
  ): ProtocolSessionRefV1["contextCheckpoint"] {
    if (!checkpoint?.parent) return checkpoint;
    const entries = this.materializedProtocolEntries(checkpoint);
    const completedThroughCursor =
      protocolContextCompletedThroughCursor(checkpoint);
    return {
      ...checkpoint,
      entries,
      revisionCursors: [
        {
          contextRevision: checkpoint.contextRevision,
          entryCursor: entries.length,
          ...(completedThroughCursor === undefined
            ? {}
            : { completedThroughCursor }),
        },
      ],
      parent: undefined,
    };
  }

  private protocolRefPersistenceFailed(
    projectId: string,
    agentId: string,
    ref?: ProtocolSessionRefV1,
  ): boolean {
    if (
      ref &&
      getString(ref.metadata?.coordinatorStatus) ===
        PROTOCOL_REF_PERSISTENCE_FAILED
    ) {
      return true;
    }
    return (this.persistedState.queuedMessages ?? []).some(
      (record) =>
        record.projectId === projectId &&
        record.targetKind === "agent" &&
        record.targetId === agentId &&
        record.outcomeUnknown === true &&
        record.error === PROTOCOL_REF_FAILURE_QUEUE_ERROR,
    );
  }

  private async fenceProtocolAgentForRefPersistenceFailure(input: {
    projectId: string;
    agentId: string;
    ref: ProtocolSessionRefV1;
    turnId: string;
    message: string;
    messageIds?: readonly string[];
  }): Promise<void> {
    this.protocolRuntime.fence(input.ref);
    const persistedProject = this.persistedState.projects.find(
      (entry) => entry.id === input.projectId,
    );
    const existingRef =
      persistedProject?.owners.find((entry) => entry.id === input.agentId)
        ?.protocolRef ??
      persistedProject?.workers?.find((entry) => entry.id === input.agentId)
        ?.protocolRef;
    const inputCheckpoint = input.ref.contextCheckpoint;
    const existingCheckpoint = existingRef?.contextCheckpoint;
    const contextCheckpoint =
      inputCheckpoint &&
      existingCheckpoint &&
      inputCheckpoint.contextId === existingCheckpoint.contextId &&
      inputCheckpoint.contextRevision < existingCheckpoint.contextRevision
        ? existingCheckpoint
        : (inputCheckpoint ?? existingCheckpoint);
    const failedRef = this.sanitizePersistedProtocolRef({
      ...input.ref,
      ...(contextCheckpoint ? { contextCheckpoint } : {}),
      metadata: {
        ...(input.ref.metadata ?? {}),
        coordinatorStatus: PROTOCOL_REF_PERSISTENCE_FAILED,
      },
    });
    try {
      await this.persistStateUpdate((state) => ({
        ...state,
        projects: state.projects.map((project) =>
          project.id !== input.projectId
            ? project
            : {
                ...project,
                owners: project.owners.map((owner) =>
                  owner.id === input.agentId && owner.runtimeKind === "protocol"
                    ? {
                        ...owner,
                        protocolRef: failedRef,
                        recoveryError: input.message,
                      }
                    : owner,
                ),
                workers: (project.workers ?? []).map((worker) =>
                  worker.id === input.agentId &&
                  worker.runtimeKind === "protocol"
                    ? { ...worker, protocolRef: failedRef }
                    : worker,
                ),
                queuedMessages: (state.queuedMessages ?? []).map((record) =>
                  input.messageIds?.includes(record.clientUserMessageId) &&
                  record.projectId === input.projectId &&
                  record.targetKind === "agent" &&
                  record.targetId === input.agentId
                    ? {
                        ...record,
                        outcomeUnknown: true,
                        requiresRetry: undefined,
                        error: PROTOCOL_REF_FAILURE_QUEUE_ERROR,
                      }
                    : record,
                ),
              },
        ),
      }));
    } catch {
      // Runtime fence below remains authoritative for this Coordinator process.
      // If the state writer is unavailable, restart can only see the stale ref.
      await this.log({
        severity: "error",
        component: "runtime",
        event: "protocol.session.ref.persistence.failed",
        projectId: input.projectId,
        ownerId: input.agentId,
        threadId: protocolLogicalThreadId(input.ref),
        turnId: input.turnId,
        detail:
          "Protocol session was fenced in memory, but the unavailable-ref marker could not be persisted",
      });
      if (input.messageIds?.length) {
        const markQueuedUnknown = (
          state: PersistedStateV1,
        ): PersistedStateV1 => ({
          ...state,
          queuedMessages: (state.queuedMessages ?? []).map((record) =>
            input.messageIds?.includes(record.clientUserMessageId) &&
            record.projectId === input.projectId &&
            record.targetKind === "agent" &&
            record.targetId === input.agentId
              ? {
                  ...record,
                  outcomeUnknown: true,
                  requiresRetry: undefined,
                  error: PROTOCOL_REF_FAILURE_QUEUE_ERROR,
                }
              : record,
          ),
        });
        try {
          await this.persistStateUpdate(markQueuedUnknown);
        } catch {
          // Keep a best-effort in-process queue block; durable storage is still
          // unavailable, so the restart window is reported as a residual risk.
          this.persistedState = markQueuedUnknown(this.persistedState);
        }
      }
    }

    const project = findProjectById(this.state.projects, input.projectId);
    const agent = project?.agents.find((entry) => entry.id === input.agentId);
    if (!project || !agent) return;
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        input.projectId,
        (current) => ({
          ...current,
          agents: current.agents.map((entry) =>
            entry.id === input.agentId
              ? {
                  ...entry,
                  status: "Recovery failed",
                  runtimeError: input.message,
                  activeTurnId: undefined,
                  activeTurnStartedAt: undefined,
                }
              : entry,
          ),
          workers: current.workers?.map((worker) =>
            worker.id === input.agentId
              ? { ...worker, status: "Recovery failed" }
              : worker,
          ),
        }),
      ),
      revision: this.nextRevision(),
    };
    this.upsertProtocolActivity(input.projectId, input.agentId, {
      id:
        "protocol-ref-persistence-error:" + input.agentId + ":" + input.turnId,
      activityType: "error",
      title: "Protocol session persistence failed",
      body: input.message,
      status: "failed",
    });
    if (input.messageIds?.length) {
      for (const record of this.persistedState.queuedMessages ?? []) {
        if (
          record.projectId === input.projectId &&
          record.targetKind === "agent" &&
          record.targetId === input.agentId &&
          input.messageIds.includes(record.clientUserMessageId)
        ) {
          this.messageDispatchController.restoreQueuedAgentMessage(
            record,
            PROTOCOL_REF_FAILURE_QUEUE_ERROR,
          );
        }
      }
    }
    this.emitProject(input.projectId);
  }

  private async protocolExecutionContext(
    projectId: string,
    agentId: string,
  ): Promise<ExecCommandContext> {
    const project = findProjectById(this.state.projects, projectId);
    const agent = project?.agents.find((entry) => entry.id === agentId);
    if (!project || !agent) throw new Error("Protocol caller is unavailable");
    const parentOwnerId =
      agent.kind === "worker" ? agent.parentOwnerId : agent.id;
    const parentOwner = project.agents.find(
      (entry) => entry.id === parentOwnerId && entry.kind === "owner",
    );
    if (!parentOwner?.worktreePath) {
      throw new Error("Protocol caller workspace is unavailable");
    }

    const roots: CommandSandboxRoot[] = [];
    const addRoot = (path: string, access: CommandSandboxRoot["access"]) => {
      roots.push({ path: resolve(path), access });
    };
    if (agent.kind === "owner") {
      addRoot(parentOwner.worktreePath, "read-write");
      await this.temporaryDocumentStore.prepareOwnerDirectory(
        projectId,
        agent.id,
      );
      addRoot(
        this.temporaryDocumentStore.ownerDirectory(projectId, agent.id),
        "read-write",
      );
    } else {
      const worker = project.workers?.find((entry) => entry.id === agentId);
      if (!worker) throw new Error("Protocol Worker is unavailable");
      const documents =
        await this.temporaryDocumentStore.prepareWorkerDirectory(
          projectId,
          parentOwner.id,
          worker.id,
        );
      const staging = this.workerArtifactStagingPath(project, worker);
      addRoot(
        parentOwner.worktreePath,
        worker.workspaceAccess === "workspace-write"
          ? "read-write"
          : "read-only",
      );
      addRoot(staging, "read-write");
      addRoot(documents, "read-write");
      if (worker.presetId === "research-worker") {
        addRoot(getOwnerFlowResearchRepositoriesDir(), "read-write");
      }
    }

    const memoryPath = join(project.repoPath, "FlowMemory");
    let memoryRoot = memoryPath;
    if (existsSync(memoryPath)) {
      memoryRoot = await resolveConfinedMemoryRoot(
        project.repoPath,
        memoryPath,
      );
      // Mount the checked canonical target only after confinement succeeds;
      // an external symlink target is never promoted to an allowed root.
      addRoot(memoryRoot, "read-only");
    }
    const artifactReferences = new Map<string, string>();
    const artifactsRoot = join(
      this.temporaryDocumentStore.ownerRoot(projectId, parentOwner.id),
      "artifacts",
    );
    const artifactWorkerId = agent.kind === "worker" ? agent.id : undefined;
    if (existsSync(artifactsRoot) && artifactWorkerId === undefined) {
      addRoot(artifactsRoot, "read-only");
    } else if (artifactWorkerId !== undefined) {
      const submittedRoot = join(artifactsRoot, "submitted", artifactWorkerId);
      if (existsSync(submittedRoot)) addRoot(submittedRoot, "read-only");
    }
    for (const worker of project.workers ?? []) {
      if (
        worker.ownerId !== parentOwner.id ||
        (artifactWorkerId !== undefined && worker.id !== artifactWorkerId)
      ) {
        continue;
      }
      for (const artifact of worker.artifacts ?? []) {
        artifactReferences.set(
          workerNameReference(worker.name, artifact.documentName),
          join(artifactsRoot, "submitted", worker.id, artifact.sourceFileName),
        );
      }
    }
    const persistedProject = this.persistedState.projects.find(
      (entry) => entry.id === projectId,
    );
    for (const archive of persistedProject?.artifactArchives ?? []) {
      if (
        archive.ownerId !== parentOwner.id ||
        (artifactWorkerId !== undefined && archive.workerName !== agent.name)
      ) {
        continue;
      }
      artifactReferences.set(
        archive.archiveReference,
        join(
          artifactsRoot,
          "archive",
          archive.ownerId,
          archive.workerName,
          archiveFileName(archive.documentName, archive.archivedAt),
        ),
      );
    }

    const worktrees = new Map<string, string>();
    for (const otherOwner of project.agents) {
      if (
        otherOwner.kind !== "owner" ||
        otherOwner.id !== parentOwner.id ||
        !otherOwner.worktreePath
      ) {
        continue;
      }
      const short = otherOwner.id.slice(-8).toLowerCase();
      worktrees.set(short, otherOwner.worktreePath);
    }
    const aliases: ProtocolPathAliases = {
      ownerRoot:
        agent.kind === "owner"
          ? this.temporaryDocumentStore.ownerDirectory(projectId, agent.id)
          : this.temporaryDocumentStore.workerDirectory(
              projectId,
              parentOwner.id,
              agent.id,
            ),
      memoryRoot,
      artifactReferences,
      worktrees,
    };
    const cwd =
      agent.kind === "owner"
        ? parentOwner.worktreePath
        : parentOwner.worktreePath;
    return {
      cwd,
      roots,
      replaceAliases: (command) => replaceProtocolPathAliases(command, aliases),
    };
  }

  private async persistProtocolRef(
    projectId: string,
    agentId: string,
    ref: ProtocolSessionRefV1,
  ): Promise<ProtocolSessionRefV1> {
    let persistedRef: ProtocolSessionRefV1 | undefined;
    await this.persistStateUpdate((state) => ({
      ...state,
      projects: state.projects.map((project) => {
        if (project.id !== projectId) return project;
        const existingRef =
          project.owners.find((owner) => owner.id === agentId)?.protocolRef ??
          project.workers?.find((worker) => worker.id === agentId)?.protocolRef;
        const existingCheckpoint = existingRef?.contextCheckpoint;
        let contextCheckpoint = ref.contextCheckpoint ?? existingCheckpoint;
        if (
          existingCheckpoint &&
          contextCheckpoint?.contextId === existingCheckpoint.contextId &&
          contextCheckpoint.contextRevision < existingCheckpoint.contextRevision
        ) {
          contextCheckpoint = existingCheckpoint;
        }
        if (
          existingCheckpoint &&
          contextCheckpoint?.contextId === existingCheckpoint.contextId &&
          contextCheckpoint.contextRevision ===
            existingCheckpoint.contextRevision &&
          JSON.stringify(contextCheckpoint) !==
            JSON.stringify(existingCheckpoint)
        ) {
          throw new Error(
            "Protocol context checkpoint revision conflicts with persisted history",
          );
        }
        persistedRef = this.sanitizePersistedProtocolRef({
          ...ref,
          ...(contextCheckpoint ? { contextCheckpoint } : {}),
        });
        return {
          ...project,
          owners: project.owners.map((owner) =>
            owner.id === agentId && owner.runtimeKind === "protocol"
              ? { ...owner, protocolRef: persistedRef }
              : owner,
          ),
          workers: (project.workers ?? []).map((worker) =>
            worker.id === agentId && worker.runtimeKind === "protocol"
              ? { ...worker, protocolRef: persistedRef }
              : worker,
          ),
        };
      }),
    }));
    if (!persistedRef)
      throw new Error("Protocol agent ref owner is unavailable");
    return persistedRef;
  }

  private sanitizePersistedProtocolRef(
    ref: ProtocolSessionRefV1,
  ): ProtocolSessionRefV1 {
    const persistedRef: ProtocolSessionRefV1 = {
      ...ref,
      ...(ref.cache ? { cache: structuredClone(ref.cache) } : {}),
      ...(ref.metadata ? { metadata: structuredClone(ref.metadata) } : {}),
      ...(ref.contextCheckpoint
        ? {
            contextCheckpoint: cloneProtocolContextCheckpoint(
              ref.contextCheckpoint,
            ),
          }
        : {}),
    };
    if (getRecord(ref.providerState)) {
      const providerState = { ...getRecord(ref.providerState) };
      // The built-in Responses adapter stores its raw response under this
      // field. Keep other opaque adapter state while excluding raw payloads.
      delete providerState.lastResponse;
      persistedRef.providerState = providerState;
    }
    return persistedRef;
  }

  private async runProtocolAgentTurn(input: {
    projectId: string;
    agent: Agent;
    body: string;
    clientUserMessageId: string;
    dispatchMode: UserDispatchMode;
    requestedDispatchMode?: UserDispatchMode;
    inputKind?: PersistedQueuedMessageV1["inputKind"];
    sender?: PersistedMessageSenderV1;
    bodyAlreadyRendered?: boolean;
    artifactReferences?: string[];
    queuedBatch?: QueuedMessageBatchDispatch;
  }): Promise<{ turnId: string; acceptedAt: string }> {
    const { projectId, agent } = input;
    if (input.inputKind || input.artifactReferences?.length) {
      throw new Error(
        "Protocol input metadata is unsupported in this MVP slice",
      );
    }
    if (!agent.threadId || !agent.model) {
      throw new Error("Protocol agent session is unavailable");
    }
    if (agent.activeTurnId) {
      throw new Error("Protocol turn is already active");
    }
    const ref = this.persistedProtocolRef(projectId, agent.id);
    const turnId = "protocol-turn-" + randomUUID();
    const accepted = createDeferredPromise<{ acceptedAt: string }>();
    let acceptedResolved = false;
    let protocolSessionFenced = false;
    let assistantText = "";
    let pendingProtocolToolCalls = 0;
    let assistantMessageId = "protocol-message:" + agent.id + ":" + turnId;
    const startedAt = nowIso(this.now);
    const currentRef = { value: ref };
    let replayCheckpointOverride: ProtocolSessionRefV1["contextCheckpoint"];
    const activeTurn: ActiveProtocolTurn = {
      projectId,
      agentId: agent.id,
      turnId,
      currentRef,
      requests: [],
      inFlight: [],
      appendableClientUserMessageIds: new Set(),
      appendInFlight: [],
      pendingAppendClaims: [],
      steering: false,
      acceptingSteer: true,
      acceptingAppend: true,
      finished: false,
      wakeQueueAfterRelease: false,
    };
    this.activeProtocolTurns.set(
      this.protocolTurnKey(projectId, agent.id),
      activeTurn,
    );
    const markAccepted = () => {
      const acceptedAt = nowIso(this.now);
      const firstAcceptance = !acceptedResolved;
      if (firstAcceptance) {
        acceptedResolved = true;
      }
      if (!protocolSessionFenced && firstAcceptance) {
        this.updateOwnerStatus(agent.id, "Running", turnId);
        if (activeTurn.acceptingAppend) {
          this.setProtocolAppendableTurn(projectId, agent.id, turnId);
        }
      }
      if (firstAcceptance) {
        accepted.resolve({ acceptedAt });
      }
      if (activeTurn.inFlight.length > 0) {
        const pending = activeTurn.inFlight.splice(0);
        for (const request of pending) {
          request.resolve({ turnId, acceptedAt });
        }
      }
    };
    const resolveSteers = () => {
      if (activeTurn.inFlight.length === 0) return;
      const acceptedAt = nowIso(this.now);
      const pending = activeTurn.inFlight.splice(0);
      for (const request of pending) {
        request.resolve({ turnId, acceptedAt });
      }
    };
    const emitAssistantText = () => {
      const currentProject = findProjectById(this.state.projects, projectId);
      const currentAgent = currentProject?.agents.find(
        (entry) => entry.id === agent.id,
      );
      if (!currentProject || !currentAgent) return;
      this.upsertConversationItem(projectId, currentAgent.conversationId, {
        id: assistantMessageId,
        kind: "message",
        authorKind: "owner",
        authorLabel:
          currentAgent.kind === "worker"
            ? "Worker " + currentAgent.name
            : currentAgent.name,
        body: assistantText,
        createdAt: startedAt,
        deliveryStatus: "sent",
        turnId,
      });
    };
    const startSteerGeneration = (interrupted = true) => {
      if (interrupted && assistantText) {
        this.updateConversationItem(
          projectId,
          agent.conversationId,
          assistantMessageId,
          (item) =>
            item.kind === "message"
              ? {
                  ...item,
                  deliveryError: "Response interrupted by same-turn Steer",
                }
              : item,
        );
      }
      assistantText = "";
      assistantMessageId =
        "protocol-message:" +
        agent.id +
        ":" +
        turnId +
        ":steer-" +
        randomUUID();
      activeTurn.acceptingSteer = true;
    };
    const commandContextPromise = this.protocolExecutionContext(
      projectId,
      agent.id,
    );
    const checkpointEntriesFromEvents = (
      events: readonly ProtocolEventV1[],
    ): ProtocolContextEntryV1[] => {
      const entries: ProtocolContextEntryV1[] = [];
      let pendingKind: "assistant_message" | "reasoning_summary" | undefined;
      let pendingResponseId: string | undefined;
      let pendingEventSequence: number | undefined;
      let pendingText = "";
      const flushText = () => {
        if (!pendingKind || !pendingText) return;
        entries.push({
          kind: pendingKind,
          ...(pendingResponseId === undefined
            ? {}
            : { responseId: pendingResponseId }),
          ...(pendingEventSequence === undefined
            ? {}
            : { eventSequence: pendingEventSequence }),
          text: this.protocolRuntime.sanitizeContextText(pendingText),
        });
        pendingKind = undefined;
        pendingResponseId = undefined;
        pendingEventSequence = undefined;
        pendingText = "";
      };
      for (const event of events) {
        if (event.type === "text" || event.type === "reasoning") {
          const kind =
            event.type === "text" ? "assistant_message" : "reasoning_summary";
          if (pendingKind !== kind || pendingResponseId !== event.responseId) {
            flushText();
            pendingKind = kind;
            pendingResponseId = event.responseId;
            pendingEventSequence = event.sequence;
          }
          pendingText += event.delta;
          continue;
        }
        flushText();
        if (event.type === "tool_call") {
          entries.push({
            kind: "tool_call",
            ...(event.responseId === undefined
              ? {}
              : { responseId: event.responseId }),
            callId: event.callId,
            name: event.name,
            arguments: this.protocolRuntime.sanitizeContextValue(
              event.arguments,
            ),
          });
        }
      }
      flushText();
      return entries;
    };
    const onProtocolEvent = (event: ProtocolEventV1) => {
      if (activeTurn.steering) return;
      if (event.type === "text") {
        assistantText += event.delta;
        emitAssistantText();
        return;
      }
      if (event.type === "reasoning") {
        this.upsertProtocolActivity(projectId, agent.id, {
          id: "protocol-reasoning:" + turnId + ":" + event.sequence,
          activityType: "reasoning",
          title: "Reasoning",
          body: event.summary ?? event.delta,
          status: "completed",
        });
        return;
      }
      if (event.type === "tool_call") {
        pendingProtocolToolCalls += 1;
        this.upsertProtocolActivity(projectId, agent.id, {
          id: "protocol-tool:" + turnId + ":" + event.callId,
          activityType: "command",
          title: event.name,
          body:
            getString(getRecord(event.arguments)?.cmd) ??
            JSON.stringify(event.arguments),
          status: "inProgress",
        });
        return;
      }
      if (event.type === "usage") {
        this.recordProtocolUsage(projectId, agent.id, turnId, event.usage);
        return;
      }
      if (event.type === "error") {
        return;
      }
      if (event.type === "turn_terminal") {
        if (event.status !== "requires_action") {
          activeTurn.acceptingSteer = false;
          activeTurn.acceptingAppend = false;
          this.setProtocolAppendableTurn(projectId, agent.id, undefined);
        }
        if (event.usage) {
          this.recordProtocolUsage(projectId, agent.id, turnId, event.usage);
        }
      }
    };

    const persistAttempt = async () => {
      if (!input.queuedBatch) return;
      const first = input.queuedBatch.members[0];
      if (!first) throw new Error("Queued Protocol message batch is empty");
      const attempt: PersistedUserMessageAttemptV1 = {
        version: 1,
        wireRequestId: input.queuedBatch.wireRequestId,
        targetKind: first.targetKind,
        targetId: agent.id,
        projectId,
        conversationId: first.conversationId,
        threadId: agent.threadId!,
        inputText: input.body,
        members: input.queuedBatch.members.map((member) => ({
          clientUserMessageId: member.clientUserMessageId,
          body: member.body,
          ...(member.sender ? { sender: member.sender } : {}),
          dispatchMode: member.dispatchMode,
          ...(member.requestedDispatchMode
            ? { requestedDispatchMode: member.requestedDispatchMode }
            : {}),
          createdAt: member.createdAt,
        })),
        createdAt: nowIso(this.now),
      };
      if (!(await input.queuedBatch.persistPreparedAttempt(attempt))) {
        throw new Error("Queued Protocol message changed before dispatch");
      }
    };

    void (async () => {
      await persistAttempt();
      const executionContext = await commandContextPromise;
      const rawInstructions = this.protocolInstructionsForAgent(
        projectId,
        agent,
      );
      const instructions =
        rawInstructions === undefined
          ? undefined
          : this.protocolRuntime.sanitizeContextText(rawInstructions);
      const body = this.protocolRuntime.sanitizeContextText(
        input.bodyAlreadyRendered
          ? input.body
          : this.messageBodyForAgent(input.body, input.sender, input.inputKind),
      );
      const effectiveInstructions =
        instructions ?? currentRef.value.contextCheckpoint?.instructions ?? "";
      if (
        currentRef.value.contextCheckpoint &&
        currentRef.value.contextCheckpoint.instructions !==
          effectiveInstructions
      ) {
        const nextCheckpoint = updateProtocolContextInstructions(
          currentRef.value.contextCheckpoint,
          effectiveInstructions,
        );
        currentRef.value = await this.persistProtocolRef(projectId, agent.id, {
          ...currentRef.value,
          contextCheckpoint: nextCheckpoint,
        });
      }
      const compactedRef = await this.compactProtocolContextBeforeRequest({
        projectId,
        agent,
        ref: currentRef.value,
        instructions: effectiveInstructions,
        newInputText: body,
      });
      if (compactedRef) {
        currentRef.value = compactedRef;
        this.protocolRuntime.resumeSession(compactedRef, agent.model!);
      }
      if (activeTurn.requests.length > 0) {
        activeTurn.inFlight.push(...activeTurn.requests.splice(0));
        const baseCheckpoint = currentRef.value.contextCheckpoint;
        if (!baseCheckpoint) {
          throw new Error(
            "Protocol Steer checkpoint is unavailable before first request",
          );
        }
        const pendingUsers = [
          { messageId: input.clientUserMessageId, text: body },
          ...activeTurn.inFlight.map((request) => ({
            messageId: request.clientUserMessageId,
            text: request.body,
          })),
        ];
        replayCheckpointOverride = appendProtocolContextEntries(
          baseCheckpoint,
          pendingUsers
            .filter(
              (user) =>
                !baseCheckpoint.entries.some(
                  (entry) =>
                    entry.kind === "user_message" &&
                    entry.messageId === user.messageId,
                ),
            )
            .map((user) => ({ kind: "user_message" as const, ...user })),
        );
        currentRef.value = {
          ...currentRef.value,
          contextCheckpoint: replayCheckpointOverride,
        };
      }
      let latest: import("./protocol/runtime").ProtocolRuntimeTurnResult;
      while (true) {
        if (activeTurn.requests.length > 0) {
          activeTurn.inFlight.push(...activeTurn.requests.splice(0));
          const base =
            replayCheckpointOverride ?? currentRef.value.contextCheckpoint;
          if (!base) {
            replayCheckpointOverride = createProtocolContextCheckpoint({
              contextId: "protocol-context-" + currentRef.value.sessionId,
              lineageId: "protocol-lineage-" + currentRef.value.sessionId,
              instructions: effectiveInstructions,
              cache: {
                ...(currentRef.value.cache?.key === undefined
                  ? {}
                  : { key: currentRef.value.cache.key }),
                generation: "initial",
              },
            });
          } else {
            replayCheckpointOverride = base;
          }
          const checkpoint = replayCheckpointOverride!;
          const pendingUsers = [
            { messageId: input.clientUserMessageId, text: body },
            ...activeTurn.inFlight.map((request) => ({
              messageId: request.clientUserMessageId,
              text: request.body,
            })),
          ];
          replayCheckpointOverride = appendProtocolContextEntries(
            checkpoint,
            pendingUsers
              .filter(
                (user) =>
                  !checkpoint.entries.some(
                    (entry) =>
                      entry.kind === "user_message" &&
                      entry.messageId === user.messageId,
                  ),
              )
              .map((user) => ({ kind: "user_message" as const, ...user })),
          );
          currentRef.value = {
            ...currentRef.value,
            contextCheckpoint: replayCheckpointOverride,
          };
        }
        const contextCheckpoint =
          replayCheckpointOverride ??
          (this.protocolRuntime.requiresContextReplay(currentRef.value)
            ? this.protocolCheckpointForReplay(
                currentRef.value.contextCheckpoint,
              )
            : undefined);
        const persistedEffort =
          agent.kind === "owner"
            ? this.findPersistedOwnerById(agent.id)?.owner.effort
            : this.findPersistedWorkerById(agent.id)?.worker.effort;
        const providerExtensions =
          this.protocolProviderExtensions(persistedEffort);
        const turnInput: ProtocolTurnInputV1 = {
          input: replayCheckpointOverride ? [] : body,
          ...(effectiveInstructions
            ? { instructions: effectiveInstructions }
            : {}),
          model: agent.model,
          tools: [EXEC_COMMAND_TOOL],
          ...(providerExtensions ? { providerExtensions } : {}),
          ...(contextCheckpoint ? { contextCheckpoint } : {}),
        };
        const protocolRun = this.protocolRuntime.runTurn(
          currentRef.value,
          turnInput,
          {
            onAccepted: markAccepted,
            onEvent: onProtocolEvent,
            onResult: async (result) => {
              const appendClaims = activeTurn.pendingAppendClaims.splice(0);
              const appendMessageIds = appendClaims.flatMap((claim) =>
                claim.members.map((member) => member.clientUserMessageId),
              );
              if (result.outcome === "accepted") {
                try {
                  for (const claim of appendClaims) {
                    await claim.accept(turnId);
                  }
                } finally {
                  activeTurn.appendInFlight = [];
                }
              } else {
                for (const claim of appendClaims) claim.release();
                activeTurn.appendInFlight = [];
                return;
              }
              if (result.refPersistenceError) {
                protocolSessionFenced = true;
                await this.fenceProtocolAgentForRefPersistenceFailure({
                  projectId,
                  agentId: agent.id,
                  ref: {
                    ...result.ref,
                    ...(currentRef.value.contextCheckpoint
                      ? {
                          contextCheckpoint: currentRef.value.contextCheckpoint,
                        }
                      : {}),
                  },
                  turnId,
                  message: result.refPersistenceError,
                  messageIds: [
                    ...(input.queuedBatch?.members.map(
                      (member) => member.clientUserMessageId,
                    ) ?? []),
                    ...appendMessageIds,
                  ],
                });
                return;
              }
              resolveSteers();
              const terminal = [...result.events]
                .reverse()
                .find((event) => event.type === "turn_terminal");
              if (!terminal || terminal.type !== "turn_terminal") return;
              if (terminal.status !== "requires_action") {
                activeTurn.acceptingSteer = false;
                activeTurn.acceptingAppend = false;
                this.setProtocolAppendableTurn(projectId, agent.id, undefined);
              }
              if (activeTurn.requests.length > 0) return;
              if (terminal.usage) {
                this.recordProtocolUsage(
                  projectId,
                  agent.id,
                  turnId,
                  terminal.usage,
                );
              }
              if (
                terminal.status === "requires_action" &&
                pendingProtocolToolCalls > 0
              ) {
                return;
              }
              if (
                terminal.status === "completed" &&
                pendingProtocolToolCalls === 0
              ) {
                const checkpoint = currentRef.value.contextCheckpoint;
                if (checkpoint) {
                  try {
                    const completed = markProtocolContextCompleted(
                      checkpoint,
                      this.materializedProtocolEntries(checkpoint).length,
                    );
                    currentRef.value = await this.persistProtocolRef(
                      projectId,
                      agent.id,
                      {
                        ...currentRef.value,
                        contextCheckpoint: completed,
                      },
                    );
                  } catch (error) {
                    protocolSessionFenced = true;
                    await this.fenceProtocolAgentForRefPersistenceFailure({
                      projectId,
                      agentId: agent.id,
                      ref: currentRef.value,
                      turnId,
                      message:
                        "Protocol completed-turn checkpoint persistence failed",
                      messageIds: input.queuedBatch?.members.map(
                        (member) => member.clientUserMessageId,
                      ),
                    });
                    throw error;
                  }
                }
              }
              const status =
                terminal.status === "completed"
                  ? "completed"
                  : terminal.status === "interrupted" ||
                      terminal.status === "cancelled"
                    ? "interrupted"
                    : "failed";
              this.finishProtocolAgentTurn({
                projectId,
                agent,
                turnId,
                assistantMessageId,
                status,
                ...(terminal.error
                  ? { error: terminal.error.message }
                  : result.error
                    ? { error: result.error.message }
                    : {}),
                text: assistantText,
              });
            },
            onRef: async (nextRef, context) => {
              let checkpoint =
                currentRef.value.contextCheckpoint ?? nextRef.contextCheckpoint;
              if (!checkpoint) {
                checkpoint = createProtocolContextCheckpoint({
                  contextId: "protocol-context-" + nextRef.sessionId,
                  lineageId: "protocol-lineage-" + nextRef.sessionId,
                  instructions: instructions ?? "",
                  cache: {
                    ...(nextRef.cache?.key === undefined
                      ? {}
                      : { key: nextRef.cache.key }),
                    generation: "initial",
                    ...(nextRef.cache?.retention === undefined
                      ? {}
                      : { retention: nextRef.cache.retention }),
                  },
                });
              }
              checkpoint = updateProtocolContextInstructions(
                checkpoint,
                effectiveInstructions,
              );
              const entries: ProtocolContextEntryV1[] = [];
              const pendingUsers = [
                { messageId: input.clientUserMessageId, text: body },
                ...activeTurn.inFlight.map((request) => ({
                  messageId: request.clientUserMessageId,
                  text: request.body,
                })),
                ...activeTurn.appendInFlight,
              ];
              for (const user of pendingUsers) {
                if (
                  !checkpoint.entries.some(
                    (entry) =>
                      entry.kind === "user_message" &&
                      entry.messageId === user.messageId,
                  )
                ) {
                  entries.push({ kind: "user_message", ...user });
                }
              }
              for (const result of context?.toolResults ?? []) {
                entries.push({
                  kind: "tool_output_accepted",
                  callId: result.callId,
                });
              }
              entries.push(
                ...checkpointEntriesFromEvents(context?.events ?? []),
              );
              checkpoint = appendProtocolContextEntries(checkpoint, entries, {
                ...(nextRef.responseId === undefined
                  ? {}
                  : { responseId: nextRef.responseId }),
                ...(nextRef.continuationId === undefined
                  ? {}
                  : { continuationId: nextRef.continuationId }),
              });
              const usage = [...(context?.events ?? [])]
                .reverse()
                .flatMap((event) => {
                  if (
                    event.type === "turn_terminal" &&
                    event.usage?.totalTokens !== undefined
                  ) {
                    return [event.usage];
                  }
                  if (
                    event.type === "usage" &&
                    event.usage.totalTokens !== undefined
                  ) {
                    return [event.usage];
                  }
                  return [];
                })[0];
              const totalTokens = usage?.totalTokens;
              const cacheGeneration =
                checkpoint.cache?.generation ??
                checkpoint.cache?.key ??
                nextRef.cache?.key;
              if (
                totalTokens !== undefined &&
                Number.isSafeInteger(totalTokens) &&
                totalTokens >= 0 &&
                cacheGeneration
              ) {
                checkpoint = updateProtocolContextUsageBaseline(checkpoint, {
                  totalTokens,
                  coveredThroughCursor:
                    this.materializedProtocolEntries(checkpoint).length,
                  model: agent.model!,
                  cacheGeneration,
                });
              }
              currentRef.value = await this.persistProtocolRef(
                projectId,
                agent.id,
                {
                  ...nextRef,
                  contextCheckpoint: checkpoint,
                },
              );
            },
            onToolResultsPrepared: async (results) => {
              const checkpoint = currentRef.value.contextCheckpoint;
              if (!checkpoint) {
                throw new Error(
                  "Protocol context checkpoint is unavailable for tool result",
                );
              }
              const entries: ProtocolContextEntryV1[] = results.map(
                (result) => ({
                  kind: "tool_output",
                  callId: result.callId,
                  ...(result.name === undefined ? {} : { name: result.name }),
                  output: String(result.output),
                }),
              );
              try {
                const nextCheckpoint = appendProtocolContextEntries(
                  checkpoint,
                  entries,
                );
                currentRef.value = await this.persistProtocolRef(
                  projectId,
                  agent.id,
                  {
                    ...currentRef.value,
                    contextCheckpoint: nextCheckpoint,
                  },
                );
              } catch (error) {
                protocolSessionFenced = true;
                await this.fenceProtocolAgentForRefPersistenceFailure({
                  projectId,
                  agentId: agent.id,
                  ref: currentRef.value,
                  turnId,
                  message: "Protocol tool result checkpoint persistence failed",
                  messageIds: input.queuedBatch?.members.map(
                    (member) => member.clientUserMessageId,
                  ),
                });
                throw error;
              }
            },
            shouldSteer: () => activeTurn.requests.length > 0,
            getSteerInput: () => {
              if (activeTurn.requests.length === 0) return undefined;
              startSteerGeneration();
              activeTurn.steering = false;
              activeTurn.inFlight.push(...activeTurn.requests.splice(0));
              return activeTurn.inFlight.map((request) => request.body);
            },
            getContinuationAppendInput: async () => {
              if (
                !activeTurn.acceptingAppend ||
                activeTurn.appendableClientUserMessageIds.size === 0 ||
                activeTurn.pendingAppendClaims.length > 0
              ) {
                return undefined;
              }
              const target = {
                kind: "agent" as const,
                projectId,
                agentId: agent.id,
              };
              const claim =
                await this.messageDispatchController.claimProtocolAppendBatch(
                  target,
                  turnId,
                  [...activeTurn.appendableClientUserMessageIds],
                );
              if (!claim) return undefined;
              const first = claim.members[0];
              if (!first) {
                claim.release();
                return undefined;
              }
              const attempt: PersistedUserMessageAttemptV1 = {
                version: 1,
                wireRequestId: claim.batch.wireRequestId,
                targetKind: first.targetKind,
                targetId: first.targetId,
                ...(first.projectId ? { projectId: first.projectId } : {}),
                conversationId: first.conversationId,
                ...(first.threadId ? { threadId: first.threadId } : {}),
                inputText: renderMessageInput(claim.members),
                members: claim.members.map((member) => ({
                  clientUserMessageId: member.clientUserMessageId,
                  body: member.body,
                  ...(member.sender ? { sender: member.sender } : {}),
                  dispatchMode: member.dispatchMode,
                  ...(member.requestedDispatchMode
                    ? { requestedDispatchMode: member.requestedDispatchMode }
                    : {}),
                  createdAt: member.createdAt,
                })),
                createdAt: nowIso(this.now),
              };
              try {
                if (!(await claim.batch.persistPreparedAttempt(attempt))) {
                  claim.release();
                  return undefined;
                }
              } catch (error) {
                claim.release();
                throw error;
              }
              const appendUsers = claim.members.map((member) => ({
                messageId: member.clientUserMessageId,
                text: this.protocolRuntime.sanitizeContextText(
                  this.messageBodyForAgent(
                    member.body,
                    member.sender,
                    member.inputKind,
                  ),
                ),
              }));
              for (const member of claim.members) {
                activeTurn.appendableClientUserMessageIds.delete(
                  member.clientUserMessageId,
                );
                if (
                  this.protocolAppendTurnByClientId.get(
                    member.clientUserMessageId,
                  ) === turnId
                ) {
                  this.protocolAppendTurnByClientId.delete(
                    member.clientUserMessageId,
                  );
                }
              }
              activeTurn.appendInFlight = appendUsers;
              activeTurn.pendingAppendClaims.push(claim);
              return appendUsers.map((user) => user.text);
            },
            prepareToolContinuation: async ({
              results: safeResults,
              steerInput,
              appendInput,
            }) => {
              try {
                const compactedRef =
                  await this.compactProtocolContextBeforeRequest({
                    projectId,
                    agent,
                    ref: currentRef.value,
                    instructions: effectiveInstructions,
                    newInputText: (steerInput ?? appendInput ?? []).join("\n"),
                    preparedToolResults: safeResults,
                  });
                if (!compactedRef) {
                  if (!steerInput?.length) return undefined;
                  const replayCheckpoint = this.protocolCheckpointForReplay(
                    currentRef.value.contextCheckpoint,
                  );
                  if (!replayCheckpoint) {
                    throw new Error(
                      "Protocol Steer continuation checkpoint is unavailable",
                    );
                  }
                  return {
                    ...currentRef.value,
                    responseId: undefined,
                    continuationId: undefined,
                    contextCheckpoint: replayCheckpoint,
                  };
                }
                currentRef.value = compactedRef;
                const replayCheckpoint = this.protocolCheckpointForReplay(
                  compactedRef.contextCheckpoint,
                );
                if (!replayCheckpoint) {
                  throw new Error(
                    "Protocol compacted continuation checkpoint is unavailable",
                  );
                }
                return {
                  ...compactedRef,
                  contextCheckpoint: replayCheckpoint,
                };
              } catch (error) {
                protocolSessionFenced = true;
                this.protocolRuntime.fence(currentRef.value);
                this.finishProtocolAgentTurn({
                  projectId,
                  agent,
                  turnId,
                  assistantMessageId,
                  status: "failed",
                  error: protocolErrorMessage(error),
                  text: assistantText,
                });
                throw error;
              }
            },
            onTool: async (call: ProtocolToolCallEventV1) => {
              try {
                if (call.name !== "exec_command") {
                  throw new Error("Protocol tool is unsupported: " + call.name);
                }
                const result = await executeExecCommand(
                  call.arguments,
                  executionContext,
                );
                const output = this.protocolRuntime.sanitizeContextText(
                  execCommandOutput(result),
                );
                pendingProtocolToolCalls = Math.max(
                  0,
                  pendingProtocolToolCalls - 1,
                );
                this.upsertProtocolActivity(projectId, agent.id, {
                  id: "protocol-tool:" + turnId + ":" + call.callId,
                  activityType: "command",
                  title: call.name,
                  body: getString(getRecord(call.arguments)?.cmd),
                  detail: output,
                  status: result.timedOut
                    ? "timedOut"
                    : result.exitCode === 0
                      ? "completed"
                      : "failed",
                  exitCode: result.exitCode,
                  cwd: executionContext.cwd,
                });
                return {
                  callId: call.callId,
                  output,
                  name: call.name,
                };
              } catch (error) {
                pendingProtocolToolCalls = Math.max(
                  0,
                  pendingProtocolToolCalls - 1,
                );
                const message = this.protocolRuntime.sanitizeContextText(
                  protocolErrorMessage(error),
                );
                this.upsertProtocolActivity(projectId, agent.id, {
                  id: "protocol-tool:" + turnId + ":" + call.callId,
                  activityType: "command",
                  title: call.name,
                  body: getString(getRecord(call.arguments)?.cmd),
                  detail: message,
                  status: "failed",
                });
                return {
                  callId: call.callId,
                  output: JSON.stringify({ error: message }),
                  name: call.name,
                };
              }
            },
            onToolSkipped: (call: ProtocolToolCallEventV1) => {
              pendingProtocolToolCalls = Math.max(
                0,
                pendingProtocolToolCalls - 1,
              );
              const output = JSON.stringify({
                error:
                  "Tool call was not executed because the turn was steered",
              });
              this.upsertProtocolActivity(projectId, agent.id, {
                id: "protocol-tool:" + turnId + ":" + call.callId,
                activityType: "command",
                title: call.name,
                body: getString(getRecord(call.arguments)?.cmd),
                detail: output,
                status: "failed",
              });
              return { callId: call.callId, output, name: call.name };
            },
          },
        );
        if (
          activeTurn.acceptingAppend &&
          this.protocolRuntime.hasActiveRun(currentRef.value)
        ) {
          this.setProtocolAppendableTurn(projectId, agent.id, turnId);
        }
        latest = await protocolRun;
        currentRef.value = {
          ...latest.ref,
          ...(currentRef.value.contextCheckpoint
            ? { contextCheckpoint: currentRef.value.contextCheckpoint }
            : {}),
        };
        if (latest.steered) {
          if (activeTurn.requests.length === 0) {
            throw new Error(
              "Protocol steer was requested without a queued input",
            );
          }
          activeTurn.inFlight.push(...activeTurn.requests.splice(0));
          if (latest.steeredAfterAccepted) {
            assistantText = latest.events
              .filter((event) => event.type === "text")
              .map((event) => (event.type === "text" ? event.delta : ""))
              .join("");
            emitAssistantText();
          }
          startSteerGeneration(!latest.steeredAfterAccepted);
          activeTurn.steering = false;
          let checkpoint = currentRef.value.contextCheckpoint;
          if (!checkpoint) {
            checkpoint = createProtocolContextCheckpoint({
              contextId: "protocol-context-" + currentRef.value.sessionId,
              lineageId: "protocol-lineage-" + currentRef.value.sessionId,
              instructions: effectiveInstructions,
              cache: {
                ...(currentRef.value.cache?.key === undefined
                  ? {}
                  : { key: currentRef.value.cache.key }),
                generation: "initial",
              },
            });
          }
          const pendingUsers = [
            { messageId: input.clientUserMessageId, text: body },
            ...activeTurn.inFlight.map((request) => ({
              messageId: request.clientUserMessageId,
              text: request.body,
            })),
          ];
          const additions = pendingUsers
            .filter(
              (user) =>
                !checkpoint!.entries.some(
                  (entry) =>
                    entry.kind === "user_message" &&
                    entry.messageId === user.messageId,
                ),
            )
            .map((user) => ({ kind: "user_message" as const, ...user }));
          replayCheckpointOverride = appendProtocolContextEntries(
            checkpoint,
            additions,
          );
          currentRef.value = {
            ...currentRef.value,
            contextCheckpoint: replayCheckpointOverride,
          };
          continue;
        }
        if (latest.outcome !== "accepted") {
          throw new AppServerRequestError(
            {
              message: protocolErrorMessage(latest.error),
              category: "protocol",
              ...(latest.error?.status === undefined
                ? {}
                : { upstreamStatus: latest.error.status }),
            },
            latest.outcome,
          );
        }
        if (!acceptedResolved) markAccepted();
        break;
      }
    })()
      .catch((error: unknown) => {
        const visible = protocolErrorMessage(error);
        if (!acceptedResolved) {
          acceptedResolved = true;
          accepted.reject(error);
        } else if (!protocolSessionFenced) {
          this.finishProtocolAgentTurn({
            projectId,
            agent,
            turnId,
            assistantMessageId,
            status: "failed",
            error: visible,
            text: assistantText,
          });
        }
        for (const request of [
          ...activeTurn.requests.splice(0),
          ...activeTurn.inFlight.splice(0),
        ]) {
          request.reject(error);
        }
      })
      .finally(() => {
        for (const claim of activeTurn.pendingAppendClaims.splice(0)) {
          claim.release();
        }
        activeTurn.appendInFlight = [];
        for (const clientUserMessageId of activeTurn.appendableClientUserMessageIds) {
          if (
            this.protocolAppendTurnByClientId.get(clientUserMessageId) ===
            turnId
          ) {
            this.protocolAppendTurnByClientId.delete(clientUserMessageId);
          }
        }
        activeTurn.appendableClientUserMessageIds.clear();
        this.setProtocolAppendableTurn(projectId, agent.id, undefined);
        let releasedActiveTurn = false;
        if (
          this.activeProtocolTurns.get(
            this.protocolTurnKey(projectId, agent.id),
          ) === activeTurn
        ) {
          this.activeProtocolTurns.delete(
            this.protocolTurnKey(projectId, agent.id),
          );
          releasedActiveTurn = true;
        }
        if (releasedActiveTurn && activeTurn.finished) {
          const target = {
            kind: "agent" as const,
            projectId,
            agentId: agent.id,
          };
          void (async () => {
            await activeTurn.terminalCompletion;
            await this.messageDispatchController.finalizePendingAcceptedMessagesForTarget(
              target,
            );
            if (activeTurn.wakeQueueAfterRelease) {
              await this.messageDispatchController.maybeDispatchNextQueuedMessage(
                target,
              );
            }
          })().catch((error: unknown) => {
            void this.log({
              severity: "error",
              component: "runtime",
              event: "protocol.turn.queue.wake.failed",
              projectId,
              ownerId: agent.id,
              turnId,
              detail: protocolErrorMessage(error),
            });
          });
        }
      });

    return accepted.promise.then(({ acceptedAt }) => ({ turnId, acceptedAt }));
  }

  private upsertProtocolActivity(
    projectId: string,
    agentId: string,
    activity: Omit<ActivityItem, "kind" | "id"> & { id: string },
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    const agent = project?.agents.find((entry) => entry.id === agentId);
    if (!agent) return;
    this.upsertConversationItem(projectId, agent.conversationId, {
      kind: "activity",
      ...activity,
    });
  }

  private recordProtocolUsage(
    projectId: string,
    agentId: string,
    turnId: string,
    usage: import("@ownerflow/agent-protocol").ProtocolUsageV1,
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    const agent = project?.agents.find((entry) => entry.id === agentId);
    if (!project || !agent?.threadId) return;
    const last: ProviderTokenUsageBreakdown = {
      totalTokens:
        usage.totalTokens ??
        (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
      inputTokens: usage.inputTokens ?? 0,
      cachedInputTokens: usage.cachedInputTokens ?? 0,
      cacheWriteInputTokens: usage.cacheWriteInputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      reasoningOutputTokens: usage.reasoningOutputTokens ?? 0,
    };
    this.recordOwnerTokenUsage(
      {
        projectId,
        ownerId: agentId,
        ownerKind: agent.kind,
        ownerName: agent.name,
        conversationId: agent.conversationId,
        threadId: agent.threadId,
        activeTurnId: turnId,
        parentOwnerId: agent.parentOwnerId,
        status: agent.status,
      },
      {
        threadId: agent.threadId,
        turnId,
        tokenUsage: {
          total: last,
          last,
          modelContextWindow: null,
        },
        receiptTime: nowIso(this.now),
        freshness: "fresh",
      },
    );
  }

  private finishProtocolAgentTurn(input: {
    projectId: string;
    agent: Agent;
    turnId: string;
    assistantMessageId?: string;
    status: "completed" | "interrupted" | "failed";
    error?: string;
    text: string;
  }): void {
    const activeTurn = this.activeProtocolTurn(input.projectId, input.agent.id);
    if (activeTurn?.turnId === input.turnId) {
      activeTurn.acceptingAppend = false;
      activeTurn.finished = true;
      activeTurn.wakeQueueAfterRelease = input.status === "completed";
    }
    this.setProtocolAppendableTurn(input.projectId, input.agent.id, undefined);
    const terminalKey =
      input.projectId + ":" + input.agent.id + ":" + input.turnId;
    if (this.finalizedProtocolTurnKeys.has(terminalKey)) return;
    this.finalizedProtocolTurnKeys.add(terminalKey);
    const turn = {
      id: input.turnId,
      status:
        input.status === "completed"
          ? "completed"
          : input.status === "interrupted"
            ? "interrupted"
            : "failed",
      ...(input.error ? { error: { message: input.error } } : {}),
      items: input.text
        ? [
            {
              id:
                input.assistantMessageId ??
                "protocol-message:" + input.agent.id + ":" + input.turnId,
              type: "agentMessage",
              text: input.text,
            },
          ]
        : [],
    };
    if (input.agent.kind === "worker") {
      const completion = this.workerController
        .handleWorkerTurnCompleted(
          input.projectId,
          input.agent.id,
          turn,
          input.turnId,
        )
        .catch((error: unknown) => {
          void this.log({
            severity: "error",
            component: "runtime",
            event: "protocol.worker.turn.terminal.failed",
            projectId: input.projectId,
            ownerId: input.agent.id,
            turnId: input.turnId,
            detail: protocolErrorMessage(error),
          });
        });
      if (activeTurn?.turnId === input.turnId) {
        activeTurn.terminalCompletion = completion;
      }
      return;
    }
    this.applyTurnSnapshot(input.projectId, input.agent.id, turn, false);
    if (input.status === "failed" && input.error) {
      this.setOwnerError(input.agent.id, input.error, {
        clearActiveTurnId: true,
      });
    }
  }

  private createOwnerCreationControllerHost(): OwnerCreationControllerHost {
    return {
      runtimeKind: this.runtimeKind,
      getProject: (projectId) =>
        findProjectById(this.state.projects, projectId),
      getPersistedProject: (projectId) => {
        const project = this.persistedState.projects.find(
          (entry) => entry.id === projectId,
        );
        return project
          ? {
              repoRoot: project.repoRoot,
              gitCommonDir: project.gitCommonDir,
              defaultBranch: project.defaultBranch,
              retainedWorktrees: project.retainedWorktrees,
            }
          : undefined;
      },
      findPersistedOwnerByCreateId: (projectId, clientCreateOwnerId) => {
        const project = this.persistedState.projects.find(
          (entry) => entry.id === projectId,
        );
        const owner = project?.owners.find(
          (entry) => entry.clientCreateOwnerId === clientCreateOwnerId,
        );
        return owner
          ? {
              id: owner.id,
              clientCreateOwnerId: owner.clientCreateOwnerId,
              presetId: owner.presetId,
              name: owner.name,
              prompt: owner.prompt,
              modelAutoCompactTokenLimit: owner.modelAutoCompactTokenLimit,
              worktreePath: owner.worktreePath,
              worktreeOrigin: owner.worktreeOrigin,
              sourceBaselineHead: owner.sourceBaselineHead,
            }
          : undefined;
      },
      resolveCreateOwnerSettings: (model, effort) =>
        resolveCreateOwnerSettings(
          this.state.runtime.modelCatalog,
          model,
          effort,
        ),
      resolveOwnerEffort: (owner) =>
        resolveOwnerEffort(this.state.runtime.modelCatalog, owner),
      assertProjectLifecycleAllowsMutation: (projectId) =>
        this.assertProjectLifecycleAllowsMutation(projectId),
      acquireProjectSourceMutation: (projectId) =>
        this.projectSourceMutationOrdering.acquire(projectId),
      beginProjectOperation: (projectId) =>
        this.beginProjectOperation(projectId),
      finishProjectOperation: (operation) =>
        this.finishProjectOperation(operation),
      acquireAppServer: async () => {
        const appServer = await this.ensureAppServer();
        return {
          writeWorktreeTrust: async (worktreePath) => {
            await appServer.request("config/value/write", {
              keyPath: 'projects."' + worktreePath + '".trust_level',
              value: "trusted",
              mergeStrategy: "upsert",
            });
          },
          readWorktreeTrustLevel: async (worktreePath) => {
            const trustRead = await appServer.request("config/read", {
              includeLayers: true,
              cwd: worktreePath,
            });
            const trustProjects = getConfigProjects(trustRead);
            const trustEntry = getRecord(trustProjects?.[worktreePath]);
            return getString(trustEntry?.trust_level);
          },
          startThread: async (input) =>
            parseStartedThreadResponse(
              await appServer.request("thread/start", input),
            ),
          unsubscribeThread: async (threadId) => {
            await appServer.request("thread/unsubscribe", { threadId });
          },
        };
      },
      createOwnerMcpBinding: (projectId, ownerId) => {
        const lease = this.mcpBridgeController.createBindingLease({
          projectId,
          ownerId,
          agentId: ownerId,
          kind: "owner",
        });
        return lease
          ? {
              config: lease.config,
              register: (threadId) => lease.handle.register(threadId),
              discard: () => lease.handle.discard(),
            }
          : undefined;
      },
      createProtocolSession: (model) => this.createProtocolSession(model),
      discardProtocolSession: (ref) => this.discardProtocolSession(ref),
      persistCreatedOwner: ({ projectId, owner, adoptedWorktreePath }) =>
        this.persistStateUpdate((state) => ({
          ...state,
          activeProjectId: projectId,
          projects: state.projects.map((entry) =>
            entry.id === projectId
              ? {
                  ...entry,
                  owners: [...entry.owners, owner],
                  retainedWorktrees: adoptedWorktreePath
                    ? (entry.retainedWorktrees ?? []).filter(
                        (worktree) =>
                          worktree.worktreePath !== adoptedWorktreePath,
                      )
                    : entry.retainedWorktrees,
                }
              : entry,
          ),
        })),
      publishCreatedOwner: ({
        projectId,
        baseProject,
        owner,
        adoptedWorktreePath,
      }) => {
        const conversationId = owner.id + "-conversation";
        const { runtimeError: _runtimeError, ...ownerAgent } = createOwnerAgent(
          owner,
          conversationId,
        );
        const conversation = createOwnerConversation(
          conversationId,
          owner.name,
          owner.id,
        );
        const nextProject = upsertConversation(
          {
            ...baseProject,
            agents: [...baseProject.agents, ownerAgent],
            conversations: [...baseProject.conversations, conversation],
            retainedWorktrees: adoptedWorktreePath
              ? (baseProject.retainedWorktrees ?? []).filter(
                  (worktree) => worktree.worktreePath !== adoptedWorktreePath,
                )
              : baseProject.retainedWorktrees,
          },
          conversation,
        );

        this.state = {
          ...this.state,
          projects: updateProject(
            this.state.projects,
            projectId,
            () => nextProject,
          ),
          activeProjectId: projectId,
          revision: this.nextRevision(),
        };
        this.emit({
          revision: this.state.revision,
          type: "project.upserted",
          project: nextProject,
        });
        return { project: nextProject, owner: ownerAgent };
      },
      applyOwnerThreadSnapshot: (projectId, ownerId, thread) =>
        this.applyThreadSnapshot(projectId, ownerId, thread, false),
      refreshProjectGitStatus: (projectId) =>
        this.refreshProjectGitStatus(projectId),
      createDeferredPromise: <T>() => createDeferredPromise<T>(),
      log: (record) => this.log(record),
    };
  }

  private createOwnerDeletionControllerHost(): OwnerDeletionControllerHost {
    return {
      getOwnerSnapshot: (ownerId) => {
        const project = findProjectByOwnerId(this.state.projects, ownerId);
        const owner = project?.agents.find((agent) => agent.id === ownerId);
        return project && owner ? { project, owner } : undefined;
      },
      getOwnerDeletionSnapshot: (ownerId) => {
        const project = findProjectByOwnerId(this.state.projects, ownerId);
        if (project && this.protocolRuntimeKind(project.id, ownerId)) {
          throw new Error(
            "Protocol Owner/Worker deletion is unsupported in this MVP slice",
          );
        }
        const owner = project?.agents.find((agent) => agent.id === ownerId);
        const persistedProject = this.persistedState.projects.find(
          (entry) => entry.id === project?.id,
        );
        const persistedOwner = persistedProject?.owners.find(
          (entry) => entry.id === ownerId,
        );
        if (!project || !owner || !persistedProject || !persistedOwner) {
          return undefined;
        }

        return {
          projectId: project.id,
          persistedOwner: {
            threadId: persistedOwner.threadId,
            worktreePath: persistedOwner.worktreePath,
            worktreeOrigin: persistedOwner.worktreeOrigin,
          },
          repoRoot: persistedProject.repoRoot,
          gitCommonDir: persistedProject.gitCommonDir,
          childWorkers: (persistedProject.workers ?? [])
            .filter((worker) => worker.ownerId === ownerId)
            .map((worker) => ({
              id: worker.id,
              ownerId: worker.ownerId,
              threadId: worker.threadId,
            })),
          retainedWorktree: createRetainedWorktree(
            persistedOwner,
            persistedProject,
          ),
        };
      },
      getProject: (projectId) =>
        findProjectById(this.state.projects, projectId),
      getOwnerDeletion: (clientDeleteOwnerId) =>
        this.persistedState.ownerDeletions?.find(
          (entry) => entry.clientDeleteOwnerId === clientDeleteOwnerId,
        ),
      getProjectGitRoots: (projectId) => {
        const project = this.persistedState.projects.find(
          (entry) => entry.id === projectId,
        );
        return project
          ? { repoRoot: project.repoRoot, gitCommonDir: project.gitCommonDir }
          : undefined;
      },
      assertProjectLifecycleAllowsMutation: (projectId) =>
        this.assertProjectLifecycleAllowsMutation(projectId),
      hasPendingActionForOwnerTree: (ownerId) =>
        Boolean(this.findPendingActionForOwnerTree(ownerId)),
      hasPendingCompactionForOwner: (ownerId) =>
        this.compactionController.hasPendingForOwner(ownerId),
      assertOwnerMutationAvailable: (ownerId) =>
        this.assertOwnerMutationAvailable(ownerId),
      beginProjectOperation: (projectId) =>
        this.beginProjectOperation(projectId),
      finishProjectOperation: (operation) =>
        this.finishProjectOperation(operation),
      createDeferredPromise: <T>() => createDeferredPromise<T>(),
      acquireAppServer: async (): Promise<OwnerDeletionAppServerLease> => {
        const appServer = await this.ensureAppServer();
        return {
          deleteThread: async (threadId) => {
            await appServer.request("thread/delete", { threadId });
          },
        };
      },
      discardOwnerBindings: (projectId, ownerId) =>
        this.mcpBridgeController.discardOwnerBindings(projectId, ownerId),
      discardWorkerBindings: (projectId, workerId) =>
        this.mcpBridgeController.discardWorkerBindings(projectId, workerId),
      readGitCheckoutStatus: (path) => readGitCheckoutStatus(path),
      inspectManagedWorktree: (input) =>
        inspectManagedWorktree(
          input.repoRoot,
          input.gitCommonDir,
          input.worktreePath,
          true,
        ),
      removeManagedWorktree: (input) =>
        removeManagedWorktree(
          input.repoRoot,
          input.gitCommonDir,
          input.worktreePath,
          input.force,
          true,
        ),
      persistOwnerDetach: ({
        projectId,
        ownerId,
        ownerWorktreePath,
        retainedWorktree,
        deletion,
      }) =>
        this.persistDetachedOwner(
          projectId,
          ownerId,
          ownerWorktreePath,
          retainedWorktree,
          deletion,
        ),
      removeOwnerTemporaryDocuments: (projectId, ownerId) =>
        this.temporaryDocumentStore.removeOwnerRoot(projectId, ownerId),
      publishOwnerDetach: ({ projectId, ownerId, retainedWorktree }) =>
        this.updateStateAfterOwnerDetach(projectId, ownerId, retainedWorktree),
      removeWorkerRecordsForOwner: (projectId, ownerId) =>
        this.removeWorkerRecordsForOwner(projectId, ownerId),
      persistOwnerWorktreeRemoved: ({
        projectId,
        clientDeleteOwnerId,
        worktreePath,
      }) =>
        this.persistStateUpdate((state) => ({
          ...state,
          projects: state.projects.map((entry) =>
            entry.id === projectId
              ? {
                  ...entry,
                  retainedWorktrees: (entry.retainedWorktrees ?? []).map(
                    (worktree) =>
                      worktree.worktreePath === worktreePath
                        ? { ...worktree, removed: true }
                        : worktree,
                  ),
                }
              : entry,
          ),
          ownerDeletions: (state.ownerDeletions ?? []).map((entry) =>
            entry.clientDeleteOwnerId === clientDeleteOwnerId
              ? {
                  ...entry,
                  worktree: { ...entry.worktree, removed: true },
                  worktreeRemoved: true,
                  status: "completed" as const,
                  error: undefined,
                }
              : entry,
          ),
        })),
      publishOwnerWorktreeRemoved: (projectId, worktreePath) =>
        this.updateRetainedWorktreeState(projectId, worktreePath, true),
      persistOwnerDeletionCleanupFailure: ({ clientDeleteOwnerId, message }) =>
        this.persistStateUpdate((state) => ({
          ...state,
          ownerDeletions: (state.ownerDeletions ?? []).map((entry) =>
            entry.clientDeleteOwnerId === clientDeleteOwnerId
              ? { ...entry, status: "cleanup-failed" as const, error: message }
              : entry,
          ),
        })),
      refreshProjectGitStatus: async (projectId) => {
        await this.refreshProjectGitStatus(projectId);
      },
      log: (record) => this.log(record),
    };
  }

  private createOwnerRecoveryControllerHost(): OwnerRecoveryControllerHost {
    return {
      isProjectLoaded: (projectId) =>
        Boolean(findProjectById(this.state.projects, projectId)),
      isShuttingDown: () => this.shuttingDown,
      isAppServerFailed: () => this.appServerFailed,
      acquireAppServer: async (): Promise<OwnerRecoveryAppServerLease> => {
        const transport = await this.ensureAppServer();
        return {
          resumeThread: (input) => transport.request("thread/resume", input),
          isCurrent: () => this.appServer === transport,
        };
      },
      resumeProtocolSession: (ref, model) =>
        this.resumeProtocolSession(ref, model),
      isProtocolSessionCurrent: (ref) => this.isProtocolSessionCurrent(ref),
      createOwnerMcpBinding: (projectId, ownerId) => {
        const lease = this.mcpBridgeController.createBindingLease({
          projectId,
          ownerId,
          agentId: ownerId,
          kind: "owner",
        });
        return lease
          ? {
              config: lease.config,
              register: (threadId) => lease.handle.register(threadId),
            }
          : undefined;
      },
      discardOwnerBindings: (projectId, ownerId) =>
        this.mcpBridgeController.discardOwnerBindings(projectId, ownerId),
      applyOwnerThreadSnapshot: (projectId, ownerId, thread) =>
        this.applyThreadSnapshot(projectId, ownerId, thread, false),
      hasPersistedOwnerRecoveryError: (projectId, ownerId) =>
        this.persistedState.projects
          .find((project) => project.id === projectId)
          ?.owners.some(
            (owner) =>
              owner.id === ownerId && owner.recoveryError !== undefined,
          ) ?? false,
      persistRecoveredOwner: ({ projectId, ownerId, developerContext }) =>
        this.persistStateUpdate((state) => ({
          ...state,
          projects: state.projects.map((project) =>
            project.id === projectId
              ? {
                  ...project,
                  owners: project.owners.map((owner) =>
                    owner.id === ownerId
                      ? {
                          ...owner,
                          ...(developerContext === undefined
                            ? {}
                            : { developerContext }),
                          recoveryError: undefined,
                        }
                      : owner,
                  ),
                }
              : project,
          ),
        })),
      publishRecoveredOwner: ({
        projectId,
        ownerId,
        branch,
        worktreePath,
        threadId,
      }) => {
        const nextProjects = updateProject(
          this.state.projects,
          projectId,
          (project) => {
            const currentOwner = project.agents.find(
              (agent) => agent.id === ownerId,
            );
            const nextProject = {
              ...project,
              agents: project.agents.map((agent) =>
                agent.id === ownerId
                  ? {
                      ...agent,
                      branch,
                      worktreePath,
                      threadId,
                      ...(this.protocolRuntimeKind(projectId, ownerId)
                        ? {
                            status: "Idle" as const,
                            activeTurnId: undefined,
                            activeTurnStartedAt: undefined,
                            runtimeError: undefined,
                          }
                        : {}),
                    }
                  : agent,
              ),
            };
            return currentOwner?.threadId !== threadId &&
              !this.protocolRuntimeKind(projectId, ownerId)
              ? this.clearProjectTokenUsage(
                  nextProject,
                  currentOwner?.conversationId ?? "",
                )
              : nextProject;
          },
        );
        this.state = {
          ...this.state,
          projects: nextProjects,
          revision: this.nextRevision(),
        };
        this.emitProject(projectId);
        this.ownerRevertRecoveryRequired.delete(threadId);
      },
      persistOwnerRecoveryFailure: (projectId, ownerId, message) =>
        this.persistStateUpdate((state) => ({
          ...state,
          projects: state.projects.map((project) =>
            project.id !== projectId
              ? project
              : {
                  ...project,
                  owners: project.owners.map((owner) =>
                    owner.id === ownerId
                      ? { ...owner, recoveryError: message }
                      : owner,
                  ),
                },
          ),
        })),
      publishOwnerRecoveryFailure: (projectId, ownerId, message) => {
        const nextProjects = updateProject(
          this.state.projects,
          projectId,
          (project) => ({
            ...project,
            agents: project.agents.map((agent) =>
              agent.id === ownerId
                ? {
                    ...agent,
                    status: "Recovery failed",
                    runtimeError: message,
                    activeTurnId: undefined,
                    activeTurnStartedAt: undefined,
                  }
                : agent,
            ),
          }),
        );
        this.state = {
          ...this.state,
          projects: nextProjects,
          revision: this.nextRevision(),
        };
        this.emitProject(projectId);
      },
      dispatchNextQueuedMessage: (projectId, ownerId, options) => {
        const target: MessageDispatchTarget = {
          kind: "agent",
          projectId,
          agentId: ownerId,
        };
        if (this.bootstrappingPersistedProjects) {
          const key = projectId + "\u0000" + ownerId;
          const recoveredPauseSources =
            this.deferredOwnerRecoveryDispatches.get(key)
              ?.recoveredPauseSources ?? new Set();
          if (options.recoveredPauseSource) {
            recoveredPauseSources.add(options.recoveredPauseSource);
          }
          this.deferredOwnerRecoveryDispatches.set(key, {
            target,
            recoveredPauseSources,
            isCurrent: options.isCurrent,
          });
          return;
        }
        this.registerRecoveredOwnerQueue(
          target,
          options.recoveredPauseSource ? [options.recoveredPauseSource] : [],
          options.isCurrent,
        );
      },
      clearRuntimeRecoveryIfFailed: () => {
        if (this.state.runtime.status === "recovery-failed") {
          this.setRuntime(
            createReadyRuntime(
              "Coordinator ready",
              this.state.runtime.modelCatalog,
            ),
          );
        }
      },
      formatAppServerError,
    };
  }

  private recoveredOwnerQueueKey(target: MessageDispatchTarget): string {
    if (target.kind !== "agent") {
      throw new Error("Owner queue recovery requires an Agent target");
    }
    return target.projectId + "\u0000" + target.agentId;
  }

  private registerRecoveredOwnerQueue(
    target: MessageDispatchTarget,
    recoveredPauseSources: Iterable<"recovered-interrupted" | "turn-failure">,
    isCurrent: () => boolean,
  ): void {
    if (!isCurrent() || this.shuttingDown) {
      return;
    }
    const key = this.recoveredOwnerQueueKey(target);
    this.recoveredOwnerQueueStates.set(key, { isCurrent });
    for (const source of recoveredPauseSources) {
      this.messageDispatchController.pauseTarget(target, source);
    }
    if (
      this.messageDispatchController.hasWorkerMessageForTarget(target) &&
      this.wakeRecoveredOwnerQueueForWorkerNotice(target)
    ) {
      void this.messageDispatchController.maybeDispatchNextQueuedMessage(
        target,
      );
    }
  }

  private wakeRecoveredOwnerQueueForWorkerNotice(
    target: MessageDispatchTarget,
  ): boolean {
    if (target.kind !== "agent") {
      return false;
    }
    const recovery = this.recoveredOwnerQueueStates.get(
      this.recoveredOwnerQueueKey(target),
    );
    if (!recovery || !recovery.isCurrent() || this.shuttingDown) {
      return false;
    }
    if (!this.messageDispatchController.hasWorkerMessageForTarget(target)) {
      return false;
    }
    this.messageDispatchController.resumeTarget(target, "recovery");
    return true;
  }

  private createAgentInterruptControllerHost(): AgentInterruptControllerHost {
    return {
      acquireAppServer: async (): Promise<AgentInterruptAppServerLease> => {
        const transport = await this.ensureAppServer();
        return {
          interruptTurn: async ({ threadId, turnId }) => {
            await transport.request("turn/interrupt", { threadId, turnId });
          },
        };
      },
      getTarget: (agentId) => {
        const project = findProjectByOwnerId(this.state.projects, agentId);
        const agent = project?.agents.find((entry) => entry.id === agentId);
        if (project && agent && this.protocolRuntimeKind(project.id, agentId)) {
          throw new Error(
            "Protocol interrupt is unsupported in this MVP slice",
          );
        }
        return project && agent
          ? {
              projectId: project.id,
              threadId: agent.threadId,
              activeTurnId: agent.activeTurnId,
              status: agent.status,
            }
          : undefined;
      },
      markInterrupting: (agentId) =>
        this.updateOwnerStatus(agentId, "Interrupting"),
      refreshProjectGitStatus: async (projectId) => {
        await this.refreshProjectGitStatus(projectId);
      },
      restoreInterruptedStatus: (agentId, previousStatus) =>
        this.restoreInterruptedAgentStatus(agentId, previousStatus),
      projectInterruptFailure: (agentId, visibleMessage) => {
        this.setOwnerError(agentId, visibleMessage, {
          clearActiveTurnId: false,
        });
        this.setRuntime(
          createRuntimeError("Owner interrupt failed", visibleMessage),
        );
      },
      log: (record) => this.log(record),
    };
  }

  private createOwnerModelControllerHost(): OwnerModelControllerHost {
    return {
      getOwnerSnapshot: (ownerId) => {
        const project = findProjectByOwnerId(this.state.projects, ownerId);
        const owner = project?.agents.find((agent) => agent.id === ownerId);
        if (project && owner && this.protocolRuntimeKind(project.id, ownerId)) {
          throw new Error(
            "Protocol model changes are unsupported in this MVP slice",
          );
        }
        return project && owner ? { project, owner } : undefined;
      },
      getPersistedOwner: (ownerId) => {
        const persisted = this.findPersistedOwnerById(ownerId);
        return persisted
          ? {
              projectId: persisted.project.id,
              owner: {
                model: persisted.owner.model,
                effort: persisted.owner.effort,
                modelChangeId: persisted.owner.modelChangeId,
              },
            }
          : undefined;
      },
      resolveOwnerEffort: (owner) =>
        resolveOwnerEffort(this.state.runtime.modelCatalog, owner),
      resolveUpdatedOwnerSettings: (owner, model, effort) =>
        resolveUpdatedOwnerSettings(
          this.state.runtime.modelCatalog,
          owner,
          model,
          effort,
        ),
      assertProjectLifecycleAllowsMutation: (projectId) =>
        this.assertProjectLifecycleAllowsMutation(projectId),
      hasPendingCompaction: (ownerId) =>
        this.compactionController.hasPendingForOwner(ownerId),
      hasPendingAction: (ownerId) =>
        Boolean(this.findPendingActionForOwner(ownerId)),
      assertOwnerMutationAvailable: (ownerId) =>
        this.assertOwnerMutationAvailable(ownerId),
      createDeferredPromise: <T>() => createDeferredPromise<T>(),
      beginProjectOperation: (projectId) =>
        this.beginProjectOperation(projectId),
      finishProjectOperation: (operation) =>
        this.finishProjectOperation(operation),
      persistOwnerModelUpdate: ({
        projectId,
        ownerId,
        model,
        effort,
        modelChangeId,
      }) =>
        this.persistStateUpdate((state) => ({
          ...state,
          projects: state.projects.map((entry) =>
            entry.id === projectId
              ? {
                  ...entry,
                  owners: entry.owners.map((persistedOwner) =>
                    persistedOwner.id === ownerId
                      ? { ...persistedOwner, model, effort, modelChangeId }
                      : persistedOwner,
                  ),
                }
              : entry,
          ),
        })),
      publishOwnerModelUpdate: ({ projectId, ownerId, model, effort }) => {
        const nextProjects = updateProject(
          this.state.projects,
          projectId,
          (entry) => ({
            ...entry,
            agents: entry.agents.map((agent) =>
              agent.id === ownerId ? { ...agent, model, effort } : agent,
            ),
          }),
        );
        const project = findProjectById(nextProjects, projectId);
        const owner = project?.agents.find((agent) => agent.id === ownerId);
        if (!project || !owner) {
          throw new Error("Owner model could not be updated");
        }

        this.state = {
          ...this.state,
          projects: nextProjects,
          revision: this.nextRevision(),
        };
        this.emit({
          revision: this.state.revision,
          type: "project.upserted",
          project,
        });
        return { project, owner };
      },
      log: (record) => this.log(record),
    };
  }

  private createMcpBridgeControllerHost(): McpBridgeControllerHost {
    const memoryOperations = (projectId: string) =>
      this.projectGitMemoryController.getMemoryOperations(projectId);
    const withSourceMutation = async <T>(
      projectId: string,
      operation: () => Promise<T>,
    ): Promise<T> => {
      const release =
        await this.projectSourceMutationOrdering.acquire(projectId);
      try {
        return await operation();
      } finally {
        release();
      }
    };
    return {
      getProject: (projectId) =>
        findProjectById(this.state.projects, projectId),
      sameFilesystemRoot,
      readThread: async (threadId) => {
        const protocolOwner = this.state.projects
          .flatMap((project) =>
            project.agents.map((agent) => ({ project, agent })),
          )
          .find(
            ({ project, agent }) =>
              agent.threadId === threadId &&
              this.protocolRuntimeKind(project.id, agent.id),
          );
        if (protocolOwner) {
          throw new Error(
            "Protocol thread history is unsupported in this MVP slice",
          );
        }
        const appServer = await this.ensureAppServer();
        return appServer.request("thread/read", {
          threadId,
          includeTurns: true,
        });
      },
      takeQueuedWorkerMessages: (projectId, ownerId, workerId) =>
        this.messageDispatchController.takeQueuedWorkerMessages(
          { kind: "agent", projectId, agentId: ownerId },
          workerId,
        ),
      listQueuedOwnerMessages: (projectId, ownerId) =>
        this.messageDispatchController.queuedMessagesForTarget({
          kind: "agent",
          projectId,
          agentId: ownerId,
        }),
      steerQueuedOwnerMessages: (projectId, ownerId, author) =>
        this.steerQueuedMessages("agent", ownerId, projectId, author),
      now: this.now,
      memory: {
        list: (projectId) => memoryOperations(projectId).list(),
        commit: (projectId) =>
          withSourceMutation(projectId, () =>
            this.projectGitMemoryController.commitMemory(projectId),
          ),
      },
      todo: {
        execute: (input) => this.ownerTodoStore.execute(input),
      },
      documents: {
        execute: async (input) => {
          const path = input.body.path;
          let result: DocumentOperationResult;
          if (
            input.body.mode === "read" &&
            typeof path === "string" &&
            path.startsWith("artifact://")
          ) {
            try {
              const artifact = await this.readArtifact(
                input.projectId,
                input.ownerId,
                path.slice("artifact://".length),
              );
              result = {
                status: "succeeded",
                operation: "document",
                mode: "read",
                path: "artifact://" + artifact.reference,
                content: artifact.markdown,
                totalBytes: artifact.metadata.byteSize,
              };
            } catch (error) {
              result = {
                status: "failed",
                operation: "document",
                mode: "read",
                path,
                message:
                  error instanceof Error
                    ? error.message
                    : "Artifact could not be read",
              };
            }
          } else {
            const memoryPath =
              typeof path === "string" && path.startsWith("memory://")
                ? projectMemoryDocumentPath(path)
                : undefined;
            const documentBody =
              memoryPath !== undefined
                ? { ...input.body, path: memoryPath }
                : input.body;
            if (
              input.body.mode === "search" ||
              (typeof path === "string" && path.startsWith("owner://"))
            ) {
              result = await this.ownerFileStore.executeDocument(input);
            } else {
              result = await this.projectGitMemoryController.executeDocument(
                input.projectId,
                documentBody,
                input.stage,
              );
            }
          }
          return input.body.mode === "read" &&
            input.body.lineNumbers === true &&
            result.status === "succeeded" &&
            result.mode === "read" &&
            typeof result.content === "string"
            ? {
                ...result,
                content: formatDocumentContentWithLineNumbers(
                  result.content,
                  result.startLine ?? 1,
                ),
              }
            : result;
        },
        create: (input) => {
          const path = input.body.path;
          if (typeof path === "string" && path.startsWith("owner://")) {
            return this.ownerFileStore.createDocument(input);
          }
          return this.projectGitMemoryController.createDocument(
            input.projectId,
            typeof path === "string" ? projectMemoryDocumentPath(path) : path,
            input.body.content,
          );
        },
      },
      createWorker: (projectId, ownerId, request, context) =>
        this.createWorker(projectId, ownerId, request, context),
      listWorkerPresets: () => this.workerPresetCatalog.list(),
      sendWorkerMessage: (workerId, request, context) =>
        this.sendWorkerMessage(workerId, request, context),
      interruptWorker: (projectId, workerId, context) =>
        this.workerController.interruptWorker(projectId, workerId, context),
      closeWorker: (projectId, workerId, request, context) =>
        this.workerController.closeWorker(
          projectId,
          workerId,
          request,
          context,
        ),
      notifyOwnerFromWorker: (projectId, workerId, message) =>
        this.workerController.notifyOwnerFromWorker(
          projectId,
          workerId,
          message,
        ),
      submitArtifact: (projectId, ownerId, workerId, workerName, path) =>
        this.workerController.enqueueWorkerOperation(workerId, () => {
          if (this.workerController.hasPendingClose(workerId)) {
            throw new Error("Worker is closing");
          }
          return this.submitArtifact(
            projectId,
            ownerId,
            workerId,
            workerName,
            path,
          );
        }),
      listArtifacts: (projectId, ownerId, workerName, archived) =>
        this.listArtifacts(projectId, ownerId, workerName, archived),
      missingArchivedArtifactReferences: (projectId, ownerId, metadata) =>
        this.artifactService.missingArchivedArtifactReferences(
          projectId,
          ownerId,
          metadata,
        ),
      assertProjectLifecycleAllowsMcp: (projectId, activeTurnId) =>
        this.assertProjectLifecycleAllowsMcp(projectId, activeTurnId),
      beginProjectOperation: (projectId) =>
        this.beginProjectOperation(projectId),
      finishProjectOperation: (operation) =>
        this.finishProjectOperation(operation),
      log: (record) => this.log(record),
    };
  }

  private createAppServerRouterHost(): AppServerRouterHost {
    const ownerContext = (context: ThreadContext): AppServerOwnerContext => {
      return {
        projectId: context.project.id,
        ownerId: context.owner.id,
        ownerKind: context.owner.kind,
        ownerName: context.owner.name,
        conversationId: context.conversation.id,
        threadId: context.owner.threadId,
        activeTurnId: context.owner.activeTurnId,
        parentOwnerId: context.owner.parentOwnerId,
        status: context.owner.status,
      };
    };

    const reportRequestError = (
      kind: "request" | "notification",
      visibleMessage: string,
    ): void => {
      if (
        kind === "request" &&
        visibleMessage.startsWith("Unsupported app-server request: ")
      ) {
        this.setRuntime(
          createRuntimeError(
            "Unsupported app-server request",
            visibleMessage.slice("Unsupported app-server request: ".length),
          ),
        );
        return;
      }
      if (
        kind === "request" &&
        visibleMessage.startsWith("Unmatched app-server request: ")
      ) {
        this.setRuntime(
          createRuntimeError(
            "Unmatched app-server request",
            visibleMessage.slice("Unmatched app-server request: ".length),
          ),
        );
        return;
      }
      if (kind === "request" && visibleMessage === "Request id is missing") {
        this.setRuntime(
          createRuntimeError(
            "Malformed app-server request",
            "Request id is missing",
          ),
        );
        return;
      }
      this.setRuntime(
        createRuntimeError(
          kind === "request"
            ? "App Server request handling failed"
            : "App Server notification handling failed",
          visibleMessage,
        ),
      );
    };

    return {
      now: this.now,
      isAcceptingAppServerEvents: () =>
        !this.shuttingDown && !this.appServerFailed,
      captureIncomingRequestRejector: () => {
        const appServer = this.appServer;
        return appServer
          ? { reject: (id, error) => appServer.reject(id, error) }
          : undefined;
      },
      beginTransportFailure: (message, detail) => {
        if (this.shuttingDown || this.appServerFailed) {
          return undefined;
        }
        this.appServerFailed = true;
        const appServer = this.appServer;
        this.appServer = null;
        const safeMessage = formatAppServerError(message, "App Server failure");
        const safeDetail = formatAppServerError(detail, "App Server failure");
        const failureMessage = clipText(safeMessage + ": " + safeDetail);
        this.appServerFailureReason = failureMessage;
        return {
          failureMessage,
          runtimeMessage: safeMessage,
          runtimeDetail: safeDetail,
          stopCapturedTransport: () => appServer?.stop(),
        };
      },
      reportHandlerFailure: reportRequestError,
      setAppServerFailureRuntime: (message, detail) =>
        this.setRuntime(createRuntimeError(message, detail)),
      log: (record) => this.log(record),
      findOwnerContextByThreadId: (threadId) => {
        const context = findThreadContextByThreadId(
          this.state.projects,
          threadId,
        );
        return context ? ownerContext(context) : undefined;
      },
      findOwnerContextByActiveTurnId: (turnId) => {
        const context = findThreadContextByTurnId(this.state.projects, turnId);
        return context ? ownerContext(context) : undefined;
      },
      findOwnerContextByTimelineItemId: (itemId) => {
        const context = findThreadContextByItemId(this.state.projects, itemId);
        return context ? ownerContext(context) : undefined;
      },
      findOwnerTimelineItemById: (itemId) => {
        const context = findThreadContextByItemId(this.state.projects, itemId);
        return context?.conversation.timelineItems?.find(
          (item) => item.id === itemId,
        );
      },
      findSoleOwnerContext: () => {
        const context = findSoleThreadContext(this.state.projects);
        return context ? ownerContext(context) : undefined;
      },
      findTemporaryContextFromParams: (params) =>
        this.temporarySessionController.findContextFromParams(params),
      findTemporaryContextByThreadId: (threadId) =>
        this.temporarySessionController.findContextByThreadId(threadId),
      tokenUsage: {
        recordOwner: (context, sample) =>
          this.recordOwnerTokenUsage(context, sample),
        recordTemporary: (context, sample) =>
          this.recordTemporaryTokenUsage(context.session.id, sample),
        invalidateOwner: (context, turnId) =>
          this.invalidateOwnerTokenUsage(context, turnId),
        invalidateTemporary: (context, turnId) =>
          this.invalidateTemporaryTokenUsage(context.session.id, turnId),
      },
      pendingCompactionThreadIdForTurn: (turnId) =>
        this.compactionController.pendingThreadIdForTurn(turnId),
      pendingCompactionThreadIdForItem: (itemId) =>
        this.compactionController.pendingThreadIdForItem(itemId),
      actions: {
        recordOwnerAction: (context, action, requestId) => {
          const trackedAction =
            action.actionKind === "item/commandExecution/requestApproval"
              ? { ...action, automaticDecisionPending: true }
              : this.shouldAutoRespondMcpForm(action)
                ? { ...action, automaticDecisionPending: true }
                : action;
          this.pendingActionsByRequestId.set(String(requestId), {
            actionId: action.id,
            projectId: context.projectId,
            ownerId: context.ownerId,
            conversationId: context.conversationId,
            requestId,
            requestKind: action.actionKind,
          });
          this.pendingActionsByActionId.set(action.id, {
            actionId: action.id,
            projectId: context.projectId,
            ownerId: context.ownerId,
            conversationId: context.conversationId,
            requestId,
            requestKind: action.actionKind,
          });
          this.upsertConversationItem(
            context.projectId,
            context.conversationId,
            trackedAction,
          );
          return action.id;
        },
        resolveOwnerAction: (requestId) => {
          const pending = this.pendingActionsByRequestId.get(requestId);
          if (!pending) {
            return;
          }
          this.updateActionStatus(pending.actionId, "resolved");
          this.emit({
            revision: this.state.revision,
            type: "action.resolved",
            projectId: pending.projectId,
            conversationId: pending.conversationId,
            actionId: pending.actionId,
          });
          this.messageDispatchController.maybeDispatchQueuedMessagesForProject(
            pending.projectId,
            this.messageDispatchTargetsForProject(pending.projectId),
          );
        },
        recordTemporaryAction: (context, action, requestId) =>
          this.temporarySessionController.recordActionRequired(
            context,
            action.actionKind === "item/commandExecution/requestApproval"
              ? { ...action, automaticDecisionPending: true }
              : this.shouldAutoRespondMcpForm(action)
                ? { ...action, automaticDecisionPending: true }
                : action,
            requestId,
          ),
        maybeAutoRespond: (actionId, action, requestId, params) => {
          void this.maybeAutoRespondAction(actionId, action, requestId, params);
        },
        resolveTemporaryAction: (sessionId, requestId) => {
          this.temporarySessionController.resolveActionForRequest(
            sessionId,
            requestId,
          );
          void this.messageDispatchController.maybeDispatchNextQueuedMessage({
            kind: "temporary-session",
            sessionId,
          });
        },
      },
      owner: {
        revertedThread: (threadId) => {
          const pending = this.pendingOwnerRevertsByThreadId.get(threadId);
          pending?.deferred.resolve();
        },
        applyThreadSnapshot: (context, thread) =>
          this.applyThreadSnapshot(
            context.projectId,
            context.ownerId,
            thread,
            false,
          ),
        applyTurnSnapshot: (context, turn) =>
          this.applyTurnSnapshot(
            context.projectId,
            context.ownerId,
            turn,
            false,
          ),
        updateStatus: (ownerId, status) =>
          this.updateOwnerStatus(ownerId, status),
        getTerminalError: (ownerId) => this.terminalErrorByOwnerId.get(ownerId),
        setTerminalError: (ownerId, value) =>
          this.terminalErrorByOwnerId.set(ownerId, value),
        clearTerminalError: (ownerId) => {
          this.terminalErrorByOwnerId.delete(ownerId);
        },
        setError: (ownerId, message, options) =>
          this.setOwnerError(ownerId, message, options),
        upsertItem: (projectId, conversationId, item) =>
          this.upsertConversationItem(projectId, conversationId, item),
        appendItemText: (projectId, conversationId, itemId, delta, turnId) => {
          this.updateConversationItem(
            projectId,
            conversationId,
            itemId,
            (item) => {
              const appended =
                item.kind === "activity" && item.activityType === "mcpTool"
                  ? appendMcpActivityProgress(item, delta)
                  : appendText(item, delta);
              return appended.kind === "message" && turnId
                ? { ...appended, turnId }
                : appended;
            },
            delta,
            turnId,
          );
        },
        updateFileChange: (projectId, conversationId, itemId, changes) => {
          this.updateConversationItem(
            projectId,
            conversationId,
            itemId,
            (item) => updateFileChangeItem(item, changes),
          );
        },
        refreshGitStatus: async (projectId) => {
          await this.refreshProjectGitStatus(projectId);
        },
        resolveTurnWaiter: (ownerId, turnId) =>
          this.resolveOwnerTurnWaiter(ownerId, turnId),
      },
      worker: {
        applyThreadSnapshot: (context, thread) =>
          this.applyThreadSnapshot(
            context.projectId,
            context.ownerId,
            thread,
            false,
          ),
        applyTurnSnapshot: (context, turn) =>
          this.applyTurnSnapshot(
            context.projectId,
            context.ownerId,
            turn,
            false,
          ),
        handleTurnCompleted: (projectId, workerId, turn, turnId) =>
          this.workerController.handleWorkerTurnCompleted(
            projectId,
            workerId,
            turn,
            turnId,
          ),
        clearErrorOnNewTurnContent: (projectId, workerId, turnId) =>
          this.workerTerminalAttention.clearOnNewTurnContent(
            projectId,
            workerId,
            turnId,
          ),
        enqueueTurnOperation: (workerId, operation) =>
          this.workerController.enqueueWorkerOperation(workerId, operation),
        handleAppServerFailure: (message) =>
          this.workerController.handleAppServerFailure(message),
      },
      temporary: {
        applyThreadSnapshot: (sessionId, thread) => {
          this.temporarySessionController.applyThreadSnapshot(
            sessionId,
            thread,
            false,
          );
          const threadId = this.findTemporarySessionById(sessionId)?.threadId;
          if (threadId) {
            this.markTemporaryTokenUsageLastKnown(sessionId, threadId);
          }
        },
        applyTurnSnapshot: (sessionId, turn) =>
          this.temporarySessionController.applyTurnSnapshot(
            sessionId,
            turn,
            false,
          ),
        completeTurn: (sessionId, turn, turnId, matchesActiveTurn) =>
          this.temporarySessionController.completeTurn(
            sessionId,
            turn,
            turnId,
            matchesActiveTurn,
          ),
        applyThreadStatusChanged: (sessionId, params) =>
          this.temporarySessionController.applyThreadStatusChanged(
            sessionId,
            params,
          ),
        upsertItem: (sessionId, item) =>
          this.temporarySessionController.upsertTimelineItem(sessionId, item),
        appendItemText: (sessionId, itemId, delta) =>
          this.temporarySessionController.updateTimelineItem(
            sessionId,
            itemId,
            (item) =>
              item.kind === "activity" && item.activityType === "mcpTool"
                ? appendMcpActivityProgress(item, delta)
                : appendText(item, delta),
            delta,
          ),
        updateFileChange: (sessionId, itemId, changes) =>
          this.temporarySessionController.updateFileChange(sessionId, {
            itemId,
            changes,
          }),
        recordNotice: (sessionId, notice) =>
          this.temporarySessionController.recordNotice(sessionId, notice),
        failActiveSessions: (message) =>
          this.temporarySessionController.failActiveSessionsForAppServerFailure(
            message,
          ),
      },
      compaction: {
        hasPendingForOwnerThread: (ownerId, threadId) =>
          this.compactionController.hasPendingForOwnerThread(ownerId, threadId),
        bindTurn: (ownerId, threadId, turnId) =>
          this.compactionController.bindTurn(ownerId, threadId, turnId),
        isPendingOperationTurn: (ownerId, threadId, turnId) =>
          this.compactionController.isPendingOperationTurn(
            ownerId,
            threadId,
            turnId,
          ),
        observeTurn: (ownerId, threadId, turnId, status, error) =>
          this.compactionController.observeTurn(
            ownerId,
            threadId,
            turnId,
            status,
            error,
          ),
        observeItem: (ownerId, threadId, turnId, itemId, completed) =>
          this.compactionController.observeItem(
            ownerId,
            threadId,
            turnId,
            itemId,
            completed,
          ),
        resolveProviderMarker: (projectId, ownerId, threadId, itemId) =>
          this.compactionController.resolveProviderMarker(
            projectId,
            ownerId,
            threadId,
            itemId,
          ),
        rejectAllPending: (message) =>
          this.compactionController.rejectAllPending(message, "error"),
      },
      automaticCompaction: {
        begin: (identity) => this.beginAutomaticCompaction(identity),
        complete: (identity) => this.completeAutomaticCompaction(identity),
        completeTurn: (identity) =>
          this.completeAutomaticCompactionTurn(identity),
      },
      queue: {
        finalizeAcceptedAgentMessages: (projectId, agentId) =>
          this.messageDispatchController.finalizePendingAcceptedMessagesForTarget(
            { kind: "agent", projectId, agentId },
          ),
        pauseAgentTarget: (projectId, agentId, source) =>
          this.messageDispatchController.pauseTarget(
            {
              kind: "agent",
              projectId,
              agentId,
            },
            source,
          ),
        dispatchProjectMessages: (projectId) =>
          this.messageDispatchController.maybeDispatchQueuedMessagesForProject(
            projectId,
            this.messageDispatchTargetsForProject(projectId),
          ),
      },
      settleWorkgroupTurn: (projectId, ownerId, agentId, turnId) =>
        this.emitWorkgroupTurnSettled(projectId, ownerId, agentId, turnId),
      beginProjectOperation: (projectId) =>
        this.beginProjectOperation(projectId),
      finishProjectOperation: (operation) =>
        this.finishProjectOperation(operation),
      rejectPendingProjectCloses: (message) => {
        this.rejectPendingProjectCloses(message);
      },
      rejectPendingOwnerTurns: (message) => {
        this.rejectPendingOwnerTurns(message);
      },
    };
  }

  private createCompactionControllerHost(): CompactionControllerHost {
    const visibleCompactionError = (error: unknown): string =>
      formatAppServerErrorInfo(
        getAppServerErrorInfo(error, "Unexpected app-server failure"),
      );

    return {
      getOwnerSnapshot: (ownerId) => {
        const project = findProjectByOwnerId(this.state.projects, ownerId);
        const owner = project?.agents.find((agent) => agent.id === ownerId);
        if (!project || !owner) {
          return undefined;
        }
        return {
          projectId: project.id,
          ownerId,
          kind: owner.kind,
          threadId: owner.threadId,
          status: owner.status,
          activeTurnId: owner.activeTurnId,
          runtimeError: owner.runtimeError,
        };
      },
      getTimelineTarget: (threadId) => {
        const context = findThreadContextByThreadId(
          this.state.projects,
          threadId,
        );
        return context
          ? {
              projectId: context.project.id,
              conversationId: context.conversation.id,
            }
          : undefined;
      },
      hasPendingActionForOwner: (ownerId) =>
        Boolean(this.findPendingActionForOwner(ownerId)),
      setCompactionPending: (ownerId, pending) => {
        const project = findProjectByOwnerId(this.state.projects, ownerId);
        if (!project) {
          return;
        }
        this.setCompactionPendingFlag(
          { kind: "agent", projectId: project.id, agentId: ownerId },
          pending,
        );
      },
      dispatchOwnerMessages: (ownerId) => {
        const project = findProjectByOwnerId(this.state.projects, ownerId);
        const owner = project?.agents.find((entry) => entry.id === ownerId);
        if (!project || !owner?.threadId) {
          return;
        }
        this.appServerRouter.afterOwnerThreadLifecycle(owner.threadId, () => {
          this.messageDispatchController.maybeDispatchQueuedMessagesForProject(
            project.id,
            [{ kind: "agent", projectId: project.id, agentId: ownerId }],
          );
        });
      },
      assertProjectLifecycleAllowsMutation: (projectId) =>
        this.assertProjectLifecycleAllowsMutation(projectId),
      assertOwnerMutationAvailable: (ownerId) => {
        const project = findProjectByOwnerId(this.state.projects, ownerId);
        const agent = project?.agents.find((entry) => entry.id === ownerId);
        if (
          agent?.kind === "worker" &&
          this.workerController.hasPendingClose(ownerId)
        ) {
          throw new Error("Worker is closing");
        }
        if (
          project &&
          this.automaticCompactionsByTarget.has(
            this.automaticCompactionTargetKey({
              kind: "agent",
              projectId: project.id,
              agentId: ownerId,
            }),
          )
        ) {
          throw new Error("Context compaction is already in progress");
        }
        this.assertOwnerThreadMutationAvailable(ownerId);
      },
      beginProjectOperation: (projectId) =>
        this.beginProjectOperation(projectId),
      finishProjectOperation: (handle) => this.finishProjectOperation(handle),
      startOwnerCompaction: async (projectId, threadId, armRequest) => {
        try {
          this.assertProjectLifecycleAllowsMutation(projectId);
          const appServer = await this.ensureAppServer();
          this.assertProjectLifecycleAllowsMutation(projectId);
          let compactRequest: Promise<unknown> | undefined;
          await this.appServerRouter.runOwnerThreadRequestBarrier(
            threadId,
            (preRequestTurnId) => {
              if (
                this.appServer !== appServer ||
                this.appServerFailed ||
                this.shuttingDown
              ) {
                throw new Error(this.appServerUnavailableMessage());
              }
              armRequest(preRequestTurnId);
              compactRequest = appServer.request("thread/compact/start", {
                threadId,
              });
            },
          );
          if (!compactRequest) {
            throw new Error("Context compaction request was not started");
          }
          await compactRequest;
        } catch (error) {
          throw new Error(visibleCompactionError(error));
        }
      },
      findPersistedCompaction: (clientCompactionId) =>
        this.findPersistedCompaction(clientCompactionId),
      listPersistedCompactionMarkers: (projectId) => {
        const project = this.persistedState.projects.find(
          (entry) => entry.id === projectId,
        );
        return project?.compactionMarkers ?? (project ? [] : undefined);
      },
      persistCompactionMarker: async (projectId, marker) => {
        try {
          await this.persistCompactionMarker(projectId, marker);
        } catch (error) {
          throw new Error(visibleCompactionError(error));
        }
      },
      restoreOwnerStatusAfterCompaction: (ownerId, turnId, previousStatus) =>
        this.restoreCompactionOwnerStatus(ownerId, turnId, previousStatus),
      setOwnerError: (ownerId, message) =>
        this.setOwnerError(ownerId, message, { clearActiveTurnId: true }),
      upsertCompactionActivity: (projectId, conversationId, marker) => {
        try {
          this.upsertConversationItem(
            projectId,
            conversationId,
            createCompactionActivity(marker),
          );
        } catch (error) {
          throw new Error(visibleCompactionError(error));
        }
      },
      createDeferredPromise: <T>() => createDeferredPromise<T>(),
      now: () => this.now(),
      log: (record) => this.log(record),
    };
  }

  private createWorkerControllerHost(): WorkerControllerHost {
    return {
      getProject: (projectId) =>
        findProjectById(this.state.projects, projectId),
      getWorkerSnapshot: (projectId, workerId) => {
        const project = findProjectById(this.state.projects, projectId);
        const owner = project?.agents.find((agent) => agent.id === workerId);
        const worker = project?.workers?.find((entry) => entry.id === workerId);
        if (!project || !owner || owner.kind !== "worker" || !worker) {
          return undefined;
        }
        return { project, owner, worker };
      },
      getPersistedWorkerByCreateId: (projectId, clientCreateWorkerId) =>
        this.persistedState.projects
          .find((project) => project.id === projectId)
          ?.workers?.find(
            (worker) => worker.clientCreateWorkerId === clientCreateWorkerId,
          ),
      getOwner: (projectId, ownerId) => {
        const project = findProjectById(this.state.projects, projectId);
        const owner = project?.agents.find((agent) => agent.id === ownerId);
        return owner?.kind === "owner" ? owner : undefined;
      },
      getWorkerPreset: (name) => this.workerPresetCatalog.get(name),
      createPendingWorkerPresetDraft: (input) =>
        this.workerPresetCatalog.createPendingDraft({
          id: input.id,
          fields: {
            name: input.name,
            model: input.model,
            effort: input.effort,
            prompt: input.systemPrompt,
            workspaceAccess: input.workspaceAccess,
            ...(input.modelContextWindow === undefined
              ? {}
              : { modelContextWindow: input.modelContextWindow }),
            ...(input.modelAutoCompactTokenLimit === undefined
              ? {}
              : {
                  modelAutoCompactTokenLimit: input.modelAutoCompactTokenLimit,
                }),
          },
          request: {
            task: input.task,
            message: input.message,
            modelChoice: input.modelChoice,
            effortChoice: input.effortChoice,
            systemPrompt: input.systemPrompt,
            workspaceAccess: input.workspaceAccess,
            ...(input.modelContextWindow === undefined
              ? {}
              : { modelContextWindow: input.modelContextWindow }),
            ...(input.modelAutoCompactTokenLimit === undefined
              ? {}
              : {
                  modelAutoCompactTokenLimit: input.modelAutoCompactTokenLimit,
                }),
          },
        }),
      resolveWorkerSettings: (owner, modelChoice, effortChoice) =>
        resolveWorkerCreationSettings(
          this.state.runtime.modelCatalog,
          owner,
          modelChoice,
          effortChoice,
        ),
      allocateWorkerName: (projectId, ownerId) => {
        const project = findProjectById(this.state.projects, projectId);
        if (!project) {
          throw new Error("Project not found");
        }
        const isTaken = (value: string): boolean => {
          const key = projectId + ":" + ownerId + ":" + workerNameKey(value);
          return (
            this.workerNameReservations.has(key) ||
            Boolean(
              project.workers?.some(
                (worker) =>
                  worker.ownerId === ownerId &&
                  workerNameKey(worker.name) === workerNameKey(value),
              ),
            )
          );
        };
        const name = chooseWorkerName(isTaken);
        const reservationKey =
          projectId + ":" + ownerId + ":" + workerNameKey(name);
        this.workerNameReservations.add(reservationKey);
        let released = false;
        return {
          name,
          release: () => {
            if (released) {
              return;
            }
            released = true;
            this.workerNameReservations.delete(reservationKey);
          },
        };
      },
      prepareWorkerArtifactStaging: (
        projectId,
        ownerId,
        workerId,
        workerName,
      ) =>
        this.prepareWorkerArtifactStaging(
          projectId,
          ownerId,
          workerId,
          workerName,
        ),
      removeWorkerArtifactStaging: (projectId, ownerId, workerId, workerName) =>
        this.removeWorkerArtifactStaging(
          projectId,
          ownerId,
          workerId,
          workerName,
        ),
      prepareWorkerTemporaryDocuments: (projectId, ownerId, workerId) =>
        this.temporaryDocumentStore.prepareWorkerDirectory(
          projectId,
          ownerId,
          workerId,
        ),
      removeWorkerTemporaryDocuments: (projectId, ownerId, workerId) =>
        this.temporaryDocumentStore.removeWorkerDirectory(
          projectId,
          ownerId,
          workerId,
        ),
      assertAcceptingRequests: () => this.assertRuntimeAcceptingRequests(),
      assertProjectLifecycleAllowsMutation: (projectId) =>
        this.assertProjectLifecycleAllowsMutation(projectId),
      isShuttingDown: () => this.shuttingDown,
      beginProjectOperation: (projectId) =>
        this.beginProjectOperation(projectId),
      finishProjectOperation: (operation) =>
        this.finishProjectOperation(operation),
      acquireWorkerCreationTransport: (projectId, ownerId, workerId) =>
        createWorkerCreationTransport(
          this.createWorkerTransportHost(),
          projectId,
          ownerId,
          workerId,
          this.protocolRuntimeKind(projectId, ownerId)
            ? "protocol"
            : "app-server",
        ),
      acquireWorkerRecoveryTransport: (projectId, ownerId, workerId, runtime) =>
        createWorkerRecoveryTransport(
          this.createWorkerTransportHost(),
          projectId,
          ownerId,
          workerId,
          runtime,
        ),
      dispatchWorkerUserMessage: (workerId, request, context) =>
        this.sendMessage(workerId, request, context),
      enqueueWorkerMessageToOwner: (input) =>
        this.enqueueWorkerMessageToOwner(input),
      interruptWorkerOperation: (workerId, context) =>
        this.agentInterruptController.interruptAgent(workerId, context),
      hasPendingActionForWorker: (workerId) =>
        Boolean(this.findPendingActionForOwner(workerId)),
      hasPendingCompactionForWorker: (workerId) =>
        this.compactionController.hasPendingForOwner(workerId),
      hasQueuedMessagesForWorker: (projectId, workerId) =>
        this.messageDispatchController.hasQueuedMessageForTarget({
          kind: "agent",
          projectId,
          agentId: workerId,
        }),
      waitForWorkerTurnTerminal: (projectId, workerId, turnId) =>
        this.waitForOwnerTurnTerminalForProject(
          projectId,
          workerId,
          turnId,
          new Promise<void>(() => undefined),
        ),
      acquireWorkerCloseTransport: (projectId, ownerId, workerId) =>
        this.acquireWorkerCloseTransport(projectId, ownerId, workerId),
      discardWorkerBindings: (projectId, workerId) =>
        this.mcpBridgeController.discardWorkerBindings(projectId, workerId),
      archiveWorkerArtifacts: (input) => this.archiveWorkerArtifacts(input),
      persistWorkerArchive: (projectId, archivedArtifacts) =>
        this.persistWorkerArchive(projectId, archivedArtifacts),
      commitWorkerClosed: (input) => this.commitWorkerClosed(input),
      persistCreatedWorker: (projectId, worker, initialMessage) =>
        this.persistStateUpdate((state) => {
          if (
            (state.queuedMessages ?? []).some(
              (entry) =>
                entry.clientUserMessageId ===
                initialMessage.clientUserMessageId,
            ) ||
            (state.userMessageOutcomes ?? []).some(
              (entry) =>
                entry.clientUserMessageId ===
                initialMessage.clientUserMessageId,
            ) ||
            (state.userMessageAttempts ?? []).some((entry) =>
              entry.members.some(
                (member) =>
                  member.clientUserMessageId ===
                  initialMessage.clientUserMessageId,
              ),
            )
          ) {
            throw new Error(
              "clientUserMessageId conflicts with an existing message",
            );
          }
          return {
            ...state,
            activeProjectId: projectId,
            projects: state.projects.map((entry) =>
              entry.id === projectId
                ? {
                    ...entry,
                    workers: [...(entry.workers ?? []), worker],
                  }
                : entry,
            ),
            queuedMessages: [...(state.queuedMessages ?? []), initialMessage],
          };
        }),
      dispatchCreatedWorkerMessage: async (projectId, workerId, record) => {
        const target: MessageDispatchTarget = {
          kind: "agent",
          projectId,
          agentId: workerId,
        };
        this.messageDispatchController.recordQueuedMessageTimeline(record);
        this.messageDispatchController.resumeTarget(target);
        await this.messageDispatchController.maybeDispatchNextQueuedMessage(
          target,
        );
      },
      publishCreatedWorker: ({ projectId, ownerId, worker, conversation }) => {
        const currentProject = findProjectById(this.state.projects, projectId);
        if (!currentProject) {
          return undefined;
        }
        const currentOwner = findAgentById(currentProject, ownerId);
        const nextProject = upsertConversation(
          {
            ...currentProject,
            workers: [...(currentProject.workers ?? []), worker],
            agents: [
              ...currentProject.agents,
              createWorkerAgent(worker, currentOwner),
            ],
            conversations: [...currentProject.conversations, conversation],
          },
          conversation,
        );
        this.state = {
          ...this.state,
          projects: updateProject(
            this.state.projects,
            projectId,
            () => nextProject,
          ),
          activeProjectId: projectId,
          revision: this.nextRevision(),
        };
        this.emit({
          revision: this.state.revision,
          type: "project.upserted",
          project: nextProject,
        });
        return nextProject;
      },
      updateWorkerRuntime: (projectId, workerId, values, shouldApply) =>
        this.updateWorkerRuntime(projectId, workerId, values, shouldApply),
      clearWorkerTerminalPersistenceFailure: (projectId, workerId, turnId) =>
        this.workerTerminalAttention.clear(projectId, workerId, turnId),
      getWorkerTurnMessage: (projectId, workerId, turnId) => {
        const project = findProjectById(this.state.projects, projectId);
        const worker = project?.workers?.find((entry) => entry.id === workerId);
        const conversation =
          project && worker
            ? findConversation(project, worker.id + "-conversation")
            : undefined;
        const message = [
          ...(conversation?.timelineItems ?? conversation?.messages ?? []),
        ]
          .reverse()
          .find(
            (item) =>
              item.kind === "message" &&
              item.authorKind === "owner" &&
              item.turnId === turnId &&
              item.body.trim(),
          );
        return message?.kind === "message" ? message.body : undefined;
      },
      applyWorkerTerminalPersistenceFailure: (
        projectId,
        workerId,
        turnId,
        message,
        noticeId,
      ) =>
        this.workerTerminalAttention.apply(
          projectId,
          workerId,
          turnId,
          message,
          noticeId,
        ),
      applyActiveWorkerTransportFailure: (message) =>
        this.applyActiveWorkerTransportFailure(message),
      applyWorkerThreadSnapshot: (
        projectId,
        workerId,
        thread,
        recoveryFailed,
      ) => {
        if (this.protocolRuntimeKind(projectId, workerId)) {
          const project = findProjectById(this.state.projects, projectId);
          const agent = project?.agents.find((entry) => entry.id === workerId);
          if (!project || !agent) return;
          const patched = {
            ...project,
            agents: project.agents.map((entry) =>
              entry.id === workerId
                ? {
                    ...entry,
                    status: "Idle" as const,
                    activeTurnId: undefined,
                    activeTurnStartedAt: undefined,
                    runtimeError: undefined,
                  }
                : entry,
            ),
            workers: project.workers?.map((entry) =>
              entry.id === workerId
                ? { ...entry, status: "Idle" as const }
                : entry,
            ),
          };
          this.state = {
            ...this.state,
            projects: updateProject(
              this.state.projects,
              projectId,
              () => patched,
            ),
            revision: this.nextRevision(),
          };
          this.emitProject(projectId);
          return;
        }
        this.applyThreadSnapshot(projectId, workerId, thread, recoveryFailed);
      },
      applyWorkerTurnSnapshot: (projectId, workerId, turn, recoveryFailed) =>
        this.applyTurnSnapshot(projectId, workerId, turn, recoveryFailed),
      refreshProjectGitStatus: (projectId) =>
        this.refreshProjectGitStatus(projectId),
      getTerminalError: (workerId) => this.terminalErrorByOwnerId.get(workerId),
      clearTerminalError: (workerId) => {
        this.terminalErrorByOwnerId.delete(workerId);
      },
      resolveTurnWaiter: (workerId, turnId) =>
        this.resolveOwnerTurnWaiter(workerId, turnId),
      createDeferredPromise: <T>() => createDeferredPromise<T>(),
      now: () => this.now(),
      listTurnArtifactReferences: (projectId, ownerId, workerId, turnId) =>
        this.artifactService.listTurnArtifactReferences(
          projectId,
          ownerId,
          workerId,
          turnId,
        ),
      log: (record) => this.log(record),
    };
  }

  private createMessageDispatchControllerHost(): MessageDispatchControllerHost {
    const targetFromRecord = (record: {
      targetKind: "agent" | "temporary-session";
      targetId: string;
      projectId?: string;
    }): MessageDispatchTarget | undefined =>
      record.targetKind === "agent"
        ? record.projectId
          ? {
              kind: "agent",
              projectId: record.projectId,
              agentId: record.targetId,
            }
          : undefined
        : { kind: "temporary-session", sessionId: record.targetId };

    const messageTargetMatches = samePersistedMessageIdentity;
    const sameQueuedTarget = (
      left: {
        targetKind: "agent" | "temporary-session";
        targetId: string;
        projectId?: string;
      },
      right: {
        targetKind: "agent" | "temporary-session";
        targetId: string;
        projectId?: string;
      },
    ): boolean => {
      const leftTarget = targetFromRecord(left);
      const rightTarget = targetFromRecord(right);
      return Boolean(
        leftTarget &&
        rightTarget &&
        leftTarget.kind === rightTarget.kind &&
        (leftTarget.kind === "agent"
          ? rightTarget.kind === "agent" &&
            leftTarget.projectId === rightTarget.projectId &&
            leftTarget.agentId === rightTarget.agentId
          : rightTarget.kind === "temporary-session" &&
            leftTarget.sessionId === rightTarget.sessionId),
      );
    };

    return {
      assertAcceptingRequests: () => this.assertRuntimeAcceptingRequests(),
      assertAppServerAvailable: (target) => {
        if (
          target?.kind === "agent" &&
          this.protocolRuntimeKind(target.projectId, target.agentId)
        ) {
          return;
        }
        if (!this.appServer) {
          throw new Error(this.appServerUnavailableMessage());
        }
      },
      isShuttingDown: () => this.shuttingDown,
      getTargetSnapshot: (target) =>
        this.getMessageDispatchTargetSnapshot(target),
      getDispatchReadiness: (target) =>
        this.getMessageDispatchReadiness(target),
      getRetryReadiness: (target, record) =>
        this.getMessageDispatchRetryReadiness(target, record),
      clearTerminalErrorIfUnchanged: (record, expected) =>
        this.clearMessageDispatchTerminalError(record, expected),
      beginProjectQueueOperation: (
        projectId,
      ): MessageDispatchProjectOperation => {
        const operation = this.beginProjectOperation(projectId);
        return operation;
      },
      finishProjectQueueOperation: (operation) =>
        this.finishProjectOperation(operation),
      findQueuedMessage: (clientUserMessageId) =>
        this.persistedState.queuedMessages?.find(
          (entry) => entry.clientUserMessageId === clientUserMessageId,
        ),
      findUserMessageOutcome: (clientUserMessageId) =>
        this.persistedState.userMessageOutcomes?.find(
          (entry) => entry.clientUserMessageId === clientUserMessageId,
        ),
      findUserMessageAttempt: (wireRequestId) =>
        this.persistedState.userMessageAttempts?.find(
          (entry) => entry.wireRequestId === wireRequestId,
        ),
      listQueuedMessages: (target) =>
        (this.persistedState.queuedMessages ?? []).filter((entry) => {
          const entryTarget = targetFromRecord(entry);
          return Boolean(
            entryTarget &&
            entryTarget.kind === target.kind &&
            (target.kind === "agent"
              ? entryTarget.kind === "agent" &&
                entryTarget.projectId === target.projectId &&
                entryTarget.agentId === target.agentId
              : entryTarget.kind === "temporary-session" &&
                entryTarget.sessionId === target.sessionId),
          );
        }),
      removeMessageImageDrafts: (conversationId, inlineImages) =>
        this.removeConversationMessageImageDrafts(conversationId, inlineImages),
      persistQueuedMessage: (record) =>
        this.persistStateUpdate((state) => {
          const existing = state.queuedMessages?.find(
            (entry) => entry.clientUserMessageId === record.clientUserMessageId,
          );
          if (existing) {
            if (!messageTargetMatches(existing, record)) {
              throw new Error(
                "clientUserMessageId conflicts with an existing queued message",
              );
            }
            return state;
          }
          const outcome = state.userMessageOutcomes?.find(
            (entry) => entry.clientUserMessageId === record.clientUserMessageId,
          );
          if (outcome && !messageTargetMatches(outcome, record)) {
            throw new Error(
              "clientUserMessageId conflicts with an existing message outcome",
            );
          }
          if (outcome) {
            return state;
          }
          return {
            ...state,
            queuedMessages: [...(state.queuedMessages ?? []), record],
          };
        }),
      persistQueuedMessageAttempt: async (
        attempt: PersistedUserMessageAttemptV1,
        ownerContext?: OwnerContextAttemptCommit,
      ) => {
        let persisted = false;
        await this.persistStateUpdate((state) => {
          if (
            state.userMessageAttempts?.some(
              (entry) => entry.wireRequestId === attempt.wireRequestId,
            )
          ) {
            throw new Error("Wire request ID already identifies an attempt");
          }
          const targetQueue = (state.queuedMessages ?? []).filter((entry) =>
            sameQueuedTarget(entry, attempt),
          );
          if (
            attempt.members.length === 0 ||
            attempt.members.some(
              (member, index) =>
                targetQueue[index]?.clientUserMessageId !==
                member.clientUserMessageId,
            )
          ) {
            throw new Error("Queued message batch changed before dispatch");
          }
          let projects = state.projects;
          if (ownerContext) {
            const currentOwner = state.projects
              .find((project) => project.id === ownerContext.projectId)
              ?.owners.find((owner) => owner.id === ownerContext.ownerId);
            if (
              !currentOwner ||
              currentOwner.threadId !== ownerContext.threadId ||
              (currentOwner.contextLifecycle?.cycle ?? 0) !==
                ownerContext.cycle ||
              currentOwner.contextLifecycle?.snapshot?.clientUserMessageId !==
                ownerContext.expectedBindingMessageId
            ) {
              return state;
            }
            if (ownerContext.nextLifecycle) {
              projects = state.projects.map((project) =>
                project.id === ownerContext.projectId
                  ? {
                      ...project,
                      owners: project.owners.map((owner) =>
                        owner.id === ownerContext.ownerId
                          ? {
                              ...owner,
                              contextLifecycle: ownerContext.nextLifecycle,
                            }
                          : owner,
                      ),
                    }
                  : project,
              );
            }
          }
          const memberIds = new Set(
            attempt.members.map((member) => member.clientUserMessageId),
          );
          persisted = true;
          return {
            ...state,
            ...(projects === state.projects ? {} : { projects }),
            queuedMessages: (state.queuedMessages ?? []).map((entry) =>
              memberIds.has(entry.clientUserMessageId) &&
              sameQueuedTarget(entry, attempt)
                ? {
                    ...entry,
                    latestAttemptId: attempt.wireRequestId,
                    outcomeUnknown: true,
                    acceptedTurnId: undefined,
                    requiresRetry: undefined,
                    error: undefined,
                  }
                : entry,
            ),
            userMessageAttempts: [
              ...(state.userMessageAttempts ?? []),
              attempt,
            ],
          };
        }, true);
        return persisted;
      },
      persistAcceptedUserMessageOutcomes: (outcomes) =>
        this.persistStateUpdate((state) => {
          const ids = new Set<string>();
          for (const outcome of outcomes) {
            if (ids.has(outcome.clientUserMessageId)) {
              throw new Error("Accepted batch contains a duplicate message ID");
            }
            ids.add(outcome.clientUserMessageId);
            const existing = state.userMessageOutcomes?.find(
              (entry) =>
                entry.clientUserMessageId === outcome.clientUserMessageId,
            );
            if (existing && !messageTargetMatches(existing, outcome)) {
              throw new Error(
                "clientUserMessageId conflicts with an existing message outcome",
              );
            }
            const queued = state.queuedMessages?.find(
              (entry) =>
                entry.clientUserMessageId === outcome.clientUserMessageId,
            );
            if (queued) {
              const matches = outcome.latestAttemptId
                ? sameQueuedTarget(queued, outcome) &&
                  queued.latestAttemptId === outcome.latestAttemptId
                : messageTargetMatches(queued, outcome);
              if (!matches) {
                throw new Error(
                  "Queued message changed before acceptance was persisted",
                );
              }
            }
          }
          const existingIds = new Set(
            (state.userMessageOutcomes ?? []).map(
              (entry) => entry.clientUserMessageId,
            ),
          );
          const nextOutcomes = outcomes.filter(
            (outcome) => !existingIds.has(outcome.clientUserMessageId),
          );
          const queuedMessages = (state.queuedMessages ?? []).filter(
            (entry) => !ids.has(entry.clientUserMessageId),
          );
          return {
            ...state,
            ...(queuedMessages.length > 0
              ? { queuedMessages }
              : { queuedMessages: undefined }),
            userMessageOutcomes: [
              ...(state.userMessageOutcomes ?? []),
              ...nextOutcomes,
            ],
          };
        }),
      persistAcceptedQueuedMessageMarkers: (outcomes) => {
        if (
          outcomes.length === 0 ||
          outcomes.some((outcome) => !outcome.turnId) ||
          new Set(outcomes.map((outcome) => outcome.latestAttemptId)).size > 1
        ) {
          return Promise.resolve();
        }
        const queued = this.persistedState.queuedMessages ?? [];
        const matching = outcomes.map((outcome) =>
          queued.find(
            (entry) =>
              entry.clientUserMessageId === outcome.clientUserMessageId &&
              (outcome.latestAttemptId
                ? sameQueuedTarget(entry, outcome) &&
                  entry.latestAttemptId === outcome.latestAttemptId
                : messageTargetMatches(entry, outcome)),
          ),
        );
        if (
          matching.some((record) => !record) ||
          (outcomes[0]?.latestAttemptId &&
            matching.length !==
              this.persistedState.userMessageAttempts?.find(
                (entry) => entry.wireRequestId === outcomes[0].latestAttemptId,
              )?.members.length)
        ) {
          return Promise.resolve();
        }
        return this.persistStateUpdate((state) => ({
          ...state,
          queuedMessages: (state.queuedMessages ?? []).map((entry) => {
            const outcome = outcomes.find(
              (record) =>
                record.clientUserMessageId === entry.clientUserMessageId &&
                sameQueuedTarget(entry, record) &&
                (!record.latestAttemptId ||
                  entry.latestAttemptId === record.latestAttemptId),
            );
            return outcome
              ? {
                  ...entry,
                  acceptedTurnId: outcome.turnId,
                  acceptedAt: outcome.acceptedAt,
                  requiresRetry: undefined,
                  error: undefined,
                  outcomeUnknown: undefined,
                }
              : entry;
          }),
        }));
      },
      updateQueuedMessagesRetryState: (records, patch) =>
        this.persistStateUpdate((state) => {
          const ids = new Set(
            records.map((record) => record.clientUserMessageId),
          );
          const targetRecord = records[0];
          return {
            ...state,
            queuedMessages: (state.queuedMessages ?? []).map((entry) =>
              ids.has(entry.clientUserMessageId) &&
              targetRecord &&
              sameQueuedTarget(entry, targetRecord)
                ? {
                    ...entry,
                    requiresRetry: patch.requiresRetry ? true : undefined,
                    error: patch.error,
                    outcomeUnknown: patch.outcomeUnknown ? true : undefined,
                  }
                : entry,
            ),
          };
        }),
      updateQueuedMessageRetryState: (record, patch) =>
        this.persistStateUpdate((state) => ({
          ...state,
          queuedMessages: (state.queuedMessages ?? []).map((entry) =>
            entry.clientUserMessageId === record.clientUserMessageId &&
            messageTargetMatches(entry, record)
              ? {
                  ...entry,
                  requiresRetry: patch.requiresRetry ? true : undefined,
                  error: patch.error,
                  outcomeUnknown: patch.outcomeUnknown ? true : undefined,
                }
              : entry,
          ),
        })),
      removeQueuedMessages: async (records) => {
        const recordsById = new Map(
          records.map((record) => [record.clientUserMessageId, record]),
        );
        const removed: PersistedQueuedMessageV1[] = [];
        await this.persistStateUpdate((state) => {
          const queuedMessages = (state.queuedMessages ?? []).filter(
            (entry) => {
              const record = recordsById.get(entry.clientUserMessageId);
              if (!record || !messageTargetMatches(entry, record)) return true;
              removed.push(entry);
              return false;
            },
          );
          return removed.length ? { ...state, queuedMessages } : state;
        }, true);
        return removed;
      },
      restoreQueuedAgentMessage: (record, error) => {
        if (record.targetKind !== "agent" || !record.projectId) {
          return;
        }
        const project = findProjectById(this.state.projects, record.projectId);
        const owner = project?.agents.find(
          (entry) => entry.id === record.targetId,
        );
        if (!project || !owner) {
          return;
        }
        this.upsertConversationItem(
          project.id,
          owner.conversationId,
          createMessageDraft(
            record.clientUserMessageId,
            record.body,
            record.acceptedTurnId
              ? "sent"
              : record.outcomeUnknown
                ? "uncertain"
                : record.requiresRetry
                  ? "failed"
                  : "queued",
            "queue",
            record.createdAt,
            !record.acceptedTurnId && record.requiresRetry === true,
            record.sender,
            record.inputKind,
            record.inlineImages,
            record.acceptedAt,
          ),
        );
        if (error && !record.acceptedTurnId) {
          this.updateConversationItem(
            project.id,
            owner.conversationId,
            record.clientUserMessageId,
            (item) =>
              item.kind === "message"
                ? {
                    ...item,
                    deliveryStatus: record.outcomeUnknown
                      ? "uncertain"
                      : record.requiresRetry
                        ? "failed"
                        : "queued",
                    deliveryError: error,
                    ...(record.requiresRetry ? { requiresRetry: true } : {}),
                  }
                : item,
          );
        }
      },
      restoreQueuedTemporaryMessage: (record, error) => {
        if (
          record.targetKind !== "temporary-session" ||
          !this.temporarySessionController.getTemporarySessionById(
            record.targetId,
          )
        ) {
          return;
        }
        this.upsertTemporaryConversationItem(
          record.targetId,
          createMessageDraft(
            record.clientUserMessageId,
            record.body,
            record.acceptedTurnId
              ? "sent"
              : record.outcomeUnknown
                ? "uncertain"
                : record.requiresRetry
                  ? "failed"
                  : "queued",
            "queue",
            record.createdAt,
            !record.acceptedTurnId && record.requiresRetry === true,
            record.sender,
            record.inputKind,
            record.inlineImages,
            record.acceptedAt,
          ),
        );
        if (error && !record.acceptedTurnId) {
          this.updateTemporaryConversationItem(
            record.targetId,
            record.clientUserMessageId,
            (item) =>
              item.kind === "message"
                ? {
                    ...item,
                    deliveryStatus: record.outcomeUnknown
                      ? "uncertain"
                      : record.requiresRetry
                        ? "failed"
                        : "queued",
                    deliveryError: error,
                    ...(record.requiresRetry ? { requiresRetry: true } : {}),
                  }
                : item,
          );
        }
      },
      updateQueuedAgentMessageTimeline: (
        record,
        requiresRetry,
        error,
        outcomeUnknown,
      ) => {
        if (record.targetKind !== "agent" || !record.projectId) {
          return;
        }
        const project = findProjectById(this.state.projects, record.projectId);
        const owner = project?.agents.find(
          (entry) => entry.id === record.targetId,
        );
        if (!project || !owner) {
          return;
        }
        this.updateConversationItem(
          project.id,
          owner.conversationId,
          record.clientUserMessageId,
          (item) =>
            item.kind === "message"
              ? {
                  ...item,
                  deliveryStatus: outcomeUnknown
                    ? "uncertain"
                    : requiresRetry
                      ? "failed"
                      : "queued",
                  deliveryError: error,
                  requiresRetry: requiresRetry ? true : undefined,
                }
              : item,
        );
      },
      updateQueuedTemporaryMessageTimeline: (
        record,
        requiresRetry,
        error,
        outcomeUnknown,
      ) => {
        if (record.targetKind !== "temporary-session") {
          return;
        }
        this.updateTemporaryConversationItem(
          record.targetId,
          record.clientUserMessageId,
          (item) =>
            item.kind === "message"
              ? {
                  ...item,
                  deliveryStatus: outcomeUnknown
                    ? "uncertain"
                    : requiresRetry
                      ? "failed"
                      : "queued",
                  deliveryError: error,
                  requiresRetry: requiresRetry ? true : undefined,
                }
              : item,
        );
      },
      markQueuedMessagesSending: (records) => {
        for (const record of records) {
          const sending = (item: TimelineItem): TimelineItem =>
            item.kind === "message"
              ? {
                  ...item,
                  deliveryStatus: "sending",
                  deliveryError: undefined,
                  requiresRetry: undefined,
                }
              : item;
          if (record.targetKind === "agent" && record.projectId) {
            const project = findProjectById(
              this.state.projects,
              record.projectId,
            );
            const agent = project?.agents.find(
              (entry) => entry.id === record.targetId,
            );
            if (project && agent) {
              this.updateConversationItem(
                project.id,
                agent.conversationId,
                record.clientUserMessageId,
                sending,
              );
            }
          } else if (record.targetKind === "temporary-session") {
            this.updateTemporaryConversationItem(
              record.targetId,
              record.clientUserMessageId,
              sending,
            );
          }
        }
      },
      markQueuedMessagesAccepted: (records) => {
        for (const record of records) {
          const accepted = (item: TimelineItem): TimelineItem =>
            item.kind === "message"
              ? {
                  ...item,
                  timestamp: record.acceptedAt ?? item.timestamp,
                  deliveryStatus: "sent",
                  deliveryError: undefined,
                  requiresRetry: undefined,
                }
              : item;
          if (record.targetKind === "agent" && record.projectId) {
            const project = findProjectById(
              this.state.projects,
              record.projectId,
            );
            const agent = project?.agents.find(
              (entry) => entry.id === record.targetId,
            );
            if (project && agent) {
              this.updateConversationItem(
                project.id,
                agent.conversationId,
                record.clientUserMessageId,
                accepted,
              );
            }
          } else if (record.targetKind === "temporary-session") {
            this.updateTemporaryConversationItem(
              record.targetId,
              record.clientUserMessageId,
              accepted,
            );
          }
        }
      },
      recordQueuedAgentMessageTimeline: (record) => {
        if (record.targetKind !== "agent" || !record.projectId) {
          return;
        }
        const project = findProjectById(this.state.projects, record.projectId);
        const owner = project?.agents.find(
          (entry) => entry.id === record.targetId,
        );
        if (!project || !owner) {
          return;
        }
        this.upsertConversationItem(
          project.id,
          owner.conversationId,
          createMessageDraft(
            record.clientUserMessageId,
            record.body,
            "queued",
            "queue",
            record.createdAt,
            false,
            record.sender,
            record.inputKind,
            record.inlineImages,
            record.acceptedAt,
          ),
        );
      },
      recordQueuedTemporaryMessageTimeline: (record) => {
        if (record.targetKind !== "temporary-session") {
          return;
        }
        this.upsertTemporaryConversationItem(
          record.targetId,
          createMessageDraft(
            record.clientUserMessageId,
            record.body,
            "queued",
            "queue",
            record.createdAt,
            false,
            record.sender,
            record.inputKind,
            record.inlineImages,
            record.acceptedAt,
          ),
        );
      },
      removeQueuedAgentMessageTimeline: (record) => {
        if (record.targetKind !== "agent" || !record.projectId) {
          return;
        }
        const project = findProjectById(this.state.projects, record.projectId);
        const owner = project?.agents.find(
          (entry) => entry.id === record.targetId,
        );
        if (!project || !owner) {
          return;
        }
        this.updateConversation(
          project.id,
          owner.conversationId,
          (conversation) =>
            rebuildConversationMessages({
              ...conversation,
              timelineItems: (conversation.timelineItems ?? []).filter(
                (item) =>
                  !(
                    item.kind === "message" &&
                    (item.id === record.clientUserMessageId ||
                      item.clientUserMessageId === record.clientUserMessageId)
                  ),
              ),
            }),
        );
        this.emitProject(project.id);
      },
      removeQueuedTemporaryMessageTimeline: (record) => {
        if (record.targetKind === "temporary-session") {
          this.temporarySessionController.removeMessageFromConversation(
            record.targetId,
            record.clientUserMessageId,
          );
        }
      },
      dispatchQueuedMessages: async (batch) => {
        const first = batch.members[0];
        if (!first) {
          throw new Error("Queued message batch is empty");
        }
        const body = renderMessageInput(batch.members);
        if (first.targetKind === "agent") {
          const response = await this.sendMessage(
            first.targetId,
            {
              clientUserMessageId: batch.wireRequestId,
              body,
              ...(first.inputKind ? { inputKind: first.inputKind } : {}),
              dispatchMode: "queue",
            },
            {
              dispatchQueued: true,
              queuedBatch: batch,
            },
          );
          if (!response.turnId) {
            throw new Error("turn/start did not return a turn id");
          }
          return { turnId: response.turnId };
        }
        const response = await this.sendTemporarySessionMessage(
          first.targetId,
          {
            clientUserMessageId: batch.wireRequestId,
            body,
            ...(first.inputKind ? { inputKind: first.inputKind } : {}),
            dispatchMode: "queue",
          },
          { dispatchQueued: true, queuedBatch: batch },
        );
        if (!response.turnId) {
          throw new Error("Temporary turn request did not return a turn id");
        }
        return { turnId: response.turnId };
      },
      dispatchSteeredQueuedMessage: async (record, expectedTurnId) => {
        if (record.targetKind === "agent") {
          return this.sendMessage(
            record.targetId,
            {
              clientUserMessageId: record.clientUserMessageId,
              body: record.body,
              ...(record.inlineImages?.length
                ? {
                    inlineImages: record.inlineImages.map((image) => ({
                      ...image,
                    })),
                  }
                : {}),
              ...(record.inputKind ? { inputKind: record.inputKind } : {}),
              dispatchMode: "steer",
            },
            {
              dispatchQueued: true,
              sender: record.sender,
              artifactReferences: record.artifactReferences,
              expectedSteerTurnId: expectedTurnId,
            },
          );
        }
        return this.sendTemporarySessionMessage(
          record.targetId,
          {
            clientUserMessageId: record.clientUserMessageId,
            body: record.body,
            ...(record.inlineImages?.length
              ? {
                  inlineImages: record.inlineImages.map((image) => ({
                    ...image,
                  })),
                }
              : {}),
            ...(record.inputKind ? { inputKind: record.inputKind } : {}),
            dispatchMode: "steer",
          },
          {
            dispatchQueued: true,
            sender: record.sender,
            artifactReferences: record.artifactReferences,
            expectedSteerTurnId: expectedTurnId,
          },
        );
      },
      canSteerActiveTurn: (target, turnId) => {
        if (target.kind !== "agent") return false;
        const active = this.activeProtocolTurn(
          target.projectId,
          target.agentId,
        );
        return (
          active?.turnId === turnId &&
          this.protocolRuntime.hasActiveRun(active.currentRef.value)
        );
      },
      now: this.now,
      log: (record) => this.log(record),
    };
  }

  private automaticCompactionTargetKey(
    target: AutomaticCompactionTarget,
  ): string {
    return target.kind === "agent"
      ? ["agent", target.projectId, target.agentId].join("\u0000")
      : ["temporary-session", target.sessionId].join("\u0000");
  }

  private automaticCompactionTurnKey(
    target: AutomaticCompactionTarget,
    threadId: string,
    turnId: string,
  ): string {
    return [this.automaticCompactionTargetKey(target), threadId, turnId].join(
      "\u0000",
    );
  }

  private automaticCompactionItemKey(
    identity: AutomaticCompactionIdentity,
  ): string {
    return [
      this.automaticCompactionTurnKey(
        identity.target,
        identity.threadId,
        identity.turnId,
      ),
      identity.itemId,
    ].join("\u0000");
  }

  private setCompactionPendingFlag(
    target: AutomaticCompactionTarget,
    pending: boolean,
  ): void {
    if (target.kind === "agent") {
      const project = findProjectById(this.state.projects, target.projectId);
      const agent = project?.agents.find(
        (entry) => entry.id === target.agentId,
      );
      const isPending =
        pending ||
        this.compactionController.hasPendingForOwner(target.agentId) ||
        this.automaticCompactionsByTarget.has(
          this.automaticCompactionTargetKey(target),
        );
      if (
        !project ||
        !agent ||
        Boolean(agent.pendingCompaction) === isPending
      ) {
        return;
      }
      const nextProjects = updateProject(
        this.state.projects,
        target.projectId,
        (current) => ({
          ...current,
          agents: current.agents.map((entry) => {
            if (entry.id !== target.agentId) {
              return entry;
            }
            if (isPending) {
              return { ...entry, pendingCompaction: true };
            }
            const { pendingCompaction: _pendingCompaction, ...withoutPending } =
              entry;
            return withoutPending;
          }),
        }),
      );
      this.state = {
        ...this.state,
        projects: nextProjects,
        revision: this.nextRevision(),
      };
      this.emitProject(target.projectId);
      return;
    }

    const session = this.findTemporarySessionById(target.sessionId);
    if (!session || Boolean(session.pendingCompaction) === pending) {
      return;
    }
    this.updateTemporarySession(target.sessionId, (current) => {
      if (pending) {
        return { ...current, pendingCompaction: true };
      }
      const { pendingCompaction: _pendingCompaction, ...withoutPending } =
        current;
      return withoutPending;
    });
  }

  private automaticCompactionTargetExistsWithThread(
    target: AutomaticCompactionTarget,
    threadId: string,
  ): boolean {
    if (target.kind === "agent") {
      const project = findProjectById(this.state.projects, target.projectId);
      return (
        project?.agents.some(
          (agent) => agent.id === target.agentId && agent.threadId === threadId,
        ) ?? false
      );
    }
    return (
      this.findTemporarySessionById(target.sessionId)?.threadId === threadId
    );
  }

  private beginAutomaticCompaction(
    identity: AutomaticCompactionIdentity,
  ): void {
    if (
      !this.automaticCompactionTargetExistsWithThread(
        identity.target,
        identity.threadId,
      )
    ) {
      return;
    }
    if (
      this.completedAutomaticCompactionTurns.has(
        this.automaticCompactionTurnKey(
          identity.target,
          identity.threadId,
          identity.turnId,
        ),
      ) ||
      this.completedAutomaticCompactionItems.has(
        this.automaticCompactionItemKey(identity),
      )
    ) {
      return;
    }
    if (identity.target.kind === "agent") {
      const agentTarget = identity.target;
      const project = findProjectById(
        this.state.projects,
        agentTarget.projectId,
      );
      const agent = project?.agents.find(
        (entry) => entry.id === agentTarget.agentId,
      );
      if (
        agent?.kind === "owner" &&
        this.compactionController.hasPendingForOwnerThread(
          agentTarget.agentId,
          identity.threadId,
        )
      ) {
        return;
      }
    }
    this.automaticCompactionsByTarget.set(
      this.automaticCompactionTargetKey(identity.target),
      identity,
    );
    this.setCompactionPendingFlag(identity.target, true);
    this.messageDispatchController.pauseTarget(identity.target, "compaction");
  }

  private clearAutomaticCompactionRecord(
    target: AutomaticCompactionTarget,
    matches: (record: AutomaticCompactionRecord) => boolean,
  ): void {
    const key = this.automaticCompactionTargetKey(target);
    const record = this.automaticCompactionsByTarget.get(key);
    if (!record || !matches(record)) {
      return;
    }
    this.automaticCompactionsByTarget.delete(key);
    this.setCompactionPendingFlag(target, false);
    this.messageDispatchController.resumeTarget(target, "compaction");
    void this.messageDispatchController.maybeDispatchNextQueuedMessage(target);
  }

  private completeAutomaticCompaction(
    identity: AutomaticCompactionIdentity,
  ): void {
    const itemKey = this.automaticCompactionItemKey(identity);
    if (this.completedAutomaticCompactionItems.has(itemKey)) {
      return;
    }
    const record = this.automaticCompactionsByTarget.get(
      this.automaticCompactionTargetKey(identity.target),
    );
    const matchesRecord = Boolean(
      record &&
      record.threadId === identity.threadId &&
      record.turnId === identity.turnId &&
      record.itemId === identity.itemId,
    );
    if (matchesRecord && identity.target.kind === "agent") {
      this.invalidateProjectDevelopmentStageStart(identity.threadId);
    }
    this.completedAutomaticCompactionItems.add(itemKey);
    this.clearAutomaticCompactionRecord(
      identity.target,
      (record) =>
        record.threadId === identity.threadId &&
        record.turnId === identity.turnId &&
        record.itemId === identity.itemId,
    );
  }

  private completeAutomaticCompactionTurn(
    identity: AutomaticCompactionTerminalIdentity,
  ): void {
    const turnKey = this.automaticCompactionTurnKey(
      identity.target,
      identity.threadId,
      identity.turnId,
    );
    if (this.completedAutomaticCompactionTurns.has(turnKey)) {
      return;
    }
    const record = this.automaticCompactionsByTarget.get(
      this.automaticCompactionTargetKey(identity.target),
    );
    if (
      (!record ||
        record.threadId !== identity.threadId ||
        record.turnId !== identity.turnId) &&
      identity.itemId === undefined
    ) {
      return;
    }
    if (
      record &&
      record.threadId === identity.threadId &&
      record.turnId === identity.turnId &&
      identity.target.kind === "agent"
    ) {
      this.invalidateProjectDevelopmentStageStart(identity.threadId);
    }
    this.completedAutomaticCompactionTurns.add(turnKey);
    if (identity.itemId !== undefined) {
      this.completedAutomaticCompactionItems.add(
        [
          this.automaticCompactionTurnKey(
            identity.target,
            identity.threadId,
            identity.turnId,
          ),
          identity.itemId,
        ].join("\u0000"),
      );
    }
    this.clearAutomaticCompactionRecord(
      identity.target,
      (record) =>
        record.threadId === identity.threadId &&
        record.turnId === identity.turnId,
    );
  }

  private getMessageDispatchTargetSnapshot(
    target: MessageDispatchTarget,
  ): QueueTargetSnapshot | undefined {
    if (target.kind === "agent") {
      const project = findProjectById(this.state.projects, target.projectId);
      const agent = project?.agents.find(
        (entry) => entry.id === target.agentId,
      );
      if (!project || !agent) {
        return undefined;
      }
      return {
        target,
        exists: true,
        open: isProjectOpen(project),
        status: agent.status,
        activeTurnId:
          agent.activeTurnId ??
          this.activeProtocolTurn(project.id, agent.id)?.turnId,
        runtimeError: agent.runtimeError,
        closePending:
          this.hasPendingProjectClose(project.id) ||
          (agent.kind === "worker" &&
            this.workerController.hasPendingClose(agent.id)),
        workerClosePending:
          agent.kind === "worker" &&
          this.workerController.hasPendingClose(agent.id),
        pendingAction: Boolean(this.findPendingActionForOwner(agent.id)),
        pendingCompaction:
          agent.pendingCompaction === true ||
          this.automaticCompactionsByTarget.has(
            this.automaticCompactionTargetKey(target),
          ) ||
          this.compactionController.hasPendingForOwner(agent.id),
        ownerMutationBusy:
          agent.kind === "owner" && this.isOwnerMutationBusy(agent.id),
      };
    }

    const session = this.temporarySessionController.getTemporarySessionById(
      target.sessionId,
    );
    if (!session) {
      return undefined;
    }
    return {
      target,
      exists: true,
      open: session.open,
      status: session.status,
      activeTurnId: session.activeTurnId,
      runtimeError: session.runtimeError,
      closePending: this.temporarySessionController.isClosePending(
        target.sessionId,
      ),
      pendingAction: this.temporarySessionController.hasPendingAction(
        target.sessionId,
      ),
      pendingCompaction:
        session.pendingCompaction === true ||
        this.automaticCompactionsByTarget.has(
          this.automaticCompactionTargetKey(target),
        ),
      ownerMutationBusy: false,
    };
  }

  private getMessageDispatchReadiness(
    target: MessageDispatchTarget,
  ): QueueReadiness {
    if (this.bootstrapDispatchBlocked) {
      return {
        ready: false,
        gate: "bootstrap-recovery",
        message: this.bootstrapDispatchError(),
      };
    }
    const snapshot = this.getMessageDispatchTargetSnapshot(target);
    if (!snapshot) {
      return {
        ready: false,
        gate: "target-missing",
        message:
          target.kind === "agent"
            ? "Agent not found"
            : "Temporary session not found",
      };
    }
    if (!snapshot.open) {
      return {
        ready: false,
        gate: "closed",
        message:
          target.kind === "agent"
            ? "Project is closed"
            : "Temporary session is closed",
      };
    }
    if (
      target.kind === "temporary-session" &&
      this.runtimeKind === "protocol"
    ) {
      return {
        ready: false,
        gate: "runtime-unavailable",
        message: "Temporary sessions are inactive in the native runtime",
      };
    }
    if (target.kind === "agent" && this.runtimeKind === "protocol") {
      if (!this.nativeTrustedProjectIds.has(target.projectId)) {
        return {
          ready: false,
          gate: "project-trust-required",
          message: "Project trust confirmation is required before dispatch",
        };
      }
      if (!this.protocolRuntimeKind(target.projectId, target.agentId)) {
        return {
          ready: false,
          gate: "runtime-unavailable",
          message: "App Server sessions are inactive in the native runtime",
        };
      }
    }
    if (snapshot.closePending) {
      return {
        ready: false,
        gate: "closing",
        message:
          target.kind === "agent"
            ? snapshot.workerClosePending
              ? "Worker is closing"
              : "Project is closing"
            : "Temporary session is closing",
      };
    }
    if (
      target.kind === "agent" &&
      this.protocolRuntimeKind(target.projectId, target.agentId) &&
      this.protocolRefPersistenceFailed(
        target.projectId,
        target.agentId,
        this.persistedProtocolRefOrUndefined(target.projectId, target.agentId),
      )
    ) {
      return {
        ready: false,
        gate: "protocol-ref-unavailable",
        message:
          "Protocol session ref persistence failed; recovery is required before sending",
      };
    }
    if (snapshot.activeTurnId !== undefined) {
      return {
        ready: false,
        gate: "active-turn",
        message: "Target turn is still active",
      };
    }
    if (
      snapshot.status === "Active" ||
      snapshot.status === "Running" ||
      snapshot.status === "Recovery failed" ||
      snapshot.status === "Action required" ||
      snapshot.status === "Interrupting"
    ) {
      return {
        ready: false,
        gate:
          snapshot.status === "Recovery failed"
            ? "recovery-failed"
            : snapshot.status === "Action required"
              ? "action-required"
              : snapshot.status === "Interrupting"
                ? "interrupting"
                : "running",
        message: "Target is not ready for queued dispatch",
      };
    }
    if (snapshot.status === "Error") {
      const terminalError =
        target.kind === "agent"
          ? this.terminalErrorByOwnerId.get(target.agentId)
          : this.temporarySessionController.getTerminalError(target.sessionId);
      if (terminalError?.phase !== "final") {
        return {
          ready: false,
          gate: "error",
          message: "Target is not ready for queued dispatch",
        };
      }
    }
    if (snapshot.pendingAction) {
      return {
        ready: false,
        gate: "pending-action",
        message: "Resolve the pending action before sending a message",
      };
    }
    if (snapshot.pendingCompaction) {
      return {
        ready: false,
        gate: "compaction",
        message:
          "Wait for context compaction to finish before sending a message",
      };
    }
    if (snapshot.ownerMutationBusy) {
      return {
        ready: false,
        gate: "owner-operation",
        message: "Owner operation is already in progress",
      };
    }
    return { ready: true };
  }

  private getMessageDispatchRetryReadiness(
    target: MessageDispatchTarget,
    record: PersistedQueuedMessageV1,
  ): QueueRetryReadiness {
    const snapshot = this.getMessageDispatchTargetSnapshot(target);
    if (!snapshot) {
      return {
        ready: false,
        message:
          target.kind === "agent"
            ? "Agent not found"
            : "Temporary session not found",
      };
    }
    if (
      target.kind === "agent" &&
      this.protocolRuntimeKind(target.projectId, target.agentId) &&
      this.protocolRefPersistenceFailed(
        target.projectId,
        target.agentId,
        this.persistedProtocolRefOrUndefined(target.projectId, target.agentId),
      )
    ) {
      return {
        ready: false,
        message:
          "Protocol session ref persistence failed; recovery is required before retrying",
      };
    }
    if (target.kind === "agent") {
      try {
        this.assertProjectLifecycleAllowsMutation(target.projectId);
      } catch (error) {
        return {
          ready: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }
    if (!snapshot.open) {
      return {
        ready: false,
        message:
          target.kind === "agent"
            ? "Agent project is not open"
            : "Temporary session is closed",
      };
    }
    if (target.kind === "agent" && snapshot.workerClosePending) {
      return { ready: false, message: "Worker is closing" };
    }
    if (target.kind === "temporary-session" && snapshot.closePending) {
      return { ready: false, message: "Temporary session is closing" };
    }
    if (snapshot.status === "Error") {
      const terminalError = this.getMessageDispatchTerminalErrorSnapshot(
        target,
        record,
      );
      if (!terminalError) {
        return {
          ready: false,
          message:
            target.kind === "agent"
              ? "Agent error does not match the queued message failure"
              : "Temporary session error does not match the queued message failure",
        };
      }
      return { ready: true, terminalError };
    }
    if (snapshot.status === "Recovery failed") {
      return {
        ready: false,
        message:
          target.kind === "agent"
            ? "Resolve the agent error before retrying the message"
            : "Resolve the temporary session error before retrying the message",
      };
    }
    if (snapshot.status === "Interrupting") {
      return {
        ready: false,
        message: "Wait for the interruption to finish before retrying",
      };
    }
    if (snapshot.pendingAction) {
      return {
        ready: false,
        message: "Resolve the pending action before retrying the message",
      };
    }
    if (snapshot.pendingCompaction) {
      return {
        ready: false,
        message:
          "Wait for context compaction to finish before retrying the message",
      };
    }
    return { ready: true };
  }

  private getMessageDispatchTerminalErrorSnapshot(
    target: MessageDispatchTarget,
    record: PersistedQueuedMessageV1,
  ): QueueTerminalErrorSnapshot | undefined {
    if (!record.requiresRetry || !record.error) {
      return undefined;
    }
    const snapshot = this.getMessageDispatchTargetSnapshot(target);
    if (
      !snapshot ||
      snapshot.status !== "Error" ||
      snapshot.activeTurnId !== undefined ||
      snapshot.runtimeError !== record.error
    ) {
      return undefined;
    }
    const terminalError =
      target.kind === "agent"
        ? this.terminalErrorByOwnerId.get(target.agentId)
        : this.temporarySessionController.getTerminalError(target.sessionId);
    if (terminalError && terminalError.message !== record.error) {
      return undefined;
    }
    return {
      runtimeError: snapshot.runtimeError,
      terminalError: terminalError ? { ...terminalError } : null,
    };
  }

  private async clearMessageDispatchTerminalError(
    record: PersistedQueuedMessageV1,
    expected: QueueTerminalErrorSnapshot,
  ): Promise<boolean> {
    const target: MessageDispatchTarget | undefined =
      record.targetKind === "agent"
        ? record.projectId
          ? {
              kind: "agent",
              projectId: record.projectId,
              agentId: record.targetId,
            }
          : undefined
        : { kind: "temporary-session", sessionId: record.targetId };
    if (!target) {
      return false;
    }
    const canClear = (): boolean => {
      const current = this.getMessageDispatchTerminalErrorSnapshot(
        target,
        record,
      );
      if (
        !current ||
        !sameJsonValue(current.terminalError, expected.terminalError) ||
        current.runtimeError !== expected.runtimeError
      ) {
        return false;
      }
      const snapshot = this.getMessageDispatchTargetSnapshot(target);
      return Boolean(
        snapshot?.open &&
        !snapshot.closePending &&
        !snapshot.pendingAction &&
        !snapshot.pendingCompaction,
      );
    };
    if (!canClear()) {
      return false;
    }
    if (target.kind === "agent") {
      const project = findProjectById(this.state.projects, target.projectId);
      const agent = project?.agents.find(
        (entry) => entry.id === target.agentId,
      );
      if (!project || !agent || !canClear()) {
        return false;
      }
      if (agent.kind === "worker") {
        const updated = await this.workerController.updateWorkerRuntime(
          project.id,
          agent.id,
          {
            status: "Idle",
            runtimeError: null,
          },
          canClear,
        );
        if (!updated) {
          return false;
        }
      } else {
        if (!canClear()) {
          return false;
        }
        this.terminalErrorByOwnerId.delete(target.agentId);
        this.updateOwnerStatus(target.agentId, "Idle");
      }
      if (agent.kind === "worker") {
        this.terminalErrorByOwnerId.delete(target.agentId);
      }
      return true;
    }
    if (!canClear()) {
      return false;
    }
    this.temporarySessionController.clearTerminalError(target.sessionId);
    this.temporarySessionController.setTemporaryStatus(
      target.sessionId,
      "Idle",
      undefined,
      undefined,
      true,
    );
    return true;
  }

  private messageDispatchTargetsForProject(
    projectId: string,
  ): MessageDispatchTarget[] {
    const project = findProjectById(this.state.projects, projectId);
    return (
      project?.agents.map((agent): MessageDispatchTarget => ({
        kind: "agent",
        projectId,
        agentId: agent.id,
      })) ?? []
    );
  }

  private messageDispatchTargetsForCurrentState(): MessageDispatchTarget[] {
    return [
      ...this.state.projects.flatMap((project) =>
        project.agents.map((agent): MessageDispatchTarget => ({
          kind: "agent",
          projectId: project.id,
          agentId: agent.id,
        })),
      ),
      ...(this.state.temporarySessions ?? []).map(
        (session): MessageDispatchTarget => ({
          kind: "temporary-session",
          sessionId: session.id,
        }),
      ),
    ];
  }

  private createProjectLifecycleControllerHost(): ProjectLifecycleControllerHost {
    return {
      getProject: (projectId) =>
        findProjectById(this.state.projects, projectId),
      getPersistedProject: (projectId) =>
        this.persistedState.projects.find(
          (project) => project.id === projectId,
        ),
      hasPersistedProjectName: (nameKey) =>
        this.persistedState.projects.some(
          (project) => projectNameKey(project.name) === nameKey,
        ),
      findPersistedProjectByCanonicalRoot: (canonicalRoot) =>
        this.findPersistedProjectByCanonicalRoot(canonicalRoot),
      commitImportedProject: (input) => this.commitImportedProject(input),
      commitReopenedProject: (input) => this.commitReopenedProject(input),
      commitProjectClosed: (projectId) => this.commitProjectClosed(projectId),
      rollbackProjectClose: (commit) => this.rollbackProjectClose(commit),
      releaseProjectCloseCommit: (commitId) => {
        if (commitId) this.projectCloseCommitIdentitiesById.delete(commitId);
      },
      getProjectAgent: (projectId, agentId) =>
        findProjectById(this.state.projects, projectId)?.agents.find(
          (agent) => agent.id === agentId,
        ),
      waitForAgentTurnTerminal: (projectId, agentId, turnId, cancellation) =>
        this.waitForOwnerTurnTerminalForProject(
          projectId,
          agentId,
          turnId,
          cancellation,
        ),
      resumeOwnerThread: (projectId, owner, options) =>
        this.ownerRecoveryController.resumeOwner(
          projectId,
          {
            id: owner.id,
            recoveryError: owner.recoveryError,
            developerContext: owner.developerContext,
            name: owner.name,
            prompt: owner.prompt,
            branch: owner.branch,
            worktreePath: owner.worktreePath,
            threadId: owner.threadId,
            model: owner.model,
            runtimeKind: owner.runtimeKind,
            protocolRef: owner.protocolRef,
          },
          options,
        ),
      resumeWorkerThread: (projectId, worker, options) =>
        this.workerController.resumeWorker(projectId, worker, options),
      canResumeRuntimeKind: (runtimeKind) =>
        this.runtimeKind !== "protocol" || runtimeKind === "protocol",
      refreshImportedProject: async (projectId) => {
        await this.projectGitMemoryController.refreshProjectMemory(projectId);
        return this.projectGitMemoryController.refreshProjectGitStatus(
          projectId,
        );
      },
      ensureProjectDefaultBranch: (projectId) =>
        this.ensureProjectDefaultBranch(projectId),
      pauseQueuedMessagesForProject: (projectId) =>
        this.messageDispatchController.pausePendingTargets(
          this.messageDispatchTargetsForProject(projectId),
          "closing",
        ),
      acquireAppServer: async (): Promise<ProjectLifecycleAppServerLease> => {
        const transport = await this.ensureAppServer();
        return {
          request: (method, params) => transport.request(method, params),
        };
      },
      isShuttingDown: () => this.shuttingDown,
      now: () => this.now(),
      log: (record) => this.log(record),
    };
  }

  private createProjectGitMemoryControllerHost(): ProjectGitMemoryControllerHost {
    return {
      listProjects: () => this.state.projects,
      getProject: (projectId) =>
        findProjectById(this.state.projects, projectId),
      applyProjectMemorySnapshot: (projectId, nodes, forceEmit) =>
        this.applyProjectMemorySnapshot(projectId, nodes, forceEmit),
      applyProjectGitSnapshot: (
        projectId,
        gitStatus,
        agentWorktreeStatuses,
        retainedWorktreeStatuses,
      ) =>
        this.applyProjectGitSnapshot(
          projectId,
          gitStatus,
          agentWorktreeStatuses,
          retainedWorktreeStatuses,
        ),
    };
  }

  private async commitImportedProject(input: {
    project: Project;
    persistedProject: PersistedProjectV1;
    browserActiveProjectId: string;
  }): Promise<void> {
    await this.persistStateUpdate((state) => ({
      ...state,
      projects: [...state.projects, input.persistedProject],
    }));
    this.state = {
      ...this.state,
      projects: [...this.state.projects, input.project],
      activeProjectId: input.browserActiveProjectId,
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: input.project,
    });
  }

  private async commitReopenedProject(input: {
    projectId: string;
    project: Project;
    persistedActiveProjectId: string;
  }): Promise<void> {
    await this.persistStateUpdate((state) => ({
      ...state,
      activeProjectId: input.persistedActiveProjectId,
      projects: state.projects.map((project) =>
        project.id === input.projectId ? { ...project, open: true } : project,
      ),
    }));
    this.state = {
      ...this.state,
      activeProjectId: input.projectId,
      projects: updateProject(
        this.state.projects,
        input.projectId,
        () => input.project,
      ),
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: input.project,
    });
  }

  private async commitProjectClosed(
    projectId: string,
  ): Promise<ProjectCloseCommit> {
    const persistedProject = this.persistedState.projects.find(
      (project) => project.id === projectId,
    );
    const browserProject = findProjectById(this.state.projects, projectId);
    if (!persistedProject || !browserProject) {
      throw new Error("Project disappeared during close");
    }

    const previousPersistedOpen = persistedProject.open;
    const previousBrowserOpen = browserProject.open;
    const previousPersistedActiveProjectId =
      this.persistedState.activeProjectId;
    const previousBrowserActiveProjectId = this.state.activeProjectId;
    let closeSetPersistedActiveProjectId = "";

    try {
      await this.persistStateUpdate((state) => {
        const nextProjects = state.projects.map((entry) =>
          entry.id === projectId ? { ...entry, open: false } : entry,
        );
        closeSetPersistedActiveProjectId = pickActiveProjectId(
          nextProjects,
          this.state.activeProjectId === projectId
            ? undefined
            : this.state.activeProjectId,
        );
        return {
          ...state,
          activeProjectId: closeSetPersistedActiveProjectId,
          projects: nextProjects,
        };
      });
    } catch (error) {
      try {
        await this.persist();
      } catch (rollbackError) {
        Object.defineProperty(rollbackError, "projectCloseRecovery", {
          value: true,
          enumerable: false,
        });
        throw rollbackError;
      }
      throw error;
    }

    if (
      !this.projectLifecycleController.isProjectCloseCommitAllowed(projectId)
    ) {
      try {
        await this.persistStateUpdate((state) =>
          restorePersistedProjectClose(state, {
            projectId,
            previousOpen: previousPersistedOpen,
            previousActiveProjectId: previousPersistedActiveProjectId,
            restoreActiveProjectId:
              state.activeProjectId === closeSetPersistedActiveProjectId,
            onlyIfClosed: true,
          }),
        );
      } catch (error) {
        if (error instanceof Error) {
          Object.defineProperty(error, "projectCloseRecovery", {
            value: true,
            enumerable: false,
          });
        }
        throw error;
      }
      const cancellation = new Error("Project close cancelled");
      Object.defineProperty(cancellation, "projectCloseCancelled", {
        value: true,
        enumerable: false,
      });
      throw cancellation;
    }

    const currentProject = findProjectById(this.state.projects, projectId);
    if (!currentProject) {
      throw new Error("Project disappeared during close");
    }
    const nextProject = setProjectOpen(currentProject, false);
    const nextProjects = updateProject(
      this.state.projects,
      projectId,
      () => nextProject,
    );
    const closeSetBrowserActiveProjectId = pickActiveProjectId(
      nextProjects,
      this.state.activeProjectId === projectId
        ? undefined
        : this.state.activeProjectId,
    );
    this.state = {
      ...this.state,
      activeProjectId: closeSetBrowserActiveProjectId,
      projects: nextProjects,
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: nextProject,
    });

    for (const [commitId, identity] of this.projectCloseCommitIdentitiesById) {
      if (identity.projectId === projectId) {
        this.projectCloseCommitIdentitiesById.delete(commitId);
      }
    }
    let commitId = randomUUID();
    while (this.projectCloseCommitIdentitiesById.has(commitId)) {
      commitId = randomUUID();
    }
    const closedPersistedProject = this.persistedState.projects.find(
      (project) => project.id === projectId,
    );
    if (!closedPersistedProject) {
      throw new Error("Persisted project disappeared during close");
    }
    this.projectCloseCommitIdentitiesById.set(commitId, {
      projectId,
      persistedProject: closedPersistedProject,
      browserProject: nextProject,
    });
    return {
      commitId,
      projectId,
      previousPersistedOpen,
      previousBrowserOpen,
      previousPersistedActiveProjectId,
      previousBrowserActiveProjectId,
      committedOpen: false,
      closeSetPersistedActiveProjectId,
      closeSetBrowserActiveProjectId,
    };
  }

  private async rollbackProjectClose(
    commit: ProjectCloseCommit,
  ): Promise<boolean> {
    const identity = this.projectCloseCommitIdentitiesById.get(commit.commitId);
    const currentPersistedProject = this.persistedState.projects.find(
      (project) => project.id === commit.projectId,
    );
    const currentBrowserProject = findProjectById(
      this.state.projects,
      commit.projectId,
    );
    if (
      !identity ||
      identity.projectId !== commit.projectId ||
      !currentPersistedProject ||
      !currentBrowserProject ||
      currentPersistedProject !== identity.persistedProject ||
      currentBrowserProject !== identity.browserProject ||
      currentPersistedProject.open !== commit.committedOpen ||
      currentBrowserProject.open !== commit.committedOpen
    ) {
      return false;
    }

    const shouldRestorePersistedActive =
      this.persistedState.activeProjectId ===
      commit.closeSetPersistedActiveProjectId;
    const shouldRestoreBrowserActive =
      this.state.activeProjectId === commit.closeSetBrowserActiveProjectId;
    await this.persistStateUpdate((state) =>
      restorePersistedProjectClose(state, {
        projectId: commit.projectId,
        previousOpen: commit.previousPersistedOpen,
        previousActiveProjectId: commit.previousPersistedActiveProjectId,
        restoreActiveProjectId: shouldRestorePersistedActive,
        onlyIfClosed: false,
      }),
    );

    const restoredBrowserProject = restoreProjectOpen(
      currentBrowserProject,
      commit.previousBrowserOpen,
    );
    this.state = {
      ...this.state,
      activeProjectId: shouldRestoreBrowserActive
        ? commit.previousBrowserActiveProjectId
        : this.state.activeProjectId,
      projects: updateProject(
        this.state.projects,
        commit.projectId,
        () => restoredBrowserProject,
      ),
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: restoredBrowserProject,
    });
    this.projectCloseCommitIdentitiesById.delete(commit.commitId);
    return true;
  }

  private applyProjectMemorySnapshot(
    projectId: string,
    nodes: Project["memory"],
    forceEmit: boolean,
  ): Project | undefined {
    const currentProject = findProjectById(this.state.projects, projectId);
    if (!currentProject) return undefined;
    const folderIds = new Set(
      nodes.flatMap(function collectFolderIds(node): string[] {
        if (node.type !== "folder") return [];
        return [node.id, ...node.children.flatMap(collectFolderIds)];
      }),
    );
    const nextProject: Project = {
      ...currentProject,
      memory: nodes,
      expandedFolderIds: currentProject.expandedFolderIds.filter((id) =>
        folderIds.has(id),
      ),
      memoryRevision: (currentProject.memoryRevision ?? 0) + 1,
    };
    if (
      !forceEmit &&
      sameJsonValue(currentProject.memory, nextProject.memory) &&
      sameJsonValue(
        currentProject.expandedFolderIds,
        nextProject.expandedFolderIds,
      )
    ) {
      return currentProject;
    }
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        projectId,
        () => nextProject,
      ),
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: nextProject,
    });
    return nextProject;
  }

  private applyProjectGitSnapshot(
    projectId: string,
    gitStatus: GitCheckoutStatus,
    agentWorktreeStatuses: ReadonlyMap<string, GitCheckoutStatus>,
    retainedWorktreeStatuses: readonly (GitCheckoutStatus | undefined)[],
  ): Project | undefined {
    const currentProject = findProjectById(this.state.projects, projectId);
    if (!currentProject) return undefined;
    if (!sameJsonValue(currentProject.gitStatus, gitStatus)) {
      this.invalidateOwnerDiffReviews(projectId);
    }
    for (const agent of currentProject.agents) {
      const status = agentWorktreeStatuses.get(agent.id);
      if (status && !sameJsonValue(agent.worktreeStatus, status)) {
        this.invalidateOwnerDiffReviews(projectId, agent.id);
      }
    }
    const nextProject: Project = {
      ...currentProject,
      gitStatus,
      agents: currentProject.agents.map((agent) => {
        const status = agentWorktreeStatuses.get(agent.id);
        return status ? { ...agent, worktreeStatus: status } : agent;
      }),
      retainedWorktrees: (currentProject.retainedWorktrees ?? []).map(
        (worktree, index) => ({
          ...worktree,
          status: retainedWorktreeStatuses[index],
        }),
      ),
    };
    if (
      sameJsonValue(currentProject.gitStatus, nextProject.gitStatus) &&
      sameJsonValue(
        currentProject.agents.map((agent) => agent.worktreeStatus),
        nextProject.agents.map((agent) => agent.worktreeStatus),
      ) &&
      sameJsonValue(
        currentProject.retainedWorktrees,
        nextProject.retainedWorktrees,
      )
    ) {
      return currentProject;
    }
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        projectId,
        () => nextProject,
      ),
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: nextProject,
    });
    return nextProject;
  }

  private createTemporarySessionControllerHost(): TemporarySessionControllerHost {
    const queue: TemporarySessionQueueAdapter = {
      listQueuedMessages: (sessionId) =>
        this.messageDispatchController.queuedMessagesForTarget({
          kind: "temporary-session",
          sessionId,
        }),
      findPersistedQueuedMessage: (clientUserMessageId) =>
        this.messageDispatchController.findPersistedQueuedMessage(
          clientUserMessageId,
        ),
      findPersistedUserMessageOutcome: (clientUserMessageId) =>
        this.messageDispatchController.findPersistedUserMessageOutcome(
          clientUserMessageId,
        ),
      messageTargetMatches: (record, target) =>
        this.messageDispatchController.messageTargetMatches(record, {
          target: {
            kind: "temporary-session",
            sessionId: target.sessionId,
          },
          body: target.body,
          inlineImages: target.inlineImages,
          inputKind: target.inputKind,
          dispatchMode: target.dispatchMode,
        }),
      restoreQueuedTemporaryMessage: (record, error) =>
        this.messageDispatchController.restoreQueuedTemporaryMessage(
          record,
          error,
        ),
      queuedMessageResponse: (record) =>
        this.messageDispatchController.queuedMessageResponse(record),
      persistedOutcomeResponse: (record) =>
        this.messageDispatchController.persistedOutcomeResponse(record),
      pauseTarget: (sessionId, source) =>
        this.messageDispatchController.pauseTarget(
          {
            kind: "temporary-session",
            sessionId,
          },
          source,
        ),
      resumeTarget: (sessionId) =>
        this.messageDispatchController.resumeTarget({
          kind: "temporary-session",
          sessionId,
        }),
      enqueueMessage: (record) =>
        this.messageDispatchController.enqueueMessage(record),
      persistAcceptedUserMessage: (outcome) =>
        this.messageDispatchController.persistAcceptedUserMessage(outcome),
      finalizeAcceptedMessages: (sessionId) =>
        this.messageDispatchController.finalizePendingAcceptedMessagesForTarget(
          {
            kind: "temporary-session",
            sessionId,
          },
        ),
      dispatchNextQueuedMessage: (sessionId) => {
        void this.messageDispatchController.maybeDispatchNextQueuedMessage({
          kind: "temporary-session",
          sessionId,
        });
      },
    };

    return {
      getTemporarySessions: () => this.state.temporarySessions ?? [],
      getTemporarySessionById: (sessionId) =>
        this.findTemporarySessionById(sessionId),
      getTemporarySessionByThreadId: (threadId) =>
        this.findTemporarySessionByThreadId(threadId),
      getPersistedTemporarySessionById: (sessionId) =>
        this.findPersistedTemporarySessionById(sessionId),
      getPersistedTemporarySessionByCreateId: (
        clientCreateTemporarySessionId,
      ) =>
        this.findPersistedTemporarySessionByCreateId(
          clientCreateTemporarySessionId,
        ),
      replaceTemporarySessions: (sessions) =>
        this.setTemporarySessions(sessions),
      emitTemporarySession: (sessionId) => this.emitTemporarySession(sessionId),
      emitTemporaryTurnUpdate: (sessionId, items) =>
        this.emitTemporaryTurnUpdate(sessionId, items),
      emitTemporaryHistoryReplaced: (sessionId) =>
        this.emitTemporaryHistoryReplaced(sessionId),
      updateTemporarySession: (sessionId, patch, emit = true) =>
        this.updateTemporarySession(
          sessionId,
          (current) => {
            const mergedConversation = patch.mergeTimelineItems
              ? patch.mergeTimelineItems.reduce(
                  (nextConversation, item) =>
                    upsertTimelineItem(nextConversation, item),
                  current.conversation,
                )
              : current.conversation;
            const threadChanged =
              patch.threadId !== undefined &&
              patch.threadId !== current.threadId;
            const conversation = threadChanged
              ? this.clearConversationTokenUsage(mergedConversation)
              : mergedConversation;
            return {
              ...current,
              ...(patch.status === undefined ? {} : { status: patch.status }),
              ...(patch.open === undefined ? {} : { open: patch.open }),
              ...(patch.threadId === undefined
                ? {}
                : { threadId: patch.threadId }),
              ...(patch.effectivePolicy === undefined
                ? {}
                : { effectivePolicy: patch.effectivePolicy }),
              ...(patch.activeTurnId === undefined
                ? {}
                : { activeTurnId: patch.activeTurnId ?? undefined }),
              ...(patch.activeTurnStartedAt === undefined
                ? patch.activeTurnId === undefined
                  ? {}
                  : {
                      activeTurnStartedAt:
                        patch.activeTurnId === null
                          ? undefined
                          : patch.activeTurnId === current.activeTurnId
                            ? current.activeTurnStartedAt
                            : undefined,
                    }
                : {
                    activeTurnStartedAt: patch.activeTurnStartedAt ?? undefined,
                  }),
              ...(patch.runtimeError === undefined
                ? {}
                : { runtimeError: patch.runtimeError ?? undefined }),
              updatedAt: patch.updatedAt,
              conversation,
            };
          },
          emit,
        ),
      upsertTemporaryConversationItem: (sessionId, item) =>
        this.upsertTemporaryConversationItem(sessionId, item),
      projectUserMessageEcho: (sessionId, item) =>
        this.projectTemporaryMessageEcho(sessionId, item),
      updateTemporaryConversationItem: (sessionId, itemId, updater, delta) =>
        this.updateTemporaryConversationItem(sessionId, itemId, updater, delta),
      removeTemporaryConversationItem: (sessionId, itemId) =>
        this.removeTemporaryConversationItem(sessionId, itemId),
      emitTemporaryActionResolved: (sessionId, conversationId, actionId) =>
        this.emit({
          revision: this.state.revision,
          type: "action.resolved",
          sessionId,
          conversationId,
          actionId,
        }),
      appendPersistedTemporarySession: (session) =>
        this.persistStateUpdate((state) => ({
          ...state,
          temporarySessions: [...(state.temporarySessions ?? []), session],
        })),
      updatePersistedTemporarySession: (sessionId, patch) =>
        this.persistStateUpdate((state) => ({
          ...state,
          temporarySessions: (state.temporarySessions ?? []).map((session) =>
            session.id === sessionId ? { ...session, ...patch } : session,
          ),
        })),
      acquireAppServer: async () => {
        const transport = await this.ensureAppServer();
        return {
          request: (method, params) => transport.request(method, params),
          isCurrent: () =>
            !this.shuttingDown &&
            !this.appServerFailed &&
            this.appServer === transport,
        };
      },
      assertAppServerAvailable: () => {
        if (!this.appServer) {
          throw new Error(this.appServerUnavailableMessage());
        }
      },
      isShuttingDown: () => this.shuttingDown,
      assertAcceptingRequests: () => this.assertRuntimeAcceptingRequests(),
      resolveTemporaryModelSettings: (model, effort) =>
        resolveCreateOwnerSettings(
          this.state.runtime.modelCatalog,
          model,
          effort,
        ),
      resolveTemporarySessionPrompt: async (input) => {
        const workerProfilePrompt =
          input.presetKind === "worker"
            ? (await this.workerPresetCatalog.get(input.presetId))?.prompt
            : undefined;
        if (input.presetKind === "worker" && !workerProfilePrompt) {
          throw new Error("Unknown worker preset: " + input.presetId);
        }
        return resolveTemporarySessionPrompt({
          ...input,
          ...(workerProfilePrompt ? { workerProfilePrompt } : {}),
        });
      },
      getActiveTurnId,
      createTransportFailureActivity: (sessionId, message) =>
        createTransportFailureActivity(sessionId, message),
      now: () => this.now(),
      createDeferredPromise: <T>() => createDeferredPromise<T>(),
      log: (record) => this.log(record),
      buildMessageImageInput: (conversationId, body, inlineImages) =>
        this.buildConversationMessageImageInput(
          conversationId,
          body,
          inlineImages,
        ),
      validateMessageImages: (conversationId, body, inlineImages) =>
        this.validateConversationMessageImages(
          conversationId,
          body,
          inlineImages,
        ),
      promoteMessageImages: (conversationId, body, inlineImages) =>
        this.promoteConversationMessageImages(
          conversationId,
          body,
          inlineImages,
        ),
      removeMessageImageDrafts: (conversationId, inlineImages) =>
        this.removeConversationMessageImageDrafts(conversationId, inlineImages),
      queue,
    };
  }

  static async create(options: CoordinatorOptions = {}): Promise<Coordinator> {
    const runtime = new Coordinator(options);
    await runtime.start();
    return runtime;
  }

  subscribe(listener: (event: CoordinatorEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  createTerminalSession(): TerminalSessionId {
    return this.terminalSessionManager.createSession();
  }

  attachTerminalSession(
    sessionId: TerminalSessionId,
    listener: (message: TerminalServerMessage) => void,
  ): () => void {
    return this.terminalSessionManager.attach(sessionId, listener);
  }

  handleTerminalClientMessage(
    sessionId: TerminalSessionId,
    message: TerminalClientMessage,
  ): void {
    this.terminalSessionManager.handleClientMessage(sessionId, message);
  }

  closeTerminalSession(sessionId: TerminalSessionId): void {
    this.terminalSessionManager.closeSession(sessionId);
  }

  snapshot(): BrowserState {
    return this.state;
  }

  setMcpEndpoint(endpoint: string): void {
    this.mcpBridgeController.setEndpoint(endpoint);
  }

  async handleMcpBridgeRequest(token: string, body: unknown): Promise<unknown> {
    return this.mcpBridgeController.handleBridgeRequest(token, body);
  }

  async logMcpBridgeRequestFailure(
    token: string,
    body: unknown,
    requestId: string,
    error: unknown,
  ): Promise<void> {
    await this.mcpBridgeController.logRequestFailure(
      token,
      body,
      requestId,
      error,
    );
  }

  private async persistSubmittedArtifact(
    projectId: string,
    workerId: string,
    metadata: ArtifactDocumentMetadata,
  ): Promise<void> {
    await this.persistStateUpdate((state) => ({
      ...state,
      projects: state.projects.map((entry) =>
        entry.id !== projectId
          ? entry
          : {
              ...entry,
              workers: (entry.workers ?? []).map((candidate) =>
                candidate.id !== workerId
                  ? candidate
                  : {
                      ...candidate,
                      artifacts: [
                        ...(candidate.artifacts ?? []).filter(
                          (artifact) =>
                            artifact.documentName !== metadata.documentName,
                        ),
                        metadata,
                      ],
                    },
              ),
            },
      ),
    }));
    const nextProject = findProjectById(this.state.projects, projectId);
    if (!nextProject) return;
    const nextWorker = nextProject.workers?.find(
      (candidate) => candidate.id === workerId,
    );
    if (!nextWorker) return;
    const nextArtifacts = [
      ...(nextWorker.artifacts ?? []).filter(
        (artifact) => artifact.documentName !== metadata.documentName,
      ),
      metadata,
    ];
    this.state = {
      ...this.state,
      projects: updateProject(this.state.projects, projectId, (current) => ({
        ...current,
        workers: (current.workers ?? []).map((candidate) =>
          candidate.id === workerId
            ? { ...candidate, artifacts: nextArtifacts }
            : candidate,
        ),
      })),
      revision: this.nextRevision(),
    };
    this.emitProject(projectId);
  }

  async submitArtifact(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
    path: string,
  ): Promise<ArtifactDocumentMetadata> {
    this.assertRuntimeAcceptingRequests();
    return this.artifactService.submit(
      projectId,
      ownerId,
      workerId,
      workerName,
      path,
    );
  }

  async listArtifacts(
    projectId: string,
    ownerId: string | undefined,
    workerName: string | undefined,
    archived: boolean,
  ): Promise<ArtifactListEntry[]> {
    this.assertRuntimeAcceptingRequests();
    return this.artifactService.list(projectId, ownerId, workerName, archived);
  }

  async readArtifact(
    projectId: string,
    ownerId: string | undefined,
    reference: string,
  ): Promise<ArtifactDocumentContent> {
    this.assertRuntimeAcceptingRequests();
    return this.artifactService.read(projectId, ownerId, reference);
  }

  private findTemporarySessionById(
    sessionId: string,
  ): TemporarySession | undefined {
    return (this.state.temporarySessions ?? []).find(
      (session) => session.id === sessionId,
    );
  }

  private findPersistedTemporarySessionById(
    sessionId: string,
  ): PersistedTemporarySessionV1 | undefined {
    return this.persistedState.temporarySessions?.find(
      (session) => session.id === sessionId,
    );
  }

  private findPersistedTemporarySessionByCreateId(
    clientCreateTemporarySessionId: string,
  ): PersistedTemporarySessionV1 | undefined {
    return this.persistedState.temporarySessions?.find(
      (session) =>
        session.clientCreateTemporarySessionId ===
        clientCreateTemporarySessionId,
    );
  }

  private findTemporarySessionByThreadId(
    threadId: string,
  ): TemporarySession | undefined {
    const matches = (this.state.temporarySessions ?? []).filter(
      (session) => session.threadId === threadId,
    );
    return matches.length === 1 ? matches[0] : undefined;
  }

  private setTemporarySessions(sessions: Array<TemporarySession>): void {
    this.state = {
      ...this.state,
      temporarySessions: sessions,
      revision: this.nextRevision(),
    };
  }

  private emitTemporarySession(sessionId: string): void {
    const session = this.findTemporarySessionById(sessionId);
    if (!session) {
      return;
    }

    this.emit({
      revision: this.state.revision,
      type: "temporarySession.upserted",
      sessionId,
      session,
    });
  }

  private emitTemporaryTurnUpdate(
    sessionId: string,
    items: readonly TimelineItem[],
  ): void {
    const session = this.findTemporarySessionById(sessionId);
    if (!session || items.length === 0) {
      return;
    }
    const temporarySession: TemporarySessionTurnState = {
      id: session.id,
      open: session.open,
      status: session.status,
      activeTurnId: session.activeTurnId ?? null,
      activeTurnStartedAt: session.activeTurnStartedAt ?? null,
      runtimeError: session.runtimeError ?? null,
      updatedAt: session.updatedAt,
    };
    const revision = this.nextRevision();
    this.state = { ...this.state, revision };
    this.emit({
      revision,
      type: "turn.updated",
      sessionId,
      conversationId: session.conversation.id,
      temporarySession,
      items: [...items],
      removedItemIds: [],
    });
  }

  private emitTemporaryHistoryReplaced(sessionId: string): void {
    const session = this.findTemporarySessionById(sessionId);
    if (!session) {
      return;
    }
    this.emitConversationHistoryReplaced({
      sessionId,
      conversationId: session.conversation.id,
    });
  }

  private updateTemporarySession(
    sessionId: string,
    updater: (session: TemporarySession) => TemporarySession,
    emit = true,
  ): TemporarySession | undefined {
    const current = this.findTemporarySessionById(sessionId);
    if (!current) {
      return undefined;
    }

    const next = updater(current);
    if (sameJsonValue(current, next)) {
      return current;
    }

    this.setTemporarySessions(
      (this.state.temporarySessions ?? []).map((session) =>
        session.id === sessionId ? next : session,
      ),
    );
    if (emit) {
      this.emitTemporarySession(sessionId);
    }
    return next;
  }

  private upsertTemporaryConversationItem(
    sessionId: string,
    item: TimelineItem,
  ): void {
    const session = this.findTemporarySessionById(sessionId);
    if (!session) {
      return;
    }
    const mergedItem = this.mergeTimelineActivityItem(
      session.conversation.timelineItems ?? session.conversation.messages,
      item,
    );
    const items = this.projectTemporaryMessageEcho(sessionId, mergedItem);
    for (const projected of items) {
      this.updateTemporarySession(
        sessionId,
        (current) => ({
          ...current,
          updatedAt: nowIso(this.now),
          conversation: upsertTimelineItem(current.conversation, projected),
        }),
        false,
      );
      const current = this.findTemporarySessionById(sessionId);
      if (!current) return;
      this.emit({
        revision: this.state.revision,
        type:
          projected.kind === "action" ? "action.changed" : "timeline.upserted",
        sessionId,
        conversationId: current.conversation.id,
        item: projected,
      });
    }
  }

  private projectTemporaryMessageEcho(
    sessionId: string,
    item: TimelineItem,
  ): TimelineItem[] {
    const session = this.findTemporarySessionById(sessionId);
    if (!session) return [];
    return expandUserMessageEcho({
      item,
      attempts: this.persistedState.userMessageAttempts ?? [],
      queuedMessages: this.persistedState.queuedMessages ?? [],
      outcomes: this.persistedState.userMessageOutcomes ?? [],
      timelineItems:
        session.conversation.timelineItems ?? session.conversation.messages,
    }).map((entry) => this.messageWithPersistedSource(entry));
  }

  private updateTemporaryConversationItem(
    sessionId: string,
    itemId: string,
    updater: (item: TimelineItem) => TimelineItem,
    delta?: string,
  ): TimelineItem | undefined {
    let nextItem: TimelineItem | undefined;
    this.updateTemporarySession(
      sessionId,
      (session) => ({
        ...session,
        updatedAt: nowIso(this.now),
        conversation: updateTimelineItem(
          session.conversation,
          itemId,
          (item) => {
            nextItem = updater(item);
            return nextItem;
          },
        ),
      }),
      false,
    );
    const session = this.findTemporarySessionById(sessionId);
    if (session && nextItem) {
      if (nextItem.kind === "message" && delta !== undefined) {
        this.emit({
          revision: this.state.revision,
          type: "timeline.delta",
          sessionId,
          conversationId: session.conversation.id,
          itemId,
          delta,
        });
      } else {
        this.emit({
          revision: this.state.revision,
          type:
            nextItem.kind === "action" ? "action.changed" : "timeline.upserted",
          sessionId,
          conversationId: session.conversation.id,
          item: nextItem,
        });
      }
    }
    return nextItem;
  }

  private removeTemporaryConversationItem(
    sessionId: string,
    itemId: string,
  ): void {
    this.updateTemporarySession(sessionId, (session) => ({
      ...session,
      updatedAt: nowIso(this.now),
      conversation: rebuildConversationMessages({
        ...session.conversation,
        timelineItems: (session.conversation.timelineItems ?? []).filter(
          (item) =>
            item.kind !== "message" ||
            (item.id !== itemId && item.clientUserMessageId !== itemId),
        ),
      }),
    }));
  }

  async createTemporarySession(
    request: CreateTemporarySessionRequest,
    context: RequestContext = {},
  ): Promise<CreateTemporarySessionResponse> {
    return this.temporarySessionController.createTemporarySession(
      request,
      context,
    );
  }

  async resumeTemporarySession(
    sessionId: string,
    request: ResumeTemporarySessionRequest,
    context: RequestContext = {},
  ): Promise<ResumeTemporarySessionResponse> {
    return this.temporarySessionController.resumeTemporarySession(
      sessionId,
      request,
      context,
    );
  }

  async sendTemporarySessionMessage(
    sessionId: string,
    request: SendTemporarySessionMessageRequest,
    context: RequestContext = {},
  ): Promise<SendTemporarySessionMessageResponse> {
    this.assertBootstrapDispatchReady();
    if (
      this.getMessageDispatchTargetSnapshot({
        kind: "temporary-session",
        sessionId,
      })?.pendingCompaction
    ) {
      throw new Error(
        "Wait for context compaction to finish before sending a message",
      );
    }
    return this.temporarySessionController.sendTemporarySessionMessage(
      sessionId,
      request,
      context,
    );
  }

  async interruptTemporarySession(
    sessionId: string,
    context: RequestContext = {},
  ): Promise<InterruptTemporarySessionResponse> {
    return this.temporarySessionController.interruptTemporarySession(
      sessionId,
      context,
    );
  }

  async closeTemporarySession(
    sessionId: string,
    request: CloseTemporarySessionRequest,
    context: RequestContext = {},
  ): Promise<CloseTemporarySessionResponse> {
    return this.temporarySessionController.closeTemporarySession(
      sessionId,
      request,
      context,
    );
  }

  async logHttpRequestFailure(
    requestId: string,
    method: string,
    path: string,
    error: unknown,
  ): Promise<void> {
    const detail =
      error instanceof Error
        ? clipText(error.message)
        : "Coordinator request failed";
    await this.log({
      severity: "error",
      component: "server",
      event: "http.request.failed",
      requestId,
      method,
      detail: clipText(path + ": " + detail),
    });
  }

  async logBackgroundStartupFailure(error: unknown): Promise<void> {
    await this.log({
      severity: "error",
      component: "server",
      event: "coordinator.start.failed",
      detail: clipText(formatAppServerError(error)),
    });
  }

  async refreshGitStatuses(): Promise<BrowserState> {
    if (this.runtimeKind === "protocol") {
      await this.refreshTrustedGitStatuses();
    } else {
      await this.projectGitMemoryController.refreshGitStatuses();
    }
    return this.state;
  }

  async refreshProjectMemory(
    projectId: string,
    forceEmit = false,
  ): Promise<Project | undefined> {
    if (
      this.runtimeKind === "protocol" &&
      !this.nativeTrustedProjectIds.has(projectId)
    ) {
      return undefined;
    }
    return this.projectGitMemoryController.refreshProjectMemory(
      projectId,
      forceEmit,
    );
  }

  async readProjectMemoryDocument(
    projectId: string,
    documentId: string,
  ): Promise<ProjectMemoryDocumentResponse> {
    this.assertProjectNativeTrust(projectId);
    return this.projectGitMemoryController.readProjectMemoryDocument(
      projectId,
      documentId,
    );
  }

  async listProjectResources(
    projectId: string,
    directoryPath: string,
  ): Promise<ProjectResourceListingResponse> {
    return listProjectResourcesFromRoot(
      this.projectForResourceRead(projectId).repoPath,
      directoryPath,
    );
  }

  async readProjectResource(
    projectId: string,
    request: ProjectResourceContentRequest,
  ): Promise<ProjectResourceReadResult> {
    return readProjectResourceFromRoot(
      this.projectForResourceRead(projectId).repoPath,
      request,
    );
  }

  async readProjectImage(
    projectId: string,
    request: ProjectResourceContentRequest,
  ): Promise<ProjectResourceReadResult> {
    this.projectForResourceRead(projectId);
    return readLocalImage(request);
  }

  async saveConversationMessageImage(
    conversationId: string,
    id: string,
    bytes: Buffer,
  ): Promise<Omit<StoredMessageImage, "path">> {
    if (!this.hasConversationId(conversationId)) {
      throw new MessageImageStoreError("not-found", "Conversation not found");
    }
    return this.messageAttachmentStore.saveDraft(conversationId, id, bytes);
  }

  async readConversationMessageImage(
    conversationId: string,
    id: string,
  ): Promise<StoredMessageImage & { bytes: Buffer }> {
    if (!this.hasConversationId(conversationId)) {
      throw new MessageImageStoreError("not-found", "Conversation not found");
    }
    try {
      return await this.messageAttachmentStore.readHistory(conversationId, id);
    } catch (error) {
      if (
        !(error instanceof MessageImageStoreError) ||
        error.code !== "not-found"
      ) {
        throw error;
      }
      return this.messageAttachmentStore.readDraft(conversationId, id);
    }
  }

  async validateConversationMessageImages(
    conversationId: string,
    body: string,
    inlineImages?: MessageImageAttachmentReference[],
  ): Promise<void> {
    if (!this.hasConversationId(conversationId)) {
      throw new MessageImageStoreError("not-found", "Conversation not found");
    }
    if (!inlineImages?.length) return;
    await validateMessageImageReferences({
      body,
      inlineImages,
      resolveImage: async (id) => {
        try {
          return await this.messageAttachmentStore.resolveHistory(
            conversationId,
            id,
          );
        } catch (error) {
          if (
            !(error instanceof MessageImageStoreError) ||
            error.code !== "not-found"
          ) {
            throw error;
          }
          return this.messageAttachmentStore.resolveDraft(conversationId, id);
        }
      },
    });
  }

  async promoteConversationMessageImages(
    conversationId: string,
    body: string,
    inlineImages?: MessageImageAttachmentReference[],
  ): Promise<void> {
    if (!this.hasConversationId(conversationId)) {
      throw new MessageImageStoreError("not-found", "Conversation not found");
    }
    if (!inlineImages?.length) return;
    const images = await validateMessageImageReferences({
      body,
      inlineImages,
      resolveImage: async (id) => {
        try {
          return await this.messageAttachmentStore.resolveHistory(
            conversationId,
            id,
          );
        } catch (error) {
          if (
            !(error instanceof MessageImageStoreError) ||
            error.code !== "not-found"
          ) {
            throw error;
          }
          return this.messageAttachmentStore.resolveDraft(conversationId, id);
        }
      },
    });
    for (const image of images) {
      await this.messageAttachmentStore.promote(conversationId, image.id);
    }
  }

  async removeConversationMessageImageDrafts(
    conversationId: string,
    inlineImages?: readonly MessageImageAttachmentReference[],
  ): Promise<void> {
    for (const image of inlineImages ?? []) {
      try {
        await this.messageAttachmentStore.removeDraft(conversationId, image.id);
      } catch (error) {
        await this.log({
          severity: "warn",
          component: "runtime",
          event: "message.image.draft.cleanup.failed",
          itemId: image.id,
          detail:
            error instanceof Error
              ? error.message
              : "Message image draft cleanup failed",
        });
      }
    }
  }

  async buildConversationMessageImageInput(
    conversationId: string,
    body: string,
    inlineImages?: MessageImageAttachmentReference[],
  ): Promise<Record<string, unknown>[]> {
    if (!this.hasConversationId(conversationId)) {
      throw new MessageImageStoreError("not-found", "Conversation not found");
    }
    return buildMessageAppServerInput({
      body,
      inlineImages,
      resolveImage: (id) =>
        this.messageAttachmentStore.resolveHistory(conversationId, id),
    });
  }

  private hasConversationId(conversationId: string): boolean {
    return (
      this.state.projects.some((project) =>
        project.conversations.some(
          (conversation) => conversation.id === conversationId,
        ),
      ) ||
      (this.state.temporarySessions ?? []).some(
        (session) => session.conversation.id === conversationId,
      )
    );
  }

  async readProjectTextReference(
    projectId: string,
    request: ProjectResourceContentRequest,
  ): Promise<ProjectResourceReadResult> {
    const project = this.projectForResourceRead(projectId);
    const ownerRoots = project.agents
      .filter((agent) => agent.kind === "owner" && agent.origin === "live")
      .flatMap((owner) => [
        ...(owner.worktreePath ? [owner.worktreePath] : []),
        this.temporaryDocumentStore.ownerDirectory(projectId, owner.id),
      ]);
    return readLocalTextResource(request, [
      project.repoPath,
      ...ownerRoots,
      tmpdir(),
    ]);
  }

  private projectForResourceRead(projectId: string): Project {
    const project = findProjectById(this.state.projects, projectId);
    if (!project || project.origin !== "live" || !isProjectOpen(project)) {
      throw new ProjectResourceProjectNotFoundError();
    }
    this.assertProjectNativeTrust(projectId);
    return project;
  }

  private assertProjectNativeTrust(projectId: string): void {
    if (
      this.runtimeKind === "protocol" &&
      !this.nativeTrustedProjectIds.has(projectId)
    ) {
      throw new Error(
        "Project trust confirmation is required before accessing this project",
      );
    }
  }

  async refreshModelCatalog(): Promise<ModelCatalogState | undefined> {
    const appServer = this.appServer;
    if (!appServer && this.runtimeKind !== "protocol") {
      return undefined;
    }

    try {
      const catalog = await this.settingsService.loadModelCatalog();
      this.applyCatalogDefaultEfforts(catalog);
      const currentRuntime = this.state.runtime;
      const nextRuntime =
        currentRuntime.status === "error" &&
        currentRuntime.message === "Failed to load model catalog"
          ? createReadyRuntime("Coordinator ready", catalog)
          : {
              ...currentRuntime,
              modelCatalog: catalog,
            };
      if (
        currentRuntime.status !== nextRuntime.status ||
        currentRuntime.message !== nextRuntime.message ||
        currentRuntime.detail !== nextRuntime.detail ||
        !sameModelCatalog(currentRuntime.modelCatalog, catalog)
      ) {
        this.setRuntime(nextRuntime);
      }
      return catalog;
    } catch (error) {
      const safeError = getAppServerErrorInfo(
        error,
        "Unexpected app-server failure",
      );
      const visibleMessage = formatAppServerErrorInfo(safeError);
      const errorCatalog: ModelCatalogState = {
        status: "error",
        models: [],
        error: visibleMessage,
      };
      const currentRuntime = this.state.runtime;
      const nextRuntime =
        currentRuntime.status === "ready" ||
        (currentRuntime.status === "error" &&
          currentRuntime.message === "Failed to load model catalog")
          ? createRuntimeError(
              "Failed to load model catalog",
              visibleMessage,
              errorCatalog,
            )
          : {
              ...currentRuntime,
              modelCatalog: errorCatalog,
            };
      if (
        currentRuntime.status !== nextRuntime.status ||
        currentRuntime.message !== nextRuntime.message ||
        currentRuntime.detail !== nextRuntime.detail ||
        !sameModelCatalog(currentRuntime.modelCatalog, errorCatalog)
      ) {
        this.setRuntime(nextRuntime);
      }
      return undefined;
    }
  }

  async start(): Promise<void> {
    if (this.shuttingDown) {
      return this.shutdownPromise ?? Promise.resolve();
    }

    if (this.recoveryRepairPromise) return this.recoveryRepairPromise;

    if (!this.bootPromise) {
      this.bootstrapDispatchBlocked = true;
      this.bootPromise = this.boot();
    }

    return this.bootPromise;
  }

  async repairRecovery(): Promise<void> {
    this.assertRuntimeAcceptingRequests();
    if (this.recoveryRepairPromise) return this.recoveryRepairPromise;
    if (
      this.state.runtime.status !== "recovery-failed" ||
      !this.recoveryRepairCapability()
    ) {
      throw new Error("Coordinator recovery has no supported repair");
    }
    const operation = this.performRecoveryRepair();
    this.recoveryRepairPromise = operation;
    try {
      await operation;
    } finally {
      this.recoveryRepairPromise = null;
    }
  }

  private recoveryRepairCapability(): RuntimeState["repair"] {
    if (
      !this.initialMessageRepairCheckpoint ||
      !this.appServer ||
      this.appServerFailed ||
      this.shuttingDown
    )
      return undefined;
    const repairs = detectInitialMessageRepairs(this.persistedState);
    return repairs.length
      ? {
          kind: "worker-initial-message-conflict",
          messageCount: repairs.length,
        }
      : undefined;
  }

  private async performRecoveryRepair(): Promise<void> {
    await this.bootPromise?.catch(() => undefined);
    if (this.shuttingDown) return;
    this.setRuntime({
      status: "starting",
      message: "Repairing accepted message records",
    });
    try {
      let repairs: InitialMessageRepair[] = [];
      await this.persistStateUpdate((state) => {
        repairs = detectInitialMessageRepairs(state);
        if (!repairs.length)
          throw new Error("Coordinator recovery has no supported repair");
        return repairInitialMessageIdentities(state, repairs);
      });
      if (this.shuttingDown) return;
      this.messageDispatchController.forgetRecoveredAcceptedMessages(
        repairs.map((repair) => repair.record.clientUserMessageId),
      );
      for (const repair of repairs) {
        const { record } = repair;
        this.updateConversationItem(
          record.projectId!,
          record.conversationId,
          record.clientUserMessageId,
          (item) =>
            item.kind === "message"
              ? {
                  ...item,
                  id: repair.outcome.clientUserMessageId,
                  clientUserMessageId: repair.outcome.clientUserMessageId,
                  deliveryStatus: "sent",
                  deliveryError: undefined,
                  requiresRetry: undefined,
                }
              : item,
        );
        const project = findProjectById(this.state.projects, record.projectId!);
        if (project) {
          this.state = {
            ...this.state,
            revision: this.nextRevision(),
            projects: updateProject(
              this.state.projects,
              project.id,
              (entry) => ({
                ...entry,
                workers: entry.workers?.map((worker) =>
                  worker.id === record.targetId
                    ? {
                        ...worker,
                        clientCreateWorkerId: repair.clientCreateWorkerId,
                      }
                    : worker,
                ),
              }),
            ),
          };
          this.emitProject(project.id);
        }
      }
      await this.messageDispatchController.finalizeRecoveredAcceptedQueuedMessages();
      this.finishBootstrapRecovery();
      this.bootPromise = Promise.resolve();
      this.setRuntime(createReadyRuntime());
      await this.refreshModelCatalog();
    } catch (error) {
      const repair = this.recoveryRepairCapability();
      this.setRuntime({
        ...createRecoveryFailed(
          "Persisted project recovery failed",
          formatAppServerError(error),
        ),
        ...(repair ? { repair } : {}),
      });
      throw error;
    }
  }

  private finishBootstrapRecovery(): void {
    this.initialMessageRepairCheckpoint = false;
    this.bootstrapDispatchBlocked = false;
    const pending = Array.from(this.deferredOwnerRecoveryDispatches.values());
    this.deferredOwnerRecoveryDispatches.clear();
    for (const entry of pending) {
      this.registerRecoveredOwnerQueue(
        entry.target,
        entry.recoveredPauseSources,
        entry.isCurrent,
      );
    }
  }

  async shutdown(): Promise<void> {
    if (!this.shutdownPromise) {
      this.shuttingDown = true;
      this.shutdownPromise = this.performShutdown();
    }
    return this.shutdownPromise;
  }

  private async performShutdown(): Promise<void> {
    const bootPromise = this.bootPromise;
    const appServer = this.appServer;
    const pendingCloseCleanup = this.rejectPendingProjectCloses(
      "Coordinator shutdown",
    );
    const cleanupErrors: unknown[] = [];
    try {
      try {
        this.terminalSessionManager.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        appServer?.stop();
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        await this.compactionController.rejectAllPending(
          "Coordinator shutdown",
          "restore",
        );
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        this.temporarySessionController.rejectPendingOperations(
          "Coordinator shutdown",
        );
      } catch (error) {
        cleanupErrors.push(error);
      }
      const results = await Promise.allSettled([
        bootPromise?.catch(() => undefined),
        this.recoveryRepairPromise?.catch(() => undefined),
        ...pendingCloseCleanup,
        this.waitForAllProjectOperations(),
        this.temporarySessionController.waitForAllOperations(),
      ]);
      for (const result of results) {
        if (result.status === "rejected") {
          cleanupErrors.push(result.reason);
        }
      }
      try {
        await this.waitForPersistedWrites();
      } catch (error) {
        cleanupErrors.push(error);
      }
      if (cleanupErrors.length > 0) {
        throw cleanupErrors[0];
      }
    } finally {
      this.appServer = null;
      this.mcpBridgeController.discardAllBindings();
      this.projectGitMemoryController.clearMemoryOperations();
    }
  }

  private async log(record: CoordinatorLogRecord): Promise<void> {
    try {
      await this.logger.log(record);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Coordinator logger failed";
      console.error("OwnerFlow Coordinator logger failed:", message);
    }
  }

  private async boot(): Promise<void> {
    await this.messageAttachmentStore.cleanupDrafts();
    let persistedState: PersistedStateV1;
    try {
      persistedState = await this.persistedStateReader();
    } catch (error) {
      if (this.shuttingDown) {
        return;
      }
      throw error;
    }
    if (this.shuttingDown) {
      return;
    }

    if (this.runtimeKind === "app-server") {
      await migrateLegacyArtifacts(
        persistedState.projects,
        getOwnerFlowDataDir(),
        (projectId, ownerId) =>
          this.temporaryDocumentStore.ownerRoot(projectId, ownerId),
      );
    }
    if (this.shuttingDown) {
      return;
    }

    this.persistedState = persistedState;
    this.state = {
      revision: 0,
      homeDirectory: this.state.homeDirectory,
      runtime: {
        status: "starting",
        message: "Starting Coordinator",
        modelCatalog: {
          status: "loading",
          models: [],
        },
      },
      projects: [],
      activeProjectId: pickActiveProjectId(
        this.persistedState.projects,
        this.persistedState.activeProjectId,
      ),
      temporarySessions: (this.persistedState.temporarySessions ?? []).map(
        (session) =>
          this.temporarySessionController.createSessionSnapshot(session),
      ),
    };

    if (this.shuttingDown) {
      return;
    }

    if (this.runtimeKind === "protocol") {
      await this.bootNativeRuntime();
      return;
    }

    const appServer = this.createAppServer(this.createAppServerHandlers());
    if (this.shuttingDown) {
      appServer.stop();
      return;
    }
    this.appServer = appServer;

    try {
      await appServer.initialize({
        clientInfo: {
          name: "OwnerFlow Coordinator",
          title: "OwnerFlow",
          version: "0.0.0",
        },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
          mcpServerOpenaiFormElicitation: false,
          optOutNotificationMethods: null,
          extensions: null,
        },
      });
    } catch (error) {
      if (
        this.shuttingDown ||
        this.appServerFailed ||
        this.appServer !== appServer
      ) {
        return;
      }
      const visibleMessage = formatAppServerError(error);
      this.setRuntime(
        createRuntimeError(
          "Coordinator failed to initialize the App Server",
          visibleMessage,
        ),
      );
      return;
    }
    if (this.shuttingDown || this.appServer !== appServer) {
      return;
    }

    let accountResponse: unknown;
    try {
      accountResponse = await appServer.request("account/read", {});
    } catch (error) {
      if (
        this.shuttingDown ||
        this.appServerFailed ||
        this.appServer !== appServer
      ) {
        return;
      }
      const visibleMessage = formatAppServerError(error);
      this.setRuntime(
        createRuntimeError(
          "Sign in with the normal Codex client",
          visibleMessage,
        ),
      );
      await this.bootstrapPersistedProjects(false);
      return;
    }
    if (this.shuttingDown || this.appServer !== appServer) {
      return;
    }

    const ready = isAccountReady(accountResponse);
    await this.bootstrapPersistedProjects(ready);
    if (this.shuttingDown || this.appServer !== appServer) {
      return;
    }

    if (!ready) {
      this.setRuntime(
        createRuntimeError(
          "Sign in with the normal Codex client",
          "Codex account is not ready",
        ),
      );
      return;
    }

    try {
      const modelCatalog = await this.settingsService.loadModelCatalog();
      if (this.shuttingDown || this.appServer !== appServer) {
        return;
      }
      this.applyCatalogDefaultEfforts(modelCatalog);
      this.setRuntime(createReadyRuntime("Coordinator ready", modelCatalog));
    } catch (error) {
      if (
        this.shuttingDown ||
        this.appServerFailed ||
        this.appServer !== appServer
      ) {
        return;
      }
      const safeError = getAppServerErrorInfo(
        error,
        "Unexpected app-server failure",
      );
      const visibleMessage = formatAppServerErrorInfo(safeError);
      this.setRuntime(
        createRuntimeError("Failed to load model catalog", visibleMessage, {
          status: "error",
          models: [],
          error: visibleMessage,
        }),
      );
    }
  }

  private async bootNativeRuntime(): Promise<void> {
    const modelCatalog = this.loadNativeModelCatalog();
    let runtimeConfigurationError: string | undefined;
    if (modelCatalog.status !== "ready") {
      runtimeConfigurationError =
        modelCatalog.error ?? "No native Protocol models are configured";
    }

    try {
      this.nativeTrustedProjectIds.clear();
      for (const project of this.persistedState.projects) {
        if (await this.nativeTrustStore!.isTrustedRoot(project.repoRoot)) {
          this.nativeTrustedProjectIds.add(project.id);
        }
      }
    } catch (error) {
      runtimeConfigurationError =
        "Native project trust could not be loaded: " +
        formatAppServerError(error);
      this.nativeTrustedProjectIds.clear();
    }

    try {
      await this.bootstrapPersistedProjects(
        runtimeConfigurationError === undefined,
      );
    } catch {
      return;
    }
    if (this.shuttingDown || this.state.runtime.status === "recovery-failed") {
      return;
    }
    if (runtimeConfigurationError) {
      this.setRuntime(
        createRuntimeError(
          "Native Protocol configuration is unavailable",
          runtimeConfigurationError,
          modelCatalog,
        ),
      );
      return;
    }
    this.applyCatalogDefaultEfforts(modelCatalog);
    this.setRuntime(createReadyRuntime("Native Protocol ready", modelCatalog));
  }

  private loadNativeModelCatalog(): ModelCatalogState {
    try {
      this.protocolRuntime.assertConfigured();
      const capabilities = parseProtocolModelCapabilities(
        this.protocolEnv.OWNERFLOW_MODEL_CAPABILITIES,
      );
      return buildNativeModelCatalog(capabilities);
    } catch (error) {
      return {
        status: "error",
        models: [],
        error: formatAppServerError(error),
      };
    }
  }

  private async bootstrapPersistedProjects(canResume: boolean): Promise<void> {
    this.bootstrapDispatchBlocked = true;
    const nextProjects = this.persistedState.projects
      .map(createLiveProjectSkeleton)
      .map(applyInitialLiveSelection);

    this.state = {
      ...this.state,
      projects: nextProjects,
      activeProjectId: pickActiveProjectId(
        nextProjects,
        this.persistedState.activeProjectId || this.state.activeProjectId,
      ),
    };

    this.bootstrappingPersistedProjects = true;
    this.deferredOwnerRecoveryDispatches.clear();
    this.recoveredOwnerQueueStates.clear();

    let bootstrapCompleted = false;
    let finalizingAcceptedMessages = false;
    try {
      this.messageDispatchController.pausePendingTargets(
        this.messageDispatchTargetsForCurrentState(),
        "recovery",
      );
      if (this.runtimeKind === "protocol") {
        await this.refreshTrustedGitStatuses();
      } else {
        await this.refreshGitStatuses();
      }
      if (this.shuttingDown) {
        return;
      }

      if (!canResume) {
        this.messageDispatchController.restoreQueuedMessageTimeline(
          this.messageDispatchTargetsForCurrentState(),
        );
        return;
      }

      await this.projectLifecycleController.resumeOpenPersistedProjects(
        this.persistedState.projects,
      );
      if (this.shuttingDown) {
        return;
      }

      for (const session of this.persistedState.temporarySessions ?? []) {
        if (
          this.runtimeKind === "app-server" &&
          session.open !== false &&
          session.threadId
        ) {
          const recoveryError =
            await this.temporarySessionController.resumePersistedSession(
              session,
            );
          if (recoveryError) {
            this.setRuntime(
              createRecoveryFailed(
                "Temporary session recovery failed",
                recoveryError,
              ),
            );
          }
          if (this.shuttingDown) {
            return;
          }
        }
      }

      this.messageDispatchController.pausePendingTargets(
        this.messageDispatchTargetsForCurrentState(),
        "recovery",
      );
      this.messageDispatchController.restoreQueuedMessageTimeline(
        this.messageDispatchTargetsForCurrentState(),
      );
      finalizingAcceptedMessages = true;
      await this.messageDispatchController.finalizeRecoveredAcceptedQueuedMessages();
      bootstrapCompleted = true;
    } catch (error) {
      const message = formatAppServerError(error);
      this.initialMessageRepairCheckpoint =
        finalizingAcceptedMessages &&
        message ===
          "clientUserMessageId conflicts with an existing message outcome";
      const repair = this.recoveryRepairCapability();
      this.setRuntime({
        ...createRecoveryFailed("Persisted project recovery failed", message),
        ...(repair ? { repair } : {}),
      });
      throw error;
    } finally {
      this.bootstrappingPersistedProjects = false;
      if (
        this.shuttingDown ||
        (!bootstrapCompleted && !this.state.runtime.repair)
      ) {
        this.deferredOwnerRecoveryDispatches.clear();
      } else if (bootstrapCompleted) {
        this.finishBootstrapRecovery();
      }
    }
  }

  private async refreshTrustedGitStatuses(): Promise<void> {
    for (const project of this.state.projects) {
      if (!this.nativeTrustedProjectIds.has(project.id)) continue;
      await this.projectGitMemoryController.refreshProjectMemory(project.id);
      await this.projectGitMemoryController.refreshProjectGitStatus(project.id);
    }
  }

  private createAppServerHandlers(): AppServerHandlers {
    return this.appServerRouter.createHandlers();
  }

  private failActiveOwnersForAppServerFailure(message: string): void {
    this.terminalErrorByOwnerId.clear();
    this.failPendingActionsForAppServerFailure(message);
    for (const clientUserMessageId of this.pendingMessagesByClientId.keys()) {
      this.markMessageFailed(clientUserMessageId, message);
    }

    const pendingSendClientIdsByOwnerId = new Map<string, string>();
    for (const operation of this.pendingSendOperationsById.values()) {
      pendingSendClientIdsByOwnerId.set(
        operation.ownerId,
        operation.clientUserMessageId,
      );
    }
    const projection = projectTransportFailure({
      projects: this.state.projects,
      message,
      pendingSendClientIdsByOwnerId,
      createNoticeId: () => randomUUID(),
    });
    if (projection.affectedProjectIds.length === 0) {
      return;
    }

    this.state = {
      ...this.state,
      projects: projection.projects,
    };
    for (const target of projection.pausedTargets) {
      this.messageDispatchController.pauseTarget(target, "transport-failure");
    }
    for (const projectId of projection.affectedProjectIds) {
      this.state = {
        ...this.state,
        revision: this.nextRevision(),
      };
      this.emitProject(projectId);
    }

    for (const pending of projection.workerNotices) {
      void this.enqueueWorkerMessageToOwner({
        ...pending,
        body:
          "Worker turn failed because the App Server connection was lost: " +
          message,
        workerError: true,
      }).catch((error: unknown) =>
        this.log({
          severity: "error",
          component: "runtime",
          event: "worker.transport-failure.message.persist.failed",
          projectId: pending.projectId,
          ownerId: pending.ownerId,
          detail: clipText(
            error instanceof Error
              ? error.message
              : "Failed to queue Worker error",
          ),
        }),
      );
    }
  }

  private applyActiveWorkerTransportFailure(message: string): void {
    this.failActiveOwnersForAppServerFailure(message);
  }

  private rejectPendingOwnerTurns(message: string): void {
    const error = new Error(message);
    for (const waiter of this.ownerTurnWaiters.values()) {
      waiter.deferred.reject(error);
    }
    this.ownerTurnWaiters.clear();
  }

  private failPendingActionsForAppServerFailure(message: string): void {
    for (const record of [...this.pendingActionsByActionId.values()]) {
      this.updateActionStatus(record.actionId, "failed", message);
    }
    this.pendingActionsByActionId.clear();
    this.pendingActionsByRequestId.clear();
    this.temporarySessionController.failPendingActions(message);
  }

  private assertRuntimeAcceptingRequests(): void {
    if (this.shuttingDown) {
      throw new Error("Coordinator is shutting down");
    }
  }

  private bootstrapDispatchError(): string {
    return this.state.runtime.status === "recovery-failed"
      ? "Project recovery failed. Resolve the error and restart the Coordinator before sending messages."
      : "Project recovery is not complete. Try again after recovery or restart the Coordinator.";
  }

  private assertBootstrapDispatchReady(): void {
    if (this.bootstrapDispatchBlocked) {
      throw new Error(this.bootstrapDispatchError());
    }
  }

  private findPersistedOwnerById(
    ownerId: string,
  ): { project: PersistedProjectV1; owner: PersistedOwnerV1 } | undefined {
    for (const project of this.persistedState.projects) {
      const owner = project.owners.find((entry) => entry.id === ownerId);
      if (owner) {
        return { project, owner };
      }
    }

    return undefined;
  }

  private findPersistedWorkerById(
    workerId: string,
  ): { project: PersistedProjectV1; worker: PersistedWorkerV1 } | undefined {
    for (const project of this.persistedState.projects) {
      const worker = project.workers?.find((entry) => entry.id === workerId);
      if (worker) {
        return { project, worker };
      }
    }

    return undefined;
  }

  private getWorkersUsingPreset(preset: WorkerPreset): WorkerPresetUsage[] {
    const workers: WorkerPresetUsage[] = [];
    for (const project of this.state.projects) {
      const persistedWorkers = new Map(
        (
          this.persistedState.projects.find((entry) => entry.id === project.id)
            ?.workers ?? []
        ).map((worker) => [worker.id, worker]),
      );
      for (const worker of project.workers ?? []) {
        const persistedWorker = persistedWorkers.get(worker.id);
        const usesPreset = persistedWorker?.sourcePresetRecordId
          ? persistedWorker.sourcePresetRecordId === preset.recordId
          : worker.presetId === (preset.seedId ?? preset.name);
        if (usesPreset) {
          workers.push({
            projectId: project.id,
            projectName: project.name,
            workerId: worker.id,
            workerName: worker.name,
          });
        }
      }
    }
    return workers;
  }

  private findUserMessageByClientId(clientUserMessageId: string):
    | {
        project: Project;
        owner: Agent;
        conversation: Conversation;
        message: Message;
      }
    | undefined {
    for (const project of this.state.projects) {
      for (const owner of project.agents) {
        const conversation = findConversation(project, owner.conversationId);
        const message = conversation?.timelineItems?.find(
          (item): item is Message =>
            item.kind === "message" &&
            item.authorKind === "user" &&
            item.clientUserMessageId === clientUserMessageId,
        );
        if (conversation && message) {
          return { project, owner, conversation, message };
        }
      }
    }

    return undefined;
  }

  private setOwnerError(
    ownerId: string,
    message: string,
    options: { clearActiveTurnId?: boolean } = {},
  ): void {
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    if (!project) {
      return;
    }

    const nextProjects = updateProject(
      this.state.projects,
      project.id,
      (entry) => ({
        ...entry,
        agents: entry.agents.map((agent) =>
          agent.id === ownerId
            ? {
                ...agent,
                status: "Error",
                runtimeError: message,
                activeTurnId: options.clearActiveTurnId
                  ? undefined
                  : agent.activeTurnId,
                activeTurnStartedAt: options.clearActiveTurnId
                  ? undefined
                  : agent.activeTurnStartedAt,
              }
            : agent,
        ),
      }),
    );

    this.state = {
      ...this.state,
      projects: nextProjects,
      revision: this.nextRevision(),
    };
    this.emitProject(project.id);
  }

  private restoreCompactionOwnerStatus(
    ownerId: string,
    turnId: string | undefined,
    previousStatus: Agent["status"],
  ): boolean {
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    const owner = project?.agents.find((agent) => agent.id === ownerId);
    if (!project || !owner) {
      return false;
    }

    if (owner.activeTurnId && turnId && owner.activeTurnId !== turnId) {
      return false;
    }

    if (turnId) {
      const terminalError = this.terminalErrorByOwnerId.get(ownerId);
      if (terminalError?.turnId === turnId) {
        this.terminalErrorByOwnerId.delete(ownerId);
      }
    }

    const nextProjects = updateProject(
      this.state.projects,
      project.id,
      (entry) => ({
        ...entry,
        agents: entry.agents.map((agent) =>
          agent.id === ownerId
            ? {
                ...agent,
                status: previousStatus,
                activeTurnId: undefined,
                activeTurnStartedAt: undefined,
                runtimeError: undefined,
              }
            : agent,
        ),
      }),
    );
    this.state = {
      ...this.state,
      projects: nextProjects,
      revision: this.nextRevision(),
    };
    this.emitProject(project.id);
    return true;
  }

  private nextRevision(): number {
    return this.state.revision + 1;
  }

  private emit(event: CoordinatorEvent): void {
    this.state = {
      ...this.state,
      revision: event.revision,
    };

    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private setRuntime(runtime: RuntimeState): void {
    this.state = {
      ...this.state,
      runtime,
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "runtime.changed",
      runtime,
    });
  }

  private async persist(): Promise<void> {
    const snapshot = this.persistedState;
    const write = this.persistedWriteChain.then(() =>
      this.persistedStateWriter(snapshot),
    );
    this.persistedWriteChain = write.catch(() => undefined);
    await write;
  }

  private persistableProtocolFenceMarkers(
    state: PersistedStateV1,
  ): PersistedStateV1 {
    let changed = false;
    const projects = state.projects.map((project) => {
      const owners = project.owners.map((owner) => {
        if (
          owner.runtimeKind !== "protocol" ||
          !owner.protocolRef ||
          !this.protocolRuntime.isFenced(owner.protocolRef)
        ) {
          return owner;
        }
        changed = true;
        return {
          ...owner,
          protocolRef: this.sanitizePersistedProtocolRef({
            ...owner.protocolRef,
            metadata: {
              ...(owner.protocolRef.metadata ?? {}),
              coordinatorStatus: PROTOCOL_REF_PERSISTENCE_FAILED,
            },
          }),
          recoveryError:
            owner.recoveryError ??
            "Protocol session ref persistence failed; recovery is required",
        };
      });
      const workers = (project.workers ?? []).map((worker) => {
        if (
          worker.runtimeKind !== "protocol" ||
          !worker.protocolRef ||
          !this.protocolRuntime.isFenced(worker.protocolRef)
        ) {
          return worker;
        }
        changed = true;
        return {
          ...worker,
          protocolRef: this.sanitizePersistedProtocolRef({
            ...worker.protocolRef,
            metadata: {
              ...(worker.protocolRef.metadata ?? {}),
              coordinatorStatus: PROTOCOL_REF_PERSISTENCE_FAILED,
            },
          }),
        };
      });
      return {
        ...project,
        owners,
        ...(project.workers === undefined ? {} : { workers }),
      };
    });
    return changed ? { ...state, projects } : state;
  }

  private async persistStateUpdate(
    updater: (state: PersistedStateV1) => PersistedStateV1,
    skipIfUnchanged = false,
  ): Promise<void> {
    const mutation = this.persistedMutationChain.then(async () => {
      const previousPersistedState = this.persistedState;
      const nextPersistedState = this.persistableProtocolFenceMarkers(
        updater(previousPersistedState),
      );
      if (
        skipIfUnchanged &&
        sameJsonValue(previousPersistedState, nextPersistedState)
      ) {
        return;
      }
      this.persistedState = nextPersistedState;
      try {
        await this.persist();
      } catch (error) {
        if (this.persistedState === nextPersistedState) {
          this.persistedState = previousPersistedState;
        }
        throw error;
      }
    });
    this.persistedMutationChain = mutation.then(
      () => undefined,
      () => undefined,
    );
    return mutation;
  }

  private async waitForPersistedWrites(): Promise<void> {
    await Promise.all([this.persistedMutationChain, this.persistedWriteChain]);
  }

  async getSystemSettings(): Promise<SystemSettingsSnapshot> {
    const [settings, approvalRules] = await Promise.all([
      this.settingsService.getSystemSettings(),
      this.approvalRulesCatalog.snapshot(),
    ]);
    return {
      ...settings,
      approvalRules,
      automaticCommandApproval: this.getAutomaticCommandApprovalSettings(),
    };
  }

  async updateApprovalRules(
    request: UpdateApprovalRulesRequest,
  ): Promise<UpdateApprovalRulesResponse> {
    this.assertRuntimeAcceptingRequests();
    return {
      approvalRules: await this.approvalRulesCatalog.replace(request.rules),
    };
  }

  async updateAutomaticCommandApproval(
    request: UpdateAutomaticCommandApprovalRequest,
  ): Promise<UpdateAutomaticCommandApprovalResponse> {
    this.assertRuntimeAcceptingRequests();
    if (request.mode === "off") {
      this.automaticCommandApproval = {
        mode: "off",
        autoApproveMcpFormConfirmations: false,
      };
    } else if (request.mode === "until-disabled") {
      this.automaticCommandApproval = {
        mode: "until-disabled",
        autoApproveMcpFormConfirmations:
          request.autoApproveMcpFormConfirmations ?? false,
      };
    } else {
      const deadlineMs = this.now().getTime() + request.hours * 60 * 60 * 1000;
      if (
        request.hours <= 0 ||
        !Number.isFinite(new Date(deadlineMs).getTime())
      ) {
        throw new ApprovalRulesValidationError(
          "hours must be positive and produce a valid expiration time",
        );
      }
      this.automaticCommandApproval = {
        mode: "timed",
        deadlineMs,
        autoApproveMcpFormConfirmations:
          request.autoApproveMcpFormConfirmations ?? false,
      };
    }
    return {
      automaticCommandApproval: this.getAutomaticCommandApprovalSettings(),
    };
  }

  private getAutomaticCommandApprovalSettings(): AutomaticCommandApprovalSettings {
    if (
      this.automaticCommandApproval.mode === "timed" &&
      this.now().getTime() >= this.automaticCommandApproval.deadlineMs
    ) {
      this.automaticCommandApproval = {
        mode: "off",
        autoApproveMcpFormConfirmations: false,
      };
    }
    const mcpFormApproval = this.automaticCommandApproval
      .autoApproveMcpFormConfirmations
      ? { autoApproveMcpFormConfirmations: true }
      : {};
    if (this.automaticCommandApproval.mode === "timed") {
      return {
        mode: "timed",
        ...mcpFormApproval,
        expiresAt: new Date(
          this.automaticCommandApproval.deadlineMs,
        ).toISOString(),
      };
    }
    return {
      mode: this.automaticCommandApproval.mode,
      ...mcpFormApproval,
    };
  }

  async getWorkerPresetCatalog(): Promise<WorkerPresetCatalogSnapshot> {
    const snapshot = await this.workerPresetCatalog.snapshot();
    return {
      presets: snapshot.presets.map(({ recordId, ...preset }) => ({
        ...preset,
        workers: this.getWorkersUsingPreset({ ...preset, recordId }),
      })),
      pendingPresets: snapshot.pendingPresets,
      seeds: snapshot.seeds,
    };
  }

  async createWorkerPreset(fields: WorkerPresetFields): Promise<WorkerPreset> {
    assertWorkerPresetSettings(this.state.runtime.modelCatalog, fields);
    return this.workerPresetCatalog.create(fields);
  }

  async confirmWorkerPresetDraft(
    id: string,
    expectedUpdatedAt: string,
  ): Promise<WorkerPreset> {
    const draft = await this.workerPresetCatalog.getPendingDraft(id);
    if (!draft) {
      throw new Error("Worker preset draft not found");
    }
    assertWorkerPresetSettings(this.state.runtime.modelCatalog, draft);
    return this.workerPresetCatalog.confirmPendingDraft(id, expectedUpdatedAt);
  }

  async updateWorkerPreset(
    currentName: string,
    expectedUpdatedAt: string,
    fields: WorkerPresetFields,
  ): Promise<WorkerPreset> {
    assertWorkerPresetSettings(this.state.runtime.modelCatalog, fields);
    return this.workerPresetCatalog.update(
      currentName,
      expectedUpdatedAt,
      fields,
    );
  }

  deleteWorkerPreset(
    name: string,
    expectedUpdatedAt: string,
  ): Promise<WorkerPreset> {
    return this.workerPresetCatalog.delete(name, expectedUpdatedAt);
  }

  resetWorkerPreset(
    seedId: string,
    expectedUpdatedAt?: string,
  ): Promise<WorkerPreset> {
    return this.workerPresetCatalog.reset(seedId, expectedUpdatedAt);
  }

  async getPromptCatalog(): Promise<PromptCatalogSnapshot> {
    return getPromptCatalog(await this.workerPresetCatalog.list());
  }

  updatePrompt(
    promptId: string,
    expectedText: string,
    text: string,
  ): PromptCatalogEntry {
    return writePrompt(promptId, expectedText, text);
  }

  async getOwnerContext(
    ownerId: string,
    refresh = false,
  ): Promise<ContextSnapshotResponse> {
    const found = this.findPersistedOwnerById(ownerId);
    if (!found) {
      throw new ContextTargetNotFoundError();
    }
    if (refresh) {
      await this.refreshProjectMemory(found.project.id, true);
    }
    const target: ContextTargetSnapshot = {
      kind: "owner",
      project: found.project,
      owner: found.owner,
      memory: findProjectById(this.state.projects, found.project.id)?.memory,
    };
    return this.contextService.assembleContext(target, refresh);
  }

  async getTemporarySessionContext(
    sessionId: string,
    refresh = false,
  ): Promise<ContextSnapshotResponse> {
    const session = this.findPersistedTemporarySessionById(sessionId);
    if (!session) {
      throw new ContextTargetNotFoundError();
    }
    return this.contextService.assembleContext(
      { kind: "temporary-session", session },
      refresh,
    );
  }

  async getWorkerContext(
    workerId: string,
    refresh = false,
  ): Promise<ContextSnapshotResponse> {
    const found = this.findPersistedWorkerById(workerId);
    if (!found) {
      throw new ContextTargetNotFoundError();
    }
    const owner = found.project.owners.find(
      (entry) => entry.id === found.worker.ownerId,
    );
    if (!owner) {
      throw new ContextTargetNotFoundError();
    }
    if (refresh) {
      await this.refreshProjectMemory(found.project.id, true);
    }
    const target: ContextTargetSnapshot = {
      kind: "worker",
      project: found.project,
      owner,
      worker: found.worker,
      memory: findProjectById(this.state.projects, found.project.id)?.memory,
    };
    return this.contextService.assembleContext(target, refresh);
  }

  async getOwnerContextHistory(
    ownerId: string,
  ): Promise<ContextHistoryResponse> {
    const found = this.findPersistedOwnerById(ownerId);
    if (!found) {
      throw new ContextTargetNotFoundError();
    }
    if (found.owner.runtimeKind === "protocol") {
      return {
        threadId: found.owner.threadId,
        status: "unavailable",
        message: "Protocol thread history is unsupported in this MVP slice.",
      };
    }
    return this.contextService.readStoredContextHistory(found.owner.threadId);
  }

  async getTemporarySessionContextHistory(
    sessionId: string,
  ): Promise<ContextHistoryResponse> {
    const session = this.findPersistedTemporarySessionById(sessionId);
    if (!session) {
      throw new ContextTargetNotFoundError();
    }
    if (!session.threadId) {
      return {
        status: "unavailable",
        message: "Temporary session has not started; stored history is empty.",
      };
    }
    return this.contextService.readStoredContextHistory(session.threadId);
  }

  async getWorkerContextHistory(
    workerId: string,
  ): Promise<ContextHistoryResponse> {
    const found = this.findPersistedWorkerById(workerId);
    if (!found) {
      throw new ContextTargetNotFoundError();
    }
    return this.contextService.readStoredContextHistory(found.worker.threadId);
  }

  async getDiagnostics(query: DiagnosticsQuery): Promise<DiagnosticsResponse> {
    return readCoordinatorDiagnostics(query, { path: this.logger.getPath() });
  }

  async recordWorkerApprovalRender(
    diagnostic: WorkerApprovalRenderDiagnostic,
  ): Promise<void> {
    await this.log({
      severity: "info",
      component: "server",
      event: "ui.worker-approval-render",
      projectId: diagnostic.projectId,
      ownerId: diagnostic.agentId,
      turnId: diagnostic.activeTurnId,
      itemId: diagnostic.actionId,
      category: "ui",
      detail:
        "conversation=" +
        diagnostic.conversationId +
        " agentStatus=" +
        diagnostic.agentStatus +
        " actionStatus=" +
        (diagnostic.actionStatus ?? "none") +
        " overlay=" +
        String(diagnostic.overlay) +
        " visible=" +
        String(diagnostic.visible) +
        " acceptButtons=" +
        diagnostic.acceptButtonCount,
    });
  }

  private applyCatalogDefaultEfforts(catalog: ModelCatalogState): void {
    if (catalog.status !== "ready") {
      return;
    }

    const modelByName = new Map(
      catalog.models.map((model) => [model.model, model]),
    );
    const changedProjectIds: string[] = [];
    const nextProjects = this.state.projects.map((project) => {
      let changed = false;
      const agents = project.agents.map((agent) => {
        if (agent.kind !== "owner" || agent.effort || !agent.model) {
          return agent;
        }
        const model = modelByName.get(agent.model);
        if (!model) {
          return agent;
        }
        changed = true;
        return { ...agent, effort: model.defaultReasoningEffort };
      });
      if (!changed) {
        return project;
      }
      changedProjectIds.push(project.id);
      return { ...project, agents };
    });

    if (changedProjectIds.length === 0) {
      return;
    }

    this.state = {
      ...this.state,
      projects: nextProjects,
      revision: this.nextRevision(),
    };
    for (const projectId of changedProjectIds) {
      this.emitProject(projectId);
    }
  }

  private refreshProjectGitStatus(
    projectId: string,
  ): Promise<Project | undefined> {
    return this.projectGitMemoryController.refreshProjectGitStatus(projectId);
  }

  private prepareWorkerArtifactStaging(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
  ): Promise<string> {
    return this.artifactService.prepareStaging(
      projectId,
      ownerId,
      workerId,
      workerName,
    );
  }

  private removeWorkerArtifactStaging(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
  ): Promise<void> {
    return this.artifactService.removeStaging(
      projectId,
      ownerId,
      workerId,
      workerName,
    );
  }

  private archiveWorkerArtifacts(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
    workerName: string;
    archiveAt: string;
  }): Promise<ArtifactArchiveMetadata[]> {
    return this.artifactService.archive(input);
  }

  private async persistWorkerArchive(
    projectId: string,
    archivedArtifacts: readonly ArtifactArchiveMetadata[],
  ): Promise<void> {
    if (archivedArtifacts.length === 0) {
      return;
    }
    await this.persistStateUpdate((state) => ({
      ...state,
      projects: state.projects.map((project) => {
        if (project.id !== projectId) {
          return project;
        }
        const existing = project.artifactArchives ?? [];
        const next = [...existing];
        for (const archive of archivedArtifacts) {
          const index = next.findIndex(
            (entry) =>
              entry.ownerId === archive.ownerId &&
              entry.archiveReference === archive.archiveReference,
          );
          if (index === -1) {
            next.push(archive);
          } else {
            next[index] = archive;
          }
        }
        return { ...project, artifactArchives: next };
      }),
    }));
  }

  private async commitWorkerClosed(
    input: WorkerCloseStateInput,
  ): Promise<Project> {
    let rewrittenReports = new Map<string, PersistedQueuedMessageV1>();
    await this.persistStateUpdate((state) => {
      const result = removePersistedWorker(state, input);
      rewrittenReports = result.rewrittenReports;
      return result.state;
    });

    const project = findProjectById(this.state.projects, input.projectId);
    if (!project) {
      throw new Error("Project disappeared after Worker close");
    }
    const nextProject = projectAfterWorkerClose(
      project,
      input,
      rewrittenReports,
    );
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        input.projectId,
        () => nextProject,
      ),
      revision: this.nextRevision(),
    };
    this.emitProject(input.projectId);
    return nextProject;
  }

  private workerArtifactStagingPath(
    project: Project,
    worker: Pick<Worker, "ownerId" | "id" | "name">,
  ): string {
    return this.artifactService.stagingPath(project, worker);
  }

  private appServerUnavailableMessage(
    fallback = "App Server is not available",
  ): string {
    return this.appServerFailureReason ?? fallback;
  }

  private async ensureAppServer(): Promise<AppServerTransport> {
    if (!this.appServer) {
      throw new Error(this.appServerUnavailableMessage());
    }

    return this.appServer;
  }

  private createWorkerTransportHost(): WorkerTransportHost {
    return {
      ensureAppServer: () => this.ensureAppServer(),
      createBindingLease: ({ projectId, ownerId, workerId }) => {
        const lease = this.mcpBridgeController.createBindingLease({
          projectId,
          ownerId,
          agentId: workerId,
          kind: "worker",
        });
        return lease
          ? { config: lease.config, handle: lease.handle }
          : undefined;
      },
      isCurrent: (transport) =>
        !this.shuttingDown &&
        !this.appServerFailed &&
        this.appServer === transport,
      discardWorkerBindings: (projectId, workerId) =>
        this.mcpBridgeController.discardWorkerBindings(projectId, workerId),
      createProtocolSession: (model) => this.createProtocolSession(model),
      resumeProtocolSession: (ref, model) =>
        this.resumeProtocolSession(ref, model),
      isProtocolSessionCurrent: (ref) => this.isProtocolSessionCurrent(ref),
      discardProtocolSession: (ref) => this.discardProtocolSession(ref),
    };
  }

  private async acquireWorkerCloseTransport(
    projectId: string,
    _ownerId: string,
    _workerId: string,
  ): Promise<WorkerCloseTransportLease> {
    if (this.protocolRuntimeKind(projectId, _workerId)) {
      throw new Error("Protocol Worker close is unsupported in this MVP slice");
    }
    const appServer = await this.ensureAppServer();
    return {
      isCurrent: () =>
        !this.shuttingDown &&
        !this.appServerFailed &&
        this.appServer === appServer &&
        isProjectOpen(findProjectById(this.state.projects, projectId) ?? {}),
      deleteThread: async (threadId) => {
        await appServer.request("thread/delete", { threadId });
      },
    };
  }

  async inspectRepository(
    request: RepositoryInspectionRequest,
  ): Promise<RepositoryInspectionResponse> {
    return this.projectLifecycleController.inspectRepository(request);
  }

  private assertProjectLifecycleAllowsMutation(projectId: string): void {
    if (
      this.runtimeKind === "protocol" &&
      !this.nativeTrustedProjectIds.has(projectId)
    ) {
      throw new Error(
        "Project trust confirmation is required before project operations",
      );
    }
    this.projectLifecycleController.assertProjectLifecycleAllowsMutation(
      projectId,
    );
  }

  private assertProjectLifecycleAllowsMcp(
    projectId: string,
    activeTurnId: string | undefined,
  ): void {
    this.projectLifecycleController.assertProjectLifecycleAllowsMcp(
      projectId,
      activeTurnId,
    );
  }

  private beginProjectOperation(projectId: string): ProjectOperationWaiter {
    return this.projectLifecycleController.beginProjectOperation(projectId);
  }

  private finishProjectOperation(operation: ProjectOperationWaiter): void {
    this.projectLifecycleController.finishProjectOperation(operation);
  }

  private hasOtherProjectOperations(
    projectId: string,
    ignored?: ProjectOperationWaiter,
  ): boolean {
    return this.projectLifecycleController.hasOtherProjectOperations(
      projectId,
      ignored,
    );
  }

  private waitForAllProjectOperations(): Promise<void> {
    return this.projectLifecycleController.waitForAllProjectOperations();
  }

  private hasPendingProjectClose(projectId: string): boolean {
    return this.projectLifecycleController.hasPendingProjectClose(projectId);
  }

  private rejectPendingProjectCloses(message: string): Array<Promise<void>> {
    return this.projectLifecycleController.rejectPendingProjectCloses(message);
  }

  private isOwnerMutationBusy(
    ownerId: string,
    includePendingSend = true,
  ): boolean {
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    const threadId = project?.agents.find(
      (agent) => agent.id === ownerId,
    )?.threadId;
    return (
      (threadId !== undefined &&
        this.ownerRevertRecoveryRequired.has(threadId)) ||
      (threadId !== undefined &&
        this.pendingOwnerRevertsByThreadId.has(threadId)) ||
      (includePendingSend &&
        Array.from(this.pendingSendOperationsById.values()).some(
          (entry) => entry.ownerId === ownerId,
        )) ||
      this.ownerModelController.hasPending(ownerId) ||
      this.ownerDeletionController.hasPending(ownerId) ||
      this.compactionController.hasPendingForOwner(ownerId)
    );
  }

  private assertOwnerMutationAvailable(ownerId: string): void {
    if (this.isOwnerMutationBusy(ownerId)) {
      throw new Error("Owner operation is already in progress");
    }
  }

  private assertOwnerThreadMutationAvailable(ownerId: string): void {
    this.assertOwnerMutationAvailable(ownerId);
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    if (
      project &&
      this.messageDispatchController.hasQueueOperation({
        kind: "agent",
        projectId: project.id,
        agentId: ownerId,
      })
    ) {
      throw new Error("Owner operation is already in progress");
    }
  }

  private resolveOwnerTurnWaiter(
    ownerId: string,
    turnId: string,
    error?: unknown,
  ): void {
    const key = ownerId + "\u0000" + turnId;
    const waiter = this.ownerTurnWaiters.get(key);
    if (!waiter) {
      return;
    }
    this.ownerTurnWaiters.delete(key);
    if (error) {
      waiter.deferred.reject(error);
    } else {
      waiter.deferred.resolve();
    }
  }

  private waitForOwnerTurnTerminalForProject(
    projectId: string,
    ownerId: string,
    turnId: string,
    cancellation: Promise<void>,
  ): Promise<void> {
    const owner = findProjectById(this.state.projects, projectId)?.agents.find(
      (agent) => agent.id === ownerId,
    );
    if (!owner || owner.activeTurnId !== turnId) {
      return Promise.resolve();
    }
    const key = ownerId + "\u0000" + turnId;
    let waiter = this.ownerTurnWaiters.get(key);
    if (!waiter) {
      waiter = {
        projectId,
        ownerId,
        turnId,
        deferred: createDeferredPromise<void>(),
      };
      this.ownerTurnWaiters.set(key, waiter);
    }
    const terminal = waiter.deferred.promise.finally(() => {
      if (this.ownerTurnWaiters.get(key) === waiter) {
        this.ownerTurnWaiters.delete(key);
      }
    });
    return Promise.race([terminal, cancellation]);
  }

  private resolveMessageDispatchTarget(
    targetKind: "agent" | "temporary-session",
    targetId: string,
    projectId?: string,
  ): MessageDispatchTarget {
    if (targetKind === "temporary-session") {
      return { kind: "temporary-session", sessionId: targetId };
    }
    if (!projectId) {
      throw new Error("Owner project is not available");
    }
    return { kind: "agent", projectId, agentId: targetId };
  }

  async resendAcceptedMessage(
    targetKind: "agent" | "temporary-session",
    targetId: string,
    sourceClientUserMessageId: string,
    projectId?: string,
  ): Promise<SendMessageResponse> {
    this.assertRuntimeAcceptingRequests();
    this.assertBootstrapDispatchReady();
    const target = this.resolveMessageDispatchTarget(
      targetKind,
      targetId,
      projectId,
    );
    const source = this.messageDispatchController.acceptedMessageForResend(
      sourceClientUserMessageId,
    );
    if (
      !source ||
      !this.messageDispatchController.messageTargetMatches(source, {
        target,
        body: source.body,
        inlineImages: source.inlineImages,
        inputKind: source.inputKind,
        sender: source.sender,
        dispatchMode: source.requestedDispatchMode ?? source.dispatchMode,
      })
    ) {
      throw new Error("Accepted message not found");
    }

    const clientUserMessageId =
      "resend:" + sourceClientUserMessageId + ":" + randomUUID();
    const createdAt = nowIso(this.now);
    let record: PersistedQueuedMessageV1;
    if (target.kind === "agent") {
      this.assertProjectLifecycleAllowsMutation(target.projectId);
      const project = findProjectById(this.state.projects, target.projectId);
      const agent = project?.agents.find(
        (entry) => entry.id === target.agentId,
      );
      const conversation =
        project && agent
          ? findConversation(project, agent.conversationId)
          : undefined;
      if (!project || !agent || !conversation?.id || !agent.threadId) {
        throw new Error("Message target is not available");
      }
      record = {
        version: 1,
        clientUserMessageId,
        targetKind: "agent",
        targetId: agent.id,
        projectId: project.id,
        conversationId: conversation.id,
        threadId: agent.threadId,
        body: source.body,
        ...(source.inlineImages?.length
          ? { inlineImages: source.inlineImages.map((image) => ({ ...image })) }
          : {}),
        ...(source.inputKind ? { inputKind: source.inputKind } : {}),
        ...(source.sender ? { sender: source.sender } : {}),
        dispatchMode: "queue",
        requestedDispatchMode: "queue",
        ...(source.artifactReferences
          ? { artifactReferences: [...source.artifactReferences] }
          : {}),
        createdAt,
      };
    } else {
      const session = this.temporarySessionController.getTemporarySessionById(
        target.sessionId,
      );
      if (!session?.open) {
        throw new Error("Temporary session is not available");
      }
      record = {
        version: 1,
        clientUserMessageId,
        targetKind: "temporary-session",
        targetId: session.id,
        conversationId: session.conversation.id,
        ...(session.threadId ? { threadId: session.threadId } : {}),
        body: source.body,
        ...(source.inlineImages?.length
          ? { inlineImages: source.inlineImages.map((image) => ({ ...image })) }
          : {}),
        ...(source.inputKind ? { inputKind: source.inputKind } : {}),
        ...(source.sender ? { sender: source.sender } : {}),
        dispatchMode: "queue",
        requestedDispatchMode: "queue",
        ...(source.artifactReferences
          ? { artifactReferences: [...source.artifactReferences] }
          : {}),
        createdAt,
      };
    }
    return this.messageDispatchController.enqueueMessage(record, {
      resumeTarget: true,
    });
  }

  async retryQueuedMessage(
    targetKind: "agent" | "temporary-session",
    targetId: string,
    clientUserMessageId: string,
    projectId?: string,
  ): Promise<RetryQueuedMessageResponse> {
    this.assertRuntimeAcceptingRequests();
    this.assertBootstrapDispatchReady();
    const target = this.resolveMessageDispatchTarget(
      targetKind,
      targetId,
      projectId,
    );
    return this.messageDispatchController.retryQueuedMessage(
      target,
      clientUserMessageId,
    );
  }

  async steerQueuedMessages(
    targetKind: "agent" | "temporary-session",
    targetId: string,
    projectId?: string,
    author?: SteerQueuedMessageAuthor,
  ): Promise<SendMessageResponse[]> {
    this.assertRuntimeAcceptingRequests();
    const resolvedProjectId =
      targetKind === "agent"
        ? (projectId ?? findProjectByAgentId(this.state.projects, targetId)?.id)
        : projectId;
    return this.messageDispatchController.steerQueuedMessages(
      this.resolveMessageDispatchTarget(
        targetKind,
        targetId,
        resolvedProjectId,
      ),
      author,
    );
  }

  async removeQueuedMessage(
    targetKind: "agent" | "temporary-session",
    targetId: string,
    clientUserMessageId: string,
    projectId?: string,
  ): Promise<RemoveQueuedMessageResponse> {
    this.assertRuntimeAcceptingRequests();
    return this.messageDispatchController.removeQueuedMessage(
      this.resolveMessageDispatchTarget(targetKind, targetId, projectId),
      clientUserMessageId,
    );
  }

  async getProjectGitBranches(
    projectId: string,
  ): Promise<ProjectGitBranchesResponse> {
    this.assertRuntimeAcceptingRequests();
    const project = findProjectById(this.state.projects, projectId);
    if (project) this.assertProjectNativeTrust(projectId);
    if (!project || !project.gitCommonDir) {
      throw new ArtifactProjectNotFoundError();
    }
    return {
      branches: await listLocalBranches(project.repoPath, project.gitCommonDir),
      defaultBranch: project.defaultBranch ?? null,
    };
  }

  async getProjectWorktrees(
    projectId: string,
  ): Promise<ProjectWorktreesResponse> {
    this.assertRuntimeAcceptingRequests();
    const project = findProjectById(this.state.projects, projectId);
    if (project) this.assertProjectNativeTrust(projectId);
    if (!project || !project.gitCommonDir) {
      throw new ArtifactProjectNotFoundError();
    }
    const records = await listProjectGitWorktrees(
      project.repoPath,
      project.gitCommonDir,
    );
    const ownerByPath = new Map(
      project.agents
        .filter((agent) => agent.kind === "owner" && agent.worktreePath)
        .map((agent) => [resolve(agent.worktreePath!), agent]),
    );
    const retainedPaths = new Set(
      (project.retainedWorktrees ?? []).map((worktree) =>
        resolve(worktree.worktreePath),
      ),
    );
    const worktrees = await Promise.all(
      records.map(async (record) => {
        const worktreePath = resolve(record.worktreePath);
        const source = worktreePath === resolve(project.repoPath);
        const owner = ownerByPath.get(worktreePath);
        const status = source
          ? await readProjectSourceCheckoutStatus(
              project.repoPath,
              project.gitCommonDir!,
              worktreePath,
            )
          : record.prunable
            ? await readGitCheckoutStatus(worktreePath)
            : await (async () => {
                const inspection = await inspectManagedWorktree(
                  project.repoPath,
                  project.gitCommonDir!,
                  worktreePath,
                  true,
                );
                const gitStatus: GitCheckoutStatus = {
                  path: worktreePath,
                  availability: "available",
                  branch: inspection.currentBranch,
                  currentHead: inspection.currentHead,
                  shortHead: inspection.shortHead,
                  clean: inspection.clean,
                  changedPaths: inspection.dirtyPaths,
                  ...(inspection.operation
                    ? { operation: inspection.operation }
                    : {}),
                };
                return gitStatus;
              })();
        return {
          worktreePath,
          head: record.head,
          branch: record.branch,
          source,
          ...(owner ? { ownerId: owner.id, ownerName: owner.name } : {}),
          retained: retainedPaths.has(worktreePath),
          locked: record.locked,
          prunable: record.prunable,
          status,
          canRemove:
            !source &&
            !owner &&
            !record.locked &&
            !record.prunable &&
            status.availability === "available",
        };
      }),
    );
    return { worktrees };
  }

  async removeProjectWorktree(
    projectId: string,
    request: RemoveProjectWorktreeRequest,
  ): Promise<RemoveProjectWorktreeResponse> {
    this.assertRuntimeAcceptingRequests();
    if (!request.confirmRemoval) {
      throw new Error("Worktree removal requires confirmation");
    }
    this.assertProjectLifecycleAllowsMutation(projectId);
    const operation = this.beginProjectOperation(projectId);
    let releaseSourceMutation: (() => void) | undefined;
    try {
      releaseSourceMutation =
        await this.projectSourceMutationOrdering.acquire(projectId);
      const project = findProjectById(this.state.projects, projectId);
      if (!project || !project.gitCommonDir) {
        throw new ArtifactProjectNotFoundError();
      }
      const worktreePath = resolve(request.worktreePath);
      if (worktreePath === resolve(project.repoPath)) {
        throw new Error("The project source checkout cannot be removed");
      }
      if (
        project.agents.some(
          (agent) =>
            agent.kind === "owner" &&
            agent.worktreePath &&
            resolve(agent.worktreePath) === worktreePath,
        )
      ) {
        throw new Error("An active Owner is using this worktree");
      }
      const records = await listProjectGitWorktrees(
        project.repoPath,
        project.gitCommonDir,
      );
      const record = records.find(
        (candidate) => resolve(candidate.worktreePath) === worktreePath,
      );
      if (!record || record.locked || record.prunable) {
        throw new Error("Worktree is unavailable for removal");
      }
      const inspection = await inspectManagedWorktree(
        project.repoPath,
        project.gitCommonDir,
        worktreePath,
        true,
      );
      if (!inspection.clean && !request.confirmDiscardChanges) {
        throw new Error(
          "Dirty worktree removal requires confirmation that uncommitted changes will be discarded",
        );
      }
      await removeManagedWorktree(
        project.repoPath,
        project.gitCommonDir,
        worktreePath,
        !inspection.clean,
        true,
      );
      const retainedWorktree = project.retainedWorktrees?.find(
        (worktree) => resolve(worktree.worktreePath) === worktreePath,
      );
      if (retainedWorktree) {
        await this.persistStateUpdate((state) => ({
          ...state,
          projects: state.projects.map((entry) =>
            entry.id === projectId
              ? {
                  ...entry,
                  retainedWorktrees: (entry.retainedWorktrees ?? []).map(
                    (worktree) =>
                      resolve(worktree.worktreePath) === worktreePath
                        ? { ...worktree, removed: true }
                        : worktree,
                  ),
                }
              : entry,
          ),
        }));
        this.updateRetainedWorktreeState(
          projectId,
          retainedWorktree.worktreePath,
          true,
        );
      }
      await this.projectGitMemoryController.refreshProjectGitStatus(projectId);
      return { removed: true };
    } finally {
      releaseSourceMutation?.();
      this.finishProjectOperation(operation);
    }
  }

  private applyProjectDefaultBranch(
    projectId: string,
    values: { defaultBranch?: string; error?: string },
  ): void {
    if (values.defaultBranch !== undefined) {
      this.invalidateOwnerDiffReviews(projectId);
    }
    const currentProject = findProjectById(this.state.projects, projectId);
    if (!currentProject) return;
    const nextProject = { ...currentProject };
    if (values.defaultBranch !== undefined) {
      nextProject.defaultBranch = values.defaultBranch;
    }
    if (values.error) {
      nextProject.defaultBranchError = values.error;
    } else {
      delete nextProject.defaultBranchError;
    }
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        projectId,
        () => nextProject,
      ),
      revision: this.nextRevision(),
    };
    this.emitProject(projectId);
  }

  private ownerDiffReviewKey(projectId: string, ownerId: string): string {
    return projectId + "\0" + ownerId;
  }

  private invalidateOwnerDiffReviews(
    projectId: string,
    ownerId?: string,
  ): void {
    for (const [reviewId, review] of this.ownerDiffReviewsById) {
      if (
        review.projectId === projectId &&
        (ownerId === undefined || review.ownerId === ownerId)
      ) {
        this.ownerDiffReviewsById.delete(reviewId);
      }
    }
    for (const [key, reviewId] of this.currentOwnerDiffReviewIdByKey) {
      const [reviewProjectId, reviewOwnerId] = key.split("\0");
      if (
        reviewProjectId === projectId &&
        (ownerId === undefined || reviewOwnerId === ownerId)
      ) {
        this.currentOwnerDiffReviewIdByKey.delete(key);
        this.ownerDiffReviewsById.delete(reviewId);
      }
    }
    for (const key of this.ownerDiffPreviewGenerationByKey.keys()) {
      const [reviewProjectId, reviewOwnerId] = key.split("\0");
      if (
        reviewProjectId === projectId &&
        (ownerId === undefined || reviewOwnerId === ownerId)
      ) {
        this.ownerDiffPreviewGenerationByKey.set(
          key,
          (this.ownerDiffPreviewGenerationByKey.get(key) ?? 0) + 1,
        );
      }
    }
  }

  private async ensureProjectDefaultBranch(
    projectId: string,
  ): Promise<boolean> {
    if (
      this.nativeTrustStore &&
      !(await this.nativeTrustStore.isTrustedRoot(
        findProjectById(this.state.projects, projectId)?.repoPath ?? "",
      ))
    ) {
      this.applyProjectDefaultBranch(projectId, {
        error: "Project trust confirmation is required before activation",
      });
      return false;
    }
    this.invalidateOwnerDiffReviews(projectId);
    const releaseSourceMutation =
      await this.projectSourceMutationOrdering.acquire(projectId);
    const operation = this.beginProjectOperation(projectId);
    try {
      const persistedProject = this.persistedState.projects.find(
        (entry) => entry.id === projectId,
      );
      const project = findProjectById(this.state.projects, projectId);
      if (!persistedProject || !project) {
        throw new ArtifactProjectNotFoundError();
      }
      if (this.hasOtherProjectOperations(projectId, operation)) {
        throw new Error("Project operation is already in progress");
      }

      const inspection = await inspectProjectSource(
        project.repoPath,
        project.gitCommonDir ?? "",
      );
      const defaultBranch =
        persistedProject.defaultBranch ?? inspection.currentBranch;
      if (!defaultBranch) {
        throw new Error(
          "Source checkout is detached; check out a local branch before opening the project",
        );
      }
      const branches = await listLocalBranches(
        project.repoPath,
        project.gitCommonDir ?? "",
      );
      const cleanUnbornDefault =
        inspection.clean &&
        inspection.currentHead === null &&
        inspection.currentBranch === defaultBranch;
      const sourceOwnerUnbornDefault =
        inspection.currentHead === null &&
        inspection.currentBranch === defaultBranch &&
        persistedProject.owners.some(
          (owner) =>
            owner.worktreeOrigin === "source" &&
            resolve(owner.worktreePath) === resolve(project.repoPath),
        );
      if (
        !branches.includes(defaultBranch) &&
        !cleanUnbornDefault &&
        !sourceOwnerUnbornDefault
      ) {
        throw new Error(
          "Saved default branch " +
            defaultBranch +
            " is no longer a local branch",
        );
      }

      if (inspection.currentBranch !== defaultBranch) {
        if (
          project.agents.some(
            (agent) => agent.kind === "owner" && isOwnerTurnBusy(agent),
          )
        ) {
          throw new GitError(
            "Wait for all Owners to finish before restoring the project default branch",
          );
        }
        await switchProjectSourceBranch({
          repoRoot: project.repoPath,
          gitCommonDir: project.gitCommonDir ?? "",
          previousDefaultBranch: defaultBranch,
          targetBranch: defaultBranch,
        });
      }

      if (persistedProject.defaultBranch === undefined) {
        await this.persistStateUpdate((state) => ({
          ...state,
          projects: state.projects.map((entry) =>
            entry.id === projectId ? { ...entry, defaultBranch } : entry,
          ),
        }));
      }
      this.applyProjectDefaultBranch(projectId, { defaultBranch });
      await this.refreshProjectGitStatus(projectId);
      return true;
    } catch (error) {
      this.applyProjectDefaultBranch(projectId, {
        error:
          error instanceof Error
            ? error.message
            : "Project default branch could not be checked out",
      });
      return false;
    } finally {
      this.finishProjectOperation(operation);
      releaseSourceMutation();
    }
  }

  async setProjectDefaultBranch(
    projectId: string,
    defaultBranch: string,
  ): Promise<UpdateProjectDefaultBranchResponse> {
    this.assertRuntimeAcceptingRequests();
    if (!defaultBranch || defaultBranch !== defaultBranch.trim()) {
      throw new GitError(
        "Default branch must be a non-empty local branch name",
      );
    }
    this.invalidateOwnerDiffReviews(projectId);
    let persistedProject = this.persistedState.projects.find(
      (entry) => entry.id === projectId,
    );
    if (!persistedProject) {
      throw new ArtifactProjectNotFoundError();
    }
    if (persistedProject.defaultBranch === undefined) {
      if (!(await this.ensureProjectDefaultBranch(projectId))) {
        const error = findProjectById(
          this.state.projects,
          projectId,
        )?.defaultBranchError;
        throw new Error(
          error ?? "Project default branch could not be initialized",
        );
      }
      await this.projectLifecycleController.resumeSkippedProjectSessions(
        projectId,
      );
      persistedProject = this.persistedState.projects.find(
        (entry) => entry.id === projectId,
      );
    }
    if (!persistedProject) {
      throw new ArtifactProjectNotFoundError();
    }

    const releaseSourceMutation =
      await this.projectSourceMutationOrdering.acquire(projectId);
    const operation = this.beginProjectOperation(projectId);
    let sourceBranchBefore: string | null = null;
    let response: UpdateProjectDefaultBranchResponse | undefined;
    try {
      this.assertProjectLifecycleAllowsMutation(projectId);
      if (this.hasOtherProjectOperations(projectId, operation)) {
        throw new Error("Project operation is already in progress");
      }
      persistedProject = this.persistedState.projects.find(
        (entry) => entry.id === projectId,
      );
      if (!persistedProject) {
        throw new ArtifactProjectNotFoundError();
      }
      const project = findProjectById(this.state.projects, projectId);
      if (!project || !project.gitCommonDir) {
        throw new ArtifactProjectNotFoundError();
      }
      const activeOwner = project.agents.find(
        (agent) => agent.kind === "owner" && isOwnerTurnBusy(agent),
      );
      if (activeOwner) {
        throw new GitError(
          "Wait for all Owners to finish before switching the project default branch",
        );
      }
      const previousDefaultBranch = persistedProject.defaultBranch;
      if (!previousDefaultBranch) {
        throw new Error("Project default branch is not initialized");
      }
      const branches = await listLocalBranches(
        project.repoPath,
        project.gitCommonDir,
      );
      if (!branches.includes(defaultBranch)) {
        throw new GitError("Select a local branch from the project repository");
      }
      const sourceBefore = await inspectRepository(project.repoPath);
      sourceBranchBefore = sourceBefore.currentBranch;
      await switchProjectSourceBranch({
        repoRoot: project.repoPath,
        gitCommonDir: project.gitCommonDir,
        previousDefaultBranch,
        targetBranch: defaultBranch,
      });

      try {
        if (persistedProject.defaultBranch !== defaultBranch) {
          await this.persistStateUpdate((state) => ({
            ...state,
            projects: state.projects.map((entry) =>
              entry.id === projectId ? { ...entry, defaultBranch } : entry,
            ),
          }));
        }
      } catch (error) {
        if (sourceBranchBefore && sourceBranchBefore !== defaultBranch) {
          try {
            await switchProjectSourceBranch({
              repoRoot: project.repoPath,
              gitCommonDir: project.gitCommonDir,
              previousDefaultBranch: defaultBranch,
              targetBranch: sourceBranchBefore,
            });
          } catch (rollbackError) {
            throw new Error(
              "Default branch persistence failed and the source checkout could not be restored: " +
                (rollbackError instanceof Error
                  ? rollbackError.message
                  : "branch restore failed"),
            );
          }
        }
        throw error;
      }
      this.applyProjectDefaultBranch(projectId, { defaultBranch });
      await this.refreshProjectGitStatus(projectId);
      response = { defaultBranch };
    } catch (error) {
      this.applyProjectDefaultBranch(projectId, {
        error:
          error instanceof Error
            ? error.message
            : "Default branch update failed",
      });
      throw error;
    } finally {
      this.finishProjectOperation(operation);
      releaseSourceMutation();
    }
    await this.projectLifecycleController.resumeSkippedProjectSessions(
      projectId,
    );
    return response!;
  }

  async getOwnerDiffPreview(
    projectId: string,
    ownerId: string,
  ): Promise<OwnerDiffPreviewResponse> {
    this.assertRuntimeAcceptingRequests();
    const project = findProjectById(this.state.projects, projectId);
    const owner = project?.agents.find((agent) => agent.id === ownerId);
    if (owner?.kind === "owner" && owner.worktreeOrigin === "source") {
      throw new GitError(
        "Source checkout Owners do not use managed diff review",
      );
    }
    if (!project || !project.gitCommonDir || !project.defaultBranch) {
      throw new Error("Project default branch is not initialized");
    }
    if (
      !owner ||
      owner.kind !== "owner" ||
      !owner.worktreePath ||
      !owner.branch
    ) {
      throw new Error("Owner worktree is unavailable");
    }
    const reviewKey = this.ownerDiffReviewKey(projectId, ownerId);
    const generation =
      (this.ownerDiffPreviewGenerationByKey.get(reviewKey) ?? 0) + 1;
    this.ownerDiffPreviewGenerationByKey.set(reviewKey, generation);
    const previousReviewId = this.currentOwnerDiffReviewIdByKey.get(reviewKey);
    if (previousReviewId) {
      this.ownerDiffReviewsById.delete(previousReviewId);
      this.currentOwnerDiffReviewIdByKey.delete(reviewKey);
    }
    const preview = await readOwnerDiffPreview({
      repoRoot: project.repoPath,
      gitCommonDir: project.gitCommonDir,
      targetBranch: project.defaultBranch,
      ownerWorktreePath: owner.worktreePath,
      ownerBranch: owner.branch,
    });
    if (
      this.ownerDiffPreviewGenerationByKey.get(reviewKey) !== generation ||
      !preview.mergeReady ||
      !preview.sourceClean ||
      !preview.ownerClean ||
      !preview.targetInOwnerHistory
    ) {
      return preview;
    }
    const reviewId = randomUUID();
    this.ownerDiffReviewsById.set(reviewId, {
      projectId,
      ownerId,
      targetBranch: preview.targetBranch,
      targetHead: preview.targetHead,
      ownerHead: preview.ownerHead,
    });
    this.currentOwnerDiffReviewIdByKey.set(reviewKey, reviewId);
    return { ...preview, reviewId };
  }

  async getOwnerCheckoutChanges(
    projectId: string,
    ownerId: string,
  ): Promise<OwnerCheckoutChangesResponse> {
    this.assertRuntimeAcceptingRequests();
    const project = findProjectById(this.state.projects, projectId);
    const owner = project?.agents.find((agent) => agent.id === ownerId);
    const persisted = this.findPersistedOwnerById(ownerId);
    if (
      !project ||
      !project.gitCommonDir ||
      !owner ||
      owner.kind !== "owner" ||
      owner.worktreeOrigin !== "source" ||
      !owner.worktreePath ||
      !persisted ||
      persisted.project.id !== projectId ||
      persisted.owner.worktreeOrigin !== "source" ||
      resolve(persisted.owner.worktreePath) !== resolve(project.repoPath) ||
      persisted.owner.sourceBaselineHead === undefined
    ) {
      throw new GitError("Source Owner checkout is unavailable");
    }

    return readOwnerCheckoutChanges({
      repoRoot: project.repoPath,
      gitCommonDir: project.gitCommonDir,
      ownerCheckoutPath: owner.worktreePath,
      baselineHead: persisted.owner.sourceBaselineHead,
    });
  }

  async mergeOwnerToDefaultBranch(
    projectId: string,
    ownerId: string,
    request: MergeOwnerToDefaultBranchRequest,
  ): Promise<MergeOwnerToDefaultBranchResponse> {
    this.assertRuntimeAcceptingRequests();
    const requestedOwner = findProjectById(
      this.state.projects,
      projectId,
    )?.agents.find((agent) => agent.id === ownerId);
    if (
      requestedOwner?.kind === "owner" &&
      requestedOwner.worktreeOrigin === "source"
    ) {
      throw new GitError("Source checkout Owners cannot be merged");
    }
    this.assertProjectLifecycleAllowsMutation(projectId);
    const review = this.ownerDiffReviewsById.get(request.reviewId);
    const reviewKey = this.ownerDiffReviewKey(projectId, ownerId);
    if (
      !review ||
      this.currentOwnerDiffReviewIdByKey.get(reviewKey) !== request.reviewId ||
      review.projectId !== projectId ||
      review.ownerId !== ownerId ||
      review.targetBranch !== request.targetBranch ||
      review.targetHead !== request.reviewedTargetHead ||
      review.ownerHead !== request.reviewedOwnerHead
    ) {
      throw new GitError(
        "Owner diff review is missing or superseded; preview again",
      );
    }
    this.ownerDiffReviewsById.delete(request.reviewId);
    this.currentOwnerDiffReviewIdByKey.delete(reviewKey);
    const project = findProjectById(this.state.projects, projectId);
    const owner = project?.agents.find((agent) => agent.id === ownerId);
    const persistedProject = this.persistedState.projects.find(
      (entry) => entry.id === projectId,
    );
    if (!project || !persistedProject || !project.gitCommonDir) {
      throw new ArtifactProjectNotFoundError();
    }
    if (
      !owner ||
      owner.kind !== "owner" ||
      !owner.worktreePath ||
      !owner.branch
    ) {
      throw new Error("Owner worktree is unavailable");
    }
    if (
      !project.defaultBranch ||
      persistedProject.defaultBranch !== project.defaultBranch
    ) {
      throw new GitError(
        "Project default branch changed; preview the diff again",
      );
    }
    if (request.targetBranch !== project.defaultBranch) {
      throw new GitError(
        "Selected target branch changed since review; preview the diff again",
      );
    }
    if (isOwnerTurnBusy(owner)) {
      throw new GitError(
        "Wait for the Owner to finish before merging its worktree",
      );
    }
    const activeWorker = project.agents.find(
      (agent) =>
        agent.kind === "worker" &&
        (agent.activeTurnId !== undefined ||
          agent.status === "Active" ||
          agent.status === "Running" ||
          agent.status === "Action required" ||
          agent.status === "Interrupting"),
    );
    if (activeWorker) {
      throw new GitError(
        "A Worker turn is active; wait for all Worker activity to finish before merging",
      );
    }
    if (
      this.findPendingActionForOwner(owner.id) ||
      this.compactionController.hasPendingForOwner(owner.id) ||
      this.isOwnerMutationBusy(owner.id)
    ) {
      throw new GitError(
        "Owner has a pending action or operation; resolve it before merging",
      );
    }

    const releaseSourceMutation =
      await this.projectSourceMutationOrdering.acquire(projectId);
    const operation = this.beginProjectOperation(projectId);
    try {
      if (this.hasOtherProjectOperations(projectId, operation)) {
        throw new Error("Project operation is already in progress");
      }
      this.assertProjectLifecycleAllowsMutation(projectId);
      const latestProject = findProjectById(this.state.projects, projectId);
      const latestPersistedProject = this.persistedState.projects.find(
        (entry) => entry.id === projectId,
      );
      const latestOwner = latestProject?.agents.find(
        (agent) => agent.id === ownerId,
      );
      if (
        !latestProject ||
        !latestPersistedProject ||
        !latestProject.gitCommonDir ||
        !latestOwner ||
        latestOwner.kind !== "owner" ||
        !latestOwner.worktreePath ||
        !latestOwner.branch
      ) {
        throw new ArtifactProjectNotFoundError();
      }
      if (
        latestProject.defaultBranch !== request.targetBranch ||
        latestPersistedProject.defaultBranch !== request.targetBranch
      ) {
        throw new GitError(
          "Project default branch changed while waiting to merge; preview again",
        );
      }
      return await mergeOwnerToSource({
        repoRoot: latestProject.repoPath,
        gitCommonDir: latestProject.gitCommonDir,
        targetBranch: request.targetBranch,
        ownerWorktreePath: latestOwner.worktreePath,
        ownerBranch: latestOwner.branch,
        reviewedTargetHead: request.reviewedTargetHead,
        reviewedOwnerHead: request.reviewedOwnerHead,
      });
    } finally {
      try {
        await this.refreshProjectGitStatus(projectId);
      } finally {
        this.finishProjectOperation(operation);
        releaseSourceMutation();
      }
    }
  }

  async syncSourceToOwner(
    projectId: string,
    ownerId: string,
  ): Promise<SyncSourceToOwnerResponse> {
    this.assertRuntimeAcceptingRequests();
    this.assertProjectLifecycleAllowsMutation(projectId);
    const requestedProject = findProjectById(this.state.projects, projectId);
    const requestedOwner = requestedProject?.agents.find(
      (agent) => agent.id === ownerId,
    );
    if (
      !requestedProject ||
      !requestedProject.gitCommonDir ||
      !requestedOwner ||
      requestedOwner.kind !== "owner" ||
      !requestedOwner.threadId ||
      !requestedOwner.worktreePath ||
      !requestedOwner.branch
    ) {
      throw new ArtifactProjectNotFoundError();
    }
    if (requestedOwner.worktreeOrigin === "source") {
      throw new GitError("Source checkout Owners cannot be synced");
    }
    if (!requestedProject.defaultBranch) {
      throw new GitError("Project default branch is not initialized");
    }
    if (isOwnerTurnBusy(requestedOwner)) {
      throw new GitError(
        "Wait for the Owner to finish before syncing the source checkout",
      );
    }
    const activeWorker = requestedProject.agents.find(
      (agent) =>
        agent.kind === "worker" &&
        (agent.activeTurnId !== undefined ||
          agent.status === "Active" ||
          agent.status === "Running" ||
          agent.status === "Action required" ||
          agent.status === "Interrupting"),
    );
    if (activeWorker) {
      throw new GitError(
        "A Worker turn is active; wait for all Worker activity to finish before syncing",
      );
    }
    if (
      this.findPendingActionForOwner(requestedOwner.id) ||
      this.compactionController.hasPendingForOwner(requestedOwner.id)
    ) {
      throw new GitError(
        "Owner has a pending action or operation; resolve it before syncing",
      );
    }

    const releaseOwnerTurn = await this.ownerTurnOrdering.acquire(ownerId);
    let releaseSourceMutation: (() => void) | undefined;
    let operation: ProjectOperationWaiter | undefined;
    try {
      releaseSourceMutation =
        await this.projectSourceMutationOrdering.acquire(projectId);
      operation = this.beginProjectOperation(projectId);
      this.assertProjectLifecycleAllowsMutation(projectId);
      const latestProject = findProjectById(this.state.projects, projectId);
      const latestPersistedProject = this.persistedState.projects.find(
        (entry) => entry.id === projectId,
      );
      const latestOwner = latestProject?.agents.find(
        (agent) => agent.id === ownerId,
      );
      const latestPersistedOwner = latestPersistedProject?.owners.find(
        (owner) => owner.id === ownerId,
      );
      if (
        !latestProject ||
        !latestPersistedProject ||
        !latestProject.gitCommonDir ||
        !latestOwner ||
        latestOwner.kind !== "owner" ||
        latestOwner.worktreeOrigin === "source" ||
        !latestOwner.threadId ||
        latestOwner.threadId !== requestedOwner.threadId ||
        !latestOwner.worktreePath ||
        !latestOwner.branch ||
        !latestPersistedOwner ||
        latestPersistedOwner.worktreeOrigin === "source" ||
        resolve(latestPersistedOwner.worktreePath) !==
          resolve(latestOwner.worktreePath) ||
        latestPersistedOwner.branch !== latestOwner.branch
      ) {
        throw new ArtifactProjectNotFoundError();
      }
      if (
        !latestProject.defaultBranch ||
        latestPersistedProject.defaultBranch !== latestProject.defaultBranch
      ) {
        throw new GitError(
          "Project default branch changed while waiting to sync; retry the operation",
        );
      }
      if (isOwnerTurnBusy(latestOwner)) {
        throw new GitError(
          "Wait for the Owner to finish before syncing the source checkout",
        );
      }
      const latestActiveWorker = latestProject.agents.find(
        (agent) =>
          agent.kind === "worker" &&
          (agent.activeTurnId !== undefined ||
            agent.status === "Active" ||
            agent.status === "Running" ||
            agent.status === "Action required" ||
            agent.status === "Interrupting"),
      );
      if (latestActiveWorker) {
        throw new GitError(
          "A Worker turn is active; wait for all Worker activity to finish before syncing",
        );
      }
      if (
        this.findPendingActionForOwner(latestOwner.id) ||
        this.compactionController.hasPendingForOwner(latestOwner.id) ||
        this.isOwnerMutationBusy(latestOwner.id, false)
      ) {
        throw new GitError(
          "Owner has a pending action or operation; resolve it before syncing",
        );
      }
      return await mergeSourceToOwner({
        repoRoot: latestProject.repoPath,
        gitCommonDir: latestProject.gitCommonDir,
        targetBranch: latestProject.defaultBranch,
        ownerWorktreePath: latestOwner.worktreePath,
        ownerBranch: latestOwner.branch,
      });
    } finally {
      try {
        await this.refreshProjectGitStatus(projectId);
      } finally {
        if (operation) {
          this.finishProjectOperation(operation);
        }
        releaseSourceMutation?.();
        releaseOwnerTurn();
      }
    }
  }

  async setProjectDevelopmentStage(
    projectId: string,
    developmentStage: ProjectDevelopmentStage | null,
  ): Promise<UpdateProjectDevelopmentStageResponse> {
    this.assertRuntimeAcceptingRequests();
    if (
      developmentStage !== null &&
      !isProjectDevelopmentStage(developmentStage)
    ) {
      throw new Error("Development stage is invalid");
    }

    const operation = this.beginProjectOperation(projectId);
    const releaseStageOrdering =
      await this.projectDevelopmentStageOrdering.acquire(projectId);
    try {
      this.assertProjectLifecycleAllowsMutation(projectId);
      const persistedProject = this.persistedState.projects.find(
        (entry) => entry.id === projectId,
      );
      const currentProject = findProjectById(this.state.projects, projectId);
      if (!persistedProject || !currentProject) {
        throw new ArtifactProjectNotFoundError();
      }

      await this.persistStateUpdate((state) => ({
        ...state,
        projects: state.projects.map((project) =>
          project.id === projectId ? { ...project, developmentStage } : project,
        ),
      }));

      const latestProject =
        findProjectById(this.state.projects, projectId) ?? currentProject;
      const nextProject = { ...latestProject, developmentStage };
      this.state = {
        ...this.state,
        projects: updateProject(
          this.state.projects,
          projectId,
          () => nextProject,
        ),
        revision: this.nextRevision(),
      };
      this.emitProject(projectId);
      return { developmentStage };
    } finally {
      releaseStageOrdering();
      this.finishProjectOperation(operation);
    }
  }

  async importProject(
    request: ImportProjectRequest,
  ): Promise<ImportProjectResponse> {
    try {
      const result =
        await this.projectLifecycleController.importProject(request);
      if (
        this.nativeTrustStore &&
        (await this.nativeTrustStore.isTrustedRoot(result.project.repoPath))
      ) {
        this.nativeTrustedProjectIds.add(result.project.id);
        this.wakeTrustedNativeProjectQueues(result.project.id);
      }
      return result;
    } catch (error) {
      if (
        error instanceof Error &&
        (error as Error & { projectCloseRecovery?: boolean })
          .projectCloseRecovery
      ) {
        this.setRuntime(
          createRecoveryFailed("Project close recovery failed", error.message),
        );
      }
      throw error;
    }
  }

  private wakeTrustedNativeProjectQueues(projectId: string): void {
    if (this.runtimeKind !== "protocol") return;
    for (const agent of this.messageDispatchTargetsForProject(projectId)) {
      if (
        agent.kind !== "agent" ||
        !this.protocolRuntimeKind(agent.projectId, agent.agentId)
      ) {
        continue;
      }
      this.messageDispatchController.resumeTarget(agent, "recovery");
      void this.messageDispatchController.maybeDispatchNextQueuedMessage(agent);
    }
  }

  async closeProject(
    projectId: string,
    request: CloseProjectRequest,
  ): Promise<CloseProjectResponse> {
    const persistedProject = this.persistedState.projects.find(
      (project) => project.id === projectId,
    );
    if (
      persistedProject &&
      (persistedProject.owners.some(
        (owner) => owner.runtimeKind === "protocol",
      ) ||
        (persistedProject.workers ?? []).some(
          (worker) => worker.runtimeKind === "protocol",
        ))
    ) {
      throw new Error(
        "Protocol project close is unsupported in this MVP slice",
      );
    }
    try {
      return await this.projectLifecycleController.closeProject(
        projectId,
        request,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        (error as Error & { projectCloseRecovery?: boolean })
          .projectCloseRecovery
      ) {
        this.setRuntime(
          createRecoveryFailed("Project close recovery failed", error.message),
        );
      }
      throw error;
    }
  }

  private findPersistedProjectByCanonicalRoot(
    canonicalRoot: string,
  ): PersistedProjectV1 | undefined {
    return this.persistedState.projects.find((project) =>
      sameCanonicalRoot(project.repoRoot, canonicalRoot),
    );
  }

  private findPersistedCompaction(
    clientCompactionId: string,
  ): PersistedCompactionMarkerV1 | undefined {
    for (const project of this.persistedState.projects) {
      const marker = project.compactionMarkers?.find(
        (entry) => entry.clientCompactionId === clientCompactionId,
      );
      if (marker) {
        return marker;
      }
    }

    return undefined;
  }

  private updateStateAfterOwnerDetach(
    projectId: string,
    ownerId: string,
    retainedWorktree?: PersistedRetainedWorktreeV1,
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    if (!project) {
      throw new Error("Project is not available after Owner deletion");
    }
    const nextProject = projectAfterOwnerDetach(
      project,
      ownerId,
      retainedWorktree,
    );
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        projectId,
        () => nextProject,
      ),
      activeProjectId: projectId,
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: nextProject,
    });
  }

  private removeWorkerRecordsForOwner(
    projectId: string,
    ownerId: string,
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    const nextProject = project && projectWithoutOwnerWorkers(project, ownerId);
    if (!nextProject) {
      return;
    }
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        projectId,
        () => nextProject,
      ),
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: nextProject,
    });
  }

  private updateRetainedWorktreeState(
    projectId: string,
    worktreePath: string,
    removed: boolean,
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    if (!project) {
      return;
    }
    const nextProject = projectWithRetainedWorktreeStatus(
      project,
      worktreePath,
      removed,
    );
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        projectId,
        () => nextProject,
      ),
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: nextProject,
    });
  }

  private async persistDetachedOwner(
    projectId: string,
    ownerId: string,
    ownerWorktreePath: string,
    retainedWorktree: PersistedRetainedWorktreeV1 | undefined,
    deletion: PersistedOwnerDeletionV1,
  ): Promise<void> {
    await this.persistStateUpdate((state) =>
      persistedStateAfterOwnerDetach(state, {
        projectId,
        ownerId,
        ownerWorktreePath,
        retainedWorktree,
        deletion,
      }),
    );
  }

  private async prepareProjectDevelopmentStageContext(input: {
    projectId: string;
    threadId: string;
    stageUpdateId: string;
  }): Promise<ProjectStageDispatch | undefined> {
    const release = await this.projectDevelopmentStageOrdering.acquire(
      input.projectId,
    );
    const current = findProjectById(
      this.state.projects,
      input.projectId,
    )?.developmentStage;
    const generation = this.projectDevelopmentStageDeliveryCache.captureStart(
      input.threadId,
    );
    return {
      projectId: input.projectId,
      threadId: input.threadId,
      current,
      generation,
      release,
      context:
        this.projectDevelopmentStageDeliveryCache.contextForFreshTurnStart({
          threadId: input.threadId,
          current,
          stageUpdateId: input.stageUpdateId,
        }),
    };
  }

  private async sendWithProjectStage(
    stage: ProjectStageDispatch | undefined,
    send: (onSubmitted: () => void) => Promise<unknown>,
  ): Promise<unknown> {
    if (!stage) return send(() => undefined);
    let submitted = false;
    const onSubmitted = () => {
      if (submitted) {
        return;
      }
      submitted = true;
      stage.release();
    };
    try {
      const result = await send(onSubmitted);
      if (getString(getRecord(getRecord(result)?.turn)?.id)) {
        this.projectDevelopmentStageDeliveryCache.recordAcceptedStart(
          stage.threadId,
          stage.current,
          stage.generation,
        );
      } else {
        this.invalidateProjectDevelopmentStageStart(stage.threadId);
      }
      return result;
    } catch (error) {
      if (
        error instanceof AppServerRequestError &&
        error.requestOutcome === "uncertain"
      ) {
        this.invalidateProjectDevelopmentStageStart(stage.threadId);
      }
      throw error;
    } finally {
      if (!submitted) {
        stage.release();
      }
    }
  }

  private invalidateProjectDevelopmentStageStart(threadId: string): void {
    this.projectDevelopmentStageDeliveryCache.invalidateUncertainStart(
      threadId,
    );
  }

  private async dispatchOwnerMessageWithContext(
    record: PersistedQueuedMessageV1 & { projectId: string; threadId: string },
    dispatch: (
      additionalContext: PersistedUserMessageAttemptV1["additionalContext"],
      cycle: number,
      persistAttempt?: () => Promise<void>,
    ) => (onSubmitted: () => void) => Promise<unknown>,
    queuedBatch?: QueuedMessageBatchDispatch,
    stageUpdateId?: string,
  ): Promise<unknown> {
    const persistedOwner = () =>
      this.persistedState.projects
        .find((project) => project.id === record.projectId)
        ?.owners.find((owner) => owner.id === record.targetId);
    for (;;) {
      await this.compactionController.waitForCompletionWrites(
        record.targetId,
        record.threadId,
      );
      const owner = persistedOwner();
      if (!owner || owner.threadId !== record.threadId) {
        throw new Error("Persisted Owner thread is not available");
      }
      const cycle = owner.contextLifecycle?.cycle ?? 0;
      const temporaryDocumentsPath =
        await this.temporaryDocumentStore.prepareOwnerDirectory(
          record.projectId,
          record.targetId,
        );
      let snapshot = owner.contextLifecycle?.snapshot;
      if (!snapshot) {
        const workerPresets = await this.workerPresetCatalog.list();
        const project = findProjectById(this.state.projects, record.projectId);
        if (!project) {
          throw new Error("Owner application context project is unavailable");
        }
        snapshot = {
          frozenAt: nowIso(this.now),
          values: buildOwnerCycleContext({
            project,
            ownerId: record.targetId,
            workerPresets,
            cycle,
            temporaryDocumentsPath,
          }),
        };
      }
      const frozenSnapshot = snapshot;
      let stage: ProjectStageDispatch | undefined;
      try {
        stage = stageUpdateId
          ? await this.prepareProjectDevelopmentStageContext({
              projectId: record.projectId,
              threadId: record.threadId,
              stageUpdateId,
            })
          : undefined;
        let additionalContext = stage?.context;
        let nextLifecycle: PersistedOwnerContextLifecycleV1 | undefined;
        const selectedMemberIds = new Set(
          queuedBatch?.members.map((member) => member.clientUserMessageId) ??
            [],
        );
        const bindingMessageId =
          owner.contextLifecycle?.snapshot?.clientUserMessageId;
        const contextMemberId = queuedBatch
          ? bindingMessageId
            ? selectedMemberIds.has(bindingMessageId)
              ? bindingMessageId
              : undefined
            : queuedBatch.members[0]?.clientUserMessageId
          : bindingMessageId === undefined ||
              bindingMessageId === record.clientUserMessageId
            ? record.clientUserMessageId
            : undefined;
        if (contextMemberId) {
          const contextValues = (
            owner.contextLifecycle?.snapshot ?? frozenSnapshot
          ).values;
          additionalContext = {
            ...ownerContextEntries(contextValues),
            ...(additionalContext ?? {}),
          };
          if (
            !contextValues.some((value) =>
              value.includes(
                `Temporary document directory: ${temporaryDocumentsPath}`,
              ),
            )
          ) {
            additionalContext = {
              ...additionalContext,
              ...ownerTemporaryDocumentsContextEntry(
                temporaryDocumentsPath,
                cycle,
              ),
            };
          }
        }
        if (queuedBatch && !bindingMessageId && contextMemberId) {
          nextLifecycle = {
            cycle,
            snapshot: {
              ...(owner.contextLifecycle?.snapshot ?? frozenSnapshot),
              clientUserMessageId: contextMemberId,
            },
          };
        }

        const persistAttempt = queuedBatch
          ? async (): Promise<void> => {
              const first = queuedBatch.members[0];
              if (!first) throw new Error("Queued message batch is empty");
              const attempt: PersistedUserMessageAttemptV1 = {
                version: 1,
                wireRequestId: queuedBatch.wireRequestId,
                targetKind: first.targetKind,
                targetId: first.targetId,
                ...(first.projectId ? { projectId: first.projectId } : {}),
                conversationId: first.conversationId,
                threadId: record.threadId,
                inputText: record.body,
                ...(additionalContext ? { additionalContext } : {}),
                members: queuedBatch.members.map((member) => ({
                  clientUserMessageId: member.clientUserMessageId,
                  body: member.body,
                  ...(member.inlineImages?.length
                    ? {
                        inlineImages: member.inlineImages.map((image) => ({
                          ...image,
                        })),
                      }
                    : {}),
                  ...(member.inputKind ? { inputKind: member.inputKind } : {}),
                  ...(member.sender ? { sender: member.sender } : {}),
                  dispatchMode: member.dispatchMode,
                  ...(member.requestedDispatchMode
                    ? { requestedDispatchMode: member.requestedDispatchMode }
                    : {}),
                  ...(member.artifactReferences
                    ? { artifactReferences: [...member.artifactReferences] }
                    : {}),
                  createdAt: member.createdAt,
                })),
                createdAt: nowIso(this.now),
              };
              const persisted = await queuedBatch.persistPreparedAttempt(
                attempt,
                {
                  projectId: record.projectId,
                  ownerId: record.targetId,
                  threadId: record.threadId,
                  cycle,
                  expectedBindingMessageId: bindingMessageId,
                  ...(nextLifecycle ? { nextLifecycle } : {}),
                },
              );
              if (!persisted) {
                throw new Error("Owner context changed before batch dispatch");
              }
            }
          : undefined;
        if (!queuedBatch) {
          await this.persistStateUpdate((state) => {
            const project = state.projects.find(
              (entry) => entry.id === record.projectId,
            );
            const currentOwner = project?.owners.find(
              (entry) => entry.id === record.targetId,
            );
            if (!currentOwner || currentOwner.threadId !== record.threadId) {
              throw new Error("Persisted Owner thread is not available");
            }
            if ((currentOwner.contextLifecycle?.cycle ?? 0) !== cycle) {
              return state;
            }
            const currentSnapshot = currentOwner.contextLifecycle?.snapshot;
            const directSnapshot = currentSnapshot ?? frozenSnapshot;
            if (
              directSnapshot.clientUserMessageId &&
              directSnapshot.clientUserMessageId !== record.clientUserMessageId
            ) {
              additionalContext = stage?.context;
              return state;
            }
            additionalContext = {
              ...ownerContextEntries(directSnapshot.values),
              ...(additionalContext ?? {}),
            };
            if (
              !directSnapshot.values.some((value) =>
                value.includes(
                  `Temporary document directory: ${temporaryDocumentsPath}`,
                ),
              )
            ) {
              additionalContext = {
                ...additionalContext,
                ...ownerTemporaryDocumentsContextEntry(
                  temporaryDocumentsPath,
                  cycle,
                ),
              };
            }
            nextLifecycle = {
              cycle,
              snapshot: {
                ...directSnapshot,
                clientUserMessageId: record.clientUserMessageId,
              },
            };
            return {
              ...state,
              projects: state.projects.map((entry) =>
                entry.id === record.projectId
                  ? {
                      ...entry,
                      owners: entry.owners.map((entryOwner) =>
                        entryOwner.id === record.targetId
                          ? {
                              ...entryOwner,
                              contextLifecycle: nextLifecycle,
                            }
                          : entryOwner,
                      ),
                    }
                  : entry,
              ),
              queuedMessages: state.queuedMessages?.some(
                (entry) =>
                  entry.clientUserMessageId === record.clientUserMessageId,
              )
                ? state.queuedMessages
                : [
                    ...(state.queuedMessages ?? []),
                    { ...record, outcomeUnknown: true },
                  ],
              ...(additionalContext
                ? {
                    userMessageAttempts: [
                      ...(state.userMessageAttempts ?? []),
                      {
                        version: 1,
                        wireRequestId: record.clientUserMessageId,
                        targetKind: "agent",
                        targetId: record.targetId,
                        projectId: record.projectId,
                        conversationId: record.conversationId,
                        threadId: record.threadId,
                        inputText: this.messageBodyForAgent(
                          record.body,
                          record.sender,
                          record.inputKind,
                        ),
                        additionalContext,
                        members: [
                          {
                            clientUserMessageId: record.clientUserMessageId,
                            body: record.body,
                            ...(record.inlineImages?.length
                              ? {
                                  inlineImages: record.inlineImages.map(
                                    (image) => ({ ...image }),
                                  ),
                                }
                              : {}),
                            ...(record.inputKind
                              ? { inputKind: record.inputKind }
                              : {}),
                            ...(record.sender ? { sender: record.sender } : {}),
                            dispatchMode: record.dispatchMode,
                            ...(record.requestedDispatchMode
                              ? {
                                  requestedDispatchMode:
                                    record.requestedDispatchMode,
                                }
                              : {}),
                            ...(record.artifactReferences
                              ? {
                                  artifactReferences: [
                                    ...record.artifactReferences,
                                  ],
                                }
                              : {}),
                            createdAt: record.createdAt,
                          },
                        ],
                        createdAt: nowIso(this.now),
                      },
                    ],
                  }
                : {}),
            };
          }, true);
          if (
            record.inlineImages?.length &&
            this.messageDispatchController.findPersistedQueuedMessage(
              record.clientUserMessageId,
            )
          ) {
            await this.removeConversationMessageImageDrafts(
              record.conversationId,
              record.inlineImages,
            );
          }
        }
        if (queuedBatch) {
          await this.compactionController.waitForCompletionWrites(
            record.targetId,
            record.threadId,
          );
          const currentOwner = persistedOwner();
          if (
            (currentOwner?.contextLifecycle?.cycle ?? 0) !== cycle ||
            currentOwner?.contextLifecycle?.snapshot?.clientUserMessageId !==
              bindingMessageId
          ) {
            stage?.release();
            stage = undefined;
            continue;
          }
          const send = dispatch(additionalContext, cycle, persistAttempt);
          return await this.sendWithProjectStage(stage, send);
        }
        const send = dispatch(additionalContext, cycle);
        await this.compactionController.waitForCompletionWrites(
          record.targetId,
          record.threadId,
        );
        if (persistedOwner()?.contextLifecycle?.cycle !== cycle) {
          stage?.release();
          stage = undefined;
          continue;
        }
        return await this.sendWithProjectStage(stage, send);
      } catch (error) {
        stage?.release();
        throw error;
      }
    }
  }

  private async releaseOwnerContextDispatch(input: {
    projectId: string;
    ownerId: string;
    threadId: string;
    cycle: number;
    clientUserMessageId: string;
    removeQueuedRecord: boolean;
  }): Promise<void> {
    await this.persistStateUpdate((state) => {
      const owner = state.projects
        .find((project) => project.id === input.projectId)
        ?.owners.find((entry) => entry.id === input.ownerId);
      const releaseBinding = !(
        owner?.threadId !== input.threadId ||
        owner.contextLifecycle?.cycle !== input.cycle ||
        owner.contextLifecycle.snapshot?.clientUserMessageId !==
          input.clientUserMessageId
      );
      if (!releaseBinding && !input.removeQueuedRecord) {
        return state;
      }
      return {
        ...state,
        projects: state.projects.map((project) =>
          project.id === input.projectId
            ? {
                ...project,
                owners: project.owners.map((entry) =>
                  releaseBinding && entry.id === input.ownerId
                    ? {
                        ...entry,
                        contextLifecycle: {
                          cycle: input.cycle,
                          snapshot: {
                            ...entry.contextLifecycle!.snapshot!,
                            clientUserMessageId: undefined,
                          },
                        },
                      }
                    : entry,
                ),
              }
            : project,
        ),
        ...(input.removeQueuedRecord
          ? {
              queuedMessages: state.queuedMessages?.filter(
                (entry) =>
                  entry.clientUserMessageId !== input.clientUserMessageId,
              ),
            }
          : {}),
      };
    }, true);
  }

  private async sendQueuedAgentBatch(
    ownerId: string,
    batch: QueuedMessageBatchDispatch,
    inputText: string,
  ): Promise<SendMessageResponse> {
    const first = batch.members[0];
    const project = first?.projectId
      ? findProjectById(this.state.projects, first.projectId)
      : undefined;
    const owner = project?.agents.find((agent) => agent.id === ownerId);
    if (!first || !project || !owner?.threadId) {
      throw new Error("Queued message target is unavailable");
    }
    if (this.workerController.hasPendingClose(ownerId)) {
      throw new Error("Worker is closing");
    }
    if (
      this.getMessageDispatchTargetSnapshot({
        kind: "agent",
        projectId: project.id,
        agentId: ownerId,
      })?.pendingCompaction
    ) {
      throw new Error(
        "Wait for context compaction to finish before sending a message",
      );
    }
    const execute = async (): Promise<SendMessageResponse> => {
      let currentProject =
        findProjectById(this.state.projects, project.id) ?? project;
      let currentOwner = findAgentById(currentProject, ownerId) ?? owner;
      let operationMode: "start" | "steer" = "start";
      let acceptedTurnId: string | undefined;
      try {
        this.assertProjectLifecycleAllowsMutation(currentProject.id);
        currentProject =
          findProjectById(this.state.projects, project.id) ?? currentProject;
        currentOwner = findAgentById(currentProject, ownerId) ?? currentOwner;
        if (!currentOwner.threadId) {
          throw new Error("Agent thread is not available");
        }
        operationMode =
          first.requestedDispatchMode === "steer" && currentOwner.activeTurnId
            ? "steer"
            : "start";
        if (this.protocolRuntimeKind(currentProject.id, currentOwner.id)) {
          if (
            batch.members.some(
              (member) => member.inlineImages?.length || member.inputKind,
            )
          ) {
            throw new Error(
              "Protocol image and structured input are unsupported in this MVP slice",
            );
          }
          const protocolResult = await this.runProtocolAgentTurn({
            projectId: currentProject.id,
            agent: currentOwner,
            body: inputText,
            bodyAlreadyRendered: true,
            clientUserMessageId: batch.wireRequestId,
            dispatchMode: "queue",
            ...(first.requestedDispatchMode
              ? { requestedDispatchMode: first.requestedDispatchMode }
              : {}),
            ...(first.sender ? { sender: first.sender } : {}),
            queuedBatch: batch,
          });
          acceptedTurnId = protocolResult.turnId;
          return {
            accepted: true,
            turnId: protocolResult.turnId,
            clientUserMessageId: batch.wireRequestId,
            dispatchMode: "queue",
            outcome: "accepted",
            queued: false,
          };
        }
        const appServer = await this.ensureAppServer();
        if (currentOwner.kind === "worker" && !currentOwner.activeTurnId) {
          await this.workerController.updateWorkerRuntime(
            currentProject.id,
            ownerId,
            { status: "Running" },
          );
          currentProject =
            findProjectById(this.state.projects, project.id) ?? currentProject;
          currentOwner = findAgentById(currentProject, ownerId) ?? currentOwner;
        }

        let workerPermission: WorkerPermissionPolicy | undefined;
        if (currentOwner.kind === "worker") {
          const parentOwnerId = currentOwner.parentOwnerId;
          if (!parentOwnerId) {
            throw new Error("Worker Owner is not available");
          }
          const stagingPath = await this.prepareWorkerArtifactStaging(
            currentProject.id,
            parentOwnerId,
            currentOwner.id,
            currentOwner.name,
          );
          const temporaryDocumentsPath =
            await this.temporaryDocumentStore.prepareWorkerDirectory(
              currentProject.id,
              parentOwnerId,
              currentOwner.id,
            );
          const ownerWorktreePath = currentProject.agents.find(
            (agent) => agent.id === parentOwnerId,
          )?.worktreePath;
          if (!ownerWorktreePath) {
            throw new Error("Worker Owner worktree is not available");
          }
          workerPermission = await workerPermissionForPreset({
            workspaceAccess: currentOwner.workspaceAccess ?? "read-only",
            ownerWorktreePath,
            stagingPath,
            temporaryDocumentsPath,
            presetId: currentOwner.presetId,
          });
        }
        const ownerSandboxPolicy = ownerTurnSandboxPolicy(
          currentOwner,
          currentOwner.kind === "owner"
            ? this.temporaryDocumentStore.ownerDirectory(
                currentProject.id,
                currentOwner.id,
              )
            : undefined,
        );
        if (first.inlineImages?.length) {
          await this.promoteConversationMessageImages(
            first.conversationId,
            first.body,
            first.inlineImages,
          );
        }
        const appServerInput = await this.buildConversationMessageImageInput(
          first.conversationId,
          inputText,
          shiftMessageImageReferences(
            first.body,
            inputText,
            first.inlineImages,
          ),
        );
        const params: JsonRecord = {
          threadId: currentOwner.threadId,
          clientUserMessageId: batch.wireRequestId,
          input: appServerInput,
          ...(operationMode === "steer" && currentOwner.activeTurnId
            ? { expectedTurnId: currentOwner.activeTurnId }
            : {}),
          ...(operationMode === "start" && currentOwner.model
            ? { model: currentOwner.model }
            : {}),
          ...(operationMode === "start" &&
          resolveOwnerEffort(this.state.runtime.modelCatalog, currentOwner)
            ? {
                effort: resolveOwnerEffort(
                  this.state.runtime.modelCatalog,
                  currentOwner,
                ),
              }
            : {}),
          ...(currentOwner.kind === "worker" && workerPermission
            ? {
                sandboxPolicy: workerPermission.sandboxPolicy,
                runtimeWorkspaceRoots: workerPermission.runtimeWorkspaceRoots,
              }
            : {}),
          ...(currentOwner.kind === "owner" &&
          operationMode === "start" &&
          ownerSandboxPolicy
            ? { sandboxPolicy: ownerSandboxPolicy }
            : {}),
        };
        const method = operationMode === "steer" ? "turn/steer" : "turn/start";
        const dispatch =
          (
            additionalContext: PersistedUserMessageAttemptV1["additionalContext"],
            _cycle: number,
            persistAttempt?: () => Promise<void>,
          ): ((onSubmitted: () => void) => Promise<unknown>) =>
          async (onSubmitted = () => undefined) => {
            this.assertProjectLifecycleAllowsMutation(currentProject.id);
            let workerStage: ProjectStageDispatch | undefined;
            try {
              workerStage =
                currentOwner.kind === "worker" && operationMode === "start"
                  ? await this.prepareProjectDevelopmentStageContext({
                      projectId: currentProject.id,
                      threadId: currentOwner.threadId!,
                      stageUpdateId: batch.wireRequestId,
                    })
                  : undefined;
              const requestAdditionalContext =
                workerStage?.context ?? additionalContext;
              if (persistAttempt) {
                await persistAttempt();
              } else {
                const attempt: PersistedUserMessageAttemptV1 = {
                  version: 1,
                  wireRequestId: batch.wireRequestId,
                  targetKind: first.targetKind,
                  targetId: first.targetId,
                  ...(first.projectId ? { projectId: first.projectId } : {}),
                  conversationId: first.conversationId,
                  threadId: currentOwner.threadId,
                  inputText,
                  ...(requestAdditionalContext
                    ? { additionalContext: requestAdditionalContext }
                    : {}),
                  members: batch.members.map((member) => ({
                    clientUserMessageId: member.clientUserMessageId,
                    body: member.body,
                    ...(member.inlineImages?.length
                      ? {
                          inlineImages: member.inlineImages.map((image) => ({
                            ...image,
                          })),
                        }
                      : {}),
                    ...(member.inputKind
                      ? { inputKind: member.inputKind }
                      : {}),
                    ...(member.sender ? { sender: member.sender } : {}),
                    dispatchMode: member.dispatchMode,
                    ...(member.requestedDispatchMode
                      ? { requestedDispatchMode: member.requestedDispatchMode }
                      : {}),
                    ...(member.artifactReferences
                      ? { artifactReferences: [...member.artifactReferences] }
                      : {}),
                    createdAt: member.createdAt,
                  })),
                  createdAt: nowIso(this.now),
                };
                const persisted = await batch.persistPreparedAttempt(attempt);
                if (!persisted) {
                  throw new Error(
                    "Queued message batch changed before dispatch",
                  );
                }
              }
              return await this.sendWithProjectStage(
                workerStage,
                (stageSubmitted) => {
                  const request = appServer.request(method, {
                    ...params,
                    ...(requestAdditionalContext
                      ? { additionalContext: requestAdditionalContext }
                      : {}),
                  });
                  onSubmitted();
                  stageSubmitted();
                  return request;
                },
              );
            } catch (error) {
              workerStage?.release();
              throw error;
            }
          };
        const request = () =>
          currentOwner.kind === "owner"
            ? this.dispatchOwnerMessageWithContext(
                {
                  ...first,
                  body: inputText,
                  projectId: currentProject.id,
                  threadId: currentOwner.threadId!,
                },
                dispatch,
                batch,
                operationMode === "start" ? batch.wireRequestId : undefined,
              )
            : dispatch(undefined, 0)(() => undefined);
        const result = await request();
        const turnId =
          operationMode === "steer"
            ? getString(getRecord(result)?.turnId)
            : getString(getRecord(getRecord(result)?.turn)?.id);
        if (!turnId) {
          throw new Error("Queued turn request did not return a turn id");
        }
        acceptedTurnId = turnId;
        this.updateOwnerStatus(ownerId, "Running", turnId);
        if (operationMode === "start") {
          const turn = getRecord(getRecord(result)?.turn);
          if (turn) {
            this.applyTurnSnapshot(currentProject.id, ownerId, turn, false);
          }
        }
        return {
          accepted: true,
          turnId,
          clientUserMessageId: batch.wireRequestId,
          dispatchMode: "queue",
          outcome: "accepted",
          queued: false,
        };
      } catch (error) {
        if (
          acceptedTurnId === undefined &&
          currentOwner.kind === "worker" &&
          operationMode === "start"
        ) {
          const errorInfo = getAppServerErrorInfo(
            error,
            "Unexpected app-server failure",
          );
          await this.handleWorkerStartFailure(
            project.id,
            ownerId,
            batch.wireRequestId,
            formatAppServerErrorInfo(errorInfo),
          );
        }
        throw error;
      }
    };

    if (owner.kind === "worker") {
      return this.workerController.enqueueWorkerOperation(ownerId, execute);
    }
    return (async () => {
      const releaseOwnerTurn = await this.ownerTurnOrdering.acquire(ownerId);
      try {
        return await execute();
      } finally {
        releaseOwnerTurn();
      }
    })();
  }

  private async handleWorkerStartFailure(
    projectId: string,
    workerId: string,
    requestId: string,
    visibleMessage: string,
  ): Promise<void> {
    const workerRecord = findProjectById(
      this.state.projects,
      projectId,
    )?.workers?.find((entry) => entry.id === workerId);
    if (!workerRecord) return;
    await this.workerController.updateWorkerRuntime(projectId, workerId, {
      status: "Error",
      runtimeError: visibleMessage,
    });
    await this.enqueueWorkerMessageToOwner({
      projectId,
      ownerId: workerRecord.ownerId,
      workerId: workerRecord.id,
      messageId: "worker-send-error:" + workerRecord.id + ":" + requestId,
      body: "Worker turn failed to start: " + visibleMessage,
      workerError: true,
    });
  }

  async deleteOwner(
    ownerId: string,
    request: DeleteOwnerRequest,
    context: RequestContext = {},
  ): Promise<DeleteOwnerResponse> {
    return this.ownerDeletionController.deleteOwner(ownerId, request, {
      requestId: context.requestId,
    });
  }

  async getOwnerDeletionWorktreeStatus(
    ownerId: string,
  ): Promise<OwnerDeletionWorktreeStatusResponse> {
    return {
      ownerId,
      worktreeStatus:
        await this.projectGitMemoryController.getOwnerDeletionWorktreeStatus(
          ownerId,
        ),
    };
  }

  async compactOwner(
    ownerId: string,
    request: CompactOwnerRequest,
    context: RequestContext = {},
  ): Promise<CompactOwnerResponse> {
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    if (project && this.protocolRuntimeKind(project.id, ownerId)) {
      throw new Error("Protocol compaction is unsupported in this MVP slice");
    }
    return this.compactionController.compactOwner(ownerId, request, {
      requestId: context.requestId,
    });
  }

  async compactWorker(
    workerId: string,
    request: CompactOwnerRequest,
    context: RequestContext = {},
  ): Promise<CompactOwnerResponse> {
    const project = findProjectByOwnerId(this.state.projects, workerId);
    if (
      project?.origin !== "live" ||
      !project?.agents.some(
        (agent) =>
          agent.id === workerId &&
          agent.kind === "worker" &&
          agent.origin === "live",
      )
    ) {
      throw new Error("Worker not found");
    }
    if (this.protocolRuntimeKind(project.id, workerId)) {
      throw new Error("Protocol compaction is unsupported in this MVP slice");
    }
    return this.compactionController.compactOwner(workerId, request, {
      requestId: context.requestId,
    });
  }

  async createOwner(
    projectId: string,
    request: CreateOwnerRequest,
    context: RequestContext = {},
  ): Promise<CreateOwnerResponse> {
    return this.ownerCreationController.createOwner(projectId, request, {
      requestId: context.requestId,
    });
  }

  async createWorker(
    projectId: string,
    ownerId: string,
    request: CreateWorkerRequest,
    context: RequestContext = {},
  ): Promise<{
    accepted: boolean;
    project: Project;
    worker: Worker;
    clientCreateWorkerId: string;
    error?: string;
  }> {
    return this.workerController.createWorker(
      projectId,
      ownerId,
      request,
      context,
    );
  }

  private async enqueueWorkerMessageToOwner(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
    messageId: string;
    body: string;
    workerError?: boolean;
    artifactReferences?: string[];
  }): Promise<void> {
    const project = findProjectById(this.state.projects, input.projectId);
    const owner = project?.agents.find(
      (agent) => agent.id === input.ownerId && agent.kind === "owner",
    );
    const worker = project?.workers?.find(
      (entry) => entry.id === input.workerId && entry.ownerId === input.ownerId,
    );
    const ownerThreadId = owner?.threadId;
    if (!project || !owner || !worker?.threadId || !ownerThreadId) {
      throw new Error("Worker Owner message target is unavailable");
    }
    const conversation = findConversation(project, owner.conversationId);
    if (!conversation) {
      throw new Error("Worker Owner conversation is unavailable");
    }
    const record: PersistedQueuedMessageV1 = {
      version: 1,
      clientUserMessageId: input.messageId,
      targetKind: "agent",
      targetId: owner.id,
      projectId: project.id,
      conversationId: conversation.id,
      threadId: ownerThreadId,
      body: input.body,
      sender: {
        kind: "worker",
        name: worker.name,
        workerId: worker.id,
        ...(input.workerError ? { workerError: true } : {}),
      },
      dispatchMode: "queue",
      ...(input.artifactReferences
        ? { artifactReferences: [...input.artifactReferences] }
        : {}),
      createdAt: nowIso(this.now),
    };
    await this.messageDispatchController.persistQueuedMessage(record);
    const saved = this.messageDispatchController.findPersistedQueuedMessage(
      record.clientUserMessageId,
    );
    if (!saved) {
      return;
    }
    this.messageDispatchController.recordQueuedMessageTimeline(saved);
    const target: MessageDispatchTarget = {
      kind: "agent",
      projectId: project.id,
      agentId: owner.id,
    };
    this.wakeRecoveredOwnerQueueForWorkerNotice(target);
    if (this.messageDispatchController.hasWorkerMessageForTarget(target)) {
      void this.messageDispatchController.maybeDispatchNextQueuedMessage(
        target,
      );
    }
  }

  private messageBodyForAgent(
    body: string,
    sender?: PersistedMessageSenderV1,
    inputKind?: PersistedQueuedMessageV1["inputKind"],
  ): string {
    return renderSingleMessageInput(body, sender, inputKind);
  }

  async revertOwnerConversation(
    ownerId: string,
    request: RevertOwnerConversationRequest,
  ): Promise<RevertOwnerConversationResponse> {
    this.assertBootstrapDispatchReady();
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    const owner = project?.agents.find((agent) => agent.id === ownerId);
    const conversation = owner
      ? findConversation(project!, owner.conversationId)
      : undefined;
    if (!project || !owner || !conversation) {
      throw new Error("Owner conversation is not available");
    }
    if (this.protocolRuntimeKind(project.id, owner.id)) {
      throw new Error(
        "Protocol conversation revert is unsupported in this MVP slice",
      );
    }
    if (request.conversationId !== conversation.id) {
      throw new Error("Conversation does not belong to this Owner");
    }
    if (!owner.threadId || request.threadId !== owner.threadId) {
      throw new Error("Owner thread changed; reload the conversation");
    }
    if (owner.status !== "Idle" || owner.activeTurnId) {
      throw new Error("Conversation revert requires an idle Owner turn");
    }
    if (this.findPendingActionForOwner(ownerId)) {
      throw new Error("Resolve the pending action before reverting history");
    }
    const target: MessageDispatchTarget = {
      kind: "agent",
      projectId: project.id,
      agentId: ownerId,
    };
    if (this.messageDispatchController.queuedMessagesForTarget(target).length) {
      throw new Error(
        "Remove or send queued messages before reverting history",
      );
    }
    if (this.compactionController.hasPendingForOwner(ownerId)) {
      throw new Error(
        "Wait for context compaction to finish before reverting history",
      );
    }
    this.assertOwnerThreadMutationAvailable(ownerId);

    const outcome = this.persistedState.userMessageOutcomes?.find(
      (entry) =>
        entry.clientUserMessageId === request.clientUserMessageId &&
        entry.targetKind === "agent" &&
        entry.targetId === ownerId &&
        entry.projectId === project.id,
    );
    if (!outcome) {
      throw new Error("Only an accepted Owner message can be reverted");
    }
    const attempt = outcome.latestAttemptId
      ? this.persistedState.userMessageAttempts?.find(
          (entry) => entry.wireRequestId === outcome.latestAttemptId,
        )
      : this.persistedState.userMessageAttempts?.find((entry) =>
          entry.members.some(
            (member) =>
              member.clientUserMessageId === request.clientUserMessageId,
          ),
        );
    if (
      !attempt ||
      attempt.targetKind !== "agent" ||
      attempt.targetId !== ownerId ||
      attempt.projectId !== project.id ||
      attempt.conversationId !== conversation.id ||
      attempt.threadId !== owner.threadId ||
      attempt.members.length !== 1 ||
      attempt.members[0]?.clientUserMessageId !== request.clientUserMessageId
    ) {
      throw new Error("Revert requires a single-message persisted attempt");
    }
    const localMessage = (
      conversation.timelineItems ?? conversation.messages
    ).find(
      (item) =>
        item.kind === "message" &&
        (item.id === request.clientUserMessageId ||
          item.clientUserMessageId === request.clientUserMessageId),
    );
    if (
      !localMessage ||
      localMessage.kind !== "message" ||
      localMessage.authorKind !== "user" ||
      localMessage.deliveryStatus !== "sent" ||
      !localMessage.turnId ||
      !localMessage.itemId
    ) {
      throw new Error(
        "The selected message has no authoritative provider identity",
      );
    }

    const pendingRevert = {
      threadId: owner.threadId,
      deferred: createDeferredPromise<void>(),
    };
    if (this.pendingOwnerRevertsByThreadId.has(owner.threadId)) {
      throw new Error("Owner history revert is already in progress");
    }
    this.pendingOwnerRevertsByThreadId.set(owner.threadId, pendingRevert);
    const projectOperation = this.beginProjectOperation(project.id);
    let revertRequestSubmitted = false;
    let mutationMayHaveCommitted = false;
    try {
      const appServer = await this.ensureAppServer();
      const readResponse = await appServer.request("thread/read", {
        threadId: owner.threadId,
        includeTurns: true,
      });
      const readThread = getRecord(getRecord(readResponse)?.thread);
      if (!readThread || getString(readThread.id) !== owner.threadId) {
        throw new Error("thread/read did not return the Owner thread");
      }
      if (
        readThread.ephemeral === true ||
        getString(readThread.historyMode) !== "paginated"
      ) {
        throw new Error(
          "Conversation history is not a paginated persistent thread",
        );
      }
      const rawTurns = (getArray(readThread.turns) ?? []).map(getRecord);
      const turnIndex = rawTurns.findIndex(
        (turn) => getString(turn?.id) === localMessage.turnId,
      );
      const rawTurn = rawTurns[turnIndex];
      const rawItems = rawTurn ? (getArray(rawTurn.items) ?? []) : [];
      const rawItemIndex = rawItems.findIndex(
        (item) => getString(getRecord(item)?.id) === localMessage.itemId,
      );
      const firstUserItemIndex = rawItems.findIndex(
        (item) => getString(getRecord(item)?.type) === "userMessage",
      );
      if (
        !rawTurn ||
        rawTurn.status === "inProgress" ||
        rawItemIndex === -1 ||
        firstUserItemIndex !== rawItemIndex
      ) {
        throw new Error(
          "The selected message is not the first input of a completed turn",
        );
      }
      let revertResponse: Promise<unknown> | undefined;
      await this.appServerRouter.runOwnerThreadRequestBarrier(
        owner.threadId,
        () => {
          const currentOwner = findProjectById(
            this.state.projects,
            project.id,
          )?.agents.find((agent) => agent.id === ownerId);
          if (
            !currentOwner ||
            currentOwner.activeTurnId ||
            currentOwner.status !== "Idle"
          ) {
            throw new Error("Owner changed while preparing history revert");
          }
          revertRequestSubmitted = true;
          revertResponse = appServer.request("thread/revert", {
            threadId: owner.threadId,
            beforeTurnId: localMessage.turnId,
          });
        },
      );
      await revertResponse;
      mutationMayHaveCommitted = true;
      this.invalidateProjectDevelopmentStageStart(owner.threadId);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          pendingRevert.deferred.promise,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Timed out waiting for thread/reverted")),
              OWNER_REVERT_NOTIFICATION_TIMEOUT_MS,
            );
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      const refreshedResponse = await appServer.request("thread/read", {
        threadId: owner.threadId,
        includeTurns: true,
      });
      const refreshedThread = getRecord(getRecord(refreshedResponse)?.thread);
      const refreshedTurns = getArray(refreshedThread?.turns);
      if (
        !refreshedThread ||
        getString(refreshedThread.id) !== owner.threadId ||
        !refreshedTurns ||
        refreshedTurns.length !== turnIndex ||
        refreshedTurns.some(
          (turn, index) => getRecord(turn)?.id !== rawTurns[index]?.id,
        )
      ) {
        throw new Error(
          "Could not verify the retained Owner conversation history",
        );
      }
      const retainedTurnIds = new Set(
        refreshedTurns.map(getRecord).flatMap((turn) => {
          const turnId = getString(turn?.id);
          return turnId ? [turnId] : [];
        }),
      );
      const retainedItemIds = new Set(
        refreshedTurns.flatMap((rawTurn) =>
          (getArray(getRecord(rawTurn)?.items) ?? []).flatMap((rawItem) => {
            const itemId = getString(getRecord(rawItem)?.id);
            return itemId ? [itemId] : [];
          }),
        ),
      );
      await this.persistStateUpdate((state) => ({
        ...state,
        projects: state.projects.map((entry) =>
          entry.id === project.id
            ? {
                ...entry,
                compactionMarkers: (entry.compactionMarkers ?? []).filter(
                  (marker) =>
                    marker.ownerId !== ownerId ||
                    marker.threadId !== owner.threadId ||
                    retainedItemIds.has(marker.itemId) ||
                    (marker.providerItemId !== undefined &&
                      retainedItemIds.has(marker.providerItemId)),
                ),
                owners: entry.owners.map((entryOwner) =>
                  entryOwner.id === ownerId
                    ? {
                        ...entryOwner,
                        contextLifecycle: {
                          cycle: (entryOwner.contextLifecycle?.cycle ?? 0) + 1,
                        },
                      }
                    : entryOwner,
                ),
              }
            : entry,
        ),
      }));
      this.applyThreadSnapshot(project.id, ownerId, refreshedThread, false, {
        preserveTransientItems: false,
        retainedTurnIds,
        retainedItemIds,
      });
      this.ownerRevertRecoveryRequired.delete(owner.threadId);
      return {
        accepted: true,
        conversationId: conversation.id,
        threadId: owner.threadId,
        clientUserMessageId: request.clientUserMessageId,
        beforeTurnId: localMessage.turnId,
        restoredInput: outcome.body,
        revision: this.state.revision,
      };
    } catch (error) {
      const appServerCode =
        error instanceof AppServerRequestError
          ? error.info.appServerCode
          : undefined;
      const definiteRejection =
        appServerCode !== undefined &&
        appServerCode >= -32602 &&
        appServerCode <= -32600;
      const mayHaveCommitted =
        mutationMayHaveCommitted ||
        (revertRequestSubmitted && !definiteRejection);
      if (mayHaveCommitted) {
        if (!mutationMayHaveCommitted) {
          this.invalidateProjectDevelopmentStageStart(owner.threadId);
        }
        this.ownerRevertRecoveryRequired.add(owner.threadId);
        throw new AppServerRequestError(
          {
            message:
              "Conversation history may have changed; reload it before sending",
          },
          "uncertain",
        );
      }
      throw error;
    } finally {
      this.pendingOwnerRevertsByThreadId.delete(owner.threadId);
      this.finishProjectOperation(projectOperation);
    }
  }

  async sendMessage(
    ownerId: string,
    request: SendMessageRequest,
    context: RequestContext = {},
  ): Promise<SendMessageResponse> {
    this.assertBootstrapDispatchReady();
    const dispatchMode = request.dispatchMode ?? "queue";
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    if (!project) {
      throw new Error("Owner not found");
    }
    const owner = project.agents.find((agent) => agent.id === ownerId);
    if (!owner || !owner.threadId) {
      throw new Error("Owner thread is not available");
    }
    const conversation = findConversation(project, owner.conversationId);
    if (!conversation) {
      throw new Error("Owner conversation not found");
    }
    const target: MessageDispatchMessageTarget = {
      target: {
        kind: "agent",
        projectId: project.id,
        agentId: ownerId,
      },
      body: request.body,
      inlineImages: request.inlineImages,
      inputKind: request.inputKind,
      sender: context.sender,
      dispatchMode: request.dispatchMode,
    };
    if (context.queuedBatch) {
      return this.sendQueuedAgentBatch(
        ownerId,
        context.queuedBatch,
        request.body,
      );
    }
    const persistedQueued =
      this.messageDispatchController.findPersistedQueuedMessage(
        request.clientUserMessageId,
      );
    const registeredAppendTurnId = this.protocolAppendTurnByClientId.get(
      request.clientUserMessageId,
    );
    if (
      request.appendToTurnId !== undefined &&
      registeredAppendTurnId !== undefined &&
      registeredAppendTurnId !== request.appendToTurnId
    ) {
      throw new Error("clientUserMessageId conflicts with its append turn");
    }
    const requestedDispatchMode =
      context.dispatchQueued && persistedQueued
        ? (persistedQueued.requestedDispatchMode ??
          persistedQueued.dispatchMode)
        : dispatchMode;
    if (persistedQueued && !context.dispatchQueued) {
      if (
        !this.messageDispatchController.messageTargetMatches(
          persistedQueued,
          target,
        )
      ) {
        throw new Error(
          "clientUserMessageId conflicts with an existing queued message",
        );
      }
      this.messageDispatchController.restoreQueuedAgentMessage(persistedQueued);
      if (owner.kind === "worker") {
        void this.messageDispatchController.maybeDispatchNextQueuedMessage(
          target.target,
        );
      }
      if (persistedQueued.acceptedTurnId) {
        return {
          accepted: true,
          turnId: persistedQueued.acceptedTurnId,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode: "queue",
          outcome: "accepted",
          queued: false,
        };
      }
      return this.messageDispatchController.queuedMessageResponse(
        persistedQueued,
      );
    }
    const persistedOutcome =
      this.messageDispatchController.findPersistedUserMessageOutcome(
        request.clientUserMessageId,
      );
    if (persistedOutcome) {
      if (
        !this.messageDispatchController.messageTargetMatches(
          persistedOutcome,
          target,
        )
      ) {
        throw new Error(
          "clientUserMessageId conflicts with an existing message outcome",
        );
      }
      return this.messageDispatchController.persistedOutcomeResponse(
        persistedOutcome,
      );
    }
    if (
      owner.kind === "worker" &&
      this.workerController.hasPendingClose(owner.id)
    ) {
      throw new Error("Worker is closing");
    }
    const activeAction = this.findPendingActionForOwner(ownerId);
    if (activeAction) {
      throw new Error(
        owner.kind === "worker"
          ? "Please wait for the user to resolve the pending action; this Worker cannot be operated until then."
          : "Resolve the pending action before sending a message",
      );
    }
    const pendingCompaction =
      this.compactionController.hasPendingForOwner(ownerId) ||
      this.automaticCompactionsByTarget.has(
        this.automaticCompactionTargetKey({
          kind: "agent",
          projectId: project.id,
          agentId: ownerId,
        }),
      );
    const ownerRevertPending =
      owner.threadId !== undefined &&
      (this.pendingOwnerRevertsByThreadId.has(owner.threadId) ||
        this.ownerRevertRecoveryRequired.has(owner.threadId));
    if (ownerRevertPending) {
      throw new AppServerRequestError(
        {
          message:
            "Conversation history may have changed; reload it before sending",
        },
        "uncertain",
      );
    }
    const activeProtocolTurnForSteer =
      dispatchMode === "steer"
        ? this.activeProtocolTurn(project.id, ownerId)
        : undefined;
    if (
      dispatchMode === "steer" &&
      this.protocolRuntimeKind(project.id, ownerId) &&
      !activeProtocolTurnForSteer
    ) {
      throw new Error("Target Protocol turn is not active");
    }
    if (pendingCompaction && !activeProtocolTurnForSteer) {
      throw new Error(
        "Wait for context compaction to finish before sending a message",
      );
    }
    if (!this.appServer && !this.protocolRuntimeKind(project.id, ownerId)) {
      throw new Error(this.appServerUnavailableMessage());
    }
    const terminalError = this.terminalErrorByOwnerId.get(ownerId);
    if (
      (owner.status === "Error" &&
        (owner.activeTurnId !== undefined ||
          terminalError?.phase !== "final")) ||
      owner.status === "Recovery failed" ||
      owner.status === "Interrupting" ||
      (terminalError &&
        owner.activeTurnId !== undefined &&
        terminalError.turnId === owner.activeTurnId)
    ) {
      throw new Error("Current turn is finishing after an App Server error");
    }

    const existingMessage = context.sender
      ? undefined
      : this.findUserMessageByClientId(request.clientUserMessageId);
    if (existingMessage) {
      if (
        !sameSendIdentity(
          {
            ownerId: existingMessage.owner.id,
            body: existingMessage.message.body,
            inlineImages: existingMessage.message.inlineImages,
            clientUserMessageId: request.clientUserMessageId,
            dispatchMode: existingMessage.message.dispatchMode,
            inputKind: existingMessage.message.inputKind,
          },
          {
            ownerId,
            body: request.body,
            clientUserMessageId: request.clientUserMessageId,
            dispatchMode:
              existingMessage.message.deliveryStatus === "queued"
                ? (persistedQueued?.dispatchMode ?? request.dispatchMode)
                : request.dispatchMode,
            inputKind: request.inputKind,
            inlineImages: request.inlineImages,
          },
        )
      ) {
        throw new Error(
          "clientUserMessageId conflicts with an existing delivered message",
        );
      }

      if (
        existingMessage.message.deliveryStatus === "queued" &&
        !context.dispatchQueued
      ) {
        return {
          accepted: true,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode: existingMessage.message.dispatchMode ?? "queue",
          outcome: "queued",
          queued: true,
        };
      }
      if (existingMessage.message.deliveryStatus === "sent") {
        return {
          accepted: true,
          turnId: existingMessage.owner.activeTurnId,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode: existingMessage.message.dispatchMode ?? dispatchMode,
          outcome: "accepted",
          queued: false,
        };
      }
    }

    const pendingSend = this.pendingSendOperationsById.get(
      request.clientUserMessageId,
    );
    if (pendingSend) {
      if (
        !sameSendIdentity(pendingSend, {
          ownerId,
          body: request.body,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode: request.dispatchMode,
          inputKind: request.inputKind,
          inlineImages: request.inlineImages,
        })
      ) {
        throw new Error(
          "clientUserMessageId conflicts with another in-flight message",
        );
      }
      return pendingSend.promise;
    }

    let activeProtocolTurnForAppend: ActiveProtocolTurn | undefined;
    if (request.appendToTurnId !== undefined) {
      if (
        dispatchMode !== "queue" ||
        request.inlineImages?.length ||
        request.inputKind
      ) {
        throw new Error("Append requires queue-mode text input");
      }
      if (!this.protocolRuntimeKind(project.id, ownerId)) {
        throw new Error("Append is only supported for Protocol turns");
      }
      const active = this.activeProtocolTurn(project.id, ownerId);
      if (
        !active ||
        active.turnId !== request.appendToTurnId ||
        !active.acceptingAppend ||
        !this.protocolRuntime.hasActiveRun(active.currentRef.value)
      ) {
        throw new Error("Target Protocol turn is not appendable");
      }
      activeProtocolTurnForAppend = active;
    }

    if (activeProtocolTurnForSteer) {
      if (
        this.messageDispatchController.isAppendOperationInProgress(
          target.target,
        )
      ) {
        throw new Error("Queued message operation is already in progress");
      }
      if (
        context.expectedSteerTurnId !== undefined &&
        context.expectedSteerTurnId !== activeProtocolTurnForSteer.turnId
      ) {
        throw new Error("Target turn changed before queued message steer");
      }
      return this.sendProtocolSteerMessage({
        project,
        owner,
        conversation,
        request,
        context,
        requestedDispatchMode,
      });
    }

    const activeAtSubmission = owner.activeTurnId !== undefined;
    if (request.inlineImages?.length) {
      await this.validateConversationMessageImages(
        conversation.id,
        request.body,
        request.inlineImages,
      );
    }
    this.assertProjectLifecycleAllowsMutation(project.id);
    if (
      !context.dispatchQueued &&
      (pendingCompaction || !(dispatchMode === "steer" && activeAtSubmission))
    ) {
      const queuedRecord: PersistedQueuedMessageV1 = {
        version: 1,
        clientUserMessageId: request.clientUserMessageId,
        targetKind: "agent",
        targetId: ownerId,
        projectId: project.id,
        conversationId: conversation.id,
        threadId: owner.threadId,
        body: request.body,
        ...(request.inlineImages?.length
          ? {
              inlineImages: request.inlineImages.map((image) => ({ ...image })),
            }
          : {}),
        ...(request.inputKind ? { inputKind: request.inputKind } : {}),
        ...(context.sender ? { sender: context.sender } : {}),
        dispatchMode: "queue",
        requestedDispatchMode: dispatchMode,
        ...(context.artifactReferences
          ? { artifactReferences: [...context.artifactReferences] }
          : {}),
        createdAt: nowIso(this.now),
      };
      if (request.inlineImages?.length) {
        await this.promoteConversationMessageImages(
          conversation.id,
          request.body,
          request.inlineImages,
        );
      }
      const response =
        await this.messageDispatchController.enqueueMessage(queuedRecord);
      if (
        activeProtocolTurnForAppend &&
        response.outcome === "queued" &&
        this.activeProtocolTurn(project.id, ownerId) ===
          activeProtocolTurnForAppend &&
        activeProtocolTurnForAppend.acceptingAppend &&
        this.protocolRuntime.hasActiveRun(
          activeProtocolTurnForAppend.currentRef.value,
        )
      ) {
        const existingAppendTurnId = this.protocolAppendTurnByClientId.get(
          request.clientUserMessageId,
        );
        if (
          existingAppendTurnId !== undefined &&
          existingAppendTurnId !== activeProtocolTurnForAppend.turnId
        ) {
          throw new Error("clientUserMessageId conflicts with its append turn");
        }
        activeProtocolTurnForAppend.appendableClientUserMessageIds.add(
          request.clientUserMessageId,
        );
        this.protocolAppendTurnByClientId.set(
          request.clientUserMessageId,
          activeProtocolTurnForAppend.turnId,
        );
      }
      return response;
    }
    if (context.dispatchQueued && context.expectedSteerTurnId !== undefined) {
      // The queue holds the target lock while steering its messages.
      this.assertOwnerMutationAvailable(ownerId);
    } else {
      this.assertOwnerThreadMutationAvailable(ownerId);
    }
    const mode =
      dispatchMode === "steer" && activeAtSubmission ? "steer" : "start";
    let acceptedTurnId: string | undefined;
    let ownerContextCycle: number | undefined;
    let ownerContextThreadId: string | undefined;
    const draft = createMessageDraft(
      request.clientUserMessageId,
      request.body,
      "sending",
      dispatchMode,
      "Now",
      false,
      context.sender,
      request.inputKind,
      request.inlineImages,
    );
    this.upsertConversationItem(project.id, conversation.id, draft);
    this.pendingMessagesByClientId.set(request.clientUserMessageId, {
      clientUserMessageId: request.clientUserMessageId,
      projectId: project.id,
      conversationId: conversation.id,
      ownerId,
      body: request.body,
      ...(request.inlineImages?.length
        ? { inlineImages: request.inlineImages.map((image) => ({ ...image })) }
        : {}),
      inputKind: request.inputKind,
      dispatchMode,
      sender: context.sender,
      expectedTurnId: owner.activeTurnId,
    });

    const deferred = createDeferredPromise<SendMessageResponse>();
    this.pendingSendOperationsById.set(request.clientUserMessageId, {
      ownerId,
      clientUserMessageId: request.clientUserMessageId,
      body: request.body,
      ...(request.inlineImages?.length
        ? { inlineImages: request.inlineImages.map((image) => ({ ...image })) }
        : {}),
      inputKind: request.inputKind,
      dispatchMode,
      promise: deferred.promise,
    });
    const projectOperation = this.beginProjectOperation(project.id);

    let operationMode = mode;
    let releaseOwnerTurn: (() => void) | undefined;
    const operation = async (): Promise<SendMessageResponse> => {
      if (owner.kind === "owner") {
        releaseOwnerTurn = await this.ownerTurnOrdering.acquire(ownerId);
      }
      let currentProject =
        findProjectById(this.state.projects, project.id) ?? project;
      let currentOwner = findAgentById(currentProject, ownerId) ?? owner;
      operationMode =
        dispatchMode === "steer" && currentOwner.activeTurnId
          ? "steer"
          : "start";
      if (
        context.expectedSteerTurnId &&
        currentOwner.activeTurnId !== context.expectedSteerTurnId
      ) {
        throw new Error("Target turn changed before queued message steer");
      }
      operationMode =
        dispatchMode === "steer" && currentOwner.activeTurnId
          ? "steer"
          : "start";
      if (this.protocolRuntimeKind(currentProject.id, currentOwner.id)) {
        if (request.inlineImages?.length) {
          throw new Error(
            "Protocol image input is unsupported in this MVP slice",
          );
        }
        const protocolResult = await this.runProtocolAgentTurn({
          projectId: currentProject.id,
          agent: currentOwner,
          body: request.body,
          bodyAlreadyRendered: context.queuedBatch !== undefined,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode,
          requestedDispatchMode,
          ...(request.inputKind ? { inputKind: request.inputKind } : {}),
          ...(context.sender ? { sender: context.sender } : {}),
        });
        acceptedTurnId = protocolResult.turnId;
        this.markMessageAccepted(
          request.clientUserMessageId,
          protocolResult.acceptedAt,
        );
        await this.messageDispatchController.persistAcceptedUserMessage({
          version: 1,
          clientUserMessageId: request.clientUserMessageId,
          targetKind: "agent",
          targetId: ownerId,
          projectId: project.id,
          body: request.body,
          ...(request.inputKind ? { inputKind: request.inputKind } : {}),
          ...(context.sender ? { sender: context.sender } : {}),
          dispatchMode,
          requestedDispatchMode,
          ...(context.artifactReferences
            ? { artifactReferences: [...context.artifactReferences] }
            : {}),
          outcome: "accepted",
          turnId: protocolResult.turnId,
          createdAt: nowIso(this.now),
          acceptedAt: protocolResult.acceptedAt,
        });
        await this.removeConversationMessageImageDrafts(
          conversation.id,
          request.inlineImages,
        );
        return {
          accepted: true,
          turnId: protocolResult.turnId,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode,
          outcome: "accepted",
          queued: false,
        };
      }
      const appServer = await this.ensureAppServer();
      currentProject =
        findProjectById(this.state.projects, project.id) ?? currentProject;
      currentOwner = findAgentById(currentProject, ownerId) ?? currentOwner;
      if (currentOwner.kind === "worker" && !currentOwner.activeTurnId) {
        await this.workerController.updateWorkerRuntime(
          currentProject.id,
          ownerId,
          {
            status: "Running",
          },
        );
        currentProject =
          findProjectById(this.state.projects, project.id) ?? currentProject;
        currentOwner = findAgentById(currentProject, ownerId) ?? currentOwner;
      }
      const dispatch = async (
        method: string,
        params: JsonRecord,
      ): Promise<unknown> => {
        if (currentOwner.kind !== "owner") {
          if (method !== "turn/start" || !currentOwner.threadId) {
            return appServer.request(method, params);
          }
          const stage = await this.prepareProjectDevelopmentStageContext({
            projectId: currentProject.id,
            threadId: currentOwner.threadId,
            stageUpdateId: randomUUID(),
          });
          return this.sendWithProjectStage(stage, (onSubmitted) => {
            const request = appServer.request(method, {
              ...params,
              ...(stage?.context ? { additionalContext: stage.context } : {}),
            });
            onSubmitted();
            return request;
          });
        }
        const threadId = currentOwner.threadId;
        if (!threadId) {
          throw new Error("Owner thread is not available");
        }
        return this.dispatchOwnerMessageWithContext(
          {
            version: 1,
            clientUserMessageId: request.clientUserMessageId,
            targetKind: "agent",
            targetId: currentOwner.id,
            projectId: currentProject.id,
            conversationId: conversation.id,
            threadId,
            body: request.body,
            ...(request.inlineImages?.length
              ? {
                  inlineImages: request.inlineImages.map((image) => ({
                    ...image,
                  })),
                }
              : {}),
            ...(request.inputKind ? { inputKind: request.inputKind } : {}),
            ...(context.sender ? { sender: context.sender } : {}),
            dispatchMode: "queue",
            requestedDispatchMode,
            ...(context.artifactReferences
              ? { artifactReferences: context.artifactReferences }
              : {}),
            createdAt: nowIso(this.now),
          },
          (additionalContext, cycle) => {
            ownerContextCycle = cycle;
            ownerContextThreadId = threadId;
            return (onSubmitted) => {
              this.assertProjectLifecycleAllowsMutation(currentProject.id);
              const request = appServer.request(method, {
                ...params,
                ...(additionalContext ? { additionalContext } : {}),
              });
              onSubmitted();
              return request;
            };
          },
          undefined,
          method === "turn/start" ? randomUUID() : undefined,
        );
      };
      let steerWorkerPermission: WorkerPermissionPolicy | undefined;
      let steerOwnerSandboxPolicy: JsonRecord | undefined;
      if (operationMode === "steer" && currentOwner.kind === "worker") {
        const parentOwnerId = currentOwner.parentOwnerId;
        const worker = currentProject.workers?.find(
          (entry) => entry.id === currentOwner.id,
        );
        if (!parentOwnerId || !worker) {
          throw new Error("Worker Owner is not available");
        }
        const ownerWorktreePath = currentProject.agents.find(
          (agent) => agent.id === parentOwnerId,
        )?.worktreePath;
        if (!ownerWorktreePath) {
          throw new Error("Worker Owner worktree is not available");
        }
        const temporaryDocumentsPath =
          await this.temporaryDocumentStore.prepareWorkerDirectory(
            currentProject.id,
            parentOwnerId,
            currentOwner.id,
          );
        steerWorkerPermission = await workerPermissionForPreset({
          workspaceAccess: currentOwner.workspaceAccess ?? "read-only",
          ownerWorktreePath,
          stagingPath: this.workerArtifactStagingPath(currentProject, worker),
          temporaryDocumentsPath,
          presetId: currentOwner.presetId,
        });
      } else if (operationMode === "steer" && currentOwner.kind === "owner") {
        const temporaryDocumentsPath =
          await this.temporaryDocumentStore.prepareOwnerDirectory(
            currentProject.id,
            currentOwner.id,
          );
        steerOwnerSandboxPolicy = ownerTurnSandboxPolicy(
          currentOwner,
          temporaryDocumentsPath,
        );
      }
      const renderedBody = this.messageBodyForAgent(
        request.body,
        context.sender,
        request.inputKind,
      );
      const renderedInlineImages = shiftMessageImageReferences(
        request.body,
        renderedBody,
        request.inlineImages,
      );
      if (request.inlineImages?.length) {
        await this.promoteConversationMessageImages(
          conversation.id,
          request.body,
          request.inlineImages,
        );
      }
      const appServerInput = await this.buildConversationMessageImageInput(
        conversation.id,
        renderedBody,
        renderedInlineImages,
      );
      if (operationMode === "steer" && currentOwner.activeTurnId) {
        this.assertProjectLifecycleAllowsMutation(currentProject.id);
        const steerResult = await dispatch("turn/steer", {
          threadId: currentOwner.threadId,
          clientUserMessageId: request.clientUserMessageId,
          input: appServerInput,
          expectedTurnId:
            context.expectedSteerTurnId ?? currentOwner.activeTurnId,
          ...(steerWorkerPermission
            ? {
                sandboxPolicy: steerWorkerPermission.sandboxPolicy,
                runtimeWorkspaceRoots:
                  steerWorkerPermission.runtimeWorkspaceRoots,
              }
            : {}),
          ...(steerOwnerSandboxPolicy
            ? { sandboxPolicy: steerOwnerSandboxPolicy }
            : {}),
        });
        const turnId = getString(getRecord(steerResult)?.turnId);
        if (!turnId) {
          throw new Error("turn/steer did not return a turn id");
        }
        acceptedTurnId = turnId;
        const acceptedAt = nowIso(this.now);
        this.markMessageAccepted(request.clientUserMessageId, acceptedAt);
        this.updateOwnerStatus(ownerId, "Running", turnId);
        await this.messageDispatchController.persistAcceptedUserMessage({
          version: 1,
          clientUserMessageId: request.clientUserMessageId,
          targetKind: "agent",
          targetId: ownerId,
          projectId: project.id,
          body: request.body,
          ...(request.inlineImages?.length
            ? {
                inlineImages: request.inlineImages.map((image) => ({
                  ...image,
                })),
              }
            : {}),
          ...(request.inputKind ? { inputKind: request.inputKind } : {}),
          ...(context.sender ? { sender: context.sender } : {}),
          dispatchMode,
          requestedDispatchMode,
          ...((context.artifactReferences ??
          persistedQueued?.artifactReferences)
            ? {
                artifactReferences: [
                  ...(context.artifactReferences ??
                    persistedQueued?.artifactReferences ??
                    []),
                ],
              }
            : {}),
          outcome: "accepted",
          turnId,
          createdAt: nowIso(this.now),
          acceptedAt,
        });
        await this.removeConversationMessageImageDrafts(
          conversation.id,
          request.inlineImages,
        );
        return {
          accepted: true,
          turnId,
          clientUserMessageId: request.clientUserMessageId,
          dispatchMode,
          outcome: "accepted",
          queued: false,
        };
      }

      this.assertProjectLifecycleAllowsMutation(currentProject.id);
      let workerPermission: WorkerPermissionPolicy | undefined;
      if (currentOwner.kind === "worker") {
        const ownerId = currentOwner.parentOwnerId;
        if (!ownerId) {
          throw new Error("Worker Owner is not available");
        }
        const stagingPath = await this.prepareWorkerArtifactStaging(
          currentProject.id,
          ownerId,
          currentOwner.id,
          currentOwner.name,
        );
        const temporaryDocumentsPath =
          await this.temporaryDocumentStore.prepareWorkerDirectory(
            currentProject.id,
            ownerId,
            currentOwner.id,
          );
        const ownerWorktreePath = currentProject.agents.find(
          (agent) => agent.id === currentOwner.parentOwnerId,
        )?.worktreePath;
        if (!ownerWorktreePath) {
          throw new Error("Worker Owner worktree is not available");
        }
        workerPermission = await workerPermissionForPreset({
          workspaceAccess: currentOwner.workspaceAccess ?? "read-only",
          ownerWorktreePath,
          stagingPath,
          temporaryDocumentsPath,
          presetId: currentOwner.presetId,
        });
      }
      const ownerSandboxPolicy = ownerTurnSandboxPolicy(
        currentOwner,
        currentOwner.kind === "owner"
          ? this.temporaryDocumentStore.ownerDirectory(
              currentProject.id,
              currentOwner.id,
            )
          : undefined,
      );
      const startResult = await dispatch("turn/start", {
        threadId: currentOwner.threadId,
        clientUserMessageId: request.clientUserMessageId,
        input: appServerInput,
        ...(currentOwner.model ? { model: currentOwner.model } : {}),
        ...(resolveOwnerEffort(this.state.runtime.modelCatalog, currentOwner)
          ? {
              effort: resolveOwnerEffort(
                this.state.runtime.modelCatalog,
                currentOwner,
              ),
            }
          : {}),
        ...(currentOwner.kind === "worker"
          ? {
              ...(workerPermission
                ? {
                    sandboxPolicy: workerPermission.sandboxPolicy,
                    runtimeWorkspaceRoots:
                      workerPermission.runtimeWorkspaceRoots,
                  }
                : {}),
            }
          : {}),
        ...(currentOwner.kind === "owner"
          ? ownerSandboxPolicy
            ? { sandboxPolicy: ownerSandboxPolicy }
            : {}
          : {}),
      });
      const turn = getRecord(startResult)?.turn;
      const turnRecord = getRecord(turn);
      const turnId = getString(turnRecord?.id);
      if (!turnId) {
        throw new Error("turn/start did not return a turn id");
      }
      acceptedTurnId = turnId;
      const acceptedAt = nowIso(this.now);
      this.markMessageAccepted(request.clientUserMessageId, acceptedAt);
      this.updateOwnerStatus(ownerId, "Running", turnId);
      if (turnRecord) {
        this.applyTurnSnapshot(currentProject.id, ownerId, turnRecord, false);
      }
      await this.messageDispatchController.persistAcceptedUserMessage({
        version: 1,
        clientUserMessageId: request.clientUserMessageId,
        targetKind: "agent",
        targetId: ownerId,
        projectId: project.id,
        body: request.body,
        ...(request.inlineImages?.length
          ? {
              inlineImages: request.inlineImages.map((image) => ({ ...image })),
            }
          : {}),
        ...(request.inputKind ? { inputKind: request.inputKind } : {}),
        ...(context.sender ? { sender: context.sender } : {}),
        dispatchMode,
        requestedDispatchMode,
        ...((context.artifactReferences ?? persistedQueued?.artifactReferences)
          ? {
              artifactReferences: [
                ...(context.artifactReferences ??
                  persistedQueued?.artifactReferences ??
                  []),
              ],
            }
          : {}),
        outcome: "accepted",
        turnId,
        createdAt: nowIso(this.now),
        acceptedAt,
      });
      await this.removeConversationMessageImageDrafts(
        conversation.id,
        request.inlineImages,
      );
      return {
        accepted: true,
        turnId,
        clientUserMessageId: request.clientUserMessageId,
        dispatchMode,
        outcome: "accepted",
        queued: false,
      };
    };
    const scheduledOperation =
      owner.kind === "worker"
        ? this.workerController.enqueueWorkerOperation(owner.id, () =>
            operation(),
          )
        : operation();
    void scheduledOperation
      .catch(async (error) => {
        const safeError = getAppServerErrorInfo(
          error,
          "Unexpected app-server failure",
        );
        const visibleMessage = formatAppServerErrorInfo(safeError);
        const steerTurnChanged =
          context.expectedSteerTurnId !== undefined &&
          visibleMessage === "Target turn changed before queued message steer";
        if (steerTurnChanged && context.dispatchQueued && persistedQueued) {
          this.messageDispatchController.restoreQueuedAgentMessage(
            persistedQueued,
          );
        }
        if (acceptedTurnId === undefined) {
          if (
            error instanceof AppServerRequestError &&
            error.requestOutcome === "uncertain"
          ) {
            try {
              await this.messageDispatchController.persistUncertainAgentMessage(
                {
                  project,
                  owner,
                  conversationId: conversation.id,
                  clientUserMessageId: request.clientUserMessageId,
                  body: request.body,
                  inlineImages: request.inlineImages,
                  dispatchMode: request.dispatchMode,
                  inputKind: request.inputKind,
                  sender: context.sender,
                  error: visibleMessage,
                },
              );
            } catch (persistError) {
              await this.log({
                severity: "error",
                component: "runtime",
                event: "message.uncertain-outcome.persist.failed",
                requestId: context.requestId,
                projectId: project.id,
                ownerId,
                itemId: request.clientUserMessageId,
                detail:
                  persistError instanceof Error
                    ? persistError.message
                    : "Failed to persist uncertain message outcome",
              });
              this.markMessageFailed(
                request.clientUserMessageId,
                visibleMessage,
              );
            }
          } else if (!steerTurnChanged) {
            if (
              ownerContextCycle !== undefined &&
              ownerContextThreadId !== undefined
            ) {
              try {
                await this.releaseOwnerContextDispatch({
                  projectId: project.id,
                  ownerId,
                  threadId: ownerContextThreadId,
                  cycle: ownerContextCycle,
                  clientUserMessageId: request.clientUserMessageId,
                  removeQueuedRecord: !context.dispatchQueued,
                });
              } catch (releaseError) {
                await this.log({
                  severity: "error",
                  component: "runtime",
                  event: "owner.context.release.failed",
                  projectId: project.id,
                  ownerId,
                  itemId: request.clientUserMessageId,
                  detail: formatAppServerError(releaseError),
                });
              }
            }
            this.markMessageFailed(request.clientUserMessageId, visibleMessage);
          }
        }
        if (
          acceptedTurnId === undefined &&
          !steerTurnChanged &&
          owner.kind === "worker" &&
          operationMode === "start"
        ) {
          await this.handleWorkerStartFailure(
            project.id,
            ownerId,
            request.clientUserMessageId,
            visibleMessage,
          );
        }
        const currentAgent = findAgentById(
          findProjectById(this.state.projects, project.id) ?? project,
          ownerId,
        );
        if (
          acceptedTurnId !== undefined &&
          currentAgent?.activeTurnId === acceptedTurnId &&
          (currentAgent.status !== "Error" ||
            currentAgent.runtimeError === visibleMessage)
        ) {
          this.setOwnerError(ownerId, visibleMessage);
        } else if (
          acceptedTurnId === undefined &&
          !steerTurnChanged &&
          owner.kind !== "worker"
        ) {
          this.setOwnerError(ownerId, visibleMessage, {
            clearActiveTurnId: operationMode === "start",
          });
        }
        await this.log({
          severity: "error",
          component: "runtime",
          event: "message.send.failed",
          requestId: context.requestId,
          projectId: project.id,
          ownerId,
          threadId: owner.threadId,
          turnId: owner.activeTurnId,
          itemId: request.clientUserMessageId,
          category: safeError.category,
          upstreamStatus: safeError.upstreamStatus,
          detail: visibleMessage,
        });
        throw new AppServerRequestError(
          { ...safeError, message: visibleMessage },
          error instanceof AppServerRequestError
            ? error.requestOutcome
            : "rejected",
        );
      })
      .finally(() => {
        releaseOwnerTurn?.();
        this.pendingSendOperationsById.delete(request.clientUserMessageId);
        this.finishProjectOperation(projectOperation);
      })
      .then(deferred.resolve, deferred.reject);

    return deferred.promise;
  }

  async sendWorkerMessage(
    workerId: string,
    request: SendMessageRequest,
    context: RequestContext = {},
  ): Promise<WorkerSendResponse> {
    const project = findProjectByAgentId(this.state.projects, workerId);
    if (!project) {
      throw new Error("Worker not found");
    }
    return this.workerController.sendWorkerMessage(
      project.id,
      workerId,
      request,
      context,
    );
  }

  async interruptOwner(
    ownerId: string,
    context: RequestContext = {},
  ): Promise<InterruptOwnerResponse> {
    return this.agentInterruptController.interruptAgent(ownerId, context);
  }

  async interruptWorker(
    workerId: string,
    context: RequestContext = {},
  ): Promise<WorkerInterruptResponse> {
    const project = findProjectByAgentId(this.state.projects, workerId);
    if (!project) {
      throw new Error("Worker not found");
    }
    return this.workerController.interruptWorker(project.id, workerId, context);
  }

  async closeWorker(
    workerId: string,
    request: CloseWorkerRequest,
    context: RequestContext = {},
  ): Promise<CloseWorkerResponse> {
    const project = findProjectByAgentId(this.state.projects, workerId);
    if (!project) {
      throw new Error("Worker not found");
    }
    return this.workerController.closeWorker(
      project.id,
      workerId,
      request,
      context,
    );
  }

  async updateOwnerModel(
    ownerId: string,
    request: UpdateOwnerModelRequest,
    context: RequestContext = {},
  ): Promise<UpdateOwnerModelResponse> {
    return this.ownerModelController.updateOwnerModel(ownerId, request, {
      requestId: context.requestId,
    });
  }

  async getOwnerTodos(
    ownerId: string,
    projectId?: string,
  ): Promise<OwnerTodoOperationResult> {
    return this.executeOwnerTodo(
      ownerId,
      "todo_list",
      {
        includeCompleted: true,
      },
      projectId,
    );
  }

  async updateOwnerTodo(
    ownerId: string,
    todoId: number,
    request: UpdateOwnerTodoRequest,
    projectId?: string,
  ): Promise<OwnerTodoOperationResult> {
    return this.executeOwnerTodo(
      ownerId,
      "todo_update",
      {
        id: todoId,
        ...request,
      },
      projectId,
    );
  }

  private async executeOwnerTodo(
    ownerId: string,
    operation: "todo_list" | "todo_update",
    body: Record<string, unknown>,
    requestedProjectId?: string,
  ): Promise<OwnerTodoOperationResult> {
    const targets = this.state.projects.flatMap((project) =>
      project.agents
        .filter(
          (agent) =>
            agent.id === ownerId &&
            agent.kind === "owner" &&
            (requestedProjectId === undefined ||
              project.id === requestedProjectId),
        )
        .map((owner) => ({ project, owner })),
    );
    const target = targets.length === 1 ? targets[0] : undefined;
    if (!target) {
      throw new ContextTargetNotFoundError();
    }
    const { project, owner } = target;
    if (!owner.worktreePath) {
      throw new ContextTargetNotFoundError();
    }
    this.assertProjectLifecycleAllowsMcp(project.id, owner.activeTurnId);
    const projectOperation = this.beginProjectOperation(project.id);
    try {
      const result = await this.ownerTodoStore.execute({
        operation,
        projectId: project.id,
        ownerId: owner.id,
        repoRoot: project.repoPath,
        worktreePath: owner.worktreePath,
        body,
      });
      if (operation !== "todo_list" || result.status !== "succeeded") {
        return result;
      }
      const queuedMessageCount = this.queuedOwnerMessageCount(
        project.id,
        owner.id,
      );
      return {
        ...result,
        ...(queuedMessageCount > 0 ? { queuedMessageCount } : {}),
      };
    } finally {
      this.finishProjectOperation(projectOperation);
    }
  }

  private queuedOwnerMessageCount(projectId: string, ownerId: string): number {
    return this.messageDispatchController.queuedMessagesForTarget({
      kind: "agent",
      projectId,
      agentId: ownerId,
    }).length;
  }

  private recordAutomaticApprovalWarning(
    target: AutomaticApprovalWarningTarget | undefined,
    actionId: string,
    match: ApprovalRuleMatch,
  ): void {
    if (!target) {
      return;
    }
    const warning: ActivityItem = {
      kind: "activity",
      id: "approval-auto-declined:" + actionId,
      activityType: "warning",
      title: "Automatically declined",
      body: match.rule.reason,
      detail: "OwnerFlow rule " + match.rule.id,
      status: "completed",
    };
    if (target.kind === "conversation") {
      this.upsertConversationItem(
        target.projectId,
        target.conversationId,
        warning,
      );
      return;
    }
    this.upsertTemporaryConversationItem(target.sessionId, warning);
  }

  private captureAutomaticApprovalWarningTarget(
    actionId: string,
  ): AutomaticApprovalWarningTarget | undefined {
    const pending = this.pendingActionsByActionId.get(actionId);
    if (pending) {
      return {
        kind: "conversation",
        projectId: pending.projectId,
        conversationId: pending.conversationId,
      };
    }
    const temporary =
      this.temporarySessionController.findPendingAction(actionId);
    return temporary
      ? { kind: "temporary-session", sessionId: temporary.sessionId }
      : undefined;
  }

  private async logAutomaticApprovalResponseFailure(
    actionId: string,
    requestId: string | number,
    detail: string,
    severity: "warn" | "error",
    category = "command",
  ): Promise<void> {
    await this.log({
      severity,
      component: "runtime",
      event: "approval.auto.respond.failed",
      appServerRequestId: String(requestId),
      itemId: actionId,
      detail,
      category,
    });
  }

  private shouldAutoRespondMcpForm(action: TimelineActionItem): boolean {
    if (!automaticMcpFormConfirmationContent(action)) {
      return false;
    }
    const settings = this.getAutomaticCommandApprovalSettings();
    return (
      settings.mode !== "off" &&
      settings.autoApproveMcpFormConfirmations === true
    );
  }

  private async maybeAutoRespondMcpForm(
    actionId: string,
    action: TimelineActionItem,
    requestId: string | number,
  ): Promise<void> {
    const content = automaticMcpFormConfirmationContent(action);
    if (!content || !this.shouldAutoRespondMcpForm(action)) {
      return;
    }

    let responseAccepted = false;
    try {
      const result = await this.respondAction(actionId, {
        actionKind: action.actionKind,
        response: {
          action: "accept",
          content,
          _meta: "_meta" in action ? (action._meta ?? null) : null,
        },
      });
      if (!result.accepted) {
        await this.logAutomaticApprovalResponseFailure(
          actionId,
          requestId,
          result.error ?? "MCP form approval response was not accepted",
          "warn",
          "mcp-form",
        );
        return;
      }
      responseAccepted = true;
      this.clearAutomaticDecisionPending(actionId);
      await this.log({
        severity: "info",
        component: "runtime",
        event: "approval.mcp-form.auto-accepted",
        appServerRequestId: String(requestId),
        itemId: actionId,
        detail: "Automatic MCP form confirmation is enabled",
        category: "mcp-form",
      });
    } catch (error) {
      await this.logAutomaticApprovalResponseFailure(
        actionId,
        requestId,
        error instanceof Error ? error.message : String(error),
        "error",
        "mcp-form",
      );
    } finally {
      if (!responseAccepted) {
        this.restoreAutomaticApprovalForManualDecision(actionId);
      }
    }
  }

  private async maybeAutoRespondAction(
    actionId: string,
    action: TimelineActionItem,
    requestId: string | number,
    params: JsonRecord,
  ): Promise<void> {
    if (
      action.kind === "action" &&
      action.actionKind === "mcpServer/elicitation/request"
    ) {
      await this.maybeAutoRespondMcpForm(actionId, action, requestId);
      return;
    }
    if (
      action.kind !== "action" ||
      action.actionKind !== "item/commandExecution/requestApproval"
    ) {
      return;
    }
    let responseAccepted = false;
    try {
      const evaluation = await this.approvalRulesCatalog.evaluateCommand(
        getString(params.command),
        action.availableDecisions,
        this.getAutomaticCommandApprovalSettings().mode !== "off",
      );
      if (evaluation.error) {
        await this.log({
          severity: "warn",
          component: "runtime",
          event: "approval.auto.config-error",
          appServerRequestId: String(requestId),
          itemId: actionId,
          detail: evaluation.error,
          category: "command",
        });
        return;
      }
      const match = evaluation.match;
      const decision = evaluation.decision ?? match?.rule.decision;
      if (decision !== "accept" && decision !== "decline") {
        return;
      }
      const warningTarget =
        decision === "decline" && match
          ? this.captureAutomaticApprovalWarningTarget(actionId)
          : undefined;
      if (
        decision === "accept" &&
        !match &&
        this.getAutomaticCommandApprovalSettings().mode === "off"
      ) {
        return;
      }
      const result = await this.respondAction(actionId, {
        actionKind: action.actionKind,
        response: { decision },
      });
      if (!result.accepted) {
        await this.logAutomaticApprovalResponseFailure(
          actionId,
          requestId,
          result.error ?? "Approval response was not accepted",
          "warn",
        );
        return;
      }
      responseAccepted = true;
      this.clearAutomaticDecisionPending(actionId);
      if (decision === "decline" && match) {
        this.recordAutomaticApprovalWarning(warningTarget, actionId, match);
      }
      await this.log({
        severity: "info",
        component: "runtime",
        event:
          decision === "decline"
            ? "approval.auto.declined"
            : "approval.auto.accepted",
        appServerRequestId: String(requestId),
        itemId: actionId,
        detail: match?.rule.reason ?? "Automatic command approval is enabled",
        category: "command",
      });
    } catch (error) {
      await this.logAutomaticApprovalResponseFailure(
        actionId,
        requestId,
        error instanceof Error ? error.message : String(error),
        "error",
      );
    } finally {
      if (!responseAccepted) {
        this.restoreAutomaticApprovalForManualDecision(actionId);
      }
    }
  }

  async respondAction(
    actionId: string,
    request: ActionResponseRequest,
  ): Promise<ActionResponseResult> {
    this.assertRuntimeAcceptingRequests();
    const pending = this.pendingActionsByActionId.get(actionId);
    const temporaryPending =
      this.temporarySessionController.findPendingAction(actionId);
    if (!pending && !temporaryPending) {
      return {
        actionId,
        accepted: false,
        error: "Action not found",
      };
    }

    const operation = (async (): Promise<ActionResponseResult> => {
      try {
        const appServer = await this.ensureAppServer();
        if (temporaryPending) {
          this.temporarySessionController.setActionStatus(
            actionId,
            "responding",
          );
        } else {
          this.updateActionStatus(actionId, "responding");
        }
        await appServer.respond(
          (pending ?? temporaryPending)?.requestId ?? actionId,
          request.response,
        );
      } catch (error) {
        const visibleMessage = formatAppServerError(error);
        if (temporaryPending) {
          this.temporarySessionController.setActionStatus(
            actionId,
            "failed",
            visibleMessage,
          );
        } else {
          this.updateActionStatus(actionId, "failed", visibleMessage);
        }
        throw new Error(visibleMessage);
      }

      return {
        actionId,
        accepted: true,
      };
    })();
    return temporaryPending
      ? this.temporarySessionController.trackOperation(operation)
      : operation;
  }

  private restoreAutomaticApprovalForManualDecision(actionId: string): void {
    const pending = this.pendingActionsByActionId.get(actionId);
    if (pending) {
      const project = findProjectById(this.state.projects, pending.projectId);
      const conversation = project
        ? findConversation(project, pending.conversationId)
        : undefined;
      const action = (
        conversation?.timelineItems ??
        conversation?.messages ??
        []
      ).find((item) => item.id === actionId);
      if (
        action?.kind !== "action" ||
        (action.status !== "pending" && action.status !== "failed")
      ) {
        return;
      }
      this.updateConversationItem(
        pending.projectId,
        pending.conversationId,
        actionId,
        (item) => {
          if (item.kind !== "action") return item;
          const {
            automaticDecisionPending: _automaticDecisionPending,
            ...withoutAutomaticDecisionPending
          } = item;
          return { ...withoutAutomaticDecisionPending, status: "pending" };
        },
      );
      return;
    }
    this.temporarySessionController.restoreAutomaticApprovalForManualDecision(
      actionId,
    );
  }

  private clearAutomaticDecisionPending(actionId: string): void {
    const pending = this.pendingActionsByActionId.get(actionId);
    if (pending) {
      this.updateConversationItem(
        pending.projectId,
        pending.conversationId,
        actionId,
        (item) => {
          if (item.kind !== "action") return item;
          const {
            automaticDecisionPending: _automaticDecisionPending,
            ...withoutAutomaticDecisionPending
          } = item;
          return withoutAutomaticDecisionPending;
        },
      );
      return;
    }
    this.temporarySessionController.clearAutomaticDecisionPending(actionId);
  }

  private applyThreadSnapshot(
    projectId: string,
    ownerId: string,
    thread: JsonRecord,
    recoveryFailed: boolean,
    options: {
      preserveTransientItems?: boolean;
      retainedTurnIds?: ReadonlySet<string>;
      retainedItemIds?: ReadonlySet<string>;
    } = {},
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    const owner = project?.agents.find((agent) => agent.id === ownerId);
    if (!project || !owner) {
      return;
    }
    const threadId = owner.threadId ?? "";
    const snapshot = projectThreadSnapshot({
      project,
      agent: owner,
      thread,
      recoveryFailed,
      now: this.now,
      terminalError: (() => {
        const current = this.terminalErrorByOwnerId.get(ownerId);
        return current &&
          (!options.retainedTurnIds ||
            options.retainedTurnIds.has(current.turnId))
          ? current
          : undefined;
      })(),
      terminalPersistenceFailure: this.workerTerminalAttention.get(ownerId),
      rejectedCompaction: this.compactionController.getRejectedOwnerState(
        ownerId,
        threadId,
      ),
      compactionMarkers: (
        this.compactionController.persistedMarkersForOwner(
          projectId,
          ownerId,
        ) ?? []
      ).filter(
        (marker) =>
          !options.retainedItemIds ||
          options.retainedItemIds.has(marker.itemId) ||
          (marker.providerItemId !== undefined &&
            options.retainedItemIds.has(marker.providerItemId)),
      ),
      pendingCompaction:
        this.compactionController.hasPendingForOwnerThread(ownerId, threadId) ||
        this.automaticCompactionsByTarget.has(
          this.automaticCompactionTargetKey({
            kind: "agent",
            projectId,
            agentId: ownerId,
          }),
        ),
      queuedClientUserMessageIds: new Set(
        this.messageDispatchController
          .queuedMessagesForTarget({
            kind: "agent",
            projectId,
            agentId: ownerId,
          })
          .map((record) => record.clientUserMessageId),
      ),
      isRejectedCompactionItem: (itemId) =>
        this.compactionController.isRejectedIdentity(itemId, undefined),
      attributeMessage: (item) => this.messageWithPersistedSource(item),
      expandMessage: (item) =>
        this.projectAgentMessageEcho(projectId, owner.conversationId, item),
      preserveTransientItems: options.preserveTransientItems,
    });
    let nextProject = this.markProjectTokenUsageLastKnown(
      snapshot.project,
      owner.conversationId,
      threadId,
    );
    if (options.retainedTurnIds) {
      const nextConversation = findConversation(
        nextProject,
        owner.conversationId,
      );
      if (
        nextConversation?.latestTokenUsage &&
        !options.retainedTurnIds.has(nextConversation.latestTokenUsage.turnId)
      ) {
        nextProject = this.clearProjectTokenUsage(
          nextProject,
          owner.conversationId,
        );
      }
    }
    if (snapshot.terminalError) {
      this.terminalErrorByOwnerId.set(ownerId, snapshot.terminalError);
    } else {
      this.terminalErrorByOwnerId.delete(ownerId);
    }
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        projectId,
        () => nextProject,
      ),
      activeProjectId: projectId,
      revision: this.nextRevision(),
    };
    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project: nextProject,
    });
    this.emitConversationHistoryReplaced({
      projectId,
      conversationId: owner.conversationId,
    });
  }

  private applyTurnSnapshot(
    projectId: string,
    ownerId: string,
    turn: JsonRecord,
    recoveryFailed: boolean,
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    const owner = project?.agents.find((agent) => agent.id === ownerId);
    const conversation =
      project && owner
        ? findConversation(project, owner.conversationId)
        : undefined;
    if (!project || !owner || !conversation) {
      return;
    }
    const turnId = getString(turn.id);
    const threadId = owner.threadId ?? "";
    const snapshot = projectTurnSnapshot({
      project,
      agent: owner,
      conversation,
      turn,
      recoveryFailed,
      now: this.now,
      terminalError: this.terminalErrorByOwnerId.get(ownerId),
      terminalPersistenceFailure: this.workerTerminalAttention.get(ownerId),
      canClearWorkerRuntimeError:
        this.workerTerminalAttention.canClearOnNewTurnContent(
          owner,
          projectId,
          turnId ?? "",
        ),
      rejectedCompaction: this.compactionController.getRejectedOwnerState(
        ownerId,
        threadId,
      ),
      compactionMarkers:
        this.compactionController.persistedMarkersForOwner(
          projectId,
          ownerId,
        ) ?? [],
      pendingCompaction:
        this.compactionController.hasPendingForOwnerThread(ownerId, threadId) ||
        this.automaticCompactionsByTarget.has(
          this.automaticCompactionTargetKey({
            kind: "agent",
            projectId,
            agentId: ownerId,
          }),
        ),
      queuedClientUserMessageIds: new Set(
        this.messageDispatchController
          .queuedMessagesForTarget({
            kind: "agent",
            projectId,
            agentId: ownerId,
          })
          .map((record) => record.clientUserMessageId),
      ),
      isRejectedCompactionItem: (itemId, itemTurnId) =>
        this.compactionController.isRejectedIdentity(itemId, itemTurnId),
      attributeMessage: (item) => this.messageWithPersistedSource(item),
      expandMessage: (item) =>
        this.projectAgentMessageEcho(projectId, owner.conversationId, item),
    });
    const nextConversation = findConversation(
      snapshot.project,
      owner.conversationId,
    );
    if (!nextConversation) {
      return;
    }
    const previousItems = conversation.timelineItems ?? conversation.messages;
    const nextItems =
      nextConversation.timelineItems ?? nextConversation.messages;
    const previousItemsById = new Map(
      previousItems.map((item) => [item.id, item]),
    );
    const nextItemIds = new Set(nextItems.map((item) => item.id));
    const items = nextItems.filter((item) => {
      const previous = previousItemsById.get(item.id);
      return (
        previous === undefined || !sameSnapshotTimelineItem(previous, item)
      );
    });
    const removedItemIds = previousItems
      .filter((item) => !nextItemIds.has(item.id))
      .map((item) => item.id);
    const updatedAgent = snapshot.project.agents.find(
      (agent) => agent.id === ownerId,
    );
    if (!updatedAgent) {
      return;
    }
    const updatedWorker =
      updatedAgent.kind === "worker"
        ? snapshot.project.workers?.find((worker) => worker.id === ownerId)
        : undefined;
    this.state = {
      ...this.state,
      projects: updateProject(
        this.state.projects,
        projectId,
        () => snapshot.project,
      ),
      revision: this.nextRevision(),
    };
    if (snapshot.clearSupersededWorkerFailure && turnId !== undefined) {
      this.workerTerminalAttention.clearSuperseded(projectId, ownerId, turnId);
    }
    if (snapshot.terminalError) {
      this.terminalErrorByOwnerId.set(ownerId, snapshot.terminalError);
    } else {
      this.terminalErrorByOwnerId.delete(ownerId);
    }
    this.emit({
      revision: this.state.revision,
      type: "turn.updated",
      projectId,
      conversationId: owner.conversationId,
      agent: updatedAgent,
      ...(updatedWorker ? { worker: updatedWorker } : {}),
      items,
      removedItemIds,
    });
  }

  private async updateWorkerRuntime(
    projectId: string,
    workerId: string,
    values: WorkerRuntimeValues,
    shouldApply?: () => boolean,
  ): Promise<boolean> {
    const hasPersistedUpdate =
      values.model !== undefined ||
      values.effort !== undefined ||
      values.threadId !== undefined ||
      values.runtimeKind !== undefined ||
      values.protocolRef !== undefined ||
      values.workspaceAccess !== undefined ||
      values.developerContext !== undefined;
    let previousPersistedWorker: PersistedWorkerV1 | undefined;
    let updatedPersistedWorker: PersistedWorkerV1 | undefined;

    if (hasPersistedUpdate) {
      await this.persistStateUpdate(
        (state) => ({
          ...state,
          projects: state.projects.map((project) =>
            project.id === projectId
              ? {
                  ...project,
                  workers: (project.workers ?? []).map((worker) => {
                    if (worker.id !== workerId) return worker;
                    previousPersistedWorker = worker;
                    updatedPersistedWorker = applyPersistedWorkerRuntimeRecord(
                      worker,
                      values,
                    );
                    return updatedPersistedWorker;
                  }),
                }
              : project,
          ),
        }),
        true,
      );
    }

    if (shouldApply && !shouldApply()) {
      if (previousPersistedWorker && updatedPersistedWorker) {
        await this.persistStateUpdate((state) => ({
          ...state,
          projects: state.projects.map((project) =>
            project.id === projectId
              ? {
                  ...project,
                  workers: (project.workers ?? []).map((worker) =>
                    worker.id === workerId &&
                    sameJsonValue(worker, updatedPersistedWorker)
                      ? previousPersistedWorker!
                      : worker,
                  ),
                }
              : project,
          ),
        }));
      }
      return false;
    }

    const nextProjects = updateProject(
      this.state.projects,
      projectId,
      (project) => {
        const currentAgent = project.agents.find(
          (agent) => agent.id === workerId,
        );
        const threadChanged =
          values.threadId !== undefined &&
          currentAgent?.threadId !== values.threadId;
        const nextProject = {
          ...project,
          workers: (project.workers ?? []).map((worker) => {
            return worker.id === workerId
              ? applyWorkerRuntimeRecord(worker, values)
              : worker;
          }),
          agents: project.agents.map((agent) =>
            agent.id === workerId
              ? applyWorkerRuntimeAgent(agent, values)
              : agent,
          ),
        };
        return threadChanged
          ? this.clearProjectTokenUsage(
              nextProject,
              currentAgent?.conversationId ?? "",
            )
          : nextProject;
      },
    );
    this.state = {
      ...this.state,
      projects: nextProjects,
      revision: this.nextRevision(),
    };
    if (!hasPersistedUpdate) {
      this.emitAgentTurnUpdate(projectId, workerId);
    } else {
      this.emitProject(projectId);
    }
    return true;
  }

  private updateOwnerStatus(
    ownerId: string,
    status: Agent["status"],
    activeTurnId?: string,
  ): void {
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    if (!project) {
      return;
    }

    const currentOwner = project.agents.find((agent) => agent.id === ownerId);
    if (!currentOwner) {
      return;
    }
    const terminalPersistenceFailure =
      currentOwner.kind === "worker"
        ? this.workerTerminalAttention.get(ownerId)
        : undefined;
    const preserveTerminalPersistenceFailure =
      terminalPersistenceFailure?.projectId === project.id;
    if (
      currentOwner.kind === "worker" &&
      currentOwner.status === "Interrupted" &&
      status === "Idle"
    ) {
      return;
    }
    const hasUnfinishedTurnError =
      currentOwner.status === "Error" &&
      currentOwner.activeTurnId !== undefined;
    const hasPendingAction = Boolean(this.findPendingActionForOwner(ownerId));
    const rejectedCompaction = currentOwner.threadId
      ? this.compactionController.getRejectedOwnerState(
          ownerId,
          currentOwner.threadId,
        )
      : undefined;
    if (
      rejectedCompaction?.preserveOwnerState ||
      this.terminalErrorByOwnerId.has(ownerId) ||
      hasUnfinishedTurnError ||
      (hasPendingAction && currentOwner.status === "Action required")
    ) {
      // Status notifications do not identify the turn whose final state they
      // describe. Keep an active-turn error until an explicit turn snapshot
      // or a new user send establishes the next turn.
      return;
    }

    const nextActiveTurnId = activeTurnId ?? currentOwner.activeTurnId;
    const nextActiveTurnStartedAt =
      nextActiveTurnId === undefined
        ? undefined
        : nextActiveTurnId === currentOwner.activeTurnId
          ? currentOwner.activeTurnStartedAt
          : nowIso(this.now);
    const nextRuntimeError = preserveTerminalPersistenceFailure
      ? terminalPersistenceFailure?.message
      : currentOwner.kind === "worker" && currentOwner.runtimeError
        ? currentOwner.runtimeError
        : status === "Error" || status === "Recovery failed"
          ? currentOwner.runtimeError
          : undefined;
    const currentWorker = project.workers?.find(
      (worker) => worker.id === ownerId,
    );
    if (
      currentOwner.status === status &&
      currentOwner.activeTurnId === nextActiveTurnId &&
      currentOwner.activeTurnStartedAt === nextActiveTurnStartedAt &&
      currentOwner.runtimeError === nextRuntimeError &&
      (currentOwner.kind !== "worker" ||
        !currentWorker ||
        currentWorker.status === status)
    ) {
      return;
    }

    const nextProjects = updateProject(
      this.state.projects,
      project.id,
      (entry) => ({
        ...entry,
        workers: entry.workers?.map((worker) =>
          worker.id === ownerId ? { ...worker, status } : worker,
        ),
        agents: entry.agents.map((agent) =>
          agent.id === ownerId
            ? {
                ...agent,
                status,
                activeTurnId: nextActiveTurnId,
                activeTurnStartedAt: nextActiveTurnStartedAt,
                runtimeError: nextRuntimeError,
              }
            : agent,
        ),
      }),
    );

    this.state = {
      ...this.state,
      projects: nextProjects,
      revision: this.nextRevision(),
    };
    this.emitAgentTurnUpdate(project.id, ownerId);
  }

  private setProtocolAppendableTurn(
    projectId: string,
    agentId: string,
    turnId: string | undefined,
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    const agent = project?.agents.find((entry) => entry.id === agentId);
    if (!project || !agent || agent.appendableTurnId === turnId) return;

    this.state = {
      ...this.state,
      projects: updateProject(this.state.projects, projectId, (entry) => ({
        ...entry,
        agents: entry.agents.map((current) =>
          current.id === agentId
            ? { ...current, appendableTurnId: turnId }
            : current,
        ),
      })),
      revision: this.nextRevision(),
    };
    this.emitAgentTurnUpdate(projectId, agentId);
  }

  private restoreInterruptedAgentStatus(
    ownerId: string,
    previousStatus: Agent["status"],
  ): boolean {
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    const owner = project?.agents.find((agent) => agent.id === ownerId);
    if (!owner) {
      return false;
    }

    // A completion notification may have won the race with the failed request.
    // Preserve that newer terminal state instead of overwriting it.
    if (owner.status !== "Interrupting") {
      return true;
    }

    this.updateOwnerStatus(ownerId, previousStatus);
    return true;
  }

  private updateConversationTokenUsage(
    projectId: string,
    conversationId: string,
    latestTokenUsage: ConversationTokenUsageSample | null,
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    const conversation = project
      ? findConversation(project, conversationId)
      : undefined;
    if (!project || !conversation) {
      return;
    }
    if (
      latestTokenUsage === null
        ? conversation.latestTokenUsage === undefined
        : sameJsonValue(conversation.latestTokenUsage, latestTokenUsage)
    ) {
      return;
    }
    this.updateConversation(projectId, conversationId, (current) => {
      if (latestTokenUsage === null) {
        const { latestTokenUsage: _latestTokenUsage, ...withoutTokenUsage } =
          current;
        return withoutTokenUsage;
      }
      return { ...current, latestTokenUsage };
    });
    this.emit({
      revision: this.state.revision,
      type: "conversation.tokenUsage.changed",
      projectId,
      conversationId,
      latestTokenUsage,
    });
  }

  private recordOwnerTokenUsage(
    context: AppServerOwnerContext,
    sample: ConversationTokenUsageSample,
  ): void {
    if (!context.threadId || context.threadId !== sample.threadId) {
      return;
    }
    this.updateConversationTokenUsage(
      context.projectId,
      context.conversationId,
      sample,
    );
  }

  private recordTemporaryTokenUsage(
    sessionId: string,
    sample: ConversationTokenUsageSample,
  ): void {
    const session = this.findTemporarySessionById(sessionId);
    if (!session || session.threadId !== sample.threadId) {
      return;
    }
    const conversation = session.conversation;
    if (
      conversation.latestTokenUsage !== undefined &&
      sameJsonValue(conversation.latestTokenUsage, sample)
    ) {
      return;
    }
    this.updateTemporarySession(
      sessionId,
      (current) => ({
        ...current,
        conversation: { ...current.conversation, latestTokenUsage: sample },
      }),
      false,
    );
    const nextSession = this.findTemporarySessionById(sessionId);
    if (!nextSession) {
      return;
    }
    this.emit({
      revision: this.state.revision,
      type: "conversation.tokenUsage.changed",
      sessionId,
      conversationId: nextSession.conversation.id,
      latestTokenUsage: sample,
    });
  }

  private invalidateOwnerTokenUsage(
    context: AppServerOwnerContext,
    _turnId: string,
  ): void {
    if (!context.threadId) {
      return;
    }
    const project = findProjectById(this.state.projects, context.projectId);
    const conversation = project
      ? findConversation(project, context.conversationId)
      : undefined;
    const current = conversation?.latestTokenUsage;
    if (
      !current ||
      current.threadId !== context.threadId ||
      current.freshness === "stale"
    ) {
      return;
    }
    this.updateConversationTokenUsage(
      context.projectId,
      context.conversationId,
      {
        ...current,
        freshness: "stale",
      },
    );
  }

  private invalidateTemporaryTokenUsage(
    sessionId: string,
    _turnId: string,
  ): void {
    const session = this.findTemporarySessionById(sessionId);
    const current = session?.conversation.latestTokenUsage;
    if (
      !session ||
      !current ||
      current.threadId !== session.threadId ||
      current.freshness === "stale"
    ) {
      return;
    }
    this.updateTemporaryTokenUsageFreshness(sessionId, "stale");
  }

  private updateTemporaryTokenUsageFreshness(
    sessionId: string,
    freshness: ConversationTokenUsageSample["freshness"],
  ): void {
    const session = this.findTemporarySessionById(sessionId);
    const current = session?.conversation.latestTokenUsage;
    if (!session || !current || current.freshness === freshness) {
      return;
    }
    const latestTokenUsage = { ...current, freshness };
    this.updateTemporarySession(
      sessionId,
      (entry) => ({
        ...entry,
        conversation: { ...entry.conversation, latestTokenUsage },
      }),
      false,
    );
    const nextSession = this.findTemporarySessionById(sessionId);
    if (!nextSession) {
      return;
    }
    this.emit({
      revision: this.state.revision,
      type: "conversation.tokenUsage.changed",
      sessionId,
      conversationId: nextSession.conversation.id,
      latestTokenUsage,
    });
  }

  private markProjectTokenUsageLastKnown(
    project: Project,
    conversationId: string,
    threadId: string,
  ): Project {
    let changed = false;
    const conversations = project.conversations.map((conversation) => {
      const current = conversation.latestTokenUsage;
      if (
        conversation.id !== conversationId ||
        !current ||
        current.threadId !== threadId ||
        current.freshness !== "fresh"
      ) {
        return conversation;
      }
      changed = true;
      return {
        ...conversation,
        latestTokenUsage: { ...current, freshness: "last-known" as const },
      };
    });
    return changed ? { ...project, conversations } : project;
  }

  private markTemporaryTokenUsageLastKnown(
    sessionId: string,
    threadId: string,
  ): void {
    const session = this.findTemporarySessionById(sessionId);
    const current = session?.conversation.latestTokenUsage;
    if (
      !session ||
      !current ||
      current.threadId !== threadId ||
      current.freshness !== "fresh"
    ) {
      return;
    }
    this.updateTemporaryTokenUsageFreshness(sessionId, "last-known");
  }

  private clearProjectTokenUsage(
    project: Project,
    conversationId: string,
  ): Project {
    let changed = false;
    const conversations = project.conversations.map((conversation) => {
      if (
        conversation.id !== conversationId ||
        !conversation.latestTokenUsage
      ) {
        return conversation;
      }
      changed = true;
      const { latestTokenUsage: _latestTokenUsage, ...withoutTokenUsage } =
        conversation;
      return withoutTokenUsage;
    });
    return changed ? { ...project, conversations } : project;
  }

  private clearConversationTokenUsage(
    conversation: Conversation,
  ): Conversation {
    if (!conversation.latestTokenUsage) {
      return conversation;
    }
    const { latestTokenUsage: _latestTokenUsage, ...withoutTokenUsage } =
      conversation;
    return withoutTokenUsage;
  }

  private updateConversation(
    projectId: string,
    conversationId: string,
    updater: (conversation: Conversation) => Conversation,
  ): void {
    const nextProjects = updateProject(
      this.state.projects,
      projectId,
      (project) => ({
        ...project,
        conversations: project.conversations.map((conversation) =>
          conversation.id === conversationId
            ? updater(conversation)
            : conversation,
        ),
      }),
    );

    this.state = {
      ...this.state,
      projects: nextProjects,
      revision: this.nextRevision(),
    };
  }

  private emitProject(projectId: string): void {
    const project = findProjectById(this.state.projects, projectId);
    if (!project) {
      return;
    }

    this.emit({
      revision: this.state.revision,
      type: "project.upserted",
      project,
    });
  }

  private emitAgentTurnUpdate(projectId: string, agentId: string): void {
    const project = findProjectById(this.state.projects, projectId);
    const agent = project?.agents.find((entry) => entry.id === agentId);
    if (!project || !agent) {
      return;
    }
    const worker =
      agent.kind === "worker"
        ? project.workers?.find((entry) => entry.id === agentId)
        : undefined;
    this.emit({
      revision: this.state.revision,
      type: "turn.updated",
      projectId,
      conversationId: agent.conversationId,
      agent,
      ...(worker ? { worker } : {}),
      items: [],
      removedItemIds: [],
    });
  }

  private emitWorkgroupTurnSettled(
    projectId: string,
    ownerId: string,
    agentId: string,
    turnId: string,
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    if (!project) return;
    this.emit({
      revision: this.nextRevision(),
      type: "workgroup.turnSettled",
      projectId,
      ownerId,
      agentId,
      turnId,
      project,
    });
  }

  private emitConversationItem(
    projectId: string,
    conversationId: string,
    item: TimelineItem,
  ): void {
    const attributedItem = this.messageWithPersistedSource(item);
    this.emit({
      revision: this.state.revision,
      type:
        attributedItem.kind === "action"
          ? "action.changed"
          : "timeline.upserted",
      projectId,
      conversationId,
      item: attributedItem,
    });
  }

  private emitConversationHistoryReplaced(input: {
    projectId?: string;
    sessionId?: string;
    conversationId: string;
  }): void {
    const scopedRevision = this.nextRevision();
    this.state = { ...this.state, revision: scopedRevision };
    this.emit({
      revision: scopedRevision,
      type: "conversation.historyReplaced",
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      conversationId: input.conversationId,
      scopedRevision,
    });
  }

  private upsertConversationItem(
    projectId: string,
    conversationId: string,
    item: TimelineItem,
  ): void {
    const project = findProjectById(this.state.projects, projectId);
    const conversation = project
      ? findConversation(project, conversationId)
      : undefined;
    const existingItem = (
      conversation?.timelineItems ?? conversation?.messages
    )?.find((entry) => entry.id === item.id);
    const mergedItem = this.mergeTimelineActivityItem(
      conversation?.timelineItems ?? conversation?.messages ?? [],
      preserveTrustedMessageTimestamp(existingItem, item),
    );
    const items = this.projectAgentMessageEcho(
      projectId,
      conversationId,
      mergedItem,
    );
    for (const projected of items) {
      this.updateConversation(projectId, conversationId, (conversation) =>
        upsertTimelineItem(conversation, projected),
      );
      this.emitConversationItem(projectId, conversationId, projected);
    }
  }

  private mergeTimelineActivityItem(
    existingItems: readonly TimelineItem[],
    incoming: TimelineItem,
  ): TimelineItem {
    if (incoming.kind !== "activity") {
      return incoming;
    }
    const existing = existingItems.find(
      (item): item is ActivityItem =>
        item.kind === "activity" &&
        item.activityType === incoming.activityType &&
        item.id === incoming.id,
    );
    if (!existing) {
      return incoming;
    }
    if (incoming.activityType === "command") {
      return mergeCommandActivityItems(existing, incoming);
    }
    if (incoming.activityType === "mcpTool") {
      return mergeMcpActivityItems(existing, incoming);
    }
    return incoming;
  }

  private projectAgentMessageEcho(
    projectId: string,
    conversationId: string,
    item: TimelineItem,
  ): TimelineItem[] {
    const project = findProjectById(this.state.projects, projectId);
    const conversation = project
      ? findConversation(project, conversationId)
      : undefined;
    if (!conversation) return [];
    return expandUserMessageEcho({
      item,
      attempts: this.persistedState.userMessageAttempts ?? [],
      queuedMessages: this.persistedState.queuedMessages ?? [],
      outcomes: this.persistedState.userMessageOutcomes ?? [],
      timelineItems: conversation.timelineItems ?? conversation.messages,
    }).map((entry) => this.messageWithPersistedSource(entry));
  }

  private messageWithPersistedSource(item: TimelineItem): TimelineItem {
    if (item.kind !== "message") {
      return item;
    }
    const clientUserMessageId = item.clientUserMessageId ?? item.id;
    const sender =
      this.persistedState.queuedMessages?.find(
        (record) => record.clientUserMessageId === clientUserMessageId,
      )?.sender ??
      this.persistedState.userMessageOutcomes?.find(
        (record) => record.clientUserMessageId === clientUserMessageId,
      )?.sender ??
      item.source;
    if (!sender) {
      return item;
    }
    return {
      ...item,
      source: sender,
      authorKind: sender.kind,
      authorLabel:
        (sender.kind === "owner" ? "Owner " : "Worker ") + sender.name,
    };
  }

  private updateConversationItem(
    projectId: string,
    conversationId: string,
    itemId: string,
    updater: (item: TimelineItem) => TimelineItem,
    delta?: string,
    turnId?: string,
  ): TimelineItem | undefined {
    let nextItem: TimelineItem | undefined;

    this.updateConversation(projectId, conversationId, (conversation) =>
      updateTimelineItem(conversation, itemId, (item) => {
        nextItem = updater(item);
        return nextItem;
      }),
    );

    if (nextItem) {
      if (nextItem.kind === "message" && delta !== undefined) {
        this.emit({
          revision: this.state.revision,
          type: "timeline.delta",
          projectId,
          conversationId,
          itemId,
          delta,
          ...(turnId ? { turnId } : {}),
        });
      } else {
        this.emitConversationItem(projectId, conversationId, nextItem);
      }
    }

    return nextItem;
  }

  private async persistCompactionMarker(
    projectId: string,
    marker: PersistedCompactionMarkerV1,
  ): Promise<void> {
    await this.persistStateUpdate(
      (state) => ({
        ...state,
        projects: state.projects.map((project) => {
          if (project.id !== projectId) {
            return project;
          }
          const existing = project.compactionMarkers?.find(
            (entry) =>
              entry.ownerId === marker.ownerId &&
              entry.threadId === marker.threadId &&
              (entry.itemId === marker.itemId ||
                (marker.providerItemId !== undefined &&
                  (entry.providerItemId === marker.providerItemId ||
                    entry.itemId === marker.providerItemId)) ||
                entry.providerItemId === marker.itemId),
          );
          const advanceCycle = marker.completed && !existing?.completed;
          if (advanceCycle) {
            this.invalidateProjectDevelopmentStageStart(marker.threadId);
          }
          return {
            ...project,
            owners: project.owners.map((owner) =>
              advanceCycle &&
              owner.id === marker.ownerId &&
              owner.threadId === marker.threadId &&
              owner.contextLifecycle
                ? {
                    ...owner,
                    contextLifecycle: {
                      cycle: owner.contextLifecycle.cycle + 1,
                    },
                  }
                : owner,
            ),
            compactionMarkers: [
              ...(project.compactionMarkers ?? []).filter(
                (entry) => entry !== existing,
              ),
              {
                ...existing,
                ...marker,
                ...(existing?.completed ? { completed: true as const } : {}),
              },
            ],
          };
        }),
      }),
      true,
    );
  }

  private updateActionStatus(
    actionId: string,
    status: "pending" | "responding" | "resolved" | "failed",
    error?: string,
  ): void {
    const record = this.pendingActionsByActionId.get(actionId);
    if (!record) {
      return;
    }

    const project = findProjectById(this.state.projects, record.projectId);
    let updatedAction: TimelineActionItem | undefined;
    if (project) {
      this.updateConversation(
        record.projectId,
        record.conversationId,
        (conversation) =>
          updateTimelineItem(conversation, actionId, (item) => {
            if (item.kind !== "action") {
              return item;
            }
            const retainAutomaticMarker =
              (status === "responding" || status === "failed") &&
              item.automaticDecisionPending === true;
            const {
              automaticDecisionPending: _automaticDecisionPending,
              ...withoutAutomaticDecisionPending
            } = item;
            updatedAction = {
              ...withoutAutomaticDecisionPending,
              ...(retainAutomaticMarker
                ? { automaticDecisionPending: true }
                : {}),
              status,
              ...(status === "failed" && error ? { error } : {}),
            };
            return updatedAction;
          }),
      );
    }

    if (updatedAction && status !== "resolved") {
      this.emitConversationItem(
        record.projectId,
        record.conversationId,
        updatedAction,
      );
    }

    if (
      status === "resolved" ||
      (status === "failed" && updatedAction?.automaticDecisionPending !== true)
    ) {
      this.pendingActionsByActionId.delete(actionId);
      const requestId = normalizeRequestId(record.requestId);
      if (requestId) {
        this.pendingActionsByRequestId.delete(requestId);
      }
    }
  }

  private markMessageAccepted(
    clientUserMessageId: string,
    acceptedAt: string,
  ): void {
    const record = this.pendingMessagesByClientId.get(clientUserMessageId);
    if (!record) {
      return;
    }

    this.updateConversationItem(
      record.projectId,
      record.conversationId,
      clientUserMessageId,
      (item) =>
        item.kind === "message"
          ? {
              ...item,
              timestamp: acceptedAt,
              deliveryStatus: "sent",
            }
          : item,
    );
    this.pendingMessagesByClientId.delete(clientUserMessageId);
  }

  private markMessageFailed(
    clientUserMessageId: string,
    errorMessage: string,
  ): void {
    const record = this.pendingMessagesByClientId.get(clientUserMessageId);
    if (!record) {
      return;
    }

    this.updateConversationItem(
      record.projectId,
      record.conversationId,
      clientUserMessageId,
      (item) =>
        item.kind === "message"
          ? {
              ...item,
              deliveryStatus: "failed",
              deliveryError: errorMessage,
            }
          : item,
    );
    this.pendingMessagesByClientId.delete(clientUserMessageId);
  }

  private findPendingActionForOwner(
    ownerId: string,
  ): PendingActionRecord | undefined {
    for (const record of this.pendingActionsByActionId.values()) {
      if (record.ownerId === ownerId) {
        return record;
      }
    }
    return undefined;
  }

  private findPendingActionForOwnerTree(
    ownerId: string,
  ): PendingActionRecord | undefined {
    const project = findProjectByOwnerId(this.state.projects, ownerId);
    const owner = project?.agents.find(
      (agent) => agent.id === ownerId && agent.kind === "owner",
    );
    if (!project || !owner) {
      return undefined;
    }
    const conversationIds = new Set([
      owner.conversationId,
      ...project.agents
        .filter(
          (agent) => agent.kind === "worker" && agent.parentOwnerId === ownerId,
        )
        .map((worker) => worker.conversationId),
    ]);
    return Array.from(this.pendingActionsByActionId.values()).find(
      (record) =>
        record.projectId === project.id &&
        conversationIds.has(record.conversationId),
    );
  }
}
