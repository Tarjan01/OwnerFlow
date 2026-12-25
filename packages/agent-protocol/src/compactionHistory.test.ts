import { describe, expect, test } from "vitest";
import type { ProtocolContextEntryV1 } from "./contract";
import { planProtocolCompactionHistory } from "./compactionHistory";

function user(messageId: string): ProtocolContextEntryV1 {
  return { kind: "user_message", messageId, text: messageId };
}

function assistant(text: string): ProtocolContextEntryV1 {
  return { kind: "assistant_message", text };
}

function completeTurn(messageId: string): ProtocolContextEntryV1[] {
  return [user(messageId), assistant(`${messageId}-answer`)];
}

describe("Protocol compaction history planning", () => {
  test("keeps three complete user turns and an active tail without a summary", () => {
    const entries = [
      ...completeTurn("u1"),
      ...completeTurn("u2"),
      ...completeTurn("u3"),
      user("active-u4"),
      assistant("still working"),
    ];
    const completedThroughCursor = 6;

    expect(
      planProtocolCompactionHistory(entries, completedThroughCursor),
    ).toEqual({ kind: "keep_all", reason: "not_enough_complete_user_turns" });
  });

  test("keeps fewer than three complete user turns", () => {
    const entries = [
      ...completeTurn("u1"),
      ...completeTurn("u2"),
      user("active-u3"),
    ];

    expect(planProtocolCompactionHistory(entries, 4)).toEqual({
      kind: "keep_all",
      reason: "not_enough_complete_user_turns",
    });
  });

  test("summarizes only the oldest of four completed turns and preserves multi-response/tool history", () => {
    const entries: ProtocolContextEntryV1[] = [
      user("u1"),
      assistant("u1-response-1"),
      { kind: "reasoning_summary", responseId: "r2", text: "reasoning" },
      assistant("u1-response-2"),
      { kind: "tool_call", callId: "call-a", name: "a", arguments: {} },
      { kind: "tool_output", callId: "call-a", output: "a-result" },
      { kind: "tool_output_accepted", callId: "call-a" },
      { kind: "tool_call", callId: "call-b", name: "b", arguments: {} },
      { kind: "tool_output", callId: "call-b", output: "b-result" },
      { kind: "tool_output_accepted", callId: "call-b" },
      assistant("u1-final"),
      ...completeTurn("u2"),
      ...completeTurn("u3"),
      ...completeTurn("u4"),
      user("active-u5"),
      assistant("active progress"),
    ];
    const originalEntries = structuredClone(entries);
    const completedThroughCursor = entries.findIndex(
      (entry) =>
        entry.kind === "user_message" && entry.messageId === "active-u5",
    );
    const plan = planProtocolCompactionHistory(entries, completedThroughCursor);

    expect(plan).toEqual({
      kind: "split",
      summaryThroughCursor: 11,
      retainedFromCursor: 11,
    });
    expect(
      entries.slice(0, plan.kind === "split" ? plan.summaryThroughCursor : 0),
    ).toEqual(originalEntries.slice(0, 11));
    expect(
      plan.kind === "split"
        ? entries
            .slice(plan.retainedFromCursor)
            .filter((entry) => entry.kind === "user_message")
            .map((entry) => entry.messageId)
        : [],
    ).toEqual(["u2", "u3", "u4", "active-u5"]);
    expect(entries).toEqual(originalEntries);
  });

  test("does not count appended messages inside a completed tool continuation as new turns", () => {
    const entries: ProtocolContextEntryV1[] = [
      ...completeTurn("u1"),
      user("u2"),
      assistant("u2-tool-request"),
      {
        kind: "tool_call",
        callId: "append-call-a",
        name: "tool",
        arguments: {},
      },
      {
        kind: "tool_call",
        callId: "append-call-b",
        name: "tool",
        arguments: {},
      },
      { kind: "tool_output", callId: "append-call-a", output: "result-a" },
      { kind: "tool_output", callId: "append-call-b", output: "result-b" },
      user("append-a"),
      user("append-b"),
      { kind: "tool_output_accepted", callId: "append-call-a" },
      { kind: "tool_output_accepted", callId: "append-call-b" },
      assistant("u2-final"),
      ...completeTurn("u3"),
      ...completeTurn("u4"),
      ...completeTurn("u5"),
      user("active-u6"),
    ];
    const completedThroughCursor = entries.findIndex(
      (entry) =>
        entry.kind === "user_message" && entry.messageId === "active-u6",
    );

    expect(
      planProtocolCompactionHistory(entries, completedThroughCursor),
    ).toEqual({
      kind: "split",
      summaryThroughCursor: entries.findIndex(
        (entry) => entry.kind === "user_message" && entry.messageId === "u3",
      ),
      retainedFromCursor: entries.findIndex(
        (entry) => entry.kind === "user_message" && entry.messageId === "u3",
      ),
    });
  });

  test("blocks a pending active-tail tool call until its output is persisted, without requiring acceptance", () => {
    const entries: ProtocolContextEntryV1[] = [
      ...completeTurn("u1"),
      ...completeTurn("u2"),
      ...completeTurn("u3"),
      ...completeTurn("u4"),
      user("active-u5"),
      assistant("working"),
      {
        kind: "tool_call",
        callId: "pending-call",
        name: "tool",
        arguments: {},
      },
    ];
    const completedThroughCursor = 8;

    expect(
      planProtocolCompactionHistory(entries, completedThroughCursor),
    ).toEqual({ kind: "keep_all", reason: "pending_tool_result" });

    const persistedEntries: ProtocolContextEntryV1[] = [
      ...entries,
      {
        kind: "tool_output",
        callId: "pending-call",
        output: "durably persisted result",
      },
    ];
    expect(
      planProtocolCompactionHistory(persistedEntries, completedThroughCursor),
    ).toEqual({
      kind: "split",
      summaryThroughCursor: 2,
      retainedFromCursor: 2,
    });
  });

  test("keeps all entries when the candidate boundary would split a call/output/accepted group", () => {
    const entries: ProtocolContextEntryV1[] = [
      user("u1"),
      assistant("u1-progress"),
      {
        kind: "tool_call",
        callId: "crossing-call",
        name: "tool",
        arguments: {},
      },
      user("u2"),
      { kind: "tool_output", callId: "crossing-call", output: "result" },
      { kind: "tool_output_accepted", callId: "crossing-call" },
      assistant("u2-answer"),
      ...completeTurn("u3"),
      ...completeTurn("u4"),
    ];

    expect(planProtocolCompactionHistory(entries, entries.length)).toEqual({
      kind: "keep_all",
      reason: "unsafe_tool_boundary",
    });
  });
});
