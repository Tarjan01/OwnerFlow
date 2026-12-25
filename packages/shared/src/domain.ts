import type { PersistedDeveloperContextV1 } from "./persisted";
import type { ArtifactDocumentMetadata } from "./artifacts";

export type Origin = "fixture" | "session" | "live";

export type ProjectBadge = "Demo" | "Live";

export type ProjectDevelopmentStage = "mvp" | "mmp" | "mlp";

export const PROJECT_DEVELOPMENT_STAGES = ["mvp", "mmp", "mlp"] as const;

export function isProjectDevelopmentStage(
  value: unknown,
): value is ProjectDevelopmentStage {
  return (
    typeof value === "string" &&
    (PROJECT_DEVELOPMENT_STAGES as readonly string[]).includes(value)
  );
}

export type Selection =
  | { kind: "empty" }
  | { kind: "document"; documentId: string }
  | { kind: "conversation"; conversationId: string };

export type AgentKind = "owner" | "worker";
export type WorkerWorkspaceAccess = "read-only" | "workspace-write";
export type GitCheckoutAvailability = "available" | "missing" | "unavailable";

export type GitCheckoutOperationKind = "merge" | "rebase" | "cherry-pick";

export interface GitCheckoutOperation {
  kind: GitCheckoutOperationKind;
  conflictPaths: string[];
}

export type OwnerWorktreeOrigin = "created" | "adopted" | "source";

export interface RetainedWorktree {
  worktreePath: string;
  branch: string;
  repoRoot: string;
  gitCommonDir: string;
  removed?: boolean;
  status?: GitCheckoutStatus;
}

export interface GitCheckoutStatus {
  path: string;
  availability: GitCheckoutAvailability;
  branch: string | null;
  currentHead: string | null;
  shortHead: string | null;
  clean: boolean | null;
  changedPaths: string[];
  operation?: GitCheckoutOperation;
}

export type AgentStatus =
  | "Active"
  | "Idle"
  | "Waiting for Owner"
  | "Interrupted"
  | "Running"
  | "Action required"
  | "Interrupting"
  | "Error"
  | "Recovery failed"
  | "Closing"
  | "Completed"
  | "Needs Owner"
  | "Blocked";
export type ConversationKind = "group" | "owner" | "worker" | "temporary";
export type MessageAuthorKind = "user" | "owner" | "worker" | "system";
export type MessageKind = "message" | "event";
export type UserDispatchMode = "queue" | "steer";
export type UserMessageInputKind = "codex-async-question-reply";
export type DeliveryStatus =
  | "sample"
  | "not-sent"
  | "sending"
  | "queued"
  | "sent"
  | "uncertain"
  | "failed";

export interface MessageSource {
  kind: "owner" | "worker";
  name: string;
  workerId?: string;
  workerError?: boolean;
}

export interface AsyncChoiceQuestion {
  id: string;
  title: string;
  options: string[] | null;
}

export type ModelCatalogStatus = "loading" | "ready" | "empty" | "error";

export interface ModelCatalogModel {
  id: string;
  model: string;
  displayName: string;
  description: string;
  hidden: boolean;
  isDefault: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: ModelReasoningEffort[];
}

export interface ModelReasoningEffort {
  reasoningEffort: string;
  description: string;
}

export interface ModelCatalogState {
  status: ModelCatalogStatus;
  models: ModelCatalogModel[];
  nextCursor?: string | null;
  error?: string;
}

export type SystemSettingsSectionStatus =
  "available" | "empty" | "unavailable" | "error";

export interface SystemSettingsFieldRecord {
  label: string;
  value: string;
  source?: string;
}

export interface SystemSettingsAccountSection {
  status: SystemSettingsSectionStatus;
  items: SystemSettingsFieldRecord[];
  message?: string;
}

export interface SystemSettingsSkillRecord {
  name: string;
  path: string;
  scope: string;
  source: string;
  enabled: boolean;
  description?: string;
}

export interface SystemSettingsSkillsSection {
  status: SystemSettingsSectionStatus;
  items: SystemSettingsSkillRecord[];
  message?: string;
}

export interface SystemSettingsMcpToolRecord {
  name: string;
  title?: string;
  description?: string;
}

export interface SystemSettingsMcpServerRecord {
  name: string;
  title?: string;
  version?: string;
  authStatus: string;
  tools: SystemSettingsMcpToolRecord[];
}

export interface SystemSettingsMcpSection {
  status: SystemSettingsSectionStatus;
  items: SystemSettingsMcpServerRecord[];
  message?: string;
}

export interface SystemSettingsConfigRecord {
  key: string;
  value: string;
  source: string;
}

