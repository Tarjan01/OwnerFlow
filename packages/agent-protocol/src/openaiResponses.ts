import {
  PROTOCOL_CONTRACT_VERSION,
  type ProtocolCacheHintsV1,
  type ProtocolErrorEventV1,
  type ProtocolEventV1,
  type ProtocolProviderErrorV1,
  type ProtocolProviderEventV1,
  type ProtocolProviderName,
  type ProtocolReasoningEventV1,
  type ProtocolSendOutcomeV1,
  type ProtocolSessionRefV1,
  type ProtocolSessionStartInputV1,
  type ProtocolSessionV1,
  type ProtocolTerminalEventV1,
  type ProtocolTerminalStatusV1,
  type ProtocolTextEventV1,
  type ProtocolToolCallEventV1,
  type ProtocolToolResultV1,
  type ProtocolToolResultsInputV1,
  type ProtocolTurnInputV1,
  type ProtocolTurnOptionsV1,
  type ProtocolTurnResultV1,
  type ProtocolContextCheckpointV1,
  type ProtocolUsageEventV1,
  type ProtocolUsageV1,
  type ProtocolV1,
} from "./contract";
import {
  activeProtocolContextEntries,
  assertProtocolContextReplayable,
} from "./contextCheckpoint";

type JsonRecord = Record<string, unknown>;

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const OPENAI_PROVIDER = "openai-responses";

export type ProtocolFetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface OpenAIResponsesProtocolOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: ProtocolFetch;
  provider?: ProtocolProviderName;
  /** Testable opaque id source; production callers can omit it. */
  idFactory?: (prefix: string) => string;
}

interface SseMessage {
  event?: string;
  data: string;
}

interface ToolAccumulator {
  key: string;
  callId: string;
  name: string;
  toolType?: string;
  arguments: unknown;
  raw: unknown;
  emitted: boolean;
  providerSequence?: number | string;
}

interface StreamState {
  sequence: number;
  events: ProtocolEventV1[];
  responseId?: string;
  continuationId?: string;
  rawResponse?: unknown;
  usage?: ProtocolUsageV1;
  terminalSeen: boolean;
  tools: Map<string, ToolAccumulator>;
}

interface ActiveRequest {
  controller: AbortController;
  externalSignal?: AbortSignal;
  removeExternalAbort?: () => void;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function cloneValue<T>(value: T): T {
  if (value === undefined || value === null) {
    return value;
  }
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Provider extension values are opaque; retaining the reference is safer
      // than dropping them when a host cannot clone a custom value.
    }
  }
  return value;
}

