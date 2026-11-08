import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Agent,
  BrowserState,
  Conversation,
  PersistedStateV1,
  PersistedOwnerV1,
  PersistedWorkerV1,
  PersistedTemporarySessionV1,
  Project,
  TemporarySession,
  Worker,
  WorkerPreset,
} from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";
import { Coordinator, type AppServerTransport } from "../coordinator";
import { AppServerRequestError } from "../app-server/client";
import { removePersistedWorker } from "../worker/closeState";
import { TemporaryDocumentStore } from "../storage/temporaryDocuments";
import type { MessageDispatchController } from "../messaging/dispatch";
import type { CompactionController } from "./compaction";

class TestTransport implements AppServerTransport {
  readonly requestCalls: Array<{ method: string; params: unknown }> = [];
  private turnNumber = 0;
  response?: (method: string, params: unknown) => Promise<unknown>;

  async initialize(): Promise<unknown> {
    return {};
  }

  async request<T = unknown>(method: string, params: unknown): Promise<T> {
    this.requestCalls.push({ method, params });
    if (this.response) {
      return (await this.response(method, params)) as T;
    }
    if (method === "thread/compact/start") {
      return {} as T;
    }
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

function createAdditionalOwner(): Agent {
  return {
    ...createOwner(),
    id: "owner-b",
    name: "Second Owner",
    status: "Idle",
    conversationId: "owner-b-conversation",
    threadId: "thread-owner-b",
    worktreePath: "/work/owner-b",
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

function requestContext(transport: TestTransport, method: string, index = 0) {
  const call = transport.requestCalls.filter(
    (entry) => entry.method === method,
  )[index];
  if (!call || typeof call.params !== "object" || call.params === null) {
    throw new Error(`${method} request was not sent`);
  }
  return (call.params as Record<string, unknown>).additionalContext as
    Record<string, { kind: string; value: string }> | undefined;
}

let dataDir: string | undefined;
let previousDataDir: string | undefined;
const coordinators: Coordinator[] = [];

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function harness(
  options: {
    persistedState?: PersistedStateV1;
    write?: (state: PersistedStateV1) => Promise<void>;
    additionalOwners?: Agent[];
  } = {},
) {
  if (!dataDir) {
    dataDir = await mkdtemp(join(tmpdir(), "ownerflow-owner-context-"));
    previousDataDir = process.env.OWNERFLOW_DATA_DIR;
    process.env.OWNERFLOW_DATA_DIR = dataDir;
  }
  const project = createProject();
  for (const owner of options.additionalOwners ?? []) {
    project.agents.push(owner);
    project.conversations.push({
      id: owner.conversationId,
      kind: "owner",
      title: owner.name,
      origin: "live",
      agentId: owner.id,
      messages: [],
      timelineItems: [],
    });
  }
  let durableState: PersistedStateV1 = structuredClone(
    options.persistedState ?? {
      version: 1,
      projects: [
        {
          id: project.id,
          name: project.name,
          repoRoot: project.repoPath,
          gitCommonDir: project.repoPath + "/.git",
          importedAt: "2026-11-08T00:00:00.000Z",
          trust: "trusted",
          owners: [
            {
              id: "owner-a",
              clientCreateOwnerId: "create-owner-a",
              name: "Backend Owner",
              prompt: "Private Owner prompt",
              branch: "owner/backend",
              worktreePath: "/work/owner-a",
              threadId: "thread-owner-a",
            },
          ],
        },
      ],
    },
  );
  if (options.additionalOwners?.length) {
    const persistedProject = durableState.projects.find(
      (entry) => entry.id === project.id,
    );
    for (const owner of options.additionalOwners) {
      persistedProject?.owners.push({
        id: owner.id,
        clientCreateOwnerId: `create-${owner.id}`,
        name: owner.name,
        prompt: owner.prompt,
        branch: `owner/${owner.id}`,
        worktreePath: owner.worktreePath ?? `/work/${owner.id}`,
        threadId: owner.threadId ?? `thread-${owner.id}`,
      });
    }
  }
  const transport = new TestTransport();
  const coordinator = new Coordinator({
    persistedStateReader: async () => structuredClone(durableState),
    persistedStateWriter: async (state) => {
      await options.write?.(state);
      durableState = structuredClone(state);
    },
  });
  coordinators.push(coordinator);
  const internals = coordinator as unknown as {
    state: BrowserState;
    persistedState: PersistedStateV1;
    appServer: AppServerTransport;
    appServerRouter: {
      handleNotification(message: Record<string, unknown>): Promise<void>;
      createHandlers(): {
        onNotification(message: Record<string, unknown>): void;
        onProtocolError(detail: string): void;
      };
    };
    workerController: {
      enqueueWorkerOperation<T>(
        workerId: string,
        operation: () => Promise<T> | T,
      ): Promise<T>;
    };
    applyThreadSnapshot(
      projectId: string,
      ownerId: string,
      thread: Record<string, unknown>,
      recoveryFailed: boolean,
    ): void;
    messageDispatchController: MessageDispatchController;
    enqueueWorkerMessageToOwner(input: {
      projectId: string;
      ownerId: string;
      workerId: string;
      messageId: string;
      body: string;
      artifactReferences?: string[];
    }): Promise<void>;
    persistStateUpdate(
      updater: (state: PersistedStateV1) => PersistedStateV1,
    ): Promise<void>;
    compactionController: CompactionController;
    workerPresetCatalog: { list(): Promise<WorkerPreset[]> };
    refreshProjectGitStatus(projectId: string): Promise<Project>;
    persistCompactionMarker(
      projectId: string,
      marker: Record<string, unknown>,
    ): Promise<void>;
  };
  internals.state = {
    revision: 0,
    runtime: { status: "ready", message: "Coordinator ready" },
    projects: [project],
    activeProjectId: project.id,
    temporarySessions: [],
  };
  internals.persistedState = structuredClone(durableState);
  internals.appServer = transport;
  internals.refreshProjectGitStatus = vi.fn(
    async () => internals.state.projects[0],
  );
  const owner = (): PersistedOwnerV1 =>
    internals.persistedState.projects[0].owners[0];
  const liveOwner = (): Agent => internals.state.projects[0].agents[0];
  const handlers = internals.appServerRouter.createHandlers();
  const emitNotification = (
    method: string,
    params: Record<string, unknown>,
    threadId = "thread-owner-a",
  ) =>
    handlers.onNotification({
      method,
      params: { threadId, ...params },
    });
  const idle = () => {
    Object.assign(liveOwner(), {
      status: "Idle",
      activeTurnId: undefined,
      runtimeError: undefined,
    });
  };
  const compactItem = (
    id: string,
    completed = true,
    threadId = "thread-owner-a",
    turnId = liveOwner().activeTurnId ?? "compaction-turn",
  ) =>
    internals.appServerRouter.handleNotification({
      method: completed ? "item/completed" : "item/started",
      params: {
        threadId,
        turnId,
        item: { type: "contextCompaction", id },
      },
    });
  const turn = (
    id: string,
    completed = false,
    threadId = "thread-owner-a",
    status = completed ? "completed" : "inProgress",
  ) =>
    internals.appServerRouter.handleNotification({
      method: completed ? "turn/completed" : "turn/started",
      params: {
        threadId,
        turn: { id, status, items: [] },
      },
    });
  const send = async (id: string) => {
    const result = await coordinator.sendMessage(
      "owner-a",
      {
        clientUserMessageId: id,
        body: id,
      },
      { dispatchQueued: true },
    );
    await flush();
    return result;
  };
  return {
    coordinator,
    transport,
    internals,
    owner,
    liveOwner,
    idle,
    send,
    compactItem,
    turn,
    emitNotification,
    onProtocolError: handlers.onProtocolError,
    get durableState() {
      return structuredClone(durableState);
    },
  };
}

afterEach(async () => {
  for (const coordinator of coordinators.splice(0)) {
    await coordinator.shutdown();
  }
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

test("freezes the workflow and state once, with no ordinary steer or start refresh", async () => {
  const setup = await harness();
  const catalog = vi.spyOn(setup.internals.workerPresetCatalog, "list");
  await setup.send("first");
  const values = setup.owner().contextLifecycle!.snapshot!.values;
  const context = requestContext(setup.transport, "turn/start")!;
  expect(Object.values(context).map((entry) => entry.value)).toEqual(values);
  const text = values
    .map((value) => value.slice(value.indexOf("\n") + 1))
    .join("");
  const temporaryDocumentsPath = join(
    dataDir!,
    "projects",
    "project-a",
    "temporary-documents",
    "owners",
    "owner-a",
    "owner",
  );
  expect(text).toContain("Private Owner prompt");
  expect(text).toContain(
    `Temporary document directory: ${temporaryDocumentsPath}`,
  );
  expect(text.indexOf("Owner: Backend Owner")).toBeLessThan(
    text.indexOf("OwnerFlow application context"),
  );
  expect(text).toContain("Research Worker [Idle]");
  expect(text).not.toContain("Other Owner Worker");
  expect(text).not.toContain("Private full Memory content");
  const startParams = setup.transport.requestCalls.find(
    (call) => call.method === "turn/start",
  )?.params as Record<string, unknown>;
  expect(startParams.sandboxPolicy).toEqual({
    type: "workspaceWrite",
    writableRoots: ["/work/owner-a", temporaryDocumentsPath],
  });
  setup.internals.state.projects[0].workers![0].task = "Changed task";
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "steer",
    body: "steer",
    dispatchMode: "steer",
  });
  await flush();
  expect(requestContext(setup.transport, "turn/steer")).toBeUndefined();
  const steerParams = setup.transport.requestCalls.find(
    (call) => call.method === "turn/steer",
  )?.params as Record<string, unknown>;
  expect(steerParams.sandboxPolicy).toEqual({
    type: "workspaceWrite",
    writableRoots: ["/work/owner-a", temporaryDocumentsPath],
  });
  setup.idle();
  await setup.send("ordinary-start");
  expect(requestContext(setup.transport, "turn/start", 1)).toBeUndefined();
  expect(setup.owner().contextLifecycle!.snapshot!.values).toEqual(values);
  expect(catalog).toHaveBeenCalledTimes(1);
});

test("does not add Owner context to Worker requests or advance on Worker compaction", async () => {
  const setup = await harness();
  await setup.send("first");
  await setup.coordinator.sendMessage(
    "worker-a",
    {
      clientUserMessageId: "worker-start",
      body: "worker-start",
    },
    { dispatchQueued: true },
  );
  await flush();
  expect(requestContext(setup.transport, "turn/start", 1)).toBeUndefined();
  await setup.compactItem("worker-compact", true, "thread-worker-a");
  expect(setup.owner().contextLifecycle!.cycle).toBe(0);
});

test("direct Worker steer includes its own temporary-document sandbox root", async () => {
  const setup = await harness();
  const workerAgent = setup.internals.state.projects[0].agents.find(
    (agent) => agent.id === "worker-a",
  );
  if (!workerAgent) throw new Error("Worker agent fixture is missing");
  workerAgent.activeTurnId = "worker-turn";

  await setup.coordinator.sendMessage("worker-a", {
    clientUserMessageId: "worker-steer",
    body: "Add a note",
    dispatchMode: "steer",
  });

  const params = setup.transport.requestCalls.find(
    (call) => call.method === "turn/steer",
  )?.params as Record<string, unknown>;
  const temporaryDocumentsPath = join(
    dataDir!,
    "projects",
    "project-a",
    "temporary-documents",
    "owners",
    "owner-a",
    "workers",
    "worker-a",
  );
  const sandboxPolicy = params.sandboxPolicy as {
    writableRoots: string[];
  };

  expect(sandboxPolicy.writableRoots).toContain(temporaryDocumentsPath);
  expect(sandboxPolicy.writableRoots).not.toContain(
    join(
      dataDir!,
      "projects",
      "project-a",
      "temporary-documents",
      "owners",
      "owner-a",
      "owner",
    ),
  );
});

test.each([
  { dispatch: "steer", binding: "unbound" },
  { dispatch: "steer", binding: "matching" },
  { dispatch: "steer", binding: "nonmatching" },
  { dispatch: "start fallback", binding: "unbound" },
  { dispatch: "start fallback", binding: "matching" },
  { dispatch: "start fallback", binding: "nonmatching" },
])(
  "direct Owner $dispatch preserves legacy scratch payload and Inspector history when $binding",
  async ({ dispatch, binding }) => {
    const setup = await harness();
    const clientUserMessageId = `direct-${dispatch.replaceAll(" ", "-")}-${binding}`;
    const priorBinding =
      binding === "matching"
        ? clientUserMessageId
        : binding === "nonmatching"
          ? "bound-to-another-message"
          : undefined;
    const frozenValues = [
      "OwnerFlow context cycle=5; segment=1\nLegacy frozen Owner values",
    ];
    await setup.internals.persistStateUpdate((state) => ({
      ...state,
      projects: state.projects.map((project) =>
        project.id === "project-a"
          ? {
              ...project,
              owners: project.owners.map((owner) =>
                owner.id === "owner-a"
                  ? {
                      ...owner,
                      contextLifecycle: {
                        cycle: 5,
                        snapshot: {
                          frozenAt: "2026-11-08T00:00:00.000Z",
                          values: frozenValues,
                          ...(priorBinding
                            ? { clientUserMessageId: priorBinding }
                            : {}),
                        },
                      },
                    }
                  : owner,
              ),
            }
          : project,
      ),
    }));

    setup.liveOwner().activeTurnId = "turn-before-direct-send";
    const sendPromise = setup.coordinator.sendMessage(
      "owner-a",
      {
        clientUserMessageId,
        body: "Inspect this direct Owner message",
        dispatchMode: "steer",
      },
      { dispatchQueued: true },
    );
    if (dispatch === "start fallback") {
      setup.liveOwner().activeTurnId = undefined;
    }
    await sendPromise;

    const method = dispatch === "steer" ? "turn/steer" : "turn/start";
    const params = setup.transport.requestCalls.find(
      (call) => call.method === method,
    )?.params as Record<string, unknown>;
    const sentContext = params.additionalContext as
      Record<string, { kind: string; value: string }> | undefined;
    const scratchKey = "ownerflow-temporary-documents-cycle-5";
    const inspector = await setup.coordinator.getOwnerContext("owner-a");
    const inspectorScratch = inspector.applicationContext.records.find(
      (record) => record.label === scratchKey,
    );
    const currentOwner = setup.owner();
    const currentSnapshot = currentOwner.contextLifecycle?.snapshot;

    expect(currentSnapshot?.values).toEqual(frozenValues);
    if (binding === "nonmatching") {
      expect(sentContext).toBeUndefined();
      expect(currentSnapshot?.clientUserMessageId).toBe(priorBinding);
      expect(inspectorScratch).toBeUndefined();
      return;
    }

    expect(sentContext?.[scratchKey]).toMatchObject({ kind: "application" });
    expect(currentSnapshot?.clientUserMessageId).toBe(clientUserMessageId);
    expect(inspectorScratch).toMatchObject({
      source: "ownerflow-persisted",
      role: "application-context",
      temporalScope: "historical-exact",
      value: sentContext?.[scratchKey]?.value,
    });
    const exactAttempt = setup.durableState.userMessageAttempts?.find(
      (attempt) => attempt.wireRequestId === clientUserMessageId,
    );
    expect(exactAttempt?.additionalContext).toEqual(sentContext);
    expect(exactAttempt?.inputText).toBe(
      (params.input as Array<{ text: string }>)[0]?.text,
    );
  },
);

test("same-ID close retry removes scratch recreated by an intervening Worker dispatch", async () => {
  let rejectCloseCommit = true;
  const setup = await harness({
    write: async (state) => {
      const workerRemains = state.projects[0]?.workers?.some(
        (worker) => worker.id === "worker-a",
      );
      if (rejectCloseCommit && !workerRemains) {
        rejectCloseCommit = false;
        throw new Error("injected Worker close commit failure");
      }
    },
  });
  const worker: PersistedWorkerV1 = {
    id: "worker-a",
    clientCreateWorkerId: "create-worker-a",
    ownerId: "owner-a",
    name: "Research Worker",
    task: "Research Worker task summary",
    message: "Research Worker initial task",
    prompt: "Private Research Worker prompt",
    presetId: "research-worker",
    model: "gpt-5",
    threadId: "thread-worker-a",
    workspaceAccess: "read-only",
    createdAt: "2026-11-08T00:00:00.000Z",
  };
  await setup.internals.persistStateUpdate((state) => ({
    ...state,
    projects: state.projects.map((project) =>
      project.id === "project-a" ? { ...project, workers: [worker] } : project,
    ),
  }));
  const store = new TemporaryDocumentStore(dataDir!);
  const scratchPath = await store.prepareWorkerDirectory(
    "project-a",
    "owner-a",
    "worker-a",
  );
  const closeRequest = { clientCloseWorkerId: "close-worker-retry" };

  await expect(
    setup.coordinator.closeWorker("worker-a", closeRequest),
  ).rejects.toThrow("injected Worker close commit failure");
  await expect(access(scratchPath)).rejects.toThrow();
  expect(setup.durableState.projects[0].workers).toHaveLength(1);

  setup.transport.response = async (method) => {
    if (method === "turn/start") {
      throw new AppServerRequestError({ message: "Worker thread was deleted" });
    }
    return {};
  };
  await expect(
    setup.coordinator.sendMessage(
      "worker-a",
      {
        clientUserMessageId: "after-failed-close",
        body: "Dispatch after failed close",
      },
      { dispatchQueued: true },
    ),
  ).rejects.toThrow();
  await expect(access(scratchPath)).resolves.toBeUndefined();

  const response = await setup.coordinator.closeWorker(
    "worker-a",
    closeRequest,
  );

  expect(response.accepted).toBe(true);
  expect(setup.durableState.projects[0].workers ?? []).toHaveLength(0);
  expect(
    setup.internals.state.projects[0].workers?.some(
      (entry) => entry.id === "worker-a",
    ),
  ).toBe(false);
  await expect(access(scratchPath)).rejects.toThrow();
});

test("freezes at actual FIFO dispatch, not enqueue", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "running-turn";
  const result = await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "queued",
    body: "queued",
  });
  expect(result.outcome).toBe("queued");
  expect(setup.owner().contextLifecycle).toBeUndefined();
  setup.internals.state.projects[0].workers![0].task = "Latest before dispatch";
  setup.idle();
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    {
      kind: "agent",
      projectId: "project-a",
      agentId: "owner-a",
    },
  );
  await flush();
  expect(setup.owner().contextLifecycle!.snapshot!.values.join("")).toContain(
    "Latest before dispatch",
  );
  expect(setup.durableState.userMessageOutcomes?.[0].clientUserMessageId).toBe(
    "queued",
  );
});

