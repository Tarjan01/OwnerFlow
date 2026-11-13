import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type {
  Agent,
  BrowserState,
  Conversation,
  Project,
  TemporarySession,
  Worker,
} from "@ownerflow/shared";
import { Coordinator, type AppServerTransport } from "./coordinator";
import type { AppServerHandlers } from "./app-server/client";
import { CoordinatorLogger } from "./diagnostics/logger";

let approvalDataDir = "";
let previousApprovalDataDir: string | undefined;

beforeEach(async () => {
  approvalDataDir = await mkdtemp(
    join(tmpdir(), "ownerflow-approval-runtime-"),
  );
  previousApprovalDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = approvalDataDir;
});

afterEach(async () => {
  if (previousApprovalDataDir === undefined) {
    delete process.env.OWNERFLOW_DATA_DIR;
  } else {
    process.env.OWNERFLOW_DATA_DIR = previousApprovalDataDir;
  }
  await rm(approvalDataDir, { recursive: true, force: true });
});

class ApprovalTransport implements AppServerTransport {
  readonly responses: Array<{ id: string | number; result: unknown }> = [];
  responseError?: Error;
  beforeRespond?: (
    id: string | number,
    result: unknown,
  ) => void | Promise<void>;

  async initialize(): Promise<unknown> {
    return {};
  }

  async request<T = unknown>(): Promise<T> {
    throw new Error("Unexpected app-server request");
  }

  async notify(): Promise<void> {}

  async respond(id: string | number, result: unknown): Promise<void> {
    if (this.responseError) {
      throw this.responseError;
    }
    await this.beforeRespond?.(id, result);
    this.responses.push({ id, result });
  }

  async reject(): Promise<void> {}

  stop(): void {}
}

function workerFixture(
  id: string,
  name: string,
  threadId: string,
  conversationId: string,
  ownerId: string,
): { agent: Agent; worker: Worker; conversation: Conversation } {
  const conversation: Conversation = {
    id: conversationId,
    kind: "worker",
    title: name,
    origin: "live",
    agentId: id,
    messages: [],
    timelineItems: [],
  };
  const worker: Worker = {
    id,
    ownerId,
    clientCreateWorkerId: "create-" + id,
    name,
    task: "task",
    prompt: "prompt",
    presetId: "research-worker",
    model: "model",
    threadId,
    workspaceAccess: "read-only",
    status: "Action required",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const agent: Agent = {
    id,
    kind: "worker",
    name,
    prompt: worker.prompt,
    presetId: worker.presetId,
    model: worker.model,
    status: worker.status,
    origin: "live",
    conversationId,
    parentOwnerId: ownerId,
    task: worker.task,
    workspaceAccess: worker.workspaceAccess,
    threadId,
  };
  return { agent, worker, conversation };
}

function approvalRequest(id: number, threadId: string, turnId: string) {
  return {
    id,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId,
      turnId,
      itemId: "command-" + String(id),
      startedAtMs: 1,
      command: "curl https://example.test",
      cwd: "/worktree",
      availableDecisions: ["accept", "decline"],
    },
  };
}

