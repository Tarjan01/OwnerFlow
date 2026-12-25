import { execFileSync } from "node:child_process";
import { MCP_TOOL_SCHEMAS } from "@ownerflow/shared";
import { expect, test } from "vitest";
import { allowedMcpToolNamesForKind, McpServerSession } from "./mcpServer";
import { readMcpToolDescriptions } from "./promptRegistry";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("Worker create MCP schema caps the soft limit at one million", () => {
  expect(
    MCP_TOOL_SCHEMAS.create_worker.properties.modelAutoCompactTokenLimit,
  ).toEqual({
    type: "number",
    minimum: 1,
    maximum: 1_000_000,
    multipleOf: 1,
  });
});

test("routes memory_commit without arguments or delete elicitation", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "owner-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return response({
        status: "succeeded",
        operation: "commit",
        commitHash: "abc123",
        message: "Project Memory changes committed to main as abc123",
      });
    },
  });

  await session.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  );
  const tools =
    (
      writes[0]?.result as
        { tools?: Array<Record<string, unknown>> } | undefined
    )?.tools ?? [];
  const commitTool = tools.find((tool) => tool.name === "memory_commit");
  expect(commitTool?.inputSchema).toEqual({
    type: "object",
    properties: {},
    additionalProperties: false,
  });
  expect(commitTool?.annotations).toMatchObject({
    readOnlyHint: false,
    idempotentHint: true,
  });

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "memory_commit", arguments: {} },
    }),
  );

  expect(requests).toEqual([{ operation: "commit", stage: "execute" }]);
  expect(writes.at(-1)).toMatchObject({
    id: 2,
    result: {
      isError: false,
      structuredContent: { operation: "commit", commitHash: "abc123" },
    },
  });
  expect(
    writes.some((message) => message.method === "elicitation/create"),
  ).toBe(false);
});

test("registers Owner To-do tools and returns compact mutation results", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "owner-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(request);
      return response({
        status: "succeeded",
        operation: "todo_create",
        id: 7,
      });
    },
  });

  await session.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  );
  const tools =
    (
      writes[0]?.result as
        { tools?: Array<Record<string, unknown>> } | undefined
    )?.tools ?? [];
  expect(tools.map((tool) => tool.name)).toEqual(
    expect.arrayContaining(["todo", "message_queue"]),
  );
  expect(tools.map((tool) => tool.name)).not.toEqual(
    expect.arrayContaining([
      "todo_create",
      "todo_list",
      "todo_read",
      "todo_update",
      "todo_delete",
    ]),
  );
  const queueTool = tools.find((tool) => tool.name === "message_queue");
  expect(queueTool?.inputSchema).toMatchObject({
    properties: {
      mode: { type: "string", enum: ["summary", "read"] },
      sender: { type: "string" },
    },
    required: ["mode"],
  });
  expect(queueTool?.annotations).toMatchObject({ readOnlyHint: true });
  const todoTool = tools.find((tool) => tool.name === "todo");
  expect(todoTool?.inputSchema).toMatchObject({
    properties: {
      mode: {
        type: "string",
        enum: ["create", "list", "read", "update", "delete"],
      },
      title: { type: "string" },
      workers: { type: "array", items: { type: "string" } },
      docs: { type: "array", items: { type: "string" } },
      includeCompleted: { type: "boolean", default: false },
      id: {
        type: "number",
        minimum: 1,
        maximum: 2147483647,
        multipleOf: 1,
      },
      status: {
        type: "string",
        enum: ["pending", "in_progress", "completed"],
        default: "pending",
      },
    },
    required: ["mode"],
  });
  expect(todoTool?.annotations).toMatchObject({
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
  });

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "todo",
        arguments: {
          mode: "create",
          title: "Review",
          status: "in_progress",
          workers: ["Review Worker"],
          docs: ["owner://review.md"],
        },
      },
    }),
  );

  expect(requests).toEqual([
    {
      operation: "todo",
      stage: "execute",
      mode: "create",
      title: "Review",
      status: "in_progress",
      workers: ["Review Worker"],
      docs: ["owner://review.md"],
    },
  ]);
  expect(writes.at(-1)).toMatchObject({
    id: 2,
    result: {
      content: [
        {
          type: "text",
          text: '{"status":"succeeded","operation":"todo_create","id":7}',
        },
      ],
      structuredContent: {
        status: "succeeded",
        operation: "todo_create",
        id: 7,
      },
      isError: false,
    },
  });
});

