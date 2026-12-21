import { MCP_SERVER_NAME } from "../mcp/constants";

import {
  isRecord,
  getString,
  getBoolean,
  getArray,
  getRecord,
  getNumber,
  normalizeRequestId,
  type JsonRecord,
} from "../support/json";

import { nowIso, shortId } from "../support/identity";

import { getAppServerErrorInfo, redactAppServerErrorText } from "./client";
import { messageImageIdFromStoredPath } from "../messaging/attachments";

import {
  type Agent,
  type AsyncChoiceQuestion,
  type CommandExecutionApprovalDecisionName,
  type MessageImageAttachmentReference,
  type PermissionsApprovalRequest,
  type TemporarySessionStatus,
  type TimelineActionItem,
  type TimelineItem,
  type ToolRequestUserInputRequest,
  type McpElicitationSchema,
} from "@ownerflow/shared";

export const EMPTY_BASE_INSTRUCTIONS = "";

function trustedMessageTimestamp(
  rawItem: JsonRecord,
  receivedAt?: string,
): string | undefined {
  const providerTimestamp =
    getString(rawItem.timestamp) ?? getString(rawItem.createdAt);
  if (providerTimestamp && Number.isFinite(Date.parse(providerTimestamp))) {
    return providerTimestamp;
  }
  return receivedAt && Number.isFinite(Date.parse(receivedAt))
    ? receivedAt
    : undefined;
}

export function providerTurnStartedAt(
  turn: JsonRecord | undefined,
): string | undefined {
  const providerStart = turn?.startedAt;
  if (typeof providerStart === "number" && Number.isFinite(providerStart)) {
    const startedAt = new Date(providerStart * 1000);
    return Number.isFinite(startedAt.getTime())
      ? startedAt.toISOString()
      : undefined;
  }
  const startedAt = getString(providerStart);
  return startedAt && Number.isFinite(Date.parse(startedAt))
    ? startedAt
    : undefined;
}

function normalizeFunctionCallOutput(value: unknown): { body: string } {
  const body =
    typeof value === "string"
      ? value
      : Array.isArray(value)
        ? value
            .filter(isRecord)
            .filter((entry) => entry.type === "input_text")
            .map((entry) => getString(entry.text) ?? "")
            .filter(Boolean)
            .join("\n")
        : "";
  return { body };
}

export function fileChangePath(change: JsonRecord): string | undefined {
  return (
    getString(change.path) ??
    getString(change.newPath) ??
    getString(change.oldPath)
  );
}

function normalizeFileChanges(rawChanges: unknown): {
  paths: Array<string>;
  detail?: string;
} {
  const changes = getArray(rawChanges) ?? [];
  const paths: Array<string> = [];
  const diffs: Array<string> = [];

  for (const change of changes) {
    if (!isRecord(change)) {
      continue;
    }

    const path = fileChangePath(change);
    if (path) {
      paths.push(path);
    }

    const diff = getString(change.diff);
    if (diff) {
      diffs.push(diff);
    }
  }

  return {
    paths: Array.from(new Set(paths)),
    detail: diffs.length > 0 ? diffs.join("\n\n") : undefined,
  };
}

function commandExecutionText(rawItem: JsonRecord): string {
  const command = getString(rawItem.command);
  if (command?.trim()) {
    return command;
  }
  return (getArray(rawItem.commandActions) ?? [])
    .map((action) => getString(getRecord(action)?.command)?.trim() ?? "")
    .filter(Boolean)
    .join("\n");
}

export function isUnsupportedAppServerRequestError(error: unknown): boolean {
  const safe = getAppServerErrorInfo(error, "Unexpected app-server failure");
  const category = safe.category?.toLowerCase() ?? "";
  const message = safe.message.toLowerCase();
  return (
    category.includes("notfound") ||
    category.includes("unsupported") ||
    category.includes("unimplemented") ||
    category.includes("notimplemented") ||
    category.includes("unknownmethod") ||
    message.includes("not found") ||
    message.includes("unsupported") ||
    message.includes("not implemented") ||
    message.includes("unknown method")
  );
}

export interface StartedThreadResponse {
  thread: JsonRecord;
  threadId: string;
}

export function parseStartedThreadResponse(
  response: unknown,
  operation: "thread/start" | "thread/resume" = "thread/start",
): StartedThreadResponse {
  const thread = getRecord(getRecord(response)?.thread);
  const threadId = getString(thread?.id);
  if (!thread || !threadId) {
    throw new Error(
      operation === "thread/start"
        ? "thread/start did not return a thread id"
        : "thread/resume did not return a thread",
    );
  }
  return { thread, threadId };
}