test("one router echo projects every FIFO member live and after thread restore", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "previous-turn";
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "batch-first",
    body: "first body",
  });
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "batch-second",
    body: "second body",
  });
  expect(setup.durableState.queuedMessages).toHaveLength(2);

  let wireRequestId = "";
  setup.transport.response = async (method, rawParams) => {
    expect(method).toBe("turn/start");
    const params = rawParams as Record<string, unknown>;
    wireRequestId = params.clientUserMessageId as string;
    expect(wireRequestId).not.toBe("batch-first");
    expect(wireRequestId).not.toBe("batch-second");
    expect(
      ((params.input as Array<Record<string, unknown>>)[0]?.text as string) ??
        "",
    ).toBe("user: first body\nuser: second body");
    expect(setup.durableState.userMessageAttempts).toMatchObject([
      {
        wireRequestId,
        members: [
          { clientUserMessageId: "batch-first", body: "first body" },
          { clientUserMessageId: "batch-second", body: "second body" },
        ],
      },
    ]);
    expect(setup.durableState.queuedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          clientUserMessageId: "batch-first",
          latestAttemptId: wireRequestId,
          outcomeUnknown: true,
        }),
        expect.objectContaining({
          clientUserMessageId: "batch-second",
          latestAttemptId: wireRequestId,
          outcomeUnknown: true,
        }),
      ]),
    );
    expect(setup.owner().contextLifecycle?.snapshot?.clientUserMessageId).toBe(
      "batch-first",
    );
    await setup.internals.appServerRouter.handleNotification({
      method: "item/completed",
      params: {
        threadId: "thread-owner-a",
        turnId: "batch-turn",
        item: {
          id: "provider-batch-item",
          type: "userMessage",
          clientId: wireRequestId,
          content: [{ text: "user: first body\nuser: second body" }],
        },
      },
    });
    return {
      turn: { id: "batch-turn", status: "inProgress", items: [] },
    };
  };

  setup.idle();
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
  );
  await flush();
  const conversation = setup.internals.state.projects[0].conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  expect(conversation.messages).toMatchObject([
    { id: "batch-first", body: "first body", deliveryStatus: "sent" },
    { id: "batch-second", body: "second body", deliveryStatus: "sent" },
  ]);
  expect(
    conversation.messages.some(
      (message) => message.id === "provider-batch-item",
    ),
  ).toBe(false);
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(1);

  const restarted = await harness({ persistedState: setup.durableState });
  restarted.internals.applyThreadSnapshot(
    "project-a",
    "owner-a",
    {
      status: { type: "idle" },
      turns: [
        {
          id: "batch-turn",
          status: "completed",
          items: [
            {
              id: "provider-batch-item",
              type: "userMessage",
              clientId: wireRequestId,
              content: [{ text: "user: first body\nuser: second body" }],
            },
          ],
        },
      ],
    },
    false,
  );
  const restoredConversation =
    restarted.internals.state.projects[0].conversations.find(
      (entry) => entry.id === "owner-a-conversation",
    )!;
  expect(restoredConversation.messages).toMatchObject([
    { id: "batch-first", body: "first body" },
    { id: "batch-second", body: "second body" },
  ]);
  expect(
    restoredConversation.messages.filter(
      (message) => message.id === "provider-batch-item",
    ),
  ).toHaveLength(0);
});

test.each(["batch-second", "outside-batch"])(
  "a bound Owner context is attached only when its original member is selected (%s)",
  async (bindingMessageId) => {
    const setup = await harness();
    await setup.internals.persistStateUpdate((state) => ({
      ...state,
      projects: state.projects.map((project) =>
        project.id === "project-a"
          ? {
              ...project,
              owners: project.owners.map((owner) =>
                owner.id === "owner-a"
                  ? {
                      ...owner,
                      contextLifecycle: {
                        cycle: 3,
                        snapshot: {
                          frozenAt: "2026-11-08T00:00:00.000Z",
                          values: ["frozen context"],
                          clientUserMessageId: bindingMessageId,
                        },
                      },
                    }
                  : owner,
              ),
            }
          : project,
      ),
    }));
    setup.liveOwner().activeTurnId = "previous-turn";
    await setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "batch-first",
      body: "first",
    });
    await setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "batch-second",
      body: "second",
    });
    setup.transport.response = async (_method, rawParams) => {
      const params = rawParams as Record<string, unknown>;
      if (bindingMessageId === "batch-second") {
        expect(params.additionalContext).toEqual(expect.any(Object));
        expect(params.additionalContext).toHaveProperty(
          "ownerflow-temporary-documents-cycle-3",
        );
      } else {
        expect(params.additionalContext).toBeUndefined();
      }
      expect(setup.owner().contextLifecycle?.snapshot?.values).toEqual([
        "frozen context",
      ]);
      expect(
        setup.owner().contextLifecycle?.snapshot?.clientUserMessageId,
      ).toBe(bindingMessageId);
      expect(
        setup.durableState.userMessageAttempts?.[0]?.members,
      ).toMatchObject([
        { clientUserMessageId: "batch-first" },
        { clientUserMessageId: "batch-second" },
      ]);
      return { turn: { id: "context-batch", status: "inProgress", items: [] } };
    };
    setup.idle();
    await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
      { kind: "agent", projectId: "project-a", agentId: "owner-a" },
    );
    expect(setup.transport.requestCalls).toHaveLength(1);
    expect(setup.owner().contextLifecycle?.snapshot?.clientUserMessageId).toBe(
      bindingMessageId,
    );
    const inspector = await setup.coordinator.getOwnerContext("owner-a");
    if (bindingMessageId === "batch-second") {
      expect(inspector.applicationContext.records).toContainEqual(
        expect.objectContaining({
          label: "ownerflow-temporary-documents-cycle-3",
          value: expect.stringContaining("Temporary document directory:"),
        }),
      );
    } else {
      expect(inspector.applicationContext.records).not.toContainEqual(
        expect.objectContaining({
          label: "ownerflow-temporary-documents-cycle-3",
        }),
      );
    }
  },
);

test("a late batch echo cannot restore a removed original member", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "previous-turn";
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "removed-member",
    body: "removed body",
  });
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "retained-member",
    body: "retained body",
  });
  setup.transport.response = async () => {
    throw new AppServerRequestError({ message: "batch rejected" });
  };
  setup.idle();
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
  );
  await flush();
  const wireRequestId =
    setup.durableState.userMessageAttempts?.[0]?.wireRequestId;
  expect(wireRequestId).toBeDefined();
  await setup.coordinator.removeQueuedMessage(
    "agent",
    "owner-a",
    "removed-member",
    "project-a",
  );
  await setup.internals.appServerRouter.handleNotification({
    method: "item/completed",
    params: {
      threadId: "thread-owner-a",
      turnId: "late-batch-turn",
      item: {
        id: "late-provider-item",
        type: "userMessage",
        clientId: wireRequestId,
        content: [{ text: "user: removed body\nuser: retained body" }],
      },
    },
  });
  const conversation = setup.internals.state.projects[0].conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  expect(conversation.messages).toMatchObject([
    { id: "retained-member", body: "retained body" },
  ]);
  expect(
    conversation.messages.some((message) => message.id === "removed-member"),
  ).toBe(false);
});