function randomOpaqueId(prefix: string): string {
  const randomUuid = globalThis.crypto?.randomUUID;
  if (typeof randomUuid === "function") {
    return `${prefix}_${randomUuid.call(globalThis.crypto)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

function responsesUrl(baseUrl: string | undefined): string {
  const base = (baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  return base.endsWith("/responses") ? base : `${base}/responses`;
}

function extensionsOf(
  record: JsonRecord,
  knownKeys: readonly string[],
): Record<string, unknown> | undefined {
  const known = new Set(knownKeys);
  const extensionEntries = Object.entries(record).filter(
    ([key]) => !known.has(key),
  );
  return extensionEntries.length > 0
    ? Object.fromEntries(extensionEntries)
    : undefined;
}

function readResponseId(record: JsonRecord): string | undefined {
  return (
    asString(record.response_id) ??
    asString(record.responseId) ??
    asString(record.id)
  );
}

function readProviderSequence(record: JsonRecord): number | string | undefined {
  const sequence = record.sequence_number ?? record.sequenceNumber;
  return asNumber(sequence) ?? asString(sequence);
}

function responseObject(record: JsonRecord): JsonRecord | undefined {
  return isRecord(record.response) ? record.response : undefined;
}

function normalizeProviderError(
  value: unknown,
  status?: number,
  fallback = "Provider request failed",
): ProtocolProviderErrorV1 {
  if (value instanceof Error) {
    return {
      message: value.message || fallback,
      ...(status === undefined ? {} : { status }),
      raw: value,
    };
  }
  if (!isRecord(value)) {
    return {
      message: asString(value) ?? fallback,
      ...(status === undefined ? {} : { status }),
      raw: cloneValue(value),
    };
  }

  const nested = isRecord(value.error) ? value.error : value;
  const message =
    asString(nested.message) ??
    asString(nested.detail) ??
    asString(value.message) ??
    fallback;
  const code = nested.code ?? value.code;
  const type = asString(nested.type) ?? asString(value.type);
  const param = asString(nested.param) ?? asString(value.param);
  return {
    message,
    ...(code === undefined ? {} : { code: asString(code) ?? asNumber(code) }),
    ...(type === undefined ? {} : { type }),
    ...(param === undefined ? {} : { param }),
    ...(status === undefined ? {} : { status }),
    raw: cloneValue(value),
    extensions: extensionsOf(nested, [
      "message",
      "detail",
      "code",
      "type",
      "param",
    ]),
  };
}

function usageFrom(value: unknown): ProtocolUsageV1 | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const inputDetails = isRecord(value.input_tokens_details)
    ? value.input_tokens_details
    : isRecord(value.prompt_tokens_details)
      ? value.prompt_tokens_details
      : undefined;
  const outputDetails = isRecord(value.output_tokens_details)
    ? value.output_tokens_details
    : undefined;
  const cachedInputTokens =
    asNumber(value.cached_tokens) ??
    asNumber(value.cached_input_tokens) ??
    asNumber(value.cache_read_input_tokens) ??
    asNumber(inputDetails?.cached_tokens) ??
    asNumber(inputDetails?.cache_read_tokens);
  const usage: ProtocolUsageV1 = {
    ...(asNumber(value.input_tokens) === undefined
      ? {}
      : { inputTokens: asNumber(value.input_tokens) }),
    ...(asNumber(value.prompt_tokens) === undefined
      ? {}
      : { inputTokens: asNumber(value.prompt_tokens) }),
    ...(asNumber(value.output_tokens) === undefined
      ? {}
      : { outputTokens: asNumber(value.output_tokens) }),
    ...(asNumber(value.completion_tokens) === undefined
      ? {}
      : { outputTokens: asNumber(value.completion_tokens) }),
    ...(asNumber(value.total_tokens) === undefined
      ? {}
      : { totalTokens: asNumber(value.total_tokens) }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(asNumber(value.cache_write_input_tokens) === undefined
      ? {}
      : { cacheWriteInputTokens: asNumber(value.cache_write_input_tokens) }),
    ...(asNumber(outputDetails?.reasoning_tokens) === undefined
      ? {}
      : { reasoningOutputTokens: asNumber(outputDetails?.reasoning_tokens) }),
    raw: cloneValue(value),
    extensions: extensionsOf(value, [
      "input_tokens",
      "prompt_tokens",
      "output_tokens",
      "completion_tokens",
      "total_tokens",
      "cached_tokens",
      "cached_input_tokens",
      "cache_read_input_tokens",
      "cache_write_input_tokens",
      "input_tokens_details",
      "prompt_tokens_details",
      "output_tokens_details",
    ]),
  };
  return usage;
}

function statusFrom(
  type: string,
  response: JsonRecord | undefined,
): ProtocolTerminalStatusV1 {
  const responseStatus = asString(response?.status)?.toLowerCase();
  if (responseStatus === "completed") return "completed";
  if (
    responseStatus === "requires_action" ||
    responseStatus === "requires-action"
  ) {
    return "requires_action";
  }
  if (responseStatus === "failed") return "failed";
  if (responseStatus === "incomplete") return "incomplete";
  if (responseStatus === "cancelled" || responseStatus === "canceled")
    return "cancelled";
  if (type.includes("completed")) return "completed";
  if (type.includes("failed")) return "failed";
  if (type.includes("incomplete")) return "incomplete";
  if (type.includes("cancel")) return "cancelled";
  return "unknown";
}

function isTerminalType(type: string): boolean {
  return (
    type === "response.completed" ||
    type === "response.done" ||
    type === "response.failed" ||
    type === "response.incomplete" ||
    type === "response.cancelled" ||
    type === "response.canceled" ||
    type === "completed" ||
    type === "failed" ||
    type === "incomplete" ||
    type === "cancelled" ||
    type === "canceled"
  );
}

function eventBase(
  state: StreamState,
  record: JsonRecord,
  responseId?: string,
): {
  version: 1;
  sequence: number;
  providerSequence?: number | string;
  responseId?: string;
  raw: unknown;
  extensions?: Record<string, unknown>;
} {
  const providerSequence = readProviderSequence(record);
  return {
    version: PROTOCOL_CONTRACT_VERSION,
    sequence: ++state.sequence,
    ...(providerSequence === undefined ? {} : { providerSequence }),
    ...(responseId === undefined ? {} : { responseId }),
    raw: cloneValue(record),
  };
}

function emitEvent(state: StreamState, event: ProtocolEventV1): void {
  state.events.push(event);
}

function textEvent(
  state: StreamState,
  record: JsonRecord,
  responseId: string | undefined,
  delta: string,
): ProtocolTextEventV1 {
  return {
    ...eventBase(state, record, responseId),
    type: "text",
    delta,
    text: delta,
    extensions: extensionsOf(record, [
      "type",
      "delta",
      "text",
      "response_id",
      "responseId",
      "sequence_number",
      "sequenceNumber",
    ]),
  };
}

function reasoningEvent(
  state: StreamState,
  record: JsonRecord,
  responseId: string | undefined,
  delta: string,
): ProtocolReasoningEventV1 {
  const summary = asString(record.summary) ?? asString(record.text);
  const encryptedContent =
    asString(record.encrypted_content) ?? asString(record.encryptedContent);
  return {
    ...eventBase(state, record, responseId),
    type: "reasoning",
    delta,
    ...(summary === undefined ? {} : { summary }),
    ...(encryptedContent === undefined ? {} : { encryptedContent }),
    extensions: extensionsOf(record, [
      "type",
      "delta",
      "text",
      "summary",
      "encrypted_content",
      "encryptedContent",
      "response_id",
      "responseId",
      "sequence_number",
      "sequenceNumber",
    ]),
  };
}

function toolFields(record: JsonRecord): {
  callId?: string;
  name?: string;
  arguments?: unknown;
  toolType?: string;
} {
  const item = isRecord(record.item) ? record.item : record;
  const fn = isRecord(item.function) ? item.function : undefined;
  const argumentsValue =
    item.arguments ??
    item.input ??
    fn?.arguments ??
    record.arguments ??
    record.input ??
    record.delta;
  return {
    callId:
      asString(item.call_id) ??
      asString(item.callId) ??
      asString(record.call_id) ??
      asString(record.callId) ??
      asString(item.id),
    name: asString(item.name) ?? asString(fn?.name) ?? asString(record.name),
    ...(argumentsValue === undefined ? {} : { arguments: argumentsValue }),
    toolType: asString(item.type) ?? asString(record.tool_type),
  };
}

function mergeArguments(current: unknown, next: unknown): unknown {
  if (typeof current === "string" && typeof next === "string") {
    return current + next;
  }
  return next === undefined ? current : next;
}

function toolKey(record: JsonRecord, fields: { callId?: string }): string {
  const item = isRecord(record.item) ? record.item : record;
  return (
    asString(record.item_id) ??
    asString(record.itemId) ??
    asString(item.id) ??
    fields.callId ??
    String(record.output_index ?? record.outputIndex ?? "tool")
  );
}

function toolCallEvent(
  state: StreamState,
  record: JsonRecord,
  responseId: string | undefined,
  tool: ToolAccumulator,
): ProtocolToolCallEventV1 {
  return {
    ...eventBase(state, record, responseId),
    type: "tool_call",
    callId: tool.callId,
    name: tool.name,
    arguments: cloneValue(tool.arguments),
    ...(tool.toolType === undefined ? {} : { toolType: tool.toolType }),
    extensions: extensionsOf(record, [
      "type",
      "item",
      "item_id",
      "itemId",
      "output_index",
      "outputIndex",
      "call_id",
      "callId",
      "name",
      "arguments",
      "input",
      "sequence_number",
      "sequenceNumber",
      "response_id",
      "responseId",
    ]),
  };
}

function usageEvent(
  state: StreamState,
  record: JsonRecord,
  responseId: string | undefined,
  usage: ProtocolUsageV1,
): ProtocolUsageEventV1 {
  return {
    ...eventBase(state, record, responseId),
    type: "usage",
    usage,
    extensions: extensionsOf(record, ["type", "usage"]),
  };
}

function providerEvent(
  state: StreamState,
  record: JsonRecord,
  responseId: string | undefined,
  providerType: string,
): ProtocolProviderEventV1 {
  return {
    ...eventBase(state, record, responseId),
    type: "provider_event",
    providerType,
    data: cloneValue(record),
    extensions: extensionsOf(record, ["type", "response_id", "responseId"]),
  };
}

function errorEvent(
  state: StreamState,
  record: JsonRecord,
  responseId: string | undefined,
  error: ProtocolProviderErrorV1,
  terminal = false,
): ProtocolErrorEventV1 {
  return {
    ...eventBase(state, record, responseId),
    type: "error",
    error,
    ...(terminal ? { terminal: true } : {}),
  };
}

function terminalEvent(
  state: StreamState,
  record: JsonRecord,
  responseId: string | undefined,
  status: ProtocolTerminalStatusV1,
  continuationId: string | undefined,
  usage: ProtocolUsageV1 | undefined,
  error: ProtocolProviderErrorV1 | undefined,
): ProtocolTerminalEventV1 {
  return {
    ...eventBase(state, record, responseId),
    type: "turn_terminal",
    status,
    ...(continuationId === undefined ? {} : { continuationId }),
    ...(usage === undefined ? {} : { usage }),
    ...(error === undefined ? {} : { error }),
  };
}

function requiredActionCalls(record: JsonRecord): JsonRecord[] {
  const requiredAction = isRecord(record.required_action)
    ? record.required_action
    : isRecord(record.requiredAction)
      ? record.requiredAction
      : record;
  const submit = isRecord(requiredAction.submit_tool_outputs)
    ? requiredAction.submit_tool_outputs
    : isRecord(requiredAction.submitToolOutputs)
      ? requiredAction.submitToolOutputs
      : requiredAction;
  const calls = submit.tool_calls ?? submit.toolCalls;
  return Array.isArray(calls) ? calls.filter(isRecord) : [];
}

function parseJsonData(data: string): unknown {
  const trimmed = data.trim();
  if (!trimmed || trimmed === "[DONE]") {
    return trimmed === "[DONE]" ? "[DONE]" : undefined;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return data;
  }
}

async function* readSseMessages(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName: string | undefined;
  let dataLines: string[] = [];
  const dispatch = (): SseMessage | undefined => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return undefined;
    }
    const message = { event: eventName, data: dataLines.join("\n") };
    eventName = undefined;
    dataLines = [];
    return message;
  };

  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let lineEnd = buffer.indexOf("\n");
    while (lineEnd >= 0) {
      const line = buffer.slice(0, lineEnd).replace(/\r$/, "");
      buffer = buffer.slice(lineEnd + 1);
      if (line === "") {
        const message = dispatch();
        if (message) yield message;
      } else if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
      lineEnd = buffer.indexOf("\n");
    }
  }

  buffer += decoder.decode();
  if (buffer) {
    const line = buffer.replace(/\r$/, "");
    if (line.startsWith("event:")) eventName = line.slice(6).trim();
    if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  const message = dispatch();
  if (message) yield message;
}

function makeSessionRef(
  input: ProtocolSessionStartInputV1,
  provider: ProtocolProviderName,
  idFactory: (prefix: string) => string,
): ProtocolSessionRefV1 {
  return {
    version: PROTOCOL_CONTRACT_VERSION,
    runtimeId: input.runtimeId ?? idFactory("runtime"),
    sessionId: input.sessionId ?? idFactory("session"),
    provider,
    ...(input.cache ? { cache: cloneValue(input.cache) } : {}),
    ...(input.metadata ? { metadata: cloneValue(input.metadata) } : {}),
  };
}

function cloneSessionRef(ref: ProtocolSessionRefV1): ProtocolSessionRefV1 {
  return {
    ...ref,
    ...(ref.cache ? { cache: cloneValue(ref.cache) } : {}),
    ...(ref.metadata ? { metadata: cloneValue(ref.metadata) } : {}),
    ...(ref.providerState === undefined
      ? {}
      : { providerState: cloneValue(ref.providerState) }),
    ...(ref.contextCheckpoint === undefined
      ? {}
      : { contextCheckpoint: cloneValue(ref.contextCheckpoint) }),
  };
}

function replayInputEntries(
  checkpoint: ProtocolContextCheckpointV1,
  preparedResults?: readonly ProtocolToolResultV1[],
): unknown[] {
  assertProtocolContextReplayable(checkpoint.entries, preparedResults);
  const activeEntries = activeProtocolContextEntries(checkpoint.entries).map(
    ({ entry }) => entry,
  );
  const input: unknown[] = [];
  for (const entry of activeEntries) {
    if (entry.kind === "user_message" || entry.kind === "assistant_message") {
      input.push({
        role: entry.kind === "user_message" ? "user" : "assistant",
        content: entry.text,
      });
    } else if (entry.kind === "compaction_summary") {
      input.push({ role: "assistant", content: entry.text });
    } else if (entry.kind === "reasoning_summary") {
      input.push({ role: "assistant", content: entry.text });
    } else if (entry.kind === "tool_call") {
      input.push({
        type: "function_call",
        call_id: entry.callId,
        name: entry.name,
        arguments:
          typeof entry.arguments === "string"
            ? entry.arguments
            : JSON.stringify(entry.arguments),
      });
    } else if (entry.kind === "tool_output") {
      input.push({
        type: "function_call_output",
        call_id: entry.callId,
        output: entry.output,
      });
    }
  }
  return input;
}

function continuationUserTextItems(
  value: string | readonly string[],
): unknown[] {
  return (Array.isArray(value) ? value : [value]).map((text) => ({
    role: "user",
    content: cloneValue(text),
  }));
}

function combineCache(
  sessionCache: ProtocolCacheHintsV1 | undefined,
  turnCache: ProtocolCacheHintsV1 | undefined,
): ProtocolCacheHintsV1 | undefined {
  if (!sessionCache && !turnCache) return undefined;
  return {
    ...(sessionCache ?? {}),
    ...(turnCache ?? {}),
    ...(sessionCache?.extensions || turnCache?.extensions
      ? {
          extensions: {
            ...(sessionCache?.extensions ?? {}),
            ...(turnCache?.extensions ?? {}),
          },
        }
      : {}),
  };
}

function providerStatusOutcome(status: number): ProtocolSendOutcomeV1 {
  return status >= 400 && status < 500 ? "rejected" : "uncertain";
}

function errorResponseBody(response: Response): Promise<unknown> {
  return response
    .text()
    .then((text) => {
      if (!text) return undefined;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return text;
      }
    })
    .catch(() => undefined);
}

export class OpenAIResponsesProtocol implements ProtocolV1 {
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly fetcher: ProtocolFetch;
  private readonly provider: ProtocolProviderName;
  private readonly idFactory: (prefix: string) => string;

  constructor(options: OpenAIResponsesProtocolOptions) {
    this.apiKey = options.apiKey;
    this.endpoint = responsesUrl(options.baseUrl);
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.provider = options.provider ?? OPENAI_PROVIDER;
    this.idFactory = options.idFactory ?? randomOpaqueId;
  }

  startSession(input: ProtocolSessionStartInputV1 = {}): ProtocolSessionV1 {
    return new OpenAIResponsesSession(
      this,
      makeSessionRef(input, this.provider, this.idFactory),
    );
  }

  resumeSession(ref: ProtocolSessionRefV1): ProtocolSessionV1 {
    if (ref.version !== PROTOCOL_CONTRACT_VERSION) {
      throw new Error(
        `Unsupported protocol session version: ${String(ref.version)}`,
      );
    }
    if (ref.provider !== this.provider) {
      throw new Error(
        `Session belongs to provider ${ref.provider}, not ${this.provider}`,
      );
    }
    return new OpenAIResponsesSession(this, cloneSessionRef(ref));
  }

  runTurn(
    session: ProtocolSessionV1,
    input: ProtocolTurnInputV1,
    options?: ProtocolTurnOptionsV1,
  ): Promise<ProtocolTurnResultV1> {
    return session.runTurn(input, options);
  }

  continueToolResults(
    session: ProtocolSessionV1,
    input: ProtocolToolResultsInputV1,
    options?: ProtocolTurnOptionsV1,
  ): Promise<ProtocolTurnResultV1> {
    return session.continueToolResults(input, options);
  }

  interrupt(session: ProtocolSessionV1): void {
    session.interrupt();
  }

  close(session: ProtocolSessionV1): void {
    session.close();
  }

  async send(
    session: OpenAIResponsesSession,
    body: JsonRecord,
    options: ProtocolTurnOptionsV1 | undefined,
  ): Promise<ProtocolTurnResultV1> {
    return session.send(body, options);
  }

  getRequestDetails(): { endpoint: string; provider: ProtocolProviderName } {
    return { endpoint: this.endpoint, provider: this.provider };
  }

  getApiKey(): string {
    return this.apiKey;
  }

  getFetcher(): ProtocolFetch {
    return this.fetcher;
  }
}

export class OpenAIResponsesSession implements ProtocolSessionV1 {
  private readonly sessionRef: ProtocolSessionRefV1;
  private activeRequest: ActiveRequest | undefined;
  private closed = false;

  constructor(
    private readonly protocol: OpenAIResponsesProtocol,
    ref: ProtocolSessionRefV1,
  ) {
    this.sessionRef = cloneSessionRef(ref);
  }

  get ref(): ProtocolSessionRefV1 {
    return this.getRef();
  }

  getRef(): ProtocolSessionRefV1 {
    return cloneSessionRef(this.sessionRef);
  }

  runTurn(input: ProtocolTurnInputV1, options?: ProtocolTurnOptionsV1) {
    return this.send(this.requestBody(input), options);
  }

  continueToolResults(
    input: ProtocolToolResultsInputV1,
    options?: ProtocolTurnOptionsV1,
  ) {
    const steerInput = (
      input as ProtocolToolResultsInputV1 & {
        steerInput?: string | readonly string[];
      }
    ).steerInput;
    const toolInput = input.results.map((result: ProtocolToolResultV1) => ({
      type: "function_call_output",
      call_id: result.callId,
      output: result.output,
    }));
    return this.send(
      this.requestBody(
        {
          ...input,
          input: toolInput,
        },
        true,
        input.contextCheckpoint ? input.results : undefined,
        steerInput,
      ),
      options,
    );
  }

  interrupt(): void {
    this.activeRequest?.controller.abort(
      new Error("Protocol request interrupted locally"),
    );
  }

  close(): void {
    this.closed = true;
    this.interrupt();
  }

  private requestBody(
    input: ProtocolTurnInputV1 & { input: unknown },
    isContinuation = false,
    preparedResults?: readonly ProtocolToolResultV1[],
    steerInput?: string | readonly string[],
  ): JsonRecord {
    const providerExtensions = isRecord(input.providerExtensions)
      ? cloneValue(input.providerExtensions)
      : {};
    const cache = combineCache(this.sessionRef.cache, input.cache);
    const appendItems =
      isContinuation && steerInput !== undefined
        ? continuationUserTextItems(steerInput)
        : [];
    const body: JsonRecord = {
      ...providerExtensions,
      input: input.contextCheckpoint
        ? isContinuation && preparedResults
          ? [
              ...replayInputEntries(input.contextCheckpoint, preparedResults),
              ...appendItems,
            ]
          : [
              ...replayInputEntries(input.contextCheckpoint),
              ...(Array.isArray(input.input)
                ? cloneValue(input.input)
                : typeof input.input === "string"
                  ? [{ role: "user", content: cloneValue(input.input) }]
                  : [cloneValue(input.input)]),
            ]
        : appendItems.length > 0
          ? [
              ...(Array.isArray(input.input)
                ? cloneValue(input.input)
                : [cloneValue(input.input)]),
              ...appendItems,
            ]
          : cloneValue(input.input),
      stream: true,
    };
    if (input.model !== undefined) body.model = input.model;
    if (input.contextCheckpoint !== undefined) {
      body.instructions = input.contextCheckpoint.instructions;
    } else if (input.instructions !== undefined) {
      body.instructions = input.instructions;
    }
    if (input.tools !== undefined) body.tools = cloneValue(input.tools);
    if (input.metadata !== undefined)
      body.metadata = cloneValue(input.metadata);
    const continuationId = input.contextCheckpoint
      ? undefined
      : (this.sessionRef.continuationId ?? this.sessionRef.responseId);
    if (cache?.key !== undefined) body.prompt_cache_key = cache.key;
    if (cache?.retention !== undefined)
      body.prompt_cache_retention = cache.retention;
    if (cache?.extensions) {
      const cacheExtensions = cloneValue(cache.extensions);
      Object.assign(body, cacheExtensions);
    }
    if (input.contextCheckpoint) {
      // A replay is authoritative from local history.
      delete body.previous_response_id;
    } else if (continuationId !== undefined) {
      // Extensions cannot override a response ID accepted by this session.
      body.previous_response_id = continuationId;
    }
    if (isContinuation) {
      body.stream = true;
    }
    return body;
  }

  async send(
    body: JsonRecord,
    options: ProtocolTurnOptionsV1 | undefined,
  ): Promise<ProtocolTurnResultV1> {
    if (this.closed) {
      throw new Error("Protocol session is closed");
    }
    if (this.activeRequest) {
      const error: ProtocolProviderErrorV1 = {
        message: "Protocol session already has an active request",
        type: "session_busy",
        code: "session_busy",
      };
      return {
        version: PROTOCOL_CONTRACT_VERSION,
        outcome: "rejected",
        events: [],
        error,
        session: this.getRef(),
      };
    }
    const controller = new AbortController();
    const externalSignal = options?.signal;
    const active: ActiveRequest = { controller, externalSignal };
    this.activeRequest = active;
    if (externalSignal) {
      const abort = () => controller.abort(externalSignal.reason);
      if (externalSignal.aborted) abort();
      else {
        externalSignal.addEventListener("abort", abort, { once: true });
        active.removeExternalAbort = () =>
          externalSignal.removeEventListener("abort", abort);
      }
    }
    const events: ProtocolEventV1[] = [];
    let responseReceived = false;
    let streamState: StreamState | undefined;
    try {
      const response = await this.protocol.getFetcher()(
        this.protocol.getRequestDetails().endpoint,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.protocol.getApiKey()}`,
            "content-type": "application/json",
            accept: "text/event-stream",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        },
      );
      responseReceived = true;
      if (!response.ok) {
        const payload = await errorResponseBody(response);
        const error = normalizeProviderError(
          payload,
          response.status,
          `Provider returned HTTP ${response.status}`,
        );
        const state: StreamState = {
          sequence: 0,
          events,
          terminalSeen: false,
          tools: new Map(),
        };
        const record = isRecord(payload) ? payload : { error: payload };
        const providerErrorEvent = errorEvent(
          state,
          record,
          undefined,
          error,
          true,
        );
        const terminal = terminalEvent(
          state,
          record,
          undefined,
          "failed",
          undefined,
          undefined,
          error,
        );
        emitEvent(state, providerErrorEvent);
        emitEvent(state, terminal);
        options?.onEvent?.(providerErrorEvent);
        options?.onEvent?.(terminal);
        return this.result(
          providerStatusOutcome(response.status),
          state,
          error,
        );
      }

      const state: StreamState = {
        sequence: 0,
        events,
        responseId: this.sessionRef.responseId,
        continuationId: this.sessionRef.continuationId,
        terminalSeen: false,
        tools: new Map(),
      };
      streamState = state;
      const contentType =
        response.headers.get("content-type")?.toLowerCase() ?? "";
      if (response.body && contentType.includes("text/event-stream")) {
        for await (const message of readSseMessages(response.body)) {
          if (message.data === "[DONE]") {
            continue;
          }
          const parsed = parseJsonData(message.data);
          if (parsed === undefined) continue;
          if (!isRecord(parsed)) {
            emitEvent(
              state,
              providerEvent(
                state,
                { data: parsed },
                state.responseId,
                message.event ?? "provider.data",
              ),
            );
            continue;
          }
          processProviderRecord(state, parsed, message.event, options?.onEvent);
        }
        flushTools(state, options?.onEvent);
        if (!state.terminalSeen) {
          appendStreamEnded(
            state,
            state.responseId,
            "SSE stream ended without a provider terminal response event",
            options?.onEvent,
          );
        }
      } else if (response.body) {
        const payload = await response.json().catch(() => undefined);
        if (isRecord(payload)) {
          processJsonResponse(state, payload, options?.onEvent);
          flushTools(state, options?.onEvent);
          if (!state.terminalSeen) {
            appendStreamEnded(
              state,
              state.responseId,
              "JSON response ended without a provider terminal status",
              options?.onEvent,
            );
          }
        } else {
          appendStreamEnded(
            state,
            state.responseId,
            "Provider returned an unreadable JSON response",
            options?.onEvent,
          );
        }
      } else {
        appendStreamEnded(
          state,
          state.responseId,
          "Provider returned an empty response body",
          options?.onEvent,
        );
      }
      return this.result(
        "accepted",
        state,
        state.events.find((event) => event.type === "error")?.type === "error"
          ? (
              state.events.find(
                (event) => event.type === "error",
              ) as ProtocolErrorEventV1
            ).error
          : undefined,
      );
    } catch (caught) {
      const state: StreamState = streamState ?? {
        sequence: events.length,
        events,
        responseId: this.sessionRef.responseId,
        continuationId: this.sessionRef.continuationId,
        terminalSeen: events.some((event) => event.type === "turn_terminal"),
        tools: new Map(),
      };
      const error = normalizeProviderError(
        caught,
        undefined,
        "Provider transport failed",
      );
      if (responseReceived) {
        appendStreamEnded(
          state,
          state.responseId,
          error.message,
          options?.onEvent,
          error,
          true,
        );
        return this.result("accepted", state, error);
      }
      emitEvent(
        state,
        errorEvent(
          state,
          { type: "transport_error", error: error.raw },
          undefined,
          error,
          true,
        ),
      );
      emitEvent(
        state,
        terminalEvent(
          state,
          { type: "transport_error" },
          undefined,
          "failed",
          undefined,
          undefined,
          error,
        ),
      );
      this.emitNewEvents(events, options?.onEvent, 0);
      return this.result("uncertain", state, error);
    } finally {
      active.removeExternalAbort?.();
      if (this.activeRequest === active) this.activeRequest = undefined;
    }
  }

  private result(
    outcome: ProtocolSendOutcomeV1,
    state: StreamState,
    error?: ProtocolProviderErrorV1,
  ): ProtocolTurnResultV1 {
    if (state.responseId !== undefined) {
      this.sessionRef.responseId = state.responseId;
      this.sessionRef.continuationId = state.continuationId ?? state.responseId;
    }
    if (state.rawResponse !== undefined) {
      const previous = isRecord(this.sessionRef.providerState)
        ? this.sessionRef.providerState
        : undefined;
      this.sessionRef.providerState = {
        ...(previous ?? {}),
        lastResponse: cloneValue(state.rawResponse),
      };
    }
    return {
      version: PROTOCOL_CONTRACT_VERSION,
      outcome,
      events: [...state.events],
      ...(state.responseId === undefined
        ? {}
        : { responseId: state.responseId }),
      ...(state.continuationId === undefined
        ? {}
        : { continuationId: state.continuationId }),
      ...(state.rawResponse === undefined
        ? {}
        : { rawResponse: cloneValue(state.rawResponse) }),
      ...(error === undefined ? {} : { error }),
      session: this.getRef(),
    };
  }

  private emitNewEvents(
    events: ProtocolEventV1[],
    callback: ((event: ProtocolEventV1) => void) | undefined,
    from: number,
  ): void {
    if (!callback) return;
    for (const event of events.slice(from)) callback(event);
  }
}

