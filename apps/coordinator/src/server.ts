import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { validateProtocolCompactionTokenLimit } from "@ownerflow/agent-protocol";
import {
  findActivityDetail,
  projectConversationTimelinePage,
  serializeActivityDetails,
} from "./activityDetails";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { TLSSocket } from "node:tls";
import { WebSocket, WebSocketServer } from "ws";
import type {
  ActionResponseRequest,
  ActionResponseResult,
  ApiErrorResponse,
  ConversationTimelinePage,
  CompactOwnerRequest,
  CompactOwnerResponse,
  CoordinatorEvent,
  CloseProjectRequest,
  CloseProjectResponse,
  CloseWorkerRequest,
  CloseWorkerResponse,
  CloseTemporarySessionRequest,
  CloseTemporarySessionResponse,
  CreateOwnerRequest,
  CreateOwnerResponse,
  CreateTemporarySessionRequest,
  CreateTemporarySessionResponse,
  DeleteOwnerRequest,
  DeleteOwnerResponse,
  OwnerDeletionWorktreeStatusResponse,
  OwnerCheckoutChangesResponse,
  ImportProjectRequest,
  ImportProjectResponse,
  InterruptOwnerResponse,
  InterruptTemporarySessionResponse,
  ProjectMemoryDocumentResponse,
  ProjectDevelopmentStage,
  ProjectGitBranchesResponse,
  ProjectWorktreesResponse,
  RemoveProjectWorktreeRequest,
  RemoveProjectWorktreeResponse,
  UpdateProjectDefaultBranchRequest,
  UpdateProjectDefaultBranchResponse,
  OwnerDiffPreviewResponse,
  MergeOwnerToDefaultBranchRequest,
  MergeOwnerToDefaultBranchResponse,
  SyncSourceToOwnerResponse,
  UpdateProjectDevelopmentStageRequest,
  UpdateProjectDevelopmentStageResponse,
  ProjectResourceContentRequest,
  RepositoryInspectionRequest,
  RepositoryInspectionResponse,
  RemoveQueuedMessageResponse,
  RevertOwnerConversationRequest,
  RevertOwnerConversationResponse,
  RetryQueuedMessageResponse,
  SendMessageRequest,
  SendMessageResponse,
  SteerQueuedMessagesRequest,
  SteerQueuedMessagesResponse,
  SendTemporarySessionMessageRequest,
  SendTemporarySessionMessageResponse,
  MessageImageUploadResponse,
  MessageImageAttachmentReference,
  ResumeTemporarySessionRequest,
  ResumeTemporarySessionResponse,
  TemporarySessionPermissionProfile,
  StateEnvelope,
  SystemSettingsEnvelope,
  UpdateApprovalRulesRequest,
  UpdateApprovalRulesResponse,
  UpdateAutomaticCommandApprovalRequest,
  ContextHistoryResponse,
  ContextSnapshotResponse,
  DiagnosticsResponse,
  WorkerApprovalRenderDiagnostic,
  UpdateOwnerModelRequest,
  UpdateOwnerModelResponse,
  WorkerPresetCatalogEnvelope,
  WorkerPresetCreateRequest,
  WorkerPresetDraftConfirmRequest,
  WorkerPresetDeleteRequest,
  WorkerPresetFields,
  WorkerPresetMutationResponse,
  WorkerPreset,
  WorkerPresetRecord,
  WorkerPresetResetRequest,
  WorkerPresetUpdateRequest,
  ArtifactListResponse,
  ArtifactReadResponse,
  OwnerTodoOperationResult,
  UpdateOwnerTodoRequest,
  CreateTerminalResponse,
  TerminalClientMessage,
  TerminalSessionId,
} from "@ownerflow/shared";
import {
  isProjectDevelopmentStage,
  MESSAGE_IMAGE_MAX_BYTES,
  OWNER_TODO_STATUSES,
  selectTimelinePage,
  TimelinePageAnchorNotFoundError,
} from "@ownerflow/shared";
import {
  ArtifactNotFoundError,
  ArtifactProjectNotFoundError,
  ContextTargetNotFoundError,
  Coordinator,
  McpUnauthorizedError,
  ProjectResourceProjectNotFoundError,
  type CoordinatorOptions,
} from "./coordinator";
import { displayArtifactListEntry } from "./artifacts/service";
import { ProjectResourceError } from "./project/resources";
import { MessageImageStoreError } from "./messaging/attachments";
import { GitError } from "./git/repository";
import {
  AppServerRequestError,
  formatAppServerError,
} from "./app-server/client";
import { MemoryDocumentUnavailableError } from "./memory/store";
import {
  DiagnosticsReadError,
  type DiagnosticsQuery,
} from "./diagnostics/logger";
import { PromptCatalogConflictError } from "./promptCatalog";
import { ApprovalRulesValidationError } from "./approval/rules";
import {
  WorkerPresetCatalogConflictError,
  WorkerPresetNotFoundError,
  WorkerPresetValidationError,
} from "./worker/presetCatalog";
import { TerminalSessionNotFoundError } from "./terminal/sessionManager";

export interface CoordinatorServerOptions extends CoordinatorOptions {
  host?: string;
  port?: number;
}

export interface CoordinatorServerHandle {
  runtime: Coordinator;
  server: Server;
  url: string;
  close: () => Promise<void>;
}

async function startForProjectRepositoryAccess(
  runtime: Coordinator,
): Promise<void> {
  await runtime.start();
  const runtimeState = runtime.snapshot().runtime;
  if (runtimeState.status === "recovery-failed") {
    throw new Error(runtimeState.message);
  }
}

interface SseClient {
  id: string;
  response: ServerResponse;
}

class RequestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RequestValidationError";
  }
}

class RequestBodyTooLargeError extends Error {
  constructor() {
    super("Message image exceeds the 24 MiB limit");
    this.name = "RequestBodyTooLargeError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function requireNonEmptyString(
  record: Record<string, unknown>,
  field: string,
): string {
  const value = record[field];
  if (typeof value !== "string" || !value.trim()) {
    throw new RequestValidationError(field + " must be a non-empty string");
  }

  return value;
}

function parseOptionalPositiveInteger(
  record: Record<string, unknown>,
  field: string,
): number | undefined {
  const value = record[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new RequestValidationError(field + " must be a positive integer");
  }
  return value;
}

function parseOptionalCompactionTokenLimit(
  record: Record<string, unknown>,
): number | undefined {
  const value = parseOptionalPositiveInteger(
    record,
    "modelAutoCompactTokenLimit",
  );
  try {
    return validateProtocolCompactionTokenLimit(value);
  } catch (error) {
    throw new RequestValidationError(
      error instanceof Error
        ? error.message
        : "Invalid modelAutoCompactTokenLimit",
    );
  }
}

function parsePositiveSafeInteger(value: string, field: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new RequestValidationError(field + " must be a positive integer");
  }
  return parsed;
}

function parseUpdateOwnerTodoRequest(value: unknown): UpdateOwnerTodoRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  if (Object.keys(value).some((key) => key !== "title" && key !== "status")) {
    throw new RequestValidationError("Only title and status can be updated");
  }
  const request: UpdateOwnerTodoRequest = {};
  if ("title" in value) {
    if (typeof value.title !== "string") {
      throw new RequestValidationError("title must be a string");
    }
    request.title = value.title;
  }
  if ("status" in value) {
    if (
      typeof value.status !== "string" ||
      !(OWNER_TODO_STATUSES as readonly string[]).includes(value.status)
    ) {
      throw new RequestValidationError("status is not supported");
    }
    request.status = value.status as UpdateOwnerTodoRequest["status"];
  }
  if (Object.keys(value).length === 0) {
    throw new RequestValidationError("Provide title or status to update");
  }
  return request;
}

function parseContextRefresh(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (key !== "refresh") {
      throw new RequestValidationError("Unknown context query parameter");
    }
  }
  const refresh = url.searchParams.get("refresh");
  if (refresh === null) {
    return false;
  }
  if (refresh !== "true") {
    throw new RequestValidationError("refresh must be true");
  }
  return true;
}

function parseNoQuery(url: URL): void {
  if (Array.from(url.searchParams.keys()).length > 0) {
    throw new RequestValidationError("Query parameters are not supported");
  }
}

function parseOwnerTodoProjectId(url: URL): string | undefined {
  for (const key of url.searchParams.keys()) {
    if (key !== "projectId" || url.searchParams.getAll(key).length !== 1) {
      throw new RequestValidationError("Invalid Owner To-do query parameter");
    }
  }
  const projectId = url.searchParams.get("projectId");
  if (projectId === null) return undefined;
  if (!projectId.trim()) {
    throw new RequestValidationError("projectId must be non-empty");
  }
  return projectId;
}

interface ConversationTimelineQuery {
  conversationId: string;
  projectId?: string;
  sessionId?: string;
  page: number;
  beforeItemId?: string;
  afterItemId?: string;
}

function parseConversationTimelineQuery(url: URL): ConversationTimelineQuery {
  const allowed = new Set([
    "conversationId",
    "projectId",
    "sessionId",
    "page",
    "beforeItemId",
    "afterItemId",
  ]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key)) {
      throw new RequestValidationError(
        "Unknown conversation timeline query parameter",
      );
    }
  }

  const conversationId = url.searchParams.get("conversationId")?.trim();
  const projectId = url.searchParams.get("projectId")?.trim() || undefined;
  const sessionId = url.searchParams.get("sessionId")?.trim() || undefined;
  if (!conversationId || Boolean(projectId) === Boolean(sessionId)) {
    throw new RequestValidationError(
      "Provide a conversation and exactly one project or session",
    );
  }

  const rawPage = url.searchParams.get("page") ?? "0";
  if (!/^\d+$/.test(rawPage)) {
    throw new RequestValidationError("page must be a non-negative integer");
  }
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page)) {
    throw new RequestValidationError("page must be a non-negative integer");
  }

  const beforeItemId =
    url.searchParams.get("beforeItemId")?.trim() || undefined;
  const afterItemId = url.searchParams.get("afterItemId")?.trim() || undefined;
  if (beforeItemId && afterItemId) {
    throw new RequestValidationError(
      "Provide at most one conversation timeline anchor",
    );
  }

  return {
    conversationId,
    ...(projectId ? { projectId } : {}),
    ...(sessionId ? { sessionId } : {}),
    page,
    ...(beforeItemId ? { beforeItemId } : {}),
    ...(afterItemId ? { afterItemId } : {}),
  };
}

function parseEmptyObjectRequest(value: unknown): void {
  if (!isRecord(value) || Object.keys(value).length > 0) {
    throw new RequestValidationError("Request body must be an empty object");
  }
}