export function updateFileChangeItem(
  item: TimelineItem,
  rawChanges: unknown,
): TimelineItem {
  if (item.kind !== "activity" || item.activityType !== "fileChange") {
    return item;
  }

  const normalized = normalizeFileChanges(rawChanges);
  return {
    ...item,
    body: normalized.paths.join(", "),
    paths: normalized.paths,
    detail: normalized.detail,
  };
}

function cloneMcpActivityValue(
  value: unknown,
  ancestors = new Set<object>(),
): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value !== "object") {
    return undefined;
  }
  if (ancestors.has(value)) {
    return "[Circular]";
  }

  const nextAncestors = new Set(ancestors);
  nextAncestors.add(value);
  if (Array.isArray(value)) {
    return value.map((entry) => cloneMcpActivityValue(entry, nextAncestors));
  }

  const result: JsonRecord = {};
  for (const [key, entry] of Object.entries(value)) {
    const cloned = cloneMcpActivityValue(entry, nextAncestors);
    if (cloned !== undefined) {
      result[key] = cloned;
    }
  }
  return result;
}

function safeMcpActivityValue(value: unknown): unknown {
  return cloneMcpActivityValue(value);
}

function mcpActivityDetail(
  rawItem: JsonRecord,
  phase: "request" | "result",
): string | undefined {
  const request = safeMcpActivityValue(
    rawItem.arguments ?? rawItem.input ?? rawItem.params,
  );
  const hasResult = rawItem.result !== undefined && rawItem.result !== null;
  const result = hasResult ? safeMcpActivityValue(rawItem.result) : undefined;
  const rawError = getRecord(rawItem.error);
  const error =
    getString(rawItem.error) ??
    getString(rawError?.message) ??
    getString(rawError?.detail);
  const detail: JsonRecord = { phase };
  if (request !== undefined) {
    detail.request = request;
  }
  if (result !== undefined) {
    detail.result = result;
  }
  if (error) {
    detail.error = redactAppServerErrorText(error);
  }
  return Object.keys(detail).length > 1
    ? JSON.stringify(detail, null, 2)
    : JSON.stringify(detail);
}

function normalizeAsyncChoiceQuestions(
  itemId: string,
  rawQuestions: unknown,
): AsyncChoiceQuestion[] | undefined {
  if (!Array.isArray(rawQuestions)) {
    return undefined;
  }
  return rawQuestions.flatMap((rawQuestion, index) => {
    if (!isRecord(rawQuestion)) {
      return [];
    }
    const options =
      rawQuestion.options === null || rawQuestion.options === undefined
        ? null
        : Array.isArray(rawQuestion.options)
          ? rawQuestion.options.filter(
              (option): option is string => typeof option === "string",
            )
          : null;
    return [
      {
        id: JSON.stringify(["request_user_input_async", itemId, index]),
        title: getString(rawQuestion.title) ?? "",
        options,
      },
    ];
  });
}