function emitRequiredActionToolCalls(
  state: StreamState,
  record: JsonRecord,
  responseId: string | undefined,
  emit: (event: ProtocolEventV1) => void,
): void {
  for (const call of requiredActionCalls(record)) {
    const fields = toolFields(call);
    if (!fields.callId || !fields.name) continue;
    emit({
      ...eventBase(state, call, responseId),
      type: "tool_call",
      callId: fields.callId,
      name: fields.name,
      arguments: cloneValue(fields.arguments ?? ""),
      ...(fields.toolType === undefined ? {} : { toolType: fields.toolType }),
    });
  }
}

function processJsonResponse(
  state: StreamState,
  payload: JsonRecord,
  callback: ((event: ProtocolEventV1) => void) | undefined,
): void {
  const response = responseObject(payload) ?? payload;
  const responseId = readResponseId(response);
  if (responseId !== undefined) {
    state.responseId = responseId;
    state.continuationId = responseId;
  }
  state.rawResponse = cloneValue(payload);

  const emitRecord = (record: JsonRecord) =>
    processProviderRecord(state, record, undefined, callback);
  const output = Array.isArray(response.output) ? response.output : [];
  for (const rawItem of output) {
    if (!isRecord(rawItem)) continue;
    const itemType = asString(rawItem.type) ?? "";
    if (itemType === "message") {
      const content = rawItem.content;
      if (typeof content === "string") {
        emitRecord({
          type: "response.output_text.delta",
          delta: content,
          response_id: responseId,
          response,
          output_item: rawItem,
        });
        continue;
      }
      if (Array.isArray(content)) {
        for (const rawPart of content) {
          if (!isRecord(rawPart)) continue;
          if (
            rawPart.type === "output_text" &&
            typeof rawPart.text === "string"
          ) {
            emitRecord({
              type: "response.output_text.delta",
              delta: rawPart.text,
              response_id: responseId,
              response,
              output_item: rawItem,
              content_part: rawPart,
            });
          } else if (
            rawPart.type === "reasoning" ||
            rawPart.type === "reasoning_summary_text"
          ) {
            emitJsonReasoning(
              state,
              response,
              rawItem,
              rawPart,
              responseId,
              callback,
            );
          } else {
            emitRecord({
              type: "response.output_content.unknown",
              response_id: responseId,
              response,
              output_item: rawItem,
              content_part: rawPart,
            });
          }
        }
        continue;
      }
      emitRecord({
        type: "response.output_item.unknown",
        response_id: responseId,
        response,
        item: rawItem,
      });
      continue;
    }

    if (itemType === "reasoning") {
      emitJsonReasoning(
        state,
        response,
        rawItem,
        rawItem,
        responseId,
        callback,
      );
      continue;
    }
    if (itemType === "output_text" && typeof rawItem.text === "string") {
      emitRecord({
        type: "response.output_text.delta",
        delta: rawItem.text,
        response_id: responseId,
        response,
        output_item: rawItem,
      });
      continue;
    }
    if (itemType === "function_call" || itemType === "custom_tool_call") {
      emitRecord({
        type: "response.output_item.done",
        response_id: responseId,
        response,
        item: rawItem,
      });
      continue;
    }
    emitRecord({
      type: "response.output_item.unknown",
      response_id: responseId,
      response,
      item: rawItem,
    });
  }

  if (typeof response.text === "string" && output.length === 0) {
    emitRecord({
      type: "response.output_text.delta",
      delta: response.text,
      response_id: responseId,
      response,
    });
  }
  if (response.reasoning !== undefined && output.length === 0) {
    const reasoning = isRecord(response.reasoning)
      ? response.reasoning
      : { summary: response.reasoning };
    emitJsonReasoning(
      state,
      response,
      reasoning,
      reasoning,
      responseId,
      callback,
    );
  }

  const status = asString(response.status)?.toLowerCase();
  if (
    status ||
    response.required_action !== undefined ||
    response.requiredAction !== undefined
  ) {
    const eventType =
      status === "completed" ||
      status === "failed" ||
      status === "incomplete" ||
      status === "cancelled" ||
      status === "canceled" ||
      status === "requires_action" ||
      status === "requires-action"
        ? `response.${status.replace("-", "_")}`
        : response.required_action !== undefined ||
            response.requiredAction !== undefined
          ? "response.required_action"
          : "response.snapshot";
    emitRecord({
      type: eventType,
      response_id: responseId,
      response,
      ...(response.required_action === undefined
        ? {}
        : { required_action: response.required_action }),
      ...(response.requiredAction === undefined
        ? {}
        : { requiredAction: response.requiredAction }),
    });
  } else {
    emitRecord({
      type: "response.snapshot",
      response_id: responseId,
      response,
    });
  }

  // Keep the full wrapper/response object as the recoverable provider payload.
  state.rawResponse = cloneValue(payload);
}