test("validates Owner To-do mode fields and keeps delete non-eliciting", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "owner-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return response({
        status: "succeeded",
        operation: "todo_delete",
        id: 3,
      });
    },
  });
  const call = (id: number, arguments_: Record<string, unknown>) =>
    session.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "todo", arguments: arguments_ },
      }),
    );

  await call(1, {});
  expect(writes.at(-1)).toMatchObject({
    id: 1,
    error: { message: "todo requires a string mode argument" },
  });
  await call(2, { mode: "create" });
  expect(writes.at(-1)).toMatchObject({
    id: 2,
    error: { message: "todo create requires title" },
  });
  await call(3, { mode: "read" });
  expect(writes.at(-1)).toMatchObject({
    id: 3,
    error: { message: "todo read requires id" },
  });
  await call(4, { mode: "create", id: 3 });
  expect(writes.at(-1)).toMatchObject({
    id: 4,
    error: { message: "todo create does not accept id" },
  });
  await call(5, { mode: "update", id: 3 });
  expect(writes.at(-1)).toMatchObject({
    id: 5,
    error: {
      message:
        "todo update requires at least one of title, status, workers, or docs",
    },
  });
  await call(6, { mode: "read", id: 2147483647 });
  await call(7, { mode: "read", id: 2147483648 });
  expect(writes.at(-1)).toMatchObject({
    id: 7,
    error: { message: "todo argument id must be at most 2147483647" },
  });
  await call(8, { mode: "delete", id: 3 });
  await call(9, { mode: "create", title: "Invalid status", status: "blocked" });
  expect(writes.at(-1)).toMatchObject({
    id: 9,
    error: {
      message:
        "todo argument status must be one of: pending, in_progress, completed",
    },
  });

  expect(requests).toEqual([
    {
      operation: "todo",
      stage: "execute",
      mode: "read",
      id: 2147483647,
    },
    {
      operation: "todo",
      stage: "execute",
      mode: "delete",
      id: 3,
    },
  ]);
  expect(writes.find((message) => message.id === 8)).toMatchObject({
    id: 8,
    result: {
      structuredContent: {
        status: "succeeded",
        operation: "todo_delete",
        id: 3,
      },
    },
  });
  expect(
    writes.some((message) => message.method === "elicitation/create"),
  ).toBe(false);
});

test("publishes the unified document schema and forwards bounded reads", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const readResult = {
    status: "succeeded",
    operation: "document",
    mode: "read",
    path: "FlowMemory/note.md",
    content: "line 2\n",
    startLine: 2,
    lineCount: 1,
    totalLines: 205,
    totalBytes: 900,
    nextStartLine: 3,
    truncated: true,
  };
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return response(readResult);
    },
  });

  await session.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  );
  const tools =
    (
      writes[0]?.result as {
        tools?: Array<{
          name: string;
          inputSchema: { properties: Record<string, Record<string, unknown>> };
        }>;
      }
    ).tools ?? [];
  const documentTool = tools.find((tool) => tool.name === "document");
  expect(documentTool?.inputSchema.properties).toMatchObject({
    mode: {
      type: "string",
      enum: ["read", "modify", "delete", "search", "grep", "sed", "pipeline"],
    },
    startLine: { type: "number", minimum: 1, multipleOf: 1 },
    lineCount: {
      type: "number",
      minimum: 1,
      multipleOf: 1,
    },
    full: { type: "boolean" },
    lineNumbers: { type: "boolean" },
    stages: { type: "array", minItems: 2 },
  });
  expect(tools.map((tool) => tool.name)).toContain("document_create");
  expect(tools.map((tool) => tool.name)).not.toContain("memory_read");

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "document",
        arguments: {
          mode: "read",
          path: "FlowMemory/note.md",
          startLine: 2,
          lineCount: 1,
          lineNumbers: true,
        },
      },
    }),
  );
  expect(requests[0]).toEqual({
    operation: "document",
    stage: "execute",
    mode: "read",
    path: "FlowMemory/note.md",
    startLine: 2,
    lineCount: 1,
    lineNumbers: true,
  });
  expect(writes.at(-1)).toMatchObject({
    id: 2,
    result: {
      content: [{ type: "text", text: "line 2\n" }],
      structuredContent: readResult,
    },
  });

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "document",
        arguments: { mode: "read", path: "FlowMemory/note.md", full: true },
      },
    }),
  );
  expect(requests[1]).toEqual({
    operation: "document",
    stage: "execute",
    mode: "read",
    path: "FlowMemory/note.md",
    full: true,
  });

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "document",
        arguments: {
          mode: "read",
          path: "FlowMemory/note.md",
          startLine: 1,
          lineCount: 101,
        },
      },
    }),
  );
  expect(writes.at(-1)).toMatchObject({
    id: 4,
    error: { message: "document read lineCount must be at most 100" },
  });

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "document",
        arguments: {
          mode: "grep",
          path: "FlowMemory/note.md",
          pattern: "line",
          lineNumbers: true,
        },
      },
    }),
  );
  expect(writes.at(-1)).toMatchObject({
    id: 5,
    error: { message: "document grep does not accept lineNumbers" },
  });
  expect(requests).toHaveLength(2);
});