test("temporary-session target uses the shared batch adapter and restore projection", async () => {
  const setup = await harness();
  const sessionId = "temporary-a";
  const createdAt = "2026-11-08T00:00:00.000Z";
  const persisted: PersistedTemporarySessionV1 = {
    id: sessionId,
    clientCreateTemporarySessionId: "create-temporary-a",
    title: "Temporary",
    threadId: "thread-temporary-a",
    scratchPath: join(dataDir!, "temporary-sessions", sessionId, "scratch"),
    presetKind: "worker",
    presetId: "custom-worker",
    model: "gpt-5",
    permissions: { network: false, localRead: true, localWrite: false },
    createdAt,
    updatedAt: createdAt,
    open: true,
    developerInstructions: "",
  };
  const session: TemporarySession = {
    id: sessionId,
    title: persisted.title,
    threadId: persisted.threadId,
    scratchPath: persisted.scratchPath,
    presetKind: persisted.presetKind,
    presetId: persisted.presetId,
    model: persisted.model,
    permissions: persisted.permissions,
    createdAt,
    updatedAt: createdAt,
    open: true,
    status: "Running",
    activeTurnId: "previous-temporary-turn",
    conversation: {
      id: sessionId + "-conversation",
      kind: "temporary",
      title: persisted.title,
      origin: "live",
      messages: [],
      timelineItems: [],
    },
  };
  setup.internals.state.temporarySessions = [session];
  await setup.internals.persistStateUpdate((state) => ({
    ...state,
    temporarySessions: [...(state.temporarySessions ?? []), persisted],
  }));
  await setup.coordinator.sendTemporarySessionMessage(sessionId, {
    clientUserMessageId: "temporary-first",
    body: "first",
  });
  await setup.coordinator.sendTemporarySessionMessage(sessionId, {
    clientUserMessageId: "temporary-second",
    body: "second",
  });
  setup.transport.response = async (method, rawParams) => {
    expect(method).toBe("turn/start");
    const params = rawParams as Record<string, unknown>;
    const wireRequestId = params.clientUserMessageId as string;
    expect(
      ((params.input as Array<Record<string, unknown>>)[0]?.text as string) ??
        "",
    ).toBe("user: first\nuser: second");
    await setup.internals.appServerRouter.handleNotification({
      method: "item/completed",
      params: {
        threadId: "thread-temporary-a",
        turnId: "temporary-batch-turn",
        item: {
          id: "temporary-provider-item",
          type: "userMessage",
          clientId: wireRequestId,
          content: [{ text: "user: first\nuser: second" }],
        },
      },
    });
    return {
      turn: { id: "temporary-batch-turn", status: "inProgress", items: [] },
    };
  };
  const currentSession = setup.internals.state.temporarySessions[0];
  setup.internals.state.temporarySessions[0] = {
    ...currentSession,
    status: "Idle",
    activeTurnId: undefined,
  };
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "temporary-session", sessionId },
  );
  await flush();
  const liveSession = setup.internals.state.temporarySessions[0];
  expect(liveSession.conversation.messages).toMatchObject([
    { id: "temporary-first", body: "first", deliveryStatus: "sent" },
    { id: "temporary-second", body: "second", deliveryStatus: "sent" },
  ]);
  expect(setup.durableState.userMessageAttempts?.[0]?.targetKind).toBe(
    "temporary-session",
  );
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(1);

  await setup.internals.appServerRouter.handleNotification({
    method: "thread/started",
    params: {
      thread: {
        id: "thread-temporary-a",
        status: { type: "idle" },
        turns: [
          {
            id: "temporary-batch-turn",
            status: "completed",
            items: [
              {
                id: "temporary-provider-item",
                type: "userMessage",
                clientId:
                  setup.durableState.userMessageAttempts?.[0]?.wireRequestId,
                content: [{ text: "user: first\nuser: second" }],
              },
            ],
          },
        ],
      },
    },
  });
  const restoredSession = setup.internals.state.temporarySessions[0];
  expect(restoredSession.conversation.messages).toMatchObject([
    { id: "temporary-first", body: "first" },
    { id: "temporary-second", body: "second" },
  ]);
  expect(
    restoredSession.conversation.messages.some(
      (message) => message.id === "temporary-provider-item",
    ),
  ).toBe(false);
});

test("Worker target sends one rendered batch through its permission adapter", async () => {
  const setup = await harness();
  const project = setup.internals.state.projects[0];
  const worker = project.agents.find((agent) => agent.id === "worker-a")!;
  worker.status = "Running";
  worker.activeTurnId = "previous-worker-turn";
  worker.presetId = "custom-worker";
  project.workers![0].presetId = "custom-worker";
  await setup.coordinator.sendMessage("worker-a", {
    clientUserMessageId: "worker-first",
    body: "one",
  });
  await setup.coordinator.sendMessage("worker-a", {
    clientUserMessageId: "worker-second",
    body: "two",
  });
  const currentWorker = project.agents.find(
    (agent) => agent.id === "worker-a",
  )!;
  currentWorker.status = "Idle";
  currentWorker.activeTurnId = undefined;
  setup.transport.response = async (method, rawParams) => {
    expect(method).toBe("turn/start");
    const params = rawParams as Record<string, unknown>;
    expect(
      ((params.input as Array<Record<string, unknown>>)[0]?.text as string) ??
        "",
    ).toBe("user: one\nuser: two");
    expect(params.sandboxPolicy).toMatchObject({ type: "workspaceWrite" });
    return {
      turn: { id: "worker-batch-turn", status: "inProgress", items: [] },
    };
  };
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "agent", projectId: "project-a", agentId: "worker-a" },
  );
  await flush();
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(1);
  expect(setup.durableState.userMessageAttempts?.[0]).toMatchObject({
    targetId: "worker-a",
    members: [
      { clientUserMessageId: "worker-first" },
      { clientUserMessageId: "worker-second" },
    ],
  });
});

test("omitted Worker mode steers an active turn without a queued duplicate", async () => {
  const setup = await harness();
  const project = setup.internals.state.projects[0];
  const worker = project.agents.find((agent) => agent.id === "worker-a")!;
  worker.status = "Running";
  worker.activeTurnId = "active-worker-turn";
  setup.transport.response = async (method, rawParams) => {
    expect(method).toBe("turn/steer");
    const params = rawParams as Record<string, unknown>;
    expect(params.expectedTurnId).toBe("active-worker-turn");
    expect(
      ((params.input as Array<Record<string, unknown>>)[0]?.text as string) ??
        "",
    ).toBe("Owner Backend Owner: update this task");
    return { turnId: "active-worker-turn" };
  };

  const response = await setup.coordinator.sendWorkerMessage(
    "worker-a",
    {
      clientUserMessageId: "worker-active-default",
      body: "update this task",
    },
    { sender: { kind: "owner", name: "Backend Owner" } },
  );

  expect(response).toMatchObject({
    accepted: true,
    clientUserMessageId: "worker-active-default",
    dispatchMode: "steer",
    outcome: "accepted",
    queued: false,
  });
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/steer"),
  ).toHaveLength(1);
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(
    (setup.durableState.queuedMessages ?? []).some(
      (message) => message.clientUserMessageId === "worker-active-default",
    ),
  ).toBe(false);
  expect(setup.durableState.userMessageOutcomes).toContainEqual(
    expect.objectContaining({
      clientUserMessageId: "worker-active-default",
      dispatchMode: "steer",
      requestedDispatchMode: "steer",
      sender: { kind: "owner", name: "Backend Owner" },
      body: "update this task",
    }),
  );
  expect(
    setup.internals.state.projects[0]?.conversations.find(
      (conversation) => conversation.id === "worker-a-conversation",
    )?.messages,
  ).toMatchObject([
    {
      id: "worker-active-default",
      clientUserMessageId: "worker-active-default",
      authorKind: "owner",
      authorLabel: "Owner Backend Owner",
      body: "update this task",
      dispatchMode: "steer",
      deliveryStatus: "sent",
    },
  ]);
});

test("omitted Worker mode uses the ordinary FIFO queue while idle", async () => {
  const setup = await harness();
  const project = setup.internals.state.projects[0];
  const worker = project.agents.find((agent) => agent.id === "worker-a")!;
  worker.presetId = "custom-worker";
  project.workers![0].presetId = "custom-worker";

  const response = await setup.coordinator.sendWorkerMessage("worker-a", {
    clientUserMessageId: "worker-idle-default",
    body: "queue while idle",
  });

  expect(response).toMatchObject({
    accepted: true,
    clientUserMessageId: "worker-idle-default",
    dispatchMode: "steer",
    outcome: "accepted",
    queued: false,
  });
  const startCalls = setup.transport.requestCalls.filter(
    (call) => call.method === "turn/start",
  );
  expect(startCalls).toHaveLength(1);
  const startParams = startCalls[0]?.params as Record<string, unknown>;
  const wireRequestId = startParams.clientUserMessageId as string;
  expect(wireRequestId).not.toBe("worker-idle-default");
  expect(
    ((startParams.input as Array<Record<string, unknown>>)[0]
      ?.text as string) ?? "",
  ).toBe("user: queue while idle");
  expect(setup.transport.requestCalls.map((call) => call.method)).not.toContain(
    "turn/steer",
  );
  expect(setup.durableState.queuedMessages ?? []).toEqual([]);
  expect(setup.durableState.userMessageAttempts).toMatchObject([
    {
      wireRequestId,
      targetId: "worker-a",
      members: [
        {
          clientUserMessageId: "worker-idle-default",
          body: "queue while idle",
          dispatchMode: "queue",
          requestedDispatchMode: "steer",
        },
      ],
    },
  ]);
});

test("explicit Worker queue and steer modes keep their existing behavior", async () => {
  const setup = await harness();
  const project = setup.internals.state.projects[0];
  const worker = project.agents.find((agent) => agent.id === "worker-a")!;
  worker.status = "Running";
  worker.activeTurnId = "explicit-worker-turn";
  setup.transport.response = async (method) => {
    expect(method).toBe("turn/steer");
    return { turnId: "explicit-worker-turn" };
  };

  const queued = await setup.coordinator.sendWorkerMessage("worker-a", {
    clientUserMessageId: "worker-explicit-queue",
    body: "wait for the next turn",
    dispatchMode: "queue",
  });
  const steered = await setup.coordinator.sendWorkerMessage("worker-a", {
    clientUserMessageId: "worker-explicit-steer",
    body: "add to the active turn",
    dispatchMode: "steer",
  });

  expect(queued).toMatchObject({
    accepted: true,
    dispatchMode: "queue",
    outcome: "queued",
    queued: true,
  });
  expect(steered).toMatchObject({
    accepted: true,
    dispatchMode: "steer",
    outcome: "accepted",
    queued: false,
  });
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/steer"),
  ).toHaveLength(1);
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(setup.durableState.queuedMessages).toMatchObject([
    { clientUserMessageId: "worker-explicit-queue", dispatchMode: "queue" },
  ]);
  expect(
    setup.durableState.queuedMessages?.some(
      (message) => message.clientUserMessageId === "worker-explicit-steer",
    ),
  ).toBe(false);
});

test("explicit Worker steer without an active turn keeps the existing FIFO fallback", async () => {
  const setup = await harness();
  const project = setup.internals.state.projects[0];
  const worker = project.agents.find((agent) => agent.id === "worker-a")!;
  worker.presetId = "custom-worker";
  project.workers![0].presetId = "custom-worker";

  const response = await setup.coordinator.sendWorkerMessage("worker-a", {
    clientUserMessageId: "worker-explicit-steer-idle",
    body: "existing idle steer fallback",
    dispatchMode: "steer",
  });

  expect(response).toMatchObject({
    accepted: true,
    clientUserMessageId: "worker-explicit-steer-idle",
    dispatchMode: "steer",
    outcome: "accepted",
    queued: false,
  });
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/steer"),
  ).toHaveLength(0);
  const startCalls = setup.transport.requestCalls.filter(
    (call) => call.method === "turn/start",
  );
  expect(startCalls).toHaveLength(1);
  const startParams = startCalls[0]?.params as Record<string, unknown>;
  expect(startParams.clientUserMessageId).not.toBe(
    "worker-explicit-steer-idle",
  );
  expect(setup.durableState.userMessageAttempts?.[0]?.members).toMatchObject([
    {
      clientUserMessageId: "worker-explicit-steer-idle",
      dispatchMode: "queue",
      requestedDispatchMode: "steer",
    },
  ]);
});