export interface SystemSettingsConfigSection {
  status: SystemSettingsSectionStatus;
  items: SystemSettingsConfigRecord[];
  message?: string;
}

export type ApprovalRuleKind = "command" | "file-path";
export type ApprovalRuleDecision = "accept" | "decline" | "manual";

export interface GlobalApprovalRule {
  id: string;
  kind: ApprovalRuleKind;
  pattern: string;
  decision: ApprovalRuleDecision;
  reason: string;
}

export interface ApprovalRulesSnapshot {
  status: SystemSettingsSectionStatus;
  rules: GlobalApprovalRule[];
  error?: string;
}

export type AutomaticCommandApprovalMode = "off" | "until-disabled" | "timed";

export interface AutomaticCommandApprovalSettings {
  mode: AutomaticCommandApprovalMode;
  autoApproveMcpFormConfirmations?: boolean;
  expiresAt?: string;
}

export interface AgentPreset {
  id: string;
  kind: AgentKind;
  name: string;
  prompt: string;
  origin: "builtin" | "user";
  workspaceAccess?: WorkerWorkspaceAccess;
  seedId?: string;
}

export type PromptCatalogKind = "owner" | "worker" | "temporary" | "mcp";
export type PromptCatalogRole = "system" | "template" | "profile" | "tool";

export interface PromptCatalogEntry {
  id: string;
  kind: PromptCatalogKind;
  role: PromptCatalogRole;
  label: string;
  path: string;
  text: string;
}

export interface PromptCatalogPreset {
  id: string;
  kind: "owner" | "worker";
  name: string;
  prompt: string;
  origin?: WorkerPresetOrigin;
  workspaceAccess?: WorkerWorkspaceAccess;
  model?: string;
  effort?: string;
  seedId?: string;
}

export type WorkerPresetOrigin = "seed" | "custom";