function parseSteerQueuedMessagesRequest(
  value: unknown,
): SteerQueuedMessagesRequest {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "projectId" && key !== "author")
  ) {
    throw new RequestValidationError("Invalid queued-message steer request");
  }
  if (value.projectId === undefined) {
    if (value.author === undefined) {
      return {};
    }
  } else if (typeof value.projectId !== "string" || !value.projectId.trim()) {
    throw new RequestValidationError("projectId must be a non-empty string");
  }
  const author = value.author;
  if (author === undefined) {
    return { projectId: value.projectId as string };
  }
  if (!isRecord(author)) {
    throw new RequestValidationError("author must be an object");
  }
  if (author.kind === "user" || author.kind === "owner") {
    if (Object.keys(author).length !== 1) {
      throw new RequestValidationError("Invalid queued-message author");
    }
    return {
      ...(typeof value.projectId === "string"
        ? { projectId: value.projectId }
        : {}),
      author: author.kind === "user" ? { kind: "user" } : { kind: "owner" },
    };
  }
  if (
    author.kind === "worker" &&
    Object.keys(author).every((key) => key === "kind" || key === "workerId") &&
    typeof author.workerId === "string" &&
    author.workerId.trim()
  ) {
    return {
      ...(typeof value.projectId === "string"
        ? { projectId: value.projectId }
        : {}),
      author: { kind: "worker", workerId: author.workerId },
    };
  }
  throw new RequestValidationError("Invalid queued-message author");
}

function parseQueueActionProjectId(value: unknown): string {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  return requireNonEmptyString(value, "projectId");
}

function parseApprovalRulesRequest(value: unknown): UpdateApprovalRulesRequest {
  if (!isRecord(value) || !Array.isArray(value.rules)) {
    throw new RequestValidationError("rules must be an array");
  }
  return { rules: value.rules as UpdateApprovalRulesRequest["rules"] };
}

function parseAutomaticCommandApprovalRequest(
  value: unknown,
): UpdateAutomaticCommandApprovalRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  if (
    value.autoApproveMcpFormConfirmations !== undefined &&
    typeof value.autoApproveMcpFormConfirmations !== "boolean"
  ) {
    throw new RequestValidationError(
      "autoApproveMcpFormConfirmations must be a boolean",
    );
  }
  const autoApproveMcpFormConfirmations =
    value.autoApproveMcpFormConfirmations === true;
  if (value.mode === "off" || value.mode === "until-disabled") {
    if (
      Object.keys(value).some(
        (key) => key !== "mode" && key !== "autoApproveMcpFormConfirmations",
      )
    ) {
      throw new RequestValidationError("Unknown command approval mode field");
    }
    return { mode: value.mode, autoApproveMcpFormConfirmations };
  }
  if (value.mode === "timed") {
    if (
      Object.keys(value).some(
        (key) =>
          key !== "mode" &&
          key !== "hours" &&
          key !== "autoApproveMcpFormConfirmations",
      ) ||
      typeof value.hours !== "number" ||
      !Number.isFinite(value.hours) ||
      value.hours <= 0
    ) {
      throw new RequestValidationError(
        "hours must be a positive finite number",
      );
    }
    return {
      mode: "timed",
      hours: value.hours,
      autoApproveMcpFormConfirmations,
    };
  }
  throw new RequestValidationError("Unsupported command approval mode");
}

function parseProjectDevelopmentStageRequest(
  value: unknown,
): UpdateProjectDevelopmentStageRequest {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "developmentStage")
  ) {
    throw new RequestValidationError(
      "Request body must contain developmentStage",
    );
  }
  const developmentStage = value.developmentStage;
  if (
    developmentStage !== null &&
    !isProjectDevelopmentStage(developmentStage)
  ) {
    throw new RequestValidationError(
      "developmentStage must be mvp, mmp, mlp, or null",
    );
  }
  return {
    developmentStage: developmentStage as ProjectDevelopmentStage | null,
  };
}

function parseProjectDefaultBranchRequest(
  value: unknown,
): UpdateProjectDefaultBranchRequest {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "defaultBranch")
  ) {
    throw new RequestValidationError("Request body must contain defaultBranch");
  }
  return { defaultBranch: requireNonEmptyString(value, "defaultBranch") };
}

function parseRemoveProjectWorktreeRequest(
  value: unknown,
): RemoveProjectWorktreeRequest {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) =>
        key !== "worktreePath" &&
        key !== "confirmRemoval" &&
        key !== "confirmDiscardChanges",
    ) ||
    value.confirmRemoval !== true ||
    (value.confirmDiscardChanges !== undefined &&
      typeof value.confirmDiscardChanges !== "boolean")
  ) {
    throw new RequestValidationError(
      "Worktree removal requires a path and explicit confirmation",
    );
  }
  return {
    worktreePath: requireNonEmptyString(value, "worktreePath"),
    confirmRemoval: true,
    ...(value.confirmDiscardChanges === true
      ? { confirmDiscardChanges: true }
      : {}),
  };
}

function parseOwnerMergeRequest(
  value: unknown,
): MergeOwnerToDefaultBranchRequest {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) =>
        key !== "reviewId" &&
        key !== "targetBranch" &&
        key !== "reviewedTargetHead" &&
        key !== "reviewedOwnerHead",
    )
  ) {
    throw new RequestValidationError(
      "Request body contains invalid merge fields",
    );
  }
  return {
    reviewId: requireNonEmptyString(value, "reviewId"),
    targetBranch: requireNonEmptyString(value, "targetBranch"),
    reviewedTargetHead: requireNonEmptyString(value, "reviewedTargetHead"),
    reviewedOwnerHead: requireNonEmptyString(value, "reviewedOwnerHead"),
  };
}

function parseSyncSourceToOwnerRequest(value: unknown): void {
  parseEmptyObjectRequest(value);
}

function parseArtifactListQuery(url: URL): {
  ownerId?: string;
  workerName?: string;
  archived: boolean;
} {
  for (const key of url.searchParams.keys()) {
    if (
      (key !== "ownerId" && key !== "workerName" && key !== "archived") ||
      url.searchParams.getAll(key).length !== 1
    ) {
      throw new RequestValidationError("Invalid artifact query parameter");
    }
  }
  const workerName = url.searchParams.get("workerName");
  const ownerId = url.searchParams.get("ownerId");
  if (ownerId !== null && !ownerId.trim()) {
    throw new RequestValidationError("ownerId must be non-empty");
  }
  if (workerName !== null && !workerName.trim()) {
    throw new RequestValidationError("workerName must be non-empty");
  }
  const archivedValue = url.searchParams.get("archived");
  if (
    archivedValue !== null &&
    archivedValue !== "true" &&
    archivedValue !== "false"
  ) {
    throw new RequestValidationError("archived must be true or false");
  }
  return {
    ...(ownerId === null ? {} : { ownerId }),
    ...(workerName === null ? {} : { workerName }),
    archived: archivedValue === "true",
  };
}

function parseArtifactReadQuery(url: URL): {
  ownerId: string;
  reference: string;
} {
  if (
    Array.from(url.searchParams.keys()).some(
      (key) =>
        (key !== "reference" && key !== "ownerId") ||
        url.searchParams.getAll(key).length !== 1,
    )
  ) {
    throw new RequestValidationError("Invalid artifact read query parameter");
  }
  const query = Object.fromEntries(url.searchParams.entries());
  return {
    ownerId: requireNonEmptyString(query, "ownerId"),
    reference: requireNonEmptyString(query, "reference"),
  };
}

function parseProjectResourceListingQuery(url: URL): string {
  for (const key of url.searchParams.keys()) {
    if (key !== "path" || url.searchParams.getAll(key).length !== 1) {
      throw new RequestValidationError("Invalid project resource query");
    }
  }
  const path = url.searchParams.get("path");
  if (path === null) {
    throw new RequestValidationError("path must be provided");
  }
  return path;
}

function parseProjectResourceContentQuery(
  url: URL,
): ProjectResourceContentRequest {
  for (const key of url.searchParams.keys()) {
    if (
      (key !== "path" && key !== "confirmedSizeBytes") ||
      url.searchParams.getAll(key).length !== 1
    ) {
      throw new RequestValidationError("Invalid project resource query");
    }
  }
  const path = url.searchParams.get("path");
  if (path === null) {
    throw new RequestValidationError("path must be provided");
  }
  const rawConfirmedSizeBytes = url.searchParams.get("confirmedSizeBytes");
  if (rawConfirmedSizeBytes === null) {
    return { path };
  }
  const confirmedSizeBytes = Number(rawConfirmedSizeBytes);
  if (
    !/^\d+$/.test(rawConfirmedSizeBytes) ||
    !Number.isSafeInteger(confirmedSizeBytes)
  ) {
    throw new RequestValidationError(
      "confirmedSizeBytes must be a non-negative safe integer",
    );
  }
  return { path, confirmedSizeBytes };
}

function parseDiagnosticsQuery(url: URL): DiagnosticsQuery {
  const allowed = new Set([
    "limit",
    "projectId",
    "ownerId",
    "sessionId",
    "threadId",
  ]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) {
      throw new RequestValidationError("Invalid diagnostics query parameter");
    }
  }
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 100 : Number(rawLimit);
  if (!/^\d+$/.test(rawLimit ?? "100") || limit < 1 || limit > 200) {
    throw new RequestValidationError("limit must be an integer from 1 to 200");
  }
  const query: DiagnosticsQuery = { limit };
  for (const key of [
    "projectId",
    "ownerId",
    "sessionId",
    "threadId",
  ] as const) {
    const value = url.searchParams.get(key);
    if (value !== null) {
      if (!value.trim() || value.length > 256) {
        throw new RequestValidationError(key + " must be a non-empty value");
      }
      query[key] = value;
    }
  }
  return query;
}

function parseWorkerApprovalRenderDiagnostic(
  value: unknown,
): WorkerApprovalRenderDiagnostic {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  const agentStatus = value.agentStatus;
  const actionStatus = value.actionStatus;
  if (
    ![
      "Active",
      "Idle",
      "Waiting for Owner",
      "Interrupted",
      "Running",
      "Action required",
      "Interrupting",
      "Error",
      "Recovery failed",
      "Closing",
      "Completed",
      "Needs Owner",
      "Blocked",
    ].includes(String(agentStatus))
  ) {
    throw new RequestValidationError("agentStatus is invalid");
  }
  if (
    actionStatus !== undefined &&
    !["pending", "responding", "resolved", "failed"].includes(
      String(actionStatus),
    )
  ) {
    throw new RequestValidationError("actionStatus is invalid");
  }
  if (
    typeof value.overlay !== "boolean" ||
    typeof value.visible !== "boolean"
  ) {
    throw new RequestValidationError("overlay and visible must be booleans");
  }
  if (
    typeof value.acceptButtonCount !== "number" ||
    !Number.isInteger(value.acceptButtonCount) ||
    value.acceptButtonCount < 0 ||
    value.acceptButtonCount > 10
  ) {
    throw new RequestValidationError("acceptButtonCount must be from 0 to 10");
  }
  const activeTurnId =
    typeof value.activeTurnId === "string" ? value.activeTurnId : undefined;
  const actionId =
    typeof value.actionId === "string" ? value.actionId : undefined;
  for (const [field, fieldValue] of [
    ["activeTurnId", activeTurnId],
    ["actionId", actionId],
  ] as const) {
    if (
      fieldValue !== undefined &&
      (typeof fieldValue !== "string" ||
        !fieldValue.trim() ||
        fieldValue.length > 256)
    ) {
      throw new RequestValidationError(field + " must be a non-empty value");
    }
  }
  return {
    projectId: requireNonEmptyString(value, "projectId"),
    agentId: requireNonEmptyString(value, "agentId"),
    conversationId: requireNonEmptyString(value, "conversationId"),
    agentStatus: agentStatus as WorkerApprovalRenderDiagnostic["agentStatus"],
    overlay: value.overlay,
    visible: value.visible,
    acceptButtonCount: value.acceptButtonCount,
    ...(activeTurnId === undefined ? {} : { activeTurnId }),
    ...(actionId === undefined ? {} : { actionId }),
    ...(actionStatus === undefined
      ? {}
      : {
          actionStatus:
            actionStatus as WorkerApprovalRenderDiagnostic["actionStatus"],
        }),
  };
}

