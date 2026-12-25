import type {
  Agent,
  AgentStatus,
  ApprovalRulesSnapshot,
  BrowserState,
  Conversation,
  ConversationTokenUsageSample,
  GitCheckoutOperation,
  GitCheckoutStatus,
  McpElicitationSchema,
  McpServerElicitationRequestResponse,
  ModelCatalogModel,
  ModelCatalogState,
  PermissionsApprovalResponse,
  Project,
  ProjectDevelopmentStage,
  PromptCatalogEntry,
  PromptCatalogSnapshot,
  Worker,
  WorkerPreset,
  WorkerPresetCatalogSnapshot,
  WorkerPresetRecord,
  WorkerPresetSummary,
  WorkerWorkspaceAccess,
  GlobalApprovalRule,
  TemporarySession,
  TemporarySessionPermissionProfile,
  TemporarySessionEffectivePolicy,
  RuntimeState,
  SystemSettingsSnapshot,
  TimelineActionItem,
  TimelineItem,
  ToolRequestUserInputAnswer,
  UserDispatchMode,
  UserMessageInputKind,
  MessageImageAttachmentReference,
} from "./domain";
import type {
  OwnerDeleteWorktreeMode,
  PersistedProjectV1,
  PersistedStateV1,
} from "./persisted";
import type {
  ArtifactArchiveMetadata,
  ArtifactDocumentContent,
  ArtifactDocumentMetadata,
} from "./artifacts";

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type ContextSource =
  | "ownerflow-persisted"
  | "ownerflow-runtime"
  | "source-repository"
  | "codex-app-server"
  | "provider-managed";

export type ContextRole =
  | "developer-instruction"
  | "profile-prompt"
  | "application-context"
  | "project-instruction"
  | "runtime-setting"
  | "skill"
  | "mcp-server"
  | "effective-config"
  | "provider-instruction";

export type ContextTemporalScope =
  "historical-exact" | "current-effective" | "inherited" | "unavailable";

export type ContextSectionStatus =
  "available" | "empty" | "unavailable" | "error";

export interface ContextRecord {
  label: string;
  source: ContextSource;
  role: ContextRole;
  temporalScope: ContextTemporalScope;
  value?: JsonValue;
  detail?: string;
}

export interface ContextSection {
  status: ContextSectionStatus;
  records: ContextRecord[];
  message?: string;
}

export interface ContextTargetIdentity {
  kind: "owner" | "worker" | "temporary-session";
  id: string;
  displayName: string;
  threadId?: string;
  projectId?: string;
}

export interface ContextSnapshotResponse {
  target: ContextTargetIdentity;
  developerInstructions: ContextSection;
  profilePrompt: ContextSection;
  applicationContext: ContextSection;
  runtimeInputs: ContextSection;
  projectMemory: ContextSection;
  skills: ContextSection;
  mcpServers: ContextSection;
  effectiveConfig: ContextSection;
  providerManagedInstructions: ContextSection;
}

export interface ContextHistoryResponse {
  threadId?: string;
  status: "available" | "unavailable" | "error";
  data?: JsonValue;
  message?: string;
}

export interface DiagnosticsRecord {
  timestamp: string;
  severity: "info" | "warn" | "error";
  component: "server" | "runtime" | "app-server" | "logger";
  event: string;
  requestId?: string;
  appServerRequestId?: string;
  projectId?: string;
  ownerId?: string;
  sessionId?: string;
  threadId?: string;
  turnId?: string;
  itemId?: string;
  detail?: string;
  category?: string;
  upstreamStatus?: number;
  direction?: "incoming" | "outgoing";
  method?: string;
  route?: string;
  operationName?: string;
  agentId?: string;
  errorName?: string;
  errorMessage?: string;
  errorStack?: string;
  operation?:
    | "list"
    | "read"
    | "create"
    | "update"
    | "replace_line"
    | "delete"
    | "commit"
    | "sync_owner_to_source";
  actorKind?: "owner" | "worker";
  actorId?: string;
  relativePath?: string;
  sourceBranch?: string;
  ownerBranch?: string;
  sourceHeadBefore?: string | null;
  sourceHeadAfter?: string | null;
  ownerHead?: string | null;
  memoryCommit?: string;
  changedPaths?: string[];
  conflicts?: string[];
  outcome?:
    | "succeeded"
    | "blocked"
    | "conflict"
    | "rejected"
    | "failed"
    | "awaiting_approval";
}

export interface DiagnosticsResponse {
  records: DiagnosticsRecord[];
  skippedRecordCount: number;
  omittedRawTraceCount: number;
  scannedByteCount: number;
  tailWindowBytes: number;
}

