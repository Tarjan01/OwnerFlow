import { randomUUID } from "node:crypto";
import { validateProtocolCompactionTokenLimit } from "@ownerflow/agent-protocol";
import type {
  ArtifactArchiveMetadata,
  ArtifactDocumentMetadata,
  CloseWorkerRequest,
  CloseWorkerResponse,
  CreateWorkerRequest,
  CreateWorkerResponse,
  DiagnosticsRecord,
  Message,
  MessageSource,
  PersistedQueuedMessageV1,
  Project,
  SendMessageRequest,
  SendMessageResponse,
  SteerQueuedMessageAuthor,
  WorkerInterruptResponse,
  WorkerReadMessage,
  WorkerPreset,
  WorkerPresetSummary,
} from "@ownerflow/shared";
import {
  OWNER_MCP_TOOL_NAMES,
  summarizeCommands,
  WORKER_MCP_TOOL_NAMES,
} from "@ownerflow/shared";
import {
  formatAppServerError,
  redactAppServerErrorText,
} from "../app-server/client";
import { ArtifactReferenceCollisionError } from "../artifacts/store";
import type { ArtifactListEntry } from "../artifacts/service";
import { getMcpServerLaunchSpec, MCP_SERVER_NAME } from "../mcpServer";
import {
  projectMemoryDocumentPath,
  type MemoryOperationResult,
} from "../memory/store";
import type {
  DocumentCreateInput,
  DocumentExecutionInput,
  DocumentOperationResult,
} from "../document/types";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type { ProjectOperationHandle } from "../project/lifecycle";
import {
  clipText,
  getArray,
  getNumber,
  getRecord,
  getString,
  isRecord,
  normalizeRequestId,
  type JsonRecord,
} from "../support/json";
import { fileChangePath } from "../app-server/protocol";
import { findConversation, isProjectOpen } from "../project/state";
import { workerReportExtras, workerTurnMessageId } from "../worker/terminal";
import { summarizeWorker, workerTurnItemsViewError } from "../worker/state";
import {
  OWNER_TODO_OPERATIONS,
  type OwnerTodoExecutionRequest,
  type OwnerTodoOperation,
  type OwnerTodoOperationResult,
} from "../todo/store";
import type {
  WorkerInterruptContext,
  WorkerSendContext,
} from "../worker/controller";

export class McpUnauthorizedError extends Error {
  constructor() {
    super("MCP session is not authorized");
    this.name = "McpUnauthorizedError";
  }
}

function memoryOperationPathForLog(path?: string): string | undefined {
  if (!path) return undefined;
  const parts = path.split("/");
  if (
    (path !== "AGENTS.md" && !path.startsWith("FlowMemory/")) ||
    parts.some((part) => !part || part === "." || part === "..") ||
    redactAppServerErrorText(path) !== path
  ) {
    return undefined;
  }
  return path;
}

function isOwnerTodoOperation(value: unknown): value is OwnerTodoOperation {
  return (OWNER_TODO_OPERATIONS as readonly unknown[]).includes(value);
}

function queuedSender(record: PersistedQueuedMessageV1): {
  label: string;
  kind: "user" | "worker";
  workerId?: string;
  workerName?: string;
} {
  if (record.sender?.kind === "worker") {
    return {
      label: `Worker ${record.sender.name}`,
      kind: "worker",
      ...(record.sender.workerId ? { workerId: record.sender.workerId } : {}),
      workerName: record.sender.name,
    };
  }
  return { label: "User", kind: "user" };
}

function queuedFor(createdAt: string, now: Date): string {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return "unknown time ago";
  const minutes = Math.max(0, Math.floor((now.getTime() - created) / 60_000));
  return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
}

function summarizeQueuedBody(body: string): string {
  const chars = Array.from(body);
  return chars.length > 40 ? chars.slice(0, 39).join("") + "…" : body;
}

export interface McpBinding {
  projectId: string;
  ownerId: string;
  agentId: string;
  threadId: string;
  kind: "owner" | "worker";
  lastWorkerReads: Map<
    string,
    {
      output?: WorkerOutput;
      report?: Pick<PersistedQueuedMessageV1, "clientUserMessageId" | "body">;
    }
  >;
}

interface McpBindingHandle {
  register(threadId: string): void;
  discard(): void;
}

export interface McpBindingLease {
  config: JsonRecord;
  handle: McpBindingHandle;
}