function emitJsonReasoning(
  state: StreamState,
  response: JsonRecord,
  item: JsonRecord,
  part: JsonRecord,
  responseId: string | undefined,
  callback: ((event: ProtocolEventV1) => void) | undefined,
): void {
  const summaryValue = part.summary ?? part.text ?? item.summary ?? item.text;
  const summaries = Array.isArray(summaryValue)
    ? summaryValue
        .filter(isRecord)
        .map((entry) => asString(entry.text))
        .filter((entry): entry is string => entry !== undefined)
    : typeof summaryValue === "string"
      ? [summaryValue]
      : [];
  const encryptedContent =
    asString(part.encrypted_content) ?? asString(item.encrypted_content);
  if (summaries.length === 0 && encryptedContent === undefined) return;
  const values = summaries.length > 0 ? summaries : [""];
  for (const summary of values) {
    processProviderRecord(
      state,
      {
        type: "response.reasoning_summary_text.delta",
        delta: summary,
        summary,
        encrypted_content: encryptedContent,
        response_id: responseId,
        response,
        output_item: item,
        content_part: part,
      },
      undefined,
      callback,
    );
  }
}

function processProviderRecord(
  state: StreamState,
  record: JsonRecord,
  eventName: string | undefined,
  callback: ((event: ProtocolEventV1) => void) | undefined,
): void {
  const type = asString(record.type) ?? eventName ?? "provider.event";
  const response = responseObject(record);
  const responseId =
    readResponseId(record) ??
    (response ? readResponseId(response) : undefined) ??
    state.responseId;
  if (responseId !== undefined) {
    state.responseId = responseId;
    state.continuationId = responseId;
  }
  if (response) state.rawResponse = cloneValue(response);
  else if (isTerminalType(type)) state.rawResponse = cloneValue(record);

  const before = state.events.length;
  const emit = (event: ProtocolEventV1) => {
    emitEvent(state, event);
    callback?.(event);
  };

  const delta = asString(record.delta) ?? asString(record.text);
  if (type.includes("output_text.delta") && delta !== undefined) {
    emit(textEvent(state, record, responseId, delta));
    return;
  }
  if (
    (type.includes("reasoning") || type.includes("reasoning_summary")) &&
    delta !== undefined
  ) {
    emit(reasoningEvent(state, record, responseId, delta));
    return;
  }

  const isToolEvent =
    type.includes("function_call") ||
    type.includes("custom_tool_call") ||
    type.includes("output_item.added") ||
    type.includes("output_item.done") ||
    type.includes("tool_call");
  if (isToolEvent) {
    ingestTool(state, record, type, responseId, emit);
    if (
      type.includes("arguments.done") ||
      type.includes("input.done") ||
      type.includes("output_item.done")
    ) {
      flushTools(state, callback, responseId, emit);
    }
    return;
  }

  if (type.includes("required_action") || type.includes("requiredAction")) {
    emitRequiredActionToolCalls(state, record, responseId, emit);
    const usage = usageFrom(response?.usage ?? record.usage);
    if (usage) emit(usageEvent(state, record, responseId, usage));
    if (!state.terminalSeen) {
      state.terminalSeen = true;
      emit(
        terminalEvent(
          state,
          record,
          responseId,
          "requires_action",
          responseId,
          usage,
          undefined,
        ),
      );
    }
    return;
  }

  const usage = usageFrom(response?.usage ?? record.usage);
  if (usage) {
    state.usage = usage;
    emit(usageEvent(state, record, responseId, usage));
  }

  const responseStatus = asString(response?.status)?.toLowerCase();
  const responseIsTerminal =
    responseStatus === "completed" ||
    responseStatus === "requires_action" ||
    responseStatus === "requires-action" ||
    responseStatus === "failed" ||
    responseStatus === "incomplete" ||
    responseStatus === "cancelled" ||
    responseStatus === "canceled";
  if (isTerminalType(type) || responseIsTerminal) {
    const action = response?.required_action ?? response?.requiredAction;
    if (isRecord(action)) {
      emitRequiredActionToolCalls(
        state,
        { required_action: action },
        responseId,
        emit,
      );
    }
    flushTools(state, callback, responseId, emit);
    const terminalResponse =
      response ?? (type.startsWith("response.") ? record : undefined);
    const terminalErrorValue = terminalResponse?.error ?? record.error;
    const terminalError =
      terminalErrorValue === undefined
        ? undefined
        : normalizeProviderError(terminalErrorValue);
    if (!state.terminalSeen) {
      state.terminalSeen = true;
      emit(
        terminalEvent(
          state,
          terminalResponse ?? record,
          responseId,
          statusFrom(type, terminalResponse),
          responseId,
          usage,
          terminalError,
        ),
      );
      if (terminalError)
        emit(errorEvent(state, record, responseId, terminalError, true));
    }
    return;
  }

  if (type === "error" || type.endsWith(".error")) {
    const error = normalizeProviderError(record.error ?? record);
    emit(errorEvent(state, record, responseId, error, true));
    return;
  }

  if (before === state.events.length) {
    emit(providerEvent(state, record, responseId, type));
  }
}