test("publishes role-specific document descriptions and schemas without changing calls", async () => {
  const ownerRequests: Array<Record<string, unknown>> = [];
  const workerRequests: Array<Record<string, unknown>> = [];
  const ownerWrites: Array<Record<string, unknown>> = [];
  const workerWrites: Array<Record<string, unknown>> = [];
  const createSession = (
    kind: "owner" | "worker",
    requests: Array<Record<string, unknown>>,
    writes: Array<Record<string, unknown>>,
  ) =>
    new McpServerSession({
      endpoint: "http://127.0.0.1/internal",
      token: kind + "-token",
      kind,
      allowedToolNames: ["document"],
      write: (message) => writes.push(message),
      fetchImpl: async (_input, init) => {
        requests.push(
          JSON.parse(String(init?.body)) as Record<string, unknown>,
        );
        return response({
          status: "succeeded",
          operation: "document",
          mode: "read",
          path: "FlowMemory/note.md",
          content: "note\n",
          output: "match\n",
        });
      },
    });
  const owner = createSession("owner", ownerRequests, ownerWrites);
  const worker = createSession("worker", workerRequests, workerWrites);

  await owner.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  );
  await worker.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  );
  const readDocumentTool = (writes: Array<Record<string, unknown>>) => {
    const tools =
      (
        writes[0]?.result as {
          tools?: Array<{
            name: string;
            description: string;
            inputSchema: unknown;
          }>;
        }
      ).tools ?? [];
    expect(tools.filter((tool) => tool.name === "document")).toHaveLength(1);
    return tools.find((tool) => tool.name === "document");
  };
  const ownerDocument = readDocumentTool(ownerWrites)!;
  const workerDocument = readDocumentTool(workerWrites)!;
  expect(ownerDocument.description).toBe(readMcpToolDescriptions().document);
  expect(ownerDocument.inputSchema).toEqual(MCP_TOOL_SCHEMAS.document);
  expect(workerDocument.description).toContain("`read`");
  expect(workerDocument.description).toContain("memory://");
  expect(workerDocument.description).toContain("`grep`");
  expect(workerDocument.description).not.toContain("`modify`");
  expect(workerDocument.description).not.toContain("`delete`");
  expect(workerDocument.description).not.toContain("`sed`");
  expect(workerDocument.description).not.toContain("`pipeline`");
  expect(workerDocument.inputSchema).not.toBe(ownerDocument.inputSchema);
  expect(workerDocument.inputSchema).toEqual(ownerDocument.inputSchema);

  const call = async (
    session: McpServerSession,
    id: number,
    mode: string,
    fields: Record<string, unknown>,
  ) =>
    session.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "document", arguments: { mode, ...fields } },
      }),
    );
  await call(worker, 3, "read", { path: "memory://note.md" });
  await call(worker, 4, "grep", {
    path: "memory://note.md",
    pattern: "match",
  });
  await call(worker, 5, "modify", {
    path: "owner://note.md",
    startLine: 1,
    confirmPrefix: "start",
    endLine: 1,
    endSuffix: "finish",
    content: "updated",
  });
  await call(owner, 6, "modify", {
    path: "owner://note.md",
    startLine: 1,
    confirmPrefix: "start",
    endLine: 1,
    endSuffix: "finish",
    content: "updated",
  });
  expect(workerRequests).toEqual([
    {
      operation: "document",
      stage: "execute",
      mode: "read",
      path: "memory://note.md",
    },
    {
      operation: "document",
      stage: "execute",
      mode: "grep",
      path: "memory://note.md",
      pattern: "match",
    },
    {
      operation: "document",
      stage: "execute",
      mode: "modify",
      path: "owner://note.md",
      startLine: 1,
      confirmPrefix: "start",
      endLine: 1,
      endSuffix: "finish",
      content: "updated",
    },
  ]);
  expect(ownerRequests).toEqual([
    {
      operation: "document",
      stage: "execute",
      mode: "modify",
      path: "owner://note.md",
      startLine: 1,
      confirmPrefix: "start",
      endLine: 1,
      endSuffix: "finish",
      content: "updated",
    },
  ]);
});