export interface WorkerApprovalRenderDiagnostic {
  projectId: string;
  agentId: string;
  conversationId: string;
  activeTurnId?: string;
  agentStatus: AgentStatus;
  actionId?: string;
  actionStatus?: TimelineActionItem["status"];
  overlay: boolean;
  visible: boolean;
  acceptButtonCount: number;
}

export interface ApiErrorResponse {
  error: string;
  detail?: string;
  code?: string;
  requestOutcome?: "rejected" | "uncertain";
}

export const OWNER_TODO_STATUSES = [
  "pending",
  "in_progress",
  "completed",
] as const;

export type OwnerTodoStatus = (typeof OWNER_TODO_STATUSES)[number];

export const OWNER_TODO_OPERATIONS = [
  "todo_create",
  "todo_list",
  "todo_read",
  "todo_update",
  "todo_delete",
] as const;

export type OwnerTodoOperation = (typeof OWNER_TODO_OPERATIONS)[number];

export interface OwnerTodoItem {
  id: number;
  title: string;
  status: OwnerTodoStatus;
  workers: string[];
  docs: string[];
}

export interface OwnerTodoOperationResult {
  status: "succeeded" | "failed";
  operation: OwnerTodoOperation;
  id?: number;
  item?: OwnerTodoItem;
  items?: OwnerTodoItem[];
  queuedMessageCount?: number;
  message?: string;
}

export interface UpdateOwnerTodoRequest {
  title?: string;
  status?: OwnerTodoStatus;
}

export interface RepositoryInspectionRequest {
  repoPath: string;
}

/** Git inspection details before Coordinator has selected a trust backend. */
export interface RepositoryInspectionDetails {
  repoPath: string;
  canonicalRoot: string;
  commonDir: string;
  currentBranch: string | null;
  currentHead: string | null;
  shortHead: string | null;
  clean: boolean;
  dirtyPaths: Array<string>;
  isBare: boolean;
  alreadyTrusted: boolean;
  trustKeyPath: string;
  operation?: GitCheckoutOperation;
  alreadyImported?: boolean;
  existingProjectId?: string;
  existingProjectName?: string;
  existingProjectOpen?: boolean;
}

export interface RepositoryInspectionResponse extends RepositoryInspectionDetails {
  trustBackend: "app-server" | "native";
}

export interface ImportProjectRequest {
  repoPath: string;
  projectName: string;
  canonicalRoot: string;
  expectedHead: string | null;
  confirmTrust?: boolean;
}

export interface ImportProjectResponse {
  project: Project;
  inspection: RepositoryInspectionResponse;
}

export interface CloseProjectRequest {
  clientCloseProjectId: string;
}

export interface CloseProjectResponse {
  accepted: boolean;
  project: Project;
  clientCloseProjectId: string;
}

export interface ProjectMemoryDocumentResponse {
  id: string;
  title: string;
  markdown: string;
}

export interface UpdateProjectDevelopmentStageRequest {
  developmentStage: ProjectDevelopmentStage | null;
}

export interface UpdateProjectDevelopmentStageResponse {
  developmentStage: ProjectDevelopmentStage | null;
}

export interface ProjectGitBranchesResponse {
  branches: string[];
  defaultBranch: string | null;
}

export interface ProjectWorktreeEntry {
  worktreePath: string;
  head: string | null;
  branch: string | null;
  source: boolean;
  ownerId?: string;
  ownerName?: string;
  retained: boolean;
  locked: boolean;
  prunable: boolean;
  status: GitCheckoutStatus;
  canRemove: boolean;
}

export interface ProjectWorktreesResponse {
  worktrees: ProjectWorktreeEntry[];
}

export interface RemoveProjectWorktreeRequest {
  worktreePath: string;
  confirmRemoval: boolean;
  confirmDiscardChanges?: boolean;
}

export interface RemoveProjectWorktreeResponse {
  removed: boolean;
}

export interface UpdateProjectDefaultBranchRequest {
  defaultBranch: string;
}

export interface UpdateProjectDefaultBranchResponse {
  defaultBranch: string;
}

export interface OwnerDiffPreviewResponse {
  targetBranch: string;
  targetHead: string;
  ownerHead: string;
  sourceClean: boolean;
  ownerClean: boolean;
  targetInOwnerHistory: boolean;
  mergeReady: boolean;
  reviewId?: string;
  blockedReason?: string;
  diff: string;
}

export interface OwnerCheckoutChangesResponse {
  baselineHead: string | null;
  currentHead: string | null;
  diff: string;
}

