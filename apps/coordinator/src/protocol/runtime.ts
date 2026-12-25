import {
  createOpenAIResponsesProtocol,
  type ProtocolEventV1,
  type ProtocolFetch,
  type ProtocolProviderErrorV1,
  type ProtocolSessionRefV1,
  type ProtocolSessionV1,
  type ProtocolToolCallEventV1,
  type ProtocolToolResultV1,
  type ProtocolTurnInputV1,
  type ProtocolV1,
  type OpenAIResponsesProtocolOptions,
  type ProtocolSendOutcomeV1,
  type ProtocolTurnResultV1,
} from "@ownerflow/agent-protocol";
import { randomUUID } from "node:crypto";
import { resolveProtocolModelCapabilities } from "../settings/protocolModelCapabilities";

export class ProtocolConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolConfigurationError";
  }
}

export type CoordinatorProtocolFactory = (
  options: OpenAIResponsesProtocolOptions,
) => ProtocolV1;

export interface ProtocolRuntimeOptions {
  env?: NodeJS.ProcessEnv;
  factory?: CoordinatorProtocolFactory;
  fetch?: ProtocolFetch;
}

export interface CoordinatorProtocolModelCapabilities {
  contextWindowTokens: number;
  outputReserveTokens: number;
}

export interface ProtocolToolExecution {
  execute(call: ProtocolToolCallEventV1): Promise<ProtocolToolResultV1>;
}

export interface ProtocolTurnCallbacks {
  onEvent(event: ProtocolEventV1): void;
  onAccepted(): void;
  onResult?(result: ProtocolRuntimeTurnResult): Promise<void> | void;
  onRef(
    ref: ProtocolSessionRefV1,
    context?: {
      events: ProtocolEventV1[];
      toolResults?: ProtocolToolResultV1[];
    },
  ): Promise<void> | void;
  onToolResultsPrepared?(results: ProtocolToolResultV1[]): Promise<void> | void;
  prepareToolContinuation?(input: {
    ref: ProtocolSessionRefV1;
    results: ProtocolToolResultV1[];
    steerInput?: readonly string[];
    appendInput?: readonly string[];
  }):
    | Promise<ProtocolSessionRefV1 | undefined>
    | ProtocolSessionRefV1
    | undefined;
  /** True when Coordinator accepted a same-turn steer and the current generation must stop. */
  shouldSteer?(): boolean;
  /** Consumes the FIFO steer texts for the next prepared tool continuation. */
  getSteerInput?(): readonly string[] | undefined;
  /** Supplies queued text only at the next natural tool-result continuation. */
  getContinuationAppendInput?():
    Promise<readonly string[] | undefined> | readonly string[] | undefined;
  /** Produces the model-visible non-success result for a call not started after a steer. */
  onToolSkipped?(call: ProtocolToolCallEventV1): ProtocolToolResultV1;
  onTool: ProtocolToolExecution["execute"];
}

export interface ProtocolRuntimeTurnResult {
  ref: ProtocolSessionRefV1;
  outcome: ProtocolSendOutcomeV1;
  events: ProtocolEventV1[];
  error?: ProtocolProviderErrorV1;
  refPersistenceError?: string;
  steered?: boolean;
  steeredAfterAccepted?: boolean;
}

export const PROTOCOL_REF_PERSISTENCE_FAILED = "ref-persistence-failed";

function configuredApiKey(env: NodeJS.ProcessEnv): string | undefined {
  const configured = env.OPENAI_API_KEY?.trim();
  return configured?.startsWith("env:")
    ? env[configured.slice("env:".length).trim()]?.trim()
    : configured;
}

