import type {
  ActionResponseRequest,
  ActionResponseResult,
  CompactOwnerRequest,
  CompactOwnerResponse,
  CloseWorkerRequest,
  CloseWorkerResponse,
  CloseProjectRequest,
  CloseProjectResponse,
  CloseTemporarySessionRequest,
  CloseTemporarySessionResponse,
  ConversationTimelinePage,
  CoordinatorEvent,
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
  ProjectResourceContentRequest,
  ProjectResourceConfirmationRequiredResponse,
  ProjectResourceListingResponse,
  ProjectDevelopmentStage,
  ProjectGitBranchesResponse,
  ProjectWorktreesResponse,
  RemoveProjectWorktreeRequest,
  RemoveProjectWorktreeResponse,
  UpdateProjectDefaultBranchResponse,
  OwnerDiffPreviewResponse,
  MergeOwnerToDefaultBranchRequest,
  MergeOwnerToDefaultBranchResponse,
  SyncSourceToOwnerResponse,
  MessageImageUploadResponse,
  UpdateProjectDevelopmentStageResponse,
  RepositoryInspectionRequest,
  RepositoryInspectionResponse,
  RemoveQueuedMessageResponse,
  RevertOwnerConversationRequest,
  RevertOwnerConversationResponse,
  RetryQueuedMessageResponse,
  SendMessageRequest,
  SendMessageResponse,
  SteerQueuedMessageAuthor,
  SteerQueuedMessagesRequest,
  SteerQueuedMessagesTarget,
  SteerQueuedMessagesResponse,
  SendTemporarySessionMessageRequest,
  SendTemporarySessionMessageResponse,
  ResumeTemporarySessionRequest,
  ResumeTemporarySessionResponse,
  StateEnvelope,
  SystemSettingsEnvelope,
  TimelinePageAnchor,
  UpdateApprovalRulesRequest,
  UpdateApprovalRulesResponse,
  UpdateAutomaticCommandApprovalRequest,
  UpdateAutomaticCommandApprovalResponse,
  WorkerApprovalRenderDiagnostic,
  UpdateOwnerModelRequest,
  UpdateOwnerModelResponse,
  WorkerInterruptResponse,
  WorkerSendResponse,
  ContextHistoryResponse,
  ContextSnapshotResponse,
  DiagnosticsResponse,
  PromptCatalogEnvelope,
  UpdatePromptRequest,
  UpdatePromptResponse,
  WorkerPresetCatalogEnvelope,
  WorkerPresetCreateRequest,
  WorkerPresetDraftConfirmRequest,
  WorkerPresetDeleteRequest,
  WorkerPresetMutationResponse,
  WorkerPresetResetRequest,
  WorkerPresetUpdateRequest,
  ArtifactListResponse,
  ArtifactReadResponse,
  OwnerTodoOperationResult,
  ApiErrorResponse,
  UpdateOwnerTodoRequest,
  CreateTerminalResponse,
  TerminalSessionId,
} from "./domain";
import { isAbsoluteLocalPath } from "./projectImageReference";

type ApiResult<T> = Promise<T>;

export class CoordinatorApiError extends Error {
  readonly requestOutcome?: ApiErrorResponse["requestOutcome"];

  constructor(
    message: string,
    requestOutcome?: ApiErrorResponse["requestOutcome"],
  ) {
    super(message);
    this.name = "CoordinatorApiError";
    this.requestOutcome = requestOutcome;
  }
}

export type ProjectResourceContentResult =
  | {
      kind: "confirmation-required";
      confirmation: ProjectResourceConfirmationRequiredResponse;
    }
  | { kind: "content"; blob: Blob; modifiedAt?: string };

function responseModifiedAt(response: Response): string | undefined {
  const header = response.headers.get("last-modified");
  if (!header) return undefined;
  const timestamp = new Date(header);
  return Number.isNaN(timestamp.getTime())
    ? undefined
    : timestamp.toISOString();
}

