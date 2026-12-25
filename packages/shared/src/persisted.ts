import type {
  AgentKind,
  OwnerWorktreeOrigin,
  Selection,
  TemporarySessionPermissionProfile,
  TemporarySessionEffectivePolicy,
  WorkerWorkspaceAccess,
  UserDispatchMode,
  UserMessageInputKind,
  MessageSource,
  MessageImageAttachmentReference,
  ProjectDevelopmentStage,
} from "./domain";
import type {
  ArtifactDocumentMetadata,
  ArtifactArchiveMetadata,
} from "./artifacts";
import type { ProtocolSessionRefV1 } from "@ownerflow/agent-protocol";

/** Missing runtimeKind is a legacy App Server session. */
export type PersistedAgentRuntimeKindV1 = "app-server" | "protocol";

export type PersistedUserMessageTargetKindV1 = "agent" | "temporary-session";

export type PersistedMessageSenderV1 = MessageSource;

export interface PersistedQueuedMessageV1 {
  version: 1;
  clientUserMessageId: string;
  targetKind: PersistedUserMessageTargetKindV1;
  targetId: string;
  projectId?: string;
  conversationId: string;
  threadId?: string;
  body: string;
  inlineImages?: MessageImageAttachmentReference[];
  inputKind?: UserMessageInputKind;
  sender?: PersistedMessageSenderV1;
  dispatchMode: "queue";
  requestedDispatchMode?: UserDispatchMode;
  artifactReferences?: string[];
  createdAt: string;
  acceptedAt?: string;
  requiresRetry?: boolean;
  error?: string;
  outcomeUnknown?: boolean;
  acceptedTurnId?: string;
  latestAttemptId?: string;
}

export interface PersistedUserMessageAttemptMemberV1 extends Pick<
  PersistedQueuedMessageV1,
  | "clientUserMessageId"
  | "body"
  | "inlineImages"
  | "inputKind"
  | "sender"
  | "dispatchMode"
  | "requestedDispatchMode"
  | "artifactReferences"
  | "createdAt"
> {}

export interface PersistedUserMessageAttemptV1 {
  version: 1;
  wireRequestId: string;
  targetKind: PersistedUserMessageTargetKindV1;
  targetId: string;
  projectId?: string;
  conversationId: string;
  threadId?: string;
  inputText: string;
  additionalContext?: Record<string, { kind: "application"; value: string }>;
  members: PersistedUserMessageAttemptMemberV1[];
  createdAt: string;
}

export interface PersistedUserMessageOutcomeV1 {
  version: 1;
  clientUserMessageId: string;
  targetKind: PersistedUserMessageTargetKindV1;
  targetId: string;
  projectId?: string;
  body: string;
  inlineImages?: MessageImageAttachmentReference[];
  inputKind?: UserMessageInputKind;
  sender?: PersistedMessageSenderV1;
  dispatchMode: UserDispatchMode;
  requestedDispatchMode?: UserDispatchMode;
  artifactReferences?: string[];
  outcome: "accepted";
  turnId?: string;
  createdAt: string;
  acceptedAt?: string;
  latestAttemptId?: string;
}

export interface PersistedTemporarySessionV1 {
  id: string;
  clientCreateTemporarySessionId: string;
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
  open?: boolean;
  developerInstructions: string;
  resolvedProfilePrompt?: string;
}

export interface PersistedDeveloperContextV1 {
  developerInstructions: string;
  provenance: "thread-start" | "legacy-resume";
}

export interface PersistedRetainedWorktreeV1 {
  worktreePath: string;
  branch: string;
  repoRoot: string;
  gitCommonDir: string;
  removed?: boolean;
}

export interface PersistedCompactionMarkerV1 {
  clientCompactionId: string;
  itemId: string;
  providerItemId?: string;
  ownerId: string;
  threadId: string;
  createdAt: string;
  completed?: true;
}

export interface PersistedOwnerContextLifecycleV1 {
  cycle: number;
  snapshot?: {
    frozenAt: string;
    values: string[];
    clientUserMessageId?: string;
  };
}

export type OwnerDeleteWorktreeMode = "keep" | "remove";

export interface PersistedOwnerDeletionV1 {
  clientDeleteOwnerId: string;
  projectId: string;
  ownerId: string;
  worktreeMode: OwnerDeleteWorktreeMode;
  confirmRemoval: boolean;
  confirmDiscardChanges: boolean;
  worktree: PersistedRetainedWorktreeV1;
  worktreeRemoved: boolean;
  status: "completed" | "cleanup-failed";
  error?: string;
}

export interface PersistedOwnerV1 {
  id: string;
  clientCreateOwnerId: string;
  name: string;
  prompt: string;
  presetId?: string;
  model?: string;
  effort?: string;
  modelAutoCompactTokenLimit?: number;
  modelChangeId?: string;
  branch: string;
  worktreePath: string;
  threadId: string;
  runtimeKind?: PersistedAgentRuntimeKindV1;
  protocolRef?: ProtocolSessionRefV1;
  worktreeOrigin?: OwnerWorktreeOrigin;
  sourceBaselineHead?: string | null;
  recoveryError?: string;
  developerContext?: PersistedDeveloperContextV1;
  contextLifecycle?: PersistedOwnerContextLifecycleV1;
}

export interface PersistedWorkerV1 {
  id: string;
  clientCreateWorkerId: string;
  ownerId: string;
  name: string;
  message?: string;
  customPresetName?: string;
  task: string;
  prompt: string;
  presetId: string;
  sourcePresetRecordId?: string;
  model: string;
  effort?: string;
  modelContextWindow?: number;
  modelAutoCompactTokenLimit?: number;
  threadId: string;
  runtimeKind?: PersistedAgentRuntimeKindV1;
  protocolRef?: ProtocolSessionRefV1;
  workspaceAccess: WorkerWorkspaceAccess;
  createdAt: string;
  artifacts?: ArtifactDocumentMetadata[];
  developerContext?: PersistedDeveloperContextV1;
}

export interface PersistedProjectV1 {
  id: string;
  name: string;
  repoRoot: string;
  gitCommonDir: string;
  open?: boolean;
  baseCommit?: string;
  importedAt: string;
  trust: "trusted";
  selection?: Selection;
  owners: Array<PersistedOwnerV1>;
  developmentStage?: ProjectDevelopmentStage | null;
  defaultBranch?: string;
  workers?: Array<PersistedWorkerV1>;
  retainedWorktrees?: Array<PersistedRetainedWorktreeV1>;
  compactionMarkers?: Array<PersistedCompactionMarkerV1>;
  artifactArchives?: Array<ArtifactArchiveMetadata>;
}

export interface PersistedStateV1 {
  version: 1;
  activeProjectId?: string;
  projects: Array<PersistedProjectV1>;
  ownerDeletions?: Array<PersistedOwnerDeletionV1>;
  temporarySessions?: Array<PersistedTemporarySessionV1>;
  queuedMessages?: Array<PersistedQueuedMessageV1>;
  userMessageAttempts?: Array<PersistedUserMessageAttemptV1>;
  userMessageOutcomes?: Array<PersistedUserMessageOutcomeV1>;
}