function parseCreateOwnerRequest(value: unknown): CreateOwnerRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }

  const presetId = value.presetId;
  if (presetId !== undefined && (typeof presetId !== "string" || !presetId)) {
    throw new RequestValidationError("presetId must be a non-empty string");
  }
  const effort = value.effort;
  if (effort !== undefined && (typeof effort !== "string" || !effort.trim())) {
    throw new RequestValidationError("effort must be a non-empty string");
  }
  const modelAutoCompactTokenLimit = parseOptionalCompactionTokenLimit(value);
  const worktree = value.worktree;
  if (!isRecord(worktree)) {
    throw new RequestValidationError("worktree must be an object");
  }
  const worktreeChoice =
    worktree.kind === "new"
      ? { kind: "new" as const }
      : worktree.kind === "retained"
        ? {
            kind: "retained" as const,
            worktreePath: requireNonEmptyString(worktree, "worktreePath"),
          }
        : worktree.kind === "source"
          ? { kind: "source" as const }
          : undefined;
  if (!worktreeChoice) {
    throw new RequestValidationError(
      'worktree.kind must be "new", "retained", or "source"',
    );
  }

  return {
    clientCreateOwnerId: requireNonEmptyString(value, "clientCreateOwnerId"),
    model: requireNonEmptyString(value, "model"),
    ...(effort === undefined ? {} : { effort }),
    ...(modelAutoCompactTokenLimit === undefined
      ? {}
      : { modelAutoCompactTokenLimit }),
    ...(presetId === undefined ? {} : { presetId }),
    name: requireNonEmptyString(value, "name"),
    prompt: requireNonEmptyString(value, "prompt"),
    worktree: worktreeChoice,
  };
}

function parseWorkerPresetFields(value: unknown): WorkerPresetFields {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  const workspaceAccess = value.workspaceAccess;
  if (
    workspaceAccess !== "read-only" &&
    workspaceAccess !== "workspace-write"
  ) {
    throw new RequestValidationError(
      "workspaceAccess must be read-only or workspace-write",
    );
  }
  const modelContextWindow = parseOptionalPositiveInteger(
    value,
    "modelContextWindow",
  );
  const modelAutoCompactTokenLimit = parseOptionalCompactionTokenLimit(value);
  const ownerDescription = value.ownerDescription;
  if (
    ownerDescription !== undefined &&
    (typeof ownerDescription !== "string" ||
      Array.from(ownerDescription.trim()).length > 600)
  ) {
    throw new RequestValidationError(
      "ownerDescription must be at most 600 characters",
    );
  }
  return {
    name: requireNonEmptyString(value, "name"),
    model: requireNonEmptyString(value, "model"),
    effort: requireNonEmptyString(value, "effort"),
    prompt: requireNonEmptyString(value, "prompt"),
    ...(ownerDescription === undefined
      ? {}
      : { ownerDescription: ownerDescription.trim() }),
    workspaceAccess,
    ...(modelContextWindow === undefined ? {} : { modelContextWindow }),
    ...(modelAutoCompactTokenLimit === undefined
      ? {}
      : { modelAutoCompactTokenLimit }),
  };
}

function parseWorkerPresetCreateRequest(
  value: unknown,
): WorkerPresetCreateRequest {
  return parseWorkerPresetFields(value);
}

function parseWorkerPresetUpdateRequest(
  value: unknown,
): WorkerPresetUpdateRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  return {
    ...parseWorkerPresetFields(value),
    expectedUpdatedAt: requireNonEmptyString(value, "expectedUpdatedAt"),
  };
}

function parseWorkerPresetDeleteRequest(
  value: unknown,
): WorkerPresetDeleteRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  return {
    expectedUpdatedAt: requireNonEmptyString(value, "expectedUpdatedAt"),
  };
}

function parseWorkerPresetResetRequest(
  value: unknown,
): WorkerPresetResetRequest {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  if (value.expectedUpdatedAt === undefined) {
    return {};
  }
  return {
    expectedUpdatedAt: requireNonEmptyString(value, "expectedUpdatedAt"),
  };
}

function parseWorkerPresetDraftConfirmRequest(
  value: unknown,
): WorkerPresetDraftConfirmRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  return {
    expectedUpdatedAt: requireNonEmptyString(value, "expectedUpdatedAt"),
  };
}

function publicWorkerPreset(preset: WorkerPreset): WorkerPresetRecord {
  const publicRecord: Partial<WorkerPreset> = { ...preset };
  delete publicRecord.recordId;
  return publicRecord as WorkerPresetRecord;
}

function parseUpdateOwnerModelRequest(value: unknown): UpdateOwnerModelRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }

  return {
    clientSetOwnerModelId: requireNonEmptyString(
      value,
      "clientSetOwnerModelId",
    ),
    model: requireNonEmptyString(value, "model"),
    ...(value.effort === undefined
      ? {}
      : { effort: requireNonEmptyString(value, "effort") }),
  };
}

function parseSendMessageRequest(value: unknown): SendMessageRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }

  const dispatchMode = value.dispatchMode;
  if (
    dispatchMode !== undefined &&
    dispatchMode !== "queue" &&
    dispatchMode !== "steer"
  ) {
    throw new RequestValidationError("dispatchMode must be queue or steer");
  }
  const appendToTurnId =
    value.appendToTurnId === undefined
      ? undefined
      : requireNonEmptyString(value, "appendToTurnId");
  const inputKind = value.inputKind;
  if (inputKind !== undefined && inputKind !== "codex-async-question-reply") {
    throw new RequestValidationError(
      "inputKind must be codex-async-question-reply",
    );
  }

  const body = requireNonEmptyString(value, "body");
  const inlineImages = parseMessageImageReferences(value.inlineImages, body);
  return {
    clientUserMessageId: requireNonEmptyString(value, "clientUserMessageId"),
    body,
    ...(inlineImages ? { inlineImages } : {}),
    ...(inputKind === undefined ? {} : { inputKind }),
    ...(dispatchMode === undefined ? {} : { dispatchMode }),
    ...(appendToTurnId === undefined ? {} : { appendToTurnId }),
  };
}

function parseMessageImageReferences(
  value: unknown,
  body: string,
): MessageImageAttachmentReference[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new RequestValidationError("inlineImages must be an array");
  }
  const ids = new Set<string>();
  let cursor = 0;
  return value.map((entry) => {
    if (!isRecord(entry)) {
      throw new RequestValidationError("inlineImages entries must be objects");
    }
    const { id, placeholder, start, end } = entry;
    if (
      typeof id !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
      ids.has(id) ||
      typeof placeholder !== "string" ||
      !placeholder ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      (start as number) < cursor ||
      (end as number) <= (start as number) ||
      (end as number) > body.length ||
      body.slice(start as number, end as number) !== placeholder
    ) {
      throw new RequestValidationError(
        "inlineImages must match distinct image markers in the message body",
      );
    }
    ids.add(id);
    cursor = end as number;
    return { id, placeholder, start: start as number, end: end as number };
  });
}

function parseRevertOwnerConversationRequest(
  value: unknown,
): RevertOwnerConversationRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  return {
    conversationId: requireNonEmptyString(value, "conversationId"),
    threadId: requireNonEmptyString(value, "threadId"),
    clientUserMessageId: requireNonEmptyString(value, "clientUserMessageId"),
  };
}

function parseDeleteOwnerRequest(value: unknown): DeleteOwnerRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }

  const worktreeMode = value.worktreeMode;
  if (worktreeMode !== "keep" && worktreeMode !== "remove") {
    throw new RequestValidationError("worktreeMode must be keep or remove");
  }

  const confirmRemoval = value.confirmRemoval;
  if (confirmRemoval !== undefined && typeof confirmRemoval !== "boolean") {
    throw new RequestValidationError("confirmRemoval must be a boolean");
  }

  const confirmDiscardChanges = value.confirmDiscardChanges;
  if (
    confirmDiscardChanges !== undefined &&
    typeof confirmDiscardChanges !== "boolean"
  ) {
    throw new RequestValidationError("confirmDiscardChanges must be a boolean");
  }
  if (worktreeMode === "remove" && confirmRemoval !== true) {
    throw new RequestValidationError(
      "confirmRemoval must be true when worktreeMode is remove",
    );
  }

  return {
    clientDeleteOwnerId: requireNonEmptyString(value, "clientDeleteOwnerId"),
    worktreeMode,
    ...(confirmRemoval === undefined ? {} : { confirmRemoval }),
    ...(confirmDiscardChanges === undefined ? {} : { confirmDiscardChanges }),
  };
}

function parseCompactOwnerRequest(value: unknown): CompactOwnerRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }

  return {
    clientCompactionId: requireNonEmptyString(value, "clientCompactionId"),
  };
}

function parseCloseProjectRequest(value: unknown): CloseProjectRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }

  return {
    clientCloseProjectId: requireNonEmptyString(value, "clientCloseProjectId"),
  };
}

function parseCloseWorkerRequest(value: unknown): CloseWorkerRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  return {
    clientCloseWorkerId: requireNonEmptyString(value, "clientCloseWorkerId"),
  };
}

function parseTemporaryPermissions(
  value: unknown,
): TemporarySessionPermissionProfile {
  if (!isRecord(value)) {
    throw new RequestValidationError("permissions must be an object");
  }
  for (const field of ["network", "localRead", "localWrite"] as const) {
    if (typeof value[field] !== "boolean") {
      throw new RequestValidationError(
        "permissions." + field + " must be a boolean",
      );
    }
  }
  return {
    network: value.network as boolean,
    localRead: value.localRead as boolean,
    localWrite: value.localWrite as boolean,
  };
}

function parseCreateTemporarySessionRequest(
  value: unknown,
): CreateTemporarySessionRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  const presetKind = value.presetKind;
  if (presetKind !== "owner" && presetKind !== "worker") {
    throw new RequestValidationError("presetKind must be owner or worker");
  }
  return {
    clientCreateTemporarySessionId: requireNonEmptyString(
      value,
      "clientCreateTemporarySessionId",
    ),
    title: requireNonEmptyString(value, "title"),
    presetKind,
    presetId: requireNonEmptyString(value, "presetId"),
    model: requireNonEmptyString(value, "model"),
    ...(value.effort === undefined
      ? {}
      : { effort: requireNonEmptyString(value, "effort") }),
    permissions: parseTemporaryPermissions(value.permissions),
  };
}

function parseSendTemporarySessionMessageRequest(
  value: unknown,
): SendTemporarySessionMessageRequest {
  const parsed = parseSendMessageRequest(value);
  return parsed;
}

function parseCloseTemporarySessionRequest(
  value: unknown,
): CloseTemporarySessionRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  return {
    clientCloseTemporarySessionId: requireNonEmptyString(
      value,
      "clientCloseTemporarySessionId",
    ),
  };
}