test("active Worker send uses one start when the turn ends before dispatch", async () => {
  const setup = await harness();
  const project = setup.internals.state.projects[0];
  const worker = project.agents.find((agent) => agent.id === "worker-a")!;
  worker.status = "Running";
  worker.activeTurnId = "ending-worker-turn";
  worker.presetId = "custom-worker";
  project.workers![0].presetId = "custom-worker";
  setup.transport.response = async (method, rawParams) => {
    expect(method).toBe("turn/start");
    const params = rawParams as Record<string, unknown>;
    expect(params.clientUserMessageId).toBe("worker-turn-ended-race");
    return {
      turn: { id: "worker-race-start", status: "inProgress", items: [] },
    };
  };
  const hold = deferred<void>();
  const priorOperation =
    setup.internals.workerController.enqueueWorkerOperation(
      "worker-a",
      () => hold.promise,
    );
  const pendingSend = setup.coordinator.sendWorkerMessage("worker-a", {
    clientUserMessageId: "worker-turn-ended-race",
    body: "deliver after the turn ends",
  });

  const currentWorker = setup.internals.state.projects[0]!.agents.find(
    (agent) => agent.id === "worker-a",
  )!;
  currentWorker.status = "Idle";
  currentWorker.activeTurnId = undefined;
  hold.resolve();
  await priorOperation;
  const response = await pendingSend;

  expect(response).toMatchObject({
    accepted: true,
    dispatchMode: "steer",
    outcome: "accepted",
    queued: false,
  });
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(1);
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/steer"),
  ).toHaveLength(0);
  expect(setup.durableState.queuedMessages ?? []).toEqual([]);
  expect(setup.durableState.userMessageOutcomes).toContainEqual(
    expect.objectContaining({
      clientUserMessageId: "worker-turn-ended-race",
      requestedDispatchMode: "steer",
    }),
  );
});

test.each(["rejected", "uncertain"] as const)(
  "active default Worker steer preserves the %s transport outcome without fallback",
  async (failure) => {
    const setup = await harness();
    const worker = setup.internals.state.projects[0].agents.find(
      (agent) => agent.id === "worker-a",
    )!;
    worker.status = "Running";
    worker.activeTurnId = "active-worker-failure-turn";
    setup.transport.response = async (method) => {
      expect(method).toBe("turn/steer");
      throw new AppServerRequestError(
        { message: "worker steer failed" },
        failure,
      );
    };

    await expect(
      setup.coordinator.sendWorkerMessage("worker-a", {
        clientUserMessageId: "worker-active-steer-failure",
        body: "keep the original attempt",
      }),
    ).rejects.toThrow("worker steer failed");
    await flush();

    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/steer",
      ),
    ).toHaveLength(1);
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(0);
    const queued = setup.durableState.queuedMessages?.find(
      (message) =>
        message.clientUserMessageId === "worker-active-steer-failure",
    );
    if (failure === "uncertain") {
      expect(queued).toMatchObject({
        dispatchMode: "queue",
        requestedDispatchMode: "steer",
        requiresRetry: true,
        outcomeUnknown: true,
      });
    } else {
      expect(queued).toBeUndefined();
    }
  },
);

test.each([
  { failure: "prewrite", rpcCount: 0, outcomeUnknown: undefined },
  { failure: "rejected", rpcCount: 1, outcomeUnknown: undefined },
  { failure: "uncertain", rpcCount: 1, outcomeUnknown: true },
] as const)(
  "queued Worker $failure failure preserves error state and allows one explicit Retry",
  async ({ failure, rpcCount, outcomeUnknown }) => {
    let failAttemptWrite = failure === "prewrite";
    const setup = await harness({
      write: async (state) => {
        if (failAttemptWrite && (state.userMessageAttempts?.length ?? 0) > 0) {
          throw new Error("worker attempt prewrite failed");
        }
      },
    });
    if (failure !== "prewrite") {
      setup.transport.response = async () => {
        throw new AppServerRequestError(
          { message: "worker provider rejected" },
          failure === "uncertain" ? "uncertain" : "rejected",
        );
      };
    }

    await expect(
      setup.coordinator.sendMessage("worker-a", {
        clientUserMessageId: "worker-failure",
        body: "worker payload",
      }),
    ).rejects.toThrow(
      failure === "prewrite"
        ? "worker attempt prewrite failed"
        : "worker provider rejected",
    );
    await flush();

    const worker = setup.internals.state.projects[0].agents.find(
      (agent) => agent.id === "worker-a",
    );
    expect(worker).toMatchObject({
      status: "Error",
      runtimeError:
        failure === "prewrite"
          ? "worker attempt prewrite failed"
          : "worker provider rejected",
    });
    expect(worker?.activeTurnId).toBeUndefined();
    const queued = setup.durableState.queuedMessages?.find(
      (record) => record.clientUserMessageId === "worker-failure",
    );
    expect(queued).toMatchObject({
      requiresRetry: true,
      outcomeUnknown,
    });
    expect(queued?.error).toBe(worker?.runtimeError);
    const ownerNotice = setup.durableState.queuedMessages?.find(
      (record) =>
        record.targetKind === "agent" &&
        record.targetId === "owner-a" &&
        record.sender?.workerId === "worker-a" &&
        record.sender.workerError === true,
    );
    expect(ownerNotice?.body).toContain("Worker turn failed to start:");
    expect(
      setup.durableState.userMessageOutcomes?.some(
        (outcome) => outcome.clientUserMessageId === "worker-failure",
      ) ?? false,
    ).toBe(false);
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(rpcCount);
    if (failure === "prewrite") {
      expect(setup.durableState.userMessageAttempts ?? []).toHaveLength(0);
    } else {
      expect(setup.durableState.userMessageAttempts).toHaveLength(1);
    }

    const firstAttemptId =
      setup.durableState.userMessageAttempts?.[0]?.wireRequestId;
    if (failure === "uncertain") {
      await setup.internals.appServerRouter.handleNotification({
        method: "item/completed",
        params: {
          threadId: "thread-worker-a",
          turnId: "uncertain-worker-turn",
          item: {
            id: "uncertain-worker-echo",
            type: "userMessage",
            clientId: firstAttemptId,
            content: [{ text: "user: worker payload" }],
          },
        },
      });
      expect(
        setup.durableState.userMessageOutcomes?.some(
          (outcome) => outcome.clientUserMessageId === "worker-failure",
        ) ?? false,
      ).toBe(false);
      expect(
        setup.durableState.queuedMessages?.find(
          (record) => record.clientUserMessageId === "worker-failure",
        ),
      ).toMatchObject({ outcomeUnknown: true, requiresRetry: true });
      expect(
        setup.transport.requestCalls.filter(
          (call) => call.method === "turn/start",
        ),
      ).toHaveLength(1);
    }

    failAttemptWrite = false;
    setup.transport.response = async (method, rawParams) => {
      expect(method).toBe("turn/start");
      const params = rawParams as Record<string, unknown>;
      expect(params.clientUserMessageId).not.toBe("worker-failure");
      if (firstAttemptId) {
        expect(params.clientUserMessageId).not.toBe(firstAttemptId);
      }
      expect(
        ((params.input as Array<Record<string, unknown>>)[0]?.text as string) ??
          "",
      ).toBe("user: worker payload");
      return {
        turn: { id: "worker-explicit-retry", status: "inProgress", items: [] },
      };
    };
    const retried = await setup.coordinator.retryQueuedMessage(
      "agent",
      "worker-a",
      "worker-failure",
      "project-a",
    );
    expect(retried).toMatchObject({ outcome: "accepted", queued: false });
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(rpcCount + 1);
    expect(setup.durableState.userMessageAttempts).toHaveLength(
      failure === "prewrite" ? 1 : 2,
    );
    expect(
      setup.durableState.userMessageAttempts?.at(-1)?.members,
    ).toMatchObject([
      { clientUserMessageId: "worker-failure", body: "worker payload" },
    ]);
    expect(setup.durableState.userMessageOutcomes).toMatchObject([
      {
        clientUserMessageId: "worker-failure",
        turnId: "worker-explicit-retry",
      },
    ]);
    expect(
      setup.internals.state.projects[0].agents.find(
        (agent) => agent.id === "worker-a",
      ),
    ).toMatchObject({
      status: "Running",
      activeTurnId: "worker-explicit-retry",
    });
  },
);

test("Worker close rewriting cannot change a previously submitted Retry snapshot", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "previous-owner-turn";
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "worker-report",
    body: "Submitted report",
    artifactReferences: ["Research Worker/report.md"],
  });
  setup.transport.response = async () => {
    throw new AppServerRequestError({ message: "report dispatch rejected" });
  };
  setup.idle();
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
  );
  await flush();
  const originalAttempt = setup.durableState.userMessageAttempts?.[0];
  expect(originalAttempt?.members[0]).toMatchObject({
    body: "Submitted report",
    artifactReferences: ["Research Worker/report.md"],
  });

  const rewritten = removePersistedWorker(setup.durableState, {
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    workerName: "Research Worker",
    archivedArtifacts: [
      {
        ownerId: "owner-a",
        workerName: "Research Worker",
        documentName: "report.md",
        archiveReference: "archive:research-report",
        sourceFileName: "report.md",
        byteSize: 4,
        submittedAt: "2026-11-08T00:00:00.000Z",
        archivedAt: "2026-11-08T00:01:00.000Z",
      },
    ],
  }).state;
  await setup.internals.persistStateUpdate(() => rewritten);
  expect(setup.durableState.queuedMessages?.[0]?.body).toContain(
    "Archived artifacts: archive:research-report",
  );
  expect(setup.durableState.queuedMessages?.[0]?.artifactReferences).toEqual([
    "archive:research-report",
  ]);

  setup.transport.response = async (method, rawParams) => {
    expect(method).toBe("turn/start");
    const params = rawParams as Record<string, unknown>;
    expect(
      ((params.input as Array<Record<string, unknown>>)[0]?.text as string) ??
        "",
    ).toBe("Worker Research Worker: Submitted report");
    return {
      turn: { id: "worker-report-retry", status: "inProgress", items: [] },
    };
  };
  await setup.coordinator.retryQueuedMessage(
    "agent",
    "owner-a",
    "worker-report",
    "project-a",
  );
  expect(setup.durableState.userMessageAttempts).toHaveLength(2);
  expect(setup.durableState.userMessageAttempts?.[1]?.members[0]).toMatchObject(
    {
      body: "Submitted report",
      artifactReferences: ["Research Worker/report.md"],
    },
  );
});

test("Resend creates a new original queue row while Retry remains attempt-scoped", async () => {
  const setup = await harness();
  await setup.send("resend-source");
  setup.liveOwner().activeTurnId = "active-turn";
  const response = await setup.coordinator.resendAcceptedMessage(
    "agent",
    "owner-a",
    "resend-source",
    "project-a",
  );
  expect(response.outcome).toBe("queued");
  const resent = setup.durableState.queuedMessages?.[0];
  expect(resent?.clientUserMessageId).toMatch(/^resend:resend-source:/);
  expect(resent?.clientUserMessageId).not.toBe("resend-source");
  expect(resent?.body).toBe("resend-source");
});

test("direct user steer keeps its original ID and body while rendering user prefix", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "active-turn";
  setup.transport.response = async (method, rawParams) => {
    expect(method).toBe("turn/steer");
    const params = rawParams as Record<string, unknown>;
    expect(params.clientUserMessageId).toBe("direct-user");
    expect(
      ((params.input as Array<Record<string, unknown>>)[0]?.text as string) ??
        "",
    ).toBe("user: keep this body");
    await setup.internals.appServerRouter.handleNotification({
      method: "item/completed",
      params: {
        threadId: "thread-owner-a",
        turnId: "active-turn",
        item: {
          id: "provider-direct-item",
          type: "userMessage",
          clientId: "direct-user",
          content: [{ text: "user: keep this body" }],
        },
      },
    });
    return { turnId: "active-turn" };
  };
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "direct-user",
    body: "keep this body",
    dispatchMode: "steer",
  });
  await flush();
  const conversation = setup.internals.state.projects[0].conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  expect(conversation.messages).toMatchObject([
    {
      id: "direct-user",
      clientUserMessageId: "direct-user",
      body: "keep this body",
      deliveryStatus: "sent",
    },
  ]);
  expect(setup.owner().contextLifecycle?.snapshot?.clientUserMessageId).toBe(
    "direct-user",
  );
});

test("direct Owner steer stays steer in pending, accepted, and repeated echo projections", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "direct-turn";
  const echoedItem = {
    id: "provider-direct-steer-item",
    type: "userMessage",
    clientId: "direct-steer-mode",
    content: [{ text: "user: preserve steer mode" }],
  };
  const echo = async () =>
    setup.internals.appServerRouter.handleNotification({
      method: "item/completed",
      params: {
        threadId: "thread-owner-a",
        turnId: "direct-turn",
        item: echoedItem,
      },
    });
  setup.transport.response = async (method, rawParams) => {
    expect(method).toBe("turn/steer");
    const params = rawParams as Record<string, unknown>;
    expect(params.clientUserMessageId).toBe("direct-steer-mode");
    await echo();

    const conversation = setup.internals.state.projects[0].conversations.find(
      (entry) => entry.id === "owner-a-conversation",
    )!;
    const pendingMessage = conversation.messages.find(
      (message) => message.id === "direct-steer-mode",
    );
    expect(pendingMessage).toMatchObject({
      dispatchMode: "steer",
      itemId: "provider-direct-steer-item",
      turnId: "direct-turn",
    });
    expect(setup.durableState.userMessageOutcomes ?? []).toHaveLength(0);
    return { turnId: "direct-turn" };
  };

  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "direct-steer-mode",
    body: "preserve steer mode",
    dispatchMode: "steer",
  });
  await flush();

  expect(setup.durableState.userMessageOutcomes).toContainEqual(
    expect.objectContaining({
      clientUserMessageId: "direct-steer-mode",
      dispatchMode: "steer",
      turnId: "direct-turn",
    }),
  );
  await echo();

  const conversation = setup.internals.state.projects[0].conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  const messages = conversation.messages.filter(
    (message) => message.id === "direct-steer-mode",
  );
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({
    dispatchMode: "steer",
    itemId: "provider-direct-steer-item",
    turnId: "direct-turn",
    deliveryStatus: "sent",
  });
});

