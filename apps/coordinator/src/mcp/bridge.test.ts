import { describe, expect, test, vi } from "vitest";
import type {
  PersistedQueuedMessageV1,
  Project,
  SendMessageResponse,
  WorkerPreset,
} from "@ownerflow/shared";
import { WORKER_MCP_TOOL_NAMES } from "@ownerflow/shared";
import {
  McpBridgeController,
  McpUnauthorizedError,
  type McpBridgeControllerHost,
} from "./bridge";
import type { OwnerTodoOperationResult } from "../todo/store";
import { MCP_SERVER_NAME, McpServerSession } from "../mcpServer";
import { getRecord, getString } from "../support/json";
import { ArtifactReferenceCollisionError } from "../artifacts/store";
import type { ArtifactListEntry } from "../artifacts/service";

function createWorkerProject(): Project {
  return {
    id: "project-a",
    name: "Project A",
    repoPath: "/repo/project-a",
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [
      {
        id: "owner-a-conversation",
        kind: "owner",
        title: "Owner A",
        origin: "live",
        agentId: "owner-a",
        messages: [],
        timelineItems: [],
      },
    ],
    ownerRequests: [],
    open: true,
    agents: [
      {
        id: "owner-a",
        kind: "owner",
        name: "Owner A",
        prompt: "Owner prompt",
        status: "Idle",
        origin: "live",
        conversationId: "owner-a-conversation",
        worktreePath: "/repo/owner-a",
        threadId: "thread-owner-a",
      },
      {
        id: "worker-a",
        kind: "worker",
        name: "Worker A",
        prompt: "Worker prompt",
        status: "Active",
        origin: "live",
        conversationId: "worker-a-conversation",
        parentOwnerId: "owner-a",
        worktreePath: "/repo/worker-a",
        threadId: "thread-worker-a",
      },
    ],
    workers: [
      {
        id: "worker-a",
        ownerId: "owner-a",
        clientCreateWorkerId: "worker-a-create",
        name: "Worker A",
        task: "Do the work",
        prompt: "Worker prompt",
        presetId: "worker",
        model: "gpt-5",
        threadId: "thread-worker-a",
        workspaceAccess: "workspace-write",
        status: "Running",
        createdAt: "2026-10-27T00:00:00.000Z",
      },
    ],
  };
}

function createHost(project?: Project): McpBridgeControllerHost {
  const unused = async (): Promise<never> => {
    throw new Error("Unexpected Host call");
  };
  return {
    getProject: vi.fn(() => project),
    sameFilesystemRoot: async () => false,
    readThread: vi.fn(async (): Promise<unknown> => {
      throw new Error("Unexpected Host call");
    }),
    memory: {
      list: unused,
      commit: unused,
    },
    todo: {
      execute: vi.fn(async (): Promise<OwnerTodoOperationResult> => {
        throw new Error("Unexpected Host call");
      }),
    },
    documents: {
      execute: vi.fn(unused),
      create: vi.fn(unused),
    },
    createWorker: unused,
    listWorkerPresets: async () => [],
    sendWorkerMessage: vi.fn(async (): Promise<SendMessageResponse> => {
      throw new Error("Unexpected Host call");
    }),
    takeQueuedWorkerMessages: vi.fn(async () => []),
    listQueuedOwnerMessages: vi.fn((): PersistedQueuedMessageV1[] => []),
    steerQueuedOwnerMessages: vi.fn(async () => []),
    now: () => new Date("2026-12-20T00:10:00.000Z"),
    interruptWorker: unused,
    closeWorker: unused,
    notifyOwnerFromWorker: vi.fn(unused),
    submitArtifact: vi.fn(unused),
    listArtifacts: vi.fn(unused),
    missingArchivedArtifactReferences: vi.fn(async () => new Set<string>()),
    assertProjectLifecycleAllowsMcp: () => {},
    beginProjectOperation: (projectId) => ({
      projectId,
      promise: Promise.resolve(),
    }),
    finishProjectOperation: () => {},
    log: async () => {},
  };
}

function registerOwnerToken(
  controller: McpBridgeController,
  ownerId = "owner-a",
): string {
  const lease = controller.createBindingLease({
    projectId: "project-a",
    ownerId,
    agentId: ownerId,
    kind: "owner",
  });
  const server = getRecord(
    getRecord(lease?.config.mcp_servers)?.[MCP_SERVER_NAME],
  );
  const token = getString(getRecord(server?.env)?.OWNERFLOW_MCP_TOKEN);
  if (!lease || !token) {
    throw new Error("Owner binding lease was not created");
  }
  lease.handle.register("thread-" + ownerId);
  return token;
}

function registerWorkerToken(
  controller: McpBridgeController,
  ownerId = "owner-a",
): string {
  const lease = controller.createBindingLease({
    projectId: "project-a",
    ownerId,
    agentId: "worker-a",
    kind: "worker",
  });
  const server = getRecord(
    getRecord(lease?.config.mcp_servers)?.[MCP_SERVER_NAME],
  );
  const token = getString(getRecord(server?.env)?.OWNERFLOW_MCP_TOKEN);
  if (!lease || !token) {
    throw new Error("Worker binding lease was not created");
  }
  lease.handle.register("thread-worker-a");
  return token;
}