export interface McpBridgeControllerHost {
  getProject(projectId: string): Project | undefined;
  sameFilesystemRoot(left: string, right: string): Promise<boolean>;
  readThread(threadId: string): Promise<unknown>;
  takeQueuedWorkerMessages(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<PersistedQueuedMessageV1[]>;
  listQueuedOwnerMessages(
    projectId: string,
    ownerId: string,
  ): PersistedQueuedMessageV1[];
  steerQueuedOwnerMessages(
    projectId: string,
    ownerId: string,
    author?: SteerQueuedMessageAuthor,
  ): Promise<SendMessageResponse[]>;
  now?(): Date;

  memory: {
    list(projectId: string): Promise<MemoryOperationResult>;
    commit(projectId: string): Promise<MemoryOperationResult>;
  };
  todo: {
    execute(
      input: OwnerTodoExecutionRequest,
    ): Promise<OwnerTodoOperationResult>;
  };
  documents: {
    execute(input: DocumentExecutionInput): Promise<DocumentOperationResult>;
    create(input: DocumentCreateInput): Promise<DocumentOperationResult>;
  };

  createWorker(
    projectId: string,
    ownerId: string,
    request: CreateWorkerRequest,
    context?: WorkerSendContext,
  ): Promise<CreateWorkerResponse>;
  listWorkerPresets(): Promise<WorkerPreset[]>;
  sendWorkerMessage(
    workerId: string,
    request: SendMessageRequest,
    context?: { sender: MessageSource },
  ): Promise<Pick<SendMessageResponse, "accepted" | "queued" | "error">>;
  interruptWorker(
    projectId: string,
    workerId: string,
    context?: WorkerInterruptContext,
  ): Promise<WorkerInterruptResponse>;
  closeWorker(
    projectId: string,
    workerId: string,
    request: CloseWorkerRequest,
    context?: WorkerSendContext,
  ): Promise<CloseWorkerResponse>;
  notifyOwnerFromWorker(
    projectId: string,
    workerId: string,
    message: string,
  ): Promise<{ accepted: true }>;
  submitArtifact(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
    path: string,
  ): Promise<ArtifactDocumentMetadata>;
  listArtifacts(
    projectId: string,
    ownerId: string,
    workerName: string | undefined,
    archived: boolean,
  ): Promise<ArtifactListEntry[]>;
  missingArchivedArtifactReferences(
    projectId: string,
    ownerId: string,
    metadata: readonly ArtifactArchiveMetadata[],
  ): Promise<Set<string>>;
  assertProjectLifecycleAllowsMcp(
    projectId: string,
    activeTurnId: string | undefined,
  ): void;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(operation: ProjectOperationHandle): void;
  log(record: CoordinatorLogRecord): Promise<void>;
}

type McpWorkerOperation =
  | "create_worker"
  | "worker_list"
  | "worker_preset_list"
  | "worker_read"
  | "worker_send"
  | "worker_interrupt"
  | "worker_close"
  | "worker_notify_owner";
type McpArtifactOperation = "artifact_submit" | "artifact_list";

const WORKER_MCP_TEXT_LIMIT = 100;

function clipMcpText(value: string, limit: number): string {
  const codePoints = Array.from(value);
  return codePoints.length > limit
    ? codePoints.slice(0, limit).join("") + "…"
    : value;
}

function getJsonObject(value: unknown): JsonRecord | undefined {
  return Array.isArray(value) ? undefined : getRecord(value);
}

function workerNotificationTextAcceptance(
  result: JsonRecord | undefined,
): boolean | undefined {
  const content = getArray(result?.content);
  if (content?.length !== 1) {
    return undefined;
  }
  const textContent = getJsonObject(content[0]);
  if (textContent?.type !== "text") {
    return undefined;
  }
  const text = getString(textContent.text);
  if (text === undefined) {
    return undefined;
  }
  try {
    const parsed = getJsonObject(JSON.parse(text));
    return typeof parsed?.accepted === "boolean" ? parsed.accepted : undefined;
  } catch {
    return undefined;
  }
}

function successfulWorkerNotificationMessage(
  item: JsonRecord,
): string | undefined {
  if (
    item.server !== MCP_SERVER_NAME ||
    item.tool !== "worker_notify_owner" ||
    item.status !== "completed"
  ) {
    return undefined;
  }
  const result = getJsonObject(item.result);
  const structuredContent = getJsonObject(result?.structuredContent);
  if (
    (item.error !== undefined && item.error !== null) ||
    result?.isError === true
  ) {
    return undefined;
  }
  const structuredAcceptance =
    typeof structuredContent?.accepted === "boolean"
      ? structuredContent.accepted
      : undefined;
  const textAcceptance = workerNotificationTextAcceptance(result);
  if (
    structuredAcceptance !== undefined &&
    textAcceptance !== undefined &&
    structuredAcceptance !== textAcceptance
  ) {
    throw new Error("Worker notification outcome is inconsistent in history");
  }
  const accepted = structuredAcceptance ?? textAcceptance;
  if (accepted === false) {
    return undefined;
  }
  if (accepted !== true) {
    throw new Error("Worker notification outcome is unavailable in history");
  }
  const message = getString(getJsonObject(item.arguments)?.message)?.trim();
  if (!message) {
    throw new Error("Worker notification message is missing from history");
  }
  return message;
}

function incompleteWorkerHistory(detail: string): never {
  throw new Error("Worker history is incomplete: " + detail);
}

function workerInputMessage(
  text: string,
  ownerName?: string,
): WorkerReadMessage {
  if (ownerName) {
    const prefix = "Owner " + ownerName + ": ";
    if (text.startsWith(prefix)) {
      return { role: ownerName, text: text.slice(prefix.length) };
    }
  }
  return { role: "input", text };
}

interface WorkerOutput {
  turnId: string;
  itemId: string | number;
  text: string;
}

function readWorkerHistory(
  workerId: string,
  response: unknown,
  limit: number,
  mode: "summary" | "detail",
  ownerName?: string,
) {
  const responseRecord = getJsonObject(response);
  const thread = getJsonObject(responseRecord?.thread);
  if (!thread) {
    return incompleteWorkerHistory("thread/read returned no thread");
  }
  const turns = getArray(thread.turns);
  if (!turns) {
    return incompleteWorkerHistory("thread/read returned no turn list");
  }
  const messages: WorkerReadMessage[] = [];
  const editedFiles = new Set<string>();
  const commands: string[] = [];
  let latest: WorkerOutput | undefined;
  let latestIndex = -1;
  const reports = new Map<string, number>();
  for (const turn of turns.slice(-limit)) {
    const turnRecord = getJsonObject(turn);
    if (!turnRecord) {
      return incompleteWorkerHistory("a selected turn is invalid");
    }
    const itemsViewError = workerTurnItemsViewError(turnRecord);
    if (itemsViewError) {
      return incompleteWorkerHistory("selected turn " + itemsViewError);
    }
    const items = getArray(turnRecord.items);
    if (!items) {
      return incompleteWorkerHistory("a selected turn has no item list");
    }
    const turnId = getString(turnRecord.id) ?? "";
    latest = undefined;
    for (const [index, rawItem] of items.entries()) {
      const item = getJsonObject(rawItem);
      if (!item) {
        return incompleteWorkerHistory(
          "a selected turn contains an invalid item",
        );
      }
      if (item.type === "userMessage") {
        const content = getArray(item.content);
        if (!content) {
          return incompleteWorkerHistory("a user message has invalid content");
        }
        const textParts: string[] = [];
        for (const rawContent of content) {
          const contentItem = getJsonObject(rawContent);
          if (!contentItem) {
            return incompleteWorkerHistory(
              "a user message contains invalid content",
            );
          }
          if (contentItem.type === "text") {
            const text = getString(contentItem.text);
            if (text === undefined) {
              return incompleteWorkerHistory("a text input has no text");
            }
            textParts.push(text);
          }
        }
        if (mode === "detail" && textParts.length > 0) {
          messages.push(workerInputMessage(textParts.join(""), ownerName));
        }
      } else if (item.type === "agentMessage") {
        const text = getString(item.text);
        if (text === undefined) {
          return incompleteWorkerHistory("a Worker message has no text");
        }
        latest = { turnId, itemId: getString(item.id) ?? index, text };
        latestIndex = messages.length;
        messages.push({ role: "worker", text });
      } else if (item.type === "mcpToolCall") {
        const message = successfulWorkerNotificationMessage(item);
        if (mode === "detail" && message !== undefined) {
          messages.push({ role: "worker", text: message });
        }
      } else if (
        mode === "summary" &&
        item.type === "fileChange" &&
        (item.status === undefined || item.status === "completed")
      ) {
        for (const change of getArray(item.changes) ?? []) {
          const path = isRecord(change) && fileChangePath(change);
          if (path) editedFiles.add(path);
        }
      } else if (
        mode === "summary" &&
        item.type === "commandExecution" &&
        item.status !== "declined"
      ) {
        commands.push(getString(item.command) ?? "");
      }
    }
    // A terminal report can arrive after thread/read returned a running turn.
    if (
      latest?.turnId &&
      latest.text &&
      turnRecord.status !== "failed" &&
      turnRecord.status !== "interrupted"
    ) {
      reports.set(workerTurnMessageId(workerId, turnId), latestIndex);
    }
  }
  return { messages, latest, latestIndex, reports, editedFiles, commands };
}

type WorkerHistory = ReturnType<typeof readWorkerHistory>;

function readQueuedWorkerMessages(
  records: PersistedQueuedMessageV1[],
  history: WorkerHistory,
  detail?: WorkerReadMessage[],
) {
  return records.flatMap((record) => {
    let text = record.body;
    const index = history.reports.get(record.clientUserMessageId);
    if (
      index !== undefined &&
      (!detail || detail[index].text === history.messages[index].text)
    ) {
      const extra = workerReportExtras(text, history.messages[index].text);
      if (extra !== undefined) {
        if (
          !extra &&
          !record.artifactReferences?.length &&
          !record.sender?.workerError
        ) {
          return [];
        }
        const reference = detail ? `messages[${index}]` : "summary.message";
        text = "See " + reference + "." + extra;
      }
    }
    return [
      {
        text,
        ...(record.artifactReferences
          ? { artifactReferences: record.artifactReferences }
          : {}),
        ...(record.sender?.workerError ? { workerError: true } : {}),
      },
    ];
  });
}

function summarizeWorkerPreset(preset: WorkerPreset): WorkerPresetSummary {
  const promptTruncated = preset.prompt.length > 80;
  return {
    name: preset.name,
    model: preset.model,
    effort: preset.effort,
    ...(preset.ownerDescription
      ? { ownerDescription: preset.ownerDescription }
      : {}),
    workspaceAccess: preset.workspaceAccess,
    ...(preset.modelContextWindow === undefined
      ? {}
      : { modelContextWindow: preset.modelContextWindow }),
    ...(preset.modelAutoCompactTokenLimit === undefined
      ? {}
      : { modelAutoCompactTokenLimit: preset.modelAutoCompactTokenLimit }),
    promptPreview: promptTruncated
      ? preset.prompt.slice(0, 77) + "..."
      : preset.prompt,
    promptTruncated,
  };
}

function summarizeWorkerForOwner(
  worker: NonNullable<Project["workers"]>[number],
  textLimit = 240,
) {
  const summary = summarizeWorker(worker, textLimit);
  return summary;
}

function findOwnerMessageFromWorker(
  project: Project,
  ownerId: string,
  workerId: string,
  messageId?: string,
): Message | undefined {
  const owner = project.agents.find(
    (agent) => agent.id === ownerId && agent.kind === "owner",
  );
  const conversation = owner && findConversation(project, owner.conversationId);
  const items = conversation?.timelineItems ?? conversation?.messages ?? [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (
      item.kind === "message" &&
      item.source?.kind === "worker" &&
      item.source.workerId === workerId &&
      (messageId === undefined || item.clientUserMessageId === messageId)
    ) {
      return item;
    }
  }
}

function workerSummaryText(
  binding: McpBinding,
  workerId: string,
  history: WorkerHistory,
  project: Project | undefined,
) {
  const { latest, reports } = history;
  if (!latest?.turnId || !latest.text) return { message: latest?.text ?? "" };
  const { turnId, itemId, text } = latest;
  const read = binding.lastWorkerReads.get(workerId);
  const previous = read?.output;
  let alreadyRead =
    previous?.turnId === turnId &&
    previous.itemId === itemId &&
    previous.text === text;
  const reportId = workerTurnMessageId(workerId, turnId);
  if (!alreadyRead && read?.report?.clientUserMessageId === reportId) {
    alreadyRead = workerReportExtras(read.report.body, text) !== undefined;
  }
  if (!alreadyRead && project && reports.has(reportId)) {
    const report = findOwnerMessageFromWorker(
      project,
      binding.ownerId,
      workerId,
      reportId,
    );
    alreadyRead =
      report?.deliveryStatus === "sent" &&
      workerReportExtras(report.body, text) !== undefined;
  }
  return alreadyRead
    ? { alreadyRead: true, message: clipMcpText(text, WORKER_MCP_TEXT_LIMIT) }
    : { message: text };
}

interface AuthorizedMcpBinding {
  binding: McpBinding;
  project: Project;
  agent: Project["agents"][number];
}

function publicArtifactMetadata(
  metadata: ArtifactDocumentMetadata | ArtifactArchiveMetadata,
  missing = false,
): {
  workerName: string;
  documentName: string;
  byteSize: number;
  submittedAt: string;
  archiveReference?: string;
  archivedAt?: string;
} {
  return {
    workerName: metadata.workerName,
    documentName: missing
      ? metadata.documentName + " (missing)"
      : metadata.documentName,
    byteSize: metadata.byteSize,
    submittedAt: metadata.submittedAt,
    ...("archiveReference" in metadata
      ? {
          archiveReference: metadata.archiveReference,
          archivedAt: metadata.archivedAt,
        }
      : {}),
  };
}

export class McpBridgeController {
  private endpoint?: string;
  private readonly bindingsByToken = new Map<string, McpBinding>();

