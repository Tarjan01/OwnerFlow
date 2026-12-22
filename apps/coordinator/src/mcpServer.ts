import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  OWNER_MCP_TOOL_NAMES,
  MCP_TOOL_SCHEMAS,
  WORKER_MCP_TOOL_NAMES,
  type McpToolName,
} from "@ownerflow/shared";
import { readMcpToolDescriptions } from "./promptRegistry";
import { MCP_SERVER_NAME } from "./mcp/constants";

export { MCP_SERVER_NAME } from "./mcp/constants";

export function allowedMcpToolNamesForKind(
  kind: string | undefined,
): readonly McpToolName[] {
  if (kind === "owner") {
    return OWNER_MCP_TOOL_NAMES;
  }
  if (kind === "worker") {
    return WORKER_MCP_TOOL_NAMES;
  }
  return [];
}

export interface McpServerLaunchSpec {
  command: string;
  args: Array<string>;
}

export function getMcpServerLaunchSpec(): McpServerLaunchSpec {
  const bundledPath = fileURLToPath(new URL("./mcp.js", import.meta.url));
  if (existsSync(bundledPath)) {
    return { command: process.execPath, args: [bundledPath] };
  }

  const sourcePath = fileURLToPath(new URL("./mcp.ts", import.meta.url));
  const workspaceRoot = fileURLToPath(new URL("../../../", import.meta.url));
  return {
    command: "pnpm",
    args: [
      "--dir",
      workspaceRoot,
      "--filter",
      "@ownerflow/coordinator",
      "exec",
      "tsx",
      sourcePath,
    ],
  };
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface McpServerSessionOptions {
  endpoint: string;
  token: string;
  write: (message: Record<string, unknown>) => void;
  kind?: "owner" | "worker";
  allowedToolNames?: readonly McpToolName[];
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = (error) => reject(error);
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function jsonRpcError(
  id: string | number | undefined,
  code: number,
  message: string,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function safeResultText(result: Record<string, unknown>): string {
  if (result.status === "succeeded" && result.operation === "document") {
    if (result.mode === "read") {
      return getString(result.content) ?? getString(result.message) ?? "";
    }
    if (
      result.mode === "grep" ||
      result.mode === "sed" ||
      result.mode === "pipeline"
    ) {
      return getString(result.output) ?? "";
    }
  }
  try {
    return JSON.stringify(result);
  } catch {
    return getString(result.message) ?? "Project Memory operation failed";
  }
}

function toToolResult(result: unknown): Record<string, unknown> {
  const record = isRecord(result)
    ? result
    : {
        status: "failed",
        operation: "unknown",
        message: "Coordinator returned an invalid Memory result",
      };
  const successful = record.status === "succeeded" || record.accepted === true;
  return {
    content: [{ type: "text", text: safeResultText(record) }],
    structuredContent: record,
    isError: !successful,
  };
}

function validateArguments(
  name: McpToolName,
  value: unknown,
  kind: "owner" | "worker",
): Record<string, unknown> {
  const args = value === undefined ? {} : value;
  if (!isRecord(args)) {
    throw new Error("Tool arguments must be an object");
  }
  const schema = toolSchemaForKind(name, kind);
  for (const key of Object.keys(args)) {
    if (!(key in schema.properties)) {
      throw new Error("Unknown " + name + " argument: " + key);
    }
  }
  for (const key of schema.required ?? []) {
    if (typeof args[key] !== schema.properties[key]?.type) {
      throw new Error(
        name +
          " requires a " +
          schema.properties[key]?.type +
          " " +
          key +
          " argument",
      );
    }
  }
  for (const [key, property] of Object.entries(schema.properties)) {
    if (args[key] !== undefined && property.type === "array") {
      if (!Array.isArray(args[key])) {
        throw new Error(name + " argument " + key + " must be an array");
      }
      if (
        property.items?.type === "string" &&
        args[key].some((item: unknown) => typeof item !== "string")
      ) {
        throw new Error(
          name + " argument " + key + " must be an array of strings",
        );
      }
    } else if (args[key] !== undefined && typeof args[key] !== property.type) {
      throw new Error(
        name + " argument " + key + " must be a " + property.type,
      );
    }
    if (
      property.type === "number" &&
      args[key] !== undefined &&
      !Number.isFinite(args[key])
    ) {
      throw new Error(name + " argument " + key + " must be finite");
    }
    if (
      property.minimum !== undefined &&
      args[key] !== undefined &&
      (args[key] as number) < property.minimum
    ) {
      throw new Error(
        name + " argument " + key + " must be at least " + property.minimum,
      );
    }
    if (
      property.maximum !== undefined &&
      args[key] !== undefined &&
      (args[key] as number) > property.maximum
    ) {
      throw new Error(
        name + " argument " + key + " must be at most " + property.maximum,
      );
    }
    if (
      property.multipleOf !== undefined &&
      args[key] !== undefined &&
      (args[key] as number) % property.multipleOf !== 0
    ) {
      throw new Error(
        name +
          " argument " +
          key +
          " must be a multiple of " +
          property.multipleOf,
      );
    }
    if (
      args[key] !== undefined &&
      property.enum &&
      !property.enum.includes(args[key] as string)
    ) {
      throw new Error(
        name +
          " argument " +
          key +
          " must be one of: " +
          property.enum.join(", "),
      );
    }
    if (
      property.type === "array" &&
      property.minItems !== undefined &&
      Array.isArray(args[key]) &&
      args[key].length < property.minItems
    ) {
      throw new Error(
        name +
          " argument " +
          key +
          " must contain at least " +
          property.minItems +
          " items",
      );
    }
  }
  if (name === "document") {
    validateDocumentArguments(args);
  }
  if (name === "todo") {
    validateTodoArguments(args);
  }
  return args;
}

function toolSchemaForKind(name: McpToolName, kind: "owner" | "worker") {
  return name === "document" && kind === "worker"
    ? structuredClone(MCP_TOOL_SCHEMAS.document)
    : MCP_TOOL_SCHEMAS[name];
}

function workerDocumentDescription(ownerDescription: string): string {
  const readAndGrepDetails = ownerDescription
    .split(/\r?\n/)
    .filter((line) => /^- `(?:read|grep)`:/u.test(line));
  return [
    "Use `document` with `mode` to read Project Memory documents or run native grep.",
    "Use `memory://...` for Project Memory under `FlowMemory/`, and `AGENTS.md` for read-only root guidance.",
    ...readAndGrepDetails,
  ].join("\n");
}

function validateDocumentArguments(args: Record<string, unknown>): void {
  const mode = args.mode;
  const allowedByMode: Record<string, string[]> = {
    read: ["mode", "path", "full", "startLine", "lineCount", "lineNumbers"],
    modify: [
      "mode",
      "path",
      "startLine",
      "confirmPrefix",
      "endLine",
      "endSuffix",
      "content",
    ],
    delete: ["mode", "path", "confirmPrefix", "startLine", "lineCount"],
    search: ["mode", "keyword"],
    grep: ["mode", "path", "pattern"],
    sed: ["mode", "path", "script", "inPlace"],
    pipeline: ["mode", "path", "stages"],
  };
  const allowedKeys = allowedByMode[String(mode)];
  if (!allowedKeys) {
    throw new Error("Unknown document mode");
  }
  const unexpectedKey = Object.keys(args).find(
    (key) => !allowedKeys.includes(key),
  );
  if (unexpectedKey) {
    throw new Error(
      "document " + String(mode) + " does not accept " + unexpectedKey,
    );
  }
  if (mode === "search") {
    if (typeof args.keyword !== "string") {
      throw new Error("document search requires a keyword string");
    }
    if (args.path !== undefined) {
      throw new Error("document search does not accept a path");
    }
    return;
  }
  if (typeof args.path !== "string") {
    throw new Error("document " + String(mode) + " requires a path string");
  }
  if (mode === "read") {
    if (
      args.full === true &&
      (args.startLine !== undefined || args.lineCount !== undefined)
    ) {
      throw new Error("document read full cannot be combined with a range");
    }
    if ((args.startLine === undefined) !== (args.lineCount === undefined)) {
      throw new Error(
        "document read startLine and lineCount must be provided together",
      );
    }
    if (args.lineCount !== undefined && (args.lineCount as number) > 100) {
      throw new Error("document read lineCount must be at most 100");
    }
    return;
  }
  if (mode === "modify") {
    if (
      typeof args.startLine !== "number" ||
      typeof args.confirmPrefix !== "string" ||
      typeof args.endLine !== "number" ||
      typeof args.endSuffix !== "string" ||
      typeof args.content !== "string"
    ) {
      throw new Error(
        "document modify requires startLine, confirmPrefix, endLine, endSuffix, and content",
      );
    }
    if (!args.confirmPrefix || !args.endSuffix) {
      throw new Error("document modify markers must be non-empty");
    }
    if ((args.endLine as number) < (args.startLine as number)) {
      throw new Error("document modify endLine must not precede startLine");
    }
    return;
  }
  if (mode === "delete") {
    const isFileDelete = args.confirmPrefix !== undefined;
    const isLineDelete =
      args.startLine !== undefined || args.lineCount !== undefined;
    if (isFileDelete === isLineDelete) {
      throw new Error(
        "document delete requires either confirmPrefix or a line range",
      );
    }
    if (isFileDelete) {
      if (typeof args.confirmPrefix !== "string") {
        throw new Error("document delete confirmPrefix must be a string");
      }
      if (Array.from(args.confirmPrefix).length < 10) {
        throw new Error(
          "document delete confirmPrefix must contain at least 10 characters",
        );
      }
    } else if (
      typeof args.startLine !== "number" ||
      typeof args.lineCount !== "number"
    ) {
      throw new Error("document delete lines requires startLine and lineCount");
    }
    return;
  }
  if (mode === "grep" && typeof args.pattern !== "string") {
    throw new Error("document grep requires a pattern string");
  }
  if (mode === "sed" && typeof args.script !== "string") {
    throw new Error("document sed requires a script string");
  }
  if (mode !== "pipeline") {
    return;
  }
  if (!Array.isArray(args.stages) || args.stages.length < 2) {
    throw new Error("document pipeline requires at least two stages");
  }
  for (const [index, stage] of args.stages.entries()) {
    if (!isRecord(stage)) {
      throw new Error(
        "document pipeline stage " + (index + 1) + " must be an object",
      );
    }
    const keys = Object.keys(stage);
    if (stage.tool === "sed") {
      if (
        typeof stage.script !== "string" ||
        keys.some((key) => key !== "tool" && key !== "script")
      ) {
        throw new Error("document pipeline sed stages require only a script");
      }
    } else if (stage.tool === "grep") {
      if (
        typeof stage.pattern !== "string" ||
        keys.some((key) => key !== "tool" && key !== "pattern")
      ) {
        throw new Error("document pipeline grep stages require only a pattern");
      }
    } else {
      throw new Error("document pipeline stages must use sed or grep");
    }
  }
}

function validateTodoArguments(args: Record<string, unknown>): void {
  const mode = args.mode as string;
  const allowedByMode: Record<string, string[]> = {
    create: ["mode", "title", "status", "workers", "docs"],
    list: ["mode", "includeCompleted"],
    read: ["mode", "id"],
    update: ["mode", "id", "title", "status", "workers", "docs"],
    delete: ["mode", "id"],
  };
  const allowedKeys = allowedByMode[mode];
  if (!allowedKeys) {
    throw new Error("Unknown todo mode");
  }
  const unexpectedKey = Object.keys(args).find(
    (key) => !allowedKeys.includes(key),
  );
  if (unexpectedKey) {
    throw new Error("todo " + mode + " does not accept " + unexpectedKey);
  }
  const requiredByMode: Record<string, string[]> = {
    create: ["title"],
    list: [],
    read: ["id"],
    update: ["id"],
    delete: ["id"],
  };
  const missingArgument = requiredByMode[mode]?.find(
    (key) => args[key] === undefined,
  );
  if (missingArgument) {
    throw new Error("todo " + mode + " requires " + missingArgument);
  }
  if (
    mode === "update" &&
    !["title", "status", "workers", "docs"].some(
      (key) => args[key] !== undefined,
    )
  ) {
    throw new Error(
      "todo update requires at least one of title, status, workers, or docs",
    );
  }
}

function approvalWasAccepted(value: unknown): boolean {
  if (!isRecord(value) || value.action !== "accept") {
    return false;
  }
  const content = value.content;
  return isRecord(content) && content.confirm === true;
}

export class McpServerSession {
  private readonly sessionId = randomUUID();
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly allowedToolNames: readonly McpToolName[];
  private readonly kind: "owner" | "worker";
  private readonly pending = new Map<string, Deferred<unknown>>();
  private nextId = 1;

  constructor(private readonly options: McpServerSessionOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
    this.allowedToolNames = options.allowedToolNames ?? OWNER_MCP_TOOL_NAMES;
    this.kind = options.kind ?? "owner";
  }

  async handleLine(line: string): Promise<void> {
    let message: JsonRpcRequest;
    try {
      message = JSON.parse(line) as JsonRpcRequest;
    } catch {
      this.options.write(jsonRpcError(undefined, -32700, "Parse error"));
      return;
    }

    if (
      message.id !== undefined &&
      ("result" in message || "error" in message)
    ) {
      const pending = this.pending.get(String(message.id));
      if (!pending) {
        return;
      }
      this.pending.delete(String(message.id));
      if (message.error) {
        pending.reject(
          new Error(message.error.message ?? "MCP request failed"),
        );
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (!message.method) {
      return;
    }
    if (
      message.method === "initialized" ||
      message.method === "notifications/cancelled"
    ) {
      return;
    }

    try {
      const result = await this.handleRequest(
        message.method,
        message.params,
        message.id,
      );
      if (message.id !== undefined) {
        this.options.write({ jsonrpc: "2.0", id: message.id, result });
      }
    } catch (error) {
      if (message.id !== undefined) {
        this.options.write(
          jsonRpcError(
            message.id,
            -32600,
            error instanceof Error ? error.message : "MCP request failed",
          ),
        );
      }
    }
  }

  close(): void {
    for (const entry of this.pending.values()) {
      entry.reject(new Error("MCP server closed"));
    }
    this.pending.clear();
  }

  private async handleRequest(
    method: string,
    params: unknown,
    requestId?: string | number,
  ): Promise<unknown> {
    if (method === "initialize") {
      const protocolVersion =
        getString(isRecord(params) ? params.protocolVersion : undefined) ??
        "2025-06-18";
      return {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: MCP_SERVER_NAME, version: "0.0.0" },
      };
    }
    if (method === "ping") {
      return {};
    }
    if (method === "tools/list") {
      const descriptions = readMcpToolDescriptions();
      return {
        tools: this.allowedToolNames.map((name) => ({
          name,
          description:
            name === "document" && this.kind === "worker"
              ? workerDocumentDescription(descriptions[name])
              : descriptions[name],
          inputSchema: toolSchemaForKind(name, this.kind),
          annotations: {
            readOnlyHint:
              name === "memory_list" ||
              name === "worker_list" ||
              name === "worker_preset_list" ||
              name === "artifact_list" ||
              name === "message_queue",
            destructiveHint:
              name === "document" ||
              name === "document_create" ||
              name === "worker_interrupt" ||
              name === "worker_close" ||
              name === "todo",
            idempotentHint:
              name !== "document" &&
              name !== "document_create" &&
              name !== "create_worker" &&
              name !== "worker_read" &&
              name !== "todo" &&
              name !== "worker_notify_owner",
          },
        })),
      };
    }
    if (method === "tools/call") {
      return this.handleToolCall(params, requestId);
    }
    throw new Error("Unsupported MCP method: " + method);
  }

  private async handleToolCall(
    params: unknown,
    requestId?: string | number,
  ): Promise<unknown> {
    if (!isRecord(params)) {
      throw new Error("tools/call params must be an object");
    }
    const name = params.name;
    if (
      typeof name !== "string" ||
      !this.allowedToolNames.includes(name as McpToolName)
    ) {
      throw new Error("Unknown OwnerFlow tool");
    }
    const toolName = name as McpToolName;
    const args = validateArguments(toolName, params.arguments, this.kind);
    const operation = toolName.startsWith("memory_")
      ? toolName.slice("memory_".length)
      : toolName;
    const path = typeof args.path === "string" ? args.path : undefined;
    const baseRequest: Record<string, unknown> = {
      operation,
      stage: "execute",
      ...(typeof args.mode === "string" ? { mode: args.mode } : {}),
      ...(path ? { path } : {}),
      ...(typeof args.content === "string" ? { content: args.content } : {}),
      ...(typeof args.keyword === "string" ? { keyword: args.keyword } : {}),
      ...(typeof args.startLine === "number"
        ? { startLine: args.startLine }
        : {}),
      ...(typeof args.lineCount === "number"
        ? { lineCount: args.lineCount }
        : {}),
      ...(typeof args.confirmPrefix === "string"
        ? { confirmPrefix: args.confirmPrefix }
        : {}),
      ...(typeof args.endLine === "number" ? { endLine: args.endLine } : {}),
      ...(typeof args.endSuffix === "string"
        ? { endSuffix: args.endSuffix }
        : {}),
      ...(typeof args.full === "boolean" ? { full: args.full } : {}),
      ...(typeof args.lineNumbers === "boolean"
        ? { lineNumbers: args.lineNumbers }
        : {}),
      ...(typeof args.pattern === "string" ? { pattern: args.pattern } : {}),
      ...(typeof args.script === "string" ? { script: args.script } : {}),
      ...(typeof args.inPlace === "boolean" ? { inPlace: args.inPlace } : {}),
      ...(Array.isArray(args.stages) ? { stages: args.stages } : {}),
      ...(typeof args.preset === "string" ? { preset: args.preset } : {}),
      ...(typeof args.custom === "string" ? { custom: args.custom } : {}),
      ...(typeof args.name === "string" ? { name: args.name } : {}),
      ...(typeof args.workerName === "string"
        ? { workerName: args.workerName }
        : {}),
      ...(typeof args.model === "string" ? { model: args.model } : {}),
      ...(typeof args.effort === "string" ? { effort: args.effort } : {}),
      ...(typeof args.modelContextWindow === "number"
        ? { modelContextWindow: args.modelContextWindow }
        : {}),
      ...(typeof args.modelAutoCompactTokenLimit === "number"
        ? { modelAutoCompactTokenLimit: args.modelAutoCompactTokenLimit }
        : {}),
      ...(typeof args.system_prompt === "string"
        ? { systemPrompt: args.system_prompt }
        : {}),
      ...(typeof args.workspaceAccess === "string"
        ? { workspaceAccess: args.workspaceAccess }
        : {}),
      ...(typeof args.task === "string" ? { task: args.task } : {}),
      ...(typeof args.message === "string" ? { message: args.message } : {}),
      ...(toolName === "worker_send" &&
      (args.dispatchMode === "queue" || args.dispatchMode === "steer")
        ? { dispatchMode: args.dispatchMode }
        : {}),
      ...(toolName === "worker_read" &&
      (args.mode === "summary" || args.mode === "detail")
        ? { mode: args.mode }
        : {}),
      ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
      ...(typeof args.truncate === "number" ? { truncate: args.truncate } : {}),
      ...(typeof args.path === "string" && toolName === "artifact_submit"
        ? { path: args.path }
        : {}),
      ...(typeof args.reference === "string"
        ? { reference: args.reference }
        : {}),
      ...(typeof args.id === "number" ? { id: args.id } : {}),
      ...(typeof args.title === "string" ? { title: args.title } : {}),
      ...(typeof args.status === "string" ? { status: args.status } : {}),
      ...(Array.isArray(args.workers) ? { workers: args.workers } : {}),
      ...(Array.isArray(args.docs) ? { docs: args.docs } : {}),
      ...(typeof args.includeCompleted === "boolean"
        ? { includeCompleted: args.includeCompleted }
        : {}),
      ...(typeof args.archived === "boolean"
        ? { archived: args.archived }
        : {}),
      ...(requestId !== undefined &&
      (toolName === "create_worker" || toolName === "worker_close")
        ? { requestId: this.sessionId + ":" + requestId }
        : {}),
    };

    const isDocumentFileDelete =
      toolName === "document" &&
      args.mode === "delete" &&
      typeof args.confirmPrefix === "string";
    if (!isDocumentFileDelete) {
      return toToolResult(await this.callCoordinator(baseRequest));
    }

    const prepared = await this.callCoordinator({
      ...baseRequest,
      stage: "prepare",
    });
    if (!isRecord(prepared) || prepared.status !== "awaiting_approval") {
      return toToolResult(prepared);
    }

    const decision = await this.sendRequest("elicitation/create", {
      mode: "form",
      message: getString(prepared.message) ?? "Approve deleting this document?",
      requestedSchema: {
        type: "object",
        properties: {
          confirm: {
            type: "boolean",
            title: "Delete this document",
            description: "Approve only the path shown above.",
          },
        },
        required: ["confirm"],
      },
    });
    if (!approvalWasAccepted(decision)) {
      return toToolResult(
        await this.callCoordinator({
          ...baseRequest,
          stage: "rejected",
        }),
      );
    }

    return toToolResult(await this.callCoordinator(baseRequest));
  }

  private async callCoordinator(
    body: Record<string, unknown>,
  ): Promise<unknown> {
    try {
      const response = await this.fetchImpl(this.options.endpoint, {
        method: "POST",
        headers: {
          authorization: "Bearer " + this.options.token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const result = (await response.json()) as unknown;
      if (!response.ok) {
        return {
          status: "failed",
          operation: body.operation,
          ...(typeof body.path === "string" ? { path: body.path } : {}),
          message:
            isRecord(result) && typeof result.error === "string"
              ? result.error
              : "Coordinator Memory bridge failed",
        };
      }
      return result;
    } catch (error) {
      return {
        status: "failed",
        operation: body.operation,
        ...(typeof body.path === "string" ? { path: body.path } : {}),
        message:
          "Coordinator Memory bridge unavailable: " +
          (error instanceof Error ? error.message : "request failed"),
      };
    }
  }

  private sendRequest(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    const pending = deferred<unknown>();
    this.pending.set(String(id), pending);
    this.options.write({ jsonrpc: "2.0", id, method, params });
    const timeout = setTimeout(() => {
      const active = this.pending.get(String(id));
      if (active === pending) {
        this.pending.delete(String(id));
        pending.reject(new Error("MCP elicitation timed out"));
      }
    }, this.requestTimeoutMs);
    return pending.promise.finally(() => clearTimeout(timeout));
  }
}

export async function runMcpServerProcess(): Promise<void> {
  const endpoint = process.env.OWNERFLOW_MCP_ENDPOINT;
  const token = process.env.OWNERFLOW_MCP_TOKEN;
  if (!endpoint || !token) {
    process.stderr.write(
      "OwnerFlow Memory MCP requires Coordinator credentials\n",
    );
    process.exitCode = 1;
    return;
  }

  const session = new McpServerSession({
    endpoint,
    token,
    kind: process.env.OWNERFLOW_MCP_KIND === "worker" ? "worker" : "owner",
    allowedToolNames: allowedMcpToolNamesForKind(
      process.env.OWNERFLOW_MCP_KIND,
    ),
    write: (message) => process.stdout.write(JSON.stringify(message) + "\n"),
  });
  const input = createInterface({ input: process.stdin });
  input.on("line", (line) => {
    void session.handleLine(line);
  });
  await new Promise<void>((resolve) => input.once("close", resolve));
  session.close();
}