describe("McpBridgeController", () => {
  test("routes To-do modes through the authenticated Owner service", async () => {
    const project = createWorkerProject();
    const owner = project.agents.find((agent) => agent.kind === "owner");
    if (!owner) {
      throw new Error("Owner fixture is missing");
    }
    owner.worktreePath = "/worktrees/owner-a";
    const host = createHost(project);
    vi.mocked(host.todo.execute).mockImplementation(async ({ operation }) => ({
      status: "succeeded",
      operation,
      ...(operation === "todo_list" ? { items: [] } : { id: 7 }),
    }));
    vi.mocked(host.listQueuedOwnerMessages).mockReturnValue([
      { clientUserMessageId: "queued-count" } as PersistedQueuedMessageV1,
    ]);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const ownerToken = registerOwnerToken(controller);

    const modeRequests = [
      {
        mode: "create",
        title: "Review document",
        status: "completed",
        workers: ["Historical Worker"],
        docs: ["owner://review.md"],
      },
      { mode: "list", includeCompleted: true },
      { mode: "read", id: 7 },
      { mode: "update", id: 7, title: "Review the document" },
      { mode: "delete", id: 7 },
    ];
    for (const [index, modeRequest] of modeRequests.entries()) {
      await expect(
        controller.handleBridgeRequest(ownerToken, {
          operation: "todo",
          stage: "execute",
          ...modeRequest,
        }),
      ).resolves.toMatchObject({
        status: "succeeded",
        operation: [
          "todo_create",
          "todo_list",
          "todo_read",
          "todo_update",
          "todo_delete",
        ][index],
      });
    }
    expect(host.todo.execute).toHaveBeenNthCalledWith(1, {
      operation: "todo_create",
      projectId: project.id,
      ownerId: owner.id,
      repoRoot: project.repoPath,
      worktreePath: "/worktrees/owner-a",
      body: {
        operation: "todo_create",
        stage: "execute",
        title: "Review document",
        status: "completed",
        workers: ["Historical Worker"],
        docs: ["owner://review.md"],
      },
    });
    expect(host.todo.execute).toHaveBeenNthCalledWith(2, {
      operation: "todo_list",
      projectId: project.id,
      ownerId: owner.id,
      repoRoot: project.repoPath,
      worktreePath: "/worktrees/owner-a",
      body: {
        operation: "todo_list",
        stage: "execute",
        includeCompleted: true,
      },
    });
    expect(host.todo.execute).toHaveBeenNthCalledWith(3, {
      operation: "todo_read",
      projectId: project.id,
      ownerId: owner.id,
      repoRoot: project.repoPath,
      worktreePath: "/worktrees/owner-a",
      body: { operation: "todo_read", stage: "execute", id: 7 },
    });
    expect(host.todo.execute).toHaveBeenNthCalledWith(4, {
      operation: "todo_update",
      projectId: project.id,
      ownerId: owner.id,
      repoRoot: project.repoPath,
      worktreePath: "/worktrees/owner-a",
      body: {
        operation: "todo_update",
        stage: "execute",
        id: 7,
        title: "Review the document",
      },
    });
    expect(host.todo.execute).toHaveBeenNthCalledWith(5, {
      operation: "todo_delete",
      projectId: project.id,
      ownerId: owner.id,
      repoRoot: project.repoPath,
      worktreePath: "/worktrees/owner-a",
      body: { operation: "todo_delete", stage: "execute", id: 7 },
    });

    vi.mocked(host.listQueuedOwnerMessages).mockReturnValueOnce([]);
    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "todo",
        mode: "list",
      }),
    ).resolves.toMatchObject({
      status: "succeeded",
      operation: "todo_list",
      queuedMessageCount: 0,
    });

    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "todo",
        mode: "list",
      }),
    ).resolves.toMatchObject({ queuedMessageCount: 1 });

    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "todo",
        mode: "unsupported",
      }),
    ).resolves.toMatchObject({ status: "failed", operation: "todo" });
    expect(host.todo.execute).toHaveBeenCalledTimes(7);

    const workerToken = registerWorkerToken(controller);
    await expect(
      controller.handleBridgeRequest(workerToken, {
        operation: "todo",
        mode: "list",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);
  });

  test("summarizes and steers selected queued messages for the current Owner", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const queued: PersistedQueuedMessageV1[] = [
      {
        version: 1,
        clientUserMessageId: "queued-user",
        targetKind: "agent",
        targetId: "owner-a",
        projectId: "project-a",
        conversationId: "owner-a-conversation",
        body: "A user message whose preview is longer than forty characters.",
        dispatchMode: "queue",
        createdAt: "2026-12-20T00:07:00.000Z",
      },
      {
        version: 1,
        clientUserMessageId: "queued-worker",
        targetKind: "agent",
        targetId: "owner-a",
        projectId: "project-a",
        conversationId: "owner-a-conversation",
        body: "Worker full message",
        sender: { kind: "worker", name: "Worker A", workerId: "worker-a" },
        dispatchMode: "queue",
        createdAt: "2026-12-20T00:09:00.000Z",
      },
    ];
    vi.mocked(host.listQueuedOwnerMessages).mockReturnValue(queued);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const ownerToken = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "message_queue",
        mode: "summary",
      }),
    ).resolves.toStrictEqual({
      status: "succeeded",
      operation: "message_queue",
      mode: "summary",
      queuedMessageCount: 2,
      messages: [
        {
          clientUserMessageId: "queued-user",
          queuedFor: "3 minutes ago",
          sender: "User",
          senderKind: "user",
          summary: "A user message whose preview is longer …",
        },
        {
          clientUserMessageId: "queued-worker",
          queuedFor: "1 minute ago",
          sender: "Worker Worker A",
          senderKind: "worker",
          senderId: "worker-a",
          summary: "Worker full message",
        },
      ],
    });

    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "message_queue",
        mode: "read",
        sender: "worker-a",
      }),
    ).resolves.toMatchObject({
      mode: "read",
      queuedMessageCount: 0,
      messages: [],
    });
    expect(host.steerQueuedOwnerMessages).toHaveBeenCalledWith(
      "project-a",
      "owner-a",
      { kind: "worker", workerId: "worker-a" },
    );

    vi.mocked(host.steerQueuedOwnerMessages).mockResolvedValueOnce([
      {
        accepted: true,
        clientUserMessageId: "queued-worker",
        dispatchMode: "queue",
        outcome: "accepted",
        queued: false,
      },
    ]);
    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "message_queue",
        mode: "read",
        sender: "worker-a",
      }),
    ).resolves.toMatchObject({
      mode: "read",
      queuedMessageCount: 1,
      messages: [
        {
          clientUserMessageId: "queued-worker",
          accepted: true,
          outcome: "accepted",
        },
      ],
    });

    vi.mocked(host.steerQueuedOwnerMessages).mockResolvedValueOnce([
      {
        accepted: true,
        clientUserMessageId: "queued-user",
        dispatchMode: "queue",
        outcome: "accepted",
        queued: false,
      },
      {
        accepted: true,
        clientUserMessageId: "queued-worker",
        dispatchMode: "queue",
        outcome: "accepted",
        queued: false,
      },
    ]);
    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "message_queue",
        mode: "read",
      }),
    ).resolves.toMatchObject({
      queuedMessageCount: 2,
      messages: [
        { clientUserMessageId: "queued-user", accepted: true },
        { clientUserMessageId: "queued-worker", accepted: true },
      ],
    });

    vi.mocked(host.steerQueuedOwnerMessages).mockResolvedValueOnce([
      {
        accepted: true,
        clientUserMessageId: "queued-user",
        dispatchMode: "queue",
        outcome: "accepted",
        queued: false,
      },
    ]);
    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "message_queue",
        mode: "read",
        sender: "user",
      }),
    ).resolves.toMatchObject({
      queuedMessageCount: 1,
      messages: [{ clientUserMessageId: "queued-user", accepted: true }],
    });

    const workerToken = registerWorkerToken(controller);
    await expect(
      controller.handleBridgeRequest(workerToken, {
        operation: "message_queue",
        mode: "read",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);
  });

  test("routes Owner documents by binding and rejects Worker Owner paths", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const result = {
      status: "succeeded" as const,
      operation: "document" as const,
      mode: "read" as const,
      path: "owner://notes.md",
      content: "Owner private note\n",
      startLine: 1,
      lineCount: 1,
      totalLines: 1,
      totalBytes: 19,
      truncated: false,
    };
    vi.mocked(host.documents.execute).mockResolvedValue(result);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const ownerToken = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "document",
        mode: "read",
        path: "owner://notes.md",
        ownerId: "owner-other",
      }),
    ).resolves.toEqual(result);
    expect(host.documents.execute).toHaveBeenCalledWith({
      projectId: project.id,
      ownerId: "owner-a",
      body: {
        operation: "document",
        mode: "read",
        path: "owner://notes.md",
        ownerId: "owner-other",
      },
      stage: "execute",
    });

    const workerToken = registerWorkerToken(controller);
    await expect(
      controller.handleBridgeRequest(workerToken, {
        operation: "document",
        mode: "read",
        path: "owner://notes.md",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);
    expect(host.documents.execute).toHaveBeenCalledTimes(1);
  });

  test("enables Code Mode MCP result deduplication only for Owner leases", () => {
    const controller = new McpBridgeController(
      createHost(createWorkerProject()),
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const ownerLease = controller.createBindingLease({
      projectId: "project-a",
      ownerId: "owner-a",
      agentId: "owner-a",
      kind: "owner",
    });
    const workerLease = controller.createBindingLease({
      projectId: "project-a",
      ownerId: "owner-a",
      agentId: "worker-a",
      kind: "worker",
    });

    expect(ownerLease?.config["features.code_mode_mcp_result_dedup"]).toBe(
      true,
    );
    expect(
      workerLease?.config["features.code_mode_mcp_result_dedup"],
    ).toBeUndefined();
  });

  test("keeps creation operation identities out of the model-facing MCP result", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const internalId = "mcp:create_worker:owner-a:private-session:6";
    const controller = new McpBridgeController(
      {
        ...host,
        createWorker: async (_projectId, _ownerId, request) => {
          expect(request.clientCreateWorkerId).toBe(internalId);
          return {
            accepted: true,
            project,
            worker: {
              ...project.workers![0]!,
              clientCreateWorkerId: internalId,
            },
            clientCreateWorkerId: internalId,
          };
        },
      },
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);
    const result = await controller.handleBridgeRequest(token, {
      operation: "create_worker",
      requestId: "private-session:6",
      preset: "Review Worker",
      task: "Review",
      message: "Review input",
    });
    expect(result).toEqual({
      accepted: true,
      worker: {
        task: project.workers![0]!.task,
        name: project.workers![0]!.name,
        createdAt: project.workers![0]!.createdAt,
      },
    });
    expect(JSON.stringify(result)).not.toContain(internalId);
    expect(JSON.stringify(result)).not.toContain("private-session");
  });

  test("rejects an over-limit Worker MCP override before calling createWorker", async () => {
    const host = createHost(createWorkerProject());
    const createWorker = vi.fn(host.createWorker);
    const controller = new McpBridgeController(
      { ...host, createWorker },
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "create_worker",
        requestId: "over-limit-worker-mcp",
        preset: "Review Worker",
        task: "Review",
        message: "Review input",
        modelAutoCompactTokenLimit: 1_000_001,
      }),
    ).resolves.toMatchObject({
      accepted: false,
      error: "modelAutoCompactTokenLimit must be an integer from 1 to 1000000",
    });
    expect(createWorker).not.toHaveBeenCalled();
  });

  test("exposes Worker preset summaries through MCP list", async () => {
    const preset: WorkerPreset = {
      recordId: "preset-research",
      name: "Research Worker",
      model: "inherit-owner",
      effort: "inherit-owner",
      prompt: "Private Worker preset prompt",
      ownerDescription: "Researches a focused question and reports evidence.",
      workspaceAccess: "read-only",
      origin: "seed",
      seedId: "research-worker",
      createdAt: "2026-10-27T00:00:00.000Z",
      updatedAt: "2026-10-27T00:00:00.000Z",
    };
    const host = createHost(createWorkerProject());
    const controller = new McpBridgeController(
      {
        ...host,
        listWorkerPresets: async () => [preset],
      },
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_preset_list",
      }),
    ).resolves.toMatchObject({
      accepted: true,
      presets: [
        {
          name: "Research Worker",
          ownerDescription:
            "Researches a focused question and reports evidence.",
        },
      ],
    });
  });

  test("returns compact Owner-scoped Worker snapshots through MCP", async () => {
    const project = createWorkerProject();
    const baseWorker = project.workers?.[0];
    if (!baseWorker) {
      throw new Error("Worker fixture is missing");
    }
    project.agents.push({
      id: "owner-b",
      kind: "owner",
      name: "Owner B",
      prompt: "Owner prompt",
      status: "Idle",
      origin: "live",
      conversationId: "owner-b-conversation",
      worktreePath: "/repo/owner-b",
      threadId: "thread-owner-b",
    });
    const exactBoundaryMessage = "界".repeat(100);
    const longUnicodeMessage = "🙂".repeat(101);
    const longTask = "task-index-one-" + "x".repeat(250);
    project.workers = [
      {
        ...baseWorker,
        id: "worker-alice",
        name: "Alice",
        task: "first task",
        status: "Running",
        effort: undefined,
      },
      {
        ...baseWorker,
        id: "worker-bob",
        name: "Bob",
        task: longTask,
        status: "Completed",
        effort: "xhigh",
      },
      {
        ...baseWorker,
        id: "worker-carol",
        name: "Carol",
        task: "third task",
        status: "Error",
      },
      {
        ...baseWorker,
        id: "worker-private",
        ownerId: "owner-b",
        name: "Private Worker",
        task: "another Owner's task",
      },
    ];
    const ownerConversation = project.conversations[0];
    if (!ownerConversation) {
      throw new Error("Owner conversation fixture is missing");
    }
    const latestMessages = [
      {
        kind: "message" as const,
        id: "message-bob",
        authorKind: "worker" as const,
        authorLabel: "Bob",
        source: {
          kind: "worker" as const,
          name: "Bob",
          workerId: "worker-bob",
        },
        body: exactBoundaryMessage,
        createdAt: "2026-10-27T00:00:00.000Z",
        deliveryStatus: "sent" as const,
      },
      {
        kind: "message" as const,
        id: "message-carol",
        authorKind: "worker" as const,
        authorLabel: "Carol",
        source: {
          kind: "worker" as const,
          name: "Carol",
          workerId: "worker-carol",
        },
        body: longUnicodeMessage,
        createdAt: "2026-10-27T00:01:00.000Z",
        deliveryStatus: "sent" as const,
      },
    ];
    ownerConversation.messages = latestMessages;
    ownerConversation.timelineItems = latestMessages;
    const host = createHost(project);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const lease = controller.createBindingLease({
      projectId: "project-a",
      ownerId: "owner-a",
      agentId: "owner-a",
      kind: "owner",
    });
    const server = getRecord(
      getRecord(lease?.config.mcp_servers)?.[MCP_SERVER_NAME],
    );
    const token = getString(getRecord(server?.env)?.OWNERFLOW_MCP_TOKEN);
    if (!lease || !token) {
      throw new Error("Owner binding lease was not created");
    }
    lease.handle.register("thread-owner-a");

    const expected = {
      accepted: true,
      workers: [
        {
          name: "Alice",
          task: "first task",
          status: "Running",
          presetId: baseWorker.presetId,
          model: baseWorker.model,
          workspaceAccess: baseWorker.workspaceAccess,
        },
        {
          name: "Bob",
          task: longTask,
          status: "Completed",
          presetId: baseWorker.presetId,
          model: baseWorker.model,
          effort: "xhigh",
          workspaceAccess: baseWorker.workspaceAccess,
          latestMessage: exactBoundaryMessage,
        },
        {
          name: "Carol",
          task: "third task",
          status: "Error",
          presetId: baseWorker.presetId,
          model: baseWorker.model,
          ...(baseWorker.effort === undefined
            ? {}
            : { effort: baseWorker.effort }),
          workspaceAccess: baseWorker.workspaceAccess,
          latestMessage: "🙂".repeat(100) + "…",
        },
      ],
    };
    const response = await controller.handleBridgeRequest(token, {
      operation: "worker_list",
    });
    expect(response).toStrictEqual(expected);
    expect(JSON.stringify(response)).not.toContain("writeLeaseStatus");

    const writes: Array<Record<string, unknown>> = [];
    const session = new McpServerSession({
      endpoint: "http://127.0.0.1:9999/api/internal/mcp",
      token,
      write: (message) => writes.push(message),
      fetchImpl: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        const result = await controller.handleBridgeRequest(token, request);
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await session.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "worker_list", arguments: {} },
      }),
    );
    const result = getRecord(writes[0]?.result);
    expect(result).toEqual({
      content: [{ type: "text", text: JSON.stringify(expected) }],
      structuredContent: expected,
      isError: false,
    });

    project.workers = [];
    await expect(
      controller.handleBridgeRequest(token, { operation: "worker_list" }),
    ).resolves.toStrictEqual({ accepted: true, workers: [] });
  });

  test("reads ordered messages from the latest Worker turns", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    project.workers = [
      worker,
      {
        ...worker,
        id: "worker-private",
        ownerId: "owner-b",
        threadId: "thread-private",
      },
    ];
    const turns = Array.from({ length: 22 }, (_, index) => ({
      id: "turn-" + index,
      status: "completed",
      itemsView: "full",
      items: [
        {
          type: "userMessage",
          id: "input-" + index,
          content: [{ type: "text", text: "input-" + index }],
        },
        {
          type: "agentMessage",
          id: "worker-message-" + index,
          text: "worker-" + index,
        },
      ],
    }));
    const host = createHost(project);
    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        id: worker.threadId,
        status: { type: "idle" },
        turns,
      },
    });
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    const defaultResult = await controller.handleBridgeRequest(token, {
      operation: "worker_read",
      mode: "detail",
      name: worker.name,
    });
    expect(defaultResult).toStrictEqual({
      accepted: true,
      messages: Array.from({ length: 5 }, (_, offset) => {
        const index = offset + 17;
        return [
          { role: "input", text: "input-" + index },
          { role: "worker", text: "worker-" + index },
        ];
      }).flat(),
    });
    expect(host.readThread).toHaveBeenCalledWith(worker.threadId);

    const mcpWrites: Array<Record<string, unknown>> = [];
    const session = new McpServerSession({
      endpoint: "http://127.0.0.1:9999/api/internal/mcp",
      token,
      write: (message) => mcpWrites.push(message),
      fetchImpl: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        const result = await controller.handleBridgeRequest(token, request);
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await session.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "worker_read",
          arguments: { name: worker.name, mode: "detail", limit: 2 },
        },
      }),
    );
    const mcpResult = getRecord(mcpWrites[0]?.result);
    const mcpExpected = {
      accepted: true,
      messages: [
        { role: "input", text: "input-20" },
        { role: "worker", text: "worker-20" },
        { role: "input", text: "input-21" },
        { role: "worker", text: "worker-21" },
      ],
    };
    expect(getRecord(mcpResult?.structuredContent)).toStrictEqual(mcpExpected);
    expect(mcpResult?.content).toStrictEqual([
      { type: "text", text: JSON.stringify(mcpExpected) },
    ]);
    expect(mcpResult?.isError).toBe(false);

    const limitedResult = await controller.handleBridgeRequest(token, {
      operation: "worker_read",
      mode: "detail",
      name: worker.name,
      limit: 2,
    });
    expect(limitedResult).toStrictEqual({
      accepted: true,
      messages: [
        { role: "input", text: "input-20" },
        { role: "worker", text: "worker-20" },
        { role: "input", text: "input-21" },
        { role: "worker", text: "worker-21" },
      ],
    });

    const cappedResult = await controller.handleBridgeRequest(token, {
      operation: "worker_read",
      mode: "detail",
      name: worker.name,
      limit: 25,
    });
    expect(cappedResult).toMatchObject({
      accepted: true,
      messages: expect.arrayContaining([
        { role: "input", text: "input-2" },
        { role: "worker", text: "worker-21" },
      ]),
    });
    expect((cappedResult as { messages: unknown[] }).messages).toHaveLength(40);
    expect(host.readThread).toHaveBeenCalledTimes(4);
  });

  test("worker_read returns Owner names as roles without repeating the prefix", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    const host = createHost(project);
    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        turns: [
          {
            items: [
              {
                type: "userMessage",
                content: [
                  {
                    type: "text",
                    text: "Owner Owner A: Please inspect this change.",
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        mode: "detail",
        name: worker.name,
      }),
    ).resolves.toStrictEqual({
      accepted: true,
      messages: [{ role: "Owner A", text: "Please inspect this change." }],
    });
  });

  test("returns a compact latest-turn summary by default and preserves queued messages", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    const finalMessage = "猫".repeat(1100);
    const host = createHost(project);
    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        turns: [
          {
            items: [
              { type: "agentMessage", text: "Earlier turn" },
              { type: "commandExecution", command: "echo ignored" },
            ],
          },
          {
            items: [
              { type: "agentMessage", text: "Progress update" },
              {
                type: "fileChange",
                status: "failed",
                changes: [{ path: "failed.txt" }],
              },
              {
                type: "commandExecution",
                status: "declined",
                command: "ignored",
              },
              {
                type: "commandExecution",
                status: "failed",
                command: "/usr/bin/sed failure",
              },
              {
                type: "commandExecution",
                command: "/usr/bin/ls -la",
                aggregatedOutput: "private command output",
              },
              {
                type: "fileChange",
                changes: [
                  { path: "@/123.md" },
                  { path: "@/123.md" },
                  { newPath: "src/new.ts" },
                  { oldPath: "src/old.ts" },
                ],
              },
              { type: "commandExecution", command: "rm -f scratch.txt" },
              {
                type: "commandExecution",
                command: "/bin/bash -lc 'MODE=test python3 script.py'",
              },
              { type: "commandExecution", command: "./tools/ls -1" },
              {
                type: "commandExecution",
                command: `/usr/bin/zsh -lc 'pwd
ls /tmp/codex/v35_1218/
cd UniversalAuctionHouse_CLI && git status --short --branch && git diff --stat && git diff -- auction_house/server/avatars.py ... | head -340'`,
              },
              { type: "agentMessage", text: finalMessage },
            ],
          },
        ],
      },
    });
    vi.mocked(host.takeQueuedWorkerMessages).mockResolvedValue([
      {
        version: 1,
        clientUserMessageId: "queued-1",
        targetKind: "agent",
        targetId: worker.id,
        conversationId: "owner-a-conversation",
        body: "Worker message to Owner",
        sender: { kind: "worker", name: worker.name, workerError: true },
        dispatchMode: "queue",
        artifactReferences: ["Alice/result"],
        createdAt: "2026-12-12T00:00:00.000Z",
      },
    ]);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        name: worker.name,
      }),
    ).resolves.toStrictEqual({
      accepted: true,
      mode: "summary",
      summary: {
        message: finalMessage,
        editedFiles: ["@/123.md", "src/new.ts", "src/old.ts"],
        commands: [
          { name: "sed", count: 1 },
          { name: "ls", count: 3 },
          { name: "rm", count: 1 },
          { name: "python3", count: 1 },
          { name: "pwd", count: 1 },
          { name: "cd", count: 1 },
          { name: "git", count: 3 },
          { name: "head", count: 1 },
        ],
      },
      queuedMessages: [
        {
          text: "Worker message to Owner",
          artifactReferences: ["Alice/result"],
          workerError: true,
        },
      ],
    });
    expect(host.takeQueuedWorkerMessages).toHaveBeenCalledWith(
      project.id,
      "owner-a",
      worker.id,
    );
  });

  test("previews unchanged output per session, including progress read in detail", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    let token = registerOwnerToken(controller);
    const read = (mode: "summary" | "detail" = "summary") =>
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        name: "Worker A",
        mode,
      });
    const text = "猫".repeat(101);
    const item = { type: "agentMessage", id: "progress", text };
    const turn = {
      id: "turn-1",
      status: "inProgress",
      items: [
        item,
        {
          type: "commandExecution",
          id: "cmd",
          command: "/usr/bin/zsh -lc 'python3 task.py'",
        },
      ],
    };
    vi.mocked(host.readThread).mockResolvedValue({ thread: { turns: [turn] } });
    const summary = (message: string, alreadyRead = false) => ({
      accepted: true,
      mode: "summary",
      summary: {
        message,
        ...(alreadyRead ? { alreadyRead: true } : {}),
        editedFiles: [],
        commands: [{ name: "python3", count: 1 }],
      },
    });
    const detail = { accepted: true, messages: [{ role: "worker", text }] };
    const preview = summary("猫".repeat(100) + "…", true);
    expect(await read("detail")).toEqual(detail);
    expect(await read()).toEqual(preview);
    expect(await read("detail")).toEqual(detail);

    item.text += " updated";
    expect(await read()).toEqual(summary(item.text));
    expect(await read()).toEqual(preview);
    item.id = "new-message";
    expect(await read()).toEqual(summary(item.text));
    turn.id = "turn-2";
    expect(await read()).toEqual(summary(item.text));
    expect(await read()).toEqual(preview);

    controller.discardOwnerBindings(project.id, "owner-a");
    token = registerOwnerToken(controller);
    expect(await read()).toEqual(summary(item.text));
    for (const short of ["short", "🙂".repeat(100)]) {
      item.text = short;
      expect(await read()).toEqual(summary(short));
      expect(await read()).toEqual(summary(short, true));
    }
  });

  test("only complete successful reads mark direct Worker output as read", async () => {
    const host = createHost(createWorkerProject());
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);
    const read = (mode: string) =>
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        name: "Worker A",
        mode,
      });
    const text = "Long update ".repeat(20);
    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        turns: [
          {
            id: "progress",
            items: [
              { type: "agentMessage", id: "one", text },
              {
                type: "userMessage",
                content: [{ type: "text", text: "Please continue" }],
              },
            ],
          },
        ],
      },
    });
    expect(await read("unknown")).toMatchObject({ accepted: false });
    expect(host.takeQueuedWorkerMessages).not.toHaveBeenCalled();
    expect(await read("detail")).toMatchObject({
      messages: [
        { text: text.slice(0, 100) + "…" },
        { text: "Please continue" },
      ],
    });
    vi.mocked(host.takeQueuedWorkerMessages).mockRejectedValueOnce(
      new Error("queue write failed"),
    );
    expect(await read("summary")).toEqual({
      accepted: false,
      error: "queue write failed",
    });
    expect(await read("summary")).toEqual({
      accepted: true,
      mode: "summary",
      summary: { message: text, editedFiles: [], commands: [] },
    });
  });

  test.each(["summary", "detail"])(
    "deduplicates only automatic terminal reports in %s",
    async (mode) => {
      const host = createHost(createWorkerProject());
      const controller = new McpBridgeController(
        host,
        "http://127.0.0.1:9999/api/internal/mcp",
      );
      const token = registerOwnerToken(controller);
      const read = () =>
        controller.handleBridgeRequest(token, {
          operation: "worker_read",
          name: "Worker A",
          mode,
        });
      const text = "Worker report".repeat(50);
      const turn = {
        id: "t2",
        status: "completed",
        items: [{ type: "agentMessage", id: "final", text }],
      };
      vi.mocked(host.readThread).mockResolvedValue({
        thread: { turns: [turn] },
      });
      const report = {
        version: 1 as const,
        clientUserMessageId: "worker-turn:worker-a:t2",
        targetKind: "agent" as const,
        targetId: "owner-a",
        conversationId: "owner-a-conversation",
        body: text,
        sender: {
          kind: "worker" as const,
          name: "Worker A",
          workerId: "worker-a",
        },
        dispatchMode: "queue" as const,
        createdAt: "2026-12-12T00:00:00.000Z",
      };
      const pointer =
        mode === "summary" ? "See summary.message." : "See messages[0].";
      const expected =
        mode === "summary"
          ? { mode, summary: { message: text, editedFiles: [], commands: [] } }
          : { messages: [{ role: "worker", text }] };
      const notice =
        "\nSubmitted Artifacts could not be verified. Use artifact_list to check.";
      vi.mocked(host.takeQueuedWorkerMessages)
        .mockResolvedValueOnce([
          { ...report, clientUserMessageId: "worker-turn:worker-a:t1" },
          {
            ...report,
            clientUserMessageId: "worker-notify-owner:worker-a:other",
          },
          {
            ...report,
            body: text + "\nArtifacts: Alice/report",
            artifactReferences: ["Alice/report"],
          },
        ])
        .mockResolvedValueOnce([report])
        .mockResolvedValueOnce([{ ...report, body: text + notice }])
        .mockResolvedValueOnce([
          { ...report, body: text + "\nSeparate content" },
        ])
        .mockResolvedValueOnce([
          { ...report, sender: { ...report.sender, workerError: true } },
        ]);
      expect(await read()).toEqual({
        accepted: true,
        ...expected,
        queuedMessages: [
          { text },
          { text },
          {
            text: pointer + "\nArtifacts: Alice/report",
            artifactReferences: ["Alice/report"],
          },
        ],
      });
      const repeated =
        mode === "summary"
          ? {
              mode,
              summary: {
                alreadyRead: true,
                message: text.slice(0, 100) + "…",
                editedFiles: [],
                commands: [],
              },
            }
          : expected;
      expect(await read()).toEqual({ accepted: true, ...repeated });
      expect(await read()).toEqual({
        accepted: true,
        ...repeated,
        queuedMessages: [{ text: pointer + notice }],
      });
      expect(await read()).toEqual({
        accepted: true,
        ...repeated,
        queuedMessages: [{ text: text + "\nSeparate content" }],
      });
      expect(await read()).toEqual({
        accepted: true,
        ...repeated,
        queuedMessages: [{ text: pointer, workerError: true }],
      });

      // The thread snapshot can still be running when the queue receives the report.
      turn.status = "inProgress";
      vi.mocked(host.takeQueuedWorkerMessages)
        .mockResolvedValueOnce([report])
        .mockResolvedValueOnce([{ ...report, body: text + " (finished)" }]);
      expect(await read()).toEqual({ accepted: true, ...repeated });
      expect(await read()).toEqual({
        accepted: true,
        ...repeated,
        queuedMessages: [{ text: text + " (finished)" }],
      });
      turn.status = "completed";
      turn.items[0] = {
        type: "agentMessage",
        id: "new-final",
        text: text + " (finished)",
      };
      expect(
        await controller.handleBridgeRequest(token, {
          operation: "worker_read",
          name: "Worker A",
        }),
      ).toMatchObject({
        summary: { alreadyRead: true, message: text.slice(0, 100) + "…" },
      });
    },
  );

  test("preserves complete queued text when detail truncates a report from an earlier turn", async () => {
    const host = createHost(createWorkerProject());
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);
    const text = "earlier report";
    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        turns: [
          {
            id: "first",
            status: "completed",
            items: [{ type: "agentMessage", text }],
          },
          {
            id: "last",
            status: "completed",
            items: [{ type: "agentMessage", text: "final" }],
          },
        ],
      },
    });
    vi.mocked(host.takeQueuedWorkerMessages).mockResolvedValue(
      ["first", "last"].map((id) => ({
        version: 1,
        clientUserMessageId: "worker-turn:worker-a:" + id,
        targetKind: "agent",
        targetId: "owner-a",
        conversationId: "owner-a-conversation",
        body: id === "first" ? text : "final",
        dispatchMode: "queue",
        createdAt: "2026-12-12T00:00:00.000Z",
      })),
    );
    expect(
      await controller.handleBridgeRequest(token, {
        operation: "worker_read",
        name: "Worker A",
        mode: "detail",
        truncate: 3,
      }),
    ).toEqual({
      accepted: true,
      messages: [
        { role: "worker", text: "ear…" },
        { role: "worker", text: "final" },
      ],
      queuedMessages: [{ text }],
    });
  });

  test("clips non-final Worker read messages by Unicode code point", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    const exactBoundaryMessage = "界".repeat(100);
    const longWorkerMessage = "猫".repeat(101);
    const finalInputMessage = "🙂".repeat(102);
    const host = createHost(project);
    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        turns: [
          {
            items: [
              {
                type: "userMessage",
                content: [{ type: "text", text: exactBoundaryMessage }],
              },
              { type: "agentMessage", text: longWorkerMessage },
            ],
          },
          {
            items: [
              {
                type: "userMessage",
                content: [{ type: "text", text: finalInputMessage }],
              },
            ],
          },
        ],
      },
    });
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        mode: "detail",
        name: worker.name,
      }),
    ).resolves.toStrictEqual({
      accepted: true,
      messages: [
        { role: "input", text: exactBoundaryMessage },
        { role: "worker", text: "猫".repeat(100) + "…" },
        { role: "input", text: "🙂".repeat(100) + "…" },
      ],
    });

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        mode: "detail",
        name: worker.name,
        truncate: 3,
      }),
    ).resolves.toStrictEqual({
      accepted: true,
      messages: [
        { role: "input", text: "界界界…" },
        { role: "worker", text: "猫猫猫…" },
        { role: "input", text: "🙂🙂🙂…" },
      ],
    });

    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        turns: [
          {
            items: [{ type: "agentMessage", text: longWorkerMessage }],
          },
        ],
      },
    });
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        mode: "detail",
        name: worker.name,
      }),
    ).resolves.toStrictEqual({
      accepted: true,
      messages: [{ role: "worker", text: longWorkerMessage }],
    });
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        mode: "detail",
        name: worker.name,
        truncate: 3,
      }),
    ).resolves.toStrictEqual({
      accepted: true,
      messages: [{ role: "worker", text: longWorkerMessage }],
    });
  });

  test("includes only successful Worker notifications in their history position", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    const notificationMessage = "Please prioritize compatibility tests.";
    const host = createHost(project);
    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        turns: [
          {
            items: [
              {
                type: "userMessage",
                content: [{ type: "text", text: "Start the investigation." }],
              },
              {
                type: "mcpToolCall",
                id: "mcp-notify-success",
                server: MCP_SERVER_NAME,
                tool: "worker_notify_owner",
                arguments: { message: "  " + notificationMessage + "  " },
                status: "completed",
                result: {
                  content: [{ type: "text", text: '{"accepted":true}' }],
                  structuredContent: { accepted: true },
                },
              },
              {
                type: "mcpToolCall",
                id: "mcp-notify-text-only",
                server: MCP_SERVER_NAME,
                tool: "worker_notify_owner",
                arguments: { message: "  Text-only notification.  " },
                status: "completed",
                result: {
                  content: [{ type: "text", text: '{"accepted":true}' }],
                },
              },
              {
                type: "agentMessage",
                text: "I will check compatibility next.",
              },
              {
                type: "mcpToolCall",
                id: "mcp-notify-failed",
                server: MCP_SERVER_NAME,
                tool: "worker_notify_owner",
                arguments: { message: "This message did not reach the Owner." },
                status: "failed",
                error: { message: "Owner notification failed" },
                result: {
                  content: [
                    {
                      type: "text",
                      text: '{"accepted":false,"error":"failed"}',
                    },
                  ],
                  structuredContent: {
                    accepted: false,
                    error: "failed",
                  },
                },
              },
              {
                type: "mcpToolCall",
                id: "mcp-notify-rejected",
                server: MCP_SERVER_NAME,
                tool: "worker_notify_owner",
                arguments: { message: "This message was rejected." },
                status: "completed",
                result: {
                  content: [
                    {
                      type: "text",
                      text: '{"accepted":false,"error":"rejected"}',
                    },
                  ],
                  structuredContent: {
                    accepted: false,
                    error: "rejected",
                  },
                },
              },
              { type: "agentMessage", text: "The task is complete." },
            ],
          },
        ],
      },
    });
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    const result = await controller.handleBridgeRequest(token, {
      operation: "worker_read",
      mode: "detail",
      name: worker.name,
    });
    expect(result).toStrictEqual({
      accepted: true,
      messages: [
        { role: "input", text: "Start the investigation." },
        { role: "worker", text: notificationMessage },
        { role: "worker", text: "Text-only notification." },
        { role: "worker", text: "I will check compatibility next." },
        { role: "worker", text: "The task is complete." },
      ],
    });
    expect(
      (result as { messages: Array<{ text: string }> }).messages.filter(
        ({ text }) => text === notificationMessage,
      ),
    ).toHaveLength(1);
    expect(
      (result as { messages: Array<{ text: string }> }).messages.filter(
        ({ text }) => text === "Text-only notification.",
      ),
    ).toHaveLength(1);

    const mcpWrites: Array<Record<string, unknown>> = [];
    const session = new McpServerSession({
      endpoint: "http://127.0.0.1:9999/api/internal/mcp",
      token,
      write: (message) => mcpWrites.push(message),
      fetchImpl: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        const bridgeResult = await controller.handleBridgeRequest(
          token,
          request,
        );
        return new Response(JSON.stringify(bridgeResult), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await session.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "worker_read",
          arguments: { name: worker.name, mode: "detail" },
        },
      }),
    );
    const mcpNotificationResult = getRecord(mcpWrites[0]?.result);
    expect(getRecord(mcpNotificationResult?.structuredContent)).toStrictEqual(
      result,
    );
    expect(mcpNotificationResult?.content).toStrictEqual([
      { type: "text", text: JSON.stringify(result) },
    ]);
    expect(mcpNotificationResult?.isError).toBe(false);

    for (const result of [
      { structuredContent: { accepted: "true" } },
      { content: [{ type: "text", text: "not a JSON result" }] },
    ]) {
      vi.mocked(host.readThread).mockResolvedValue({
        thread: {
          turns: [
            {
              items: [
                {
                  type: "mcpToolCall",
                  server: MCP_SERVER_NAME,
                  tool: "worker_notify_owner",
                  arguments: { message: "Unknown notification outcome." },
                  status: "completed",
                  result,
                },
              ],
            },
          ],
        },
      });
      await expect(
        controller.handleBridgeRequest(token, {
          operation: "worker_read",
          mode: "detail",
          name: worker.name,
        }),
      ).resolves.toStrictEqual({
        accepted: false,
        error: "Worker notification outcome is unavailable in history",
      });
    }
  });

  test("returns concise Artifact collision failures through artifact_submit", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    vi.mocked(host.submitArtifact).mockRejectedValue(
      new ArtifactReferenceCollisionError(),
    );
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const workerToken = registerWorkerToken(controller);
    const workerWrites: Array<Record<string, unknown>> = [];
    const workerSession = new McpServerSession({
      endpoint: "http://127.0.0.1:9999/api/internal/mcp",
      token: workerToken,
      allowedToolNames: WORKER_MCP_TOOL_NAMES,
      write: (message) => workerWrites.push(message),
      fetchImpl: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        const result = await controller.handleBridgeRequest(
          workerToken,
          request,
        );
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await workerSession.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "artifact_submit",
          arguments: { path: "/private/staging/report_261027100001.md" },
        },
      }),
    );
    const submitResult = getRecord(workerWrites[0]?.result);
    expect(getRecord(submitResult?.structuredContent)).toStrictEqual({
      accepted: false,
      error: "Artifact reference collides with an archived document",
    });
    expect(submitResult?.isError).toBe(true);
    expect(JSON.stringify(submitResult)).not.toContain("/private/staging");
    expect(JSON.stringify(submitResult)).not.toContain("worker-a");
  });

  test("returns empty history and useful inaccessible-thread errors", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    const host = createHost(project);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);
    vi.mocked(host.readThread).mockResolvedValue({ thread: { turns: [] } });
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        mode: "detail",
        name: worker.name,
      }),
    ).resolves.toStrictEqual({ accepted: true, messages: [] });

    vi.mocked(host.readThread).mockRejectedValue(
      new Error("Worker thread is not accessible"),
    );
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        mode: "detail",
        name: worker.name,
      }),
    ).resolves.toMatchObject({
      accepted: false,
      error: "Worker thread is not accessible",
    });

    vi.mocked(host.readThread).mockRejectedValue(
      new Error("list_turns is not supported yet"),
    );
    const mcpWrites: Array<Record<string, unknown>> = [];
    const session = new McpServerSession({
      endpoint: "http://127.0.0.1:9999/api/internal/mcp",
      token,
      write: (message) => mcpWrites.push(message),
      fetchImpl: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        const result = await controller.handleBridgeRequest(token, request);
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await session.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "worker_read",
          arguments: { name: worker.name, mode: "detail" },
        },
      }),
    );
    const mcpResult = getRecord(mcpWrites[0]?.result);
    const expectedFailure = {
      accepted: false,
      error: "list_turns is not supported yet",
    };
    expect(mcpResult?.structuredContent).toStrictEqual(expectedFailure);
    expect(mcpResult?.content).toStrictEqual([
      { type: "text", text: JSON.stringify(expectedFailure) },
    ]);
    expect(mcpResult?.isError).toBe(true);
    expect(getRecord(mcpResult?.structuredContent)?.messages).toBeUndefined();

    vi.mocked(host.readThread).mockClear();
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        name: "Unknown Worker",
      }),
    ).resolves.toStrictEqual({ accepted: false, error: "Worker not found" });
    expect(host.readThread).not.toHaveBeenCalled();
  });

  test("rejects incomplete selected history but ignores incomplete older turns", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    const host = createHost(project);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);
    const invalidResponses: Array<{ response: unknown; error: string }> = [
      {
        response: null,
        error: "Worker history is incomplete: thread/read returned no thread",
      },
      {
        response: {},
        error: "Worker history is incomplete: thread/read returned no thread",
      },
      {
        response: { thread: [] },
        error: "Worker history is incomplete: thread/read returned no thread",
      },
      {
        response: { thread: {} },
        error:
          "Worker history is incomplete: thread/read returned no turn list",
      },
      {
        response: { thread: { turns: {} } },
        error:
          "Worker history is incomplete: thread/read returned no turn list",
      },
      {
        response: { thread: { turns: [null] } },
        error: "Worker history is incomplete: a selected turn is invalid",
      },
      {
        response: { thread: { turns: [{}] } },
        error: "Worker history is incomplete: a selected turn has no item list",
      },
      {
        response: { thread: { turns: [{ items: null }] } },
        error: "Worker history is incomplete: a selected turn has no item list",
      },
      {
        response: {
          thread: { turns: [{ itemsView: "notLoaded", items: [] }] },
        },
        error:
          "Worker history is incomplete: selected turn items were not loaded",
      },
      {
        response: { thread: { turns: [{ itemsView: "summary", items: [] }] } },
        error:
          "Worker history is incomplete: selected turn items contain only a summary",
      },
      {
        response: { thread: { turns: [{ itemsView: "partial", items: [] }] } },
        error:
          "Worker history is incomplete: selected turn items have an unsupported view",
      },
      {
        response: { thread: { turns: [{ items: [null] }] } },
        error:
          "Worker history is incomplete: a selected turn contains an invalid item",
      },
      {
        response: {
          thread: {
            turns: [{ items: [{ type: "userMessage", content: null }] }],
          },
        },
        error:
          "Worker history is incomplete: a user message has invalid content",
      },
      {
        response: {
          thread: {
            turns: [
              {
                items: [{ type: "userMessage", content: [{ type: "text" }] }],
              },
            ],
          },
        },
        error: "Worker history is incomplete: a text input has no text",
      },
      {
        response: {
          thread: { turns: [{ items: [{ type: "agentMessage" }] }] },
        },
        error: "Worker history is incomplete: a Worker message has no text",
      },
    ];

    for (const { response, error } of invalidResponses) {
      vi.mocked(host.readThread).mockResolvedValue(response);
      await expect(
        controller.handleBridgeRequest(token, {
          operation: "worker_read",
          mode: "detail",
          name: worker.name,
        }),
      ).resolves.toStrictEqual({ accepted: false, error });
      await expect(
        controller.handleBridgeRequest(token, {
          operation: "worker_read",
          name: worker.name,
        }),
      ).resolves.toStrictEqual({ accepted: false, error });
      expect(host.takeQueuedWorkerMessages).not.toHaveBeenCalled();
    }

    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        turns: [
          { itemsView: "summary" },
          {
            itemsView: "full",
            items: [{ type: "agentMessage", text: "latest selected turn" }],
          },
        ],
      },
    });
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        mode: "detail",
        name: worker.name,
        limit: 1,
      }),
    ).resolves.toStrictEqual({
      accepted: true,
      messages: [{ role: "worker", text: "latest selected turn" }],
    });

    vi.mocked(host.readThread).mockResolvedValue({
      thread: {
        turns: [
          {
            items: [
              {
                type: "userMessage",
                content: [{ type: "image", url: "file:///tmp/input.png" }],
              },
              { type: "reasoning", id: "reasoning-1" },
              { type: "agentMessage", text: "Visible Worker response" },
            ],
          },
        ],
      },
    });
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_read",
        mode: "detail",
        name: worker.name,
      }),
    ).resolves.toStrictEqual({
      accepted: true,
      messages: [{ role: "worker", text: "Visible Worker response" }],
    });
  });

  test("returns only the Worker dispatch outcome and preserves accepted sends", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    const host = createHost(project);
    vi.mocked(host.sendWorkerMessage)
      .mockResolvedValueOnce({
        accepted: true,
        queued: true,
      })
      .mockResolvedValueOnce({
        accepted: true,
        queued: true,
      })
      .mockResolvedValueOnce({
        accepted: true,
        queued: false,
      });
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_send",
        name: worker.name,
        message: "Queue this follow-up.",
      }),
    ).resolves.toStrictEqual({ accepted: true, queued: true });
    expect(host.sendWorkerMessage).toHaveBeenNthCalledWith(
      1,
      worker.id,
      expect.objectContaining({ body: "Queue this follow-up." }),
      { sender: { kind: "owner", name: "Owner A" } },
    );
    expect(
      vi.mocked(host.sendWorkerMessage).mock.calls[0]?.[1],
    ).not.toHaveProperty("dispatchMode");
    await controller.handleBridgeRequest(token, {
      operation: "worker_send",
      name: worker.name,
      message: "Wait in FIFO order.",
      dispatchMode: "queue",
    });
    expect(host.sendWorkerMessage).toHaveBeenNthCalledWith(
      2,
      worker.id,
      expect.objectContaining({
        body: "Wait in FIFO order.",
        dispatchMode: "queue",
      }),
      { sender: { kind: "owner", name: "Owner A" } },
    );

    const writes: Array<Record<string, unknown>> = [];
    const session = new McpServerSession({
      endpoint: "http://127.0.0.1:9999/api/internal/mcp",
      token,
      write: (message) => writes.push(message),
      fetchImpl: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        const result = await controller.handleBridgeRequest(token, request);
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    await session.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "worker_send",
          arguments: {
            name: worker.name,
            message: "Start this now.",
            dispatchMode: "steer",
          },
        },
      }),
    );
    const mcpResult = getRecord(writes[0]?.result);
    expect(mcpResult).toEqual({
      content: [
        {
          type: "text",
          text: JSON.stringify({ accepted: true, queued: false }),
        },
      ],
      structuredContent: { accepted: true, queued: false },
      isError: false,
    });
    expect(host.sendWorkerMessage).toHaveBeenNthCalledWith(
      3,
      worker.id,
      expect.objectContaining({
        body: "Start this now.",
        dispatchMode: "steer",
      }),
      { sender: { kind: "owner", name: "Owner A" } },
    );
    expect(host.sendWorkerMessage).toHaveBeenCalledTimes(3);
  });

  test("returns dispatch failures, preserves thrown errors, and skips missing Workers", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    const host = createHost(project);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);
    vi.mocked(host.sendWorkerMessage).mockResolvedValueOnce({
      accepted: false,
      error: "Worker dispatch failed",
    });
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_send",
        name: worker.name,
        message: "This dispatch should fail.",
      }),
    ).resolves.toStrictEqual({
      accepted: false,
      error: "Worker dispatch failed",
    });

    const dispatchError = new Error("App Server dispatch failed");
    vi.mocked(host.sendWorkerMessage).mockRejectedValueOnce(dispatchError);
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_send",
        name: worker.name,
        message: "Preserve this dispatch error.",
      }),
    ).rejects.toBe(dispatchError);

    project.workers = [];
    vi.mocked(host.sendWorkerMessage).mockClear();
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_send",
        name: worker.name,
        message: "Worker no longer exists.",
      }),
    ).resolves.toStrictEqual({ accepted: false, error: "Worker not found" });
    expect(host.sendWorkerMessage).not.toHaveBeenCalled();
  });

  test("does not turn an accepted Worker send into failure after state changes", async () => {
    const project = createWorkerProject();
    const worker = project.workers?.[0];
    if (!worker) {
      throw new Error("Worker fixture is missing");
    }
    const host = createHost(project);
    vi.mocked(host.sendWorkerMessage).mockImplementationOnce(async () => {
      project.workers = [];
      return {
        accepted: true,
        clientUserMessageId: "accepted-before-close",
        outcome: "accepted",
        queued: false,
      };
    });
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_send",
        name: worker.name,
        message: "Accepted before the snapshot changed.",
      }),
    ).resolves.toStrictEqual({ accepted: true, queued: false });
    expect(host.getProject).toHaveBeenCalledTimes(1);
    expect(host.sendWorkerMessage).toHaveBeenCalledTimes(1);
  });

  test("keeps Artifact listing scoped to the Owner binding", async () => {
    const project = createWorkerProject();
    project.agents.push({
      id: "owner-b",
      kind: "owner",
      name: "Owner B",
      prompt: "Owner prompt",
      status: "Idle",
      origin: "live",
      conversationId: "owner-b-conversation",
      worktreePath: "/repo/owner-b",
      threadId: "thread-owner-b",
    });
    const host = createHost(project);
    vi.mocked(host.listArtifacts).mockImplementation(
      async (_projectId, ownerId) => [
        {
          metadata: {
            ownerId,
            workerId: ownerId + "-worker",
            workerName: "Alice",
            documentName: "private-notes",
            sourceFileName: "private-notes.md",
            byteSize: 12,
            submittedAt: "2026-10-27T00:00:00.000Z",
          },
          missing: false,
        } satisfies ArtifactListEntry,
      ],
    );
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const createOwnerToken = (ownerId: string, threadId: string): string => {
      const lease = controller.createBindingLease({
        projectId: "project-a",
        ownerId,
        agentId: ownerId,
        kind: "owner",
      });
      const server = getRecord(
        getRecord(lease?.config.mcp_servers)?.[MCP_SERVER_NAME],
      );
      const ownerToken = getString(getRecord(server?.env)?.OWNERFLOW_MCP_TOKEN);
      if (!lease || !ownerToken) {
        throw new Error("Owner binding lease was not created");
      }
      lease.handle.register(threadId);
      return ownerToken;
    };

    const ownerAToken = createOwnerToken("owner-a", "thread-owner-a");
    const ownerBToken = createOwnerToken("owner-b", "thread-owner-b");
    await expect(
      controller.handleBridgeRequest(ownerAToken, {
        operation: "artifact_list",
        ownerId: "owner-b",
      }),
    ).resolves.toMatchObject({
      accepted: true,
      artifacts: [{ workerName: "Alice", documentName: "private-notes" }],
    });
    await expect(
      controller.handleBridgeRequest(ownerBToken, {
        operation: "artifact_list",
        ownerId: "owner-a",
      }),
    ).resolves.toMatchObject({
      accepted: true,
      artifacts: [{ workerName: "Alice", documentName: "private-notes" }],
    });
    expect(host.listArtifacts).toHaveBeenNthCalledWith(
      1,
      "project-a",
      "owner-a",
      undefined,
      false,
    );
    expect(host.listArtifacts).toHaveBeenNthCalledWith(
      2,
      "project-a",
      "owner-b",
      undefined,
      false,
    );
  });

  test("authorizes a lease token only after registration and removes it on discard", async () => {
    const host = createHost();
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const lease = controller.createBindingLease({
      projectId: "project-a",
      ownerId: "owner-a",
      agentId: "worker-a",
      kind: "worker",
    });
    expect(lease).toBeDefined();
    const server = getRecord(
      getRecord(lease?.config.mcp_servers)?.[MCP_SERVER_NAME],
    );
    const token = getString(getRecord(server?.env)?.OWNERFLOW_MCP_TOKEN);
    expect(token).toBeTruthy();
    if (!lease || !token) {
      throw new Error("Worker binding lease was not created");
    }

    await expect(
      controller.handleBridgeRequest(token, { operation: "list" }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);
    expect(host.getProject).not.toHaveBeenCalled();

    lease.handle.register("thread-worker-a");
    await expect(
      controller.handleBridgeRequest(token, { operation: "list" }),
    ).rejects.toMatchObject({ name: "McpUnauthorizedError" });
    expect(host.getProject).toHaveBeenCalledTimes(1);

    lease.handle.discard();
    await expect(
      controller.handleBridgeRequest(token, { operation: "list" }),
    ).rejects.toMatchObject({ name: "McpUnauthorizedError" });
    expect(host.getProject).toHaveBeenCalledTimes(1);
  });

  test("authorizes a registered Owner binding at the project source root", async () => {
    const project = createWorkerProject();
    project.agents[0]!.worktreePath = project.repoPath;
    const host = createHost(project);
    host.sameFilesystemRoot = vi.fn(async () => true);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_preset_list",
      }),
    ).resolves.toEqual({ accepted: true, presets: [] });
  });

  test("allows only a Worker binding to queue a message for its parent Owner", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    vi.mocked(host.notifyOwnerFromWorker).mockResolvedValue({ accepted: true });
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const lease = controller.createBindingLease({
      projectId: "project-a",
      ownerId: "owner-a",
      agentId: "worker-a",
      kind: "worker",
    });
    if (!lease) {
      throw new Error("Worker binding lease was not created");
    }
    const server = getRecord(
      getRecord(lease.config.mcp_servers)?.[MCP_SERVER_NAME],
    );
    const token = getString(getRecord(server?.env)?.OWNERFLOW_MCP_TOKEN);
    if (!token) {
      throw new Error("Worker binding token was not created");
    }
    expect(
      (server?.enabled_tools as Array<string>).includes("worker_notify_owner"),
    ).toBe(true);
    lease.handle.register("thread-worker-a");

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_notify_owner",
        message: "  finding  ",
        projectId: "other-project",
        ownerId: "other-owner",
        workerId: "other-worker",
      }),
    ).resolves.toEqual({ accepted: true });
    expect(host.notifyOwnerFromWorker).toHaveBeenCalledWith(
      "project-a",
      "worker-a",
      "finding",
    );

    const ownerLease = controller.createBindingLease({
      projectId: "project-a",
      ownerId: "owner-a",
      agentId: "owner-a",
      kind: "owner",
    });
    if (!ownerLease) {
      throw new Error("Owner binding lease was not created");
    }
    const ownerServer = getRecord(
      getRecord(ownerLease.config.mcp_servers)?.[MCP_SERVER_NAME],
    );
    const ownerToken = getString(
      getRecord(ownerServer?.env)?.OWNERFLOW_MCP_TOKEN,
    );
    if (!ownerToken) {
      throw new Error("Owner binding token was not created");
    }
    ownerLease.handle.register("thread-owner-a");
    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "worker_notify_owner",
        message: "Owner must not call this",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);
  });

  test("rejects empty Worker notifications and propagates persistence failure", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const lease = controller.createBindingLease({
      projectId: "project-a",
      ownerId: "owner-a",
      agentId: "worker-a",
      kind: "worker",
    });
    if (!lease) {
      throw new Error("Worker binding lease was not created");
    }
    const server = getRecord(
      getRecord(lease.config.mcp_servers)?.[MCP_SERVER_NAME],
    );
    const token = getString(getRecord(server?.env)?.OWNERFLOW_MCP_TOKEN);
    if (!token) {
      throw new Error("Worker binding token was not created");
    }
    lease.handle.register("thread-worker-a");

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_notify_owner",
        message: "   ",
      }),
    ).resolves.toEqual({
      accepted: false,
      error: "worker_notify_owner requires a non-empty message",
    });
    expect(host.notifyOwnerFromWorker).not.toHaveBeenCalled();

    vi.mocked(host.notifyOwnerFromWorker).mockRejectedValue(
      new Error("persist failed"),
    );
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_notify_owner",
        message: "will not be accepted",
      }),
    ).rejects.toThrow("persist failed");
  });

  test("rejects a Worker binding whose thread is stale", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const lease = controller.createBindingLease({
      projectId: "project-a",
      ownerId: "owner-a",
      agentId: "worker-a",
      kind: "worker",
    });
    if (!lease) {
      throw new Error("Worker binding lease was not created");
    }
    const server = getRecord(
      getRecord(lease.config.mcp_servers)?.[MCP_SERVER_NAME],
    );
    const token = getString(getRecord(server?.env)?.OWNERFLOW_MCP_TOKEN);
    if (!token) {
      throw new Error("Worker binding token was not created");
    }
    lease.handle.register("old-thread");
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "worker_notify_owner",
        message: "stale",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);
  });

  test("does not expose or authorize Worker Project Memory writes", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerWorkerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "modify",
        path: "FlowMemory/worker-note.md",
        startLine: 1,
        confirmPrefix: "start",
        endLine: 1,
        endSuffix: "end",
        content: "# Should be Owner-only\n",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "modify",
        path: "memory://worker-note.md",
        startLine: 1,
        confirmPrefix: "start",
        endLine: 1,
        endSuffix: "end",
        content: "# Should be Owner-only\n",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "delete",
        path: "memory://worker-note.md",
        confirmPrefix: "# This is a long prefix",
        stage: "prepare",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "pipeline",
        path: "memory://worker-note.md",
        stages: [
          { tool: "grep", pattern: "needle" },
          { tool: "sed", script: "s/needle/blocked/" },
        ],
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document_create",
        path: "FlowMemory/worker-note.md",
        content: "# Should be Owner-only\n",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document_create",
        path: "memory://worker-note.md",
        content: "# Should be Owner-only\n",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);

    await expect(
      controller.handleBridgeRequest(token, { operation: "commit" }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);

    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "read",
        path: "artifact://Alice/report",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);
  });

  test("keeps Project Memory read and grep available to Workers", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const readResult = {
      status: "succeeded" as const,
      operation: "document" as const,
      mode: "read" as const,
      path: "FlowMemory/notes.md",
      content: "line 101\n",
      startLine: 101,
      lineCount: 1,
      totalLines: 101,
      totalBytes: 900,
      truncated: true,
    };
    vi.mocked(host.documents.execute).mockResolvedValue(readResult);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerWorkerToken(controller);

    expect(WORKER_MCP_TOOL_NAMES).toContain("document");
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "read",
        path: "FlowMemory/notes.md",
        startLine: 101,
        lineCount: 1,
      }),
    ).resolves.toEqual(readResult);
    expect(host.documents.execute).toHaveBeenCalledWith({
      projectId: project.id,
      ownerId: "owner-a",
      body: {
        operation: "document",
        mode: "read",
        path: "FlowMemory/notes.md",
        startLine: 101,
        lineCount: 1,
      },
      stage: "execute",
    });

    vi.mocked(host.documents.execute).mockResolvedValueOnce(readResult);
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "read",
        path: "memory://notes.md",
      }),
    ).resolves.toEqual(readResult);
    expect(host.documents.execute).toHaveBeenLastCalledWith({
      projectId: project.id,
      ownerId: "owner-a",
      body: {
        operation: "document",
        mode: "read",
        path: "memory://notes.md",
      },
      stage: "execute",
    });

    const grepResult = {
      status: "succeeded" as const,
      operation: "document" as const,
      mode: "grep" as const,
      path: "FlowMemory/notes.md",
      output: "match\n",
    };
    vi.mocked(host.documents.execute).mockResolvedValueOnce(grepResult);
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "grep",
        path: "FlowMemory/notes.md",
        pattern: "match",
      }),
    ).resolves.toEqual(grepResult);

    vi.mocked(host.documents.execute).mockResolvedValueOnce(grepResult);
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "grep",
        path: "memory://notes.md",
        pattern: "match",
      }),
    ).resolves.toEqual(grepResult);

    vi.mocked(host.documents.execute).mockResolvedValueOnce(readResult);
    await expect(
      controller.handleBridgeRequest(token, {
        operation: "document",
        mode: "read",
        path: "AGENTS.md",
      }),
    ).resolves.toEqual(readResult);
  });

  test("routes marker-based document modify only through Owner access", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const replacementResult = {
      status: "succeeded" as const,
      operation: "document" as const,
      mode: "modify" as const,
      path: "FlowMemory/notes.md",
    };
    vi.mocked(host.documents.execute).mockResolvedValue(replacementResult);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const ownerToken = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(ownerToken, {
        operation: "document",
        mode: "modify",
        path: "FlowMemory/notes.md",
        startLine: 2,
        confirmPrefix: "start",
        endLine: 3,
        endSuffix: "finish",
        content: "new content",
      }),
    ).resolves.toEqual(replacementResult);
    expect(host.documents.execute).toHaveBeenCalledWith({
      projectId: project.id,
      ownerId: "owner-a",
      body: {
        operation: "document",
        mode: "modify",
        path: "FlowMemory/notes.md",
        startLine: 2,
        confirmPrefix: "start",
        endLine: 3,
        endSuffix: "finish",
        content: "new content",
      },
      stage: "execute",
    });

    const workerToken = registerWorkerToken(controller);
    await expect(
      controller.handleBridgeRequest(workerToken, {
        operation: "document",
        mode: "modify",
        path: "FlowMemory/notes.md",
        startLine: 2,
        confirmPrefix: "start",
        endLine: 3,
        endSuffix: "finish",
        content: "new content",
      }),
    ).rejects.toBeInstanceOf(McpUnauthorizedError);
  });

  test("routes explicit Memory commit through the Owner binding", async () => {
    const project = createWorkerProject();
    const host = createHost(project);
    const commitResult = {
      status: "succeeded" as const,
      operation: "commit" as const,
      commitHash: "abc123",
      message: "Project Memory changes committed to main as abc123",
    };
    host.memory.commit = vi.fn(async () => commitResult);
    const controller = new McpBridgeController(
      host,
      "http://127.0.0.1:9999/api/internal/mcp",
    );
    const token = registerOwnerToken(controller);

    await expect(
      controller.handleBridgeRequest(token, { operation: "commit" }),
    ).resolves.toEqual(commitResult);
    expect(host.memory.commit).toHaveBeenCalledWith(project.id);
  });
});