function createApprovalRuntime(): {
  runtime: Coordinator;
  transport: ApprovalTransport;
  handlers: AppServerHandlers;
  projectId: string;
  logs: Array<Record<string, unknown>>;
} {
  const ownerId = "owner";
  const ownerConversation: Conversation = {
    id: "owner-conversation",
    kind: "owner",
    title: "Owner",
    origin: "live",
    agentId: ownerId,
    messages: [],
    timelineItems: [],
  };
  const owner: Agent = {
    id: ownerId,
    kind: "owner",
    name: "Owner",
    prompt: "prompt",
    status: "Idle",
    origin: "live",
    conversationId: ownerConversation.id,
    threadId: "owner-thread",
  };
  const first = workerFixture(
    "worker-1",
    "Theodore",
    "thread-1",
    "worker-1-conversation",
    ownerId,
  );
  const second = workerFixture(
    "worker-2",
    "William",
    "thread-2",
    "worker-2-conversation",
    ownerId,
  );
  const projectId = "project";
  const project: Project = {
    id: projectId,
    name: "Project",
    repoPath: "/project",
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [ownerConversation, first.conversation, second.conversation],
    agents: [owner, first.agent, second.agent],
    workers: [first.worker, second.worker],
    ownerRequests: [],
  };
  const transport = new ApprovalTransport();
  const logs: Array<Record<string, unknown>> = [];
  const runtime = new Coordinator({
    createAppServer: () => transport,
    logger: new CoordinatorLogger({
      writeLine: async (_path, line) => {
        logs.push(JSON.parse(line.trim()) as Record<string, unknown>);
      },
    }),
  });
  const privateRuntime = runtime as unknown as {
    state: BrowserState;
    appServer: AppServerTransport | null;
    createAppServerHandlers: () => AppServerHandlers;
  };
  privateRuntime.state = {
    revision: 0,
    runtime: { status: "ready", message: "ready" },
    projects: [project],
    activeProjectId: projectId,
    temporarySessions: [],
  };
  privateRuntime.appServer = transport;
  return {
    runtime,
    transport,
    handlers: privateRuntime.createAppServerHandlers(),
    projectId,
    logs,
  };
}

async function flushRouter(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function flushAutoApproval(): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await flushRouter();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

test("routes Worker approval responses by originating request and clears only that action", async () => {
  const { runtime, transport, handlers, projectId } = createApprovalRuntime();

  handlers.onRequest(approvalRequest(1, "thread-1", "turn-1"));
  handlers.onRequest(approvalRequest(2, "thread-2", "turn-2"));
  await flushAutoApproval();

  const stateAfterRequests = runtime.snapshot();
  const projectAfterRequests = stateAfterRequests.projects.find(
    (project) => project.id === projectId,
  );
  expect(
    projectAfterRequests?.conversations
      .filter((conversation) => conversation.kind === "worker")
      .map((conversation) => conversation.timelineItems?.[0]?.id),
  ).toEqual(["1", "2"]);

  await expect(
    runtime.respondAction("1", {
      actionKind: "item/commandExecution/requestApproval",
      response: { decision: "accept" },
    }),
  ).resolves.toMatchObject({ actionId: "1", accepted: true });
  expect(transport.responses).toEqual([
    { id: 1, result: { decision: "accept" } },
  ]);
  expect(
    runtime.snapshot().projects[0]?.conversations[1]?.timelineItems?.[0],
  ).toMatchObject({ id: "1", status: "responding" });

  handlers.onNotification({
    method: "serverRequest/resolved",
    params: { requestId: 1 },
  });
  await flushAutoApproval();
  handlers.onNotification({
    method: "thread/status/changed",
    params: { threadId: "thread-1", status: { type: "idle" } },
  });
  await flushAutoApproval();

  const pendingActionIds = Array.from(
    (
      runtime as unknown as {
        pendingActionsByActionId: Map<string, unknown>;
      }
    ).pendingActionsByActionId.keys(),
  );
  expect(pendingActionIds).toEqual(["2"]);

  expect(
    runtime.snapshot().projects[0]?.conversations[1]?.timelineItems?.[0],
  ).toMatchObject({ id: "1", status: "resolved" });
  expect(runtime.snapshot().projects[0]?.agents[1]).toMatchObject({
    id: "worker-1",
    status: "Idle",
  });
  expect(runtime.snapshot().projects[0]?.agents[2]).toMatchObject({
    id: "worker-2",
    status: "Action required",
  });
  await expect(
    runtime.respondAction("1", {
      actionKind: "item/commandExecution/requestApproval",
      response: { decision: "decline" },
    }),
  ).resolves.toMatchObject({
    actionId: "1",
    accepted: false,
    error: "Action not found",
  });

  await expect(
    runtime.respondAction("2", {
      actionKind: "item/commandExecution/requestApproval",
      response: { decision: "decline" },
    }),
  ).resolves.toMatchObject({ actionId: "2", accepted: true });
  expect(transport.responses).toEqual([
    { id: 1, result: { decision: "accept" } },
    { id: 2, result: { decision: "decline" } },
  ]);
});

test("automatically accepts a matching command only when the provider allows accept", async () => {
  const { runtime, transport, handlers, projectId } = createApprovalRuntime();

  handlers.onRequest({
    id: 17,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "command-17",
      startedAtMs: 1,
      command: "git status --short",
      availableDecisions: ["decline"],
    },
  });
  await flushAutoApproval();
  expect(transport.responses).toEqual([]);
  expect(
    runtime.snapshot().projects.find((project) => project.id === projectId)
      ?.conversations[1]?.timelineItems?.[0],
  ).toMatchObject({ status: "pending" });

  handlers.onRequest({
    id: 18,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "command-18",
      startedAtMs: 1,
      command: "git -C /tmp/repo status --short",
      availableDecisions: ["accept", "decline"],
    },
  });
  await flushAutoApproval();
  expect(transport.responses).toEqual([
    { id: 18, result: { decision: "accept" } },
  ]);
  expect(
    runtime
      .snapshot()
      .projects.find((project) => project.id === projectId)
      ?.conversations[1]?.timelineItems?.find((item) => item.id === "18"),
  ).toMatchObject({ status: "responding" });
});

