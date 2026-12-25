/** Public, provider-neutral contract for the Coordinator-owned agent protocol. */
export const PROTOCOL_CONTRACT_VERSION = 1 as const;

export type ProtocolContractVersion = typeof PROTOCOL_CONTRACT_VERSION;

/** Provider identity is intentionally opaque to callers of the contract. */
export type ProtocolProviderName = string;

export type ProtocolSendOutcomeV1 = "rejected" | "accepted" | "uncertain";

export interface ProtocolCacheHintsV1 {
  /** Stable cache identity supplied by the Coordinator. */
  key?: string;
  /** Provider retention hint, for example `24h` or `in-memory`. */
  retention?: string;
  /** Provider-neutral extension fields that an adapter does not understand. */
  extensions?: Record<string, unknown>;
}

export type ProtocolContextEntryV1 =
  | { kind: "user_message"; messageId?: string; text: string }
  | {
      kind: "compaction_summary";
      /** Exclusive cursor in the materialized, uncompressed entries stream. */
      throughCursor: number;
      text: string;
    }
  | {
      kind: "assistant_message";
      responseId?: string;
      eventSequence?: number;
      text: string;
    }
  | {
      kind: "reasoning_summary";
      responseId?: string;
      eventSequence?: number;
      text: string;
    }
  | {
      kind: "tool_call";
      responseId?: string;
      callId: string;
      name: string;
      arguments: unknown;
    }
  | {
      kind: "tool_output";
      responseId?: string;
      callId: string;
      name?: string;
      output: string;
    }
  | { kind: "tool_output_accepted"; callId: string };

export interface ProtocolContextParentV1 {
  contextId: string;
  lineageId: string;
  contextRevision: number;
  entryCursor: number;
}

export interface ProtocolContextRevisionCursorV1 {
  contextRevision: number;
  entryCursor: number;
  /** Explicit boundary of completed user turns in the materialized stream. */
  completedThroughCursor?: number;
}

/** Last provider sample and the materialized entry prefix that it includes. */
export interface ProtocolContextUsageBaselineV1 {
  totalTokens: number;
  coveredThroughCursor: number;
  model: string;
  cacheGeneration: string;
}

/** Complete local context for one logical Protocol thread. */
export interface ProtocolContextCheckpointV1 {
  schemaVersion: 1;
  contextId: string;
  lineageId: string;
  /** Cursor scoped to contextId + lineageId; not a global revision. */
  contextRevision: number;
  entries: ProtocolContextEntryV1[];
  /** O(N) cursor index; every revision points into this one append-only stream. */
  revisionCursors: ProtocolContextRevisionCursorV1[];
  /** Absent for legacy checkpoints whose completed-turn boundary is unknown. */
  usageBaseline?: ProtocolContextUsageBaselineV1;
  instructions: string;
  cache?: {
    key?: string;
    generation?: string;
    retention?: string;
    version?: string;
  };
  continuation?: {
    responseId?: string;
    continuationId?: string;
  };
  parent?: ProtocolContextParentV1;
}

/**
 * An opaque, serializable identity for a protocol session. The protocol owns
 * continuation ids; the Coordinator may persist this object without knowing
 * provider details.
 */
export interface ProtocolSessionRefV1 {
  version: ProtocolContractVersion;
  runtimeId: string;
  sessionId: string;
  provider: ProtocolProviderName;
  responseId?: string;
  continuationId?: string;
  cache?: ProtocolCacheHintsV1;
  /** Coordinator-owned local context; never stored in opaque providerState. */
  contextCheckpoint?: ProtocolContextCheckpointV1;
  /** Provider state is opaque and must be carried across resume operations. */
  providerState?: unknown;
  metadata?: Record<string, unknown>;
}

export interface ProtocolSessionStartInputV1 {
  runtimeId?: string;
  sessionId?: string;
  cache?: ProtocolCacheHintsV1;
  metadata?: Record<string, unknown>;
}

export interface ProtocolTurnInputV1 {
  /** Responses `input`: text, an input item, or an array of input items. */
  input: unknown;
  model?: string;
  instructions?: string;
  tools?: readonly unknown[];
  cache?: ProtocolCacheHintsV1;
  metadata?: Record<string, unknown>;
  /** Adapter-specific request fields are retained rather than discarded. */
  providerExtensions?: Record<string, unknown>;
  /** Supplied only for a cold/fork replay; adapters map it to provider input. */
  contextCheckpoint?: ProtocolContextCheckpointV1;
}

export interface ProtocolToolResultV1 {
  callId: string;
  output: unknown;
  /** Optional for callers; Responses uses `callId` as the continuation key. */
  name?: string;
}