  constructor(
    private readonly host: McpBridgeControllerHost,
    endpoint?: string,
  ) {
    this.endpoint = endpoint;
  }

  setEndpoint(endpoint: string): void {
    this.endpoint = endpoint;
  }

  createBindingLease(input: {
    projectId: string;
    ownerId: string;
    agentId: string;
    kind: "owner" | "worker";
  }): McpBindingLease | undefined {
    if (!this.endpoint) {
      return undefined;
    }
    const token = randomUUID();
    const launch = getMcpServerLaunchSpec();
    const config: JsonRecord = {
      ...(input.kind === "owner"
        ? { "features.code_mode_mcp_result_dedup": true }
        : {}),
      mcp_servers: {
        [MCP_SERVER_NAME]: {
          command: launch.command,
          args: launch.args,
          env: {
            OWNERFLOW_MCP_ENDPOINT: this.endpoint,
            OWNERFLOW_MCP_TOKEN: token,
            OWNERFLOW_MCP_KIND: input.kind,
          },
          enabled: true,
          required: true,
          enabled_tools:
            input.kind === "owner"
              ? [...OWNER_MCP_TOOL_NAMES]
              : [...WORKER_MCP_TOOL_NAMES],
          default_tools_approval_mode: "approve",
        },
      },
    };
    let registered = false;
    return {
      config,
      handle: {
        register: (threadId) => {
          if (registered) {
            return;
          }
          this.bindingsByToken.set(token, {
            ...input,
            threadId,
            lastWorkerReads: new Map(),
          });
          registered = true;
        },
        discard: () => {
          this.bindingsByToken.delete(token);
        },
      },
    };
  }

