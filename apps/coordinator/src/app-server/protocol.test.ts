import { describe, expect, test } from "vitest";
import { normalizeThreadItem } from "./protocol";

const now = () => new Date("2026-11-10T00:00:00.000Z");

describe("app-server protocol timeline normalization", () => {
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
});