test.each(["old-before-retry", "old-after-retry"] as const)(
  "ignores a superseded direct Owner echo when it arrives %s",
  async (order) => {
    const setup = await harness();
    setup.liveOwner().activeTurnId = "original-turn";
    setup.transport.response = async (method) => {
      expect(method).toBe("turn/steer");
      throw new AppServerRequestError(
        { message: "direct response lost" },
        "uncertain",
      );
    };
    await expect(
      setup.coordinator.sendMessage("owner-a", {
        clientUserMessageId: "direct-retry-member",
        body: "retry this body",
        dispatchMode: "steer",
      }),
    ).rejects.toThrow("direct response lost");
    await flush();
    expect(setup.durableState.queuedMessages).toMatchObject([
      {
        clientUserMessageId: "direct-retry-member",
        outcomeUnknown: true,
        requiresRetry: true,
      },
    ]);
    const directAttemptId =
      setup.durableState.userMessageAttempts?.[0]?.wireRequestId;
    expect(directAttemptId).toBe("direct-retry-member");

    setup.idle();
    setup.transport.response = async (method, rawParams) => {
      expect(method).toBe("turn/start");
      const params = rawParams as Record<string, unknown>;
      const retryAttemptId = params.clientUserMessageId as string;
      expect(retryAttemptId).not.toBe(directAttemptId);
      const emitEcho = async (
        clientId: string,
        itemId: string,
        turnId: string,
        text: string,
      ) =>
        setup.internals.appServerRouter.handleNotification({
          method: "item/completed",
          params: {
            threadId: "thread-owner-a",
            turnId,
            item: {
              id: itemId,
              type: "userMessage",
              clientId,
              content: [{ text }],
            },
          },
        });
      const oldEcho = () =>
        emitEcho(
          directAttemptId!,
          "old-direct-provider-item",
          "old-turn",
          "user: retry this body",
        );
      const retryEcho = () =>
        emitEcho(
          retryAttemptId,
          "retry-provider-item",
          "retry-turn",
          "user: retry this body",
        );

      if (order === "old-before-retry") {
        await oldEcho();
        const pendingMessages =
          setup.internals.state.projects[0].conversations
            .find((entry) => entry.id === "owner-a-conversation")
            ?.messages.filter(
              (message) => message.id === "direct-retry-member",
            ) ?? [];
        expect(pendingMessages).toHaveLength(1);
        expect(pendingMessages[0]).not.toHaveProperty("itemId");
        expect(pendingMessages[0]).not.toHaveProperty("turnId");
        await retryEcho();
      } else {
        await retryEcho();
        await oldEcho();
      }
      const retryMessage = setup.internals.state.projects[0].conversations
        .find((entry) => entry.id === "owner-a-conversation")
        ?.messages.find((message) => message.id === "direct-retry-member");
      expect(retryMessage?.dispatchMode).toBe("queue");
      return {
        turn: { id: "retry-turn", status: "inProgress", items: [] },
      };
    };

    await setup.coordinator.retryQueuedMessage(
      "agent",
      "owner-a",
      "direct-retry-member",
      "project-a",
    );
    await flush();

    const conversation = setup.internals.state.projects[0].conversations.find(
      (entry) => entry.id === "owner-a-conversation",
    )!;
    const timelineMember = conversation.messages.filter(
      (message) => message.id === "direct-retry-member",
    );
    expect(timelineMember).toHaveLength(1);
    expect(timelineMember[0]).toMatchObject({
      itemId: "retry-provider-item",
      turnId: "retry-turn",
      dispatchMode: "queue",
    });
    expect(timelineMember[0]?.id).not.toBe("old-direct-provider-item");
    expect(setup.durableState.userMessageOutcomes).toContainEqual(
      expect.objectContaining({
        clientUserMessageId: "direct-retry-member",
        turnId: "retry-turn",
      }),
    );
  },
);

test("a late direct Owner echo cannot restore a removed member", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "original-turn";
  setup.transport.response = async () => {
    throw new AppServerRequestError(
      { message: "direct response lost" },
      "uncertain",
    );
  };
  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "removed-direct-member",
      body: "remove this body",
      dispatchMode: "steer",
    }),
  ).rejects.toThrow("direct response lost");
  await flush();

  const removed = await setup.coordinator.removeQueuedMessage(
    "agent",
    "owner-a",
    "removed-direct-member",
    "project-a",
  );
  expect(removed).toMatchObject({ accepted: true, removed: true });
  const emitLateEcho = () =>
    setup.internals.appServerRouter.handleNotification({
      method: "item/completed",
      params: {
        threadId: "thread-owner-a",
        turnId: "late-direct-turn",
        item: {
          id: "late-direct-item",
          type: "userMessage",
          clientId: "removed-direct-member",
          content: [{ text: "user: remove this body" }],
        },
      },
    });

  await emitLateEcho();
  let conversation = setup.internals.state.projects[0].conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  expect(
    conversation.messages.some(
      (message) => message.id === "removed-direct-member",
    ),
  ).toBe(false);

  const repeatedRemove = await setup.coordinator.removeQueuedMessage(
    "agent",
    "owner-a",
    "removed-direct-member",
    "project-a",
  );
  expect(repeatedRemove).toMatchObject({ accepted: true, removed: true });
  await emitLateEcho();
  conversation = setup.internals.state.projects[0].conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  expect(
    conversation.messages.some(
      (message) => message.id === "removed-direct-member",
    ),
  ).toBe(false);
});

test("a failed batch retries only its FIFO head with a fresh wire ID", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "previous-turn";
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "retry-first",
    body: "first",
  });
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "retry-second",
    body: "second",
  });
  setup.transport.response = async () => {
    throw new AppServerRequestError({ message: "batch rejected" });
  };
  setup.idle();
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
  );
  await flush();
  const firstAttemptId =
    setup.durableState.userMessageAttempts?.[0]?.wireRequestId;
  expect(setup.durableState.queuedMessages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        clientUserMessageId: "retry-first",
        requiresRetry: true,
      }),
      expect.objectContaining({
        clientUserMessageId: "retry-second",
        requiresRetry: true,
      }),
    ]),
  );
  await expect(
    setup.coordinator.retryQueuedMessage(
      "agent",
      "owner-a",
      "retry-second",
      "project-a",
    ),
  ).rejects.toThrow(/FIFO/i);
  expect(setup.transport.requestCalls).toHaveLength(1);

  setup.transport.response = async (method, params) => {
    expect(method).toBe("turn/start");
    const request = params as Record<string, unknown>;
    expect(
      ((request.input as Array<Record<string, unknown>>)[0]?.text as string) ??
        "",
    ).toBe("user: first");
    expect(request.clientUserMessageId).not.toBe(firstAttemptId);
    throw new AppServerRequestError({ message: "singleton retry rejected" });
  };
  await expect(
    setup.coordinator.retryQueuedMessage(
      "agent",
      "owner-a",
      "retry-first",
      "project-a",
    ),
  ).rejects.toThrow("singleton retry rejected");
  await flush();
  const firstRetryAttemptId =
    setup.durableState.userMessageAttempts?.[1]?.wireRequestId;
  expect(firstRetryAttemptId).not.toBe(firstAttemptId);
  expect(setup.durableState.userMessageAttempts?.[1]?.members).toMatchObject([
    { clientUserMessageId: "retry-first", body: "first" },
  ]);
  setup.transport.response = async (method, params) => {
    expect(method).toBe("turn/start");
    const request = params as Record<string, unknown>;
    expect(
      ((request.input as Array<Record<string, unknown>>)[0]?.text as string) ??
        "",
    ).toBe("user: first");
    expect(request.clientUserMessageId).not.toBe(firstAttemptId);
    expect(request.clientUserMessageId).not.toBe(firstRetryAttemptId);
    return {
      turn: { id: "retry-turn", status: "inProgress", items: [] },
    };
  };
  await setup.coordinator.retryQueuedMessage(
    "agent",
    "owner-a",
    "retry-first",
    "project-a",
  );
  await flush();
  expect(setup.transport.requestCalls).toHaveLength(3);
  expect(setup.durableState.userMessageAttempts).toHaveLength(3);
  expect(setup.durableState.userMessageAttempts?.[2]?.members).toMatchObject([
    { clientUserMessageId: "retry-first", body: "first" },
  ]);
  expect(setup.durableState.userMessageOutcomes).toMatchObject([
    { clientUserMessageId: "retry-first", turnId: "retry-turn" },
  ]);
  expect(setup.durableState.queuedMessages).toMatchObject([
    { clientUserMessageId: "retry-second", requiresRetry: true },
  ]);
});

test("batch ACK markers recover all members atomically after restart", async () => {
  let responseAccepted = false;
  const setup = await harness({
    write: async (state) => {
      if (
        responseAccepted &&
        state.userMessageOutcomes?.some((outcome) => outcome.latestAttemptId)
      ) {
        throw new Error("batch acceptance write failed");
      }
    },
  });
  setup.liveOwner().activeTurnId = "previous-turn";
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "marker-first",
    body: "first",
  });
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "marker-second",
    body: "second",
  });
  setup.transport.response = async () => {
    responseAccepted = true;
    return {
      turn: { id: "marker-turn", status: "inProgress", items: [] },
    };
  };
  setup.idle();
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
  );
  await flush();
  expect(setup.durableState.queuedMessages).toMatchObject([
    { clientUserMessageId: "marker-first", acceptedTurnId: "marker-turn" },
    { clientUserMessageId: "marker-second", acceptedTurnId: "marker-turn" },
  ]);
  expect(setup.durableState.userMessageOutcomes ?? []).toHaveLength(0);

  const restarted = await harness({ persistedState: setup.durableState });
  const target = {
    kind: "agent" as const,
    projectId: "project-a",
    agentId: "owner-a",
  };
  restarted.internals.messageDispatchController.restoreQueuedMessageTimeline([
    target,
  ]);
  restarted.idle();
  await restarted.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "after-marker",
    body: "after marker",
  });
  await flush();
  expect(restarted.durableState.queuedMessages ?? []).toHaveLength(0);
  expect(restarted.durableState.userMessageOutcomes).toMatchObject([
    { clientUserMessageId: "marker-first", turnId: "marker-turn" },
    { clientUserMessageId: "marker-second", turnId: "marker-turn" },
    { clientUserMessageId: "after-marker", turnId: "turn-1" },
  ]);
  expect(restarted.durableState.userMessageAttempts).toHaveLength(2);
  expect(
    restarted.durableState.userMessageAttempts?.[1]?.members,
  ).toMatchObject([{ clientUserMessageId: "after-marker" }]);
});

test("a legacy first steer reserves the original message and persists acceptance", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "active-turn";
  setup.transport.response = async () => {
    const queued = setup.durableState.queuedMessages![0];
    expect(queued).toMatchObject({
      clientUserMessageId: "first-steer",
      requestedDispatchMode: "steer",
      outcomeUnknown: true,
    });
    expect(
      setup.durableState.projects[0].owners[0].contextLifecycle!.snapshot!
        .clientUserMessageId,
    ).toBe("first-steer");
    return { turnId: "active-turn" };
  };
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "first-steer",
    body: "steer",
    dispatchMode: "steer",
  });
  await flush();
  expect(requestContext(setup.transport, "turn/steer")).toBeDefined();
  expect(setup.durableState.queuedMessages ?? []).toHaveLength(0);
  expect(setup.durableState.userMessageOutcomes![0].dispatchMode).toBe("steer");
});

test("definite rejection releases the binding and reuses the frozen values", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "active-turn";
  setup.transport.response = async () => {
    throw new AppServerRequestError({ message: "rejected" });
  };
  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "rejected",
      body: "rejected",
      dispatchMode: "steer",
    }),
  ).rejects.toThrow("rejected");
  await flush();
  const snapshot = setup.owner().contextLifecycle!.snapshot!;
  expect(snapshot.clientUserMessageId).toBeUndefined();
  expect(setup.durableState.queuedMessages ?? []).toHaveLength(0);
  setup.idle();
  setup.transport.response = undefined;
  await setup.send("replacement");
  expect(setup.owner().contextLifecycle!.snapshot!.values).toEqual(
    snapshot.values,
  );
  expect(setup.owner().contextLifecycle!.snapshot!.clientUserMessageId).toBe(
    "replacement",
  );
});