test("forwards document mutation, search, native tools, pipeline, and create", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "owner-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(request);
      return response({
        status: "succeeded",
        operation: request.operation,
        mode: request.mode,
        path: request.path,
        output:
          request.mode === "grep" ||
          request.mode === "sed" ||
          request.mode === "pipeline"
            ? "raw output\n"
            : undefined,
        matches:
          request.mode === "search"
            ? [
                {
                  path: "owner://notes.md",
                  lineNumber: 2,
                  snippet: "owner line",
                },
              ]
            : undefined,
      });
    },
  });

  await session.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  );
  const tools =
    (writes[0]?.result as { tools?: Array<Record<string, unknown>> }).tools ??
    [];
  const names = tools.map((tool) => tool.name);
  expect(names).toEqual(
    expect.arrayContaining([
      "document",
      "document_create",
      "memory_list",
      "memory_commit",
    ]),
  );
  const docCreate = tools.find((tool) => tool.name === "document_create");
  expect(
    (docCreate?.inputSchema as { required?: string[] } | undefined)?.required,
  ).toEqual(["path", "content"]);
  expect(allowedMcpToolNamesForKind("worker")).toContain("document");
  expect(allowedMcpToolNamesForKind("worker")).not.toContain("document_create");

  const call = async (
    id: number,
    name: string,
    args: Record<string, unknown>,
  ) => {
    await session.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    );
  };
  await call(2, "document", {
    mode: "modify",
    path: "owner://notes.md",
    startLine: 2,
    confirmPrefix: "start",
    endLine: 3,
    endSuffix: "finish",
    content: "replacement",
  });
  expect(requests[0]).toEqual({
    operation: "document",
    stage: "execute",
    mode: "modify",
    path: "owner://notes.md",
    startLine: 2,
    confirmPrefix: "start",
    endLine: 3,
    endSuffix: "finish",
    content: "replacement",
  });
  expect(writes.at(-1)).toMatchObject({
    id: 2,
    result: {
      structuredContent: { operation: "document", mode: "modify" },
    },
  });

  await call(3, "document", { mode: "search", keyword: "literal" });
  await call(4, "document", {
    mode: "grep",
    path: "FlowMemory/a.md",
    pattern: "needle",
  });
  await call(5, "document", {
    mode: "sed",
    path: "owner://notes.md",
    script: "s/a/b/",
  });
  await call(6, "document", {
    mode: "pipeline",
    path: "FlowMemory/a.md",
    stages: [
      { tool: "sed", script: "s/a/b/" },
      { tool: "grep", pattern: "b" },
    ],
  });
  await call(7, "document_create", { path: "owner://new.md", content: "new" });
  expect(requests.slice(1)).toEqual([
    {
      operation: "document",
      stage: "execute",
      mode: "search",
      keyword: "literal",
    },
    {
      operation: "document",
      stage: "execute",
      mode: "grep",
      path: "FlowMemory/a.md",
      pattern: "needle",
    },
    {
      operation: "document",
      stage: "execute",
      mode: "sed",
      path: "owner://notes.md",
      script: "s/a/b/",
    },
    {
      operation: "document",
      stage: "execute",
      mode: "pipeline",
      path: "FlowMemory/a.md",
      stages: [
        { tool: "sed", script: "s/a/b/" },
        { tool: "grep", pattern: "b" },
      ],
    },
    {
      operation: "document_create",
      stage: "execute",
      path: "owner://new.md",
      content: "new",
    },
  ]);
});

test("scopes create and close operation IDs per MCP session without exposing them in tool input or output", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const options = {
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message: Record<string, unknown>) => writes.push(message),
    fetchImpl: async (_input: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return response({ accepted: true, worker: { name: "Alice" } });
    },
  };
  const first = new McpServerSession(options);
  const second = new McpServerSession(options);
  const create = JSON.stringify({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: {
      name: "create_worker",
      arguments: {
        preset: "Review Worker",
        task: "Review",
        message: "Start review",
      },
    },
  });
  await first.handleLine(create);
  await first.handleLine(create);
  await second.handleLine(create);
  expect(requests[0]?.requestId).toMatch(/^[0-9a-f-]{36}:6$/);
  expect(requests[0]?.requestId).toBe(requests[1]?.requestId);
  expect(requests[2]?.requestId).not.toBe(requests[0]?.requestId);
  const close = JSON.stringify({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "worker_close", arguments: { name: "Alice" } },
  });
  await first.handleLine(close);
  await second.handleLine(close);
  expect(requests[3]?.requestId).not.toBe(requests[4]?.requestId);
  for (let index = 0; index < requests.length; index += 1) {
    expect(writes[index]?.id).toBe(index < 3 ? 6 : 7);
    expect(JSON.stringify(writes[index])).not.toContain(
      String(requests[index]?.requestId),
    );
  }
  await first.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/list" }),
  );
  const tools = (
    writes.at(-1)?.result as {
      tools: Array<{
        name: string;
        inputSchema: { properties: Record<string, unknown> };
      }>;
    }
  ).tools;
  for (const tool of tools.filter(
    (entry) => entry.name === "create_worker" || entry.name === "worker_close",
  )) {
    expect(tool.inputSchema.properties).not.toHaveProperty("requestId");
    expect(tool.inputSchema.properties).not.toHaveProperty("sessionId");
  }
});