test("automatically declines with a local warning and leaves the provider payload reason-free", async () => {
  const { runtime, transport, handlers, projectId, logs } =
    createApprovalRuntime();
  const privateRuntime = runtime as unknown as {
    approvalRulesCatalog: {
      replace(rules: unknown[]): Promise<unknown>;
    };
  };
  await privateRuntime.approvalRulesCatalog.replace([
    {
      id: "deny-command",
      kind: "command",
      pattern: "^git\\s+status$",
      decision: "decline",
      reason: "Repository status is not allowed in this test",
    },
  ]);
  transport.beforeRespond = (requestId) => {
    handlers.onNotification({
      method: "serverRequest/resolved",
      params: { requestId },
    });
  };

  handlers.onRequest({
    id: 19,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "command-19",
      startedAtMs: 1,
      command: "git status",
      availableDecisions: ["accept", "decline"],
    },
  });
  await flushAutoApproval();

  expect(transport.responses).toEqual([
    { id: 19, result: { decision: "decline" } },
  ]);
  expect(transport.responses[0]?.result).not.toHaveProperty("reason");
  const conversation = runtime
    .snapshot()
    .projects.find((project) => project.id === projectId)?.conversations[1];
  expect(conversation?.timelineItems).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "activity",
        activityType: "warning",
        title: "Automatically declined",
        body: "Repository status is not allowed in this test",
      }),
    ]),
  );
  expect(
    conversation?.timelineItems?.find((item) => item.id === "19"),
  ).toMatchObject({ kind: "action", status: "resolved" });
  expect(logs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        event: "approval.auto.declined",
        appServerRequestId: "19",
      }),
    ]),
  );
});

test("does not claim automatic decline when the provider response throws", async () => {
  const { runtime, transport, handlers, projectId, logs } =
    createApprovalRuntime();
  const privateRuntime = runtime as unknown as {
    approvalRulesCatalog: {
      replace(rules: unknown[]): Promise<unknown>;
    };
  };
  await privateRuntime.approvalRulesCatalog.replace([
    {
      id: "deny-command",
      kind: "command",
      pattern: "^git\\s+status$",
      decision: "decline",
      reason: "Repository status is not allowed in this test",
    },
  ]);
  transport.responseError = new Error("Provider response failed");

  handlers.onRequest({
    id: 20,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "command-20",
      startedAtMs: 1,
      command: "git status",
      availableDecisions: ["accept", "decline"],
    },
  });
  await flushAutoApproval();

  const conversation = runtime
    .snapshot()
    .projects.find((project) => project.id === projectId)?.conversations[1];
  expect(
    conversation?.timelineItems?.some(
      (item) =>
        item.kind === "activity" && item.id === "approval-auto-declined:20",
    ),
  ).toBe(false);
  expect(logs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        event: "approval.auto.respond.failed",
        severity: "error",
        appServerRequestId: "20",
        detail: "Provider response failed",
      }),
    ]),
  );
  expect(logs.some((entry) => entry.event === "approval.auto.declined")).toBe(
    false,
  );
});