test.each(["retry", "remove"])(
  "uncertain first steer preserves the reservation after %s",
  async (action) => {
    const setup = await harness();
    setup.liveOwner().activeTurnId = "active-turn";
    setup.transport.response = async () => {
      throw new AppServerRequestError(
        { message: "lost response" },
        "uncertain",
      );
    };
    await expect(
      setup.coordinator.sendMessage("owner-a", {
        clientUserMessageId: "unknown",
        body: "unknown",
        dispatchMode: "steer",
      }),
    ).rejects.toThrow("lost response");
    await flush();
    const values = setup.owner().contextLifecycle!.snapshot!.values;
    expect(setup.durableState.queuedMessages![0]).toMatchObject({
      requiresRetry: true,
      outcomeUnknown: true,
    });
    setup.idle();
    setup.transport.response = undefined;
    if (action === "retry") {
      await setup.coordinator.retryQueuedMessage(
        "agent",
        "owner-a",
        "unknown",
        "project-a",
      );
      await flush();
      expect(
        Object.values(requestContext(setup.transport, "turn/start")!).map(
          (entry) => entry.value,
        ),
      ).toEqual(values);
    } else {
      await setup.coordinator.removeQueuedMessage(
        "agent",
        "owner-a",
        "unknown",
        "project-a",
      );
      await setup.send("unrelated");
      expect(requestContext(setup.transport, "turn/start")).toBeUndefined();
    }
    expect(setup.owner().contextLifecycle!.snapshot!.clientUserMessageId).toBe(
      "unknown",
    );
  },
);

test("preparation persistence failure sends no RPC", async () => {
  const setup = await harness({
    write: async () => {
      throw new Error("disk full");
    },
  });
  await expect(setup.send("first")).rejects.toThrow("disk full");
  await flush();
  expect(setup.transport.requestCalls).toHaveLength(0);
  expect(
    setup.durableState.projects[0].owners[0].contextLifecycle,
  ).toBeUndefined();
});

test("durable acceptance prevents reinjection after a Coordinator restart", async () => {
  const setup = await harness();
  await setup.send("first");
  const restarted = await harness({ persistedState: setup.durableState });
  await restarted.send("after-restart");
  expect(requestContext(restarted.transport, "turn/start")).toBeUndefined();
  expect(restarted.owner().contextLifecycle!.snapshot).toEqual(
    setup.owner().contextLifecycle!.snapshot,
  );
});

test.each([true, false])(
  "ACK persistence failure reuses the acceptance marker when possible (%s)",
  async (markerSucceeds) => {
    let acked = false;
    const setup = await harness({
      write: async (state) => {
        if (acked && (state.userMessageOutcomes?.length || !markerSucceeds)) {
          throw new Error("acceptance write failed");
        }
      },
    });
    setup.liveOwner().activeTurnId = "active-turn";
    setup.transport.response = async () => {
      acked = true;
      return { turnId: "active-turn" };
    };
    await expect(
      setup.coordinator.sendMessage("owner-a", {
        clientUserMessageId: "acknowledged",
        body: "acknowledged",
        dispatchMode: "steer",
      }),
    ).rejects.toThrow("acceptance write failed");
    await flush();
    expect(setup.durableState.queuedMessages![0].acceptedTurnId).toBe(
      markerSucceeds ? "active-turn" : undefined,
    );
    expect(setup.durableState.queuedMessages![0].outcomeUnknown).toBe(
      markerSucceeds ? undefined : true,
    );
    const restarted = await harness({ persistedState: setup.durableState });
    await restarted.send("unrelated");
    expect(requestContext(restarted.transport, "turn/start")).toBeUndefined();
  },
);

test("successful automatic compaction advances once and reinjects every frozen segment", async () => {
  const setup = await harness();
  setup.liveOwner().status = "Running";
  await setup.send("first");
  const original = setup.owner().contextLifecycle!.snapshot!.values;
  await setup.compactItem("automatic", false);
  expect(setup.owner().contextLifecycle!.cycle).toBe(0);
  await setup.compactItem("automatic");
  expect(setup.owner().contextLifecycle).toEqual({ cycle: 1 });
  await setup.compactItem("automatic");
  await setup.compactItem("automatic", false);
  expect(setup.owner().contextLifecycle).toEqual({ cycle: 1 });
  expect(setup.durableState.projects[0].compactionMarkers![0].completed).toBe(
    true,
  );
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "after-compact",
    body: "after-compact",
    dispatchMode: "steer",
  });
  await flush();
  expect(
    Object.values(requestContext(setup.transport, "turn/steer")!).every(
      (entry) => entry.value.startsWith("OwnerFlow context cycle=1;"),
    ),
  ).toBe(true);
  expect(setup.owner().contextLifecycle!.snapshot!.values).not.toEqual(
    original,
  );
  const reconstruct = (values: string[]) =>
    values.map((value) => value.slice(value.indexOf("\n") + 1)).join("");
  expect(reconstruct(setup.owner().contextLifecycle!.snapshot!.values)).toEqual(
    reconstruct(original),
  );
  await setup.compactItem("second");
  await setup.compactItem("automatic");
  expect(setup.owner().contextLifecycle).toEqual({ cycle: 2 });
  const restarted = await harness({ persistedState: setup.durableState });
  await restarted.compactItem("second");
  expect(restarted.owner().contextLifecycle).toEqual({ cycle: 2 });
});

test.each(["ack", "reject"])(
  "an old %s cannot consume the post-compaction cycle",
  async (outcome) => {
    const setup = await harness();
    const response = deferred<unknown>();
    setup.transport.response = () => response.promise;
    const pending = setup.send("old").then(
      () => undefined,
      () => undefined,
    );
    await vi.waitFor(() =>
      expect(setup.transport.requestCalls).toHaveLength(1),
    );
    await setup.compactItem("while-dispatch");
    if (outcome === "ack")
      response.resolve({
        turn: { id: "old-turn", status: "inProgress", items: [] },
      });
    else
      response.reject(new AppServerRequestError({ message: "old rejection" }));
    await pending;
    expect(setup.owner().contextLifecycle).toEqual({ cycle: 1 });
    setup.idle();
    setup.transport.response = undefined;
    await setup.send("new");
    expect(setup.owner().contextLifecycle!.snapshot!.clientUserMessageId).toBe(
      "new",
    );
    expect(requestContext(setup.transport, "turn/start", 1)).toBeDefined();
  },
);

test("a completion arriving during context preparation precedes the actual RPC", async () => {
  const preparation = deferred<void>();
  const persisted = deferred<void>();
  let blocked = false;
  const setup = await harness({
    write: async (state) => {
      if (!blocked && state.projects[0].owners[0].contextLifecycle?.snapshot) {
        blocked = true;
        preparation.resolve();
        await persisted.promise;
      }
    },
  });
  const send = setup.send("first");
  await preparation.promise;
  const completion = setup.compactItem("during-preparation");
  persisted.resolve();
  await completion;
  await send;
  expect(setup.transport.requestCalls).toHaveLength(1);
  expect(
    Object.values(requestContext(setup.transport, "turn/start")!)[0].value,
  ).toContain("cycle=1;");
});

test("completion storage failure cannot publish half of a completed marker and cycle", async () => {
  let rejectCompletion = false;
  const setup = await harness({
    write: async (state) => {
      if (
        rejectCompletion &&
        state.projects[0].compactionMarkers?.some((marker) => marker.completed)
      ) {
        throw new Error("completion write failed");
      }
    },
  });
  await setup.send("first");
  rejectCompletion = true;
  await expect(setup.compactItem("failed-storage")).rejects.toThrow(
    "completion write failed",
  );
  expect(setup.durableState.projects[0].owners[0].contextLifecycle!.cycle).toBe(
    0,
  );
  expect(setup.durableState.projects[0].compactionMarkers ?? []).toHaveLength(
    0,
  );
});

test("a definite local failure after reservation releases an unsent first steer", async () => {
  const preparation = deferred<void>();
  const prepared = deferred<void>();
  let blocked = false;
  const setup = await harness({
    write: async (state) => {
      if (
        state.projects[0].compactionMarkers?.some((marker) => marker.completed)
      ) {
        throw new Error("completion write failed");
      }
      if (!blocked && state.projects[0].owners[0].contextLifecycle?.snapshot) {
        blocked = true;
        preparation.resolve();
        await prepared.promise;
      }
    },
  });
  setup.liveOwner().activeTurnId = "active-turn";
  const send = setup.coordinator
    .sendMessage("owner-a", {
      clientUserMessageId: "unsent-steer",
      body: "unsent",
      dispatchMode: "steer",
    })
    .catch((error: Error) => error.message);
  await preparation.promise;
  const completion = setup
    .compactItem("failed-before-rpc")
    .catch(() => undefined);
  prepared.resolve();
  await completion;
  expect(await send).toBe("completion write failed");
  expect(setup.transport.requestCalls).toHaveLength(0);
  expect(
    setup.owner().contextLifecycle!.snapshot!.clientUserMessageId,
  ).toBeUndefined();
  expect(setup.durableState.queuedMessages ?? []).toHaveLength(0);
});

test("manual compaction joins item and turn completion before one durable cycle advance", async () => {
  const setup = await harness();
  await setup.send("first");
  setup.idle();
  const compact = setup.coordinator.compactOwner("owner-a", {
    clientCompactionId: "manual",
  });
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.some(
        (call) => call.method === "thread/compact/start",
      ),
    ).toBe(true),
  );
  await setup.compactItem("manual-provider", false);
  expect(setup.owner().contextLifecycle!.cycle).toBe(0);
  await setup.compactItem("manual-provider");
  expect(setup.owner().contextLifecycle!.cycle).toBe(0);
  await setup.internals.appServerRouter.handleNotification({
    method: "turn/completed",
    params: {
      threadId: "thread-owner-a",
      turn: { id: "compaction-turn", status: "completed", items: [] },
    },
  });
  await compact;
  expect(setup.owner().contextLifecycle).toEqual({ cycle: 1 });
  await vi.waitFor(() =>
    expect(setup.durableState.projects[0].compactionMarkers).toHaveLength(1),
  );
  expect(setup.durableState.projects[0].compactionMarkers![0]).toMatchObject({
    clientCompactionId: "manual",
    providerItemId: "manual-provider",
    completed: true,
  });
  await setup.compactItem("manual-provider");
  expect(setup.owner().contextLifecycle).toEqual({ cycle: 1 });
});