  discardOwnerBindings(projectId: string, ownerId: string): void {
    for (const [token, binding] of this.bindingsByToken) {
      if (binding.projectId === projectId && binding.ownerId === ownerId) {
        this.bindingsByToken.delete(token);
      }
    }
  }

  discardWorkerBindings(projectId: string, workerId: string): void {
    for (const [token, binding] of this.bindingsByToken) {
      if (binding.projectId !== projectId) continue;
      binding.lastWorkerReads.delete(workerId);
      if (binding.agentId === workerId) {
        this.bindingsByToken.delete(token);
      }
    }
  }

  discardAllBindings(): void {
    this.bindingsByToken.clear();
  }

  async logRequestFailure(
    token: string,
    body: unknown,
    requestId: string,
    error: unknown,
  ): Promise<void> {
    const binding = this.bindingsByToken.get(token);
    const operation = isRecord(body) ? getString(body.operation) : undefined;
    await this.host.log({
      severity: "error",
      component: "server",
      event: "mcp.request.failed",
      requestId,
      route: "POST /api/internal/mcp",
      ...(operation ? { operationName: operation } : {}),
      ...(binding
        ? {
            projectId: binding.projectId,
            ownerId: binding.ownerId,
            agentId: binding.agentId,
          }
        : {}),
      errorName: error instanceof Error ? error.name : "UnknownError",
      errorMessage: error instanceof Error ? error.message : String(error),
      ...(error instanceof Error && error.stack
        ? { errorStack: error.stack }
        : {}),
    });
  }