function ingestTool(
  state: StreamState,
  record: JsonRecord,
  type: string,
  responseId: string | undefined,
  emit: (event: ProtocolEventV1) => void,
): void {
  const fields = toolFields(record);
  if (!fields.callId && !fields.name && fields.arguments === undefined) return;
  const key = toolKey(record, fields);
  const existing = state.tools.get(key);
  const accumulator: ToolAccumulator = existing ?? {
    key,
    callId: fields.callId ?? key,
    name: fields.name ?? "",
    ...(fields.toolType === undefined ? {} : { toolType: fields.toolType }),
    arguments: "",
    raw: record,
    emitted: false,
  };
  if (fields.callId) accumulator.callId = fields.callId;
  if (fields.name) accumulator.name = fields.name;
  if (fields.toolType) accumulator.toolType = fields.toolType;
  if (fields.arguments !== undefined) {
    const complete = type.endsWith(".done") || type.endsWith("_done");
    accumulator.arguments = complete
      ? fields.arguments
      : mergeArguments(accumulator.arguments, fields.arguments);
  }
  accumulator.raw = record;
  accumulator.providerSequence = readProviderSequence(record);
  state.tools.set(key, accumulator);
  const complete = type.endsWith(".done") || type.endsWith("_done");
  if (complete && !accumulator.emitted && accumulator.name) {
    accumulator.emitted = true;
    emit(toolCallEvent(state, record, responseId, accumulator));
  }
}