test.each([
  { ackBeforeTerminal: true, status: "interrupted" },
  { ackBeforeTerminal: false, status: "interrupted" },
  { ackBeforeTerminal: true, status: "failed" },
  { ackBeforeTerminal: false, status: "failed" },
])(
  "stopped PreCompact without an item releases manual compaction ($status, ACK first=$ackBeforeTerminal)",
  async ({ ackBeforeTerminal, status }) => {
    const setup = await harness();
    await setup.send("baseline");
    const queued = await setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: `queued-after-stopped-${status}-${ackBeforeTerminal}`,
      body: "queued while the turn is active",
    });
    expect(queued.outcome).toBe("queued");
    setup.idle();

    const ack = deferred<unknown>();
    let ownerStateAtQueueResume:
      Pick<Agent, "status" | "activeTurnId" | "runtimeError"> | undefined;
    setup.transport.response = async (method) => {
      if (method === "thread/compact/start") return ack.promise;
      if (method === "turn/start") {
        const owner = setup.liveOwner();
        ownerStateAtQueueResume = {
          status: owner.status,
          activeTurnId: owner.activeTurnId,
          runtimeError: owner.runtimeError,
        };
        return {
          turn: {
            id: `queued-after-stopped-${status}`,
            status: "inProgress",
            items: [],
          },
        };
      }
      throw new Error(`Unexpected request ${method}`);
    };
    const compact = setup.coordinator.compactOwner("owner-a", {
      clientCompactionId: `stopped-${status}-${ackBeforeTerminal}`,
    });
    const compactOutcome = compact.then(
      () => "completed",
      () => "rejected",
    );
    await vi.waitFor(() =>
      expect(
        setup.transport.requestCalls.some(
          (call) => call.method === "thread/compact/start",
        ),
      ).toBe(true),
    );

    if (ackBeforeTerminal) {
      ack.resolve({});
      await vi.waitFor(() => {
        const pending = (
          setup.internals.compactionController as unknown as {
            pendingCompactionsById: Map<string, { startResolved: boolean }>;
          }
        ).pendingCompactionsById.get(`stopped-${status}-${ackBeforeTerminal}`);
        expect(pending?.startResolved).toBe(true);
      });
    }

    const turnId = `stopped-turn-${status}`;
    setup.emitNotification("turn/started", {
      turn: { id: turnId, status: "inProgress", items: [] },
    });
    await setup.internals.appServerRouter.handleNotification({
      method: "turn/completed",
      params: {
        threadId: "thread-owner-a",
        turn: {
          id: `old-${turnId}`,
          status: "failed",
          items: [],
          error: { message: "stale terminal" },
        },
      },
    });
    expect(
      setup.internals.compactionController.hasPendingForOwner("owner-a"),
    ).toBe(true);
    expect(setup.liveOwner().activeTurnId).toBe(turnId);
    expect(setup.owner().contextLifecycle?.cycle ?? 0).toBe(0);
    setup.emitNotification("hook/started", {
      turnId,
      run: { id: "precompact-run", eventName: "PreCompact", status: "running" },
    });
    setup.emitNotification("hook/completed", {
      turnId,
      run: { id: "precompact-run", eventName: "PreCompact", status: "stopped" },
    });
    setup.emitNotification("turn/completed", {
      turn: { id: turnId, status, items: [] },
    });

    if (!ackBeforeTerminal) {
      await vi.waitFor(() =>
        expect(setup.liveOwner().status).toBe(
          status === "interrupted" ? "Interrupted" : "Error",
        ),
      );
    }
    if (!ackBeforeTerminal) {
      expect(
        setup.internals.compactionController.hasPendingForOwner("owner-a"),
      ).toBe(true);
      ack.resolve({});
    }

    expect(await compactOutcome).toBe("rejected");
    expect(
      setup.internals.compactionController.hasPendingForOwner("owner-a"),
    ).toBe(false);
    expect(setup.owner().contextLifecycle?.cycle ?? 0).toBe(0);
    expect(setup.durableState.projects[0].compactionMarkers ?? []).toHaveLength(
      0,
    );

    await vi.waitFor(() =>
      expect(
        setup.transport.requestCalls.filter(
          (call) => call.method === "turn/start",
        ),
      ).toHaveLength(2),
    );
    await vi.waitFor(() =>
      expect(
        setup.durableState.userMessageOutcomes?.some(
          (entry) =>
            entry.clientUserMessageId ===
            `queued-after-stopped-${status}-${ackBeforeTerminal}`,
        ),
      ).toBe(true),
    );
    expect(ownerStateAtQueueResume).toEqual({
      status: status === "interrupted" ? "Interrupted" : "Error",
      activeTurnId: undefined,
      runtimeError: status === "failed" ? "Turn failed" : undefined,
    });
    setup.transport.response = undefined;
    expect(setup.owner().contextLifecycle?.cycle).toBe(0);
  },
);

test("Owner thread barrier drains its lifecycle handler and leaves another Owner independent", async () => {
  const secondOwner = createAdditionalOwner();
  const setup = await harness({ additionalOwners: [secondOwner] });
  await setup.send("baseline");
  Object.assign(setup.liveOwner(), {
    status: "Running",
    activeTurnId: "prior-owner-turn",
  });
  const refreshStarted = deferred<void>();
  const allowRefresh = deferred<void>();
  setup.internals.refreshProjectGitStatus = async () => {
    refreshStarted.resolve();
    await allowRefresh.promise;
    return setup.internals.state.projects[0];
  };
  setup.emitNotification("turn/completed", {
    turn: { id: "prior-owner-turn", status: "completed", items: [] },
  });
  await refreshStarted.promise;

  const ownerA = setup.coordinator
    .compactOwner("owner-a", { clientCompactionId: "compact-owner-a" })
    .then(
      () => "completed",
      () => "rejected",
    );
  const ownerB = setup.coordinator
    .compactOwner("owner-b", { clientCompactionId: "compact-owner-b" })
    .then(
      () => "completed",
      () => "rejected",
    );
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.some(
        (call) =>
          call.method === "thread/compact/start" &&
          (call.params as { threadId: string }).threadId === "thread-owner-b",
      ),
    ).toBe(true),
  );
  expect(
    setup.transport.requestCalls.some(
      (call) =>
        call.method === "thread/compact/start" &&
        (call.params as { threadId: string }).threadId === "thread-owner-a",
    ),
  ).toBe(false);

  setup.emitNotification(
    "turn/started",
    {
      turn: {
        id: "owner-b-compact-turn",
        status: "inProgress",
        items: [],
      },
    },
    "thread-owner-b",
  );
  setup.emitNotification(
    "item/started",
    {
      turnId: "owner-b-compact-turn",
      item: { type: "contextCompaction", id: "owner-b-compact-item" },
    },
    "thread-owner-b",
  );
  setup.emitNotification(
    "item/completed",
    {
      turnId: "owner-b-compact-turn",
      item: { type: "contextCompaction", id: "owner-b-compact-item" },
    },
    "thread-owner-b",
  );
  setup.emitNotification(
    "turn/completed",
    {
      turn: {
        id: "owner-b-compact-turn",
        status: "completed",
        items: [],
      },
    },
    "thread-owner-b",
  );
  expect(await ownerB).toBe("completed");
  allowRefresh.resolve();
  await vi.waitFor(() => expect(setup.liveOwner().status).toBe("Idle"));

  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.some(
        (call) =>
          call.method === "thread/compact/start" &&
          (call.params as { threadId: string }).threadId === "thread-owner-a",
      ),
    ).toBe(true),
  );
  await setup.internals.compactionController.rejectAllPending(
    "test cleanup",
    "restore",
  );
  expect(await ownerA).toBe("rejected");
});

test("direct Owner send reservation excludes manual compaction in both entry orders", async () => {
  const setup = await harness();
  setup.idle();
  const sendResponse = deferred<unknown>();
  setup.transport.response = async (method) => {
    if (method === "turn/start") return sendResponse.promise;
    return {};
  };
  const direct = setup.coordinator.sendMessage(
    "owner-a",
    { clientUserMessageId: "direct-first", body: "direct-first" },
    { dispatchQueued: true },
  );
  const directOutcome = direct.then(
    () => "accepted",
    () => "rejected",
  );
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.some((call) => call.method === "turn/start"),
    ).toBe(true),
  );
  await expect(
    setup.coordinator.compactOwner("owner-a", {
      clientCompactionId: "compact-after-direct",
    }),
  ).rejects.toThrow("Owner operation is already in progress");
  expect(
    setup.transport.requestCalls.some(
      (call) => call.method === "thread/compact/start",
    ),
  ).toBe(false);
  sendResponse.resolve({
    turn: { id: "direct-turn", status: "inProgress", items: [] },
  });
  expect(await directOutcome).toBe("accepted");

  setup.transport.response = undefined;
  setup.idle();
  const compactAck = deferred<unknown>();
  setup.transport.response = async (method) => {
    if (method === "thread/compact/start") return compactAck.promise;
    return {};
  };
  const compact = setup.coordinator.compactOwner("owner-a", {
    clientCompactionId: "compact-first",
  });
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.some(
        (call) => call.method === "thread/compact/start",
      ),
    ).toBe(true),
  );
  await expect(
    setup.coordinator.sendMessage(
      "owner-a",
      { clientUserMessageId: "direct-after-compact", body: "later" },
      { dispatchQueued: true },
    ),
  ).rejects.toThrow(
    "Wait for context compaction to finish before sending a message",
  );
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(1);

  compactAck.resolve({});
  await setup.turn("compact-first-turn");
  await setup.compactItem(
    "compact-first-item",
    false,
    "thread-owner-a",
    "compact-first-turn",
  );
  await setup.compactItem(
    "compact-first-item",
    true,
    "thread-owner-a",
    "compact-first-turn",
  );
  await setup.turn("compact-first-turn", true);
  await compact;
});

test.each([true, false])(
  "manual compaction excludes an active FIFO operation and resumes one queued send after compaction (ACK first=%s)",
  async (ackBeforeTerminal) => {
    const target = {
      kind: "agent" as const,
      projectId: "project-a",
      agentId: "owner-a",
    };
    const setup = await harness();
    await setup.send("baseline");
    const queued = await setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "queue-before-compact",
      body: "queued before compact",
    });
    expect(queued.outcome).toBe("queued");
    setup.idle();

    const queuedResponse = deferred<unknown>();
    setup.transport.response = async (method) => {
      if (method === "turn/start") return queuedResponse.promise;
      return {};
    };
    const dispatch =
      setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
        target,
      );
    await vi.waitFor(() =>
      expect(
        setup.transport.requestCalls.filter(
          (call) => call.method === "turn/start",
        ),
      ).toHaveLength(2),
    );
    await expect(
      setup.coordinator.compactOwner("owner-a", {
        clientCompactionId: "compact-during-queue-lock",
      }),
    ).rejects.toThrow("Owner operation is already in progress");
    expect(
      setup.transport.requestCalls.some(
        (call) => call.method === "thread/compact/start",
      ),
    ).toBe(false);
    queuedResponse.resolve({
      turn: { id: "queued-turn", status: "inProgress", items: [] },
    });
    await dispatch;
    const queuedAfter = await setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "queue-after-compact",
      body: "queued during next turn",
    });
    expect(queuedAfter.outcome).toBe("queued");

    const compactAck = deferred<unknown>();
    setup.transport.response = async (method) => {
      if (method === "thread/compact/start") return compactAck.promise;
      return {
        turn: { id: "next-queued-turn", status: "inProgress", items: [] },
      };
    };
    setup.idle();
    const compact = setup.coordinator.compactOwner("owner-a", {
      clientCompactionId: "compact-before-queue",
    });
    await vi.waitFor(() =>
      expect(
        setup.transport.requestCalls.filter(
          (call) => call.method === "thread/compact/start",
        ),
      ).toHaveLength(1),
    );
    if (ackBeforeTerminal) {
      compactAck.resolve({});
      await vi.waitFor(() => {
        const pending = (
          setup.internals.compactionController as unknown as {
            pendingCompactionsById: Map<string, { startResolved: boolean }>;
          }
        ).pendingCompactionsById.get("compact-before-queue");
        expect(pending?.startResolved).toBe(true);
      });
    }
    await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
      target,
    );
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(2);

    setup.emitNotification("turn/started", {
      turn: {
        id: "compact-before-queue-turn",
        status: "inProgress",
        items: [],
      },
    });
    setup.emitNotification("item/started", {
      turnId: "compact-before-queue-turn",
      item: { type: "contextCompaction", id: "compact-before-queue-item" },
    });
    setup.emitNotification("item/completed", {
      turnId: "compact-before-queue-turn",
      item: { type: "contextCompaction", id: "compact-before-queue-item" },
    });
    setup.emitNotification("turn/completed", {
      turn: {
        id: "compact-before-queue-turn",
        status: "completed",
        items: [],
      },
    });
    setup.emitNotification("item/completed", {
      turnId: "compact-before-queue-turn",
      item: { type: "contextCompaction", id: "compact-before-queue-item" },
    });
    setup.emitNotification("turn/completed", {
      turn: {
        id: "compact-before-queue-turn",
        status: "completed",
        items: [],
      },
    });
    await vi.waitFor(() => expect(setup.liveOwner().status).toBe("Idle"));
    if (!ackBeforeTerminal) {
      expect(
        setup.internals.compactionController.hasPendingForOwner("owner-a"),
      ).toBe(true);
      compactAck.resolve({});
    }
    await compact;
    await vi.waitFor(() =>
      expect(
        setup.transport.requestCalls.filter(
          (call) => call.method === "turn/start",
        ),
      ).toHaveLength(3),
    );
    expect(
      Object.values(requestContext(setup.transport, "turn/start", 2)!).every(
        (entry) => entry.value.startsWith("OwnerFlow context cycle=1;"),
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(
        setup.durableState.userMessageOutcomes?.some(
          (entry) => entry.clientUserMessageId === "queue-after-compact",
        ),
      ).toBe(true),
    );
    expect(
      setup.durableState.userMessageAttempts?.filter((attempt) =>
        attempt.members.some(
          (member) => member.clientUserMessageId === "queue-after-compact",
        ),
      ),
    ).toHaveLength(1);
  },
);

test("a rejected manual compaction ACK releases pending state and resumes one ready queued send", async () => {
  const setup = await harness();
  await setup.send("baseline");
  const queued = await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "queue-after-compact-rejection",
    body: "queued while the Owner turn is active",
  });
  expect(queued.outcome).toBe("queued");
  setup.idle();
  setup.transport.response = async (method) => {
    if (method === "thread/compact/start") {
      throw new AppServerRequestError({ message: "compact rejected" });
    }
    return {
      turn: { id: "queued-after-rejection", status: "inProgress", items: [] },
    };
  };

  await expect(
    setup.coordinator.compactOwner("owner-a", {
      clientCompactionId: "rejected-compact-ack",
    }),
  ).rejects.toThrow("compact rejected");
  expect(
    setup.internals.compactionController.hasPendingForOwner("owner-a"),
  ).toBe(false);
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(2),
  );
  await vi.waitFor(() =>
    expect(
      setup.durableState.userMessageOutcomes?.some(
        (entry) =>
          entry.clientUserMessageId === "queue-after-compact-rejection",
      ),
    ).toBe(true),
  );
  expect(
    setup.durableState.userMessageAttempts?.filter((attempt) =>
      attempt.members.some(
        (member) =>
          member.clientUserMessageId === "queue-after-compact-rejection",
      ),
    ),
  ).toHaveLength(1);
});

