import { expect, test } from "vitest";
import type {
  Agent,
  BrowserState,
  Conversation,
  Project,
  Worker,
} from "@ownerflow/shared";
import { Coordinator, type AppServerTransport } from "./coordinator";
import type { AppServerHandlers } from "./app-server/client";
import { CoordinatorLogger } from "./diagnostics/logger";

class ApprovalTransport implements AppServerTransport {
  readonly responses: Array<{ id: string | number; result: unknown }> = [];

  async initialize(): Promise<unknown> {
    return {};
  }

  async request<T = unknown>(): Promise<T> {
    throw new Error("Unexpected app-server request");
  }

  async notify(): Promise<void> {}

  async respond(id: string | number, result: unknown): Promise<void> {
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
  const runtime = new Coordinator({
    createAppServer: () => transport,
    logger: new CoordinatorLogger({ writeLine: async () => undefined }),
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
  };
}

async function flushRouter(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

test("routes Worker approval responses by originating request and clears only that action", async () => {
  const { runtime, transport, handlers, projectId } = createApprovalRuntime();

  handlers.onRequest(approvalRequest(1, "thread-1", "turn-1"));
  handlers.onRequest(approvalRequest(2, "thread-2", "turn-2"));
  await flushRouter();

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
  await flushRouter();
  handlers.onNotification({
    method: "thread/status/changed",
    params: { threadId: "thread-1", status: { type: "idle" } },
  });
  await flushRouter();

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