export interface MergeOwnerToDefaultBranchRequest {
  reviewId: string;
  targetBranch: string;
  reviewedTargetHead: string;
  reviewedOwnerHead: string;
}

export interface MergeOwnerToDefaultBranchResponse {
  targetBranch: string;
  targetHead: string;
  ownerHead: string;
  merged: boolean;
}

export interface SyncSourceToOwnerRequest {}

export interface SyncSourceToOwnerResponse {
  sourceBranch: string;
  sourceHead: string;
  ownerBranch: string;
  ownerHeadBefore: string;
  ownerHead: string;
  outcome: "up-to-date" | "fast-forward" | "merge-commit" | "conflict";
  merged: boolean;
  conflicts: string[];
}

export const PROJECT_RESOURCE_CONFIRMATION_THRESHOLD_BYTES = 1_000_000;

export interface ProjectResourceDirectoryEntry {
  kind: "directory";
  name: string;
  path: string;
}

export interface ProjectResourceFileEntry {
  kind: "file";
  name: string;
  path: string;
  sizeBytes: number;
  modifiedAt?: string;
}

export type ProjectResourceEntry =
  ProjectResourceDirectoryEntry | ProjectResourceFileEntry;

export interface ProjectResourceListingResponse {
  path: string;
  entries: ProjectResourceEntry[];
}

export interface ProjectResourceContentRequest {
  path: string;
  confirmedSizeBytes?: number;
}

