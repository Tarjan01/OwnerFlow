import type { ProtocolContextEntryV1 } from "./contract";

export type ProtocolCompactionHistoryPlan =
  | {
      kind: "split";
      /** Exclusive end of the older prefix eligible for summarization. */
      summaryThroughCursor: number;
      /** Start of the verbatim suffix; equal to summaryThroughCursor. */
      retainedFromCursor: number;
    }
  | {
      kind: "keep_all";
      reason:
        | "not_enough_complete_user_turns"
        | "pending_tool_result"
        | "unsafe_tool_boundary";
    };

interface ProtocolToolGroup {
  callCursor: number;
  outputCursor?: number;
  acceptedCursor?: number;
}

/**
 * Find the only history split that keeps the latest three complete user turns
 * and the caller-designated active tail verbatim. Cursors address the supplied
 * materialized entries array, not a checkpoint revision or fork-local stream.
 */
export function planProtocolCompactionHistory(
  entries: readonly ProtocolContextEntryV1[],
  completedThroughCursor: number,
): ProtocolCompactionHistoryPlan {
  if (hasPendingToolResult(entries)) {
    return { kind: "keep_all", reason: "pending_tool_result" };
  }

  const toolGroups = protocolToolGroups(entries);
  const toolContinuationUserCursors = toolContinuationUserMessageCursors(
    entries.length,
    toolGroups,
  );
  const completedUserTurnStarts: number[] = [];
  for (let index = 0; index < completedThroughCursor; index += 1) {
    if (
      entries[index]?.kind === "user_message" &&
      !toolContinuationUserCursors.has(index)
    ) {
      completedUserTurnStarts.push(index);
    }
  }
  if (completedUserTurnStarts.length <= 3) {
    return { kind: "keep_all", reason: "not_enough_complete_user_turns" };
  }

  const summaryThroughCursor = completedUserTurnStarts.at(-3)!;
  if (splitsToolGroup(toolGroups, summaryThroughCursor)) {
    return { kind: "keep_all", reason: "unsafe_tool_boundary" };
  }
  return {
    kind: "split",
    summaryThroughCursor,
    retainedFromCursor: summaryThroughCursor,
  };
}

function toolContinuationUserMessageCursors(
  entryCount: number,
  toolGroups: readonly ProtocolToolGroup[],
): Set<number> {
  const intervalChanges = new Array<number>(entryCount + 1).fill(0);
  for (const group of toolGroups) {
    if (
      group.outputCursor !== undefined &&
      group.acceptedCursor !== undefined &&
      group.callCursor < group.outputCursor &&
      group.outputCursor < group.acceptedCursor
    ) {
      intervalChanges[group.outputCursor + 1]! += 1;
      intervalChanges[group.acceptedCursor]! -= 1;
    }
  }
  const continuationCursors = new Set<number>();
  let activeIntervals = 0;
  for (let cursor = 0; cursor < entryCount; cursor += 1) {
    activeIntervals += intervalChanges[cursor]!;
    if (activeIntervals > 0) continuationCursors.add(cursor);
  }
  return continuationCursors;
}

function hasPendingToolResult(entries: readonly ProtocolContextEntryV1[]) {
  const pendingCallIds = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "tool_call") pendingCallIds.add(entry.callId);
    if (entry.kind === "tool_output") pendingCallIds.delete(entry.callId);
  }
  return pendingCallIds.size > 0;
}

function protocolToolGroups(
  entries: readonly ProtocolContextEntryV1[],
): ProtocolToolGroup[] {
  const groups = new Map<string, ProtocolToolGroup>();
  entries.forEach((entry, index) => {
    if (entry.kind === "tool_call") {
      groups.set(entry.callId, { callCursor: index });
      return;
    }
    if (entry.kind === "tool_output") {
      const group = groups.get(entry.callId);
      if (group) group.outputCursor = index;
      return;
    }
    if (entry.kind === "tool_output_accepted") {
      const group = groups.get(entry.callId);
      if (group) group.acceptedCursor = index;
    }
  });
  return [...groups.values()];
}

function splitsToolGroup(
  toolGroups: readonly ProtocolToolGroup[],
  cursor: number,
) {
  for (const group of toolGroups) {
    const { callCursor, outputCursor, acceptedCursor } = group;
    if (outputCursor === undefined || outputCursor < callCursor) continue;
    const groupEndCursor =
      acceptedCursor !== undefined && acceptedCursor > outputCursor
        ? acceptedCursor
        : outputCursor;
    if (callCursor < cursor && cursor <= groupEndCursor) return true;
  }
  return false;
}