function parseResumeTemporarySessionRequest(
  value: unknown,
): ResumeTemporarySessionRequest {
  if (!isRecord(value)) {
    throw new RequestValidationError("Request body must be an object");
  }
  return {
    clientResumeTemporarySessionId: requireNonEmptyString(
      value,
      "clientResumeTemporarySessionId",
    ),
  };
}

function jsonResponse(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  options: { gzip?: boolean; pagedTimeline?: boolean } = {},
): void {
  const identityBody = Buffer.from(
    serializeActivityDetails(
      body,
      response.req.headers["x-ownerflow-activity-details"] === "lazy",
      options.pagedTimeline === true,
    ),
    "utf8",
  );
  const gzip = options.gzip === true && acceptsGzip(response.req);
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    vary: [
      ...(options.gzip ? ["Accept-Encoding"] : []),
      "X-OwnerFlow-Activity-Details",
      ...(options.pagedTimeline ? ["X-OwnerFlow-Timeline"] : []),
    ].join(", "),
    ...(gzip ? { "content-encoding": "gzip" } : {}),
  });
  response.end(gzip ? gzipSync(identityBody) : identityBody);
}

function acceptsGzip(request: IncomingMessage): boolean {
  const header = request.headers["accept-encoding"];
  const values = Array.isArray(header) ? header : header ? [header] : [];
  let wildcardQuality: number | undefined;
  let gzipQuality: number | undefined;

  for (const value of values) {
    for (const part of value.toLowerCase().split(",")) {
      const [encoding, ...parameters] = part.trim().split(";");
      if (!encoding) {
        continue;
      }
      const qualityParameter = parameters.find((parameter: string) =>
        parameter.trim().startsWith("q="),
      );
      const quality = qualityParameter
        ? Number(qualityParameter.trim().slice(2))
        : 1;
      const normalizedQuality = Number.isFinite(quality) ? quality : 0;
      if (encoding === "gzip") {
        gzipQuality = normalizedQuality;
      } else if (encoding === "*") {
        wildcardQuality = normalizedQuality;
      }
    }
  }

  return (gzipQuality ?? wildcardQuality ?? 0) > 0;
}

function stateResponse(
  response: ServerResponse,
  statusCode: number,
  body: StateEnvelope,
  request: IncomingMessage,
  runtimeIdentity: string,
): void {
  const lazyDetails =
    request.headers["x-ownerflow-activity-details"] === "lazy";
  const pagedTimeline = request.headers["x-ownerflow-timeline"] === "paged";
  const etag =
    'W/"' +
    runtimeIdentity +
    "-" +
    String(body.revision) +
    "-" +
    (lazyDetails ? "lazy" : "full") +
    (pagedTimeline ? "-paged" : "") +
    '"';
  const headers = {
    "cache-control": "private, no-cache",
    etag,
    vary: "Accept-Encoding, X-OwnerFlow-Activity-Details, X-OwnerFlow-Timeline",
  };
  if (ifNoneMatchMatches(request.headers["if-none-match"], etag)) {
    response.writeHead(304, headers);
    response.end();
    return;
  }

  const identityBody = Buffer.from(
    serializeActivityDetails(body, lazyDetails, pagedTimeline),
    "utf8",
  );
  const gzip = acceptsGzip(request);
  response.writeHead(statusCode, {
    ...headers,
    "content-type": "application/json; charset=utf-8",
    ...(gzip ? { "content-encoding": "gzip" } : {}),
  });
  response.end(gzip ? gzipSync(identityBody) : identityBody);
}

function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (!header) {
    return false;
  }
  const weakEtag = etag.startsWith("W/") ? etag.slice(2) : etag;
  let index = 0;
  while (index < header.length) {
    while (index < header.length && /[\s,]/.test(header[index]!)) {
      index += 1;
    }
    if (index >= header.length) {
      break;
    }
    if (header[index] === "*") {
      return true;
    }
    if (header.startsWith("W/", index)) {
      index += 2;
    }
    if (header[index] !== '"') {
      while (index < header.length && header[index] !== ",") {
        index += 1;
      }
      continue;
    }
    const start = index;
    index += 1;
    while (index < header.length && header[index] !== '"') {
      index += 1;
    }
    if (index >= header.length) {
      break;
    }
    const candidate = header.slice(start, index + 1);
    index += 1;
    if (candidate === weakEtag) {
      return true;
    }
    while (index < header.length && /\s/.test(header[index]!)) {
      index += 1;
    }
    if (header[index] !== ",") {
      while (index < header.length && header[index] !== ",") {
        index += 1;
      }
    }
  }
  return false;
}

function errorResponse(
  response: ServerResponse,
  statusCode: number,
  message: string,
  detail?: string,
  requestOutcome?: ApiErrorResponse["requestOutcome"],
): void {
  const body: ApiErrorResponse = {
    error: message,
    ...(detail ? { detail } : {}),
    ...(requestOutcome ? { requestOutcome } : {}),
  };
  jsonResponse(response, statusCode, body);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }

  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new RequestValidationError("Request body must be valid JSON");
  }
}

async function readRawBody(
  request: IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  const contentLength = Number(request.headers["content-length"]);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new RequestBodyTooLargeError();
  }
  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of request) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    byteLength += bytes.byteLength;
    if (byteLength > maxBytes) {
      throw new RequestBodyTooLargeError();
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, byteLength);
}

const MAX_SSE_BUFFERED_BYTES = 1024 * 1024;
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
const SSE_COMMAND_OUTPUT_INTERVAL_MS = 50;

function sendSse(
  response: ServerResponse,
  event: string,
  data: unknown,
  lazyDetails = false,
  pagedTimeline = false,
): boolean {
  if (response.destroyed || response.writableEnded) return false;
  // A slow client must not retain an unlimited history of serialized updates.
  // The browser reconnects and reconciles from the authoritative snapshot.
  // Allow one frame to exceed the limit so a large event can still be sent.
  if (response.writableLength >= MAX_SSE_BUFFERED_BYTES) {
    response.destroy();
    return false;
  }
  response.write(
    "event: " +
      event +
      "\ndata: " +
      serializeActivityDetails(data, lazyDetails, pagedTimeline) +
      "\n\n",
  );
  return true;
}

function sendSseComment(response: ServerResponse, comment: string): boolean {
  if (response.destroyed || response.writableEnded) return false;
  if (response.writableLength >= MAX_SSE_BUFFERED_BYTES) {
    response.destroy();
    return false;
  }
  response.write(": " + comment + "\n\n");
  return true;
}

function parsePort(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseMcpAuthorization(request: IncomingMessage): string {
  const remoteAddress = request.socket.remoteAddress;
  if (
    remoteAddress &&
    remoteAddress !== "127.0.0.1" &&
    remoteAddress !== "::1" &&
    remoteAddress !== "::ffff:127.0.0.1"
  ) {
    throw new McpUnauthorizedError();
  }
  const header = request.headers.authorization;
  const match = header?.match(/^Bearer\s+([^\s]+)$/i);
  if (!match?.[1]) {
    throw new McpUnauthorizedError();
  }
  return match[1];
}

function hasSameOrigin(request: IncomingMessage): boolean {
  const originHeader = request.headers.origin;
  const requestHostHeader = request.headers.host;
  if (!originHeader || !requestHostHeader) return false;

  let origin: URL;
  let requestHost: string;
  try {
    origin = new URL(originHeader);
    requestHost = new URL("http://" + requestHostHeader).host;
  } catch {
    return false;
  }

  if (
    origin.origin !== originHeader ||
    (origin.protocol !== "http:" && origin.protocol !== "https:") ||
    origin.host !== requestHost
  ) {
    return false;
  }

  const fetchSite = request.headers["sec-fetch-site"];
  if (fetchSite !== undefined) return fetchSite === "same-origin";

  const socketProtocol =
    request.socket instanceof TLSSocket ? "https:" : "http:";
  return origin.protocol === socketProtocol;
}

function parseTerminalClientMessage(value: unknown): TerminalClientMessage {
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new RequestValidationError("Invalid terminal message");
  }
  if (value.type === "input" && typeof value.data === "string") {
    return { type: "input", data: value.data };
  }
  if (
    value.type === "resize" &&
    typeof value.cols === "number" &&
    Number.isSafeInteger(value.cols) &&
    value.cols > 0 &&
    typeof value.rows === "number" &&
    Number.isSafeInteger(value.rows) &&
    value.rows > 0
  ) {
    return {
      type: "resize",
      cols: value.cols,
      rows: value.rows,
    };
  }
  if (value.type === "close") return { type: "close" };
  throw new RequestValidationError("Invalid terminal message");
}

function rejectWebSocketUpgrade(
  socket: import("node:stream").Duplex,
  status: 400 | 403 | 404,
  message: string,
): void {
  const statusText =
    status === 400 ? "Bad Request" : status === 403 ? "Forbidden" : "Not Found";
  socket.end(
    "HTTP/1.1 " +
      status +
      " " +
      statusText +
      "\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: " +
      Buffer.byteLength(message) +
      "\r\n\r\n" +
      message,
  );
}