test("implements MCP initialize, tools/list, and read tool framing", async () => {
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toMatchObject({
        operation: "document",
        mode: "read",
        stage: "execute",
        path: "AGENTS.md",
      });
      return response({
        status: "succeeded",
        operation: "document",
        mode: "read",
        path: "AGENTS.md",
        message: "Project Memory document read",
        content: "# Guidance\n",
      });
    },
  });

  await session.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  );
  expect(writes[0]).toMatchObject({
    id: 1,
    result: {
      capabilities: { tools: {} },
      serverInfo: { name: "owner" },
    },
  });
  expect(
    (writes[0]?.result as Record<string, unknown> | undefined)?.capabilities,
  ).toEqual({ tools: {} });
  await session.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  );
  expect(writes[1]).toMatchObject({ id: 2 });
  expect(
    ((writes[1]?.result as Record<string, unknown> | undefined)?.tools ??
      []) as Array<unknown>,
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "document" }),
      expect.objectContaining({ name: "document_create" }),
      expect.objectContaining({ name: "create_worker" }),
      expect.objectContaining({ name: "worker_list" }),
      expect.objectContaining({ name: "worker_preset_list" }),
    ]),
  );
  const tools =
    (writes[1]?.result as { tools?: Array<Record<string, unknown>> }).tools ??
    [];
  expect(tools.map((tool) => tool.name)).toContain("artifact_list");
  expect(tools.map((tool) => tool.name)).not.toContain("artifact_read");
  const createWorkerTool = tools.find((tool) => tool.name === "create_worker");
  expect(
    (
      createWorkerTool?.inputSchema as {
        properties?: {
          preset?: { type?: string; enum?: Array<string> };
          workspaceAccess?: { type?: string; enum?: Array<string> };
        };
      }
    )?.properties?.preset,
  ).toEqual({ type: "string" });
  expect(
    (
      createWorkerTool?.inputSchema as {
        properties?: {
          workspaceAccess?: { type?: string; enum?: Array<string> };
          modelContextWindow?: {
            type?: string;
            minimum?: number;
            multipleOf?: number;
          };
          modelAutoCompactTokenLimit?: {
            type?: string;
            minimum?: number;
            maximum?: number;
            multipleOf?: number;
          };
        };
      }
    )?.properties?.workspaceAccess,
  ).toEqual({
    type: "string",
    enum: ["read-only", "workspace-write"],
  });
  expect(
    (
      createWorkerTool?.inputSchema as {
        properties?: Record<string, unknown>;
      }
    )?.properties?.modelContextWindow,
  ).toEqual({ type: "number", minimum: 1, multipleOf: 1 });
  expect(
    (
      createWorkerTool?.inputSchema as {
        properties?: Record<string, unknown>;
      }
    )?.properties?.modelAutoCompactTokenLimit,
  ).toEqual({ type: "number", minimum: 1, maximum: 1_000_000, multipleOf: 1 });
  const workerReadTool = tools.find((tool) => tool.name === "worker_read");
  const workerListTool = tools.find((tool) => tool.name === "worker_list");
  expect(workerListTool?.description).toContain("latestMessage");
  expect(workerListTool?.description).toContain("100 Unicode code points");
  expect(workerReadTool?.description).toContain("latest five turns");
  expect(workerReadTool?.description).toContain("truncate");
  expect(workerReadTool?.description).toContain('mode: "detail"');
  expect(workerReadTool?.annotations).toMatchObject({
    readOnlyHint: false,
    idempotentHint: false,
  });
  expect(workerReadTool?.inputSchema).toEqual({
    type: "object",
    properties: {
      name: { type: "string" },
      mode: {
        type: "string",
        enum: ["summary", "detail"],
        description:
          'Optional. Omit for a latest-turn summary; use "detail" for recent messages.',
      },
      limit: {
        type: "number",
        description: "Detail mode only. Defaults to 5 turns and caps at 20.",
      },
      truncate: {
        type: "number",
        description:
          "Detail mode only. Defaults to 100 Unicode code points for earlier messages.",
      },
    },
    required: ["name"],
    additionalProperties: false,
  });
  const workerSendTool = tools.find((tool) => tool.name === "worker_send");
  expect(workerSendTool?.description).toContain("FIFO");
  expect(workerSendTool?.description).toContain("active Worker turn");
  expect(workerSendTool?.description).toContain("Worker is idle");
  expect(workerSendTool?.description).toContain('dispatchMode: "steer"');
  expect(
    (
      workerSendTool?.inputSchema as {
        properties?: Record<string, { description?: string }>;
      }
    )?.properties?.dispatchMode?.description,
  ).toContain("queue for an idle Worker");
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "document",
        arguments: { mode: "read", path: "AGENTS.md" },
      },
    }),
  );
  expect(writes[2]).toMatchObject({
    id: 3,
    result: {
      isError: false,
      content: [{ type: "text", text: "# Guidance\n" }],
      structuredContent: {
        status: "succeeded",
        operation: "document",
        mode: "read",
        content: "# Guidance\n",
      },
    },
  });
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "document",
        arguments: {
          mode: "read",
          path: "AGENTS.md",
          ownerId: "model-supplied",
        },
      },
    }),
  );
  expect(writes[3]).toMatchObject({
    id: 4,
    error: { message: "Unknown document argument: ownerId" },
  });
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "worker_read",
        arguments: { workerId: "worker-1" },
      },
    }),
  );
  expect(writes[4]).toMatchObject({
    id: 5,
    error: { message: "Unknown worker_read argument: workerId" },
  });
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "worker_send",
        arguments: {
          name: "Alice",
          message: "Reject invalid dispatch mode",
          dispatchMode: "immediate",
        },
      },
    }),
  );
  expect(writes[5]).toMatchObject({
    id: 6,
    error: {
      message: "worker_send argument dispatchMode must be one of: queue, steer",
    },
  });
});

