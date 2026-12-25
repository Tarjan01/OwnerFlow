import type {
  ProtocolSessionRefV1,
  ProtocolContextCheckpointV1,
  ProtocolContextEntryV1,
  ProtocolContextParentV1,
  ProtocolToolResultV1,
  ProtocolContextUsageBaselineV1,
} from "./contract";

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`Protocol context checkpoint ${field} must be a string`);
  }
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, field);
}

function cursor(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`Protocol context checkpoint ${field} must be a cursor`);
  }
  return value as number;
}

function jsonCopy(value: unknown): unknown {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error();
    return JSON.parse(serialized) as unknown;
  } catch {
    throw new Error("Protocol context checkpoint arguments must be JSON data");
  }
}

function safeText(value: string): string {
  return value
    .replace(
      /(["']?(?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*[:=]\s*["']?(?:bearer\s+)?)[^\s,"';}]+/gi,
      "$1[redacted]",
    )
    .replace(
      /(["']?(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|(?<![A-Za-z0-9_-])(?:session_token|id_token|token)(?![A-Za-z0-9_-])|password|secret)["']?\s*[:=]\s*["']?)[^\s,"';}]+/gi,
      "$1[redacted]",
    )
    .replace(/\bbearer\s+[^\s,"';}]+/gi, "Bearer [redacted]")
    .replace(
      /\b(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_-]{8,}|xox[baprs]-[a-z0-9-]{8,})\b/gi,
      "[redacted]",
    );
}

function safeValue(value: unknown): unknown {
  if (typeof value === "string") return safeText(value);
  if (Array.isArray(value)) return value.map(safeValue);
  const source = record(value);
  if (!source) return value;
  return Object.fromEntries(
    Object.entries(source).map(([key, entry]) => [
      key,
      /^(?:api[-_ ]?key|authorization|proxy-authorization|cookie|set-cookie|access[-_ ]?token|refresh[-_ ]?token|session_token|id_token|token|password|secret)$/i.test(
        key,
      )
        ? "[redacted]"
        : safeValue(entry),
    ]),
  );
}

function projectEntry(value: unknown): ProtocolContextEntryV1 {
  const source = record(value);
  if (!source || typeof source.kind !== "string") {
    throw new Error("Protocol context checkpoint entry is malformed");
  }
  const responseId = optionalString(source.responseId, "responseId");
  const eventSequence =
    source.eventSequence === undefined
      ? undefined
      : cursor(source.eventSequence, "eventSequence");
  switch (source.kind) {
    case "user_message":
      return {
        kind: source.kind,
        ...(source.messageId === undefined
          ? {}
          : { messageId: requiredString(source.messageId, "messageId") }),
        text: safeText(requiredString(source.text, "text")),
      };
    case "compaction_summary":
      return {
        kind: source.kind,
        throughCursor: cursor(source.throughCursor, "throughCursor"),
        text: safeText(requiredString(source.text, "text")),
      };
    case "assistant_message":
      return {
        kind: source.kind,
        ...(responseId === undefined ? {} : { responseId }),
        ...(eventSequence === undefined ? {} : { eventSequence }),
        text: safeText(requiredString(source.text, "text")),
      };
    case "reasoning_summary":
      return {
        kind: source.kind,
        ...(responseId === undefined ? {} : { responseId }),
        ...(eventSequence === undefined ? {} : { eventSequence }),
        text: safeText(requiredString(source.text, "text")),
      };
    case "tool_call":
      return {
        kind: source.kind,
        ...(responseId === undefined ? {} : { responseId }),
        callId: requiredString(source.callId, "callId"),
        name: requiredString(source.name, "name"),
        arguments: safeValue(jsonCopy(source.arguments)),
      };
    case "tool_output": {
      const name = optionalString(source.name, "name");
      return {
        kind: source.kind,
        ...(responseId === undefined ? {} : { responseId }),
        callId: requiredString(source.callId, "callId"),
        ...(name === undefined ? {} : { name }),
        output: safeText(requiredString(source.output, "output")),
      };
    }
    case "tool_output_accepted":
      return {
        kind: source.kind,
        callId: requiredString(source.callId, "callId"),
      };
    default:
      throw new Error("Protocol context checkpoint entry kind is unsupported");
  }
}

function projectParent(value: unknown): ProtocolContextParentV1 {
  const source = record(value);
  if (!source)
    throw new Error("Protocol context checkpoint parent is malformed");
  return {
    contextId: requiredString(source.contextId, "parent.contextId"),
    lineageId: requiredString(source.lineageId, "parent.lineageId"),
    contextRevision: cursor(source.contextRevision, "parent.contextRevision"),
    entryCursor: cursor(source.entryCursor, "parent.entryCursor"),
  };
}

function projectCheckpoint(value: unknown): ProtocolContextCheckpointV1 {
  const source = record(value);
  if (!source || source.schemaVersion !== 1) {
    throw new Error("Protocol context checkpoint schemaVersion is unsupported");
  }
  if (!Array.isArray(source.entries)) {
    throw new Error("Protocol context checkpoint entries must be an array");
  }
  if (!Array.isArray(source.revisionCursors)) {
    throw new Error(
      "Protocol context checkpoint revisionCursors must be an array",
    );
  }
  const revisionCursors = source.revisionCursors.map((value) => {
    const cursorRecord = record(value);
    if (!cursorRecord) {
      throw new Error(
        "Protocol context checkpoint revision cursor is malformed",
      );
    }
    return {
      contextRevision: cursor(
        cursorRecord.contextRevision,
        "revision.contextRevision",
      ),
      entryCursor: cursor(cursorRecord.entryCursor, "revision.entryCursor"),
      ...(cursorRecord.completedThroughCursor === undefined
        ? {}
        : {
            completedThroughCursor: cursor(
              cursorRecord.completedThroughCursor,
              "revision.completedThroughCursor",
            ),
          }),
    };
  });
  const contextRevision = cursor(source.contextRevision, "contextRevision");
  const entryCount = source.entries.length;
  const usageBaselineSource =
    source.usageBaseline === undefined
      ? undefined
      : record(source.usageBaseline);
  if (source.usageBaseline !== undefined && !usageBaselineSource) {
    throw new Error("Protocol context checkpoint usageBaseline is malformed");
  }
  const usageBaseline: ProtocolContextUsageBaselineV1 | undefined =
    usageBaselineSource
      ? {
          totalTokens: cursor(
            usageBaselineSource.totalTokens,
            "usageBaseline.totalTokens",
          ),
          coveredThroughCursor: cursor(
            usageBaselineSource.coveredThroughCursor,
            "usageBaseline.coveredThroughCursor",
          ),
          model: requiredString(
            usageBaselineSource.model,
            "usageBaseline.model",
          ),
          cacheGeneration: requiredString(
            usageBaselineSource.cacheGeneration,
            "usageBaseline.cacheGeneration",
          ),
        }
      : undefined;
  if (
    revisionCursors.length === 0 ||
    revisionCursors.at(-1)?.contextRevision !== contextRevision ||
    revisionCursors.at(-1)?.entryCursor !== entryCount ||
    revisionCursors.some(
      (boundary, index) =>
        boundary.entryCursor > entryCount ||
        (index > 0 &&
          (boundary.contextRevision <=
            revisionCursors[index - 1]!.contextRevision ||
            boundary.entryCursor < revisionCursors[index - 1]!.entryCursor)),
    )
  ) {
    throw new Error(
      "Protocol context checkpoint revision cursor index is inconsistent",
    );
  }
  const cacheSource =
    source.cache === undefined ? undefined : record(source.cache);
  if (source.cache !== undefined && !cacheSource) {
    throw new Error("Protocol context checkpoint cache is malformed");
  }
  const continuationSource =
    source.continuation === undefined ? undefined : record(source.continuation);
  if (source.continuation !== undefined && !continuationSource) {
    throw new Error("Protocol context checkpoint continuation is malformed");
  }
  const parent =
    source.parent === undefined ? undefined : projectParent(source.parent);
  if (
    !parent &&
    revisionCursors.some(
      (boundary) =>
        boundary.completedThroughCursor !== undefined &&
        boundary.completedThroughCursor > boundary.entryCursor,
    )
  ) {
    throw new Error(
      "Protocol context checkpoint completedThroughCursor is inconsistent",
    );
  }
  if (
    !parent &&
    usageBaseline &&
    usageBaseline.coveredThroughCursor > entryCount
  ) {
    throw new Error(
      "Protocol context checkpoint usageBaseline cursor is inconsistent",
    );
  }
  if (!parent) {
    for (const [index, value] of source.entries.entries()) {
      const entry = record(value);
      if (
        entry?.kind === "compaction_summary" &&
        cursor(entry.throughCursor, "throughCursor") > index
      ) {
        throw new Error(
          "Protocol context checkpoint compaction summary cursor is inconsistent",
        );
      }
    }
  }
  return {
    schemaVersion: 1,
    contextId: requiredString(source.contextId, "contextId"),
    lineageId: requiredString(source.lineageId, "lineageId"),
    contextRevision,
    entries: source.entries.map(projectEntry),
    revisionCursors,
    ...(usageBaseline ? { usageBaseline } : {}),
    instructions: safeText(requiredString(source.instructions, "instructions")),
    ...(cacheSource
      ? {
          cache: {
            ...(cacheSource.key === undefined
              ? {}
              : { key: requiredString(cacheSource.key, "cache.key") }),
            ...(cacheSource.generation === undefined
              ? {}
              : {
                  generation: requiredString(
                    cacheSource.generation,
                    "cache.generation",
                  ),
                }),
            ...(cacheSource.retention === undefined
              ? {}
              : {
                  retention: requiredString(
                    cacheSource.retention,
                    "cache.retention",
                  ),
                }),
            ...(cacheSource.version === undefined
              ? {}
              : {
                  version: requiredString(cacheSource.version, "cache.version"),
                }),
          },
        }
      : {}),
    ...(continuationSource
      ? {
          continuation: {
            ...(continuationSource.responseId === undefined
              ? {}
              : {
                  responseId: requiredString(
                    continuationSource.responseId,
                    "continuation.responseId",
                  ),
                }),
            ...(continuationSource.continuationId === undefined
              ? {}
              : {
                  continuationId: requiredString(
                    continuationSource.continuationId,
                    "continuation.continuationId",
                  ),
                }),
          },
        }
      : {}),
    ...(parent ? { parent } : {}),
  };
}

export function createProtocolContextCheckpoint(input: {
  contextId: string;
  lineageId: string;
  instructions: string;
  cache?: ProtocolContextCheckpointV1["cache"];
}): ProtocolContextCheckpointV1 {
  return projectCheckpoint({
    schemaVersion: 1,
    contextRevision: 0,
    entries: [],
    revisionCursors: [
      { contextRevision: 0, entryCursor: 0, completedThroughCursor: 0 },
    ],
    ...input,
  });
}

export function cloneProtocolContextCheckpoint(
  checkpoint: ProtocolContextCheckpointV1,
): ProtocolContextCheckpointV1 {
  return projectCheckpoint(checkpoint);
}

function responseEntryIdentity(
  entry: ProtocolContextEntryV1,
): string | undefined {
  if (
    (entry.kind !== "assistant_message" &&
      entry.kind !== "reasoning_summary") ||
    (entry.responseId === undefined && entry.eventSequence === undefined)
  ) {
    return undefined;
  }
  return (
    entry.kind +
    ":" +
    (entry.responseId ?? "") +
    ":" +
    (entry.eventSequence ?? "")
  );
}

export function appendProtocolContextEntries(
  checkpoint: ProtocolContextCheckpointV1,
  entries: readonly ProtocolContextEntryV1[],
  continuation?: ProtocolContextCheckpointV1["continuation"],
): ProtocolContextCheckpointV1 {
  const current = cloneProtocolContextCheckpoint(checkpoint);
  const nextEntries = entries.map(projectEntry);
  const calls = new Set(
    current.entries.flatMap((entry) =>
      entry.kind === "tool_call" ? [entry.callId] : [],
    ),
  );
  const outputs = new Set(
    current.entries.flatMap((entry) =>
      entry.kind === "tool_output" ? [entry.callId] : [],
    ),
  );
  const existingResponseIds = new Set(
    current.entries
      .map(responseEntryIdentity)
      .filter((identity): identity is string => identity !== undefined),
  );
  const messageIds = new Set(
    current.entries.flatMap((entry) =>
      entry.kind === "user_message" && entry.messageId ? [entry.messageId] : [],
    ),
  );
  const outputAcceptances = new Set(
    current.entries.flatMap((entry) =>
      entry.kind === "tool_output_accepted" ? [entry.callId] : [],
    ),
  );
  const appended = nextEntries.filter((entry) => {
    if (entry.kind === "user_message" && entry.messageId) {
      if (messageIds.has(entry.messageId)) return false;
      messageIds.add(entry.messageId);
    } else if (entry.kind === "tool_call") {
      if (calls.has(entry.callId)) return false;
      calls.add(entry.callId);
    } else if (entry.kind === "tool_output") {
      if (outputs.has(entry.callId)) return false;
      outputs.add(entry.callId);
    } else if (entry.kind === "tool_output_accepted") {
      if (outputAcceptances.has(entry.callId)) return false;
      outputAcceptances.add(entry.callId);
    } else {
      const identity = responseEntryIdentity(entry);
      if (!identity) return true;
      if (existingResponseIds.has(identity)) return false;
      existingResponseIds.add(identity);
    }
    return true;
  });
  return projectCheckpoint({
    ...current,
    contextRevision: current.contextRevision + 1,
    entries: [...current.entries, ...appended],
    revisionCursors: [
      ...current.revisionCursors,
      {
        contextRevision: current.contextRevision + 1,
        entryCursor: current.entries.length + appended.length,
        ...(current.revisionCursors.at(-1)?.completedThroughCursor === undefined
          ? {}
          : {
              completedThroughCursor:
                current.revisionCursors.at(-1)!.completedThroughCursor,
            }),
      },
    ],
    ...(continuation === undefined ? {} : { continuation }),
  });
}

export function protocolContextCompletedThroughCursor(
  checkpoint: ProtocolContextCheckpointV1,
): number | undefined {
  return checkpoint.revisionCursors.at(-1)?.completedThroughCursor;
}

export function markProtocolContextCompleted(
  checkpoint: ProtocolContextCheckpointV1,
  completedThroughCursor: number,
): ProtocolContextCheckpointV1 {
  const current = cloneProtocolContextCheckpoint(checkpoint);
  const boundary = current.revisionCursors.at(-1);
  if (
    boundary?.completedThroughCursor === completedThroughCursor &&
    boundary.entryCursor === current.entries.length
  ) {
    return current;
  }
  return projectCheckpoint({
    ...current,
    contextRevision: current.contextRevision + 1,
    revisionCursors: [
      ...current.revisionCursors,
      {
        contextRevision: current.contextRevision + 1,
        entryCursor: current.entries.length,
        completedThroughCursor,
      },
    ],
  });
}

export function updateProtocolContextUsageBaseline(
  checkpoint: ProtocolContextCheckpointV1,
  usageBaseline: ProtocolContextUsageBaselineV1 | undefined,
): ProtocolContextCheckpointV1 {
  const current = cloneProtocolContextCheckpoint(checkpoint);
  return projectCheckpoint({ ...current, usageBaseline });
}

export function updateProtocolContextInstructions(
  checkpoint: ProtocolContextCheckpointV1,
  instructions: string,
): ProtocolContextCheckpointV1 {
  const current = cloneProtocolContextCheckpoint(checkpoint);
  if (current.instructions === instructions) return current;
  const latest = current.revisionCursors.at(-1);
  return projectCheckpoint({
    ...current,
    instructions,
    usageBaseline: undefined,
    contextRevision: current.contextRevision + 1,
    revisionCursors: [
      ...current.revisionCursors,
      {
        contextRevision: current.contextRevision + 1,
        entryCursor: current.entries.length,
        ...(latest?.completedThroughCursor === undefined
          ? {}
          : { completedThroughCursor: latest.completedThroughCursor }),
      },
    ],
  });
}

export interface ProtocolContextActiveEntryV1 {
  entry: ProtocolContextEntryV1;
  /** Cursor in the complete materialized entries array. */
  cursor: number;
}

/** Project append-only source history into its active summarized prefix. */
export function activeProtocolContextEntries(
  entries: readonly ProtocolContextEntryV1[],
): ProtocolContextActiveEntryV1[] {
  let latestSummaryIndex = -1;
  for (let index = 0; index < entries.length; index += 1) {
    if (entries[index]?.kind === "compaction_summary") {
      latestSummaryIndex = index;
    }
  }
  if (latestSummaryIndex < 0) {
    return entries.map((entry, cursor) => ({ entry, cursor }));
  }
  const summary = entries[latestSummaryIndex]!;
  if (
    summary.kind !== "compaction_summary" ||
    summary.throughCursor > latestSummaryIndex
  ) {
    throw new Error("Protocol context compaction summary is malformed");
  }
  return [
    { entry: summary, cursor: summary.throughCursor },
    ...entries.flatMap((entry, cursor): ProtocolContextActiveEntryV1[] =>
      cursor >= summary.throughCursor && entry.kind !== "compaction_summary"
        ? [{ entry, cursor }]
        : [],
    ),
  ];
}

export function forkProtocolContextCheckpoint(
  parent: ProtocolContextCheckpointV1,
  input: {
    contextId: string;
    lineageId: string;
    cacheKey: string;
    cacheGeneration: string;
    instructions?: string;
  },
): ProtocolContextCheckpointV1 {
  const source = cloneProtocolContextCheckpoint(parent);
  if (
    input.contextId === source.contextId ||
    input.lineageId === source.lineageId ||
    input.cacheKey === source.cache?.key
  ) {
    throw new Error(
      "Protocol context fork must use new context, lineage and cache identities",
    );
  }
  return projectCheckpoint({
    schemaVersion: 1,
    contextId: input.contextId,
    lineageId: input.lineageId,
    contextRevision: 0,
    entries: [],
    revisionCursors: [
      {
        contextRevision: 0,
        entryCursor: 0,
        ...(source.revisionCursors.at(-1)?.completedThroughCursor === undefined
          ? {}
          : {
              completedThroughCursor:
                source.revisionCursors.at(-1)!.completedThroughCursor,
            }),
      },
    ],
    instructions: input.instructions ?? source.instructions,
    cache: {
      key: input.cacheKey,
      generation: input.cacheGeneration,
      ...(source.cache?.retention ? { retention: source.cache.retention } : {}),
    },
    parent: {
      contextId: source.contextId,
      lineageId: source.lineageId,
      contextRevision: source.contextRevision,
      entryCursor: source.entries.length,
    },
  });
}

export function forkProtocolSessionRef(
  sourceRef: ProtocolSessionRefV1,
  sourceCheckpoint: ProtocolContextCheckpointV1,
  input: {
    runtimeId: string;
    sessionId: string;
    contextId: string;
    lineageId: string;
    cacheKey: string;
    cacheGeneration: string;
    instructions?: string;
  },
): ProtocolSessionRefV1 {
  const source = cloneProtocolContextCheckpoint(sourceCheckpoint);
  if (
    input.runtimeId === sourceRef.runtimeId ||
    input.sessionId === sourceRef.sessionId
  ) {
    throw new Error(
      "Protocol session fork must use new runtime and session identities",
    );
  }
  if (sourceRef.contextCheckpoint?.contextId !== source.contextId) {
    throw new Error(
      "Protocol context fork source ref does not own the checkpoint",
    );
  }
  return {
    version: sourceRef.version,
    runtimeId: input.runtimeId,
    sessionId: input.sessionId,
    provider: sourceRef.provider,
    cache: {
      key: input.cacheKey,
      retention: sourceRef.cache?.retention,
    },
    contextCheckpoint: forkProtocolContextCheckpoint(source, input),
  };
}

/**
 * Return the immutable checkpoint boundary referenced by a fork parent.
 * Later append entries remain on the source checkpoint and are excluded.
 */
export function protocolContextCheckpointAtRevision(
  checkpoint: ProtocolContextCheckpointV1,
  contextRevision: number,
  entryCursor: number,
): ProtocolContextCheckpointV1 {
  const source = cloneProtocolContextCheckpoint(checkpoint);
  const boundary = source.revisionCursors.find(
    (candidate) =>
      candidate.contextRevision === contextRevision &&
      candidate.entryCursor === entryCursor,
  );
  if (!boundary) {
    throw new Error(
      "Protocol context checkpoint revision boundary is unavailable",
    );
  }
  return projectCheckpoint({
    ...source,
    contextRevision,
    entries: source.entries.slice(0, entryCursor),
    revisionCursors: source.revisionCursors.filter(
      (candidate) => candidate.contextRevision <= contextRevision,
    ),
    usageBaseline: undefined,
  });
}

export function materializeProtocolContextEntries(
  checkpoint: ProtocolContextCheckpointV1,
  resolveParent: (
    parent: ProtocolContextParentV1,
  ) => ProtocolContextCheckpointV1 | undefined,
): ProtocolContextEntryV1[] {
  const current = cloneProtocolContextCheckpoint(checkpoint);
  if (!current.parent) return current.entries;
  const parent = resolveParent(current.parent);
  if (
    !parent ||
    parent.contextId !== current.parent.contextId ||
    parent.lineageId !== current.parent.lineageId ||
    parent.contextRevision < current.parent.contextRevision ||
    parent.entries.length < current.parent.entryCursor
  ) {
    throw new Error(
      "Protocol context checkpoint parent revision is unavailable",
    );
  }
  const boundedParent = protocolContextCheckpointAtRevision(
    parent,
    current.parent.contextRevision,
    current.parent.entryCursor,
  );
  return [
    ...materializeProtocolContextEntries(boundedParent, resolveParent),
    ...current.entries,
  ];
}

export function assertProtocolContextReplayable(
  entries: readonly ProtocolContextEntryV1[],
  preparedResults?: readonly ProtocolToolResultV1[],
): void {
  const calls = new Map<
    string,
    Extract<ProtocolContextEntryV1, { kind: "tool_call" }>
  >();
  const outputs = new Map<
    string,
    Extract<ProtocolContextEntryV1, { kind: "tool_output" }>
  >();
  const accepted = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "tool_call") {
      if (calls.has(entry.callId)) {
        throw new Error("Protocol context has a duplicate tool call");
      }
      calls.set(entry.callId, entry);
    }
    if (entry.kind === "tool_output") {
      if (!calls.has(entry.callId)) {
        throw new Error("Protocol context has a tool output without its call");
      }
      if (outputs.has(entry.callId)) {
        throw new Error("Protocol context has a duplicate tool result");
      }
      outputs.set(entry.callId, entry);
    }
    if (entry.kind === "tool_output_accepted") {
      if (!outputs.has(entry.callId)) {
        throw new Error(
          "Protocol context has an accepted result without output",
        );
      }
      accepted.add(entry.callId);
    }
  }
  const pending = [...calls.values()].filter(
    (call) => !accepted.has(call.callId),
  );
  if (pending.some((call) => !outputs.has(call.callId))) {
    throw new Error("Protocol context has an unresolved tool result");
  }
  if (pending.length === 0) {
    if (preparedResults?.length) {
      throw new Error("Protocol tool continuation has no pending call batch");
    }
    return;
  }
  if (!preparedResults || preparedResults.length !== pending.length) {
    throw new Error("Protocol context has an unresolved tool result");
  }
  const normalizedOutput = (value: unknown): string => {
    if (typeof value === "string") return value;
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      throw new Error("Protocol tool output is not serializable");
    }
    return serialized;
  };
  for (let index = 0; index < pending.length; index += 1) {
    const call = pending[index]!;
    const result = preparedResults[index]!;
    const output = outputs.get(call.callId)!;
    if (
      result.callId !== call.callId ||
      result.name !== call.name ||
      normalizedOutput(result.output) !== output.output
    ) {
      throw new Error(
        "Protocol tool continuation does not match its persisted call batch",
      );
    }
  }
}

export function serializeProtocolContextCheckpoint(
  checkpoint: ProtocolContextCheckpointV1,
): string {
  return JSON.stringify(cloneProtocolContextCheckpoint(checkpoint));
}

export function parseProtocolContextCheckpoint(
  serialized: string,
): ProtocolContextCheckpointV1 {
  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch {
    throw new Error("Protocol context checkpoint is not valid JSON");
  }
  return projectCheckpoint(value);
}