  async handleBridgeRequest(token: string, body: unknown): Promise<unknown> {
    const { binding, project, agent } = await this.authorizeBinding(token);
    if (!isRecord(body)) {
      return {
        status: "failed",
        operation: "list",
        message: "MCP Memory request must be an object",
      };
    }
    const operation = body.operation;
    const documentMode = body.mode;
    const documentPath = body.path;
    const projectMemoryPath =
      typeof documentPath === "string"
        ? projectMemoryDocumentPath(documentPath)
        : documentPath;
    const isProjectMemoryDocumentPath =
      typeof projectMemoryPath === "string" &&
      (projectMemoryPath === "AGENTS.md" ||
        projectMemoryPath.startsWith("FlowMemory/"));
    const isWorkerDocumentRead =
      operation === "document" &&
      isProjectMemoryDocumentPath &&
      (documentMode === "read" || documentMode === "grep");
    const isWorkerMemoryRead = operation === "list" || isWorkerDocumentRead;
    const isWorkerToOwnerOperation = operation === "worker_notify_owner";
    const isArtifactOperation =
      operation === "artifact_submit" || operation === "artifact_list";
    if (
      isWorkerToOwnerOperation &&
      (binding.kind !== "worker" ||
        agent.kind !== "worker" ||
        agent.parentOwnerId !== binding.ownerId)
    ) {
      throw new McpUnauthorizedError();
    }
    if (
      binding.kind === "worker" &&
      !isWorkerMemoryRead &&
      operation !== "artifact_submit" &&
      !isWorkerToOwnerOperation
    ) {
      throw new McpUnauthorizedError();
    }
    if (
      isArtifactOperation &&
      ((operation === "artifact_submit" && binding.kind !== "worker") ||
        (operation !== "artifact_submit" && binding.kind !== "owner") ||
        agent.kind !== binding.kind)
    ) {
      throw new McpUnauthorizedError();
    }
    if (
      operation === "todo" &&
      (binding.kind !== "owner" ||
        agent.kind !== "owner" ||
        agent.id !== binding.ownerId)
    ) {
      throw new McpUnauthorizedError();
    }
    if (
      operation === "message_queue" &&
      (binding.kind !== "owner" ||
        agent.kind !== "owner" ||
        agent.id !== binding.ownerId)
    ) {
      throw new McpUnauthorizedError();
    }
    if (
      (operation === "document_create" ||
        (operation === "document" && !isWorkerDocumentRead)) &&
      (binding.kind !== "owner" ||
        agent.kind !== "owner" ||
        agent.id !== binding.ownerId)
    ) {
      throw new McpUnauthorizedError();
    }
    this.host.assertProjectLifecycleAllowsMcp(project.id, agent.activeTurnId);
    const projectOperation =
      operation === "worker_close"
        ? undefined
        : this.host.beginProjectOperation(project.id);
    try {
      if (this.isWorkerOperation(operation)) {
        return await this.handleWorkerOperation(
          operation,
          binding,
          project,
          body,
        );
      }
      if (this.isArtifactOperation(operation)) {
        return await this.handleArtifactOperation(
          operation,
          binding,
          project,
          body,
        );
      }
      if (operation === "todo") {
        const todoOperation =
          typeof body.mode === "string" ? "todo_" + body.mode : undefined;
        if (!isOwnerTodoOperation(todoOperation)) {
          return {
            status: "failed",
            operation,
            message: "todo mode must be create, list, read, update, or delete",
          };
        }
        const { mode: _mode, ...todoBody } = body;
        const result = await this.host.todo.execute({
          operation: todoOperation,
          projectId: project.id,
          ownerId: binding.ownerId,
          repoRoot: project.repoPath,
          worktreePath: agent.worktreePath!,
          body: { ...todoBody, operation: todoOperation },
        });
        if (todoOperation === "todo_list" && result.status === "succeeded") {
          const queuedMessageCount = this.host.listQueuedOwnerMessages(
            project.id,
            binding.ownerId,
          ).length;
          return {
            ...result,
            queuedMessageCount,
          };
        }
        return result;
      }
      if (operation === "message_queue") {
        const mode = getString(body.mode);
        if (mode !== "summary" && mode !== "read") {
          return {
            status: "failed",
            operation,
            message: "message_queue mode must be summary or read",
          };
        }
        const senderFilter = getString(body.sender);
        const queuedMessages = this.host.listQueuedOwnerMessages(
          project.id,
          binding.ownerId,
        );
        const matchingMessages =
          mode === "summary" || !senderFilter
            ? queuedMessages
            : queuedMessages.filter((record) => {
                const sender = queuedSender(record);
                return sender.kind === "user"
                  ? senderFilter === "user"
                  : senderFilter === sender.workerId ||
                      senderFilter === sender.workerName;
              });
        if (mode === "summary") {
          const now = this.host.now?.() ?? new Date();
          return {
            status: "succeeded",
            operation,
            mode,
            queuedMessageCount: matchingMessages.length,
            messages: matchingMessages.map((record) => {
              const sender = queuedSender(record);
              return {
                clientUserMessageId: record.clientUserMessageId,
                queuedFor: queuedFor(record.createdAt, now),
                sender: sender.label,
                ...(sender.kind === "worker"
                  ? {
                      senderKind: sender.kind,
                      ...(sender.workerId ? { senderId: sender.workerId } : {}),
                    }
                  : { senderKind: sender.kind }),
                summary: summarizeQueuedBody(record.body),
              };
            }),
          };
        }

        let author: SteerQueuedMessageAuthor | undefined;
        if (senderFilter === "user") {
          author = { kind: "user" };
        } else if (senderFilter) {
          const worker = (project.workers ?? []).find(
            (candidate) =>
              candidate.ownerId === binding.ownerId &&
              (candidate.id === senderFilter ||
                candidate.name === senderFilter),
          );
          if (!worker) {
            return {
              status: "failed",
              operation,
              message: "Worker sender was not found for the current Owner",
            };
          }
          author = { kind: "worker", workerId: worker.id };
        }
        try {
          const responses = await this.host.steerQueuedOwnerMessages(
            project.id,
            binding.ownerId,
            author,
          );
          return {
            status: "succeeded",
            operation,
            mode,
            queuedMessageCount: responses.length,
            messages: responses.map((response) => ({
              clientUserMessageId: response.clientUserMessageId,
              accepted: response.accepted,
              outcome: response.outcome,
              queued: response.queued,
              ...(response.error ? { error: response.error } : {}),
            })),
          };
        } catch (error) {
          return {
            status: "failed",
            operation,
            mode,
            message:
              error instanceof Error
                ? error.message
                : "Queued messages could not be steered",
          };
        }
      }
      if (operation === "document") {
        const documentStage =
          body.stage === "prepare" || body.stage === "rejected"
            ? body.stage
            : "execute";
        const result = await this.host.documents.execute({
          projectId: project.id,
          ownerId: binding.ownerId,
          body,
          stage: documentStage,
        });
        if (isProjectMemoryDocumentPath && result.mode !== "search") {
          const memoryOperation =
            result.mode === "modify" ||
            (result.mode === "sed" && body.inPlace === true)
              ? "update"
              : result.mode === "delete"
                ? "delete"
                : "read";
          await this.logMemoryOperation(binding, {
            status: result.status,
            operation: memoryOperation,
            ...(result.path ? { path: result.path } : {}),
            ...(result.message ? { message: result.message } : {}),
          });
        }
        return result;
      }
      if (operation === "document_create") {
        return this.host.documents.create({
          projectId: project.id,
          ownerId: binding.ownerId,
          body,
        });
      }

      const result = await this.runMemoryOperation(project.id, operation, body);
      await this.logMemoryOperation(binding, result);
      return result;
    } finally {
      if (projectOperation) {
        this.host.finishProjectOperation(projectOperation);
      }
    }
  }