test("returns Artifact reads through the document URI result", async () => {
  const writes: Array<Record<string, unknown>> = [];
  const requests: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return response({
        status: "succeeded",
        operation: "document",
        mode: "read",
        path: "artifact://Alice/report",
        content: "# Report\n",
        totalBytes: 9,
      });
    },
  });

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "document",
        arguments: { mode: "read", path: "artifact://Alice/report" },
      },
    }),
  );

  expect(requests).toEqual([
    {
      operation: "document",
      mode: "read",
      path: "artifact://Alice/report",
      stage: "execute",
    },
  ]);
  expect(writes[0]).toMatchObject({
    id: 1,
    result: {
      isError: false,
      content: [{ type: "text", text: "# Report\n" }],
      structuredContent: {
        path: "artifact://Alice/report",
        content: "# Report\n",
        totalBytes: 9,
      },
    },
  });
});

test("Owner tool catalog keeps artifact_list and removes artifact_read", async () => {
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => writes.push(message),
  });

  await session.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  );

  const tools =
    (writes[0]?.result as { tools?: Array<{ name: string }> }).tools ?? [];
  const names = tools.map((tool) => tool.name);
  expect(names).toContain("artifact_list");
  expect(names).not.toContain("artifact_read");
});

test("forwards Worker tool arguments and the MCP request id", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      return response({ accepted: true, operation: body.operation });
    },
  });

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "create_worker",
        arguments: {
          preset: "Research Worker",
          model: "inherit-owner",
          effort: "inherit-owner",
          modelContextWindow: 64000,
          modelAutoCompactTokenLimit: 56000,
          system_prompt: "Inspect current API behavior.",
          task: "Inspect the API",
          message: "Inspect current API behavior.",
        },
      },
    }),
  );
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "worker_list", arguments: {} },
    }),
  );
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: {
        name: "worker_read",
        arguments: { name: "Alice", mode: "detail", limit: 3, truncate: 120 },
      },
    }),
  );
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: {
        name: "worker_send",
        arguments: { name: "Alice", message: "Continue the inspection" },
      },
    }),
  );
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 15,
      method: "tools/call",
      params: {
        name: "worker_interrupt",
        arguments: { name: "Alice" },
      },
    }),
  );
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: {
        name: "worker_preset_list",
        arguments: {},
      },
    }),
  );
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 17,
      method: "tools/call",
      params: {
        name: "artifact_list",
        arguments: { workerName: " Alice ", archived: true },
      },
    }),
  );
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 18,
      method: "tools/call",
      params: {
        name: "artifact_list",
        arguments: { workerName: " ", archived: false },
      },
    }),
  );

  expect(requests).toEqual([
    {
      operation: "create_worker",
      stage: "execute",
      preset: "Research Worker",
      model: "inherit-owner",
      effort: "inherit-owner",
      modelContextWindow: 64000,
      modelAutoCompactTokenLimit: 56000,
      systemPrompt: "Inspect current API behavior.",
      task: "Inspect the API",
      message: "Inspect current API behavior.",
      requestId: expect.stringMatching(/^[0-9a-f-]{36}:11$/),
    },
    { operation: "worker_list", stage: "execute" },
    {
      operation: "worker_read",
      stage: "execute",
      name: "Alice",
      mode: "detail",
      limit: 3,
      truncate: 120,
    },
    {
      operation: "worker_send",
      stage: "execute",
      name: "Alice",
      message: "Continue the inspection",
    },
    {
      operation: "worker_interrupt",
      stage: "execute",
      name: "Alice",
    },
    { operation: "worker_preset_list", stage: "execute" },
    {
      operation: "artifact_list",
      stage: "execute",
      workerName: " Alice ",
      archived: true,
    },
    {
      operation: "artifact_list",
      stage: "execute",
      workerName: " ",
      archived: false,
    },
  ]);
  expect(writes).toHaveLength(8);
  expect(writes.map((write) => write.id)).toEqual([
    11, 12, 13, 14, 15, 16, 17, 18,
  ]);
});