test("transport invalidation skips a compact request queued behind an Owner lifecycle handler", async () => {
  const setup = await harness();
  await setup.send("baseline");
  Object.assign(setup.liveOwner(), {
    status: "Running",
    activeTurnId: "prior-turn",
  });
  const refreshStarted = deferred<void>();
  const allowRefresh = deferred<void>();
  setup.internals.refreshProjectGitStatus = async () => {
    refreshStarted.resolve();
    await allowRefresh.promise;
    return setup.internals.state.projects[0];
  };
  setup.emitNotification("turn/completed", {
    turn: { id: "prior-turn", status: "completed", items: [] },
  });
  await refreshStarted.promise;

  const compact = setup.coordinator
    .compactOwner("owner-a", { clientCompactionId: "invalidated-before-arm" })
    .then(
      () => "completed",
      () => "rejected",
    );
  await flush();
  setup.onProtocolError("transport disconnected before request barrier");
  expect(await compact).toBe("rejected");
  allowRefresh.resolve();
  await flush();
  expect(
    setup.transport.requestCalls.some(
      (call) => call.method === "thread/compact/start",
    ),
  ).toBe(false);
  expect(
    setup.internals.compactionController.hasPendingForOwner("owner-a"),
  ).toBe(false);
  expect(setup.owner().contextLifecycle?.cycle ?? 0).toBe(0);
});

test("an in-progress automatic compaction marker write commits across transport failure", async () => {
  const markerWriteStarted = deferred<void>();
  const allowMarkerWrite = deferred<void>();
  const setup = await harness({
    write: async (state) => {
      if (
        state.projects[0].compactionMarkers?.some((marker) => marker.completed)
      ) {
        markerWriteStarted.resolve();
        await allowMarkerWrite.promise;
      }
    },
  });
  await setup.send("baseline");
  const turnId = setup.liveOwner().activeTurnId!;
  setup.emitNotification("item/completed", {
    turnId,
    item: { type: "contextCompaction", id: "auto-before-disconnect" },
  });
  await markerWriteStarted.promise;
  setup.emitNotification("turn/completed", {
    turn: { id: turnId, status: "completed", items: [] },
  });
  setup.onProtocolError("transport disconnected during marker write");
  allowMarkerWrite.resolve();

  await vi.waitFor(() => expect(setup.owner().contextLifecycle?.cycle).toBe(1));
  await vi.waitFor(() =>
    expect(setup.durableState.projects[0].compactionMarkers).toHaveLength(1),
  );
  expect(setup.durableState.projects[0].compactionMarkers![0]).toMatchObject({
    providerItemId: "auto-before-disconnect",
    completed: true,
  });
});

test("transport failure before the queued compact barrier prevents arming or sending", async () => {
  const setup = await harness();
  await setup.send("baseline");
  Object.assign(setup.liveOwner(), {
    status: "Running",
    activeTurnId: "prior-turn",
  });
  const refreshStarted = deferred<void>();
  const allowRefresh = deferred<void>();
  setup.internals.refreshProjectGitStatus = async () => {
    refreshStarted.resolve();
    await allowRefresh.promise;
    return setup.internals.state.projects[0];
  };
  setup.emitNotification("turn/completed", {
    turn: { id: "prior-turn", status: "completed", items: [] },
  });
  await refreshStarted.promise;

  const compact = setup.coordinator
    .compactOwner("owner-a", { clientCompactionId: "invalidated-before-arm" })
    .then(
      () => "completed",
      () => "rejected",
    );
  await flush();
  setup.onProtocolError("transport disconnected before request barrier");
  expect(await compact).toBe("rejected");
  allowRefresh.resolve();
  await flush();
  expect(
    setup.transport.requestCalls.some(
      (call) => call.method === "thread/compact/start",
    ),
  ).toBe(false);
  expect(
    setup.internals.compactionController.hasPendingForOwner("owner-a"),
  ).toBe(false);
  expect(setup.owner().contextLifecycle?.cycle ?? 0).toBe(0);
});

test("completed auto compaction write survives transport failure while queued terminal is ignored", async () => {
  const markerWriteStarted = deferred<void>();
  const allowMarkerWrite = deferred<void>();
  const setup = await harness({
    write: async (state) => {
      if (
        state.projects[0].compactionMarkers?.some((marker) => marker.completed)
      ) {
        markerWriteStarted.resolve();
        await allowMarkerWrite.promise;
      }
    },
  });
  await setup.send("baseline");
  const turnId = setup.liveOwner().activeTurnId!;
  setup.emitNotification("item/completed", {
    turnId,
    item: { type: "contextCompaction", id: "auto-before-disconnect" },
  });
  await markerWriteStarted.promise;
  setup.emitNotification("turn/completed", {
    turn: { id: turnId, status: "completed", items: [] },
  });
  setup.onProtocolError("transport disconnected during marker write");
  allowMarkerWrite.resolve();

  await vi.waitFor(() => expect(setup.owner().contextLifecycle?.cycle).toBe(1));
  await vi.waitFor(() =>
    expect(setup.durableState.projects[0].compactionMarkers).toHaveLength(1),
  );
  expect(setup.durableState.projects[0].compactionMarkers![0]).toMatchObject({
    providerItemId: "auto-before-disconnect",
    completed: true,
  });
});

test.each(["automatic", "manual-after-restart"])(
  "router replay from %s does not pin a new compaction or block the next queued send",
  async (origin) => {
    let setup = await harness();
    await setup.send("baseline");
    await setup.compactItem("old-item", true, "thread-owner-a", "old-turn");
    if (origin === "manual-after-restart") {
      const state = setup.durableState;
      const marker = state.projects[0].compactionMarkers![0];
      marker.clientCompactionId = "old-manual";
      marker.itemId = "compaction-old-manual";
      setup = await harness({ persistedState: state });
    }
    setup.idle();
    const result = setup.coordinator.compactOwner("owner-a", {
      clientCompactionId: "new-manual",
    });
    const outcome = result.then(
      () => "completed",
      () => "rejected",
    );
    await vi.waitFor(() =>
      expect(
        setup.transport.requestCalls.some(
          (call) => call.method === "thread/compact/start",
        ),
      ).toBe(true),
    );
    await setup.turn("old-turn");
    await setup.compactItem("old-item", true, "thread-owner-a", "old-turn");
    await setup.turn("old-turn", true);
    await setup.turn("actual-turn");
    await setup.compactItem(
      "actual-item",
      true,
      "thread-owner-a",
      "actual-turn",
    );
    await setup.turn("actual-turn", true);
    const stillPending =
      setup.internals.compactionController.hasPendingForOwner("owner-a");
    await setup.internals.compactionController.rejectAllPending(
      "test cleanup",
      "restore",
    );
    expect(await outcome).toBe("completed");
    expect(stillPending).toBe(false);
    expect(setup.owner().contextLifecycle).toEqual({ cycle: 2 });
    const next = await setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "after-manual",
      body: "after-manual",
    });
    expect(next.outcome).toBe("accepted");
  },
);

test.each([false, true])(
  "router retains terminal before item, even with a stale active hint (%s)",
  async (staleHint) => {
    const setup = await harness();
    await setup.send("baseline");
    setup.idle();
    const result = setup.coordinator.compactOwner("owner-a", {
      clientCompactionId: "terminal-first",
    });
    const outcome = result.then(
      () => "completed",
      () => "rejected",
    );
    await vi.waitFor(() =>
      expect(
        setup.transport.requestCalls.some(
          (call) => call.method === "thread/compact/start",
        ),
      ).toBe(true),
    );
    if (staleHint) await setup.turn("stale-turn");
    await setup.turn("actual-turn", true);
    await setup.compactItem(
      "actual-item",
      true,
      "thread-owner-a",
      "actual-turn",
    );
    await setup.turn("actual-turn");
    const stillPending =
      setup.internals.compactionController.hasPendingForOwner("owner-a");
    await setup.internals.compactionController.rejectAllPending(
      "test cleanup",
      "restore",
    );
    expect(await outcome).toBe("completed");
    expect(stillPending).toBe(false);
    expect(setup.owner().contextLifecycle).toEqual({ cycle: 1 });
  },
);

test("an automatic completed compaction remains successful if its user turn later fails", async () => {
  const setup = await harness();
  await setup.send("first");
  const turnId = setup.liveOwner().activeTurnId;
  await setup.compactItem("automatic-before-failure");
  await setup.internals.appServerRouter.handleNotification({
    method: "turn/completed",
    params: {
      threadId: "thread-owner-a",
      turn: {
        id: turnId,
        status: "failed",
        items: [],
        error: { message: "later failure" },
      },
    },
  });
  expect(setup.owner().contextLifecycle).toEqual({ cycle: 1 });
});

test("unknown queued input after restart stays paused and can explicitly retry its frozen context", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "active-turn";
  const response = deferred<unknown>();
  setup.transport.response = () => response.promise;
  const original = setup.coordinator
    .sendMessage("owner-a", {
      clientUserMessageId: "before-exit",
      body: "before-exit",
      dispatchMode: "steer",
    })
    .catch(() => undefined);
  await vi.waitFor(() => expect(setup.transport.requestCalls).toHaveLength(1));
  const stateAtExit = setup.durableState;
  const restarted = await harness({ persistedState: stateAtExit });
  restarted.idle();
  restarted.internals.messageDispatchController.pauseTarget({
    kind: "agent",
    projectId: "project-a",
    agentId: "owner-a",
  });
  await restarted.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
  );
  expect(restarted.transport.requestCalls).toHaveLength(0);
  await restarted.coordinator.retryQueuedMessage(
    "agent",
    "owner-a",
    "before-exit",
    "project-a",
  );
  await flush();
  expect(
    Object.values(requestContext(restarted.transport, "turn/start")!).map(
      (entry) => entry.value,
    ),
  ).toEqual(
    stateAtExit.projects[0].owners[0].contextLifecycle!.snapshot!.values,
  );
  response.reject(
    new AppServerRequestError(
      { message: "original connection closed" },
      "uncertain",
    ),
  );
  await original;
});

test("simultaneous copies of the first request share one dispatch and reservation", async () => {
  const setup = await harness();
  const response = deferred<unknown>();
  setup.transport.response = () => response.promise;
  const first = setup.send("same-id");
  await vi.waitFor(() => expect(setup.transport.requestCalls).toHaveLength(1));
  const duplicate = setup.send("same-id");
  response.resolve({
    turn: { id: "turn-shared", status: "inProgress", items: [] },
  });
  expect(await duplicate).toEqual(await first);
  expect(setup.transport.requestCalls).toHaveLength(1);
  expect(setup.owner().contextLifecycle!.snapshot!.clientUserMessageId).toBe(
    "same-id",
  );
});

test("old-thread and raw response projections do not advance a cycle", async () => {
  const setup = await harness();
  await setup.send("first");
  await setup.internals.persistCompactionMarker("project-a", {
    clientCompactionId: "old",
    itemId: "old-item",
    ownerId: "owner-a",
    threadId: "old-thread",
    createdAt: "2026-11-08T00:00:00.000Z",
    completed: true,
  });
  await setup.internals.appServerRouter.handleNotification({
    method: "rawResponseItem/completed",
    params: {
      threadId: "thread-owner-a",
      item: { type: "contextCompaction", id: "raw-projection" },
    },
  });
  expect(setup.owner().contextLifecycle!.cycle).toBe(0);
});

test("a legacy Owner establishes its baseline at dispatch without replaying historical compactions", async () => {
  const setup = await harness();
  await setup.compactItem("before-upgrade-dispatch");
  expect(setup.owner().contextLifecycle).toBeUndefined();
  await setup.send("baseline");
  await setup.compactItem("before-upgrade-dispatch");
  expect(setup.owner().contextLifecycle!.cycle).toBe(0);
});

test("after compaction an explicitly retried unknown input carries the current cycle", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "active-turn";
  setup.transport.response = async () => {
    throw new AppServerRequestError({ message: "unknown" }, "uncertain");
  };
  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "unknown-before-compaction",
      body: "unknown",
      dispatchMode: "steer",
    }),
  ).rejects.toThrow("unknown");
  await flush();
  await setup.compactItem("automatic-after-unknown");
  setup.idle();
  setup.transport.response = undefined;
  await setup.coordinator.retryQueuedMessage(
    "agent",
    "owner-a",
    "unknown-before-compaction",
    "project-a",
  );
  await flush();
  expect(
    Object.values(requestContext(setup.transport, "turn/start")!)[0].value,
  ).toContain("cycle=1;");
  expect(setup.owner().contextLifecycle!.snapshot!.clientUserMessageId).toBe(
    "unknown-before-compaction",
  );
});