  private async authorizeBinding(token: string): Promise<AuthorizedMcpBinding> {
    const binding = this.bindingsByToken.get(token);
    if (!binding) {
      throw new McpUnauthorizedError();
    }
    const project = this.host.getProject(binding.projectId);
    const agent = project?.agents.find((entry) => entry.id === binding.agentId);
    if (
      !project ||
      !isProjectOpen(project) ||
      !agent ||
      agent.threadId !== binding.threadId ||
      !agent.worktreePath
    ) {
      throw new McpUnauthorizedError();
    }
    return { binding, project, agent };
  }

  private isWorkerOperation(
    operation: unknown,
  ): operation is McpWorkerOperation {
    return (
      operation === "create_worker" ||
      operation === "worker_list" ||
      operation === "worker_preset_list" ||
      operation === "worker_read" ||
      operation === "worker_send" ||
      operation === "worker_interrupt" ||
      operation === "worker_close" ||
      operation === "worker_notify_owner"
    );
  }

  private isArtifactOperation(
    operation: unknown,
  ): operation is McpArtifactOperation {
    return operation === "artifact_submit" || operation === "artifact_list";
  }

  private async handleArtifactOperation(
    operation: McpArtifactOperation,
    binding: McpBinding,
    project: Project,
    body: JsonRecord,
  ): Promise<unknown> {
    if (operation === "artifact_submit") {
      const path = getString(body.path)?.trim();
      if (!path) {
        return { accepted: false, error: "artifact_submit requires path" };
      }
      const worker = project.workers?.find(
        (entry) =>
          entry.id === binding.agentId && entry.ownerId === binding.ownerId,
      );
      if (!worker) {
        return { accepted: false, error: "Worker is not accepting artifacts" };
      }
      let metadata: ArtifactDocumentMetadata;
      try {
        metadata = await this.host.submitArtifact(
          project.id,
          binding.ownerId,
          worker.id,
          worker.name,
          path,
        );
      } catch (error) {
        if (error instanceof ArtifactReferenceCollisionError) {
          return { accepted: false, error: error.message };
        }
        throw error;
      }
      return {
        accepted: true,
        reference: worker.name + "/" + metadata.documentName,
        metadata: publicArtifactMetadata(metadata),
      };
    }
    if (operation === "artifact_list") {
      const rawWorkerName = getString(body.workerName);
      if (rawWorkerName !== undefined && !rawWorkerName.trim()) {
        return {
          accepted: false,
          error: "workerName must be non-empty when provided",
        };
      }
      const workerName = rawWorkerName?.trim();
      const archived = body.archived ?? false;
      if (typeof archived !== "boolean") {
        return { accepted: false, error: "archived must be a boolean" };
      }
      const artifacts = await this.host.listArtifacts(
        project.id,
        binding.ownerId,
        workerName,
        archived,
      );
      return {
        accepted: true,
        archived,
        artifacts: artifacts.map((entry) =>
          publicArtifactMetadata(entry.metadata, entry.missing),
        ),
      };
    }
    throw new Error("Unknown Artifact operation");
  }