test("rejects invalid Worker context token arguments at the MCP boundary", async () => {
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => writes.push(message),
  });
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: {
        name: "create_worker",
        arguments: {
          preset: "Research Worker",
          task: "Inspect",
          message: "Inspect",
          modelContextWindow: 0,
        },
      },
    }),
  );
  expect(writes[0]).toMatchObject({
    id: 21,
    error: { message: expect.stringContaining("must be at least 1") },
  });
});

test("filters Owner-only tools from a Worker MCP session", async () => {
  const ownerWrites: Array<Record<string, unknown>> = [];
  const workerWrites: Array<Record<string, unknown>> = [];
  const owner = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "owner-token",
    write: (message) => ownerWrites.push(message),
  });
  const worker = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "worker-token",
    kind: "worker",
    allowedToolNames: [
      "memory_list",
      "document",
      "worker_notify_owner",
      "artifact_submit",
    ],
    write: (message) => workerWrites.push(message),
  });

  await owner.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  );
  await worker.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  );
  const ownerTools = (
    (ownerWrites[0]?.result as { tools?: Array<{ name: string }> } | undefined)
      ?.tools ?? []
  ).map((tool) => tool.name);
  const workerTools = (
    (workerWrites[0]?.result as { tools?: Array<{ name: string }> } | undefined)
      ?.tools ?? []
  ).map((tool) => tool.name);
  expect(ownerTools).not.toContain("sync_owner_to_source");
  expect(ownerTools).toContain("todo");
  expect(ownerTools).not.toContain("worker_preset_read");
  expect(ownerTools).toEqual(
    expect.arrayContaining([
      "memory_list",
      "document",
      "document_create",
      "memory_commit",
      "todo",
      "message_queue",
    ]),
  );
  expect(workerTools).not.toContain("todo");
  expect(ownerTools).not.toContain("worker_notify_owner");
  expect(workerTools).not.toContain("sync_owner_to_source");
  expect(workerTools).not.toContain("memory_commit");
  expect(workerTools).toContain("worker_notify_owner");
  expect(workerTools).toEqual([
    "memory_list",
    "document",
    "worker_notify_owner",
    "artifact_submit",
  ]);
});

test("frames worker_notify_owner with only its message", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "worker-token",
    kind: "worker",
    allowedToolNames: allowedMcpToolNamesForKind("worker"),
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return response({
        accepted: true,
      });
    },
  });

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "worker_notify_owner",
        arguments: { message: "Progress is ready" },
      },
    }),
  );

  expect(requests).toEqual([
    {
      operation: "worker_notify_owner",
      stage: "execute",
      message: "Progress is ready",
    },
  ]);
  expect(writes[0]).toMatchObject({
    id: 1,
    result: {
      isError: false,
      structuredContent: {
        accepted: true,
      },
    },
  });
});

test("temporary or unknown MCP kinds do not receive worker_notify_owner", () => {
  expect(allowedMcpToolNamesForKind("temporary")).not.toContain(
    "worker_notify_owner",
  );
  expect(allowedMcpToolNamesForKind("temporary")).toEqual([]);
  expect(allowedMcpToolNamesForKind(undefined)).toEqual([]);
});

test("Worker MCP subprocess tools/list uses the configured Worker kind", () => {
  const output = execFileSync(
    process.execPath,
    ["--import", "tsx", "src/mcp.ts"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        OWNERFLOW_MCP_ENDPOINT: "http://127.0.0.1/internal",
        OWNERFLOW_MCP_TOKEN: "test-token",
        OWNERFLOW_MCP_KIND: "worker",
      },
      input:
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }) + "\n",
    },
  );
  const response = JSON.parse(output.trim()) as {
    result?: {
      tools?: Array<{
        name: string;
        description?: string;
        inputSchema?: unknown;
      }>;
    };
  };
  const tools = response.result?.tools ?? [];
  const names = tools.map((tool) => tool.name);

  expect(names).toEqual([
    "memory_list",
    "document",
    "worker_notify_owner",
    "artifact_submit",
  ]);
  const documentTool = tools.find((tool) => tool.name === "document");
  expect(documentTool?.description).toContain("`read`");
  expect(documentTool?.description).toContain("`grep`");
  expect(documentTool?.description).not.toContain("`modify`");
  expect(documentTool?.description).not.toContain("`delete`");
});