export interface ProjectResourceConfirmationRequiredResponse {
  confirmationRequired: true;
  path: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface ProjectResourceContentMetadata {
  path: string;
  sizeBytes: number;
  mediaType: string;
  modifiedAt: string;
}

export interface CreateOwnerRequest {
  clientCreateOwnerId: string;
  model: string;
  effort?: string;
  modelAutoCompactTokenLimit?: number;
  presetId?: string;
  name: string;
  prompt: string;
  worktree:
    | { kind: "new" }
    | { kind: "retained"; worktreePath: string }
    | { kind: "source" };
}

export interface CreateOwnerResponse {
  project: Project;
  owner: Agent;
}

export interface CreateWorkerRequest {
  clientCreateWorkerId: string;
  task: string;
  message: string;
  preset?: string;
  custom?: string;
  model?: string;
  effort?: string;
  systemPrompt?: string;
  workspaceAccess?: WorkerWorkspaceAccess;
  modelContextWindow?: number;
  modelAutoCompactTokenLimit?: number;
}

export interface ArtifactListResponse {
  artifacts: Array<ArtifactDocumentMetadata | ArtifactArchiveMetadata>;
  archived: boolean;
}

export type ArtifactReadResponse = ArtifactDocumentContent;

export interface CreateWorkerResponse {
  accepted: boolean;
  project: Project;
  worker: Worker;
  clientCreateWorkerId: string;
  error?: string;
}

export interface WorkerSummary {
  name: string;
  task: string;
  status: string;
  presetId: string;
  model: string;
  effort?: string;
  workspaceAccess: string;
  createdAt: string;
  latestMessage?: string;
}

export interface WorkerListResponse {
  accepted: boolean;
  ownerId: string;
  workers: WorkerSummary[];
}

export interface WorkerPresetListResponse {
  accepted: boolean;
  presets: WorkerPresetSummary[];
}

export interface WorkerPresetReadRequest {
  name: string;
}

export interface WorkerPresetDraftConfirmRequest {
  expectedUpdatedAt: string;
}

export interface WorkerPresetReadResponse {
  accepted: boolean;
  preset?: WorkerPresetRecord;
  error?: string;
}

export type WorkerPresetFields = Pick<
  WorkerPreset,
  | "name"
  | "model"
  | "effort"
  | "prompt"
  | "ownerDescription"
  | "workspaceAccess"
  | "modelContextWindow"
  | "modelAutoCompactTokenLimit"
>;

export interface WorkerPresetCreateRequest extends WorkerPresetFields {}

export interface WorkerPresetUpdateRequest extends WorkerPresetFields {
  expectedUpdatedAt: string;
}

export interface WorkerPresetDeleteRequest {
  expectedUpdatedAt: string;
}

export interface WorkerPresetResetRequest {
  expectedUpdatedAt?: string;
}

export interface WorkerPresetCatalogEnvelope {
  catalog: WorkerPresetCatalogSnapshot;
}

export interface WorkerPresetMutationResponse {
  preset: WorkerPresetRecord;
  catalog: WorkerPresetCatalogSnapshot;
}

export interface WorkerReadRequest {
  name: string;
  limit?: number;
  truncate?: number;
}

export interface WorkerReadMessage {
  role: string;
  text: string;
}

export interface WorkerReadResponse {
  accepted: boolean;
  messages?: WorkerReadMessage[];
  error?: string;
}

export interface WorkerSendRequest {
  workerId: string;
  body: string;
}

export interface WorkerSendResponse {
  accepted: boolean;
  worker: Worker;
  turnId?: string;
  clientUserMessageId?: string;
  dispatchMode?: UserDispatchMode;
  outcome?: "queued" | "accepted";
  queued?: boolean;
  error?: string;
}

export interface WorkerInterruptResponse {
  accepted: boolean;
  worker: Worker;
  turnId?: string;
  error?: string;
}

export interface CloseWorkerRequest {
  clientCloseWorkerId: string;
}

export interface CloseWorkerResponse {
  accepted: boolean;
  project: Project;
  workerName: string;
  clientCloseWorkerId: string;
  archivedArtifacts: ArtifactArchiveMetadata[];
  error?: string;
}

export interface SendMessageRequest {
  clientUserMessageId: string;
  body: string;
  inlineImages?: MessageImageAttachmentReference[];
  inputKind?: UserMessageInputKind;
  /** Optional only for legacy callers; Web and CLI always send it. */
  dispatchMode?: UserDispatchMode;
  /** Append this queued text to the next request for an explicitly appendable turn. */
  appendToTurnId?: string;
}

export interface SendMessageResponse {
  accepted: boolean;
  turnId?: string;
  clientUserMessageId: string;
  dispatchMode?: UserDispatchMode;
  outcome?: "queued" | "accepted";
  queued?: boolean;
  error?: string;
}

export interface RevertOwnerConversationRequest {
  conversationId: string;
  threadId: string;
  clientUserMessageId: string;
}

export interface RevertOwnerConversationResponse {
  accepted: boolean;
  conversationId: string;
  threadId: string;
  clientUserMessageId: string;
  beforeTurnId: string;
  restoredInput: string;
  revision: number;
  error?: string;
}

export type SteerQueuedMessagesResponse = SendMessageResponse[];

export type SteerQueuedMessagesTarget =
  | { kind: "owner" | "worker"; id: string; projectId: string }
  | { kind: "temporary-session"; id: string };

export type SteerQueuedMessageAuthor =
  { kind: "user" } | { kind: "worker"; workerId: string } | { kind: "owner" };

export interface SteerQueuedMessagesRequest {
  projectId?: string;
  author?: SteerQueuedMessageAuthor;
}

export interface RetryQueuedMessageResponse {
  accepted: boolean;
  clientUserMessageId: string;
  dispatchMode: "queue";
  outcome?: "queued" | "accepted";
  queued?: boolean;
  turnId?: string;
  error?: string;
}

export interface RemoveQueuedMessageResponse {
  accepted: boolean;
  clientUserMessageId: string;
  removed: boolean;
  error?: string;
}

export interface InterruptOwnerResponse {
  accepted: boolean;
  turnId?: string;
  error?: string;
}

export interface UpdateOwnerModelRequest {
  clientSetOwnerModelId: string;
  model: string;
  effort?: string;
}

export interface UpdateOwnerModelResponse {
  accepted: boolean;
  project: Project;
  owner: Agent;
  clientSetOwnerModelId: string;
  model: string;
  effort: string;
  error?: string;
}

export interface DeleteOwnerRequest {
  clientDeleteOwnerId: string;
  worktreeMode: OwnerDeleteWorktreeMode;
  confirmRemoval?: boolean;
  confirmDiscardChanges?: boolean;
}

export interface DeleteOwnerResponse {
  accepted: boolean;
  project: Project;
  ownerId: string;
  worktreeMode: OwnerDeleteWorktreeMode;
  worktreeRemoved: boolean;
  error?: string;
}

export interface OwnerDeletionWorktreeStatusResponse {
  ownerId: string;
  worktreeStatus: GitCheckoutStatus;
}

export interface CompactOwnerRequest {
  clientCompactionId: string;
}

export interface CompactOwnerResponse {
  accepted: boolean;
  ownerId: string;
  threadId: string;
  clientCompactionId: string;
}

export interface CreateTemporarySessionRequest {
  clientCreateTemporarySessionId: string;
  title: string;
  presetKind: "owner" | "worker";
  presetId: string;
  model: string;
  effort?: string;
  permissions: TemporarySessionPermissionProfile;
}

export interface CreateTemporarySessionResponse {
  session: TemporarySession;
}

export interface SendTemporarySessionMessageRequest {
  clientUserMessageId: string;
  body: string;
  inlineImages?: MessageImageAttachmentReference[];
  inputKind?: UserMessageInputKind;
  /** Optional only for legacy callers; Web and CLI always send it. */
  dispatchMode?: UserDispatchMode;
}

export interface SendTemporarySessionMessageResponse {
  accepted: boolean;
  turnId?: string;
  clientUserMessageId: string;
  dispatchMode?: UserDispatchMode;
  outcome?: "queued" | "accepted";
  queued?: boolean;
  error?: string;
}

export interface InterruptTemporarySessionResponse {
  accepted: boolean;
  turnId?: string;
  error?: string;
}

export interface CloseTemporarySessionRequest {
  clientCloseTemporarySessionId: string;
}

export interface CloseTemporarySessionResponse {
  accepted: boolean;
  session: TemporarySession;
  clientCloseTemporarySessionId: string;
}

export interface ResumeTemporarySessionRequest {
  clientResumeTemporarySessionId: string;
}

export interface ResumeTemporarySessionResponse {
  accepted: boolean;
  session: TemporarySession;
  clientResumeTemporarySessionId: string;
}

export interface ActionResponseRequest {
  actionKind: TimelineActionItem["actionKind"];
  response:
    | { decision: unknown }
    | PermissionsApprovalResponse
    | { answers: Record<string, { answers: Array<string> } | undefined> }
    | McpServerElicitationRequestResponse;
}

export interface ActionResponseResult {
  actionId: string;
  accepted: boolean;
  error?: string;
}

export interface StateResponse {
  state: BrowserState;
}

export interface StateEnvelope {
  revision: number;
  state: BrowserState;
}

export interface SystemSettingsEnvelope {
  revision: number;
  settings: SystemSettingsSnapshot;
}

export interface UpdateApprovalRulesRequest {
  rules: GlobalApprovalRule[];
}

export interface UpdateApprovalRulesResponse {
  approvalRules: ApprovalRulesSnapshot;
}

export type UpdateAutomaticCommandApprovalRequest =
  | {
      mode: "off";
      autoApproveMcpFormConfirmations?: boolean;
    }
  | {
      mode: "until-disabled";
      autoApproveMcpFormConfirmations?: boolean;
    }
  | {
      mode: "timed";
      hours: number;
      autoApproveMcpFormConfirmations?: boolean;
    };

export interface UpdateAutomaticCommandApprovalResponse {
  automaticCommandApproval: SystemSettingsSnapshot["automaticCommandApproval"];
}

export interface PromptCatalogEnvelope {
  prompts: PromptCatalogSnapshot;
}

export interface UpdatePromptRequest {
  expectedText: string;
  text: string;
}

export interface UpdatePromptResponse {
  prompt: PromptCatalogEntry;
}

export interface CoordinatorEvent {
  revision: number;
  type:
    | "runtime.changed"
    | "project.upserted"
    | "workgroup.turnSettled"
    | "project.removed"
    | "turn.updated"
    | "conversation.historyReplaced"
    | "selection.changed"
    | "timeline.upserted"
    | "timeline.delta"
    | "conversation.tokenUsage.changed"
    | "action.changed"
    | "action.resolved"
    | "temporarySession.upserted"
    | "temporarySession.removed";
  projectId?: string;
  ownerId?: string;
  agentId?: string;
  sessionId?: string;
  conversationId?: string;
  item?: TimelineItem;
  itemId?: string;
  delta?: string;
  turnId?: string;
  agent?: Agent;
  worker?: Worker;
  temporarySession?: TemporarySessionTurnState;
  items?: TimelineItem[];
  removedItemIds?: string[];
  /** Revision of the scoped conversation history after an authoritative rebuild. */
  scopedRevision?: number;
  latestTokenUsage?: ConversationTokenUsageSample | null;
  actionId?: string;
  runtime?: RuntimeState;
  project?: Project;
  session?: TemporarySession;
  selection?: {
    projectId: string;
    selection: Project["selection"];
  };
}

export interface TemporarySessionTurnState {
  id: string;
  open: boolean;
  status: TemporarySession["status"];
  activeTurnId: string | null;
  activeTurnStartedAt?: string | null;
  runtimeError: string | null;
  updatedAt: string;
}

export type {
  Agent,
  BrowserState,
  Conversation,
  McpElicitationSchema,
  PersistedProjectV1,
  PersistedStateV1,
  Project,
  PromptCatalogEntry,
  PromptCatalogSnapshot,
  TemporarySession,
  TemporarySessionPermissionProfile,
  TemporarySessionEffectivePolicy,
  RuntimeState,
  TimelineActionItem,
  TimelineItem,
  ToolRequestUserInputAnswer,
  ModelCatalogModel,
  ModelCatalogState,
  SystemSettingsSnapshot,
};
