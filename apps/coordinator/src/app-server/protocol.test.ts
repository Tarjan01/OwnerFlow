import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "vitest";
import {
  normalizeActionRequest,
  normalizeThreadItem,
  providerTurnStartedAt,
} from "./protocol";
import { MessageAttachmentStore } from "../messaging/attachments";

let dataRoot: string | undefined;
let previousDataDir: string | undefined;

afterEach(async () => {
  if (previousDataDir === undefined) {
    delete process.env.OWNERFLOW_DATA_DIR;
  } else {
    process.env.OWNERFLOW_DATA_DIR = previousDataDir;
  }
  previousDataDir = undefined;
  if (dataRoot) {
    await rm(dataRoot, { recursive: true, force: true });
    dataRoot = undefined;
  }
});

describe("normalizeActionRequest", () => {
  test("preserves provider command approval decision variants", () => {
    const action = normalizeActionRequest({
      id: 7,
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: "worker-thread",
        turnId: "worker-turn",
        itemId: "command-item",
        startedAtMs: 1,
        command: "curl https://example.test",
        availableDecisions: [
          "accept",
          { acceptWithExecpolicyAmendment: { execpolicy_amendment: [] } },
          { applyNetworkPolicyAmendment: { network_policy_amendment: {} } },
          "decline",
          "unknown",
          { unsupported: true },
        ],
      },
    });

    expect(action).toMatchObject({
      id: "7",
      availableDecisions: [
        "accept",
        "acceptWithExecpolicyAmendment",
        "applyNetworkPolicyAmendment",
        "decline",
      ],
    });
  });

  test("keeps an explicitly empty provider decision list empty", () => {
    const action = normalizeActionRequest({
      id: "empty",
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: "worker-thread",
        turnId: "worker-turn",
        itemId: "command-item",
        startedAtMs: 1,
        availableDecisions: [],
      },
    });

    expect(action).toMatchObject({ availableDecisions: [] });
  });
});

test("normalizes image view records to a path-only activity", () => {
  expect(
    normalizeThreadItem(
      { id: "image-1", type: "imageView", path: "/tmp/image.png" },
      "Worker",
      () => new Date("2026-01-01T00:00:00.000Z"),
    ),
  ).toMatchObject({
    id: "image-1",
    kind: "activity",
    activityType: "other",
    title: "Viewed Image",
    body: "/tmp/image.png",
  });
});

const now = () => new Date("2026-11-10T00:00:00.000Z");

test("converts provider turn start seconds to the trusted ISO timestamp", () => {
  expect(providerTurnStartedAt({ startedAt: 1_797_337_800 })).toBe(
    "2026-12-15T12:30:00.000Z",
  );
  expect(providerTurnStartedAt({ startedAt: null })).toBeUndefined();
});