export interface WorkerPreset {
  recordId: string;
  name: string;
  model: string;
  effort: string;
  prompt: string;
  ownerDescription?: string;
  workspaceAccess: WorkerWorkspaceAccess;
  modelContextWindow?: number;
  modelAutoCompactTokenLimit?: number;
  origin: WorkerPresetOrigin;
  seedId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkerPresetSummary {
  name: string;
  model: string;
  effort: string;
  ownerDescription?: string;
  workspaceAccess: WorkerWorkspaceAccess;
  modelContextWindow?: number;
  modelAutoCompactTokenLimit?: number;
  promptPreview: string;
  promptTruncated: boolean;
}

export interface PendingWorkerPresetDraft {
  id: string;
  name: string;
  model: string;
  effort: string;
  prompt: string;
  ownerDescription?: string;
  workspaceAccess: WorkerWorkspaceAccess;
  modelContextWindow?: number;
  modelAutoCompactTokenLimit?: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkerPresetUsage {
  projectId: string;
  projectName: string;
  workerId: string;
  workerName: string;
}

export type WorkerPresetRecord = Omit<WorkerPreset, "recordId">;

export type WorkerPresetCatalogItem = WorkerPresetRecord & {
  workers: WorkerPresetUsage[];
};

export interface WorkerPresetSeedSummary {
  seedId: string;
  name: string;
  present: boolean;
}

export interface WorkerPresetCatalogSnapshot {
  presets: WorkerPresetCatalogItem[];
  pendingPresets: PendingWorkerPresetDraft[];
  seeds: WorkerPresetSeedSummary[];
}

export interface PromptCatalogSnapshot {
  entries: PromptCatalogEntry[];
  ownerPresets: PromptCatalogPreset[];
  workerPresets: PromptCatalogPreset[];
}

export interface MemoryFolder {
  id: string;
  type: "folder";
  name: string;
  defaultOpen?: boolean;
  children: MemoryNode[];
}

export type MemoryDocumentLoadState = "unloaded" | "loaded" | "unavailable";

export interface MemoryDocument {
  id: string;
  type: "document";
  name: string;
  title: string;
  path?: string;
  markdown?: string;
  loadState?: MemoryDocumentLoadState;
  error?: string;
  origin: Origin;
}

export type MemoryNode = MemoryFolder | MemoryDocument;

export interface Message {
  id: string;
  authorKind: MessageAuthorKind;
  authorLabel: string;
  source?: MessageSource;
  kind: MessageKind;
  body: string;
  createdAt: string;
  timestamp?: string;
  deliveryStatus: DeliveryStatus;
  deliveryError?: string;
  requiresRetry?: boolean;
  clientUserMessageId?: string;
  turnId?: string;
  dispatchMode?: UserDispatchMode;
  inputKind?: UserMessageInputKind;
  itemId?: string;
  inlineImages?: MessageImageAttachmentReference[];
  asyncQuestions?: AsyncChoiceQuestion[];
}

export interface MessageImageAttachmentReference {
  id: string;
  placeholder: string;
  start: number;
  end: number;
}

export const MESSAGE_IMAGE_MAX_BYTES = 24 * 1024 * 1024;

export interface MessageImageUploadResponse {
  id: string;
  mediaType: string;
  byteSize: number;
}

export interface ActivityItem {
  kind: "activity";
  id: string;
  activityType:
    | "command"
    | "fileChange"
    | "mcpTool"
    | "webSearch"
    | "reasoning"
    | "compaction"
    | "warning"
    | "error"
    | "terminal"
    | "other";
  title: string;
  body?: string;
  detail?: string;
  /** Browser-only reference to finalized output, loaded when details open. */
  detailUrl?: string;
  source?: string;
  status?: string;
  paths?: string[];
  cwd?: string;
  exitCode?: number | null;
  durationMs?: number | null;
}

export interface CommandExecutionApprovalRequest {
  kind: "item/commandExecution/requestApproval";
  threadId: string;
  turnId: string;
  itemId: string;
  startedAtMs: number;
  reason?: string | null;
  command?: string | null;
  cwd?: string | null;
  availableDecisions?: Array<CommandExecutionApprovalDecisionName>;
}

export interface FileChangeApprovalRequest {
  kind: "item/fileChange/requestApproval";
  threadId: string;
  turnId: string;
  itemId: string;
  startedAtMs: number;
  reason?: string | null;
  grantRoot?: string | null;
}

export interface PermissionsApprovalRequest {
  kind: "item/permissions/requestApproval";
  threadId: string;
  turnId: string;
  itemId: string;
  environmentId: string | null;
  startedAtMs: number;
  cwd: string;
  reason?: string | null;
  permissions: RequestPermissionProfile;
}

export interface ToolRequestUserInputOption {
  label: string;
  description: string;
}

export interface ToolRequestUserInputQuestion {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: Array<ToolRequestUserInputOption> | null;
}

export interface ToolRequestUserInputRequest {
  kind: "item/tool/requestUserInput";
  threadId: string;
  turnId: string;
  itemId: string;
  questions: Array<ToolRequestUserInputQuestion>;
  isBlocking: boolean;
  autoResolutionMs: number | null;
}

export interface McpPrimitiveStringSchema {
  type: "string";
  title?: string;
  description?: string;
  minLength?: number;
  maxLength?: number;
  format?: string;
  default?: string;
  enum?: Array<string>;
  enumTitles?: Array<string>;
}

export interface McpPrimitiveNumberSchema {
  type: "number";
  title?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  default?: number;
  enum?: Array<number>;
  enumTitles?: Array<string>;
}

export interface McpPrimitiveBooleanSchema {
  type: "boolean";
  title?: string;
  description?: string;
  default?: boolean;
}

export interface McpPrimitiveIntegerSchema {
  type: "integer";
  title?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  default?: number;
  enum?: Array<number>;
  enumTitles?: Array<string>;
}

export interface McpArrayEnumItemsSchema {
  type: "string" | "number" | "integer";
  enum: Array<string | number>;
  enumTitles?: Array<string>;
}

export interface McpArraySchema {
  type: "array";
  title?: string;
  description?: string;
  items: McpArrayEnumItemsSchema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  default?: Array<string | number>;
}

export type McpPrimitiveSchema =
  | McpPrimitiveStringSchema
  | McpPrimitiveNumberSchema
  | McpPrimitiveBooleanSchema
  | McpPrimitiveIntegerSchema
  | McpArraySchema;

export interface McpElicitationSchema {
  type: "object";
  properties: Record<string, McpPrimitiveSchema>;
  required?: Array<string>;
  $schema?: string;
}

export interface McpFormElicitationRequest {
  kind: "mcpServer/elicitation/request";
  threadId: string;
  turnId: string | null;
  serverName: string;
  mode: "form";
  message: string;
  requestedSchema: McpElicitationSchema;
  _meta?: unknown;
}

export interface McpOpenAIFormElicitationRequest {
  kind: "mcpServer/elicitation/request";
  threadId: string;
  turnId: string | null;
  serverName: string;
  mode: "openai/form";
  message: string;
  requestedSchema: unknown;
  _meta?: unknown;
}

export interface McpUrlElicitationRequest {
  kind: "mcpServer/elicitation/request";
  threadId: string;
  turnId: string | null;
  serverName: string;
  mode: "url";
  message: string;
  url: string;
  elicitationId: string;
  _meta?: unknown;
}

export type CommandExecutionApprovalDecisionName =
  | "accept"
  | "acceptForSession"
  | "acceptWithExecpolicyAmendment"
  | "applyNetworkPolicyAmendment"
  | "decline"
  | "cancel";

export type CommandExecutionApprovalDecision =
  | "accept"
  | "acceptForSession"
  | {
      acceptWithExecpolicyAmendment: {
        execpolicy_amendment: unknown;
      };
    }
  | {
      applyNetworkPolicyAmendment: {
        network_policy_amendment: Record<string, unknown>;
      };
    }
  | "decline"
  | "cancel";

export type FileChangeApprovalDecision =
  "accept" | "acceptForSession" | "decline" | "cancel";

export interface AdditionalFileSystemPermissions {
  read: Array<string> | null;
  write: Array<string> | null;
  globScanMaxDepth?: number;
  entries?: Array<Record<string, unknown>>;
}

export interface AdditionalNetworkPermissions {
  enabled: boolean | null;
}

export interface RequestPermissionProfile {
  network: AdditionalNetworkPermissions | null;
  fileSystem: AdditionalFileSystemPermissions | null;
}

export interface GrantedPermissionProfile {
  network?: AdditionalNetworkPermissions;
  fileSystem?: AdditionalFileSystemPermissions;
}

export type PermissionGrantScope = "turn" | "session";

export interface PermissionsApprovalResponse {
  permissions: GrantedPermissionProfile;
  scope: PermissionGrantScope;
  strictAutoReview?: boolean;
}

export interface ToolRequestUserInputAnswer {
  answers: Array<string>;
}

export interface ToolRequestUserInputResponse {
  answers: Record<string, ToolRequestUserInputAnswer | undefined>;
}

export type McpServerElicitationAction = "accept" | "decline" | "cancel";

export interface McpServerElicitationRequestResponse {
  action: McpServerElicitationAction;
  content: unknown | null;
  _meta: unknown | null;
}

type TimelineActionBase = {
  kind: "action";
  id: string;
  status: "pending" | "responding" | "resolved" | "failed";
  title: string;
  error?: string;
  /** Runtime-only gate while Coordinator evaluates an automatic approval. */
  automaticDecisionPending?: boolean;
};

export type TimelineActionItem =
  | (Omit<CommandExecutionApprovalRequest, "kind"> &
      TimelineActionBase & {
        actionKind: "item/commandExecution/requestApproval";
      })
  | (Omit<FileChangeApprovalRequest, "kind"> &
      TimelineActionBase & {
        actionKind: "item/fileChange/requestApproval";
      })
  | (Omit<PermissionsApprovalRequest, "kind"> &
      TimelineActionBase & {
        actionKind: "item/permissions/requestApproval";
      })
  | (Omit<ToolRequestUserInputRequest, "kind"> &
      TimelineActionBase & {
        actionKind: "item/tool/requestUserInput";
      })
  | (Omit<McpFormElicitationRequest, "kind"> &
      TimelineActionBase & {
        actionKind: "mcpServer/elicitation/request";
      })
  | (Omit<McpOpenAIFormElicitationRequest, "kind"> &
      TimelineActionBase & {
        actionKind: "mcpServer/elicitation/request";
      })
  | (Omit<McpUrlElicitationRequest, "kind"> &
      TimelineActionBase & {
        actionKind: "mcpServer/elicitation/request";
      });

export type TimelineItem = Message | ActivityItem | TimelineActionItem;

export interface ProviderTokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface ProviderTokenUsage {
  total: ProviderTokenUsageBreakdown;
  last: ProviderTokenUsageBreakdown;
  modelContextWindow: number | null;
}

export type TokenUsageFreshness = "fresh" | "last-known" | "stale";

export interface ConversationTokenUsageSample {
  threadId: string;
  turnId: string;
  tokenUsage: ProviderTokenUsage;
  receiptTime: string;
  freshness: TokenUsageFreshness;
}

export interface Conversation {
  id: string;
  kind: ConversationKind;
  title: string;
  origin: Origin;
  agentId?: string;
  participantLabels?: Array<string>;
  messages: Array<Message>;
  timelineItems?: Array<TimelineItem>;
  latestTokenUsage?: ConversationTokenUsageSample;
}

export interface TemporarySessionPermissionProfile {
  network: boolean;
  localRead: boolean;
  localWrite: boolean;
}

export interface TemporarySessionEffectivePolicy {
  sandbox: "read-only" | "workspace-write";
  sandboxPolicy: {
    type: "readOnly" | "workspaceWrite";
    networkAccess: boolean;
    writableRoots?: string[];
  };
  summary: string;
}

export type TemporarySessionStatus =
  | "Creating"
  | "Not started"
  | "Idle"
  | "Running"
  | "Action required"
  | "Interrupting"
  | "Interrupted"
  | "Error"
  | "Recovery failed"
  | "Closed";

export interface TemporarySession {
  id: string;
  title: string;
  threadId?: string;
  scratchPath: string;
  presetKind: AgentKind;
  presetId: string;
  model: string;
  effort?: string;
  permissions: TemporarySessionPermissionProfile;
  effectivePolicy?: TemporarySessionEffectivePolicy;
  createdAt: string;
  updatedAt: string;
  open: boolean;
  status: TemporarySessionStatus;
  activeTurnId?: string;
  /** Runtime-only timestamp captured when the active turn starts. */
  activeTurnStartedAt?: string;
  runtimeError?: string;
  /** Runtime-only lock while the provider is actively compacting this session. */
  pendingCompaction?: boolean;
  conversation: Conversation;
}

export interface Agent {
  id: string;
  kind: AgentKind;
  name: string;
  prompt: string;
  presetId?: string;
  model?: string;
  effort?: string;
  modelAutoCompactTokenLimit?: number;
  status: AgentStatus;
  origin: Origin;
  conversationId: string;
  parentOwnerId?: string;
  task?: string;
  workspaceAccess?: WorkerWorkspaceAccess;
  branch?: string;
  worktreePath?: string;
  threadId?: string;
  worktreeOrigin?: OwnerWorktreeOrigin;
  activeTurnId?: string;
  /** Runtime-only turn that currently accepts an append-to-next-request message. */
  appendableTurnId?: string;
  /** Runtime-only timestamp captured when the active turn starts. */
  activeTurnStartedAt?: string;
  runtimeError?: string;
  /** Runtime-only notice correlation for current Worker error attention. */
  runtimeErrorNoticeId?: string;
  /** Runtime-only lock while the provider is actively compacting this target. */
  pendingCompaction?: boolean;
  worktreeStatus?: GitCheckoutStatus;
}

export interface OwnerRequest {
  id: string;
  ownerId: string;
  workerId: string;
  summary: string;
  question: string;
  status: "queued" | "processing" | "answered" | "cancelled" | "superseded";
  origin: Origin;
}

export interface Project {
  id: string;
  name: string;
  repoPath: string;
  origin: Origin;
  badge: ProjectBadge;
  selection: Selection;
  memory: MemoryNode[];
  memoryRevision?: number;
  expandedFolderIds: string[];
  conversations: Conversation[];
  agents: Agent[];
  workers?: Worker[];
  ownerRequests: OwnerRequest[];
  developmentStage?: ProjectDevelopmentStage | null;
  defaultBranch?: string;
  defaultBranchError?: string;
  open?: boolean;
  gitCommonDir?: string;
  baseCommit?: string;
  shortCommit?: string;
  currentBranch?: string | null;
  importedAt?: string;
  trust?: "trusted";
  gitStatus?: GitCheckoutStatus;
  retainedWorktrees?: RetainedWorktree[];
}

export interface Worker {
  id: string;
  ownerId: string;
  clientCreateWorkerId: string;
  name: string;
  task: string;
  prompt: string;
  presetId: string;
  model: string;
  effort?: string;
  modelAutoCompactTokenLimit?: number;
  threadId: string;
  workspaceAccess: WorkerWorkspaceAccess;
  status: AgentStatus;
  createdAt: string;
  artifacts?: ArtifactDocumentMetadata[];
  developerContext?: PersistedDeveloperContextV1;
}

export interface AppState {
  projects: Project[];
  activeProjectId: string;
  nextId: number;
}

export interface RuntimeState {
  status: "starting" | "ready" | "error" | "auth-required" | "recovery-failed";
  message: string;
  detail?: string;
  modelCatalog?: ModelCatalogState;
  repair?: { kind: "worker-initial-message-conflict"; messageCount: number };
}

export interface SystemSettingsSnapshot {
  account: SystemSettingsAccountSection;
  models: ModelCatalogState;
  skills: SystemSettingsSkillsSection;
  mcpServers: SystemSettingsMcpSection;
  effectiveConfig: SystemSettingsConfigSection;
  approvalRules?: ApprovalRulesSnapshot;
  automaticCommandApproval: AutomaticCommandApprovalSettings;
}

export interface BrowserState {
  revision: number;
  homeDirectory?: string;
  runtime: RuntimeState;
  projects: Project[];
  activeProjectId: string;
  temporarySessions?: TemporarySession[];
}