  private async handleWorkerOperation(
    operation: McpWorkerOperation,
    binding: McpBinding,
    project: Project,
    body: JsonRecord,
  ): Promise<unknown> {
    if (operation === "worker_notify_owner") {
      const message = getString(body.message)?.trim();
      if (!message) {
        return {
          accepted: false,
          error: "worker_notify_owner requires a non-empty message",
        };
      }
      await this.host.notifyOwnerFromWorker(
        project.id,
        binding.agentId,
        message,
      );
      return { accepted: true };
    }
    if (operation === "create_worker") {
      const task = getString(body.task);
      const message = getString(body.message);
      if (!task?.trim() || !message?.trim()) {
        return {
          accepted: false,
          error: "create_worker requires task and message",
        };
      }
      const preset = getString(body.preset);
      const custom = getString(body.custom);
      if ((preset === undefined) === (custom === undefined)) {
        return {
          accepted: false,
          error: "create_worker requires exactly one of preset or custom",
        };
      }
      const workspaceAccess = getString(body.workspaceAccess);
      if (
        workspaceAccess !== undefined &&
        workspaceAccess !== "read-only" &&
        workspaceAccess !== "workspace-write"
      ) {
        return {
          accepted: false,
          error: "workspaceAccess must be read-only or workspace-write",
        };
      }
      const modelContextWindow = getNumber(body.modelContextWindow);
      const modelAutoCompactTokenLimit = getNumber(
        body.modelAutoCompactTokenLimit,
      );
      if (
        (body.modelContextWindow !== undefined &&
          modelContextWindow === undefined) ||
        (modelContextWindow !== undefined &&
          (!Number.isInteger(modelContextWindow) || modelContextWindow < 1))
      ) {
        return {
          accepted: false,
          error: "modelContextWindow must be a positive integer",
        };
      }
      if (
        body.modelAutoCompactTokenLimit !== undefined &&
        modelAutoCompactTokenLimit === undefined
      ) {
        return {
          accepted: false,
          error: "modelAutoCompactTokenLimit must be a positive integer",
        };
      }
      try {
        validateProtocolCompactionTokenLimit(modelAutoCompactTokenLimit);
      } catch (error) {
        return {
          accepted: false,
          error:
            error instanceof Error
              ? error.message
              : "Invalid modelAutoCompactTokenLimit",
        };
      }
      const created = await this.host.createWorker(
        project.id,
        binding.ownerId,
        {
          clientCreateWorkerId:
            "mcp:create_worker:" +
            binding.ownerId +
            ":" +
            (normalizeRequestId(body.requestId) ?? randomUUID()),
          task,
          message,
          ...(preset === undefined ? {} : { preset }),
          ...(custom === undefined ? {} : { custom }),
          ...(getString(body.model) === undefined
            ? {}
            : { model: getString(body.model) }),
          ...(getString(body.effort) === undefined
            ? {}
            : { effort: getString(body.effort) }),
          ...(modelContextWindow === undefined ? {} : { modelContextWindow }),
          ...(modelAutoCompactTokenLimit === undefined
            ? {}
            : { modelAutoCompactTokenLimit }),
          ...(getString(body.systemPrompt) === undefined
            ? {}
            : { systemPrompt: getString(body.systemPrompt) }),
          ...(workspaceAccess === undefined ? {} : { workspaceAccess }),
        },
        { requestId: normalizeRequestId(body.requestId) },
      );
      return {
        accepted: created.accepted,
        ...(created.accepted
          ? {
              worker: {
                task: created.worker.task,
                name: created.worker.name,
                createdAt: created.worker.createdAt,
              },
            }
          : {}),
        ...(created.error ? { error: created.error } : {}),
      };
    }
    if (operation === "worker_list") {
      const workers = (project.workers ?? [])
        .filter((worker) => worker.ownerId === binding.ownerId)
        .map((worker) => {
          const latestMessage = findOwnerMessageFromWorker(
            project,
            binding.ownerId,
            worker.id,
          )?.body;
          return {
            name: worker.name,
            task: worker.task,
            status: worker.status,
            presetId: worker.presetId,
            model: worker.model,
            ...(worker.effort === undefined ? {} : { effort: worker.effort }),
            workspaceAccess: worker.workspaceAccess,
            ...(latestMessage === undefined
              ? {}
              : {
                  latestMessage: clipMcpText(
                    latestMessage,
                    WORKER_MCP_TEXT_LIMIT,
                  ),
                }),
          };
        });
      return {
        accepted: true,
        workers,
      };
    }
    if (operation === "worker_preset_list") {
      return {
        accepted: true,
        presets: (await this.host.listWorkerPresets()).map(
          summarizeWorkerPreset,
        ),
      };
    }
    if (operation === "worker_read") {
      const workerName = getString(body.name)?.trim();
      if (!workerName) {
        return {
          accepted: false,
          error: "worker_read requires name",
        };
      }
      const worker = (project.workers ?? []).find(
        (entry) =>
          entry.name === workerName && entry.ownerId === binding.ownerId,
      );
      if (!worker) {
        return {
          accepted: false,
          error: "Worker not found",
        };
      }
      const mode = body.mode ?? "summary";
      if (mode !== "summary" && mode !== "detail") {
        return {
          accepted: false,
          error: "mode must be summary or detail",
        };
      }
      const limit = mode === "summary" ? 1 : (body.limit ?? 5);
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
        return { accepted: false, error: "limit must be a positive integer" };
      }
      const truncate =
        mode === "detail" && body.truncate !== undefined
          ? body.truncate
          : WORKER_MCP_TEXT_LIMIT;
      if (
        typeof truncate !== "number" ||
        !Number.isInteger(truncate) ||
        truncate < 1
      ) {
        return {
          accepted: false,
          error: "truncate must be a positive integer",
        };
      }
      try {
        const history = readWorkerHistory(
          worker.id,
          await this.host.readThread(worker.threadId),
          Math.min(20, limit),
          mode,
          project.agents.find(
            (agent) => agent.kind === "owner" && agent.id === binding.ownerId,
          )?.name,
        );
        const queued = await this.host.takeQueuedWorkerMessages(
          project.id,
          binding.ownerId,
          worker.id,
        );
        const messages =
          mode === "detail"
            ? history.messages.map((message, index) =>
                index === history.messages.length - 1 &&
                message.role === "worker"
                  ? message
                  : { ...message, text: clipMcpText(message.text, truncate) },
              )
            : undefined;
        const queuedMessages = readQueuedWorkerMessages(
          queued,
          history,
          messages,
        );
        const result = messages
          ? { messages }
          : {
              mode,
              summary: {
                ...workerSummaryText(
                  binding,
                  worker.id,
                  history,
                  this.host.getProject(project.id),
                ),
                editedFiles: [...history.editedFiles],
                commands: summarizeCommands(history.commands),
              },
            };
        const read = binding.lastWorkerReads.get(worker.id) ?? {};
        if (
          history.latest?.turnId &&
          (!messages ||
            messages[history.latestIndex].text === history.latest.text)
        ) {
          read.output = history.latest;
        }
        // The queue can already contain a newer reply than the thread snapshot.
        for (const { clientUserMessageId, body } of queued) {
          if (
            clientUserMessageId.startsWith(workerTurnMessageId(worker.id, ""))
          ) {
            read.report = { clientUserMessageId, body };
          }
        }
        binding.lastWorkerReads.set(worker.id, read);
        return {
          accepted: true,
          ...result,
          ...(queuedMessages.length ? { queuedMessages } : {}),
        };
      } catch (error) {
        return {
          accepted: false,
          error: formatAppServerError(error),
        };
      }
    }
    if (operation === "worker_send") {
      const workerName = getString(body.name)?.trim();
      const message = getString(body.message);
      const dispatchMode = body.dispatchMode;
      if (!workerName || !message) {
        return {
          accepted: false,
          error: "worker_send requires name and message",
        };
      }
      if (
        dispatchMode !== undefined &&
        dispatchMode !== "queue" &&
        dispatchMode !== "steer"
      ) {
        return {
          accepted: false,
          error: "dispatchMode must be queue or steer",
        };
      }
      const workerRecord = (project.workers ?? []).find(
        (entry) =>
          entry.name === workerName && entry.ownerId === binding.ownerId,
      );
      const worker = workerRecord
        ? project.agents.find((entry) => entry.id === workerRecord.id)
        : undefined;
      if (
        !workerRecord ||
        !worker ||
        worker.kind !== "worker" ||
        worker.parentOwnerId !== binding.ownerId
      ) {
        return {
          accepted: false,
          error: "Worker not found",
        };
      }
      if (!worker.threadId) {
        return {
          accepted: false,
          error: "Worker thread is not available",
        };
      }
      const owner = project.agents.find(
        (entry) => entry.id === binding.ownerId && entry.kind === "owner",
      );
      if (!owner) {
        return { accepted: false, error: "Owner not found" };
      }
      const send = await this.host.sendWorkerMessage(
        workerRecord.id,
        {
          clientUserMessageId:
            "worker-send:" + workerRecord.id + ":" + randomUUID(),
          body: message,
          ...(dispatchMode === undefined ? {} : { dispatchMode }),
        },
        {
          sender: { kind: "owner", name: owner.name },
        },
      );
      return {
        accepted: send.accepted,
        ...(send.queued === undefined ? {} : { queued: send.queued }),
        ...(send.error ? { error: send.error } : {}),
      };
    }