function redactProviderText(value: string, secret?: string): string {
  let redacted = value;
  if (secret) redacted = redacted.split(secret).join("[redacted]");
  return redacted
    .replace(
      /((?:["']?(?:authorization|proxy-authorization|cookie|set-cookie)["']?)\s*[:=]\s*["']?(?:bearer\s+)?)[^\s,"';}]+/gi,
      "$1[redacted]",
    )
    .replace(
      /((?:["']?(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|(?<![A-Za-z0-9_-])(?:session_token|id_token|token)(?![A-Za-z0-9_-])|password|secret)["']?)\s*[:=]\s*["']?)([^\s,"';}]+)/gi,
      "$1[redacted]",
    )
    .replace(/\bbearer\s+[^\s,;"'{}]+/gi, "Bearer [redacted]")
    .replace(
      /\b(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_-]{8,}|xox[baprs]-[a-z0-9-]{8,})\b/gi,
      "[redacted]",
    );
}

function sanitizeProviderContextText(value: string, secret?: string): string {
  const sanitized = redactProviderText(value, secret);
  const assignmentValue = String.raw`[^"'\s,;}] +`.replace(" ", "");
  const authPattern = new RegExp(
    String.raw`(?:authorization|proxy-authorization|cookie|set-cookie)\s*[:=]\s*["']?(?:bearer\s+(?!\[redacted\])${assignmentValue}|(?!bearer\b)(?!\[redacted\])${assignmentValue})`,
    "i",
  );
  const credentialPattern = new RegExp(
    String.raw`(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|(?<![A-Za-z0-9_-])(?:session_token|id_token|token)(?![A-Za-z0-9_-])|password|secret)\s*[:=]\s*["']?(?!\[redacted\])${assignmentValue}`,
    "i",
  );
  if (
    (secret && sanitized.includes(secret)) ||
    authPattern.test(sanitized) ||
    credentialPattern.test(sanitized) ||
    /\bbearer\s+(?!\[redacted\])[^"'\s,;}]+/i.test(sanitized)
  ) {
    throw new Error(
      "Protocol context credential redaction could not be verified",
    );
  }
  return sanitized;
}

function sanitizeProviderError(
  error: ProtocolProviderErrorV1 | undefined,
  secret?: string,
): ProtocolProviderErrorV1 | undefined {
  if (!error) return undefined;
  return {
    ...error,
    message: sanitizeProviderContextText(error.message, secret),
    ...(error.param === undefined
      ? {}
      : { param: sanitizeProviderContextText(error.param, secret) }),
    raw: undefined,
    extensions: undefined,
  };
}

function sanitizeProtocolEvent(
  event: ProtocolEventV1,
  secret?: string,
): ProtocolEventV1 {
  if (event.type === "text") {
    return {
      ...event,
      delta: sanitizeProviderContextText(event.delta, secret),
      text: sanitizeProviderContextText(event.text, secret),
      raw: undefined,
      extensions: undefined,
    };
  }
  if (event.type === "reasoning") {
    return {
      ...event,
      delta: sanitizeProviderContextText(event.delta, secret),
      ...(event.summary === undefined
        ? {}
        : { summary: sanitizeProviderContextText(event.summary, secret) }),
      encryptedContent: undefined,
      raw: undefined,
      extensions: undefined,
    };
  }
  if (event.type === "tool_call") {
    return {
      ...event,
      name: sanitizeProviderContextText(event.name, secret),
      arguments: redactProviderValue(event.arguments, secret),
      raw: undefined,
      extensions: undefined,
    };
  }
  if (event.type === "error") {
    return {
      ...event,
      error: sanitizeProviderError(event.error, secret)!,
      raw: undefined,
      extensions: undefined,
    };
  }
  if (event.type === "turn_terminal") {
    return {
      ...event,
      ...(event.error
        ? { error: sanitizeProviderError(event.error, secret) }
        : {}),
      raw: undefined,
      extensions: undefined,
    };
  }
  return event;
}

function redactProviderValue(value: unknown, secret?: string): unknown {
  if (typeof value === "string")
    return sanitizeProviderContextText(value, secret);
  if (Array.isArray(value))
    return value.map((entry) => redactProviderValue(entry, secret));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        /^(?:api[-_ ]?key|authorization|proxy-authorization|cookie|set-cookie|access[-_ ]?token|refresh[-_ ]?token|session_token|id_token|token|password|secret)$/i.test(
          key,
        )
          ? "[redacted]"
          : redactProviderValue(entry, secret),
      ]),
    );
  }
  return value;
}

function sanitizeResult(
  result: ProtocolTurnResultV1,
  secret?: string,
): ProtocolTurnResultV1 {
  return {
    ...result,
    events: result.events.map((event) => sanitizeProtocolEvent(event, secret)),
    ...(result.error
      ? { error: sanitizeProviderError(result.error, secret) }
      : {}),
    rawResponse: undefined,
  };
}

function isLocalSteerAbort(result: ProtocolTurnResultV1): boolean {
  return (
    (result.outcome === "uncertain" || result.outcome === "accepted") &&
    result.error?.status === undefined &&
    result.error?.message === "Protocol request interrupted locally"
  );
}

export class CoordinatorProtocolRuntime {
  private readonly sessions = new Map<string, ProtocolSessionV1>();
  private readonly replayPending = new Set<string>();
  private readonly activeRuns = new Set<string>();
  private readonly steerRequested = new Set<string>();
  private readonly fencedRuntimeIds = new Set<string>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly factory: CoordinatorProtocolFactory;
  private readonly fetch?: ProtocolFetch;
  private readonly apiKey: string | undefined;

  constructor(options: ProtocolRuntimeOptions = {}) {
    this.env = options.env ?? process.env;
    this.factory = options.factory ?? createOpenAIResponsesProtocol;
    this.fetch = options.fetch;
    this.apiKey = configuredApiKey(this.env);
  }

  assertConfigured(): void {
    if (!this.apiKey) {
      throw new ProtocolConfigurationError(
        "Protocol configuration error: OPENAI_API_KEY is not set",
      );
    }
  }

  resolveModelCapabilities(
    model: string,
  ): CoordinatorProtocolModelCapabilities {
    const { contextWindowTokens, outputReserveTokens } =
      resolveProtocolModelCapabilities(
        this.env.OWNERFLOW_MODEL_CAPABILITIES,
        model,
      );
    return { contextWindowTokens, outputReserveTokens };
  }

  private protocol(model: string): ProtocolV1 {
    if (!model.trim()) {
      throw new ProtocolConfigurationError("Protocol model is not configured");
    }
    this.assertConfigured();
    const apiKey = this.apiKey!;
    return this.factory({
      apiKey,
      ...(this.env.OPENAI_BASE_URL?.trim()
        ? { baseUrl: this.env.OPENAI_BASE_URL.trim() }
        : {}),
      ...(this.fetch ? { fetch: this.fetch } : {}),
    });
  }

  startSession(model: string): ProtocolSessionRefV1 {
    const protocol = this.protocol(model);
    const runtimeId = "ownerflow-runtime-" + randomUUID();
    const session = protocol.startSession({
      runtimeId,
      sessionId: "ownerflow-session-" + randomUUID(),
      cache: { key: randomUUID() },
      metadata: { coordinatorOwned: true },
    });
    this.sessions.set(runtimeId, session);
    return session.getRef();
  }

  resumeSession(ref: ProtocolSessionRefV1, model: string): void {
    if (
      this.fencedRuntimeIds.has(ref.runtimeId) ||
      ref.metadata?.coordinatorStatus === PROTOCOL_REF_PERSISTENCE_FAILED
    ) {
      throw new Error(
        "Protocol session is fenced because its latest session ref was not persisted",
      );
    }
    const protocol = this.protocol(model);
    const restoredRef = ref.contextCheckpoint
      ? { ...ref, responseId: undefined, continuationId: undefined }
      : ref;
    this.sessions.set(ref.runtimeId, protocol.resumeSession(restoredRef));
    if (ref.contextCheckpoint) this.replayPending.add(ref.runtimeId);
  }

  fence(ref: ProtocolSessionRefV1): void {
    this.fencedRuntimeIds.add(ref.runtimeId);
  }

  isFenced(ref: ProtocolSessionRefV1): boolean {
    return this.fencedRuntimeIds.has(ref.runtimeId);
  }

  discardSession(ref: ProtocolSessionRefV1): void {
    const session = this.sessions.get(ref.runtimeId);
    if (session) {
      session.close();
      this.sessions.delete(ref.runtimeId);
    }
  }

  hasSession(ref: ProtocolSessionRefV1): boolean {
    return (
      this.sessions.has(ref.runtimeId) &&
      !this.fencedRuntimeIds.has(ref.runtimeId)
    );
  }

  requiresContextReplay(ref: ProtocolSessionRefV1): boolean {
    return this.replayPending.has(ref.runtimeId);
  }

  hasActiveRun(ref: ProtocolSessionRefV1): boolean {
    return this.activeRuns.has(ref.runtimeId);
  }

  supportsSameTurnSteer(ref: ProtocolSessionRefV1): boolean {
    return ref.provider === "openai-responses";
  }

  requestSteer(ref: ProtocolSessionRefV1): boolean {
    if (!this.activeRuns.has(ref.runtimeId)) return false;
    this.steerRequested.add(ref.runtimeId);
    this.sessions.get(ref.runtimeId)?.interrupt();
    return true;
  }

  clearSteer(ref: ProtocolSessionRefV1): void {
    this.steerRequested.delete(ref.runtimeId);
  }

  interrupt(ref: ProtocolSessionRefV1): void {
    this.sessions.get(ref.runtimeId)?.interrupt();
  }

  async runTurn(
    ref: ProtocolSessionRefV1,
    input: ProtocolTurnInputV1,
    callbacks: ProtocolTurnCallbacks,
  ): Promise<ProtocolRuntimeTurnResult> {
    let session = this.sessions.get(ref.runtimeId);
    if (this.fencedRuntimeIds.has(ref.runtimeId)) {
      throw new Error(
        "Protocol session is fenced because its latest session ref was not persisted",
      );
    }
    if (!session) {
      throw new Error("Protocol session is not available; recover it first");
    }
    const runRuntimeId = ref.runtimeId;
    const preRequestRef = session.getRef();
    this.activeRuns.add(runRuntimeId);
    let current = preRequestRef;
    let next: ProtocolTurnResultV1;
    try {
      const replayCheckpoint = this.replayPending.has(ref.runtimeId)
        ? (input.contextCheckpoint ?? ref.contextCheckpoint)
        : undefined;
      if (this.replayPending.has(ref.runtimeId) && !replayCheckpoint) {
        throw new Error("Protocol checkpoint is unavailable for cold replay");
      }
      next = await session.runTurn(
        {
          ...input,
          ...(replayCheckpoint ? { contextCheckpoint: replayCheckpoint } : {}),
        },
        {
          onEvent: (event) =>
            callbacks.onEvent(sanitizeProtocolEvent(event, this.apiKey)),
        },
      );
    } catch (error) {
      if (
        this.steerRequested.has(runRuntimeId) &&
        error instanceof Error &&
        error.message === "Protocol request interrupted locally"
      ) {
        this.steerRequested.delete(runRuntimeId);
        session.close();
        session = this.protocol(input.model ?? "").resumeSession(preRequestRef);
        this.sessions.set(runRuntimeId, session);
        this.activeRuns.delete(runRuntimeId);
        return {
          ref: preRequestRef,
          outcome: "uncertain",
          events: [],
          steered: true,
        };
      }
      const providerError: ProtocolProviderErrorV1 = {
        message: redactProviderText(
          error instanceof Error ? error.message : "Protocol transport failed",
          this.apiKey,
        ),
        type: "transport_error",
      };
      this.steerRequested.delete(runRuntimeId);
      this.activeRuns.delete(runRuntimeId);
      return {
        ref: session.getRef(),
        outcome: "uncertain",
        events: [],
        error: providerError,
      };
    }
    if (this.steerRequested.has(runRuntimeId) && isLocalSteerAbort(next)) {
      this.steerRequested.delete(runRuntimeId);
      session.close();
      session = this.protocol(input.model ?? "").resumeSession(preRequestRef);
      this.sessions.set(runRuntimeId, session);
      this.activeRuns.delete(runRuntimeId);
      return {
        ref: preRequestRef,
        outcome: "uncertain",
        events: [],
        steered: true,
      };
    }
    const safeNext = sanitizeResult(next, this.apiKey);
    if (safeNext.outcome !== "accepted") {
      this.steerRequested.delete(runRuntimeId);
      this.activeRuns.delete(runRuntimeId);
      const result: ProtocolRuntimeTurnResult = {
        ref: safeNext.session,
        outcome: safeNext.outcome,
        events: safeNext.events,
        ...(safeNext.error ? { error: safeNext.error } : {}),
      };
      await callbacks.onResult?.(result);
      this.activeRuns.delete(runRuntimeId);
      return result;
    }
    let initialResult: ProtocolRuntimeTurnResult;
    try {
      initialResult = await this.acceptedResult(safeNext, callbacks, true, {
        events: safeNext.events,
      });
    } catch (error) {
      this.activeRuns.delete(runRuntimeId);
      this.steerRequested.delete(runRuntimeId);
      throw error;
    }
    if (initialResult.refPersistenceError) {
      this.activeRuns.delete(runRuntimeId);
      this.steerRequested.delete(runRuntimeId);
      return initialResult;
    }
    next = safeNext;
    current = next.session;
    for (let count = 0; count < 32; count += 1) {
      const calls = next.events.filter(
        (event): event is ProtocolToolCallEventV1 => event.type === "tool_call",
      );
      if (calls.length === 0) {
        if (
          this.steerRequested.has(runRuntimeId) ||
          callbacks.shouldSteer?.()
        ) {
          this.steerRequested.delete(runRuntimeId);
          this.activeRuns.delete(runRuntimeId);
          return {
            ref: current,
            outcome: "accepted",
            events: next.events,
            steered: true,
            steeredAfterAccepted: true,
          };
        }
        this.activeRuns.delete(runRuntimeId);
        return initialResult;
      }
      if (input.tools?.length === 0) {
        this.activeRuns.delete(runRuntimeId);
        return {
          ...initialResult,
          error: {
            message: "Protocol returned a tool call when tools were disabled",
            type: "tools_disabled",
          },
        };
      }
      const results: ProtocolToolResultV1[] = [];
      for (const call of calls) {
        if (
          this.steerRequested.has(runRuntimeId) ||
          callbacks.shouldSteer?.()
        ) {
          results.push(
            callbacks.onToolSkipped?.(call) ?? {
              callId: call.callId,
              output: JSON.stringify({
                error:
                  "Tool call was not executed because the turn was steered",
              }),
              name: call.name,
            },
          );
          continue;
        }
        try {
          const result = await callbacks.onTool(call);
          results.push({ ...result, callId: call.callId });
        } catch (error) {
          results.push({
            callId: call.callId,
            output: JSON.stringify({
              error:
                error instanceof Error
                  ? error.message
                  : "Protocol tool execution failed",
            }),
            name: call.name,
          });
        }
      }
      const safeResults = results.map((result) =>
        sanitizeToolResult(result, this.apiKey),
      );
      try {
        await callbacks.onToolResultsPrepared?.(safeResults);
      } catch (error) {
        this.activeRuns.delete(runRuntimeId);
        this.steerRequested.delete(runRuntimeId);
        throw error;
      }
      let steerInput: readonly string[] | undefined;
      if (this.steerRequested.has(runRuntimeId) || callbacks.shouldSteer?.()) {
        steerInput = callbacks.getSteerInput?.();
        if (!steerInput?.length) {
          this.steerRequested.delete(runRuntimeId);
          this.activeRuns.delete(runRuntimeId);
          return {
            ref: session.getRef(),
            outcome: "uncertain",
            events: [],
            steered: true,
          };
        }
        this.steerRequested.delete(runRuntimeId);
      }
      let appendInput: readonly string[] | undefined;
      if (!steerInput?.length) {
        try {
          appendInput = await callbacks.getContinuationAppendInput?.();
        } catch (error) {
          this.activeRuns.delete(runRuntimeId);
          this.steerRequested.delete(runRuntimeId);
          throw error;
        }
        if (appendInput?.length === 0) appendInput = undefined;
      }
      let replayRef: ProtocolSessionRefV1 | undefined;
      try {
        replayRef = await callbacks.prepareToolContinuation?.({
          ref: session.getRef(),
          results: safeResults,
          ...(steerInput ? { steerInput } : {}),
          ...(appendInput ? { appendInput } : {}),
        });
      } catch (error) {
        this.activeRuns.delete(runRuntimeId);
        this.steerRequested.delete(runRuntimeId);
        throw error;
      }
      if (replayRef) {
        if (
          replayRef.runtimeId !== ref.runtimeId ||
          replayRef.sessionId !== session.getRef().sessionId ||
          !replayRef.contextCheckpoint
        ) {
          throw new Error(
            "Protocol continuation replay ref does not match the active session",
          );
        }
        const model = input.model;
        if (!model) {
          throw new ProtocolConfigurationError(
            "Protocol model is not configured for tool continuation replay",
          );
        }
        session.close();
        session = this.protocol(model).resumeSession({
          ...replayRef,
          responseId: undefined,
          continuationId: undefined,
        });
        this.sessions.set(replayRef.runtimeId, session);
        this.replayPending.add(replayRef.runtimeId);
        current = replayRef;
      }
      const preContinuationRef = session.getRef();
      try {
        next = await session.continueToolResults(
          {
            results: safeResults,
            ...(input.model === undefined ? {} : { model: input.model }),
            ...(input.instructions === undefined
              ? {}
              : { instructions: input.instructions }),
            ...(input.tools === undefined ? {} : { tools: input.tools }),
            ...(input.cache === undefined ? {} : { cache: input.cache }),
            ...(input.metadata === undefined
              ? {}
              : { metadata: input.metadata }),
            ...(input.providerExtensions === undefined
              ? {}
              : { providerExtensions: input.providerExtensions }),
            ...(replayRef?.contextCheckpoint
              ? { contextCheckpoint: replayRef.contextCheckpoint }
              : {}),
            ...(steerInput
              ? { steerInput }
              : appendInput
                ? { steerInput: appendInput }
                : {}),
          },
          {
            onEvent: (event) =>
              callbacks.onEvent(sanitizeProtocolEvent(event, this.apiKey)),
          },
        );
      } catch (error) {
        if (
          this.steerRequested.has(runRuntimeId) &&
          error instanceof Error &&
          error.message === "Protocol request interrupted locally"
        ) {
          this.steerRequested.delete(runRuntimeId);
          session.close();
          session = this.protocol(input.model ?? "").resumeSession(
            preContinuationRef,
          );
          this.sessions.set(runRuntimeId, session);
          this.activeRuns.delete(runRuntimeId);
          return {
            ref: preContinuationRef,
            outcome: "uncertain",
            events: [],
            steered: true,
          };
        }
        const providerError: ProtocolProviderErrorV1 = {
          message: redactProviderText(
            error instanceof Error
              ? error.message
              : "Protocol transport failed",
            this.apiKey,
          ),
          type: "transport_error",
        };
        this.steerRequested.delete(runRuntimeId);
        this.activeRuns.delete(runRuntimeId);
        return {
          ref: current,
          outcome: "uncertain",
          events: [],
          error: providerError,
        };
      }
      if (this.steerRequested.has(runRuntimeId) && isLocalSteerAbort(next)) {
        this.steerRequested.delete(runRuntimeId);
        session.close();
        session = this.protocol(input.model ?? "").resumeSession(
          preContinuationRef,
        );
        this.sessions.set(runRuntimeId, session);
        this.activeRuns.delete(runRuntimeId);
        return {
          ref: preContinuationRef,
          outcome: "uncertain",
          events: [],
          steered: true,
        };
      }
      const safeContinuation = sanitizeResult(next, this.apiKey);
      if (safeContinuation.outcome !== "accepted") {
        this.steerRequested.delete(runRuntimeId);
        this.activeRuns.delete(runRuntimeId);
        const result: ProtocolRuntimeTurnResult = {
          ref: safeContinuation.session,
          outcome: safeContinuation.outcome,
          events: safeContinuation.events,
          ...(safeContinuation.error ? { error: safeContinuation.error } : {}),
        };
        await callbacks.onResult?.(result);
        this.activeRuns.delete(runRuntimeId);
        return result;
      }
      try {
        initialResult = await this.acceptedResult(
          safeContinuation,
          callbacks,
          false,
          { events: safeContinuation.events, toolResults: safeResults },
        );
      } catch (error) {
        this.activeRuns.delete(runRuntimeId);
        this.steerRequested.delete(runRuntimeId);
        throw error;
      }
      if (initialResult.refPersistenceError) {
        this.activeRuns.delete(runRuntimeId);
        this.steerRequested.delete(runRuntimeId);
        return initialResult;
      }
      next = safeContinuation;
      current = next.session;
    }
    const error: ProtocolProviderErrorV1 = {
      message: "Protocol tool continuation limit exceeded",
      type: "tool_continuation_limit",
    };
    this.activeRuns.delete(runRuntimeId);
    return {
      ref: current,
      outcome: "uncertain",
      events: [],
      error,
    };
  }

  private async acceptedResult(
    result: ProtocolTurnResultV1,
    callbacks: ProtocolTurnCallbacks,
    notifyAccepted: boolean,
    context: {
      events: ProtocolEventV1[];
      toolResults?: ProtocolToolResultV1[];
    },
  ): Promise<ProtocolRuntimeTurnResult> {
    let refPersistenceError: string | undefined;
    try {
      await callbacks.onRef(result.session, context);
      this.replayPending.delete(result.session.runtimeId);
    } catch {
      this.fence(result.session);
      refPersistenceError =
        "Protocol turn was accepted, but the latest session ref could not be persisted";
    }
    const runtimeResult: ProtocolRuntimeTurnResult = {
      ref: result.session,
      outcome: "accepted",
      events: result.events,
      ...(result.error
        ? { error: sanitizeProviderError(result.error, this.apiKey) }
        : {}),
      ...(refPersistenceError ? { refPersistenceError } : {}),
    };
    if (refPersistenceError) {
      await callbacks.onResult?.(runtimeResult);
      if (notifyAccepted) callbacks.onAccepted();
      return runtimeResult;
    }
    if (notifyAccepted) callbacks.onAccepted();
    await callbacks.onResult?.(runtimeResult);
    return runtimeResult;
  }

  sanitizeContextText(value: string): string {
    return sanitizeProviderContextText(value, this.apiKey);
  }

  sanitizeContextValue(value: unknown): unknown {
    if (typeof value === "string") return this.sanitizeContextText(value);
    if (Array.isArray(value))
      return value.map((item) => this.sanitizeContextValue(item));
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          /^(?:api[-_ ]?key|authorization|proxy-authorization|cookie|set-cookie|access[-_ ]?token|refresh[-_ ]?token|session_token|id_token|token|password|secret)$/i.test(
            key,
          )
            ? "[redacted]"
            : this.sanitizeContextValue(item),
        ]),
      );
    }
    return value;
  }
}

function sanitizeToolResult(
  result: ProtocolToolResultV1,
  secret?: string,
): ProtocolToolResultV1 {
  const output =
    typeof result.output === "string"
      ? result.output
      : JSON.stringify(result.output);
  if (output === undefined) {
    throw new Error("Protocol tool output is not serializable");
  }
  return {
    callId: result.callId,
    ...(result.name === undefined ? {} : { name: result.name }),
    output: sanitizeProviderContextText(output, secret),
  };
}

export function protocolLogicalThreadId(ref: ProtocolSessionRefV1): string {
  return "ownerflow-thread-" + ref.runtimeId;
}

export function protocolErrorMessage(error: unknown): string {
  if (error instanceof ProtocolConfigurationError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message
  ) {
    return error.message;
  }
  return "Protocol turn failed";
}