test("accepts dynamic preset names without a static enum", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return response({ accepted: true });
    },
  });

  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: {
        name: "create_worker",
        arguments: {
          preset: "New User Preset",
          task: "Inspect",
          message: "Inspect the code.",
        },
      },
    }),
  );

  expect(requests).toEqual([
    {
      operation: "create_worker",
      stage: "execute",
      preset: "New User Preset",
      task: "Inspect",
      message: "Inspect the code.",
      requestId: expect.stringMatching(/^[0-9a-f-]{36}:16$/),
    },
  ]);
  expect(writes[0]).toMatchObject({
    id: 16,
    result: { isError: false },
  });
});

test("keeps delete pending until parent elicitation accepts, and reports rejection", async () => {
  let callCount = 0;
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      callCount += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (body.stage === "prepare") {
        return response({
          status: "awaiting_approval",
          operation: "document",
          mode: "delete",
          path: "FlowMemory/note.md",
          message: "Approve deleting FlowMemory/note.md",
        });
      }
      return response({
        status: "succeeded",
        operation: "document",
        mode: "delete",
        path: "FlowMemory/note.md",
        message: "Project Memory delete succeeded and the tree was refreshed",
      });
    },
  });

  const accepted = session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "document",
        arguments: {
          mode: "delete",
          path: "FlowMemory/note.md",
          confirmPrefix: "body with more than ten",
        },
      },
    }),
  );
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    method: "elicitation/create",
    params: { message: "Approve deleting FlowMemory/note.md" },
  });
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: writes[0]?.id,
      result: { action: "accept", content: { confirm: true } },
    }),
  );
  await accepted;
  expect(callCount).toBe(2);
  expect(writes.at(-1)).toMatchObject({ id: 4, result: { isError: false } });

  const declinedWrites: Array<Record<string, unknown>> = [];
  const declined = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => declinedWrites.push(message),
    fetchImpl: async () =>
      response({
        status: "rejected",
        operation: "document",
        mode: "delete",
        path: "FlowMemory/note.md",
        message: "Project Memory delete was declined or cancelled",
      }),
  });
  const rejected = declined.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "document",
        arguments: {
          mode: "delete",
          path: "FlowMemory/note.md",
          confirmPrefix: "body with more than ten",
        },
      },
    }),
  );
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await declined.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: declinedWrites[0]?.id,
      result: { action: "decline", content: null },
    }),
  );
  await rejected;
  expect(declinedWrites.at(-1)).toMatchObject({
    id: 5,
    result: { isError: true, structuredContent: { status: "rejected" } },
  });

  let cancelledCalls = 0;
  const cancelledWrites: Array<Record<string, unknown>> = [];
  const cancelled = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "test-token",
    write: (message) => cancelledWrites.push(message),
    fetchImpl: async (_input, init) => {
      cancelledCalls += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return response({
        status: body.stage === "prepare" ? "awaiting_approval" : "rejected",
        operation: "document",
        mode: "delete",
        path: "FlowMemory/note.md",
        message:
          body.stage === "prepare"
            ? "Approve deleting FlowMemory/note.md"
            : "Project Memory delete was declined or cancelled",
      });
    },
  });
  const cancelledDelete = cancelled.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "document",
        arguments: {
          mode: "delete",
          path: "FlowMemory/note.md",
          confirmPrefix: "body with more than ten",
        },
      },
    }),
  );
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await cancelled.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: cancelledWrites[0]?.id,
      result: { action: "cancel", content: null },
    }),
  );
  await cancelledDelete;
  expect(cancelledCalls).toBe(2);
  expect(cancelledWrites.at(-1)).toMatchObject({
    id: 6,
    result: { isError: true, structuredContent: { status: "rejected" } },
  });
});

test("elicits confirmation for Owner document file deletion after prefix validation", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const session = new McpServerSession({
    endpoint: "http://127.0.0.1/internal",
    token: "owner-token",
    write: (message) => writes.push(message),
    fetchImpl: async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(request);
      return response(
        request.stage === "prepare"
          ? {
              status: "awaiting_approval",
              operation: "document",
              mode: "delete",
              path: "owner://private.md",
              message: "Approve deleting owner://private.md",
            }
          : {
              status: "succeeded",
              operation: "document",
              mode: "delete",
              path: "owner://private.md",
            },
      );
    },
  });
  const pending = session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "document",
        arguments: {
          mode: "delete",
          path: "owner://private.md",
          confirmPrefix: "first ten chars",
        },
      },
    }),
  );
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ stage: "prepare", mode: "delete" });
  expect(writes[0]).toMatchObject({
    method: "elicitation/create",
    params: { message: "Approve deleting owner://private.md" },
  });
  await session.handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: writes[0]?.id,
      result: { action: "accept", content: { confirm: true } },
    }),
  );
  await pending;
  expect(requests[1]).toMatchObject({ stage: "execute", mode: "delete" });
  expect(writes.at(-1)).toMatchObject({
    id: 1,
    result: { isError: false, structuredContent: { status: "succeeded" } },
  });
});