async function parseJsonResponse<T>(
  response: Response,
  fallbackMessage: string,
): Promise<T> {
  if (!response.ok) {
    let message = fallbackMessage;
    let requestOutcome: ApiErrorResponse["requestOutcome"];
    try {
      const error = (await response.json()) as ApiErrorResponse;
      message = error.detail
        ? [error.error, error.detail].filter(Boolean).join(": ")
        : (error.error ?? message);
      requestOutcome =
        error.requestOutcome === "rejected" ||
        error.requestOutcome === "uncertain"
          ? error.requestOutcome
          : undefined;
    } catch {
      const text = await response.text();
      if (text) {
        message = text;
      }
    }
    throw new CoordinatorApiError(message, requestOutcome);
  }
  return (await response.json()) as T;
}

async function getJson<T>(
  path: string,
  fallbackMessage: string,
  signal?: AbortSignal,
  cache?: RequestCache,
  headers?: Record<string, string>,
): ApiResult<T> {
  return parseJsonResponse<T>(
    await fetch(path, {
      headers: { "x-ownerflow-activity-details": "lazy", ...headers },
      signal,
      ...(cache ? { cache } : {}),
    }),
    fallbackMessage,
  );
}

async function requestJson<T>(
  path: string,
  body?: unknown,
  method = "POST",
  headers?: Record<string, string>,
): ApiResult<T> {
  const response = await fetch(path, {
    method,
    headers: {
      "x-ownerflow-activity-details": "lazy",
      ...headers,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  return parseJsonResponse<T>(response, "Request failed");
}

export async function fetchCoordinatorState(): ApiResult<StateEnvelope> {
  return getJson<StateEnvelope>(
    "/api/state",
    "Failed to load Coordinator state",
    undefined,
    "no-cache",
    { "x-ownerflow-timeline": "paged" },
  );
}

export function createTerminalSession(): ApiResult<CreateTerminalResponse> {
  return requestJson<CreateTerminalResponse>("/api/terminals");
}

export function closeTerminalSession(
  sessionId: TerminalSessionId,
): ApiResult<{ closed: boolean }> {
  return requestJson<{ closed: boolean }>(
    "/api/terminals/" + encodeURIComponent(sessionId) + "/close",
  );
}

export interface FetchConversationTimelineRequest extends TimelinePageAnchor {
  conversationId: string;
  projectId?: string;
  sessionId?: string;
  page: number;
}

export async function fetchConversationTimeline(
  request: FetchConversationTimelineRequest,
  signal?: AbortSignal,
): ApiResult<ConversationTimelinePage> {
  const query = new URLSearchParams({
    conversationId: request.conversationId,
    page: String(request.page),
  });
  if (request.projectId) query.set("projectId", request.projectId);
  if (request.sessionId) query.set("sessionId", request.sessionId);
  if (request.beforeItemId) query.set("beforeItemId", request.beforeItemId);
  if (request.afterItemId) query.set("afterItemId", request.afterItemId);
  return getJson<ConversationTimelinePage>(
    "/api/conversation-timeline?" + query.toString(),
    "Failed to load conversation page",
    signal,
    "no-cache",
  );
}

export async function reportWorkerApprovalRender(
  diagnostic: WorkerApprovalRenderDiagnostic,
): Promise<void> {
  try {
    await requestJson<{ accepted: boolean }>(
      "/api/diagnostics/worker-approval-render",
      diagnostic,
    );
  } catch {
    // Diagnostics must not interfere with the approval UI.
  }
}

export async function fetchActivityDetail(
  url: string,
  signal: AbortSignal,
): ApiResult<{ detail?: string }> {
  return getJson(url, "Failed to load activity details", signal);
}

export async function repairCoordinatorRecovery(): ApiResult<StateEnvelope> {
  return requestJson<StateEnvelope>("/api/recovery/repair", {}, "POST", {
    "x-ownerflow-timeline": "paged",
  });
}

export async function fetchCoordinatorSettings(): ApiResult<SystemSettingsEnvelope> {
  return getJson<SystemSettingsEnvelope>(
    "/api/settings",
    "Failed to load System Settings",
  );
}

export async function updateApprovalRules(
  request: UpdateApprovalRulesRequest,
): ApiResult<UpdateApprovalRulesResponse> {
  return requestJson<UpdateApprovalRulesResponse>(
    "/api/settings/approval-rules",
    request,
    "PUT",
  );
}

export async function updateAutomaticCommandApproval(
  request: UpdateAutomaticCommandApprovalRequest,
): ApiResult<UpdateAutomaticCommandApprovalResponse> {
  return requestJson<UpdateAutomaticCommandApprovalResponse>(
    "/api/settings/command-approval-mode",
    request,
    "PUT",
  );
}

export async function fetchPromptCatalog(): ApiResult<PromptCatalogEnvelope> {
  return getJson<PromptCatalogEnvelope>(
    "/api/prompts",
    "Failed to load OwnerFlow prompts",
  );
}

export async function updatePrompt(
  promptId: string,
  request: UpdatePromptRequest,
): ApiResult<UpdatePromptResponse> {
  return requestJson<UpdatePromptResponse>(
    "/api/prompts/" + encodeURIComponent(promptId),
    request,
  );
}

export async function fetchWorkerPresetCatalog(): ApiResult<WorkerPresetCatalogEnvelope> {
  return getJson("/api/worker-presets", "Failed to load Worker presets");
}

export async function createWorkerPresetRecord(
  request: WorkerPresetCreateRequest,
): ApiResult<WorkerPresetMutationResponse> {
  return requestJson("/api/worker-presets", request);
}

export async function confirmWorkerPresetDraft(
  id: string,
  request: WorkerPresetDraftConfirmRequest,
): ApiResult<WorkerPresetMutationResponse> {
  return requestJson(
    "/api/worker-presets/pending/" + encodeURIComponent(id) + "/confirm",
    request,
  );
}

export async function updateWorkerPresetRecord(
  currentName: string,
  request: WorkerPresetUpdateRequest,
): ApiResult<WorkerPresetMutationResponse> {
  return requestJson(
    "/api/worker-presets/" + encodeURIComponent(currentName),
    request,
    "PUT",
  );
}

export async function deleteWorkerPresetRecord(
  name: string,
  request: WorkerPresetDeleteRequest,
): ApiResult<WorkerPresetMutationResponse> {
  return requestJson(
    "/api/worker-presets/" + encodeURIComponent(name),
    request,
    "DELETE",
  );
}

export async function resetWorkerPresetRecord(
  seedId: string,
  request: WorkerPresetResetRequest = {},
): ApiResult<WorkerPresetMutationResponse> {
  return requestJson(
    "/api/worker-presets/seeds/" + encodeURIComponent(seedId) + "/reset",
    request,
  );
}

export async function fetchProjectMemoryDocument(
  projectId: string,
  documentId: string,
): ApiResult<ProjectMemoryDocumentResponse> {
  return getJson<ProjectMemoryDocumentResponse>(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/memory/" +
      encodeURIComponent(documentId),
    "Failed to load document",
  );
}

export async function fetchProjectResourceListing(
  projectId: string,
  path: string,
): ApiResult<ProjectResourceListingResponse> {
  const query = new URLSearchParams({ path });
  return getJson<ProjectResourceListingResponse>(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/resources?" +
      query.toString(),
    "Failed to load project resources",
  );
}

export async function fetchProjectResourceContent(
  projectId: string,
  request: ProjectResourceContentRequest,
): ApiResult<ProjectResourceContentResult> {
  const query = new URLSearchParams({ path: request.path });
  const resourceKind = isAbsoluteLocalPath(request.path) ? "image" : "content";
  if (request.confirmedSizeBytes !== undefined) {
    query.set("confirmedSizeBytes", String(request.confirmedSizeBytes));
  }
  const response = await fetch(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/resources/" +
      resourceKind +
      "?" +
      query.toString(),
    { headers: { "x-ownerflow-activity-details": "lazy" } },
  );
  if (!response.ok) {
    await parseJsonResponse<never>(response, "Failed to load project resource");
    throw new CoordinatorApiError("Failed to load project resource");
  }
  if (response.headers.get("content-type")?.startsWith("application/json")) {
    return {
      kind: "confirmation-required",
      confirmation:
        (await response.json()) as ProjectResourceConfirmationRequiredResponse,
    };
  }
  return {
    kind: "content",
    blob: await response.blob(),
    modifiedAt: responseModifiedAt(response),
  };
}

export async function fetchProjectTextReferenceContent(
  projectId: string,
  request: ProjectResourceContentRequest,
): ApiResult<ProjectResourceContentResult> {
  const query = new URLSearchParams({ path: request.path });
  if (request.confirmedSizeBytes !== undefined) {
    query.set("confirmedSizeBytes", String(request.confirmedSizeBytes));
  }
  const response = await fetch(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/resources/text?" +
      query.toString(),
    { headers: { "x-ownerflow-activity-details": "lazy" } },
  );
  if (!response.ok) {
    await parseJsonResponse<never>(response, "Failed to load project resource");
    throw new CoordinatorApiError("Failed to load project resource");
  }
  if (response.headers.get("content-type")?.startsWith("application/json")) {
    return {
      kind: "confirmation-required",
      confirmation:
        (await response.json()) as ProjectResourceConfirmationRequiredResponse,
    };
  }
  return {
    kind: "content",
    blob: await response.blob(),
    modifiedAt: responseModifiedAt(response),
  };
}

export async function fetchOwnerContext(
  ownerId: string,
  refresh = false,
): ApiResult<ContextSnapshotResponse> {
  return getJson(
    "/api/owners/" +
      encodeURIComponent(ownerId) +
      "/context" +
      (refresh ? "?refresh=true" : ""),
    "Failed to load Owner context",
  );
}

export async function fetchWorkerContext(
  workerId: string,
  refresh = false,
): ApiResult<ContextSnapshotResponse> {
  return getJson(
    "/api/workers/" +
      encodeURIComponent(workerId) +
      "/context" +
      (refresh ? "?refresh=true" : ""),
    "Failed to load Worker context",
  );
}

export async function fetchTemporarySessionContext(
  sessionId: string,
  refresh = false,
): ApiResult<ContextSnapshotResponse> {
  return getJson(
    "/api/temporary-sessions/" +
      encodeURIComponent(sessionId) +
      "/context" +
      (refresh ? "?refresh=true" : ""),
    "Failed to load temporary session context",
  );
}

export async function fetchOwnerContextHistory(
  ownerId: string,
): ApiResult<ContextHistoryResponse> {
  return getJson(
    "/api/owners/" + encodeURIComponent(ownerId) + "/context/history",
    "Failed to load stored history",
  );
}

export async function fetchWorkerContextHistory(
  workerId: string,
): ApiResult<ContextHistoryResponse> {
  return getJson(
    "/api/workers/" + encodeURIComponent(workerId) + "/context/history",
    "Failed to load stored history",
  );
}

export async function fetchTemporarySessionContextHistory(
  sessionId: string,
): ApiResult<ContextHistoryResponse> {
  return getJson(
    "/api/temporary-sessions/" +
      encodeURIComponent(sessionId) +
      "/context/history",
    "Failed to load stored history",
  );
}

export async function fetchDiagnostics(
  filters: {
    limit?: number;
    projectId?: string;
    ownerId?: string;
    sessionId?: string;
    threadId?: string;
  } = {},
): ApiResult<DiagnosticsResponse> {
  const query = new URLSearchParams();
  query.set("limit", String(filters.limit ?? 100));
  for (const key of [
    "projectId",
    "ownerId",
    "sessionId",
    "threadId",
  ] as const) {
    if (filters[key]) {
      query.set(key, filters[key]);
    }
  }
  return getJson(
    "/api/diagnostics?" + query.toString(),
    "Failed to load diagnostics",
  );
}

export async function inspectRepository(
  request: RepositoryInspectionRequest,
): ApiResult<RepositoryInspectionResponse> {
  return requestJson<RepositoryInspectionResponse>(
    "/api/repositories/inspect",
    request,
  );
}

export async function importProject(
  request: ImportProjectRequest,
): ApiResult<ImportProjectResponse> {
  return requestJson<ImportProjectResponse>("/api/projects/import", request);
}

export async function closeProject(
  projectId: string,
  request: CloseProjectRequest,
): ApiResult<CloseProjectResponse> {
  return requestJson<CloseProjectResponse>(
    "/api/projects/" + encodeURIComponent(projectId) + "/close",
    request,
  );
}

export async function createOwner(
  projectId: string,
  request: CreateOwnerRequest,
): ApiResult<CreateOwnerResponse> {
  return requestJson<CreateOwnerResponse>(
    "/api/projects/" + encodeURIComponent(projectId) + "/owners",
    request,
  );
}

export async function sendMessage(
  ownerId: string,
  request: SendMessageRequest,
): ApiResult<SendMessageResponse> {
  return requestJson<SendMessageResponse>(
    "/api/owners/" + encodeURIComponent(ownerId) + "/messages",
    request,
  );
}

export async function sendWorkerMessage(
  workerId: string,
  request: SendMessageRequest,
): ApiResult<WorkerSendResponse> {
  return requestJson<WorkerSendResponse>(
    "/api/workers/" + encodeURIComponent(workerId) + "/messages",
    request,
  );
}

export async function steerQueuedMessages(
  target: SteerQueuedMessagesTarget,
  author?: SteerQueuedMessageAuthor,
): ApiResult<SteerQueuedMessagesResponse> {
  const path =
    target.kind === "temporary-session"
      ? "/api/temporary-sessions/" + encodeURIComponent(target.id)
      : target.kind === "worker"
        ? "/api/workers/" + encodeURIComponent(target.id)
        : "/api/owners/" + encodeURIComponent(target.id);
  return requestJson<SteerQueuedMessagesResponse>(
    path + "/messages/steer-queue",
    {
      ...(target.kind === "temporary-session"
        ? {}
        : { projectId: target.projectId }),
      ...(author ? { author } : {}),
    } satisfies SteerQueuedMessagesRequest,
  );
}

export async function retryQueuedMessage(
  target: SteerQueuedMessagesTarget,
  clientUserMessageId: string,
): ApiResult<RetryQueuedMessageResponse> {
  const path =
    target.kind === "temporary-session"
      ? "/api/temporary-sessions/" + encodeURIComponent(target.id)
      : target.kind === "worker"
        ? "/api/workers/" + encodeURIComponent(target.id)
        : "/api/owners/" + encodeURIComponent(target.id);
  return requestJson<RetryQueuedMessageResponse>(
    path + "/messages/" + encodeURIComponent(clientUserMessageId) + "/retry",
    target.kind === "temporary-session"
      ? undefined
      : { projectId: target.projectId },
  );
}

export async function removeQueuedMessage(
  target: SteerQueuedMessagesTarget,
  clientUserMessageId: string,
): ApiResult<RemoveQueuedMessageResponse> {
  const path =
    target.kind === "temporary-session"
      ? "/api/temporary-sessions/" + encodeURIComponent(target.id)
      : target.kind === "worker"
        ? "/api/workers/" + encodeURIComponent(target.id)
        : "/api/owners/" + encodeURIComponent(target.id);
  return requestJson<RemoveQueuedMessageResponse>(
    path + "/messages/" + encodeURIComponent(clientUserMessageId) + "/remove",
    target.kind === "temporary-session"
      ? undefined
      : { projectId: target.projectId },
  );
}

export async function resendAcceptedMessage(
  target: SteerQueuedMessagesTarget,
  clientUserMessageId: string,
): ApiResult<SendMessageResponse> {
  const path =
    target.kind === "temporary-session"
      ? "/api/temporary-sessions/" + encodeURIComponent(target.id)
      : target.kind === "worker"
        ? "/api/workers/" + encodeURIComponent(target.id)
        : "/api/owners/" + encodeURIComponent(target.id);
  return requestJson<SendMessageResponse>(
    path + "/messages/" + encodeURIComponent(clientUserMessageId) + "/resend",
    target.kind === "temporary-session"
      ? undefined
      : { projectId: target.projectId },
  );
}

export async function interruptOwner(
  ownerId: string,
): ApiResult<InterruptOwnerResponse> {
  return requestJson<InterruptOwnerResponse>(
    "/api/owners/" + encodeURIComponent(ownerId) + "/interrupt",
  );
}

export async function interruptWorker(
  workerId: string,
): ApiResult<WorkerInterruptResponse> {
  return requestJson<WorkerInterruptResponse>(
    "/api/workers/" + encodeURIComponent(workerId) + "/interrupt",
  );
}

export async function closeWorker(
  workerId: string,
  request: CloseWorkerRequest,
): ApiResult<CloseWorkerResponse> {
  return requestJson<CloseWorkerResponse>(
    "/api/workers/" + encodeURIComponent(workerId) + "/close",
    request,
  );
}

export async function fetchProjectArtifacts(
  projectId: string,
  options: { ownerId?: string; workerName?: string; archived?: boolean } = {},
): ApiResult<ArtifactListResponse> {
  const query = new URLSearchParams();
  if (options.ownerId) query.set("ownerId", options.ownerId);
  if (options.workerName) query.set("workerName", options.workerName);
  if (options.archived !== undefined) {
    query.set("archived", String(options.archived));
  }
  const suffix = query.toString();
  return getJson<ArtifactListResponse>(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/artifacts" +
      (suffix ? "?" + suffix : ""),
    "Failed to load artifacts",
  );
}

export async function updateProjectDevelopmentStage(
  projectId: string,
  developmentStage: ProjectDevelopmentStage | null,
): ApiResult<UpdateProjectDevelopmentStageResponse> {
  return requestJson<UpdateProjectDevelopmentStageResponse>(
    "/api/projects/" + encodeURIComponent(projectId) + "/development-stage",
    { developmentStage },
    "PUT",
  );
}

export async function fetchProjectGitBranches(
  projectId: string,
): ApiResult<ProjectGitBranchesResponse> {
  return getJson<ProjectGitBranchesResponse>(
    "/api/projects/" + encodeURIComponent(projectId) + "/git/branches",
    "Failed to load local branches",
  );
}

export async function fetchProjectWorktrees(
  projectId: string,
): ApiResult<ProjectWorktreesResponse> {
  return getJson<ProjectWorktreesResponse>(
    "/api/projects/" + encodeURIComponent(projectId) + "/git/worktrees",
    "Failed to inspect project worktrees",
    undefined,
    "no-store",
  );
}

export async function removeProjectWorktree(
  projectId: string,
  request: RemoveProjectWorktreeRequest,
): ApiResult<RemoveProjectWorktreeResponse> {
  return requestJson<RemoveProjectWorktreeResponse>(
    "/api/projects/" + encodeURIComponent(projectId) + "/git/worktrees/remove",
    request,
  );
}

export async function updateProjectDefaultBranch(
  projectId: string,
  defaultBranch: string,
): ApiResult<UpdateProjectDefaultBranchResponse> {
  return requestJson<UpdateProjectDefaultBranchResponse>(
    "/api/projects/" + encodeURIComponent(projectId) + "/git/default-branch",
    { defaultBranch },
    "PUT",
  );
}

export async function fetchOwnerDiffPreview(
  projectId: string,
  ownerId: string,
): ApiResult<OwnerDiffPreviewResponse> {
  return getJson<OwnerDiffPreviewResponse>(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/git/owners/" +
      encodeURIComponent(ownerId) +
      "/diff",
    "Failed to load Owner diff",
  );
}

export async function fetchOwnerCheckoutChanges(
  projectId: string,
  ownerId: string,
): ApiResult<OwnerCheckoutChangesResponse> {
  return getJson<OwnerCheckoutChangesResponse>(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/git/owners/" +
      encodeURIComponent(ownerId) +
      "/changes",
    "Failed to load project checkout changes",
  );
}

export async function mergeOwnerToDefaultBranch(
  projectId: string,
  ownerId: string,
  request: MergeOwnerToDefaultBranchRequest,
): ApiResult<MergeOwnerToDefaultBranchResponse> {
  return requestJson<MergeOwnerToDefaultBranchResponse>(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/git/owners/" +
      encodeURIComponent(ownerId) +
      "/merge",
    request,
  );
}

export async function syncSourceToOwner(
  projectId: string,
  ownerId: string,
): ApiResult<SyncSourceToOwnerResponse> {
  return requestJson<SyncSourceToOwnerResponse>(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/git/owners/" +
      encodeURIComponent(ownerId) +
      "/sync",
    {},
  );
}

export async function fetchArtifact(
  projectId: string,
  ownerId: string,
  reference: string,
): ApiResult<ArtifactReadResponse> {
  const query = new URLSearchParams({
    ownerId,
    reference,
  });
  return getJson<ArtifactReadResponse>(
    "/api/projects/" +
      encodeURIComponent(projectId) +
      "/artifacts/read?" +
      query.toString(),
    "Failed to load artifact",
  );
}

export async function updateOwnerModel(
  ownerId: string,
  request: UpdateOwnerModelRequest,
): ApiResult<UpdateOwnerModelResponse> {
  return requestJson<UpdateOwnerModelResponse>(
    "/api/owners/" + encodeURIComponent(ownerId) + "/model",
    request,
  );
}

export async function fetchOwnerTodos(
  ownerId: string,
  projectId?: string,
): ApiResult<OwnerTodoOperationResult> {
  const path = "/api/owners/" + encodeURIComponent(ownerId) + "/todos";
  const query = new URLSearchParams();
  if (projectId !== undefined) query.set("projectId", projectId);
  const queryString = query.toString();
  return getJson<OwnerTodoOperationResult>(
    path + (queryString ? "?" + queryString : ""),
    "Failed to load Owner To-do list",
  );
}

export async function updateOwnerTodo(
  ownerId: string,
  todoId: number,
  request: UpdateOwnerTodoRequest,
  projectId?: string,
): ApiResult<OwnerTodoOperationResult> {
  const path =
    "/api/owners/" +
    encodeURIComponent(ownerId) +
    "/todos/" +
    encodeURIComponent(String(todoId));
  const query = new URLSearchParams();
  if (projectId !== undefined) query.set("projectId", projectId);
  const queryString = query.toString();
  return requestJson<OwnerTodoOperationResult>(
    path + (queryString ? "?" + queryString : ""),
    request,
    "PATCH",
  );
}

export async function deleteOwner(
  ownerId: string,
  request: DeleteOwnerRequest,
): ApiResult<DeleteOwnerResponse> {
  return requestJson<DeleteOwnerResponse>(
    "/api/owners/" + encodeURIComponent(ownerId) + "/delete",
    request,
  );
}

export async function fetchOwnerDeletionWorktreeStatus(
  ownerId: string,
): ApiResult<OwnerDeletionWorktreeStatusResponse> {
  return getJson<OwnerDeletionWorktreeStatusResponse>(
    "/api/owners/" + encodeURIComponent(ownerId) + "/delete-status",
    "Failed to inspect Owner worktree",
    undefined,
    "no-store",
  );
}

export async function revertOwnerConversation(
  ownerId: string,
  request: RevertOwnerConversationRequest,
): ApiResult<RevertOwnerConversationResponse> {
  return requestJson<RevertOwnerConversationResponse>(
    "/api/owners/" + encodeURIComponent(ownerId) + "/conversation/revert",
    request,
  );
}

export async function compactOwner(
  ownerId: string,
  request: CompactOwnerRequest,
): ApiResult<CompactOwnerResponse> {
  return requestJson<CompactOwnerResponse>(
    "/api/owners/" + encodeURIComponent(ownerId) + "/compact",
    request,
  );
}

export async function compactWorker(
  workerId: string,
  request: CompactOwnerRequest,
): ApiResult<CompactOwnerResponse> {
  return requestJson<CompactOwnerResponse>(
    "/api/workers/" + encodeURIComponent(workerId) + "/compact",
    request,
  );
}

export async function createTemporarySession(
  request: CreateTemporarySessionRequest,
): ApiResult<CreateTemporarySessionResponse> {
  return requestJson<CreateTemporarySessionResponse>(
    "/api/temporary-sessions",
    request,
  );
}

export async function sendTemporarySessionMessage(
  sessionId: string,
  request: SendTemporarySessionMessageRequest,
): ApiResult<SendTemporarySessionMessageResponse> {
  return requestJson<SendTemporarySessionMessageResponse>(
    "/api/temporary-sessions/" + encodeURIComponent(sessionId) + "/messages",
    request,
  );
}

export function conversationMessageImageUrl(
  conversationId: string,
  imageId: string,
): string {
  return (
    "/api/conversations/" +
    encodeURIComponent(conversationId) +
    "/images/" +
    encodeURIComponent(imageId)
  );
}

export async function uploadConversationMessageImage(
  conversationId: string,
  imageId: string,
  blob: Blob,
): ApiResult<MessageImageUploadResponse> {
  return parseJsonResponse(
    await fetch(conversationMessageImageUrl(conversationId, imageId), {
      method: "POST",
      headers: { "content-type": blob.type || "application/octet-stream" },
      body: blob,
    }),
    "Message image upload failed",
  );
}

export async function interruptTemporarySession(
  sessionId: string,
): ApiResult<InterruptTemporarySessionResponse> {
  return requestJson<InterruptTemporarySessionResponse>(
    "/api/temporary-sessions/" + encodeURIComponent(sessionId) + "/interrupt",
  );
}

export async function closeTemporarySession(
  sessionId: string,
  request: CloseTemporarySessionRequest,
): ApiResult<CloseTemporarySessionResponse> {
  return requestJson<CloseTemporarySessionResponse>(
    "/api/temporary-sessions/" + encodeURIComponent(sessionId) + "/close",
    request,
  );
}

export async function resumeTemporarySession(
  sessionId: string,
  request: ResumeTemporarySessionRequest,
): ApiResult<ResumeTemporarySessionResponse> {
  return requestJson<ResumeTemporarySessionResponse>(
    "/api/temporary-sessions/" + encodeURIComponent(sessionId) + "/resume",
    request,
  );
}

export async function respondAction(
  actionId: string,
  request: ActionResponseRequest,
): ApiResult<ActionResponseResult> {
  return requestJson<ActionResponseResult>(
    "/api/actions/" + encodeURIComponent(actionId) + "/respond",
    request,
  );
}

export interface CoordinatorStreamHandlers {
  onReady: (revision: number, generation?: number) => void;
  onEvent: (event: CoordinatorEvent, generation?: number) => void;
  onError: (detail: string) => void;
}

const STREAM_DISCONNECT_NOTICE_DELAY_MS = 3_000;

export function openCoordinatorEventStream(
  handlers: CoordinatorStreamHandlers,
): () => void {
  let source: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let disconnectNoticeTimer: ReturnType<typeof setTimeout> | undefined;
  let disconnectNoticeShown = false;
  let closed = false;
  let reconnectAttempt = 0;
  let streamGeneration = 0;

  const connect = () => {
    if (closed) {
      return;
    }
    const generation = ++streamGeneration;
    const nextSource = new EventSource(
      "/api/events?activityDetails=lazy&timeline=paged",
    );
    source = nextSource;

    nextSource.addEventListener("ready", (event) => {
      if (closed || source !== nextSource) {
        return;
      }
      reconnectAttempt = 0;
      if (disconnectNoticeTimer !== undefined) {
        clearTimeout(disconnectNoticeTimer);
        disconnectNoticeTimer = undefined;
      }
      disconnectNoticeShown = false;
      const detail = JSON.parse((event as MessageEvent<string>).data) as {
        revision?: number;
      };
      handlers.onReady(
        typeof detail.revision === "number" ? detail.revision : 0,
        generation,
      );
    });

    nextSource.addEventListener("update", (event) => {
      if (closed || source !== nextSource) {
        return;
      }
      const detail = JSON.parse(
        (event as MessageEvent<string>).data,
      ) as CoordinatorEvent;
      handlers.onEvent(detail, generation);
    });

    nextSource.onerror = () => {
      if (closed || source !== nextSource) {
        return;
      }
      source = null;
      nextSource.close();
      if (!disconnectNoticeShown && disconnectNoticeTimer === undefined) {
        disconnectNoticeTimer = setTimeout(() => {
          disconnectNoticeTimer = undefined;
          if (!closed) {
            disconnectNoticeShown = true;
            handlers.onError("Coordinator event stream disconnected");
          }
        }, STREAM_DISCONNECT_NOTICE_DELAY_MS);
      }
      const delay = Math.min(1000 * 2 ** reconnectAttempt, 10_000);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        connect();
      }, delay);
    };
  };

  connect();

  return () => {
    closed = true;
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    if (disconnectNoticeTimer !== undefined) {
      clearTimeout(disconnectNoticeTimer);
      disconnectNoticeTimer = undefined;
    }
    source?.close();
    source = null;
  };
}