export function normalizeThreadItem(
  rawItem: unknown,
  ownerName: string,
  now: () => Date,
  receivedAt?: string,
  agentKind: Agent["kind"] = "owner",
): TimelineItem | null {
  if (!isRecord(rawItem) || typeof rawItem.type !== "string") {
    return null;
  }

  const id = getString(rawItem.id) ?? rawItem.type + "-" + shortId();

  switch (rawItem.type) {
    case "userMessage": {
      const content = getArray(rawItem.content) ?? [];
      let body = "";
      let nextImageNumber = 1;
      const inlineImages: MessageImageAttachmentReference[] = [];
      const usedMarkerStarts = new Set<number>();
      for (const entry of content) {
        if (!isRecord(entry)) continue;
        if (typeof entry.text === "string") {
          body += entry.text;
          for (const match of entry.text.matchAll(/\[Image #(\d+)\]/g)) {
            nextImageNumber = Math.max(nextImageNumber, Number(match[1]) + 1);
          }
        }
        const imageId =
          typeof entry.path === "string"
            ? messageImageIdFromStoredPath(entry.path)
            : undefined;
        if (!imageId) continue;

        const marker = Array.from(body.matchAll(/\[Image #\d+\]/g)).find(
          (match) =>
            match.index !== undefined && !usedMarkerStarts.has(match.index),
        );
        const placeholder = marker?.[0] ?? `[Image #${nextImageNumber++}]`;
        const start = marker?.index ?? body.length;
        if (!marker) body += placeholder;
        const end = start + placeholder.length;
        usedMarkerStarts.add(start);
        inlineImages.push({ id: imageId, placeholder, start, end });
      }

      const timestamp = trustedMessageTimestamp(rawItem);
      return {
        id,
        kind: "message",
        authorKind: "user",
        authorLabel: "User",
        body,
        ...(inlineImages.length ? { inlineImages } : {}),
        createdAt: nowIso(now),
        ...(timestamp ? { timestamp } : {}),
        deliveryStatus: "sent",
        clientUserMessageId: getString(rawItem.clientId) ?? undefined,
        itemId: id,
      };
    }
    case "agentMessage": {
      const asyncQuestions = normalizeAsyncChoiceQuestions(
        id,
        rawItem.questions,
      );
      const timestamp = trustedMessageTimestamp(rawItem, receivedAt);
      return {
        id,
        kind: "message",
        authorKind: agentKind,
        authorLabel: ownerName,
        body: getString(rawItem.text) ?? "",
        createdAt: nowIso(now),
        ...(timestamp ? { timestamp } : {}),
        deliveryStatus: "sent",
        itemId: id,
        ...(asyncQuestions ? { asyncQuestions } : {}),
      };
    }
    case "reasoning": {
      const summary = getArray(rawItem.summary)
        ?.map((entry) => (typeof entry === "string" ? entry : ""))
        .filter(Boolean)
        .join("\n");

      return {
        kind: "activity",
        id,
        activityType: "reasoning",
        title: "Reasoning",
        body: summary || "",
      };
    }
    case "plan":
      return {
        kind: "activity",
        id,
        activityType: "reasoning",
        title: "Plan",
        body: getString(rawItem.text) ?? "",
      };
    case "commandExecution": {
      const command = commandExecutionText(rawItem);
      const cwd = getString(rawItem.cwd) ?? "";
      const output = getString(rawItem.aggregatedOutput) ?? "";

      return {
        kind: "activity",
        id,
        activityType: "command",
        title: "Ran command",
        body: command,
        detail: output,
        cwd,
        exitCode: getNumber(rawItem.exitCode) ?? null,
        durationMs: getNumber(rawItem.durationMs) ?? null,
        status: getString(rawItem.status) ?? undefined,
      };
    }
    case "fileChange": {
      const normalized = normalizeFileChanges(rawItem.changes);

      return {
        kind: "activity",
        id,
        activityType: "fileChange",
        title: "Edited files",
        body: normalized.paths.join(", "),
        detail: normalized.detail,
        paths: normalized.paths,
        status: getString(rawItem.status) ?? undefined,
      };
    }
    case "mcpToolCall": {
      const server = getString(rawItem.server) ?? "";
      const tool = getString(rawItem.tool) ?? "";
      const args = getRecord(
        safeMcpActivityValue(
          rawItem.arguments ?? rawItem.input ?? rawItem.params,
        ),
      );
      const hasResult = rawItem.result !== undefined && rawItem.result !== null;
      const rawResult = hasResult
        ? safeMcpActivityValue(rawItem.result)
        : undefined;
      const result = getRecord(rawResult);
      const path = getString(args?.path) ?? getString(result?.path);
      const providerStatus = getString(rawItem.status);
      const resultStatus = getString(result?.status);
      const phase = rawResult !== undefined ? "result" : "request";
      return {
        kind: "activity",
        id,
        activityType: "mcpTool",
        title: "MCP tool",
        body: server + "/" + tool + (path ? " - " + path : ""),
        detail: mcpActivityDetail(rawItem, phase),
        status: resultStatus ?? providerStatus ?? undefined,
      };
    }
    case "functionCallOutput": {
      const output = normalizeFunctionCallOutput(rawItem.output);
      const name = getString(rawItem.name) ?? "Application tool output";
      return {
        kind: "activity",
        id,
        activityType: "other",
        title: name,
        body: output.body || undefined,
        detail: name,
        status: "completed",
      };
    }
    case "webSearch":
      return {
        kind: "activity",
        id,
        activityType: "webSearch",
        title: "Web search",
        body: getString(rawItem.query) ?? "",
        status: getString(rawItem.status) ?? undefined,
      };
    case "contextCompaction":
      return {
        kind: "activity",
        id,
        activityType: "compaction",
        title: "Context Compacted",
        status: "completed",
      };
    case "imageView":
      return {
        kind: "activity",
        id,
        activityType: "other",
        title: "Viewed Image",
        body: getString(rawItem.path) ?? "",
      };
    case "warning":
      return {
        kind: "activity",
        id,
        activityType: "warning",
        title: "Warning",
        body: getString(rawItem.message) ?? "",
      };
    case "error":
      return {
        kind: "activity",
        id,
        activityType: "error",
        title: "Error",
        body: getString(rawItem.message) ?? "",
      };
    case "enteredReviewMode":
      return {
        kind: "activity",
        id,
        activityType: "other",
        title: "Entered review mode",
        body: getString(rawItem.review) ?? "",
      };
    case "exitedReviewMode":
      return {
        kind: "activity",
        id,
        activityType: "other",
        title: "Exited review mode",
        body: getString(rawItem.review) ?? "",
      };
    default:
      return {
        kind: "activity",
        id,
        activityType: "other",
        title: rawItem.type,
        body: "",
      };
  }
}

export function normalizeTurnItems(
  rawTurnItems: unknown,
  ownerName: string,
  now: () => Date,
  receivedAt?: string,
  agentKind: Agent["kind"] = "owner",
): Array<TimelineItem> {
  const items = getArray(rawTurnItems) ?? [];
  return items
    .map((item) =>
      normalizeThreadItem(item, ownerName, now, receivedAt, agentKind),
    )
    .filter((item): item is TimelineItem => item !== null);
}

export function normalizeThreadStatus(
  rawStatus: unknown,
  recoveryFailed = false,
): Agent["status"] {
  if (!isRecord(rawStatus) || typeof rawStatus.type !== "string") {
    return recoveryFailed ? "Recovery failed" : "Idle";
  }

  if (rawStatus.type === "idle") {
    return "Idle";
  }

  if (rawStatus.type === "systemError") {
    return recoveryFailed ? "Recovery failed" : "Error";
  }

  if (rawStatus.type === "active") {
    const flags = getArray(rawStatus.activeFlags) ?? [];
    const hasBlockingFlag = flags.some(
      (flag) => flag === "waitingOnApproval" || flag === "waitingOnUserInput",
    );

    return hasBlockingFlag ? "Action required" : "Running";
  }

  if (rawStatus.type === "notLoaded") {
    return recoveryFailed ? "Recovery failed" : "Idle";
  }

  return recoveryFailed ? "Recovery failed" : "Error";
}

export function normalizeTemporaryThreadStatus(
  rawStatus: unknown,
  recoveryFailed = false,
): TemporarySessionStatus {
  const status = normalizeThreadStatus(rawStatus, recoveryFailed);
  if (status === "Active") {
    return "Running";
  }
  if (status === "Waiting for Owner") {
    return "Idle";
  }
  if (status === "Completed") {
    return "Idle";
  }
  if (status === "Needs Owner") {
    return "Action required";
  }
  if (status === "Blocked") {
    return "Error";
  }
  return status as TemporarySessionStatus;
}

export function normalizeTurnStatus(
  rawStatus: unknown,
  recoveryFailed = false,
): Agent["status"] {
  const status = getString(rawStatus);

  if (status === "inProgress") {
    return "Running";
  }

  if (status === "completed") {
    return "Idle";
  }

  if (status === "interrupted") {
    return "Interrupted";
  }

  if (status === "failed") {
    return recoveryFailed ? "Recovery failed" : "Error";
  }

  return recoveryFailed ? "Recovery failed" : "Idle";
}

export function isAccountReady(accountResponse: unknown): boolean {
  const account = getRecord(accountResponse);
  const requiresOpenaiAuth = getBoolean(account?.requiresOpenaiAuth) ?? true;
  const currentAccount = getRecord(account?.account);
  return !requiresOpenaiAuth || Boolean(currentAccount);
}

const commandApprovalDecisionNames =
  new Set<CommandExecutionApprovalDecisionName>([
    "accept",
    "acceptForSession",
    "acceptWithExecpolicyAmendment",
    "applyNetworkPolicyAmendment",
    "decline",
    "cancel",
  ]);

function normalizeCommandApprovalDecisionNames(
  value: unknown,
): Array<CommandExecutionApprovalDecisionName> | undefined {
  const decisions = getArray(value);
  if (!decisions) {
    return undefined;
  }

  return decisions.flatMap((decision) => {
    if (
      typeof decision === "string" &&
      commandApprovalDecisionNames.has(
        decision as CommandExecutionApprovalDecisionName,
      )
    ) {
      return [decision as CommandExecutionApprovalDecisionName];
    }

    if (!isRecord(decision)) {
      return [];
    }

    return [
      "acceptWithExecpolicyAmendment",
      "applyNetworkPolicyAmendment",
    ].filter(
      (name): name is CommandExecutionApprovalDecisionName => name in decision,
    );
  });
}

export function normalizeActionRequest(
  rawRequest: JsonRecord,
): TimelineActionItem | null {
  const id = normalizeRequestId(rawRequest.id) ?? "action-" + shortId();
  const method = getString(rawRequest.method);
  const params = getRecord(rawRequest.params) ?? ({} as JsonRecord);

  if (method === "item/commandExecution/requestApproval") {
    return {
      kind: "action",
      actionKind: method,
      status: "pending",
      id,
      title: "Command approval",
      threadId: getString(params.threadId) ?? "",
      turnId: getString(params.turnId) ?? "",
      itemId: getString(params.itemId) ?? "",
      startedAtMs: getNumber(params.startedAtMs) ?? Date.now(),
      reason: getString(params.reason) ?? null,
      command: getString(params.command) ?? null,
      cwd: getString(params.cwd) ?? null,
      availableDecisions: normalizeCommandApprovalDecisionNames(
        params.availableDecisions,
      ),
    };
  }

  if (method === "item/fileChange/requestApproval") {
    return {
      kind: "action",
      actionKind: method,
      status: "pending",
      id,
      title: "File change approval",
      threadId: getString(params.threadId) ?? "",
      turnId: getString(params.turnId) ?? "",
      itemId: getString(params.itemId) ?? "",
      startedAtMs: getNumber(params.startedAtMs) ?? Date.now(),
      reason: getString(params.reason) ?? null,
      grantRoot: getString(params.grantRoot) ?? null,
    };
  }

  if (method === "item/permissions/requestApproval") {
    return {
      kind: "action",
      actionKind: method,
      status: "pending",
      id,
      title: "Permission approval",
      threadId: getString(params.threadId) ?? "",
      turnId: getString(params.turnId) ?? "",
      itemId: getString(params.itemId) ?? "",
      environmentId: getString(params.environmentId) ?? null,
      startedAtMs: getNumber(params.startedAtMs) ?? Date.now(),
      cwd: getString(params.cwd) ?? "",
      reason: getString(params.reason) ?? null,
      permissions:
        (params.permissions as PermissionsApprovalRequest["permissions"]) ?? {
          network: null,
          fileSystem: null,
        },
    };
  }

  if (method === "item/tool/requestUserInput") {
    return {
      kind: "action",
      actionKind: method,
      status: "pending",
      id,
      title: "User input required",
      threadId: getString(params.threadId) ?? "",
      turnId: getString(params.turnId) ?? "",
      itemId: getString(params.itemId) ?? "",
      questions: (getArray(params.questions) ??
        []) as ToolRequestUserInputRequest["questions"],
      isBlocking: getBoolean(params.isBlocking) ?? true,
      autoResolutionMs: getNumber(params.autoResolutionMs) ?? null,
    };
  }

  if (method === "mcpServer/elicitation/request") {
    const mode = getString(params.mode);

    if (mode === "form") {
      const serverName = getString(params.serverName) ?? "";
      return {
        kind: "action",
        actionKind: method,
        status: "pending",
        id,
        title:
          serverName === MCP_SERVER_NAME
            ? "Project Memory approval"
            : "MCP form",
        threadId: getString(params.threadId) ?? "",
        turnId: getString(params.turnId) ?? null,
        serverName,
        mode,
        message: getString(params.message) ?? "",
        requestedSchema: params.requestedSchema as McpElicitationSchema,
        _meta: params._meta ?? null,
      };
    }

    if (mode === "openai/form") {
      return {
        kind: "action",
        actionKind: method,
        status: "pending",
        id,
        title: "MCP form",
        threadId: getString(params.threadId) ?? "",
        turnId: getString(params.turnId) ?? null,
        serverName: getString(params.serverName) ?? "",
        mode,
        message: getString(params.message) ?? "",
        requestedSchema: params.requestedSchema,
        _meta: params._meta ?? null,
      };
    }

    if (mode === "url") {
      return {
        kind: "action",
        actionKind: method,
        status: "pending",
        id,
        title: "MCP URL",
        threadId: getString(params.threadId) ?? "",
        turnId: getString(params.turnId) ?? null,
        serverName: getString(params.serverName) ?? "",
        mode,
        message: getString(params.message) ?? "",
        url: getString(params.url) ?? "",
        elicitationId: getString(params.elicitationId) ?? "",
        _meta: params._meta ?? null,
      };
    }
  }

  return null;
}
