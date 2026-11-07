import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Agent,
  BrowserState,
  Conversation,
  PersistedStateV1,
  Project,
  Worker,
} from "@ownerflow/shared";
import { afterEach, expect, test } from "vitest";
import { Coordinator, type AppServerTransport } from "../coordinator";
import { OWNERFLOW_WORKER_CONTEXT_KEY } from "./applicationContext";

class TestTransport implements AppServerTransport {
  readonly requestCalls: Array<{ method: string; params: unknown }> = [];
  private turnNumber = 0;

  async initialize(): Promise<unknown> {
    return {};
  }

  async request<T = unknown>(method: string, params: unknown): Promise<T> {
    this.requestCalls.push({ method, params });
    this.turnNumber += 1;
    return (
      method === "turn/steer"
        ? { turnId: `turn-${this.turnNumber}` }
        : {
            turn: {
              id: `turn-${this.turnNumber}`,
              status: "inProgress",
              items: [],
            },
          }
    ) as T;
  }

  async notify(): Promise<void> {}
  async respond(): Promise<void> {}
  async reject(): Promise<void> {}
  stop(): void {}
}

function createOwner(): Agent {
  return {
    id: "owner-a",
    kind: "owner",
    name: "Backend Owner",
    prompt: "Private Owner prompt",
    model: "gpt-5",
    status: "Active",
    origin: "live",
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    worktreePath: "/work/owner-a",
  };
}

function createWorker(ownerId: string, id: string, name: string): Worker {
  return {
    id,
    ownerId,
    clientCreateWorkerId: `create-${id}`,
    name,
    task: `${name} task summary`,
    prompt: `Private ${name} prompt`,
    presetId: "research-worker",
    model: "gpt-5",
    threadId: `thread-${id}`,
    workspaceAccess: "read-only",
    status: "Idle",
    createdAt: "2026-10-24T10:00:00.000Z",
  };
}

function createWorkerAgent(worker: Worker, owner: Agent): Agent {
  return {
    id: worker.id,
    kind: "worker",
    name: worker.name,
    prompt: worker.prompt,
    status: worker.status,
    origin: "live",
    conversationId: `${worker.id}-conversation`,
    parentOwnerId: owner.id,
    task: worker.task,
    presetId: worker.presetId,
    model: worker.model,
    effort: "medium",
    workspaceAccess: worker.workspaceAccess,
    threadId: worker.threadId,
  };
}

function createProject(): Project {
  const owner = createOwner();
  const worker = createWorker(owner.id, "worker-a", "Research Worker");
  const otherOwnerWorker = createWorker(
    "owner-other",
    "worker-other",
    "Other Owner Worker",
  );
  const ownerConversation: Conversation = {
    id: owner.conversationId,
    kind: "owner",
    title: owner.name,
    origin: "live",
    agentId: owner.id,
    messages: [],
    timelineItems: [],
  };
  return {
    id: "project-a",
    name: "OwnerFlow",
    repoPath: "/work/ownerflow",
    origin: "live",
    badge: "Live",
    selection: { kind: "conversation", conversationId: ownerConversation.id },
    memory: [
      {
        id: "memory-a",
        type: "document",
        name: "AGENTS.md",
        title: "Project guidance",
        path: "AGENTS.md",
        markdown: "Private full Memory content",
        loadState: "loaded",
        origin: "live",
      },
    ],
    expandedFolderIds: [],
    conversations: [
      ownerConversation,
      ...[worker, otherOwnerWorker].map((entry) => ({
        id: `${entry.id}-conversation`,
        kind: "worker" as const,
        title: entry.name,
        origin: "live" as const,
        agentId: entry.id,
        messages: [],
        timelineItems: [],
      })),
    ],
    agents: [
      owner,
      createWorkerAgent(worker, owner),
      createWorkerAgent(otherOwnerWorker, owner),
    ],
    workers: [worker, otherOwnerWorker],
    ownerRequests: [],
  };
}

function requestContext(transport: TestTransport, method: string) {
  const call = transport.requestCalls.find((entry) => entry.method === method);
  if (!call || typeof call.params !== "object" || call.params === null) {
    throw new Error(`${method} request was not sent`);
  }
  return (call.params as Record<string, unknown>).additionalContext as
    Record<string, { kind: string; value: string }> | undefined;
}

let dataDir: string | undefined;
let previousDataDir: string | undefined;

afterEach(async () => {
  if (previousDataDir === undefined) {
    delete process.env.OWNERFLOW_DATA_DIR;
  } else {
    process.env.OWNERFLOW_DATA_DIR = previousDataDir;
  }
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
  dataDir = undefined;
  previousDataDir = undefined;
});

test("adds application context to Owner start and steer requests but not Worker requests", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ownerflow-owner-context-"));
  previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataDir;
  const transport = new TestTransport();
  const coordinator = new Coordinator({
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => {},
  });
  const internals = coordinator as unknown as {
    state: BrowserState;
    persistedState: PersistedStateV1;
    appServer: AppServerTransport;
  };
  const project = createProject();
  internals.state = {
    revision: 0,
    runtime: { status: "ready", message: "Coordinator ready" },
    projects: [project],
    activeProjectId: project.id,
    temporarySessions: [],
  };
  internals.persistedState = { version: 1, projects: [] };
  internals.appServer = transport;

  try {
    await coordinator.sendMessage(
      "owner-a",
      {
        clientUserMessageId: "owner-start",
        body: "Start request",
      },
      { dispatchQueued: true },
    );
    const startContext = requestContext(transport, "turn/start");
    expect(startContext).toBeDefined();
    expect(Object.keys(startContext ?? {})).toEqual([
      OWNERFLOW_WORKER_CONTEXT_KEY,
    ]);
    expect(startContext?.[OWNERFLOW_WORKER_CONTEXT_KEY]).toMatchObject({
      kind: "application",
    });
    expect(startContext?.[OWNERFLOW_WORKER_CONTEXT_KEY]?.value).toContain(
      "Research Worker [Idle] (Research Worker): Research Worker task summary",
    );
    expect(startContext?.[OWNERFLOW_WORKER_CONTEXT_KEY]?.value).not.toContain(
      "Other Owner Worker",
    );
    expect(startContext?.[OWNERFLOW_WORKER_CONTEXT_KEY]?.value).not.toContain(
      "Private full Memory content",
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    await coordinator.sendMessage("owner-a", {
      clientUserMessageId: "owner-steer",
      body: "Steer request",
      dispatchMode: "steer",
    });
    const steerContext = requestContext(transport, "turn/steer");
    expect(steerContext).toBeDefined();
    expect(steerContext?.[OWNERFLOW_WORKER_CONTEXT_KEY]).toMatchObject({
      kind: "application",
    });
    expect(steerContext?.[OWNERFLOW_WORKER_CONTEXT_KEY]?.value).toContain(
      "Owner: Backend Owner [Running]",
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    await coordinator.sendMessage(
      "worker-a",
      {
        clientUserMessageId: "worker-start",
        body: "Worker request",
      },
      { dispatchQueued: true },
    );
    const workerStart = transport.requestCalls
      .filter((entry) => entry.method === "turn/start")
      .at(-1);
    expect(workerStart?.params).not.toHaveProperty("additionalContext");
  } finally {
    await coordinator.shutdown();
  }
});