export interface ProtocolToolResultsInputV1 {
  results: readonly ProtocolToolResultV1[];
  /**
   * Used only after a successful context-prefix switch. The adapter validates
   * and replays the exact unaccepted call/output batch once from this history.
   */
  contextCheckpoint?: ProtocolContextCheckpointV1;
  model?: string;
  instructions?: string;
  tools?: readonly unknown[];
  cache?: ProtocolCacheHintsV1;
  metadata?: Record<string, unknown>;
  providerExtensions?: Record<string, unknown>;
}

export interface ProtocolTurnOptionsV1 {
  signal?: AbortSignal;
  onEvent?: (event: ProtocolEventV1) => void;
}

export interface ProtocolUsageV1 {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  reasoningOutputTokens?: number;
  raw?: unknown;
  extensions?: Record<string, unknown>;
}

export interface ProtocolProviderErrorV1 {
  message: string;
  code?: string | number;
  type?: string;
  param?: string;
  status?: number;
  raw?: unknown;
  extensions?: Record<string, unknown>;
}

export type ProtocolTerminalStatusV1 =
  | "completed"
  | "requires_action"
  | "failed"
  | "incomplete"
  | "cancelled"
  | "interrupted"
  | "unknown";

interface ProtocolEventBaseV1 {
  version: ProtocolContractVersion;
  sequence: number;
  /** Provider sequence number, when one is supplied. */
  providerSequence?: number | string;
  responseId?: string;
  raw?: unknown;
  extensions?: Record<string, unknown>;
}

export interface ProtocolTextEventV1 extends ProtocolEventBaseV1 {
  type: "text";
  delta: string;
  text: string;
}

export interface ProtocolReasoningEventV1 extends ProtocolEventBaseV1 {
  type: "reasoning";
  delta: string;
  summary?: string;
  encryptedContent?: string;
}

export interface ProtocolToolCallEventV1 extends ProtocolEventBaseV1 {
  type: "tool_call";
  callId: string;
  name: string;
  arguments: unknown;
  toolType?: string;
}

export interface ProtocolUsageEventV1 extends ProtocolEventBaseV1 {
  type: "usage";
  usage: ProtocolUsageV1;
}

export interface ProtocolTerminalEventV1 extends ProtocolEventBaseV1 {
  type: "turn_terminal";
  status: ProtocolTerminalStatusV1;
  continuationId?: string;
  usage?: ProtocolUsageV1;
  error?: ProtocolProviderErrorV1;
}

export interface ProtocolErrorEventV1 extends ProtocolEventBaseV1 {
  type: "error";
  error: ProtocolProviderErrorV1;
  terminal?: boolean;
}

export interface ProtocolProviderEventV1 extends ProtocolEventBaseV1 {
  type: "provider_event";
  providerType: string;
  data: unknown;
}

export type ProtocolEventV1 =
  | ProtocolTextEventV1
  | ProtocolReasoningEventV1
  | ProtocolToolCallEventV1
  | ProtocolUsageEventV1
  | ProtocolTerminalEventV1
  | ProtocolErrorEventV1
  | ProtocolProviderEventV1;

export interface ProtocolTurnResultV1 {
  version: ProtocolContractVersion;
  outcome: ProtocolSendOutcomeV1;
  events: ProtocolEventV1[];
  responseId?: string;
  continuationId?: string;
  /** Full provider response when a non-stream response or terminal response exists. */
  rawResponse?: unknown;
  error?: ProtocolProviderErrorV1;
  session: ProtocolSessionRefV1;
}

export interface ProtocolSessionV1 {
  readonly ref: ProtocolSessionRefV1;
  getRef(): ProtocolSessionRefV1;
  runTurn(
    input: ProtocolTurnInputV1,
    options?: ProtocolTurnOptionsV1,
  ): Promise<ProtocolTurnResultV1>;
  continueToolResults(
    input: ProtocolToolResultsInputV1,
    options?: ProtocolTurnOptionsV1,
  ): Promise<ProtocolTurnResultV1>;
  /** Aborts only the local HTTP/SSE operation. It does not cancel remotely. */
  interrupt(): void;
  close(): void;
}

export interface ProtocolV1 {
  startSession(input?: ProtocolSessionStartInputV1): ProtocolSessionV1;
  resumeSession(ref: ProtocolSessionRefV1): ProtocolSessionV1;
  runTurn(
    session: ProtocolSessionV1,
    input: ProtocolTurnInputV1,
    options?: ProtocolTurnOptionsV1,
  ): Promise<ProtocolTurnResultV1>;
  continueToolResults(
    session: ProtocolSessionV1,
    input: ProtocolToolResultsInputV1,
    options?: ProtocolTurnOptionsV1,
  ): Promise<ProtocolTurnResultV1>;
  interrupt(session: ProtocolSessionV1): void;
  close(session: ProtocolSessionV1): void;
}