describe("app-server protocol timeline normalization", () => {
  test("restores stored localImage paths as image markers and references", async () => {
    dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-history-images-"));
    previousDataDir = process.env.OWNERFLOW_DATA_DIR;
    process.env.OWNERFLOW_DATA_DIR = dataRoot;
    const store = new MessageAttachmentStore(dataRoot);
    await store.saveDraft(
      "conversation-a",
      "history-image-a",
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const stored = await store.promote("conversation-a", "history-image-a");

    const item = normalizeThreadItem(
      {
        id: "user-message-image",
        type: "userMessage",
        content: [
          { type: "text", text: "Before: [Image #7] after" },
          { type: "localImage", path: stored.path },
        ],
      },
      "Owner",
      now,
    );
    expect(item).toMatchObject({
      kind: "message",
      body: "Before: [Image #7] after",
      inlineImages: [
        {
          id: "history-image-a",
          placeholder: "[Image #7]",
          start: 8,
          end: 18,
        },
      ],
    });

    const missingMarker = normalizeThreadItem(
      {
        id: "user-message-image-no-marker",
        type: "userMessage",
        content: [
          { type: "text", text: "Before " },
          { type: "localImage", path: stored.path },
        ],
      },
      "Owner",
      now,
    );
    expect(missingMarker).toMatchObject({
      body: "Before [Image #1]",
      inlineImages: [
        {
          id: "history-image-a",
          placeholder: "[Image #1]",
          start: 7,
          end: 17,
        },
      ],
    });

    const externalImage = normalizeThreadItem(
      {
        id: "user-message-external-image",
        type: "userMessage",
        content: [
          { type: "text", text: "External image" },
          { type: "localImage", path: "/tmp/unrelated/image.png" },
        ],
      },
      "Owner",
      now,
    );
    expect(externalImage).toMatchObject({
      body: "External image",
    });
    expect(externalImage).not.toHaveProperty("inlineImages");
  });

  test("restores a missing command from protocol commandActions", () => {
    const item = normalizeThreadItem(
      {
        id: "command-actions-only",
        type: "commandExecution",
        cwd: "/work/project",
        commandActions: [
          { type: "search", command: "rg pattern src" },
          { type: "read", command: "sed -n '1,20p' src/file.ts" },
        ],
        aggregatedOutput: "matches",
      },
      "Owner",
      now,
    );

    expect(item).toMatchObject({
      kind: "activity",
      activityType: "command",
      body: "rg pattern src\nsed -n '1,20p' src/file.ts",
      detail: "matches",
      cwd: "/work/project",
    });
  });

  test("preserves the protocol command when commandActions are also present", () => {
    const item = normalizeThreadItem(
      {
        id: "command-and-actions",
        type: "commandExecution",
        command: "/usr/bin/bash -lc 'rg pattern src && sed -n 1p file'",
        commandActions: [{ type: "search", command: "rg pattern src" }],
      },
      "Owner",
      now,
    );

    expect(item).toMatchObject({
      kind: "activity",
      activityType: "command",
      body: "/usr/bin/bash -lc 'rg pattern src && sed -n 1p file'",
    });
  });

  test("normalizes agentMessage async questions with stable Codex question IDs", () => {
    const item = normalizeThreadItem(
      {
        id: "agent-message-async",
        type: "agentMessage",
        text: "Choose a direction",
        questions: [
          { title: "Pick one", options: ["A", "B"] },
          { title: "Add detail", options: null },
        ],
      },
      "Owner",
      now,
    );

    expect(item).toMatchObject({
      id: "agent-message-async",
      kind: "message",
      asyncQuestions: [
        {
          id: '["request_user_input_async","agent-message-async",0]',
          title: "Pick one",
          options: ["A", "B"],
        },
        {
          id: '["request_user_input_async","agent-message-async",1]',
          title: "Add detail",
          options: null,
        },
      ],
    });
  });

  test("preserves arbitrary nested MCP request fields when an item has no result", () => {
    const item = normalizeThreadItem(
      {
        id: "mcp-request",
        type: "mcpToolCall",
        server: "ownerflow_memory",
        tool: "memory_update",
        arguments: {
          path: "FlowMemory/decision.md",
          expectedMarkdown: "old\n",
          markdown: "new\n",
          arbitrary: {
            nested: ["value", { enabled: true, count: 3 }],
          },
        },
        status: "queued",
      },
      "Owner",
      now,
    );

    expect(item).toMatchObject({
      id: "mcp-request",
      kind: "activity",
      activityType: "mcpTool",
      body: "ownerflow_memory/memory_update - FlowMemory/decision.md",
      status: "queued",
    });
    expect(item?.kind === "activity" ? item.detail : undefined).toContain(
      '"phase": "request"',
    );
    expect(item?.kind === "activity" ? item.detail : undefined).toContain(
      '"expectedMarkdown": "old\\n"',
    );
    const detail = JSON.parse(
      item?.kind === "activity" ? (item.detail ?? "{}") : "{}",
    ) as { request?: { arbitrary?: unknown } };
    expect(detail.request?.arbitrary).toEqual({
      nested: ["value", { enabled: true, count: 3 }],
    });
  });

  test("preserves arbitrary nested MCP result fields and redacts object errors", () => {
    const item = normalizeThreadItem(
      {
        id: "mcp-result",
        type: "mcpToolCall",
        server: "ownerflow_memory",
        tool: "memory_update",
        arguments: { path: "FlowMemory/decision.md" },
        result: {
          status: "conflict",
          operation: "update",
          currentMarkdown: "external\n",
          arbitrary: {
            nested: { accepted: false, reasons: ["conflict", "stale"] },
          },
          content: [{ type: "text", text: "result details" }],
          structuredContent: {
            status: "conflict",
            operation: "update",
            arbitraryStructured: { id: 7 },
          },
        },
        error: { message: "provider rejected the update" },
      },
      "Owner",
      now,
    );

    expect(item).toMatchObject({
      kind: "activity",
      activityType: "mcpTool",
      status: "conflict",
    });
    const detail = item?.kind === "activity" ? item.detail : undefined;
    expect(detail).toContain('"phase": "result"');
    expect(detail).toContain('"currentMarkdown": "external\\n"');
    expect(detail).toContain("provider rejected the update");
    const parsed = JSON.parse(detail ?? "{}") as {
      result?: {
        arbitrary?: unknown;
        structuredContent?: { arbitraryStructured?: unknown };
      };
    };
    expect(parsed.result?.arbitrary).toEqual({
      nested: { accepted: false, reasons: ["conflict", "stale"] },
    });
    expect(parsed.result?.structuredContent?.arbitraryStructured).toEqual({
      id: 7,
    });
  });

  test("keeps request and result payloads together for a cross-phase update", () => {
    const item = normalizeThreadItem(
      {
        id: "mcp-cross-phase",
        type: "mcpToolCall",
        server: "custom",
        tool: "nested_tool",
        arguments: { requestOnly: { branch: ["a", "b"] } },
        result: { resultOnly: { ok: true, value: 42 } },
      },
      "Owner",
      now,
    );

    const detail = JSON.parse(
      item?.kind === "activity" ? (item.detail ?? "{}") : "{}",
    ) as { request?: unknown; result?: unknown };
    expect(detail.request).toEqual({ requestOnly: { branch: ["a", "b"] } });
    expect(detail.result).toEqual({ resultOnly: { ok: true, value: 42 } });
  });

  test("treats a null progress result as an in-progress request", () => {
    const item = normalizeThreadItem(
      {
        id: "mcp-progress-null-result",
        type: "mcpToolCall",
        server: "custom",
        tool: "nested_tool",
        arguments: { nested: { request: true } },
        status: "inProgress",
        result: null,
      },
      "Owner",
      now,
    );
    const detail = JSON.parse(
      item?.kind === "activity" ? (item.detail ?? "{}") : "{}",
    ) as { phase?: string; result?: unknown };
    expect(detail.phase).toBe("request");
    expect(detail.result).toBeUndefined();
  });

  test("preserves provider message timestamps without substituting hydration time", () => {
    const providerTime = "2026-11-08T12:34:00.000Z";
    const item = normalizeThreadItem(
      {
        id: "historical-owner-message",
        type: "agentMessage",
        text: "Historical reply",
        timestamp: providerTime,
      },
      "Owner",
      now,
    );

    expect(item).toMatchObject({
      id: "historical-owner-message",
      createdAt: now().toISOString(),
      timestamp: providerTime,
    });
  });

  test("uses live receipt time for incoming replies and not user enqueue echoes", () => {
    const receivedAt = "2026-11-10T00:01:00.000Z";
    const reply = normalizeThreadItem(
      {
        id: "live-owner-message",
        type: "agentMessage",
        text: "Live reply",
      },
      "Owner",
      now,
      receivedAt,
    );
    const userMessage = normalizeThreadItem(
      {
        id: "live-user-message",
        type: "userMessage",
        content: [{ text: "Queued question" }],
      },
      "Owner",
      now,
      receivedAt,
    );

    expect(reply).toMatchObject({ timestamp: receivedAt });
    expect(userMessage).not.toHaveProperty("timestamp");
  });
});