export async function createCoordinatorServer(
  options: CoordinatorServerOptions = {},
): Promise<CoordinatorServerHandle> {
  const runtime = new Coordinator(options);
  const stateEtagRuntimeIdentity = randomUUID();

  const clients = new Map<string, SseClient>();
  const terminalWebSocketServer = new WebSocketServer({ noServer: true });
  const terminalClientsBySession = new Map<TerminalSessionId, Set<WebSocket>>();
  const server = createServer(async (request, response) => {
    const requestId = randomUUID();
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");

      if (request.method === "POST" && url.pathname === "/api/terminals") {
        parseNoQuery(url);
        if (!hasSameOrigin(request)) {
          errorResponse(response, 403, "Terminal requests require same origin");
          return;
        }
        const result: CreateTerminalResponse = {
          sessionId: runtime.createTerminalSession(),
        };
        jsonResponse(response, 201, result);
        return;
      }

      const terminalCloseMatch = url.pathname.match(
        /^\/api\/terminals\/([^/]+)\/close$/,
      );
      if (request.method === "POST" && terminalCloseMatch) {
        parseNoQuery(url);
        if (!hasSameOrigin(request)) {
          errorResponse(response, 403, "Terminal requests require same origin");
          return;
        }
        const sessionId = decodeURIComponent(terminalCloseMatch[1] ?? "");
        runtime.closeTerminalSession(sessionId);
        for (const client of terminalClientsBySession.get(sessionId) ?? []) {
          client.close(1000, "session closed");
        }
        jsonResponse(response, 200, { closed: true });
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/internal/mcp") {
        parseNoQuery(url);
        const token = parseMcpAuthorization(request);
        const body = await readJsonBody(request);
        let result: unknown;
        try {
          result = await runtime.handleMcpBridgeRequest(token, body);
        } catch (error) {
          await runtime.logMcpBridgeRequestFailure(
            token,
            body,
            requestId,
            error,
          );
          throw error;
        }
        jsonResponse(response, 200, result);
        return;
      }

      if (
        request.method === "GET" &&
        url.pathname === "/api/activity-details"
      ) {
        const projectId = url.searchParams.get("projectId") ?? undefined;
        const sessionId = url.searchParams.get("sessionId") ?? undefined;
        const conversationId = url.searchParams.get("conversationId");
        const itemId = url.searchParams.get("itemId");
        if (
          !conversationId ||
          !itemId ||
          Boolean(projectId) === Boolean(sessionId)
        ) {
          throw new RequestValidationError(
            "Provide a conversation, item, and exactly one project or session",
          );
        }
        const activity = findActivityDetail(
          runtime.snapshot(),
          { projectId, sessionId, conversationId },
          itemId,
        );
        if (!activity) {
          errorResponse(response, 404, "Activity not found");
          return;
        }
        jsonResponse(response, 200, { detail: activity.detail });
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/state") {
        let recoveryFailed = false;
        try {
          await runtime.start();
        } catch (error) {
          if (runtime.snapshot().runtime.status !== "recovery-failed") {
            throw error;
          }
          recoveryFailed = true;
        }
        recoveryFailed ||=
          runtime.snapshot().runtime.status === "recovery-failed";
        if (!recoveryFailed) {
          await runtime.refreshGitStatuses();
          await runtime.refreshModelCatalog();
        }
        const snapshot = runtime.snapshot();
        const state: StateEnvelope = {
          revision: snapshot.revision,
          state: snapshot,
        };
        stateResponse(response, 200, state, request, stateEtagRuntimeIdentity);
        return;
      }

      if (
        request.method === "GET" &&
        url.pathname === "/api/conversation-timeline"
      ) {
        const query = parseConversationTimelineQuery(url);
        await runtime.start();
        const snapshot = runtime.snapshot();
        const project = query.projectId
          ? snapshot.projects.find((entry) => entry.id === query.projectId)
          : undefined;
        const session = query.sessionId
          ? snapshot.temporarySessions?.find(
              (entry) => entry.id === query.sessionId,
            )
          : undefined;
        const conversation = query.projectId
          ? project?.conversations.find(
              (entry) => entry.id === query.conversationId,
            )
          : session?.conversation.id === query.conversationId
            ? session.conversation
            : undefined;
        if (!conversation) {
          errorResponse(response, 404, "Conversation not found");
          return;
        }

        const selectedPage = selectTimelinePage(
          conversation.timelineItems ?? conversation.messages,
          query.page,
          {
            ...(query.beforeItemId ? { beforeItemId: query.beforeItemId } : {}),
            ...(query.afterItemId ? { afterItemId: query.afterItemId } : {}),
          },
        );
        const page: ConversationTimelinePage = {
          revision: snapshot.revision,
          ...selectedPage,
        };
        jsonResponse(
          response,
          200,
          projectConversationTimelinePage(page, {
            projectId: query.projectId,
            sessionId: query.sessionId,
            conversationId: query.conversationId,
          }),
          { gzip: true },
        );
        return;
      }

      const resourceContentMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/resources\/(content|image|text)$/,
      );
      if (request.method === "GET" && resourceContentMatch) {
        const projectId = decodeURIComponent(resourceContentMatch[1] ?? "");
        const resourceRequest = parseProjectResourceContentQuery(url);
        await runtime.start();
        const result = await (resourceContentMatch[2] === "image"
          ? runtime.readProjectImage(projectId, resourceRequest)
          : resourceContentMatch[2] === "text"
            ? runtime.readProjectTextReference(projectId, resourceRequest)
            : runtime.readProjectResource(projectId, resourceRequest));
        if (result.kind === "confirmation-required") {
          jsonResponse(response, 200, result.confirmation);
          return;
        }
        response.writeHead(200, {
          "content-type": result.metadata.mediaType,
          "content-length": String(result.bytes.byteLength),
          "last-modified": new Date(result.metadata.modifiedAt).toUTCString(),
        });
        response.end(result.bytes);
        return;
      }

      const messageImageMatch = url.pathname.match(
        /^\/api\/conversations\/([^/]+)\/images\/([^/]+)$/,
      );
      if (
        messageImageMatch &&
        (request.method === "POST" || request.method === "GET")
      ) {
        parseNoQuery(url);
        await runtime.start();
        const conversationId = decodeURIComponent(messageImageMatch[1] ?? "");
        const imageId = decodeURIComponent(messageImageMatch[2] ?? "");
        if (request.method === "POST") {
          const bytes = await readRawBody(request, MESSAGE_IMAGE_MAX_BYTES);
          const saved = await runtime.saveConversationMessageImage(
            conversationId,
            imageId,
            bytes,
          );
          jsonResponse(response, 200, saved as MessageImageUploadResponse);
        } else {
          const image = await runtime.readConversationMessageImage(
            conversationId,
            imageId,
          );
          response.writeHead(200, {
            "content-type": image.mediaType,
            "content-length": String(image.byteSize),
            "cache-control": "private, max-age=31536000, immutable",
          });
          response.end(image.bytes);
        }
        return;
      }

      const resourceListingMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/resources$/,
      );
      if (request.method === "GET" && resourceListingMatch) {
        const projectId = decodeURIComponent(resourceListingMatch[1] ?? "");
        const path = parseProjectResourceListingQuery(url);
        await runtime.start();
        const listing = await runtime.listProjectResources(projectId, path);
        jsonResponse(response, 200, listing);
        return;
      }

      if (
        request.method === "POST" &&
        url.pathname === "/api/recovery/repair"
      ) {
        parseNoQuery(url);
        parseEmptyObjectRequest(await readJsonBody(request));
        await runtime.repairRecovery();
        const state = runtime.snapshot();
        jsonResponse(
          response,
          200,
          {
            revision: state.revision,
            state,
          } satisfies StateEnvelope,
          {
            pagedTimeline: request.headers["x-ownerflow-timeline"] === "paged",
          },
        );
        return;
      }

      const developmentStageMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/development-stage$/,
      );
      if (request.method === "PUT" && developmentStageMatch) {
        parseNoQuery(url);
        await runtime.start();
        const body = parseProjectDevelopmentStageRequest(
          await readJsonBody(request),
        );
        const result: UpdateProjectDevelopmentStageResponse =
          await runtime.setProjectDevelopmentStage(
            decodeURIComponent(developmentStageMatch[1] ?? ""),
            body.developmentStage,
          );
        jsonResponse(response, 200, result);
        return;
      }
      const projectGitBranchesMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/git\/branches$/,
      );
      if (request.method === "GET" && projectGitBranchesMatch) {
        parseNoQuery(url);
        await runtime.start();
        const result: ProjectGitBranchesResponse =
          await runtime.getProjectGitBranches(
            decodeURIComponent(projectGitBranchesMatch[1] ?? ""),
          );
        jsonResponse(response, 200, result);
        return;
      }
      const projectGitWorktreesMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/git\/worktrees$/,
      );
      if (request.method === "GET" && projectGitWorktreesMatch) {
        parseNoQuery(url);
        await runtime.start();
        const result: ProjectWorktreesResponse =
          await runtime.getProjectWorktrees(
            decodeURIComponent(projectGitWorktreesMatch[1] ?? ""),
          );
        jsonResponse(response, 200, result);
        return;
      }
      const projectGitWorktreeRemovalMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/git\/worktrees\/remove$/,
      );
      if (request.method === "POST" && projectGitWorktreeRemovalMatch) {
        parseNoQuery(url);
        await runtime.start();
        const body = parseRemoveProjectWorktreeRequest(
          await readJsonBody(request),
        );
        const result: RemoveProjectWorktreeResponse =
          await runtime.removeProjectWorktree(
            decodeURIComponent(projectGitWorktreeRemovalMatch[1] ?? ""),
            body,
          );
        jsonResponse(response, 200, result);
        return;
      }
      const projectDefaultBranchMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/git\/default-branch$/,
      );
      if (request.method === "PUT" && projectDefaultBranchMatch) {
        parseNoQuery(url);
        await runtime.start();
        const body = parseProjectDefaultBranchRequest(
          await readJsonBody(request),
        );
        const result: UpdateProjectDefaultBranchResponse =
          await runtime.setProjectDefaultBranch(
            decodeURIComponent(projectDefaultBranchMatch[1] ?? ""),
            body.defaultBranch,
          );
        jsonResponse(response, 200, result);
        return;
      }
      const ownerChangesMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/git\/owners\/([^/]+)\/changes$/,
      );
      if (request.method === "GET" && ownerChangesMatch) {
        parseNoQuery(url);
        await runtime.start();
        const result: OwnerCheckoutChangesResponse =
          await runtime.getOwnerCheckoutChanges(
            decodeURIComponent(ownerChangesMatch[1] ?? ""),
            decodeURIComponent(ownerChangesMatch[2] ?? ""),
          );
        jsonResponse(response, 200, result);
        return;
      }
      const ownerDiffMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/git\/owners\/([^/]+)\/diff$/,
      );
      if (request.method === "GET" && ownerDiffMatch) {
        parseNoQuery(url);
        await runtime.start();
        const result: OwnerDiffPreviewResponse =
          await runtime.getOwnerDiffPreview(
            decodeURIComponent(ownerDiffMatch[1] ?? ""),
            decodeURIComponent(ownerDiffMatch[2] ?? ""),
          );
        jsonResponse(response, 200, result);
        return;
      }
      const ownerMergeMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/git\/owners\/([^/]+)\/merge$/,
      );
      if (request.method === "POST" && ownerMergeMatch) {
        parseNoQuery(url);
        await runtime.start();
        const body = parseOwnerMergeRequest(await readJsonBody(request));
        const result: MergeOwnerToDefaultBranchResponse =
          await runtime.mergeOwnerToDefaultBranch(
            decodeURIComponent(ownerMergeMatch[1] ?? ""),
            decodeURIComponent(ownerMergeMatch[2] ?? ""),
            body,
          );
        jsonResponse(response, 200, result);
        return;
      }
      const ownerSyncMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/git\/owners\/([^/]+)\/sync$/,
      );
      if (request.method === "POST" && ownerSyncMatch) {
        parseNoQuery(url);
        await runtime.start();
        parseSyncSourceToOwnerRequest(await readJsonBody(request));
        const result: SyncSourceToOwnerResponse =
          await runtime.syncSourceToOwner(
            decodeURIComponent(ownerSyncMatch[1] ?? ""),
            decodeURIComponent(ownerSyncMatch[2] ?? ""),
          );
        jsonResponse(response, 200, result);
        return;
      }
      const artifactReadMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/artifacts\/read$/,
      );
      if (request.method === "GET" && artifactReadMatch) {
        await runtime.start();
        const query = parseArtifactReadQuery(url);
        const result: ArtifactReadResponse = await runtime.readArtifact(
          decodeURIComponent(artifactReadMatch[1] ?? ""),
          query.ownerId,
          query.reference,
        );
        jsonResponse(response, 200, result);
        return;
      }

      const artifactListMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/artifacts$/,
      );
      if (request.method === "GET" && artifactListMatch) {
        await runtime.start();
        const query = parseArtifactListQuery(url);
        const result: ArtifactListResponse = {
          archived: query.archived,
          artifacts: (
            await runtime.listArtifacts(
              decodeURIComponent(artifactListMatch[1] ?? ""),
              query.ownerId,
              query.workerName,
              query.archived,
            )
          ).map(displayArtifactListEntry),
        };
        jsonResponse(response, 200, result);
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/settings") {
        await runtime.start();
        const settings = await runtime.getSystemSettings();
        const snapshot = runtime.snapshot();
        const body: SystemSettingsEnvelope = {
          revision: snapshot.revision,
          settings,
        };
        jsonResponse(response, 200, body);
        return;
      }

      if (
        request.method === "PUT" &&
        url.pathname === "/api/settings/approval-rules"
      ) {
        parseNoQuery(url);
        await runtime.start();
        const result = await runtime.updateApprovalRules(
          parseApprovalRulesRequest(await readJsonBody(request)),
        );
        jsonResponse(response, 200, result as UpdateApprovalRulesResponse);
        return;
      }

      if (
        request.method === "PUT" &&
        url.pathname === "/api/settings/command-approval-mode"
      ) {
        parseNoQuery(url);
        await runtime.start();
        const result = await runtime.updateAutomaticCommandApproval(
          parseAutomaticCommandApprovalRequest(await readJsonBody(request)),
        );
        jsonResponse(response, 200, result);
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/worker-presets") {
        parseNoQuery(url);
        await runtime.start();
        const body: WorkerPresetCatalogEnvelope = {
          catalog: await runtime.getWorkerPresetCatalog(),
        };
        jsonResponse(response, 200, body);
        return;
      }

      const pendingWorkerPresetMatch = url.pathname.match(
        /^\/api\/worker-presets\/pending\/([^/]+)\/confirm$/,
      );
      if (request.method === "POST" && pendingWorkerPresetMatch) {
        parseNoQuery(url);
        await runtime.start();
        const confirmation = parseWorkerPresetDraftConfirmRequest(
          await readJsonBody(request),
        );
        const preset = await runtime.confirmWorkerPresetDraft(
          decodeURIComponent(pendingWorkerPresetMatch[1] ?? ""),
          confirmation.expectedUpdatedAt,
        );
        const body: WorkerPresetMutationResponse = {
          preset: publicWorkerPreset(preset),
          catalog: await runtime.getWorkerPresetCatalog(),
        };
        jsonResponse(response, 200, body);
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/worker-presets") {
        parseNoQuery(url);
        await runtime.start();
        const fields = parseWorkerPresetCreateRequest(
          await readJsonBody(request),
        );
        const preset = await runtime.createWorkerPreset(fields);
        const body: WorkerPresetMutationResponse = {
          preset: publicWorkerPreset(preset),
          catalog: await runtime.getWorkerPresetCatalog(),
        };
        jsonResponse(response, 201, body);
        return;
      }

      const workerPresetResetMatch = url.pathname.match(
        /^\/api\/worker-presets\/seeds\/([^/]+)\/reset$/,
      );
      if (request.method === "POST" && workerPresetResetMatch) {
        parseNoQuery(url);
        await runtime.start();
        const reset = parseWorkerPresetResetRequest(
          await readJsonBody(request),
        );
        const preset = await runtime.resetWorkerPreset(
          decodeURIComponent(workerPresetResetMatch[1] ?? ""),
          reset.expectedUpdatedAt,
        );
        const body: WorkerPresetMutationResponse = {
          preset: publicWorkerPreset(preset),
          catalog: await runtime.getWorkerPresetCatalog(),
        };
        jsonResponse(response, 200, body);
        return;
      }

      const workerPresetMatch = url.pathname.match(
        /^\/api\/worker-presets\/([^/]+)$/,
      );
      if (request.method === "PUT" && workerPresetMatch) {
        parseNoQuery(url);
        await runtime.start();
        const update = parseWorkerPresetUpdateRequest(
          await readJsonBody(request),
        );
        const preset = await runtime.updateWorkerPreset(
          decodeURIComponent(workerPresetMatch[1] ?? ""),
          update.expectedUpdatedAt,
          update,
        );
        const body: WorkerPresetMutationResponse = {
          preset: publicWorkerPreset(preset),
          catalog: await runtime.getWorkerPresetCatalog(),
        };
        jsonResponse(response, 200, body);
        return;
      }

      if (request.method === "DELETE" && workerPresetMatch) {
        parseNoQuery(url);
        await runtime.start();
        const deletion = parseWorkerPresetDeleteRequest(
          await readJsonBody(request),
        );
        const preset = await runtime.deleteWorkerPreset(
          decodeURIComponent(workerPresetMatch[1] ?? ""),
          deletion.expectedUpdatedAt,
        );
        const body: WorkerPresetMutationResponse = {
          preset: publicWorkerPreset(preset),
          catalog: await runtime.getWorkerPresetCatalog(),
        };
        jsonResponse(response, 200, body);
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/prompts") {
        parseNoQuery(url);
        jsonResponse(response, 200, {
          prompts: await runtime.getPromptCatalog(),
        });
        return;
      }

      const promptMatch = url.pathname.match(/^\/api\/prompts\/([^/]+)$/);
      if (request.method === "POST" && promptMatch) {
        parseNoQuery(url);
        const body = await readJsonBody(request);
        if (!isRecord(body)) {
          throw new RequestValidationError("Request body must be an object");
        }
        const prompt = runtime.updatePrompt(
          decodeURIComponent(promptMatch[1] ?? ""),
          requireNonEmptyString(body, "expectedText"),
          requireNonEmptyString(body, "text"),
        );
        jsonResponse(response, 200, { prompt });
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/diagnostics") {
        await runtime.start();
        const result = await runtime.getDiagnostics(parseDiagnosticsQuery(url));
        jsonResponse(response, 200, result as DiagnosticsResponse);
        return;
      }

      if (
        request.method === "POST" &&
        url.pathname === "/api/diagnostics/worker-approval-render"
      ) {
        parseNoQuery(url);
        const diagnostic = parseWorkerApprovalRenderDiagnostic(
          await readJsonBody(request),
        );
        await runtime.recordWorkerApprovalRender(diagnostic);
        jsonResponse(response, 200, { accepted: true });
        return;
      }

      const ownerContextMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/context$/,
      );
      if (request.method === "GET" && ownerContextMatch) {
        await runtime.start();
        const result = await runtime.getOwnerContext(
          decodeURIComponent(ownerContextMatch[1] ?? ""),
          parseContextRefresh(url),
        );
        jsonResponse(response, 200, result as ContextSnapshotResponse);
        return;
      }

      const ownerHistoryMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/context\/history$/,
      );
      if (request.method === "GET" && ownerHistoryMatch) {
        parseNoQuery(url);
        await runtime.start();
        const result = await runtime.getOwnerContextHistory(
          decodeURIComponent(ownerHistoryMatch[1] ?? ""),
        );
        jsonResponse(response, 200, result as ContextHistoryResponse);
        return;
      }

      const workerContextMatch = url.pathname.match(
        /^\/api\/workers\/([^/]+)\/context$/,
      );
      if (request.method === "GET" && workerContextMatch) {
        await runtime.start();
        const result = await runtime.getWorkerContext(
          decodeURIComponent(workerContextMatch[1] ?? ""),
          parseContextRefresh(url),
        );
        jsonResponse(response, 200, result as ContextSnapshotResponse);
        return;
      }

      const workerHistoryMatch = url.pathname.match(
        /^\/api\/workers\/([^/]+)\/context\/history$/,
      );
      if (request.method === "GET" && workerHistoryMatch) {
        parseNoQuery(url);
        await runtime.start();
        const result = await runtime.getWorkerContextHistory(
          decodeURIComponent(workerHistoryMatch[1] ?? ""),
        );
        jsonResponse(response, 200, result as ContextHistoryResponse);
        return;
      }

      const temporaryContextMatch = url.pathname.match(
        /^\/api\/temporary-sessions\/([^/]+)\/context$/,
      );
      if (request.method === "GET" && temporaryContextMatch) {
        await runtime.start();
        const result = await runtime.getTemporarySessionContext(
          decodeURIComponent(temporaryContextMatch[1] ?? ""),
          parseContextRefresh(url),
        );
        jsonResponse(response, 200, result as ContextSnapshotResponse);
        return;
      }

      const temporaryHistoryMatch = url.pathname.match(
        /^\/api\/temporary-sessions\/([^/]+)\/context\/history$/,
      );
      if (request.method === "GET" && temporaryHistoryMatch) {
        parseNoQuery(url);
        await runtime.start();
        const result = await runtime.getTemporarySessionContextHistory(
          decodeURIComponent(temporaryHistoryMatch[1] ?? ""),
        );
        jsonResponse(response, 200, result as ContextHistoryResponse);
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/events") {
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        response.flushHeaders?.();

        const clientId = randomUUID();
        const client: SseClient = { id: clientId, response };
        clients.set(clientId, client);
        sendSse(response, "ready", { revision: runtime.snapshot().revision });

        const lazyDetails = url.searchParams.get("activityDetails") === "lazy";
        const pagedTimeline = url.searchParams.get("timeline") === "paged";
        let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
        let commandOutputTimer: ReturnType<typeof setTimeout> | undefined;
        let pendingCommandOutput: CoordinatorEvent | undefined;
        let cleaned = false;
        let unsubscribe = () => {};
        const cleanup = () => {
          if (cleaned) {
            return;
          }
          cleaned = true;
          if (heartbeatTimer !== undefined) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = undefined;
          }
          clearTimeout(commandOutputTimer);
          pendingCommandOutput = undefined;
          clients.delete(clientId);
          unsubscribe();
        };

        const writeUpdate = (event: CoordinatorEvent) => {
          const sent = sendSse(
            response,
            "update",
            event,
            lazyDetails,
            pagedTimeline,
          );
          if (!sent) cleanup();
          return sent;
        };
        const flushCommandOutput = () => {
          clearTimeout(commandOutputTimer);
          commandOutputTimer = undefined;
          const event = pendingCommandOutput;
          pendingCommandOutput = undefined;
          return !event || writeUpdate(event);
        };

        unsubscribe = runtime.subscribe((event) => {
          if (!clients.has(clientId)) {
            return;
          }

          const item = event.item;
          const isCommandOutput =
            event.type === "timeline.upserted" &&
            item?.kind === "activity" &&
            item.activityType === "command" &&
            item.status === "inProgress" &&
            Boolean(item.detail);
          // Each update already contains the entire output. Retain the latest
          // one for a short interval and flush before a different event so
          // browser revisions and timeline insertion order stay consistent.
          if (
            isCommandOutput &&
            pendingCommandOutput &&
            pendingCommandOutput.projectId === event.projectId &&
            pendingCommandOutput.sessionId === event.sessionId &&
            pendingCommandOutput.conversationId === event.conversationId &&
            pendingCommandOutput.item?.id === item.id
          ) {
            pendingCommandOutput = event;
            return;
          }
          if (!flushCommandOutput()) return;
          if (isCommandOutput) {
            pendingCommandOutput = event;
            commandOutputTimer = setTimeout(
              flushCommandOutput,
              SSE_COMMAND_OUTPUT_INTERVAL_MS,
            );
          } else {
            writeUpdate(event);
          }
        });

        request.once("close", cleanup);
        response.once("close", cleanup);
        response.once("error", cleanup);

        if (!sendSseComment(response, "connected")) {
          cleanup();
          return;
        }
        heartbeatTimer = setInterval(() => {
          if (!sendSseComment(response, "keep-alive")) {
            cleanup();
          }
        }, SSE_HEARTBEAT_INTERVAL_MS);
        return;
      }

      if (
        request.method === "POST" &&
        url.pathname === "/api/repositories/inspect"
      ) {
        await startForProjectRepositoryAccess(runtime);
        const body = (await readJsonBody(
          request,
        )) as RepositoryInspectionRequest;
        const result = await runtime.inspectRepository(body);
        jsonResponse(response, 200, result as RepositoryInspectionResponse);
        return;
      }

      if (
        request.method === "POST" &&
        url.pathname === "/api/projects/import"
      ) {
        await startForProjectRepositoryAccess(runtime);
        const body = (await readJsonBody(request)) as ImportProjectRequest;
        const result = await runtime.importProject(body);
        jsonResponse(response, 200, result as ImportProjectResponse);
        return;
      }

      if (
        request.method === "POST" &&
        (url.pathname === "/api/temporary-sessions" ||
          url.pathname === "/api/sessions")
      ) {
        await runtime.start();
        const body = parseCreateTemporarySessionRequest(
          await readJsonBody(request),
        );
        const result = await runtime.createTemporarySession(body, {
          requestId,
        });
        jsonResponse(response, 200, result as CreateTemporarySessionResponse);
        return;
      }

      const temporaryMessageMatch = url.pathname.match(
        /^\/api\/(?:temporary-sessions|sessions)\/([^/]+)\/messages$/,
      );
      const temporaryQueueActionMatch = url.pathname.match(
        /^\/api\/(?:temporary-sessions|sessions)\/([^/]+)\/messages\/([^/]+)\/(retry|remove|resend)$/,
      );
      const temporarySteerQueueMatch = url.pathname.match(
        /^\/api\/(?:temporary-sessions|sessions)\/([^/]+)\/messages\/steer-queue$/,
      );
      if (request.method === "POST" && temporarySteerQueueMatch) {
        parseNoQuery(url);
        await runtime.start();
        const body = parseSteerQueuedMessagesRequest(
          await readJsonBody(request),
        );
        const result = await runtime.steerQueuedMessages(
          "temporary-session",
          decodeURIComponent(temporarySteerQueueMatch[1] ?? ""),
          body.projectId,
          body.author,
        );
        jsonResponse(response, 200, result as SteerQueuedMessagesResponse);
        return;
      }
      if (request.method === "POST" && temporaryQueueActionMatch) {
        parseNoQuery(url);
        await runtime.start();
        const sessionId = decodeURIComponent(
          temporaryQueueActionMatch[1] ?? "",
        );
        const clientUserMessageId = decodeURIComponent(
          temporaryQueueActionMatch[2] ?? "",
        );
        const action = temporaryQueueActionMatch[3];
        const result =
          action === "retry"
            ? await runtime.retryQueuedMessage(
                "temporary-session",
                sessionId,
                clientUserMessageId,
              )
            : action === "remove"
              ? await runtime.removeQueuedMessage(
                  "temporary-session",
                  sessionId,
                  clientUserMessageId,
                )
              : await runtime.resendAcceptedMessage(
                  "temporary-session",
                  sessionId,
                  clientUserMessageId,
                );
        jsonResponse(
          response,
          200,
          result as
            | RetryQueuedMessageResponse
            | RemoveQueuedMessageResponse
            | SendMessageResponse,
        );
        return;
      }
      if (request.method === "POST" && temporaryMessageMatch) {
        await runtime.start();
        const body = parseSendTemporarySessionMessageRequest(
          await readJsonBody(request),
        );
        const result = await runtime.sendTemporarySessionMessage(
          decodeURIComponent(temporaryMessageMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(
          response,
          200,
          result as SendTemporarySessionMessageResponse,
        );
        return;
      }

      const temporaryInterruptMatch = url.pathname.match(
        /^\/api\/(?:temporary-sessions|sessions)\/([^/]+)\/interrupt$/,
      );
      if (request.method === "POST" && temporaryInterruptMatch) {
        await runtime.start();
        const result = await runtime.interruptTemporarySession(
          decodeURIComponent(temporaryInterruptMatch[1] ?? ""),
          { requestId },
        );
        jsonResponse(
          response,
          200,
          result as InterruptTemporarySessionResponse,
        );
        return;
      }

      const temporaryCloseMatch = url.pathname.match(
        /^\/api\/(?:temporary-sessions|sessions)\/([^/]+)\/close$/,
      );
      if (request.method === "POST" && temporaryCloseMatch) {
        await runtime.start();
        const body = parseCloseTemporarySessionRequest(
          await readJsonBody(request),
        );
        const result = await runtime.closeTemporarySession(
          decodeURIComponent(temporaryCloseMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result as CloseTemporarySessionResponse);
        return;
      }

      const temporaryResumeMatch = url.pathname.match(
        /^\/api\/(?:temporary-sessions|sessions)\/([^/]+)\/resume$/,
      );
      if (request.method === "POST" && temporaryResumeMatch) {
        await runtime.start();
        const body = parseResumeTemporarySessionRequest(
          await readJsonBody(request),
        );
        const result = await runtime.resumeTemporarySession(
          decodeURIComponent(temporaryResumeMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result as ResumeTemporarySessionResponse);
        return;
      }

      const closeProjectMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/close$/,
      );
      if (request.method === "POST" && closeProjectMatch) {
        const body = parseCloseProjectRequest(await readJsonBody(request));
        const result = await runtime.closeProject(
          decodeURIComponent(closeProjectMatch[1] ?? ""),
          body,
        );
        jsonResponse(response, 200, result as CloseProjectResponse);
        return;
      }

      const memoryDocumentMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/memory\/([^/]+)$/,
      );
      if (request.method === "GET" && memoryDocumentMatch) {
        const result = await runtime.readProjectMemoryDocument(
          decodeURIComponent(memoryDocumentMatch[1] ?? ""),
          decodeURIComponent(memoryDocumentMatch[2] ?? ""),
        );
        jsonResponse(response, 200, result as ProjectMemoryDocumentResponse);
        return;
      }

      const ownerMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/owners$/,
      );
      if (request.method === "POST" && ownerMatch) {
        const body = parseCreateOwnerRequest(await readJsonBody(request));
        const result = await runtime.createOwner(
          decodeURIComponent(ownerMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result as CreateOwnerResponse);
        return;
      }

      const messageMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/messages$/,
      );
      const ownerQueueActionMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/messages\/([^/]+)\/(retry|remove|resend)$/,
      );
      const ownerSteerQueueMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/messages\/steer-queue$/,
      );
      const ownerConversationRevertMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/conversation\/revert$/,
      );
      if (request.method === "POST" && ownerConversationRevertMatch) {
        parseNoQuery(url);
        await runtime.start();
        const body = parseRevertOwnerConversationRequest(
          await readJsonBody(request),
        );
        const result = await runtime.revertOwnerConversation(
          decodeURIComponent(ownerConversationRevertMatch[1] ?? ""),
          body,
        );
        jsonResponse(response, 200, result as RevertOwnerConversationResponse);
        return;
      }
      if (request.method === "POST" && ownerSteerQueueMatch) {
        parseNoQuery(url);
        await runtime.start();
        const body = parseSteerQueuedMessagesRequest(
          await readJsonBody(request),
        );
        if (body.author && !body.projectId) {
          throw new RequestValidationError(
            "projectId is required for author-scoped queued-message steer",
          );
        }
        const result = await runtime.steerQueuedMessages(
          "agent",
          decodeURIComponent(ownerSteerQueueMatch[1] ?? ""),
          body.projectId,
          body.author,
        );
        jsonResponse(response, 200, result as SteerQueuedMessagesResponse);
        return;
      }
      if (request.method === "POST" && ownerQueueActionMatch) {
        parseNoQuery(url);
        await runtime.start();
        const projectId = parseQueueActionProjectId(
          await readJsonBody(request),
        );
        const ownerId = decodeURIComponent(ownerQueueActionMatch[1] ?? "");
        const clientUserMessageId = decodeURIComponent(
          ownerQueueActionMatch[2] ?? "",
        );
        const action = ownerQueueActionMatch[3];
        const result =
          action === "retry"
            ? await runtime.retryQueuedMessage(
                "agent",
                ownerId,
                clientUserMessageId,
                projectId,
              )
            : action === "remove"
              ? await runtime.removeQueuedMessage(
                  "agent",
                  ownerId,
                  clientUserMessageId,
                  projectId,
                )
              : await runtime.resendAcceptedMessage(
                  "agent",
                  ownerId,
                  clientUserMessageId,
                  projectId,
                );
        jsonResponse(
          response,
          200,
          result as
            | RetryQueuedMessageResponse
            | RemoveQueuedMessageResponse
            | SendMessageResponse,
        );
        return;
      }
      if (request.method === "POST" && messageMatch) {
        const body = parseSendMessageRequest(await readJsonBody(request));
        const result = await runtime.sendMessage(
          decodeURIComponent(messageMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result as SendMessageResponse);
        return;
      }

      const workerMessageMatch = url.pathname.match(
        /^\/api\/workers\/([^/]+)\/messages$/,
      );
      const workerQueueActionMatch = url.pathname.match(
        /^\/api\/workers\/([^/]+)\/messages\/([^/]+)\/(retry|remove|resend)$/,
      );
      const workerSteerQueueMatch = url.pathname.match(
        /^\/api\/workers\/([^/]+)\/messages\/steer-queue$/,
      );
      if (request.method === "POST" && workerSteerQueueMatch) {
        parseNoQuery(url);
        await runtime.start();
        const body = parseSteerQueuedMessagesRequest(
          await readJsonBody(request),
        );
        if (body.author && !body.projectId) {
          throw new RequestValidationError(
            "projectId is required for author-scoped queued-message steer",
          );
        }
        const result = await runtime.steerQueuedMessages(
          "agent",
          decodeURIComponent(workerSteerQueueMatch[1] ?? ""),
          body.projectId,
          body.author,
        );
        jsonResponse(response, 200, result as SteerQueuedMessagesResponse);
        return;
      }
      if (request.method === "POST" && workerQueueActionMatch) {
        parseNoQuery(url);
        await runtime.start();
        const projectId = parseQueueActionProjectId(
          await readJsonBody(request),
        );
        const workerId = decodeURIComponent(workerQueueActionMatch[1] ?? "");
        const clientUserMessageId = decodeURIComponent(
          workerQueueActionMatch[2] ?? "",
        );
        const action = workerQueueActionMatch[3];
        const result =
          action === "retry"
            ? await runtime.retryQueuedMessage(
                "agent",
                workerId,
                clientUserMessageId,
                projectId,
              )
            : action === "remove"
              ? await runtime.removeQueuedMessage(
                  "agent",
                  workerId,
                  clientUserMessageId,
                  projectId,
                )
              : await runtime.resendAcceptedMessage(
                  "agent",
                  workerId,
                  clientUserMessageId,
                  projectId,
                );
        jsonResponse(
          response,
          200,
          result as
            | RetryQueuedMessageResponse
            | RemoveQueuedMessageResponse
            | SendMessageResponse,
        );
        return;
      }
      if (request.method === "POST" && workerMessageMatch) {
        const body = parseSendMessageRequest(await readJsonBody(request));
        const result = await runtime.sendWorkerMessage(
          decodeURIComponent(workerMessageMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result);
        return;
      }

      const interruptMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/interrupt$/,
      );
      if (request.method === "POST" && interruptMatch) {
        const result = await runtime.interruptOwner(
          decodeURIComponent(interruptMatch[1] ?? ""),
          { requestId },
        );
        jsonResponse(response, 200, result as InterruptOwnerResponse);
        return;
      }

      const workerInterruptMatch = url.pathname.match(
        /^\/api\/workers\/([^/]+)\/interrupt$/,
      );
      if (request.method === "POST" && workerInterruptMatch) {
        const result = await runtime.interruptWorker(
          decodeURIComponent(workerInterruptMatch[1] ?? ""),
          { requestId },
        );
        jsonResponse(response, 200, result);
        return;
      }

      const workerCompactMatch = url.pathname.match(
        /^\/api\/workers\/([^/]+)\/compact$/,
      );
      if (request.method === "POST" && workerCompactMatch) {
        const body = parseCompactOwnerRequest(await readJsonBody(request));
        const result = await runtime.compactWorker(
          decodeURIComponent(workerCompactMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result as CompactOwnerResponse);
        return;
      }

      const workerCloseMatch = url.pathname.match(
        /^\/api\/workers\/([^/]+)\/close$/,
      );
      if (request.method === "POST" && workerCloseMatch) {
        const body = parseCloseWorkerRequest(await readJsonBody(request));
        const result = await runtime.closeWorker(
          decodeURIComponent(workerCloseMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result as CloseWorkerResponse);
        return;
      }

      const ownerModelMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/model$/,
      );
      if (request.method === "POST" && ownerModelMatch) {
        const body = parseUpdateOwnerModelRequest(await readJsonBody(request));
        const result = await runtime.updateOwnerModel(
          decodeURIComponent(ownerModelMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result as UpdateOwnerModelResponse);
        return;
      }

      const ownerTodosMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/todos$/,
      );
      if (request.method === "GET" && ownerTodosMatch) {
        const projectId = parseOwnerTodoProjectId(url);
        await runtime.start();
        const result: OwnerTodoOperationResult = await runtime.getOwnerTodos(
          decodeURIComponent(ownerTodosMatch[1] ?? ""),
          projectId,
        );
        jsonResponse(response, 200, result);
        return;
      }

      const ownerTodoUpdateMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/todos\/([^/]+)$/,
      );
      if (request.method === "PATCH" && ownerTodoUpdateMatch) {
        const projectId = parseOwnerTodoProjectId(url);
        const updateRequest = parseUpdateOwnerTodoRequest(
          await readJsonBody(request),
        );
        const todoId = parsePositiveSafeInteger(
          decodeURIComponent(ownerTodoUpdateMatch[2] ?? ""),
          "To-do ID",
        );
        await runtime.start();
        const result: OwnerTodoOperationResult = await runtime.updateOwnerTodo(
          decodeURIComponent(ownerTodoUpdateMatch[1] ?? ""),
          todoId,
          updateRequest,
          projectId,
        );
        jsonResponse(response, 200, result);
        return;
      }

      const deleteOwnerMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/delete$/,
      );
      const ownerDeletionStatusMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/delete-status$/,
      );
      if (request.method === "GET" && ownerDeletionStatusMatch) {
        parseNoQuery(url);
        await runtime.start();
        const result: OwnerDeletionWorktreeStatusResponse =
          await runtime.getOwnerDeletionWorktreeStatus(
            decodeURIComponent(ownerDeletionStatusMatch[1] ?? ""),
          );
        jsonResponse(response, 200, result);
        return;
      }
      if (request.method === "POST" && deleteOwnerMatch) {
        const body = parseDeleteOwnerRequest(await readJsonBody(request));
        const result = await runtime.deleteOwner(
          decodeURIComponent(deleteOwnerMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result as DeleteOwnerResponse);
        return;
      }

      const compactOwnerMatch = url.pathname.match(
        /^\/api\/owners\/([^/]+)\/compact$/,
      );
      if (request.method === "POST" && compactOwnerMatch) {
        const body = parseCompactOwnerRequest(await readJsonBody(request));
        const result = await runtime.compactOwner(
          decodeURIComponent(compactOwnerMatch[1] ?? ""),
          body,
          { requestId },
        );
        jsonResponse(response, 200, result as CompactOwnerResponse);
        return;
      }

      const actionMatch = url.pathname.match(
        /^\/api\/actions\/([^/]+)\/respond$/,
      );
      if (request.method === "POST" && actionMatch) {
        const body = (await readJsonBody(request)) as ActionResponseRequest;
        const result = await runtime.respondAction(
          decodeURIComponent(actionMatch[1] ?? ""),
          body,
        );
        jsonResponse(response, 200, result as ActionResponseResult);
        return;
      }

      errorResponse(response, 404, "Not found");
    } catch (error) {
      const message =
        error instanceof AppServerRequestError
          ? formatAppServerError(error)
          : error instanceof Error
            ? error.message
            : "Coordinator request failed";
      await runtime.logHttpRequestFailure(
        requestId,
        request.method ?? "UNKNOWN",
        request.url ?? "/",
        error,
      );
      if (
        error instanceof RequestValidationError ||
        error instanceof ApprovalRulesValidationError
      ) {
        errorResponse(response, 400, "Invalid request body", message);
      } else if (error instanceof RequestBodyTooLargeError) {
        errorResponse(response, 413, message);
      } else if (error instanceof MessageImageStoreError) {
        const status =
          error.code === "too-large"
            ? 413
            : error.code === "unsupported"
              ? 415
              : error.code === "not-found"
                ? 404
                : 400;
        errorResponse(response, status, message);
      } else if (error instanceof URIError) {
        errorResponse(response, 400, "Invalid route parameter");
      } else if (error instanceof TimelinePageAnchorNotFoundError) {
        errorResponse(response, 409, "Timeline anchor not found", message);
      } else if (error instanceof ContextTargetNotFoundError) {
        errorResponse(response, 404, "Context target not found");
      } else if (error instanceof ArtifactProjectNotFoundError) {
        errorResponse(response, 404, "Project not found");
      } else if (error instanceof ProjectResourceProjectNotFoundError) {
        errorResponse(response, 404, "Project not found");
      } else if (error instanceof ProjectResourceError) {
        switch (error.code) {
          case "invalid-path":
            errorResponse(
              response,
              400,
              "Invalid project resource path",
              message,
            );
            break;
          case "unavailable":
            errorResponse(
              response,
              404,
              "Project resource unavailable",
              message,
            );
            break;
          case "unsupported":
            errorResponse(
              response,
              415,
              "Unsupported project resource",
              message,
            );
            break;
          case "changed":
            errorResponse(response, 409, "Project resource changed", message);
            break;
        }
      } else if (error instanceof ArtifactNotFoundError) {
        errorResponse(response, 404, "Artifact not found");
      } else if (error instanceof DiagnosticsReadError) {
        errorResponse(response, 500, "Coordinator diagnostics unavailable");
      } else if (error instanceof PromptCatalogConflictError) {
        errorResponse(response, 409, "Prompt changed since it was loaded");
      } else if (error instanceof GitError) {
        errorResponse(response, 409, "Project Git state changed", message);
      } else if (error instanceof WorkerPresetCatalogConflictError) {
        errorResponse(response, 409, error.message);
      } else if (error instanceof WorkerPresetNotFoundError) {
        errorResponse(response, 404, error.message);
      } else if (error instanceof WorkerPresetValidationError) {
        errorResponse(response, 400, "Invalid Worker preset", error.message);
      } else if (error instanceof MemoryDocumentUnavailableError) {
        errorResponse(response, 404, "Memory document unavailable");
      } else if (error instanceof McpUnauthorizedError) {
        errorResponse(response, 401, "MCP session is not authorized");
      } else {
        errorResponse(
          response,
          500,
          "Coordinator request failed",
          message,
          error instanceof AppServerRequestError
            ? error.requestOutcome
            : undefined,
        );
      }
    }
  });

  server.on("upgrade", (request, socket, head) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://127.0.0.1");
    } catch {
      rejectWebSocketUpgrade(socket, 400, "Invalid WebSocket request");
      return;
    }

    const terminalMatch = url.pathname.match(/^\/api\/terminals\/([^/]+)$/);
    if (request.method !== "GET" || !terminalMatch || url.search) {
      rejectWebSocketUpgrade(socket, 404, "Not found");
      return;
    }
    if (!hasSameOrigin(request)) {
      rejectWebSocketUpgrade(
        socket,
        403,
        "Terminal requests require same origin",
      );
      return;
    }

    let sessionId: TerminalSessionId;
    try {
      sessionId = decodeURIComponent(terminalMatch[1] ?? "");
    } catch {
      rejectWebSocketUpgrade(socket, 400, "Invalid terminal session ID");
      return;
    }

    terminalWebSocketServer.handleUpgrade(request, socket, head, (client) => {
      const sessionClients =
        terminalClientsBySession.get(sessionId) ?? new Set<WebSocket>();
      terminalClientsBySession.set(sessionId, sessionClients);
      sessionClients.add(client);
      let detach: () => void = () => {};
      let detached = false;
      const cleanup = () => {
        if (detached) return;
        detached = true;
        detach();
        sessionClients.delete(client);
        if (sessionClients.size === 0) {
          terminalClientsBySession.delete(sessionId);
        }
      };
      client.on("close", cleanup);

      try {
        detach = runtime.attachTerminalSession(sessionId, (message) => {
          if (client.readyState !== WebSocket.OPEN) return;
          client.send(JSON.stringify(message));
          if (message.type === "exit") {
            client.close(1000, "process exited");
          }
        });
      } catch (error) {
        cleanup();
        client.close(
          error instanceof TerminalSessionNotFoundError ? 4404 : 1011,
          "Terminal session unavailable",
        );
        return;
      }

      client.on("message", (data) => {
        let message: TerminalClientMessage;
        try {
          message = parseTerminalClientMessage(JSON.parse(data.toString()));
          runtime.handleTerminalClientMessage(sessionId, message);
        } catch (error) {
          client.close(
            error instanceof TerminalSessionNotFoundError ? 4404 : 1008,
            error instanceof TerminalSessionNotFoundError
              ? "Terminal session unavailable"
              : "Invalid terminal message",
          );
          return;
        }
        if (message.type === "close") {
          client.close(1000, "session closed");
        }
      });
    });
  });

  const host = options.host ?? "127.0.0.1";
  const port =
    options.port ?? parsePort(process.env.OWNERFLOW_COORDINATOR_PORT, 8787);
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(port, host, () => {
      server.off("error", rejectPromise);
      resolvePromise();
    });
  });

  const address = server.address();
  const boundPort =
    address && typeof address !== "string" ? address.port : port;
  const endpointHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  runtime.setMcpEndpoint(
    "http://" + endpointHost + ":" + boundPort + "/api/internal/mcp",
  );
  void runtime
    .start()
    .catch((error: unknown) => runtime.logBackgroundStartupFailure(error));

  let closePromise: Promise<void> | undefined;

  return {
    runtime,
    server,
    url: "http://" + host + ":" + boundPort,
    close: async () => {
      closePromise ??= (async () => {
        const webSocketsClosed = new Promise<void>((resolvePromise) =>
          terminalWebSocketServer.close(() => resolvePromise()),
        );
        for (const client of terminalWebSocketServer.clients) {
          client.terminate();
        }
        const serverClosed = new Promise<void>((resolvePromise) =>
          server.close(() => resolvePromise()),
        );
        await runtime.shutdown();
        await webSocketsClosed;
        await serverClosed;
      })();
      await closePromise;
    },
  };
}
