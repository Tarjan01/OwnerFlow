import { describe, expect, test } from "vitest";
import {
  appendProtocolContextEntries,
  activeProtocolContextEntries,
  cloneProtocolContextCheckpoint,
  createProtocolContextCheckpoint,
  forkProtocolContextCheckpoint,
  forkProtocolSessionRef,
  materializeProtocolContextEntries,
  markProtocolContextCompleted,
  parseProtocolContextCheckpoint,
  protocolContextCheckpointAtRevision,
  serializeProtocolContextCheckpoint,
  updateProtocolContextUsageBaseline,
} from "./index";

describe("Protocol context checkpoint", () => {
  test("keeps raw revisions while projecting only the newest summary and retained suffix", () => {
    const beforeCompaction = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-compaction-view",
        lineageId: "lineage-compaction-view",
        instructions: "instructions",
      }),
      [
        { kind: "user_message", messageId: "u1", text: "old turn" },
        { kind: "assistant_message", text: "old answer" },
        { kind: "user_message", messageId: "u2", text: "retained turn" },
      ],
    );
    const completed = markProtocolContextCompleted(
      beforeCompaction,
      beforeCompaction.entries.length,
    );
    const compacted = appendProtocolContextEntries(completed, [
      {
        kind: "compaction_summary",
        throughCursor: 2,
        text: "summary of old turn",
      },
    ]);
    const sampled = updateProtocolContextUsageBaseline(compacted, {
      totalTokens: 12,
      coveredThroughCursor: compacted.entries.length,
      model: "fixture-model",
      cacheGeneration: "generation-2",
    });
    const before = protocolContextCheckpointAtRevision(
      sampled,
      beforeCompaction.contextRevision,
      beforeCompaction.entries.length,
    );
    const oldRevisionFork = forkProtocolContextCheckpoint(before, {
      contextId: "context-old-revision-fork",
      lineageId: "lineage-old-revision-fork",
      cacheKey: "old-revision-cache",
      cacheGeneration: "old-revision-generation",
    });
    const oldForkEntries = materializeProtocolContextEntries(
      oldRevisionFork,
      (parent) =>
        parent.contextId === sampled.contextId ? sampled : undefined,
    );

    expect(
      activeProtocolContextEntries(sampled.entries).map((entry) => entry.entry),
    ).toEqual([
      {
        kind: "compaction_summary",
        throughCursor: 2,
        text: "summary of old turn",
      },
      { kind: "user_message", messageId: "u2", text: "retained turn" },
    ]);
    expect(before.entries).toEqual(beforeCompaction.entries);
    expect(
      activeProtocolContextEntries(before.entries).map((entry) => entry.entry),
    ).toEqual(beforeCompaction.entries);
    expect(before.usageBaseline).toBeUndefined();
    expect(
      activeProtocolContextEntries(oldForkEntries).map((entry) => entry.entry),
    ).toEqual(beforeCompaction.entries);
    expect(sampled.usageBaseline).toMatchObject({
      totalTokens: 12,
      coveredThroughCursor: sampled.entries.length,
      model: "fixture-model",
      cacheGeneration: "generation-2",
    });
  });

  test("round-trips ordered messages, calls, outputs, instructions, cache and continuation", () => {
    const checkpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-a",
        lineageId: "lineage-a",
        instructions: "Complete uncompressed instructions",
        cache: { key: "prefix-key", generation: "generation-1", version: "v1" },
      }),
      [
        { kind: "user_message", messageId: "user-1", text: "question" },
        {
          kind: "assistant_message",
          responseId: "response-1",
          text: "checking",
        },
        {
          kind: "tool_call",
          responseId: "response-1",
          callId: "call-1",
          name: "exec_command",
          arguments: { cmd: "pwd" },
        },
        {
          kind: "tool_output",
          responseId: "response-1",
          callId: "call-1",
          name: "exec_command",
          output: '{"stdout":"/repo"}',
        },
        { kind: "tool_output_accepted", callId: "call-1" },
        {
          kind: "reasoning_summary",
          responseId: "response-2",
          text: "verified the result",
        },
        {
          kind: "assistant_message",
          responseId: "response-2",
          text: "done",
        },
      ],
      { responseId: "response-2", continuationId: "response-2" },
    );
    const restored = parseProtocolContextCheckpoint(
      serializeProtocolContextCheckpoint(checkpoint),
    );

    expect(restored).toEqual(checkpoint);
    expect(restored.instructions).toBe("Complete uncompressed instructions");
    expect(restored.cache).toEqual({
      key: "prefix-key",
      generation: "generation-1",
      version: "v1",
    });
    expect(restored.continuation).toEqual({
      responseId: "response-2",
      continuationId: "response-2",
    });
    expect(restored.entries.map((entry) => entry.kind)).toEqual([
      "user_message",
      "assistant_message",
      "tool_call",
      "tool_output",
      "tool_output_accepted",
      "reasoning_summary",
      "assistant_message",
    ]);
    expect(restored.entries[2]).toMatchObject({ callId: "call-1" });
    expect(restored.entries[3]).toMatchObject({ callId: "call-1" });
  });

  test("returns defensive copies and drops unknown provider payloads", () => {
    const source = {
      schemaVersion: 1,
      contextId: "context-a",
      lineageId: "lineage-a",
      contextRevision: 1,
      instructions: "instructions",
      entries: [
        {
          kind: "tool_call",
          callId: "call-1",
          name: "tool",
          arguments: { nested: { value: "ok" } },
        },
      ],
      revisionCursors: [{ contextRevision: 1, entryCursor: 1 }],
      providerState: { lastResponse: { Authorization: "Bearer secret" } },
      rawResponse: { api_key: "secret" },
      headers: { Authorization: "Bearer secret" },
    } as const;
    const parsed = parseProtocolContextCheckpoint(JSON.stringify(source));
    const clone = cloneProtocolContextCheckpoint(parsed);
    const args = clone.entries[0];
    if (args.kind !== "tool_call") throw new Error("expected tool call");
    (args.arguments as { nested: { value: string } }).nested.value = "changed";

    expect(parsed.entries[0]).toMatchObject({
      kind: "tool_call",
      arguments: { nested: { value: "ok" } },
    });
    expect(serializeProtocolContextCheckpoint(parsed)).not.toMatch(
      /lastResponse|rawResponse|headers|Authorization|api_key|secret/,
    );
  });

  test("redacts credentials from allowlisted message and tool fields", () => {
    const checkpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-secret",
        lineageId: "lineage-secret",
        instructions:
          "Authorization: Bearer hidden-token Token: plain-token Session_Token: session-value ID_TOKEN: id-value",
      }),
      [
        {
          kind: "tool_call",
          callId: "call-secret",
          name: "tool",
          arguments: {
            Authorization: "Bearer hidden-token",
            Token: "plain-token",
            SESSION_TOKEN: "session-value",
            id_token: "id-value",
            sessionToken: "leave-this-unmodified",
            message: "api_key: secret-value sk-1234567890123456",
          },
        },
        {
          kind: "tool_output",
          callId: "call-secret",
          output: '{"Authorization":"Bearer hidden-token"}',
        },
      ],
    );
    const serialized = serializeProtocolContextCheckpoint(checkpoint);

    expect(serialized).not.toContain("hidden-token");
    expect(serialized).not.toContain("secret-value");
    expect(serialized).not.toContain("sk-1234567890123456");
    expect(serialized).not.toContain("plain-token");
    expect(serialized).not.toContain("session-value");
    expect(serialized).not.toContain("id-value");
    expect(checkpoint.entries[0]).toMatchObject({
      kind: "tool_call",
      arguments: {
        Authorization: "[redacted]",
        Token: "[redacted]",
        SESSION_TOKEN: "[redacted]",
        id_token: "[redacted]",
        sessionToken: "leave-this-unmodified",
        message: "api_key: [redacted] [redacted]",
      },
    });
    expect(checkpoint.instructions).toContain("Token: [redacted]");
    expect(checkpoint.instructions).toContain("Session_Token: [redacted]");
    expect(checkpoint.instructions).toContain("ID_TOKEN: [redacted]");
  });

  test("rejects malformed schema versions and entry types", () => {
    expect(() => parseProtocolContextCheckpoint('{"schemaVersion":2}')).toThrow(
      /schemaVersion/,
    );
    expect(() =>
      parseProtocolContextCheckpoint(
        JSON.stringify({
          schemaVersion: 1,
          contextId: "c",
          lineageId: "l",
          contextRevision: 0,
          instructions: "",
          revisionCursors: [{ contextRevision: 0, entryCursor: 1 }],
          entries: [{ kind: "provider_raw", value: "bad" }],
        }),
      ),
    ).toThrow(/kind/);
  });

  test("forks isolate same-number revisions and keep a precise parent cursor without copying history", () => {
    const parent = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-parent",
        lineageId: "lineage-parent",
        instructions: "parent instructions",
        cache: { key: "stable-key", generation: "generation-1" },
      }),
      [
        { kind: "user_message", messageId: "u1", text: "first" },
        {
          kind: "assistant_message",
          responseId: "r1",
          text: "first answer",
        },
      ],
    );
    const fork = forkProtocolContextCheckpoint(parent, {
      contextId: "context-child",
      lineageId: "lineage-child",
      cacheKey: "fork-key",
      cacheGeneration: "generation-2",
    });
    const child = appendProtocolContextEntries(fork, [
      { kind: "user_message", messageId: "u2", text: "follow up" },
    ]);
    const inherited = materializeProtocolContextEntries(child, (reference) =>
      reference.contextId === parent.contextId ? parent : undefined,
    );

    expect(parent.contextRevision).toBe(child.contextRevision);
    expect(parent.contextId).not.toBe(child.contextId);
    expect(fork.entries).toEqual([]);
    expect(fork.parent).toEqual({
      contextId: parent.contextId,
      lineageId: parent.lineageId,
      contextRevision: parent.contextRevision,
      entryCursor: parent.entries.length,
    });
    expect(child.cache).toEqual({
      key: "fork-key",
      generation: "generation-2",
    });
    expect(inherited.map((entry) => entry.kind)).toEqual([
      "user_message",
      "assistant_message",
      "user_message",
    ]);
    expect(parent.entries).toHaveLength(2);
    expect(parent.continuation).toBeUndefined();
  });

  test("forked session refs use fresh local identities, cache generation and no remote continuation", () => {
    const checkpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-source",
        lineageId: "lineage-source",
        instructions: "source instructions",
        cache: { key: "source-cache", generation: "generation-1" },
      }),
      [{ kind: "user_message", messageId: "u1", text: "parent" }],
      { responseId: "remote-response", continuationId: "remote-response" },
    );
    const sourceRef = {
      version: 1 as const,
      runtimeId: "runtime-source",
      sessionId: "session-source",
      provider: "provider-neutral",
      responseId: "remote-response",
      continuationId: "remote-response",
      cache: { key: "source-cache" },
      providerState: { lastResponse: { secret: "omitted" } },
      contextCheckpoint: checkpoint,
    };
    const child = forkProtocolSessionRef(sourceRef, checkpoint, {
      runtimeId: "runtime-child",
      sessionId: "session-child",
      contextId: "context-child",
      lineageId: "lineage-child",
      cacheKey: "fork-cache",
      cacheGeneration: "generation-2",
    });

    expect(child).toMatchObject({
      runtimeId: "runtime-child",
      sessionId: "session-child",
      cache: { key: "fork-cache" },
      contextCheckpoint: {
        contextId: "context-child",
        lineageId: "lineage-child",
        cache: { key: "fork-cache", generation: "generation-2" },
        parent: {
          contextId: "context-source",
          lineageId: "lineage-source",
          contextRevision: checkpoint.contextRevision,
          entryCursor: checkpoint.entries.length,
        },
      },
    });
    expect(child).not.toHaveProperty("responseId");
    expect(child).not.toHaveProperty("continuationId");
    expect(child).not.toHaveProperty("providerState");
  });

  test("materializes a parent-advanced checkpoint at the exact fork boundary", () => {
    const parent = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-parent-advanced",
        lineageId: "lineage-parent-advanced",
        instructions: "instructions",
      }),
      [{ kind: "user_message", messageId: "parent-1", text: "before fork" }],
    );
    const child = appendProtocolContextEntries(
      forkProtocolContextCheckpoint(parent, {
        contextId: "context-child-advanced",
        lineageId: "lineage-child-advanced",
        cacheKey: "child-cache",
        cacheGeneration: "generation-child",
      }),
      [{ kind: "user_message", messageId: "child-1", text: "child entry" }],
    );
    const parentAdvanced = appendProtocolContextEntries(parent, [
      { kind: "user_message", messageId: "parent-2", text: "after fork" },
    ]);

    const bounded = protocolContextCheckpointAtRevision(
      parentAdvanced,
      parent.contextRevision,
      parent.entries.length,
    );
    const materialized = materializeProtocolContextEntries(
      child,
      (reference) =>
        reference.contextId === parentAdvanced.contextId
          ? parentAdvanced
          : undefined,
    );

    expect(bounded.contextRevision).toBe(parent.contextRevision);
    expect(bounded.entries.map((entry) => entry.kind)).toEqual([
      "user_message",
    ]);
    expect(bounded.entries).toEqual(parent.entries);
    expect(bounded.revisionCursors).toEqual(parent.revisionCursors);
    expect(
      materialized.map((entry) =>
        entry.kind === "user_message" ? entry.text : entry.kind,
      ),
    ).toEqual(["before fork", "child entry"]);
  });

  test("nested fork materialization preserves each ancestor boundary", () => {
    const root = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-root",
        lineageId: "lineage-root",
        instructions: "instructions",
      }),
      [{ kind: "user_message", messageId: "root-1", text: "root" }],
    );
    const firstFork = appendProtocolContextEntries(
      forkProtocolContextCheckpoint(root, {
        contextId: "context-first",
        lineageId: "lineage-first",
        cacheKey: "first-cache",
        cacheGeneration: "generation-first",
      }),
      [{ kind: "user_message", messageId: "first-1", text: "first fork" }],
    );
    const secondFork = appendProtocolContextEntries(
      forkProtocolContextCheckpoint(firstFork, {
        contextId: "context-second",
        lineageId: "lineage-second",
        cacheKey: "second-cache",
        cacheGeneration: "generation-second",
      }),
      [{ kind: "user_message", messageId: "second-1", text: "second fork" }],
    );
    const firstAdvanced = appendProtocolContextEntries(firstFork, [
      { kind: "user_message", messageId: "first-2", text: "after nested fork" },
    ]);

    const materialized = materializeProtocolContextEntries(
      secondFork,
      (reference) => {
        if (reference.contextId === root.contextId) return root;
        if (reference.contextId === firstFork.contextId) return firstAdvanced;
        return undefined;
      },
    );

    expect(
      materialized.map((entry) =>
        entry.kind === "user_message" ? entry.text : entry.kind,
      ),
    ).toEqual(["root", "first fork", "second fork"]);
    expect(
      firstAdvanced.entries.map((entry) =>
        entry.kind === "user_message" ? entry.text : entry.kind,
      ),
    ).toEqual(["first fork", "after nested fork"]);
  });
});