function flushTools(
  state: StreamState,
  callback: ((event: ProtocolEventV1) => void) | undefined,
  responseId = state.responseId,
  emitOverride?: (event: ProtocolEventV1) => void,
): void {
  const emit =
    emitOverride ??
    ((event: ProtocolEventV1) => {
      emitEvent(state, event);
      callback?.(event);
    });
  for (const tool of state.tools.values()) {
    if (tool.emitted || !tool.name) continue;
    tool.emitted = true;
    emit(
      toolCallEvent(
        state,
        isRecord(tool.raw) ? tool.raw : {},
        responseId,
        tool,
      ),
    );
  }
}

function appendStreamEnded(
  state: StreamState,
  responseId: string | undefined,
  message: string,
  callback: ((event: ProtocolEventV1) => void) | undefined,
  existingError?: ProtocolProviderErrorV1,
  forceTerminal = false,
): void {
  const error = existingError ?? {
    message,
    type: "stream_ended",
  };
  const record: JsonRecord = { type: "stream_ended", message };
  const errorEventValue = errorEvent(state, record, responseId, error, true);
  emitEvent(state, errorEventValue);
  callback?.(errorEventValue);
  if (!state.terminalSeen || forceTerminal) {
    state.terminalSeen = true;
    const terminal = terminalEvent(
      state,
      record,
      responseId,
      "failed",
      responseId,
      undefined,
      error,
    );
    emitEvent(state, terminal);
    callback?.(terminal);
  }
}

export function createOpenAIResponsesProtocol(
  options: OpenAIResponsesProtocolOptions,
): OpenAIResponsesProtocol {
  return new OpenAIResponsesProtocol(options);
}