test("does not claim automatic decline when the action resolved before response", async () => {
  const { runtime, transport, handlers, projectId, logs } =
    createApprovalRuntime();
  const privateRuntime = runtime as unknown as {
    approvalRulesCatalog: {
      replace(rules: unknown[]): Promise<unknown>;
    };
  };
  await privateRuntime.approvalRulesCatalog.replace([
    {
      id: "deny-command",
      kind: "command",
      pattern: "^git\\s+status$",
      decision: "decline",
      reason: "Repository status is not allowed in this test",
    },
  ]);

  handlers.onRequest({
    id: 21,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "command-21",
      startedAtMs: 1,
      command: "git status",
      availableDecisions: ["accept", "decline"],
    },
  });
  handlers.onNotification({
    method: "serverRequest/resolved",
    params: { requestId: 21 },
  });
  await flushAutoApproval();

  const conversation = runtime
    .snapshot()
    .projects.find((project) => project.id === projectId)?.conversations[1];
  expect(transport.responses).toEqual([]);
  expect(
    conversation?.timelineItems?.some(
      (item) =>
        item.kind === "activity" && item.id === "approval-auto-declined:21",
    ),
  ).toBe(false);
  expect(logs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        event: "approval.auto.respond.failed",
        severity: "warn",
        appServerRequestId: "21",
        detail: "Action not found",
      }),
    ]),
  );
  expect(logs.some((entry) => entry.event === "approval.auto.declined")).toBe(
    false,
  );
});

test("writes a successful decline warning to the captured Temporary conversation", async () => {
  const { runtime, transport, handlers, logs } = createApprovalRuntime();
  const privateRuntime = runtime as unknown as {
    state: BrowserState;
    approvalRulesCatalog: {
      replace(rules: unknown[]): Promise<unknown>;
    };
  };
  const temporarySession: TemporarySession = {
    id: "temporary-1",
    title: "Temporary",
    threadId: "temporary-thread",
    scratchPath: "/tmp/temporary-1",
    presetKind: "owner",
    presetId: "owner-default",
    model: "model",
    permissions: { network: false, localRead: false, localWrite: false },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    open: true,
    status: "Running",
    activeTurnId: "turn-22",
    conversation: {
      id: "temporary-conversation",
      kind: "temporary",
      title: "Temporary",
      origin: "live",
      messages: [],
      timelineItems: [],
    },
  };
  privateRuntime.state = {
    ...privateRuntime.state,
    temporarySessions: [temporarySession],
  };
  await privateRuntime.approvalRulesCatalog.replace([
    {
      id: "deny-command",
      kind: "command",
      pattern: "^git\\s+status$",
      decision: "decline",
      reason: "Repository status is not allowed in this test",
    },
  ]);
  transport.beforeRespond = (requestId) => {
    handlers.onNotification({
      method: "serverRequest/resolved",
      params: { requestId, threadId: "temporary-thread" },
    });
  };

  handlers.onRequest({
    id: 22,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "temporary-thread",
      turnId: "turn-22",
      itemId: "command-22",
      startedAtMs: 1,
      command: "git status",
      availableDecisions: ["accept", "decline"],
    },
  });
  await flushAutoApproval();

  expect(transport.responses).toEqual([
    { id: 22, result: { decision: "decline" } },
  ]);
  const session = runtime
    .snapshot()
    .temporarySessions?.find((entry) => entry.id === "temporary-1");
  expect(session?.conversation.timelineItems).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "activity",
        activityType: "warning",
        title: "Automatically declined",
        body: "Repository status is not allowed in this test",
      }),
    ]),
  );
  expect(
    session?.conversation.timelineItems?.find(
      (item) => item.id === "temporary-1:22",
    ),
  ).toMatchObject({ kind: "action", status: "resolved" });
  expect(logs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        event: "approval.auto.declined",
        appServerRequestId: "22",
      }),
    ]),
  );
});