    if (operation === "worker_close") {
      const workerName = getString(body.name)?.trim();
      if (!workerName) {
        return {
          accepted: false,
          error: "worker_close requires name",
        };
      }
      const worker = (project.workers ?? []).find(
        (entry) =>
          entry.name === workerName && entry.ownerId === binding.ownerId,
      );
      if (!worker) {
        return { accepted: false, error: "Worker not found" };
      }
      const request: CloseWorkerRequest = {
        clientCloseWorkerId:
          "mcp:worker_close:" +
          binding.ownerId +
          ":" +
          (normalizeRequestId(body.requestId) ?? randomUUID()),
      };
      const closed = await this.host.closeWorker(
        project.id,
        worker.id,
        request,
        { requestId: normalizeRequestId(body.requestId) },
      );
      const missingArchiveReferences =
        await this.host.missingArchivedArtifactReferences(
          project.id,
          binding.ownerId,
          closed.archivedArtifacts,
        );
      const response = {
        accepted: closed.accepted,
        workerName: closed.workerName,
        archivedArtifacts: closed.archivedArtifacts.map((metadata) =>
          publicArtifactMetadata(
            metadata,
            missingArchiveReferences.has(metadata.archiveReference),
          ),
        ),
        ...(closed.error ? { error: closed.error } : {}),
      };
      return response;
    }

    const workerName = getString(body.name)?.trim();
    if (!workerName) {
      return {
        accepted: false,
        error: "worker_interrupt requires name",
      };
    }
    const workerRecord = (project.workers ?? []).find(
      (entry) => entry.name === workerName && entry.ownerId === binding.ownerId,
    );
    const worker = workerRecord
      ? project.agents.find((entry) => entry.id === workerRecord.id)
      : undefined;
    if (
      !worker ||
      worker.kind !== "worker" ||
      worker.parentOwnerId !== binding.ownerId
    ) {
      return {
        accepted: false,
        error: "Worker not found",
      };
    }
    const interrupted = await this.host.interruptWorker(
      project.id,
      workerRecord!.id,
      {
        requestId: getString(body.requestId) ?? undefined,
      },
    );
    const refreshedProject = this.host.getProject(project.id);
    const refreshedWorker = refreshedProject?.workers?.find(
      (entry) => entry.name === workerName && entry.ownerId === binding.ownerId,
    );
    if (!refreshedWorker) {
      return {
        accepted: false,
        error: "Worker disappeared after interrupt",
      };
    }
    return {
      accepted: interrupted.accepted,
      worker: summarizeWorkerForOwner(refreshedWorker),
      ...(interrupted.error ? { error: interrupted.error } : {}),
    };
  }

  private async runMemoryOperation(
    projectId: string,
    operation: unknown,
    _body: JsonRecord,
  ): Promise<MemoryOperationResult> {
    if (operation === "list") {
      return this.host.memory.list(projectId);
    }
    if (operation === "commit") {
      return this.host.memory.commit(projectId);
    }
    return {
      status: "failed",
      operation: "list",
      message: "Unsupported MCP Memory operation",
    };
  }

  private async logMemoryOperation(
    binding: McpBinding,
    result: MemoryOperationResult,
  ): Promise<void> {
    if (result.status === "awaiting_approval") {
      return;
    }
    const relativePath = memoryOperationPathForLog(result.path);
    const activityRecord: Pick<
      DiagnosticsRecord,
      "operation" | "actorKind" | "actorId" | "relativePath" | "outcome"
    > = {
      operation: result.operation,
      actorKind: binding.kind,
      actorId: binding.agentId,
      ...(relativePath ? { relativePath } : {}),
      outcome: result.status,
    };
    await this.host.log({
      severity: result.status === "succeeded" ? "info" : "warn",
      component: "runtime",
      event: "mcp.memory.operation",
      projectId: binding.projectId,
      ownerId: binding.ownerId,
      threadId: binding.threadId,
      ...activityRecord,
      detail: redactAppServerErrorText(
        clipText(
          [result.operation, relativePath, result.status]
            .filter(Boolean)
            .join(" "),
        ),
      ),
    });
  }
}
