import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ActionResponseRequest,
  Agent,
  BrowserState,
  CoordinatorEvent,
  Conversation,
  DiagnosticsRecord,
  DeleteOwnerRequest,
  Message,
  MessageImageAttachmentReference,
  PersistedStateV1,
  PersistedOwnerV1,
  PersistedQueuedMessageV1,
  PersistedWorkerV1,
  PersistedUserMessageAttemptV1,
  PersistedUserMessageOutcomeV1,
  PersistedTemporarySessionV1,
  Project,
  TemporarySession,
  TimelineItem,
  Worker,
  WorkerPreset,
} from "@ownerflow/shared";
import { applyCoordinatorEvent } from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";
import { Coordinator, type AppServerTransport } from "../coordinator";
import { AppServerRequestError } from "../app-server/client";
import { ArtifactStore } from "../artifacts/store";
import { CoordinatorLogger } from "../diagnostics/logger";
import { MessageAttachmentStore } from "../messaging/attachments";
import type { McpBridgeController } from "../mcp/bridge";
import { removePersistedWorker } from "../worker/closeState";
import { TemporaryDocumentStore } from "../storage/temporaryDocuments";
import { getRecord, getString } from "../support/json";
import type { MessageDispatchController } from "../messaging/dispatch";
import type { CompactionController } from "./compaction";
import { OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY } from "../project/developmentStage";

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

function createPersistedWorker(
  ownerId = "owner-a",
  id = "worker-a",
): PersistedWorkerV1 {
  return {
    id,
    clientCreateWorkerId: `create-${id}`,
    ownerId,
    name: "Research Worker",
    task: "Research the request",
    prompt: "Report scoped findings.",
    presetId: "research-worker",
    model: "gpt-5",
    threadId: `thread-${id}`,
    workspaceAccess: "read-only",
    createdAt: "2026-11-08T00:00:00.000Z",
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
    logRecords?: DiagnosticsRecord[];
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
    logger: new CoordinatorLogger({
      writeLine: async (_path, line) => {
        options.logRecords?.push(JSON.parse(line) as DiagnosticsRecord);
      },
    }),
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
      handleRequest(message: Record<string, unknown>): Promise<void>;
      createHandlers(): {
        onNotification(message: Record<string, unknown>): void;
        onProtocolError(detail: string): void;
      };
    };
    temporarySessionController: {
      applyThreadSnapshot(
        sessionId: string,
        thread: Record<string, unknown>,
        recoveryFailed?: boolean,
      ): void;
    };
    workerController: {
      enqueueWorkerOperation<T>(
        workerId: string,
        operation: () => Promise<T> | T,
      ): Promise<T>;
      handleWorkerTurnCompleted(
        projectId: string,
        workerId: string,
        thread: Record<string, unknown>,
        turnId: string | undefined,
      ): Promise<void>;
      hasPendingClose(workerId: string): boolean;
    };
    applyThreadSnapshot(
      projectId: string,
      ownerId: string,
      thread: Record<string, unknown>,
      recoveryFailed: boolean,
    ): void;
    messageDispatchController: MessageDispatchController;
    mcpBridgeController: McpBridgeController;
    enqueueWorkerMessageToOwner(input: {
      projectId: string;
      ownerId: string;
      workerId: string;
      messageId: string;
      body: string;
      artifactReferences?: string[];
      workerError?: boolean;
    }): Promise<void>;
    persistStateUpdate(
      updater: (state: PersistedStateV1) => PersistedStateV1,
    ): Promise<void>;
    compactionController: CompactionController;
    workerPresetCatalog: { list(): Promise<WorkerPreset[]> };
    ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
    refreshProjectGitStatus(projectId: string): Promise<Project>;
    persistCompactionMarker(
      projectId: string,
      marker: Record<string, unknown>,
    ): Promise<void>;
    bootstrapPersistedProjects(canResume: boolean): Promise<void>;
    ownerRecoveryController: {
      resumeOwner(projectId: string, owner: PersistedOwnerV1): Promise<void>;
    };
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
  // Dispatch fixtures use synthetic checkout paths. Branch restore has Git fixtures of its own.
  internals.ensureProjectDefaultBranch = vi.fn(async () => true);
  internals.refreshProjectGitStatus = vi.fn(
    async () => internals.state.projects[0],
  );
  const bootstrapPersistedProjects = (
    coordinator as unknown as {
      bootstrapPersistedProjects(value: boolean): Promise<void>;
    }
  ).bootstrapPersistedProjects.bind(coordinator);
  internals.bootstrapPersistedProjects = bootstrapPersistedProjects;
  const owner = (): PersistedOwnerV1 =>
    internals.persistedState.projects[0].owners[0];
  const liveOwner = (): Agent => internals.state.projects[0].agents[0];
  const liveWorker = (workerId = "worker-a"): Agent =>
    internals.state.projects[0].agents.find((agent) => agent.id === workerId)!;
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
    liveWorker,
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

function bindWorkerRead(setup: Awaited<ReturnType<typeof harness>>) {
  setup.coordinator.setMcpEndpoint("http://127.0.0.1:9999/api/internal/mcp");
  const lease = setup.internals.mcpBridgeController.createBindingLease({
    projectId: "project-a",
    ownerId: "owner-a",
    agentId: "owner-a",
    kind: "owner",
  });
  const server = getRecord(getRecord(lease?.config.mcp_servers)?.owner);
  const token = getString(getRecord(server?.env)?.OWNERFLOW_MCP_TOKEN);
  if (!lease || !token) throw new Error("Missing Owner MCP binding");
  lease.handle.register("thread-owner-a");
  return (options?: {
    mode?: "summary" | "detail";
    limit?: number;
    truncate?: number;
  }) =>
    setup.coordinator.handleMcpBridgeRequest(token, {
      operation: "worker_read",
      name: "Research Worker",
      ...options,
    });
}

test("worker_read delivers all queued reports once and leaves other input for the next Owner turn", async () => {
  const setup = await harness();
  const read = bindWorkerRead(setup);
  const project = setup.internals.state.projects[0];
  const otherWorker = createWorker("owner-a", "worker-b", "Other Worker");
  project.workers!.push(otherWorker);
  project.agents.push(createWorkerAgent(otherWorker, setup.liveOwner()));
  const progress = "Worker progress with details";
  const final = "Worker final report";
  const userText = "User follow-up";
  const otherText = "Report from the other worker";
  const uncertainText = "A report with uncertain delivery";
  setup.transport.response = async (method) => {
    if (method === "thread/read") {
      return {
        thread: {
          id: "thread-worker-a",
          turns: [
            {
              id: "worker-turn",
              status: "completed",
              items: [{ type: "agentMessage", id: "final", text: final }],
            },
          ],
        },
      };
    }
    if (method === "turn/start") {
      return { turn: { id: "next-owner-turn", status: "inProgress" } };
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };
  const enqueue = (input: {
    messageId: string;
    body: string;
    workerId?: string;
    artifactReferences?: string[];
    workerError?: boolean;
  }) =>
    setup.internals.enqueueWorkerMessageToOwner({
      projectId: "project-a",
      ownerId: "owner-a",
      workerId: "worker-a",
      ...input,
    });
  await setup.turn("owner-turn");
  await enqueue({ messageId: "progress", body: progress });
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "user-follow-up",
    body: userText,
  });
  await enqueue({
    messageId: "other-report",
    workerId: otherWorker.id,
    body: otherText,
  });
  await enqueue({
    messageId: "final-report",
    body: final,
    artifactReferences: ["Research Worker/report"],
    workerError: true,
  });
  await enqueue({ messageId: "uncertain-report", body: uncertainText });
  await setup.internals.persistStateUpdate((state) => ({
    ...state,
    queuedMessages: state.queuedMessages?.map((record) =>
      record.clientUserMessageId === "uncertain-report"
        ? { ...record, outcomeUnknown: true }
        : record,
    ),
  }));

  const history = {
    accepted: true,
    messages: [{ role: "worker", text: final }],
  };
  const results = await Promise.all([
    read({ mode: "detail", limit: 1, truncate: 2 }),
    read({ mode: "detail", limit: 1, truncate: 2 }),
  ]);
  expect(results).toEqual(
    expect.arrayContaining([
      {
        ...history,
        queuedMessages: [
          { text: progress },
          {
            text: final,
            artifactReferences: ["Research Worker/report"],
            workerError: true,
          },
        ],
      },
      history,
    ]),
  );
  expect(
    setup.durableState.queuedMessages?.map(
      (record) => record.clientUserMessageId,
    ),
  ).toEqual(["user-follow-up", "other-report", "uncertain-report"]);
  const conversation =
    setup.coordinator.snapshot().projects[0].conversations[0];
  expect(
    conversation.messages.map((message) => message.clientUserMessageId),
  ).toEqual(["user-follow-up", "other-report", "uncertain-report"]);

  await setup.turn("owner-turn", true);
  await vi.waitFor(() => {
    const starts = setup.transport.requestCalls.filter(
      (call) => call.method === "turn/start",
    );
    expect(starts).toHaveLength(1);
    const input = (starts[0].params as { input: { text: string }[] }).input[0]
      .text;
    expect(input).toContain(userText);
    expect(input).toContain(otherText);
    expect(input).not.toContain(progress);
    expect(input).not.toContain(final);
    expect(input).not.toContain(uncertainText);
  });
});

test.each(["thread read", "queue write"])(
  "worker_read preserves the queued reports after a failed %s",
  async (failure) => {
    let fail = false;
    const setup = await harness({
      write: async () => {
        if (fail && failure === "queue write")
          throw new Error("Queue write failed");
      },
    });
    const read = bindWorkerRead(setup);
    setup.transport.response = async (method) => {
      if (method !== "thread/read")
        throw new Error(`Unexpected App Server request: ${method}`);
      if (fail && failure === "thread read")
        throw new Error("Worker read failed");
      return { thread: { id: "thread-worker-a", turns: [] } };
    };
    await setup.turn("owner-turn");
    for (const message of ["first-report", "second-report"]) {
      await setup.internals.enqueueWorkerMessageToOwner({
        projectId: "project-a",
        ownerId: "owner-a",
        workerId: "worker-a",
        messageId: message,
        body: message,
      });
    }
    const queuedBefore = setup.durableState.queuedMessages;
    fail = true;
    expect(await read()).toEqual({
      accepted: false,
      error:
        failure === "thread read" ? "Worker read failed" : "Queue write failed",
    });
    expect(setup.durableState.queuedMessages).toEqual(queuedBefore);
    expect(setup.internals.persistedState.queuedMessages).toEqual(queuedBefore);
    fail = false;
    expect(await read()).toEqual({
      accepted: true,
      mode: "summary",
      summary: { message: "", editedFiles: [], commands: [] },
      queuedMessages: [{ text: "first-report" }, { text: "second-report" }],
    });
    expect(setup.durableState.queuedMessages).toEqual([]);
  },
);

async function exerciseStageSaveOrdering(input: {
  initialStage: "mvp" | undefined;
  failPreparation?: boolean;
}): Promise<void> {
  const releaseAttemptPersist = deferred<void>();
  let blockedAttemptWrite = false;
  let failAttemptWrite = input.failPreparation ?? false;
  const setup = await harness({
    write: async (state) => {
      if (
        !blockedAttemptWrite &&
        state.userMessageAttempts?.some((attempt) =>
          attempt.members.some(
            (member) => member.clientUserMessageId === "stage-ordering",
          ),
        )
      ) {
        blockedAttemptWrite = true;
        await releaseAttemptPersist.promise;
        if (failAttemptWrite) {
          failAttemptWrite = false;
          throw new Error("injected prepared attempt persistence failure");
        }
      }
    },
  });
  setup.internals.state.projects[0].developmentStage = input.initialStage;
  setup.liveOwner().activeTurnId = "stage-ordering-active";
  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "stage-ordering",
      body: "stage ordering",
    }),
  ).resolves.toMatchObject({ outcome: "queued" });

  const startResponse = deferred<unknown>();
  setup.transport.response = async () => startResponse.promise;
  setup.idle();
  const dispatch =
    setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage({
      kind: "agent",
      projectId: "project-a",
      agentId: "owner-a",
    });
  await vi.waitFor(() => expect(blockedAttemptWrite).toBe(true));

  let stageSaveFinished = false;
  const stageSave = setup.coordinator
    .setProjectDevelopmentStage("project-a", "mmp")
    .then(() => {
      stageSaveFinished = true;
    });
  await flush();
  expect(stageSaveFinished).toBe(false);

  releaseAttemptPersist.resolve();
  if (input.failPreparation) {
    await stageSave;
    await dispatch;
    expect(stageSaveFinished).toBe(true);
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(0);
    expect(setup.internals.state.projects[0].developmentStage).toBe("mmp");
    return;
  }

  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(1),
  );
  await stageSave;
  expect(stageSaveFinished).toBe(true);
  expect(setup.internals.state.projects[0].developmentStage).toBe("mmp");

  const start = setup.transport.requestCalls.find(
    (call) => call.method === "turn/start",
  )!;
  const params = start.params as Record<string, unknown>;
  const context = params.additionalContext as
    Record<string, { kind: string; value: string }> | undefined;
  if (input.initialStage === undefined) {
    expect(
      context?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY],
    ).toBeUndefined();
  } else {
    expect(
      context?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY]?.value,
    ).toContain("Current project development stage: MVP.");
  }
  expect(
    setup.durableState.userMessageAttempts?.[0]?.additionalContext,
  ).toEqual(context);

  startResponse.resolve({
    turn: { id: "stage-ordering-turn", status: "inProgress", items: [] },
  });
  await dispatch;
}

type DispatchHarness = Awaited<ReturnType<typeof harness>>;

async function configureSingleRevertFixture(
  setup: DispatchHarness,
  mode: "success" | "lost-notification" | "json-error",
): Promise<void> {
  setup.liveOwner().status = "Idle";
  setup.liveOwner().activeTurnId = undefined;
  const conversation = setup.internals.state.projects[0]!.conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  const message = {
    kind: "message" as const,
    id: "revert-message",
    authorKind: "user" as const,
    authorLabel: "User",
    body: "Original prompt",
    createdAt: "2026-11-18T00:00:00.000Z",
    deliveryStatus: "sent" as const,
    clientUserMessageId: "revert-message",
    turnId: "revert-turn",
    itemId: "revert-provider-user",
  };
  conversation.timelineItems = [message];
  conversation.messages = [message];
  setup.internals.persistedState.userMessageAttempts = [
    {
      version: 1,
      wireRequestId: message.id,
      targetKind: "agent",
      targetId: "owner-a",
      projectId: "project-a",
      conversationId: conversation.id,
      threadId: "thread-owner-a",
      inputText: message.body,
      members: [
        {
          clientUserMessageId: message.id,
          body: message.body,
          dispatchMode: "queue",
          createdAt: message.createdAt,
        },
      ],
      createdAt: message.createdAt,
    },
  ];
  setup.internals.persistedState.userMessageOutcomes = [
    {
      version: 1,
      clientUserMessageId: message.id,
      targetKind: "agent",
      targetId: "owner-a",
      projectId: "project-a",
      body: message.body,
      dispatchMode: "queue",
      outcome: "accepted",
      turnId: message.turnId,
      createdAt: message.createdAt,
      latestAttemptId: message.id,
    },
  ];
  setup.transport.response = async (method) => {
    if (method === "thread/read") {
      return {
        thread: {
          id: "thread-owner-a",
          historyMode: "paginated",
          ephemeral: false,
          status: { type: "idle" },
          turns: [
            {
              id: "revert-turn",
              status: "completed",
              items: [
                {
                  id: "revert-provider-user",
                  type: "userMessage",
                  clientId: message.id,
                  content: [{ text: message.body }],
                },
              ],
            },
          ],
        },
      };
    }
    if (method === "thread/revert") {
      if (mode === "json-error") {
        throw new AppServerRequestError(
          { message: "provider internal error", appServerCode: -32603 },
          "rejected",
        );
      }
      if (mode === "success") {
        queueMicrotask(() => {
          void setup.internals.appServerRouter.handleNotification({
            method: "thread/reverted",
            params: { threadId: "thread-owner-a" },
          });
        });
      }
      return { thread: { id: "thread-owner-a", turns: [] } };
    }
    return {};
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

test("bootstrap releases an Owner recovery pause only after queued reconciliation", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const acceptedAttemptId = "startup-accepted-attempt";
  const acceptedId = "startup-accepted-marker";
  const acceptedMember = {
    clientUserMessageId: acceptedId,
    body: "Accepted before restart",
    dispatchMode: "queue" as const,
    createdAt: "2026-11-08T00:00:01.000Z",
  };
  const acceptedAttempt: PersistedUserMessageAttemptV1 = {
    version: 1,
    wireRequestId: acceptedAttemptId,
    targetKind: "agent",
    targetId: "owner-a",
    projectId: "project-a",
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    inputText: "user: Accepted before restart",
    members: [acceptedMember],
    createdAt: acceptedMember.createdAt,
  };
  const acceptedQueuedMessage: PersistedQueuedMessageV1 = {
    version: 1,
    ...acceptedMember,
    targetKind: "agent",
    targetId: "owner-a",
    projectId: "project-a",
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    latestAttemptId: acceptedAttemptId,
    acceptedTurnId: "accepted-before-restart-turn",
    acceptedAt: "2026-11-08T00:00:09.000Z",
  };
  persistedState.userMessageAttempts = [acceptedAttempt];
  const workerQueuedMessage: PersistedQueuedMessageV1 = {
    version: 1,
    clientUserMessageId: "worker-cold-start-queue",
    targetKind: "agent",
    targetId: "worker-a",
    projectId: "project-a",
    conversationId: "worker-a-conversation",
    threadId: "thread-worker-a",
    body: "Queued Worker input",
    dispatchMode: "queue",
    createdAt: "2026-11-08T00:00:02.000Z",
  };
  persistedState.queuedMessages = [acceptedQueuedMessage, workerQueuedMessage];

  const acceptedMarkerWriteStarted = deferred<void>();
  const finishAcceptedMarkerWrite = deferred<void>();
  const setup = await harness({
    persistedState,
    write: async (state) => {
      if (
        state.userMessageOutcomes?.some(
          (entry) => entry.clientUserMessageId === acceptedId,
        )
      ) {
        acceptedMarkerWriteStarted.resolve();
        await finishAcceptedMarkerWrite.promise;
      }
    },
  });
  const recovery = deferred<unknown>();
  let resumeCalls = 0;
  setup.transport.response = async (method) => {
    if (method === "thread/resume") {
      resumeCalls += 1;
      if (resumeCalls === 1) {
        return recovery.promise;
      }
      return {
        thread: {
          id: "thread-worker-a",
          status: { type: "idle" },
          turns: [],
        },
      };
    }
    if (method === "turn/start") {
      return {
        turn: { id: "owner-notice-turn", status: "inProgress", items: [] },
      };
    }
    return {};
  };

  const bootstrap = setup.internals.bootstrapPersistedProjects(true);
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "thread/resume",
      ),
    ).toHaveLength(1),
  );
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-during-recovery",
    body: "Progress during recovery",
  });
  const expectPublicDispatchBlocked = async () => {
    const error = "Project recovery is not complete";
    await expect(
      setup.coordinator.sendMessage("owner-a", {
        clientUserMessageId: "blocked-owner-send",
        body: "Keep the draft",
      }),
    ).rejects.toThrow(error);
    await expect(
      setup.coordinator.sendMessage("owner-a", {
        clientUserMessageId: "blocked-owner-steer",
        body: "Keep the draft",
        dispatchMode: "steer",
      }),
    ).rejects.toThrow(error);
    await expect(
      setup.coordinator.sendWorkerMessage("worker-a", {
        clientUserMessageId: "blocked-worker-send",
        body: "Keep the draft",
      }),
    ).rejects.toThrow(error);
    await expect(
      setup.coordinator.sendTemporarySessionMessage("session-a", {
        clientUserMessageId: "blocked-session-send",
        body: "Keep the draft",
      }),
    ).rejects.toThrow(error);
    await expect(
      setup.coordinator.retryQueuedMessage(
        "agent",
        "owner-a",
        acceptedId,
        "project-a",
      ),
    ).rejects.toThrow(error);
    await expect(
      setup.coordinator.resendAcceptedMessage(
        "agent",
        "owner-a",
        acceptedId,
        "project-a",
      ),
    ).rejects.toThrow(error);
    expect(
      setup.durableState.queuedMessages?.some((record) =>
        record.clientUserMessageId.startsWith("blocked-"),
      ),
    ).toBe(false);
  };
  await expectPublicDispatchBlocked();
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);

  recovery.resolve({
    thread: {
      id: "thread-owner-a",
      status: { type: "idle" },
      turns: [],
    },
  });
  await acceptedMarkerWriteStarted.promise;
  await expectPublicDispatchBlocked();
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(
    setup.durableState.queuedMessages?.some(
      (record) => record.clientUserMessageId === "notice-during-recovery",
    ),
  ).toBe(true);
  finishAcceptedMarkerWrite.resolve();
  await bootstrap;
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(1),
  );
  const start = setup.transport.requestCalls.find(
    (call) => call.method === "turn/start",
  );
  expect(start?.params).toMatchObject({
    input: [
      expect.objectContaining({
        text: "Worker Research Worker: Progress during recovery",
      }),
    ],
  });
  expect(setup.durableState.userMessageOutcomes).toContainEqual(
    expect.objectContaining({
      clientUserMessageId: acceptedId,
      turnId: "accepted-before-restart-turn",
      acceptedAt: "2026-11-08T00:00:09.000Z",
    }),
  );
  expect(
    setup.durableState.queuedMessages?.some(
      (record) => record.clientUserMessageId === "worker-cold-start-queue",
    ),
  ).toBe(true);
});

test("bootstrap batches notices that wait for Owner recovery, while a later notice follows FIFO", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const setup = await harness({ persistedState });
  const recovery = deferred<unknown>();
  let resumeCalls = 0;
  setup.transport.response = async (method, params) => {
    if (method === "thread/resume") {
      resumeCalls += 1;
      if (resumeCalls === 1) return recovery.promise;
      return {
        thread: {
          id: (params as { threadId?: string }).threadId,
          status: { type: "idle" },
          turns: [],
        },
      };
    }
    if (method === "turn/start") {
      return {
        turn: { id: "owner-notice-turn", status: "inProgress", items: [] },
      };
    }
    return {};
  };

  const bootstrap = setup.internals.bootstrapPersistedProjects(true);
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "thread/resume",
      ),
    ).toHaveLength(1),
  );
  await Promise.all([
    setup.internals.enqueueWorkerMessageToOwner({
      projectId: "project-a",
      ownerId: "owner-a",
      workerId: "worker-a",
      messageId: "notice-batch-first",
      body: "First progress",
    }),
    setup.internals.enqueueWorkerMessageToOwner({
      projectId: "project-a",
      ownerId: "owner-a",
      workerId: "worker-a",
      messageId: "notice-batch-second",
      body: "Second progress",
    }),
  ]);
  recovery.resolve({
    thread: {
      id: "thread-owner-a",
      status: { type: "idle" },
      turns: [],
    },
  });
  await bootstrap;
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(1),
  );
  const start = setup.transport.requestCalls.find(
    (call) => call.method === "turn/start",
  );
  expect(start?.params).toMatchObject({
    input: [
      expect.objectContaining({
        text: "Worker Research Worker: First progress\nWorker Research Worker: Second progress",
      }),
    ],
  });
});

test("a Worker notice queued during an active Owner turn dispatches after its terminal event", async () => {
  const setup = await harness();
  Object.assign(setup.liveOwner(), {
    status: "Running",
    activeTurnId: "owner-active-turn",
  });
  setup.transport.response = async (method) => {
    if (method === "turn/start") {
      return {
        turn: {
          id: "notice-after-owner-turn",
          status: "inProgress",
          items: [],
        },
      };
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-during-owner-turn",
    body: "Wait for the active Owner turn",
  });
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);

  await setup.turn("owner-active-turn", true);

  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(1),
  );
});

test.each(["interrupted", "failed"])(
  "a Worker notice does not release a recovered %s Owner",
  async (status) => {
    const source = await harness();
    const persistedState = source.durableState;
    persistedState.projects[0].workers = [createPersistedWorker()];
    const setup = await harness({ persistedState });
    setup.transport.response = async (method, params) => {
      if (method === "thread/resume") {
        const threadId = (params as { threadId?: string }).threadId;
        return {
          thread: {
            id: threadId,
            status: { type: "idle" },
            turns:
              threadId === "thread-owner-a"
                ? [
                    {
                      id: "interrupted-owner-turn",
                      status,
                      items: [],
                    },
                  ]
                : [],
          },
        };
      }
      throw new Error(`Unexpected App Server request: ${method}`);
    };

    const bootstrap = setup.internals.bootstrapPersistedProjects(true);
    await bootstrap;
    await setup.internals.enqueueWorkerMessageToOwner({
      projectId: "project-a",
      ownerId: "owner-a",
      workerId: "worker-a",
      messageId: "notice-after-interrupted-recovery",
      body: "Must not override interrupted recovery",
    });
    await flush();

    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(0);
    expect(
      setup.durableState.queuedMessages?.some(
        (record) =>
          record.clientUserMessageId === "notice-after-interrupted-recovery",
      ),
    ).toBe(true);
  },
);

test("an explicitly resumed interruption is not restored by a later completed snapshot", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const setup = await harness({ persistedState });
  let ownerResumeCount = 0;
  let turnCount = 0;
  setup.transport.response = async (method, params) => {
    if (method === "thread/resume") {
      const threadId = (params as { threadId?: string }).threadId;
      if (threadId === "thread-owner-a") ownerResumeCount += 1;
      return {
        thread: {
          id: threadId,
          status: { type: "idle" },
          turns:
            threadId === "thread-owner-a"
              ? [
                  {
                    id:
                      ownerResumeCount === 1
                        ? "old-interrupted"
                        : "user-resumed",
                    status:
                      ownerResumeCount === 1 ? "interrupted" : "completed",
                    items: [],
                  },
                ]
              : [],
        },
      };
    }
    if (method === "turn/start") {
      turnCount += 1;
      return {
        turn: {
          id: turnCount === 1 ? "user-resumed" : "worker-notice",
          status: "inProgress",
          items: [],
        },
      };
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };
  await setup.internals.bootstrapPersistedProjects(true);
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "explicitly-resume-interrupted",
    body: "Continue",
  });
  await setup.turn("user-resumed", true);
  await setup.internals.ownerRecoveryController.resumeOwner(
    "project-a",
    setup.owner(),
  );
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-after-completed-recovery",
    body: "Continue after the new completed turn",
  });
  await vi.waitFor(() => expect(turnCount).toBe(2));
});

test("a later Owner recovery preserves an independent safety pause", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const logRecords: DiagnosticsRecord[] = [];
  const setup = await harness({ persistedState, logRecords });
  let ownerResumeCount = 0;
  let turnCount = 0;
  setup.transport.response = async (method, params) => {
    if (method === "thread/resume") {
      const threadId = (params as { threadId?: string }).threadId;
      if (threadId === "thread-owner-a") ownerResumeCount += 1;
      return {
        thread: {
          id: threadId,
          status: { type: "idle" },
          turns:
            threadId === "thread-owner-a" && ownerResumeCount === 1
              ? [
                  {
                    id: "interrupted-before-user-resume",
                    status: "interrupted",
                    items: [],
                  },
                ]
              : [
                  {
                    id: "completed-after-user-resume",
                    status: "completed",
                    items: [],
                  },
                ],
        },
      };
    }
    if (method === "turn/start") {
      turnCount += 1;
      return {
        turn: { id: "explicit-user-resume", status: "inProgress", items: [] },
      };
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };

  await setup.internals.bootstrapPersistedProjects(true);
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "explicitly-resume-before-safety-pause",
    body: "Continue after the interrupted turn",
  });
  await setup.turn("explicit-user-resume", true);
  setup.internals.messageDispatchController.pauseTarget(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
    "send-uncertain",
  );
  await setup.internals.ownerRecoveryController.resumeOwner(
    "project-a",
    setup.owner(),
  );
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-after-safe-recovery",
    body: "Must stay behind the independent safety pause",
  });
  await flush();

  expect(ownerResumeCount).toBe(2);
  expect(turnCount).toBe(1);
  expect(
    setup.durableState.queuedMessages?.some(
      (record) => record.clientUserMessageId === "notice-after-safe-recovery",
    ),
  ).toBe(true);
  const skipped = logRecords.find(
    (record) => record.event === "message.queue.dispatch.skipped",
  );
  expect(skipped).toMatchObject({
    category: "paused:send-uncertain",
    itemId: "notice-after-safe-recovery",
    detail: "headStatus=queued",
  });
  expect(JSON.stringify(skipped)).not.toContain(
    "Must stay behind the independent safety pause",
  );
});

test("a Worker notice does not release a failed Owner recovery pause", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const setup = await harness({ persistedState });
  const recovery = deferred<unknown>();
  let resumeCalls = 0;
  setup.transport.response = async (method, params) => {
    if (method === "thread/resume") {
      resumeCalls += 1;
      if (resumeCalls === 1) return recovery.promise;
      return {
        thread: {
          id: (params as { threadId?: string }).threadId,
          status: { type: "idle" },
          turns: [],
        },
      };
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };

  const bootstrap = setup.internals.bootstrapPersistedProjects(true);
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "thread/resume",
      ),
    ).toHaveLength(1),
  );
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-after-failed-recovery",
    body: "Must wait for recovery",
  });
  recovery.reject(new Error("Owner resume failed"));
  await bootstrap;
  await flush();

  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(
    setup.durableState.queuedMessages?.some(
      (record) => record.clientUserMessageId === "notice-after-failed-recovery",
    ),
  ).toBe(true);
});

test("bootstrap does not auto-dispatch a preexisting user queue without a Worker notice", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  persistedState.queuedMessages = [
    {
      version: 1,
      clientUserMessageId: "old-user-queue",
      targetKind: "agent",
      targetId: "owner-a",
      projectId: "project-a",
      conversationId: "owner-a-conversation",
      threadId: "thread-owner-a",
      body: "Do not auto-send after cold start",
      dispatchMode: "queue",
      createdAt: "2026-11-08T00:00:03.000Z",
    },
  ];
  const logRecords: DiagnosticsRecord[] = [];
  const setup = await harness({ persistedState, logRecords });
  setup.transport.response = async (method, params) => {
    if (method === "thread/resume") {
      return {
        thread: {
          id: (params as { threadId?: string }).threadId,
          status: { type: "idle" },
          turns: [],
        },
      };
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };

  await setup.internals.bootstrapPersistedProjects(true);
  await flush();

  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(
    setup.internals.messageDispatchController.isTargetPaused({
      kind: "agent",
      projectId: "project-a",
      agentId: "owner-a",
    }),
  ).toBe(true);
  expect(setup.durableState.queuedMessages).toMatchObject([
    { clientUserMessageId: "old-user-queue" },
  ]);
});

test("a Worker notice does not bypass an unknown FIFO head after bootstrap", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  persistedState.queuedMessages = [
    {
      version: 1,
      clientUserMessageId: "unknown-old-head",
      targetKind: "agent",
      targetId: "owner-a",
      projectId: "project-a",
      conversationId: "owner-a-conversation",
      threadId: "thread-owner-a",
      body: "May have been delivered before restart",
      dispatchMode: "queue",
      createdAt: "2026-11-08T00:00:04.000Z",
      requiresRetry: true,
      outcomeUnknown: true,
      error: "Previous send outcome is unknown",
    },
  ];
  const setup = await harness({ persistedState });
  setup.transport.response = async (method, params) => {
    if (method === "thread/resume") {
      return {
        thread: {
          id: (params as { threadId?: string }).threadId,
          status: { type: "idle" },
          turns: [],
        },
      };
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };

  await setup.internals.bootstrapPersistedProjects(true);
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-behind-unknown-head",
    body: "Must not bypass uncertain earlier send",
  });
  await flush();

  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(
    setup.durableState.queuedMessages?.map(
      (record) => record.clientUserMessageId,
    ),
  ).toEqual(["unknown-old-head", "notice-behind-unknown-head"]);
  expect(setup.durableState.queuedMessages?.[0]?.outcomeUnknown).toBe(true);
});

test("Owner resume persistence failure propagates and leaves its notice paused", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const setup = await harness({ persistedState });
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-before-owner-resume-write-failure",
    body: "Remain paused on failed recovery",
  });
  const internals = setup.internals as typeof setup.internals & {
    appServerFailed: boolean;
  };
  internals.appServerFailed = true;
  setup.transport.response = async (method) => {
    if (method === "thread/resume") {
      throw new Error("Owner recovery transport failed");
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };
  const bootstrapOutcome = setup.internals
    .bootstrapPersistedProjects(true)
    .then(
      () => undefined,
      (error: unknown) => error,
    );

  const bootstrapError = await bootstrapOutcome;
  expect(bootstrapError).toBeInstanceOf(Error);
  expect((bootstrapError as Error).message).toBe(
    "Owner recovery transport failed",
  );
  expect(setup.internals.state.runtime).toMatchObject({
    status: "recovery-failed",
    detail: "Owner recovery transport failed",
  });
  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "send-after-bootstrap-failure",
      body: "Keep this draft",
    }),
  ).rejects.toThrow("Project recovery failed");
  await expect(
    setup.coordinator.retryQueuedMessage(
      "agent",
      "owner-a",
      "notice-before-owner-resume-write-failure",
      "project-a",
    ),
  ).rejects.toThrow("Project recovery failed");
  expect(
    setup.durableState.queuedMessages?.some(
      (record) => record.clientUserMessageId === "send-after-bootstrap-failure",
    ),
  ).toBe(false);
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(
    setup.internals.messageDispatchController.isTargetPaused({
      kind: "agent",
      projectId: "project-a",
      agentId: "owner-a",
    }),
  ).toBe(true);
});

test("accepted-marker persistence failure propagates from bootstrap and keeps Owner FIFO paused", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const attemptId = "failed-marker-write-attempt";
  const member = {
    clientUserMessageId: "failed-marker-write-message",
    body: "Accepted before restart",
    dispatchMode: "queue" as const,
    createdAt: "2026-11-08T00:00:05.000Z",
  };
  persistedState.userMessageAttempts = [
    {
      version: 1,
      wireRequestId: attemptId,
      targetKind: "agent",
      targetId: "owner-a",
      projectId: "project-a",
      conversationId: "owner-a-conversation",
      threadId: "thread-owner-a",
      inputText: "user: Accepted before restart",
      members: [member],
      createdAt: member.createdAt,
    },
  ];
  const unknownHead: PersistedQueuedMessageV1 = {
    version: 1,
    clientUserMessageId: "unknown-head-before-marker",
    targetKind: "agent",
    targetId: "owner-a",
    projectId: "project-a",
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    body: "Unknown before restart",
    dispatchMode: "queue",
    createdAt: "2026-11-08T00:00:04.000Z",
    requiresRetry: true,
    outcomeUnknown: true,
    error: "Previous send outcome is unknown",
  };
  const acceptedMarker: PersistedQueuedMessageV1 = {
    version: 1,
    ...member,
    targetKind: "agent",
    targetId: "owner-a",
    projectId: "project-a",
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    latestAttemptId: attemptId,
    acceptedTurnId: "accepted-marker-turn",
  };
  persistedState.queuedMessages = [unknownHead, acceptedMarker];
  const setup = await harness({
    persistedState,
    write: async (state) => {
      if (
        state.userMessageOutcomes?.some(
          (entry) => entry.clientUserMessageId === member.clientUserMessageId,
        )
      ) {
        throw new Error("Accepted outcome persistence failed");
      }
      if (
        state.queuedMessages?.some(
          (entry) => entry.clientUserMessageId === member.clientUserMessageId,
        ) &&
        !state.queuedMessages.some(
          (entry) =>
            entry.clientUserMessageId === "notice-after-marker-failure",
        )
      ) {
        throw new Error("Accepted marker persistence failed");
      }
    },
  });
  let resumeCalls = 0;
  setup.transport.response = async (method, params) => {
    if (method === "thread/resume") {
      resumeCalls += 1;
      return {
        thread: {
          id: (params as { threadId?: string }).threadId,
          status: { type: "idle" },
          turns: [],
        },
      };
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };

  const bootstrapOutcome = setup.internals
    .bootstrapPersistedProjects(true)
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  await vi.waitFor(() => expect(resumeCalls).toBe(2));
  const bootstrapError = await bootstrapOutcome;
  expect(bootstrapError).toBeInstanceOf(Error);
  expect((bootstrapError as Error).message).toBe(
    "Accepted marker persistence failed",
  );
  expect(setup.internals.state.runtime).toMatchObject({
    status: "recovery-failed",
    detail: "Accepted marker persistence failed",
  });
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(
    setup.internals.messageDispatchController.isTargetPaused({
      kind: "agent",
      projectId: "project-a",
      agentId: "owner-a",
    }),
  ).toBe(true);

  expect(
    setup.durableState.queuedMessages?.map(
      (record) => record.clientUserMessageId,
    ),
  ).toEqual([unknownHead.clientUserMessageId, member.clientUserMessageId]);

  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "send-after-marker-failure",
      body: "Must remain a draft",
    }),
  ).rejects.toThrow("Project recovery failed");
  await expect(
    setup.coordinator.retryQueuedMessage(
      "agent",
      "owner-a",
      unknownHead.clientUserMessageId,
      "project-a",
    ),
  ).rejects.toThrow("Project recovery failed");
  await expect(
    setup.coordinator.resendAcceptedMessage(
      "agent",
      "owner-a",
      member.clientUserMessageId,
      "project-a",
    ),
  ).rejects.toThrow("Project recovery failed");
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-after-marker-failure",
    body: "Still allowed to queue",
  });
  await flush();
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(
    setup.durableState.queuedMessages?.map(
      (record) => record.clientUserMessageId,
    ),
  ).toEqual([
    unknownHead.clientUserMessageId,
    member.clientUserMessageId,
    "notice-after-marker-failure",
  ]);
  expect(setup.durableState.queuedMessages?.[0]?.outcomeUnknown).toBe(true);
});

test("a later Owner recovery failure keeps earlier Owner queues behind bootstrap", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  const owner = persistedState.projects[0].owners[0];
  persistedState.projects[0].owners.push({
    ...owner,
    id: "owner-b",
    clientCreateOwnerId: "create-owner-b",
    name: "Second Owner",
    branch: "owner/second",
    worktreePath: "/work/owner-b",
    threadId: "thread-owner-b",
  });
  persistedState.projects[0].workers = [createPersistedWorker()];
  const notice: PersistedQueuedMessageV1 = {
    version: 1,
    clientUserMessageId: "owner-a-notice-before-owner-b-failure",
    targetKind: "agent",
    targetId: "owner-a",
    projectId: "project-a",
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    body: "Keep queued through Owner B recovery failure",
    sender: { kind: "worker", workerId: "worker-a", name: "Research Worker" },
    dispatchMode: "queue",
    createdAt: "2026-11-08T00:00:06.000Z",
    requiresRetry: true,
    error: "Previous send failed",
  };
  persistedState.queuedMessages = [notice];
  const setup = await harness({ persistedState });
  const ownerRecoveryError = new Error("Owner B thread resume failed");
  const internals = setup.internals as typeof setup.internals & {
    appServerFailed: boolean;
  };
  setup.transport.response = async (method, params) => {
    if (method === "thread/resume") {
      const threadId = (params as { threadId?: string }).threadId;
      if (threadId === "thread-owner-b") {
        internals.appServerFailed = true;
        throw ownerRecoveryError;
      }
      return {
        thread: {
          id: threadId,
          status: { type: "idle" },
          turns: [],
        },
      };
    }
    throw new Error(`Unexpected App Server request: ${method}`);
  };

  await expect(setup.internals.bootstrapPersistedProjects(true)).rejects.toBe(
    ownerRecoveryError,
  );
  expect(
    setup.transport.requestCalls
      .filter((call) => call.method === "thread/resume")
      .map((call) => (call.params as { threadId?: string }).threadId),
  ).toEqual(["thread-owner-a", "thread-owner-b"]);
  expect(setup.internals.state.runtime).toMatchObject({
    status: "recovery-failed",
    detail: ownerRecoveryError.message,
  });
  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "owner-a-send-after-owner-b-failure",
      body: "Keep as an unsent draft",
    }),
  ).rejects.toThrow("Project recovery failed");
  await expect(
    setup.coordinator.retryQueuedMessage(
      "agent",
      "owner-a",
      notice.clientUserMessageId,
      "project-a",
    ),
  ).rejects.toThrow("Project recovery failed");
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(setup.durableState.queuedMessages).toMatchObject([
    { clientUserMessageId: notice.clientUserMessageId, requiresRetry: true },
  ]);
});

test("Owner safety pause survives recovery wake and keeps a Worker notice queued", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const setup = await harness({ persistedState });
  const recovery = deferred<unknown>();
  let resumeCalls = 0;
  setup.transport.response = async (method) => {
    if (method === "thread/resume") {
      resumeCalls += 1;
      if (resumeCalls === 1) return recovery.promise;
      return {
        thread: {
          id: "thread-worker-a",
          status: { type: "idle" },
          turns: [],
        },
      };
    }
    return {
      turn: { id: "unexpected-turn", status: "inProgress", items: [] },
    };
  };

  const bootstrap = setup.internals.bootstrapPersistedProjects(true);
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "thread/resume",
      ),
    ).toHaveLength(1),
  );
  setup.internals.messageDispatchController.pauseTarget(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
    "user-interruption",
  );
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-safety-paused",
    body: "Must remain queued",
  });
  recovery.resolve({
    thread: {
      id: "thread-owner-a",
      status: { type: "idle" },
      turns: [],
    },
  });
  await bootstrap;
  await flush();
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  expect(
    setup.durableState.queuedMessages?.some(
      (record) => record.clientUserMessageId === "notice-safety-paused",
    ),
  ).toBe(true);
});

test("pending-action readiness stays blocking and logs gate metadata without message bodies", async () => {
  const logRecords: DiagnosticsRecord[] = [];
  const setup = await harness({ logRecords });
  Object.assign(setup.liveOwner(), { status: "Idle", activeTurnId: undefined });
  const internals = setup.internals as typeof setup.internals & {
    pendingActionsByActionId: Map<
      string,
      { projectId: string; ownerId: string; conversationId: string }
    >;
  };
  internals.pendingActionsByActionId.set("action-pending", {
    projectId: "project-a",
    ownerId: "owner-a",
    conversationId: "owner-a-conversation",
  });

  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-blocked-by-action",
    body: "Private progress body must not enter diagnostics",
  });
  await flush();

  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(0);
  const skipped = logRecords.find(
    (record) => record.event === "message.queue.dispatch.skipped",
  );
  expect(skipped).toMatchObject({
    projectId: "project-a",
    ownerId: "owner-a",
    itemId: "notice-blocked-by-action",
    category: "readiness:pending-action",
    detail: "headStatus=queued",
  });
  expect(JSON.stringify(logRecords)).not.toContain(
    "Private progress body must not enter diagnostics",
  );
});

test("non-retryable error pauses the target with an explicit diagnostic source", async () => {
  const logRecords: DiagnosticsRecord[] = [];
  const setup = await harness({ logRecords });
  const privateBody = "Private error detail must not enter queue diagnostics";
  const noticeBody = "Private Worker progress must not enter queue diagnostics";
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-before-router-error",
    body: noticeBody,
  });
  await setup.internals.appServerRouter.handleNotification({
    method: "error",
    params: {
      threadId: "thread-owner-a",
      turnId: "active-owner-turn",
      willRetry: false,
      error: { message: privateBody },
    },
  });
  await vi.waitFor(() =>
    expect(logRecords).toContainEqual(
      expect.objectContaining({
        event: "message.queue.paused",
        category: "app-server-error",
        ownerId: "owner-a",
        itemId: "notice-before-router-error",
        detail: "headStatus=queued",
      }),
    ),
  );
  const queueLogs = logRecords.filter(
    (record) =>
      record.event === "message.queue.paused" ||
      record.event === "message.queue.dispatch.skipped",
  );
  expect(JSON.stringify(queueLogs)).not.toContain(privateBody);
  expect(JSON.stringify(queueLogs)).not.toContain(noticeBody);
});

test("real router actions block only their owning Owner or Worker conversation", async () => {
  const setup = await harness();
  const project = setup.internals.state.projects[0];
  const owner = project.agents.find((agent) => agent.id === "owner-a")!;
  const workerA = project.agents.find((agent) => agent.id === "worker-a")!;
  const workerBRecord = createWorker("owner-a", "worker-b", "Worker B");
  const workerB = createWorkerAgent(workerBRecord, owner);
  project.workers!.push(workerBRecord);
  project.agents.push(workerB);
  project.conversations.push({
    id: workerB.conversationId,
    kind: "worker",
    title: workerB.name,
    origin: "live",
    agentId: workerB.id,
    messages: [],
    timelineItems: [],
  });
  for (const agent of [owner, workerA, workerB]) {
    Object.assign(agent, { status: "Idle", activeTurnId: undefined });
  }

  let turnNumber = 0;
  setup.transport.response = async (method) => {
    expect(method).toBe("turn/start");
    turnNumber += 1;
    return {
      turn: {
        id: `action-isolation-turn-${turnNumber}`,
        status: "inProgress",
        items: [],
      },
    };
  };

  const requestApproval = async (id: string, threadId: string) =>
    setup.internals.appServerRouter.handleRequest({
      id,
      method: "item/commandExecution/requestApproval",
      params: {
        threadId,
        turnId: `turn-${id}`,
        itemId: `item-${id}`,
        command: "pnpm test",
        cwd: "/work/owner-a",
        availableDecisions: ["accept", "decline"],
      },
    });

  await requestApproval("worker-a-approval", "thread-worker-a");
  await requestApproval("owner-approval", "thread-owner-a");

  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "owner-blocked-by-own-approval",
      body: "Owner is blocked by its own approval",
    }),
  ).rejects.toThrow("Resolve the pending action before sending a message");
  await expect(
    setup.coordinator.sendMessage("worker-a", {
      clientUserMessageId: "worker-a-blocked-by-own-approval",
      body: "Worker A is blocked by its own approval",
    }),
  ).rejects.toThrow(
    "Please wait for the user to resolve the pending action; this Worker cannot be operated until then.",
  );

  const workerBResult = await setup.coordinator.sendMessage("worker-b", {
    clientUserMessageId: "worker-b-independent-of-other-approvals",
    body: "Worker B is independent",
  });
  expect(workerBResult.outcome).toBe("accepted");

  const workerApprovalResponse: ActionResponseRequest = {
    actionKind: "item/commandExecution/requestApproval",
    response: { decision: "accept" },
  };
  await setup.coordinator.respondAction(
    "worker-a-approval",
    workerApprovalResponse,
  );
  await expect(
    setup.coordinator.sendMessage("worker-a", {
      clientUserMessageId: "worker-a-still-blocked-while-responding",
      body: "A responding approval remains blocking",
    }),
  ).rejects.toThrow(
    "Please wait for the user to resolve the pending action; this Worker cannot be operated until then.",
  );
  await setup.coordinator.respondAction("owner-approval", {
    actionKind: "item/commandExecution/requestApproval",
    response: { decision: "accept" },
  });
  await setup.internals.appServerRouter.handleNotification({
    method: "serverRequest/resolved",
    params: { threadId: "thread-owner-a", requestId: "owner-approval" },
  });
  Object.assign(
    setup.internals.state.projects[0].agents.find(
      (agent) => agent.id === owner.id,
    )!,
    {
      status: "Idle",
      activeTurnId: undefined,
      branch: "owner/backend",
    },
  );
  const ownerResult = await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "owner-released-after-resolution",
    body: "Owner is released after its own action resolves",
  });
  expect(ownerResult.outcome).toBe("accepted");

  Object.assign(
    setup.internals.state.projects[0].agents.find(
      (agent) => agent.id === workerB.id,
    )!,
    { status: "Idle", activeTurnId: undefined },
  );
  Object.assign(
    setup.internals.state.projects[0].agents.find(
      (agent) => agent.id === owner.id,
    )!,
    { status: "Idle", activeTurnId: undefined },
  );
  await expect(
    setup.coordinator.deleteOwner("owner-a", {
      clientDeleteOwnerId: "delete-owner-with-worker-action",
      worktreeMode: "keep",
    } satisfies DeleteOwnerRequest),
  ).rejects.toThrow(
    "Resolve the pending Action Required before deleting the Owner",
  );

  await setup.internals.appServerRouter.handleNotification({
    method: "serverRequest/resolved",
    params: { threadId: "thread-worker-a", requestId: "worker-a-approval" },
  });
  Object.assign(
    setup.internals.state.projects[0].agents.find(
      (agent) => agent.id === workerA.id,
    )!,
    { status: "Idle", activeTurnId: undefined },
  );
  const workerAResult = await setup.coordinator.sendMessage("worker-a", {
    clientUserMessageId: "worker-a-released-after-resolution",
    body: "Worker A is released after resolution",
  });
  expect(workerAResult.outcome).toBe("accepted");

  Object.assign(
    setup.internals.state.projects[0].agents.find(
      (agent) => agent.id === owner.id,
    )!,
    { status: "Idle", activeTurnId: undefined },
  );
  const otherProject = structuredClone(setup.internals.state.projects[0]);
  const otherProjectOwner = {
    ...owner,
    id: "owner-other-project",
    name: "Other Project Owner",
    conversationId: "other-project-owner-conversation",
    threadId: "thread-other-project-owner",
  };
  otherProject.id = "project-other";
  otherProject.name = "Other project";
  otherProject.agents = [otherProjectOwner];
  otherProject.workers = [];
  otherProject.ownerRequests = [];
  otherProject.conversations = [
    {
      ...project.conversations.find(
        (conversation) => conversation.kind === "owner",
      )!,
      id: otherProjectOwner.conversationId,
      agentId: otherProjectOwner.id,
    },
  ];
  setup.internals.state.projects.push(otherProject);
  await requestApproval("other-project-approval", "thread-other-project-owner");
  Object.assign(owner, { status: "Idle", activeTurnId: undefined });
  const projectIsolatedResult = await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "owner-independent-of-other-project-action",
    body: "Another project's approval must not block this Owner",
  });
  expect(projectIsolatedResult.outcome).toBe("accepted");
});

test.each([
  ["owner", "resolution-before-completion"],
  ["owner", "completion-before-resolution"],
  ["worker", "completion-before-resolution"],
] as const)(
  "a resolved approval wakes one queued %s message in either event order (%s)",
  async (targetKind, order) => {
    const setup = await harness();
    const targetAgentId = targetKind === "worker" ? "worker-a" : "owner-a";
    const targetThreadId =
      targetKind === "worker" ? "thread-worker-a" : "thread-owner-a";
    const targetConversationId =
      targetKind === "worker"
        ? "worker-a-conversation"
        : "owner-a-conversation";
    const targetAgent = setup.internals.state.projects[0].agents.find(
      (agent) => agent.id === targetAgentId,
    )!;
    Object.assign(targetAgent, {
      status: "Running",
      activeTurnId: "approval-turn",
    });
    setup.transport.response = async (method) => {
      if (method === "turn/start") {
        return {
          turn: { id: "queued-turn", status: "inProgress", items: [] },
        };
      }
      return {};
    };

    await setup.internals.appServerRouter.handleRequest({
      id: "approval-request",
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: targetThreadId,
        turnId: "approval-turn",
        itemId: "approval-item",
        command: "pnpm test",
        cwd: "/work/owner-a",
        availableDecisions: ["accept"],
      },
    });

    const queued: PersistedQueuedMessageV1 = {
      version: 1,
      clientUserMessageId: "queued-behind-approval",
      targetKind: "agent",
      targetId: targetAgentId,
      projectId: "project-a",
      conversationId: targetConversationId,
      threadId: targetThreadId,
      body: "queued behind approval",
      dispatchMode: "queue",
      createdAt: "2026-11-10T00:00:00.000Z",
    };
    await setup.internals.messageDispatchController.persistQueuedMessage(
      queued,
    );
    setup.internals.messageDispatchController.recordQueuedMessageTimeline(
      queued,
    );
    await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
      { kind: "agent", projectId: "project-a", agentId: targetAgentId },
    );
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(0);

    await expect(
      setup.coordinator.respondAction("approval-request", {
        actionKind: "item/commandExecution/requestApproval",
        response: { decision: "accept" },
      }),
    ).resolves.toMatchObject({ actionId: "approval-request", accepted: true });

    if (order === "resolution-before-completion") {
      await setup.internals.appServerRouter.handleNotification({
        method: "serverRequest/resolved",
        params: { threadId: targetThreadId, requestId: "approval-request" },
      });
    }
    await setup.internals.appServerRouter.handleNotification({
      method: "turn/completed",
      params: {
        threadId: targetThreadId,
        turn: { id: "approval-turn", status: "completed", items: [] },
      },
    });
    if (order === "completion-before-resolution") {
      await setup.internals.appServerRouter.handleNotification({
        method: "serverRequest/resolved",
        params: { threadId: targetThreadId, requestId: "approval-request" },
      });
    }

    await vi.waitFor(() =>
      expect(
        setup.transport.requestCalls.filter(
          (call) => call.method === "turn/start",
        ),
      ).toHaveLength(1),
    );
  },
);

test("a Worker notice enqueued after bootstrap dispatches immediately to a healthy idle Owner", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const setup = await harness({ persistedState });
  let resumeCalls = 0;
  setup.transport.response = async (method, params) => {
    if (method === "thread/resume") {
      resumeCalls += 1;
      return {
        thread: {
          id: (params as { threadId?: string }).threadId,
          status: { type: "idle" },
          turns: [],
        },
      };
    }
    if (method === "turn/start") {
      return {
        turn: { id: "notice-after-bootstrap", status: "inProgress", items: [] },
      };
    }
    return {};
  };

  await setup.internals.bootstrapPersistedProjects(true);
  expect(resumeCalls).toBe(2);
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "notice-after-bootstrap",
    body: "Progress after recovery completed",
  });
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(1),
  );
});

test("a later user message queues behind an active Worker notice attempt", async () => {
  const setup = await harness();
  const target = {
    kind: "agent" as const,
    projectId: "project-a",
    agentId: "owner-a",
  };
  setup.liveOwner().activeTurnId = "prior-turn";
  await setup.internals.enqueueWorkerMessageToOwner({
    projectId: "project-a",
    ownerId: "owner-a",
    workerId: "worker-a",
    messageId: "first-worker-notice",
    body: "First notice",
  });
  const response = deferred<unknown>();
  setup.transport.response = async () => response.promise;
  setup.idle();
  const dispatch =
    setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
      target,
    );
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/start",
      ),
    ).toHaveLength(1),
  );

  const later = await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "later-user-message",
    body: "Later user message",
  });
  expect(later.outcome).toBe("queued");
  response.resolve({
    turn: { id: "first-notice-turn", status: "inProgress", items: [] },
  });
  await dispatch;

  expect(setup.durableState.queuedMessages).toMatchObject([
    { clientUserMessageId: "later-user-message", body: "Later user message" },
  ]);
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(1);
});

test.each(["queued", "sent"])(
  "worker_read recognizes a %s Worker terminal report",
  async (delivery) => {
    const setup = await harness();
    const read = bindWorkerRead(setup);
    if (delivery === "queued") await setup.turn("active-owner-turn");
    else setup.idle();
    const text = "🙂".repeat(110);
    const turn = {
      id: "worker-final-turn",
      status: "completed",
      items: [
        {
          id: "worker-final-answer",
          type: "agentMessage",
          phase: "final_answer",
          text,
        },
      ],
    };
    const worker = setup.internals.state.projects[0].agents.find(
      (agent) => agent.id === "worker-a",
    )!;
    Object.assign(worker, {
      status: "Running",
      activeTurnId: "worker-final-turn",
    });
    setup.transport.response = async (method) => {
      if (method === "thread/read")
        return { thread: { id: "thread-worker-a", turns: [turn] } };
      expect(method).toBe("turn/start");
      return {
        turn: {
          id: "owner-terminal-report-turn",
          status: "inProgress",
          items: [],
        },
      };
    };

    await setup.internals.appServerRouter.handleNotification({
      method: "turn/completed",
      params: { threadId: "thread-worker-a", turn },
    });
    const preview = {
      accepted: true,
      mode: "summary",
      summary: {
        alreadyRead: true,
        message: "🙂".repeat(100) + "…",
        editedFiles: [],
        commands: [],
      },
    };
    if (delivery === "queued") {
      expect(await Promise.all([read(), read()])).toEqual(
        expect.arrayContaining([
          {
            accepted: true,
            mode: "summary",
            summary: { message: text, editedFiles: [], commands: [] },
          },
          preview,
        ]),
      );
      expect(setup.durableState.queuedMessages ?? []).toHaveLength(0);
      await setup.turn("active-owner-turn", true);
      expect(
        setup.transport.requestCalls.some(
          (call) => call.method === "turn/start",
        ),
      ).toBe(false);
    } else {
      await vi.waitFor(() =>
        expect(
          setup.durableState.userMessageOutcomes?.[0]?.clientUserMessageId,
        ).toBe("worker-turn:worker-a:worker-final-turn"),
      );
      expect(
        setup.transport.requestCalls.filter(
          (call) => call.method === "turn/start",
        ),
      ).toHaveLength(1);
      expect(setup.durableState.userMessageAttempts?.[0]).toMatchObject({
        targetKind: "agent",
        targetId: "owner-a",
        members: [
          expect.objectContaining({
            clientUserMessageId: "worker-turn:worker-a:worker-final-turn",
          }),
        ],
      });
    }
    expect(await read()).toEqual(preview);
    expect(await read({ mode: "detail" })).toEqual({
      accepted: true,
      messages: [{ role: "worker", text }],
    });
  },
);

test("Worker terminal reports include only Artifacts first submitted in that turn", async () => {
  const source = await harness();
  const persistedState = source.durableState;
  persistedState.projects[0].workers = [createPersistedWorker()];
  const setup = await harness({ persistedState });
  const staging = await new ArtifactStore().prepareStaging({
    ownerRoot: join(
      dataDir!,
      "projects",
      "project-a",
      "temporary-documents",
      "owners",
      "owner-a",
    ),
    ownerId: "owner-a",
    workerId: "worker-a",
    workerName: "Research Worker",
  });
  const previousDraft = join(staging, "previous.md");
  const currentDraft = join(staging, "current.md");
  const submit = (path: string) =>
    setup.coordinator.submitArtifact(
      "project-a",
      "owner-a",
      "worker-a",
      "Research Worker",
      path,
    );
  const finish = (id: string) =>
    setup.internals.appServerRouter.handleNotification({
      method: "turn/completed",
      params: {
        threadId: "thread-worker-a",
        turn: {
          id,
          status: "completed",
          items: [
            {
              id: `${id}-answer`,
              type: "agentMessage",
              phase: "final_answer",
              text: id,
            },
          ],
        },
      },
    });

  const legacyDraft = join(staging, "legacy.md");
  await writeFile(legacyDraft, "# Artifact without a turn ID");
  await submit(legacyDraft);

  await setup.turn("first", false, "thread-worker-a");
  await writeFile(previousDraft, "# Previous report");
  await submit(previousDraft);
  await finish("first");

  await setup.turn("second", false, "thread-worker-a");
  await submit(previousDraft);
  await writeFile(currentDraft, "# Current report");
  await submit(currentDraft);
  await finish("second");

  await setup.turn("third", false, "thread-worker-a");
  await finish("third");

  expect(
    setup.durableState.queuedMessages?.map(({ body, artifactReferences }) => ({
      body,
      artifactReferences,
    })),
  ).toEqual([
    {
      body: "first\nArtifacts: Research Worker/previous",
      artifactReferences: ["Research Worker/previous"],
    },
    {
      body: "second\nArtifacts: Research Worker/current",
      artifactReferences: ["Research Worker/current"],
    },
    { body: "third", artifactReferences: undefined },
  ]);
  const artifacts = await setup.coordinator.listArtifacts(
    "project-a",
    "owner-a",
    "Research Worker",
    false,
  );
  expect(
    artifacts.map((artifact) => artifact.metadata.documentName).sort(),
  ).toEqual([
    "current",
    "legacy",
    "previous",
  ]);

  setup.coordinator.setMcpEndpoint("http://127.0.0.1:9999/api/internal/mcp");
  setup.internals.state.projects[0].repoPath = dataDir!;
  await mkdir(join(dataDir!, "FlowMemory"), { recursive: true });
  const lineNumberedText = "one\ntwo\nthree\n";
  await writeFile(
    join(dataDir!, "FlowMemory", "line-numbered.md"),
    lineNumberedText,
  );
  const ownerDirectory = await new TemporaryDocumentStore(
    dataDir!,
  ).prepareOwnerDirectory("project-a", "owner-a");
  await writeFile(join(ownerDirectory, "line-numbered.md"), lineNumberedText);
  const ownerLease = setup.internals.mcpBridgeController.createBindingLease({
    projectId: "project-a",
    ownerId: "owner-a",
    agentId: "owner-a",
    kind: "owner",
  });
  if (!ownerLease) throw new Error("Missing Owner MCP binding");
  const ownerServer = getRecord(
    getRecord(ownerLease.config.mcp_servers)?.owner,
  );
  const ownerToken = getString(
    getRecord(ownerServer?.env)?.OWNERFLOW_MCP_TOKEN,
  );
  if (!ownerToken) throw new Error("Missing Owner MCP token");
  ownerLease.handle.register("thread-owner-a");
  await expect(
    setup.coordinator.handleMcpBridgeRequest(ownerToken, {
      operation: "document",
      mode: "read",
      path: "artifact://Research Worker/current",
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "document",
    mode: "read",
    path: "artifact://Research Worker/current",
    content: "# Current report",
    totalBytes: Buffer.byteLength("# Current report"),
  });
  await expect(
    setup.coordinator.handleMcpBridgeRequest(ownerToken, {
      operation: "document",
      mode: "read",
      path: "owner://line-numbered.md",
      startLine: 2,
      lineCount: 1,
      lineNumbers: true,
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    path: "owner://line-numbered.md",
    content: "2 | two\n",
    startLine: 2,
    lineCount: 1,
    totalLines: 3,
    totalBytes: Buffer.byteLength(lineNumberedText),
    nextStartLine: 3,
    truncated: true,
  });
  await expect(
    setup.coordinator.handleMcpBridgeRequest(ownerToken, {
      operation: "document",
      mode: "read",
      path: "memory://line-numbered.md",
      startLine: 2,
      lineCount: 1,
      lineNumbers: true,
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    path: "FlowMemory/line-numbered.md",
    content: "2 | two\n",
    startLine: 2,
    lineCount: 1,
    totalLines: 3,
    totalBytes: Buffer.byteLength(lineNumberedText),
    nextStartLine: 3,
    truncated: true,
  });
  await expect(
    setup.coordinator.handleMcpBridgeRequest(ownerToken, {
      operation: "document",
      mode: "read",
      path: "artifact://Research Worker/current",
      lineNumbers: true,
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    path: "artifact://Research Worker/current",
    content: "1 | # Current report",
    totalBytes: Buffer.byteLength("# Current report"),
  });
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

test.each([
  { scenario: "reply first", workerFirst: false, retry: false },
  { scenario: "report first", workerFirst: true, retry: false },
  {
    scenario: "after Retry of a preexisting failure",
    workerFirst: true,
    retry: true,
  },
])(
  "steers queued Owner messages in FIFO order ($scenario)",
  async ({ workerFirst, retry }) => {
    const setup = await harness();
    const { turnId } = await setup.send("baseline");
    const reply = [
      "<send_user_message_question_reply>",
      '[{"answer":"Yes","question":"Continue?","questionItemId":"question-a"}]',
      "</send_user_message_question_reply>",
    ].join("\n");
    const artifactReferences = ["Research Worker/report"];
    const enqueueReply = () =>
      setup.coordinator.sendMessage("owner-a", {
        clientUserMessageId: "queued-reply",
        body: reply,
        inputKind: "codex-async-question-reply",
      });
    const enqueueReport = () =>
      setup.internals.enqueueWorkerMessageToOwner({
        projectId: "project-a",
        ownerId: "owner-a",
        workerId: "worker-a",
        messageId: "queued-report",
        body: "Work completed",
        artifactReferences,
      });
    await (workerFirst ? enqueueReport() : enqueueReply());
    await (workerFirst ? enqueueReply() : enqueueReport());
    const expectedInputs = [
      { clientUserMessageId: "queued-reply", text: reply },
      {
        clientUserMessageId: "queued-report",
        text: "Worker Research Worker: Work completed",
      },
    ];
    if (workerFirst) expectedInputs.reverse();
    if (retry) {
      await setup.internals.persistStateUpdate((state) => ({
        ...state,
        queuedMessages: state.queuedMessages?.map((message) =>
          message.clientUserMessageId === "queued-report"
            ? {
                ...message,
                requiresRetry: true,
                error: "Owner operation is already in progress",
              }
            : message,
        ),
      }));
      await expect(
        setup.coordinator.retryQueuedMessage(
          "agent",
          "owner-a",
          "queued-report",
          "project-a",
        ),
      ).resolves.toMatchObject({ outcome: "queued" });
    }
    setup.transport.response = async () => ({ turnId });

    await expect(
      setup.coordinator.steerQueuedMessages("agent", "owner-a", "project-a"),
    ).resolves.toEqual(
      expectedInputs.map(({ clientUserMessageId }) => ({
        accepted: true,
        turnId,
        clientUserMessageId,
        dispatchMode: "steer",
        outcome: "accepted",
        queued: false,
      })),
    );
    expect(
      setup.transport.requestCalls.filter(
        (call) => call.method === "turn/steer",
      ),
    ).toMatchObject(
      expectedInputs.map(({ clientUserMessageId, text }) => ({
        params: {
          clientUserMessageId,
          expectedTurnId: turnId,
          input: [{ text }],
        },
      })),
    );
    expect(setup.durableState.queuedMessages ?? []).toEqual([]);
    expect(setup.durableState.userMessageOutcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          clientUserMessageId: "queued-reply",
          body: reply,
          inputKind: "codex-async-question-reply",
          dispatchMode: "steer",
          requestedDispatchMode: "queue",
        }),
        expect.objectContaining({
          clientUserMessageId: "queued-report",
          sender: {
            kind: "worker",
            workerId: "worker-a",
            name: "Research Worker",
          },
          artifactReferences,
          dispatchMode: "steer",
          requestedDispatchMode: "queue",
        }),
      ]),
    );
  },
);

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

test("attaches a project stage once and omits it from unchanged ordinary starts", async () => {
  const setup = await harness();
  setup.internals.state.projects[0].developmentStage = "mvp";

  await setup.send("stage-first");
  const firstStart = setup.transport.requestCalls.find(
    (call) => call.method === "turn/start",
  )!;
  const firstParams = firstStart.params as Record<string, unknown>;
  const firstContext = firstParams.additionalContext as Record<
    string,
    { kind: string; value: string }
  >;
  expect(firstContext[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY]).toEqual(
    expect.objectContaining({
      value: expect.stringContaining("Current project development stage: MVP."),
    }),
  );
  expect(
    firstContext[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
  ).toMatch(
    /Stage update id: [0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\./i,
  );
  expect(
    firstContext[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
  ).not.toContain(String(firstParams.clientUserMessageId));
  expect(
    setup.durableState.userMessageAttempts?.[0]?.additionalContext,
  ).toEqual(firstContext);

  setup.idle();
  await setup.send("stage-second");
  const secondStart = setup.transport.requestCalls.filter(
    (call) => call.method === "turn/start",
  )[1]!;
  const secondParams = secondStart.params as Record<string, unknown>;
  expect(
    (secondParams.additionalContext as Record<string, unknown> | undefined)?.[
      OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY
    ],
  ).toBeUndefined();
  expect(
    setup.durableState.userMessageAttempts?.[1]?.additionalContext?.[
      OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY
    ],
  ).toBeUndefined();
});

test("reads the current stage at FIFO dispatch and persists the exact stage payload", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "stage-queue-active";
  await setup.coordinator.setProjectDevelopmentStage("project-a", "mvp");

  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "stage-queued",
      body: "queued stage",
    }),
  ).resolves.toMatchObject({ outcome: "queued" });
  await setup.coordinator.setProjectDevelopmentStage("project-a", "mmp");
  setup.idle();
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
  );
  await flush();

  const start = setup.transport.requestCalls.find(
    (call) => call.method === "turn/start",
  )!;
  const params = start.params as Record<string, unknown>;
  const context = params.additionalContext as Record<
    string,
    { kind: string; value: string }
  >;
  expect(
    context[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
  ).toContain("Current project development stage: MMP.");
  expect(
    setup.durableState.userMessageAttempts?.[0]?.additionalContext,
  ).toEqual(context);
  expect(setup.durableState.userMessageOutcomes?.[0]?.latestAttemptId).toBe(
    setup.durableState.userMessageAttempts?.[0]?.wireRequestId,
  );
});

test("attaches the current project stage to a Worker creation FIFO start", async () => {
  const setup = await harness();
  setup.internals.state.projects[0].developmentStage = "mlp";

  await setup.coordinator.sendWorkerMessage("worker-a", {
    clientUserMessageId: "worker-stage-first",
    body: "worker initial stage task",
  });
  const start = setup.transport.requestCalls.find(
    (call) =>
      call.method === "turn/start" &&
      (call.params as Record<string, unknown>).threadId === "thread-worker-a",
  )!;
  const params = start.params as Record<string, unknown>;
  const context = params.additionalContext as Record<
    string,
    { kind: string; value: string }
  >;
  expect(
    context[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
  ).toContain("Current project development stage: MLP.");
  expect(
    setup.durableState.userMessageAttempts?.at(-1)?.additionalContext,
  ).toEqual(context);
});

test("does not attach project stage to Owner or Worker Steer", async () => {
  const setup = await harness();
  setup.internals.state.projects[0].developmentStage = "mvp";
  setup.liveOwner().activeTurnId = "owner-stage-steer";
  setup.liveOwner().status = "Running";
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "owner-stage-steer-message",
    body: "owner steer",
    dispatchMode: "steer",
  });
  const ownerSteer = setup.transport.requestCalls.find(
    (call) => call.method === "turn/steer",
  )!;
  expect(
    (ownerSteer.params as Record<string, Record<string, unknown>>)
      .additionalContext?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY],
  ).toBeUndefined();

  const worker = setup.internals.state.projects[0].agents.find(
    (agent) => agent.id === "worker-a",
  )!;
  worker.activeTurnId = "worker-stage-steer";
  worker.status = "Running";
  await setup.coordinator.sendWorkerMessage("worker-a", {
    clientUserMessageId: "worker-stage-steer-message",
    body: "worker steer",
    dispatchMode: "steer",
  });
  const workerSteer = setup.transport.requestCalls.find(
    (call) =>
      call.method === "turn/steer" &&
      (call.params as Record<string, unknown>).threadId === "thread-worker-a",
  )!;
  expect(
    (workerSteer.params as Record<string, Record<string, unknown>>)
      .additionalContext?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY],
  ).toBeUndefined();
});

test("explicit retry uses a fresh wire attempt and current project stage", async () => {
  const setup = await harness();
  setup.liveOwner().activeTurnId = "retry-stage-active";
  setup.internals.state.projects[0].developmentStage = "mvp";
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "stage-retry",
    body: "retry stage",
  });
  setup.internals.state.projects[0].developmentStage = "mmp";
  setup.idle();
  setup.transport.response = async () => {
    throw new AppServerRequestError({ message: "retry stage failed" });
  };
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "agent", projectId: "project-a", agentId: "owner-a" },
  );
  await flush();
  const firstAttemptId =
    setup.durableState.userMessageAttempts?.[0]?.wireRequestId;
  setup.transport.response = async () => ({
    turn: { id: "stage-retry-turn", status: "inProgress", items: [] },
  });
  await setup.coordinator.retryQueuedMessage(
    "agent",
    "owner-a",
    "stage-retry",
    "project-a",
  );
  const attempts = setup.durableState.userMessageAttempts ?? [];
  const retryAttempt = attempts.at(-1)!;
  expect(retryAttempt.wireRequestId).not.toBe(firstAttemptId);
  expect(
    retryAttempt.additionalContext?.[
      OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY
    ],
  ).toMatchObject({
    value: expect.stringContaining("Current project development stage: MMP."),
  });
});

test("a start response without turn id invalidates the stage delivery cache", async () => {
  const setup = await harness();
  setup.internals.state.projects[0].developmentStage = "mvp";
  await setup.send("stage-seed");
  setup.idle();
  setup.transport.response = async () => ({
    turn: { status: "inProgress", items: [] },
  });
  await expect(setup.send("stage-missing-turn-id")).rejects.toThrow(
    "turn/start did not return a turn id",
  );

  setup.transport.response = undefined;
  setup.idle();
  await setup.send("stage-after-missing-turn-id");
  const starts = setup.transport.requestCalls.filter(
    (call) => call.method === "turn/start",
  );
  const retryParams = starts.at(-1)?.params as Record<string, unknown>;
  expect(
    (retryParams.additionalContext as Record<string, unknown>)[
      OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY
    ],
  ).toBeDefined();
});

test("orders a stage save behind prepared FIFO start submission", async () => {
  await exerciseStageSaveOrdering({ initialStage: "mvp" });
});

test("holds ordering for an Unset stage until FIFO start submission", async () => {
  await exerciseStageSaveOrdering({ initialStage: undefined });
});

test("releases stage ordering after prepared FIFO attempt persistence fails", async () => {
  await exerciseStageSaveOrdering({
    initialStage: "mvp",
    failPreparation: true,
  });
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

async function addRunningTemporarySession(
  setup: Awaited<ReturnType<typeof harness>>,
) {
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
  return session;
}

test("steers a queued user message to an active Temporary Session turn", async () => {
  const setup = await harness();
  const { id, activeTurnId: turnId } = await addRunningTemporarySession(setup);
  await setup.coordinator.sendTemporarySessionMessage(id, {
    clientUserMessageId: "temporary-steer",
    body: "queued message",
  });
  setup.transport.response = async () => ({ turnId });

  await expect(
    setup.coordinator.steerQueuedMessages("temporary-session", id),
  ).resolves.toMatchObject([
    { accepted: true, dispatchMode: "steer", outcome: "accepted", turnId },
  ]);
  expect(setup.transport.requestCalls).toMatchObject([
    {
      method: "turn/steer",
      params: {
        clientUserMessageId: "temporary-steer",
        expectedTurnId: turnId,
        input: [{ text: "user: queued message" }],
      },
    },
  ]);
  expect(setup.durableState.queuedMessages ?? []).toEqual([]);
});

test("temporary-session target uses the shared batch adapter and restore projection", async () => {
  const setup = await harness();
  const { id: sessionId } = await addRunningTemporarySession(setup);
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
  const currentSession = setup.internals.state.temporarySessions![0];
  setup.internals.state.temporarySessions = [
    { ...currentSession, status: "Idle", activeTurnId: undefined },
  ];
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "temporary-session", sessionId },
  );
  await flush();
  const liveSession = setup.internals.state.temporarySessions![0];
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
  const restoredSession = setup.internals.state.temporarySessions![0];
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

test("temporary queued image input reaches App Server and persists its reference", async () => {
  const setup = await harness();
  const session = await addRunningTemporarySession(setup);
  const body = "before [Image #1] after";
  const marker = "[Image #1]";
  const inlineImage: MessageImageAttachmentReference = {
    id: "temporary-image-a",
    placeholder: marker,
    start: body.indexOf(marker),
    end: body.indexOf(marker) + marker.length,
  };
  await setup.coordinator.saveConversationMessageImage(
    session.conversation.id,
    inlineImage.id,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  const stagedImage = await setup.coordinator.readConversationMessageImage(
    session.conversation.id,
    inlineImage.id,
  );
  expect(stagedImage.path).toContain("message-image-drafts");
  await setup.coordinator.sendTemporarySessionMessage(session.id, {
    clientUserMessageId: "temporary-image-message",
    body,
    inlineImages: [inlineImage],
  });
  const storedImage = await setup.coordinator.readConversationMessageImage(
    session.conversation.id,
    inlineImage.id,
  );
  expect(storedImage.path).toContain("message-images");
  await expect(
    new MessageAttachmentStore(dataDir!).resolveDraft(
      session.conversation.id,
      inlineImage.id,
    ),
  ).rejects.toMatchObject({ code: "not-found" });

  const currentSession = setup.internals.state.temporarySessions![0];
  setup.internals.state.temporarySessions = [
    { ...currentSession, status: "Idle", activeTurnId: undefined },
  ];
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    { kind: "temporary-session", sessionId: session.id },
  );
  await flush();

  const start = setup.transport.requestCalls.find(
    (call) => call.method === "turn/start",
  );
  expect((start?.params as { input: unknown[] }).input).toEqual([
    {
      type: "text",
      text: "user: before [Image #1]",
      text_elements: [
        {
          byteRange: { start: 13, end: 23 },
          placeholder: marker,
        },
      ],
    },
    { type: "localImage", path: storedImage.path },
    { type: "text", text: " after", text_elements: [] },
  ]);

  const attempt = setup.durableState.userMessageAttempts?.find((entry) =>
    entry.members.some(
      (member) => member.clientUserMessageId === "temporary-image-message",
    ),
  );
  expect(attempt).toMatchObject({
    targetKind: "temporary-session",
    inputText: "user: before [Image #1] after",
    members: [
      {
        clientUserMessageId: "temporary-image-message",
        body,
        inlineImages: [inlineImage],
      },
    ],
  });
  expect(
    setup.durableState.userMessageOutcomes?.find(
      (entry) => entry.clientUserMessageId === "temporary-image-message",
    ),
  ).toMatchObject({
    targetKind: "temporary-session",
    body,
    inlineImages: [inlineImage],
    outcome: "accepted",
  });
});

test("temporary direct image send promotes before steering and persists accepted refs", async () => {
  const setup = await harness();
  const session = await addRunningTemporarySession(setup);
  const body = "before [Image #1] after";
  const placeholder = "[Image #1]";
  const inlineImage: MessageImageAttachmentReference = {
    id: "temporary-direct-image",
    placeholder,
    start: body.indexOf(placeholder),
    end: body.indexOf(placeholder) + placeholder.length,
  };
  await setup.coordinator.saveConversationMessageImage(
    session.conversation.id,
    inlineImage.id,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );

  const result = await setup.coordinator.sendTemporarySessionMessage(
    session.id,
    {
      clientUserMessageId: "temporary-direct-image-message",
      body,
      inlineImages: [inlineImage],
      dispatchMode: "steer",
    },
  );

  expect(result).toMatchObject({ accepted: true, outcome: "accepted" });
  const store = (
    setup.coordinator as unknown as {
      messageAttachmentStore: MessageAttachmentStore;
    }
  ).messageAttachmentStore;
  const historyImage = await store.resolveHistory(
    session.conversation.id,
    inlineImage.id,
  );
  await expect(
    store.resolveDraft(session.conversation.id, inlineImage.id),
  ).rejects.toMatchObject({ code: "not-found" });
  const steer = setup.transport.requestCalls.find(
    (call) => call.method === "turn/steer",
  );
  expect(
    (steer?.params as { input: Array<Record<string, unknown>> }).input,
  ).toContainEqual({ type: "localImage", path: historyImage.path });
  const acceptedOutcome = setup.durableState.userMessageOutcomes?.find(
    (entry) => entry.clientUserMessageId === "temporary-direct-image-message",
  );
  expect(acceptedOutcome).toMatchObject({
    inlineImages: [inlineImage],
    outcome: "accepted",
    acceptedAt: expect.any(String),
  });
  expect(
    setup.internals.state.temporarySessions?.[0]?.conversation.messages.find(
      (message) => message.id === "temporary-direct-image-message",
    ),
  ).toMatchObject({
    deliveryStatus: "sent",
    timestamp: acceptedOutcome?.acceptedAt,
  });
});

test.each(["owner-a", "worker-a"] as const)(
  "direct %s image sends preserve submission classification during async validation",
  async (targetId) => {
    const setup = await harness();
    const project = setup.internals.state.projects[0]!;
    const target = project.agents.find((agent) => agent.id === targetId)!;
    target.status = "Running";
    target.activeTurnId = "active-turn";
    const conversationId = target.conversationId;
    const body = "before [Image #1] after";
    const placeholder = "[Image #1]";
    const inlineImage: MessageImageAttachmentReference = {
      id: `direct-${targetId}-image`,
      placeholder,
      start: body.indexOf(placeholder),
      end: body.indexOf(placeholder) + placeholder.length,
    };
    await setup.coordinator.saveConversationMessageImage(
      conversationId,
      inlineImage.id,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    const sending = setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: `direct-${targetId}-message`,
      body,
      inlineImages: [inlineImage],
      dispatchMode: "steer",
    });
    target.activeTurnId = undefined;
    const result = await sending;

    expect(result).toMatchObject({ accepted: true, outcome: "accepted" });
    const store = (
      setup.coordinator as unknown as {
        messageAttachmentStore: MessageAttachmentStore;
      }
    ).messageAttachmentStore;
    const historyImage = await store.resolveHistory(
      conversationId,
      inlineImage.id,
    );
    await expect(
      store.resolveDraft(conversationId, inlineImage.id),
    ).rejects.toMatchObject({
      code: "not-found",
    });
    const start = setup.transport.requestCalls.find(
      (call) => call.method === "turn/start",
    );
    const params = start?.params as {
      clientUserMessageId: string;
      input: Array<Record<string, unknown>>;
    };
    expect(params.clientUserMessageId).toBe(`direct-${targetId}-message`);
    expect(
      setup.durableState.queuedMessages?.some(
        (entry) => entry.clientUserMessageId === `direct-${targetId}-message`,
      ),
    ).toBeFalsy();
    const input = params.input;
    expect(input).toContainEqual({
      type: "localImage",
      path: historyImage.path,
    });
    expect(
      setup.durableState.userMessageOutcomes?.find(
        (entry) => entry.clientUserMessageId === `direct-${targetId}-message`,
      ),
    ).toMatchObject({ inlineImages: [inlineImage], outcome: "accepted" });
  },
);

test.each(["owner-a", "worker-a"] as const)(
  "queued %s image sends promote before persisting refs and dispatch with history paths",
  async (targetId) => {
    const conversationId =
      targetId === "owner-a" ? "owner-a-conversation" : "worker-a-conversation";
    const body = "queued [Image #1]";
    const placeholder = "[Image #1]";
    const imageId = `queued-${targetId}-image`;
    let historyExistedWhenQueued = false;
    const setup = await harness({
      write: async (state) => {
        if (
          state.queuedMessages?.some(
            (entry) =>
              entry.clientUserMessageId === `queued-${targetId}-message`,
          )
        ) {
          await new MessageAttachmentStore(dataDir!).resolveHistory(
            conversationId,
            imageId,
          );
          historyExistedWhenQueued = true;
        }
      },
    });
    const target = setup.internals.state.projects[0]!.agents.find(
      (agent) => agent.id === targetId,
    )!;
    target.status = "Idle";
    target.activeTurnId = undefined;
    const inlineImage: MessageImageAttachmentReference = {
      id: imageId,
      placeholder,
      start: body.indexOf(placeholder),
      end: body.indexOf(placeholder) + placeholder.length,
    };
    await setup.coordinator.saveConversationMessageImage(
      conversationId,
      imageId,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    await setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: `queued-${targetId}-message`,
      body,
      inlineImages: [inlineImage],
    });
    await flush();

    expect(historyExistedWhenQueued).toBe(true);
    const store = new MessageAttachmentStore(dataDir!);
    const historyImage = await store.resolveHistory(conversationId, imageId);
    await expect(
      store.resolveDraft(conversationId, imageId),
    ).rejects.toMatchObject({
      code: "not-found",
    });
    const start = setup.transport.requestCalls.find(
      (call) => call.method === "turn/start",
    );
    expect(
      (start?.params as { input: Array<Record<string, unknown>> }).input,
    ).toContainEqual({ type: "localImage", path: historyImage.path });
    expect(
      setup.durableState.userMessageAttempts?.some((attempt) =>
        attempt.members.some(
          (member) =>
            member.clientUserMessageId === `queued-${targetId}-message` &&
            member.inlineImages?.[0]?.id === imageId,
        ),
      ),
    ).toBe(true);
  },
);

test("keeps staged image available when queue persistence fails", async () => {
  const clientUserMessageId = "image-queue-write-failure";
  const imageId = "image-queue-write-failure-image";
  let rejectQueueWrite = false;
  const setup = await harness({
    write: async (state) => {
      if (
        rejectQueueWrite &&
        state.queuedMessages?.some(
          (record) => record.clientUserMessageId === clientUserMessageId,
        )
      ) {
        throw new Error("queue persistence failed");
      }
    },
  });
  const body = "failed [Image #1]";
  const placeholder = "[Image #1]";
  const inlineImage: MessageImageAttachmentReference = {
    id: imageId,
    placeholder,
    start: body.indexOf(placeholder),
    end: body.indexOf(placeholder) + placeholder.length,
  };
  await setup.coordinator.saveConversationMessageImage(
    "owner-a-conversation",
    imageId,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  rejectQueueWrite = true;

  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId,
      body,
      inlineImages: [inlineImage],
    }),
  ).rejects.toThrow("queue persistence failed");

  const store = new MessageAttachmentStore(dataDir!);
  expect(
    (await store.readDraft("owner-a-conversation", imageId)).bytes,
  ).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(
    (await store.readHistory("owner-a-conversation", imageId)).bytes,
  ).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(
    setup.durableState.queuedMessages?.some(
      (record) => record.clientUserMessageId === clientUserMessageId,
    ),
  ).toBeFalsy();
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

test("steers consecutive queued messages to an active Worker turn", async () => {
  const setup = await harness();
  const worker = setup.internals.state.projects[0].agents.find(
    (agent) => agent.id === "worker-a",
  )!;
  const turnId = "active-worker-turn";
  Object.assign(worker, { status: "Running", activeTurnId: turnId });
  const messageIds = ["worker-first", "worker-second"];
  for (const id of messageIds) {
    await setup.coordinator.sendWorkerMessage(worker.id, {
      clientUserMessageId: id,
      body: id,
      dispatchMode: "queue",
    });
  }
  setup.transport.response = async () => ({ turnId });

  await expect(
    setup.coordinator.steerQueuedMessages("agent", worker.id),
  ).resolves.toMatchObject(
    messageIds.map((clientUserMessageId) => ({
      accepted: true,
      clientUserMessageId,
      turnId,
      dispatchMode: "steer",
      outcome: "accepted",
    })),
  );
  expect(setup.transport.requestCalls).toMatchObject(
    messageIds.map((clientUserMessageId) => ({
      method: "turn/steer",
      params: { clientUserMessageId, expectedTurnId: turnId },
    })),
  );
  expect(setup.durableState.queuedMessages ?? []).toEqual([]);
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

test("queue actions stay scoped when projects reuse an agent id", async () => {
  const setup = await harness();
  const projectA = setup.internals.state.projects[0]!;
  const ownerA = projectA.agents[0]!;
  const projectB = structuredClone(projectA);
  projectB.id = "project-b";
  projectB.name = "Second Project";
  projectB.repoPath = "/work/project-b";
  projectB.selection = {
    kind: "conversation",
    conversationId: "owner-b-conversation",
  };
  projectB.conversations = projectB.conversations.map((conversation) =>
    conversation.id === ownerA.conversationId
      ? {
          ...conversation,
          id: "owner-b-conversation",
          title: "Second Project Owner",
        }
      : conversation,
  );
  projectB.agents = projectB.agents.map((agent) =>
    agent.id === ownerA.id
      ? {
          ...agent,
          conversationId: "owner-b-conversation",
          threadId: "thread-owner-b",
          status: "Running",
          activeTurnId: "project-b-active-turn",
        }
      : agent,
  );
  setup.internals.state.projects.push(projectB);

  const persistedProjectB = structuredClone(
    setup.internals.persistedState.projects[0]!,
  );
  persistedProjectB.id = "project-b";
  persistedProjectB.name = projectB.name;
  persistedProjectB.repoRoot = projectB.repoPath;
  persistedProjectB.gitCommonDir = projectB.repoPath + "/.git";
  persistedProjectB.owners[0]!.worktreePath = "/work/owner-b";
  persistedProjectB.owners[0]!.threadId = "thread-owner-b";

  const queueForProject = (
    projectId: string,
    clientUserMessageId: string,
    conversationId: string,
    threadId: string,
  ): PersistedQueuedMessageV1 => ({
    version: 1,
    clientUserMessageId,
    targetKind: "agent",
    targetId: ownerA.id,
    projectId,
    conversationId,
    threadId,
    body: clientUserMessageId,
    dispatchMode: "queue",
    createdAt: "2026-12-19T00:00:00.000Z",
  });
  const firstProjectQueue = queueForProject(
    "project-a",
    "queue-project-a",
    ownerA.conversationId,
    ownerA.threadId!,
  );
  const secondProjectQueue = queueForProject(
    "project-b",
    "queue-project-b",
    "owner-b-conversation",
    "thread-owner-b",
  );
  const acceptedProjectBMessage: PersistedUserMessageOutcomeV1 = {
    version: 1,
    clientUserMessageId: "accepted-project-b",
    targetKind: "agent",
    targetId: ownerA.id,
    projectId: "project-b",
    body: "Resend only in project B",
    dispatchMode: "queue",
    outcome: "accepted",
    createdAt: "2026-12-19T00:00:00.000Z",
  };
  await setup.internals.persistStateUpdate((state) => ({
    ...state,
    projects: [...state.projects, persistedProjectB],
    queuedMessages: [firstProjectQueue, secondProjectQueue],
    userMessageOutcomes: [acceptedProjectBMessage],
  }));

  await expect(
    setup.coordinator.retryQueuedMessage(
      "agent",
      ownerA.id,
      "queue-project-b",
      "project-b",
    ),
  ).resolves.toMatchObject({
    clientUserMessageId: "queue-project-b",
    outcome: "queued",
  });
  expect(setup.durableState.queuedMessages).toEqual([
    firstProjectQueue,
    secondProjectQueue,
  ]);

  await expect(
    setup.coordinator.removeQueuedMessage(
      "agent",
      ownerA.id,
      "queue-project-b",
      "project-b",
    ),
  ).resolves.toMatchObject({ removed: true });
  expect(setup.durableState.queuedMessages).toEqual([firstProjectQueue]);

  const resent = await setup.coordinator.resendAcceptedMessage(
    "agent",
    ownerA.id,
    acceptedProjectBMessage.clientUserMessageId,
    "project-b",
  );
  expect(resent.outcome).toBe("queued");
  expect(setup.durableState.queuedMessages).toEqual([
    firstProjectQueue,
    expect.objectContaining({
      targetKind: "agent",
      targetId: ownerA.id,
      projectId: "project-b",
      body: acceptedProjectBMessage.body,
    }),
  ]);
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
      timestamp: expect.any(String),
    },
  ]);
  const acceptedAt = setup.durableState.userMessageOutcomes?.find(
    (outcome) => outcome.clientUserMessageId === "direct-user",
  )?.acceptedAt;
  expect(setup.durableState.userMessageOutcomes).toContainEqual(
    expect.objectContaining({
      clientUserMessageId: "direct-user",
      outcome: "accepted",
      acceptedAt: expect.any(String),
    }),
  );
  expect(conversation.messages[0]?.timestamp).toBe(acceptedAt);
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
      acceptedAt: expect.any(String),
    }),
  );
  const acceptedAt = setup.durableState.userMessageOutcomes?.find(
    (outcome) => outcome.clientUserMessageId === "direct-steer-mode",
  )?.acceptedAt;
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
    timestamp: acceptedAt,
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
  await vi.waitFor(() =>
    expect(restarted.durableState.userMessageOutcomes ?? []).toHaveLength(3),
  );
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

test("automatic compaction exposes a transient target lock and clears at item or turn terminal", async () => {
  const setup = await harness();
  setup.liveOwner().status = "Running";
  await setup.send("baseline");
  const turnId = setup.liveOwner().activeTurnId ?? "compaction-turn";

  await setup.compactItem("runtime-lock", false, "thread-owner-a", turnId);
  expect(
    setup.coordinator.snapshot().projects[0].agents[0].pendingCompaction,
  ).toBe(true);
  expect(setup.durableState.projects[0].owners[0]).not.toHaveProperty(
    "pendingCompaction",
  );
  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "blocked-by-runtime-lock",
      body: "blocked",
      dispatchMode: "steer",
    }),
  ).rejects.toThrow(
    "Wait for context compaction to finish before sending a message",
  );

  await setup.compactItem("runtime-lock", true, "thread-owner-a", turnId);
  expect(
    setup.coordinator.snapshot().projects[0].agents[0].pendingCompaction,
  ).toBeUndefined();

  await setup.compactItem("terminal-lock", false, "thread-owner-a", turnId);
  expect(
    setup.coordinator.snapshot().projects[0].agents[0].pendingCompaction,
  ).toBe(true);
  setup.liveOwner().activeTurnId = "unrelated-active-turn";
  await setup.turn(turnId, true, "thread-owner-a", "completed");
  expect(
    setup.coordinator.snapshot().projects[0].agents[0].pendingCompaction,
  ).toBeUndefined();

  await setup.compactItem(
    "replayed-item",
    true,
    "thread-owner-a",
    "replayed-turn",
  );
  await setup.emitNotification("turn/started", {
    turn: {
      id: "replayed-turn",
      status: "inProgress",
      items: [{ id: "replayed-item", type: "contextCompaction" }],
    },
  });
  await flush();
  expect(
    setup.coordinator.snapshot().projects[0].agents[0].pendingCompaction,
  ).toBeUndefined();

  await setup.emitNotification("turn/completed", {
    turn: {
      id: "terminal-replay-turn",
      status: "completed",
      items: [{ id: "terminal-replay-item", type: "contextCompaction" }],
    },
  });
  await flush();
  await setup.emitNotification("turn/started", {
    turn: {
      id: "terminal-replay-turn",
      status: "inProgress",
      items: [{ id: "terminal-replay-item", type: "contextCompaction" }],
    },
  });
  await flush();
  expect(
    setup.coordinator.snapshot().projects[0].agents[0].pendingCompaction,
  ).toBeUndefined();
});

test.each(["ack", "reject"])(
  "an old %s cannot consume the post-compaction cycle",
  async (outcome) => {
    const setup = await harness();
    setup.internals.state.projects[0].developmentStage = "mvp";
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
    expect(
      requestContext(setup.transport, "turn/start", 1)?.[
        OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY
      ],
    ).toMatchObject({
      value: expect.stringContaining("Current project development stage: MVP."),
    });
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

test.each(["Idle", "Interrupted"] as const)(
  "manual compaction from %s joins item and turn completion before one durable cycle advance",
  async (status) => {
    const setup = await harness();
    await setup.send("first");
    setup.idle();
    setup.liveOwner().status = status;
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
  },
);

test("manual Worker compaction targets only its thread, stores one marker, and resumes sends", async () => {
  const setup = await harness();
  const worker = setup.liveWorker();
  const project = setup.internals.state.projects[0]!;
  const workerConversation = project.conversations.find(
    (conversation) => conversation.id === worker.conversationId,
  )!;
  const history: Message = {
    id: "worker-history-before-compaction",
    kind: "message",
    authorKind: "user",
    authorLabel: "User",
    body: "Keep this visible Worker history",
    createdAt: "2026-12-15T00:00:00.000Z",
    deliveryStatus: "sent",
  };
  workerConversation.messages = [history];
  workerConversation.timelineItems = [history];

  const compact = setup.coordinator.compactWorker("worker-a", {
    clientCompactionId: "manual-worker-compaction",
  });
  const compactOutcome = compact.then(
    (result) => ({ status: "fulfilled" as const, result }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
  const workerTerminal = vi.spyOn(
    setup.internals.workerController,
    "handleWorkerTurnCompleted",
  );
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.some(
        (call) =>
          call.method === "thread/compact/start" &&
          (call.params as { threadId: string }).threadId === "thread-worker-a",
      ),
    ).toBe(true),
  );
  expect(
    setup.transport.requestCalls.filter(
      (call) => call.method === "thread/compact/start",
    ),
  ).toMatchObject([{ params: { threadId: "thread-worker-a" } }]);
  expect(
    setup.coordinator
      .snapshot()
      .projects[0]!.agents.find((agent) => agent.id === worker.id)
      ?.pendingCompaction,
  ).toBe(true);
  expect(
    setup.coordinator.snapshot().projects[0]!.agents[0]?.pendingCompaction,
  ).toBeUndefined();
  await expect(
    setup.coordinator.sendWorkerMessage("worker-a", {
      clientUserMessageId: "blocked-during-worker-compaction",
      body: "Blocked until compaction ends",
    }),
  ).rejects.toThrow(
    "Wait for context compaction to finish before sending a message",
  );
  await expect(
    setup.coordinator.compactWorker("worker-a", {
      clientCompactionId: "concurrent-worker-compaction",
    }),
  ).rejects.toThrow("Context compaction is already in progress");

  await setup.internals.appServerRouter.handleNotification({
    method: "turn/started",
    params: {
      threadId: "thread-worker-a",
      turn: {
        id: "manual-worker-compaction-turn",
        status: "inProgress",
        items: [],
      },
    },
  });
  await setup.internals.appServerRouter.handleNotification({
    method: "item/started",
    params: {
      threadId: "thread-worker-a",
      turnId: "manual-worker-compaction-turn",
      item: {
        id: "manual-worker-provider-compaction",
        type: "contextCompaction",
      },
    },
  });
  await setup.internals.appServerRouter.handleNotification({
    method: "item/completed",
    params: {
      threadId: "thread-worker-a",
      turnId: "manual-worker-compaction-turn",
      item: {
        id: "manual-worker-provider-compaction",
        type: "contextCompaction",
      },
    },
  });
  await setup.internals.appServerRouter.handleNotification({
    method: "turn/completed",
    params: {
      threadId: "thread-worker-a",
      turn: {
        id: "manual-worker-compaction-turn",
        status: "completed",
        items: [],
      },
    },
  });

  await expect(compactOutcome).resolves.toMatchObject({
    status: "fulfilled",
    result: {
      accepted: true,
      ownerId: "worker-a",
      threadId: "thread-worker-a",
    },
  });
  const currentProject = setup.internals.state.projects[0]!;
  const currentWorkerConversation = currentProject.conversations.find(
    (conversation) => conversation.id === worker.conversationId,
  )!;
  const currentOwnerConversation = currentProject.conversations.find(
    (conversation) => conversation.id === setup.liveOwner().conversationId,
  )!;
  expect(workerTerminal).not.toHaveBeenCalled();
  expect(
    setup.coordinator
      .snapshot()
      .projects[0]!.agents.find((agent) => agent.id === worker.id)
      ?.pendingCompaction,
  ).toBeUndefined();
  expect(currentWorkerConversation.timelineItems).toContainEqual(history);
  expect(
    currentWorkerConversation.timelineItems?.filter(
      (item) => item.kind === "activity" && item.activityType === "compaction",
    ),
  ).toHaveLength(1);
  expect(currentOwnerConversation.timelineItems).not.toContainEqual(
    expect.objectContaining({
      source: expect.objectContaining({ workerError: true }),
    }),
  );
  expect(setup.durableState.projects[0]!.compactionMarkers).toHaveLength(1);
  expect(setup.durableState.projects[0]!.compactionMarkers).toMatchObject([
    {
      clientCompactionId: "manual-worker-compaction",
      ownerId: "worker-a",
      threadId: "thread-worker-a",
      providerItemId: "manual-worker-provider-compaction",
      completed: true,
    },
  ]);
  await expect(
    setup.coordinator.sendWorkerMessage("worker-a", {
      clientUserMessageId: "worker-send-after-compaction",
      body: "Continue working",
    }),
  ).resolves.toMatchObject({ accepted: true });
  expect(
    setup.transport.requestCalls.some((call) => call.method === "turn/start"),
  ).toBe(true);
});

test("failed manual Worker compaction restores an idle Worker without a terminal report", async () => {
  const setup = await harness();
  const worker = setup.liveWorker();
  const ownerConversation =
    setup.internals.state.projects[0]!.conversations.find(
      (conversation) => conversation.id === setup.liveOwner().conversationId,
    )!;
  const initialOwnerTimeline = [...(ownerConversation.timelineItems ?? [])];
  const workerTerminal = vi.spyOn(
    setup.internals.workerController,
    "handleWorkerTurnCompleted",
  );
  const compact = setup.coordinator
    .compactWorker("worker-a", {
      clientCompactionId: "failed-worker-compaction",
    })
    .then(
      () => undefined,
      (error: Error) => error.message,
    );

  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.some(
        (call) => call.method === "thread/compact/start",
      ),
    ).toBe(true),
  );
  await setup.internals.appServerRouter.handleNotification({
    method: "turn/started",
    params: {
      threadId: "thread-worker-a",
      turn: {
        id: "failed-worker-compaction-turn",
        status: "inProgress",
        items: [],
      },
    },
  });
  await setup.internals.appServerRouter.handleNotification({
    method: "turn/completed",
    params: {
      threadId: "thread-worker-a",
      turn: {
        id: "failed-worker-compaction-turn",
        status: "failed",
        items: [],
        error: { message: "Compaction failed" },
      },
    },
  });

  expect(await compact).toMatch(/Compaction failed/);
  expect(workerTerminal).not.toHaveBeenCalled();
  expect(setup.liveWorker().status).toBe("Idle");
  expect(setup.liveWorker().activeTurnId).toBeUndefined();
  expect(setup.liveWorker().runtimeError).toBeUndefined();
  expect(
    setup.coordinator
      .snapshot()
      .projects[0]!.agents.find((agent) => agent.id === worker.id)
      ?.pendingCompaction,
  ).toBeUndefined();
  expect(setup.durableState.projects[0]!.compactionMarkers ?? []).toHaveLength(
    0,
  );
  expect(
    setup.internals.state.projects[0]!.conversations.find(
      (conversation) => conversation.id === ownerConversation.id,
    )?.timelineItems,
  ).toEqual(initialOwnerTimeline);
  await expect(
    setup.coordinator.sendWorkerMessage("worker-a", {
      clientUserMessageId: "worker-send-after-failed-compaction",
      body: "Continue after failure",
    }),
  ).resolves.toMatchObject({ accepted: true });
});

test("manual Worker compaction enforces active-turn, pending-action, and close guards", async () => {
  const setup = await harness();
  Object.assign(setup.liveWorker(), {
    status: "Running",
    activeTurnId: "active-worker-turn",
  });
  await expect(
    setup.coordinator.compactWorker("worker-a", {
      clientCompactionId: "worker-compaction-active-turn",
    }),
  ).rejects.toThrow(
    "Context compaction is available only while the Owner is idle or interrupted with no active turn",
  );

  Object.assign(setup.liveWorker(), {
    status: "Idle",
    activeTurnId: undefined,
  });
  await setup.internals.appServerRouter.handleRequest({
    id: "worker-compaction-pending-action",
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread-worker-a",
      turnId: "worker-action-turn",
      itemId: "worker-action-item",
      command: "pnpm test",
      cwd: "/work/worker-a",
      availableDecisions: ["accept", "decline"],
    },
  });
  Object.assign(setup.liveWorker(), {
    status: "Idle",
    activeTurnId: undefined,
  });
  await expect(
    setup.coordinator.compactWorker("worker-a", {
      clientCompactionId: "worker-compaction-pending-action",
    }),
  ).rejects.toThrow(
    "Resolve the pending Action Required before compacting context",
  );

  vi.spyOn(setup.internals.workerController, "hasPendingClose").mockReturnValue(
    true,
  );
  await expect(
    setup.coordinator.compactWorker("worker-a", {
      clientCompactionId: "worker-compaction-closing",
    }),
  ).rejects.toThrow("Worker is closing");
  expect(
    setup.transport.requestCalls.some(
      (call) => call.method === "thread/compact/start",
    ),
  ).toBe(false);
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
  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "queued-after-compact",
      body: "later",
    }),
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

test("rejects queued and steered messages submitted during background compaction", async () => {
  const setup = await harness();
  await setup.send("baseline");
  const turnStartCount = setup.transport.requestCalls.filter(
    (call) => call.method === "turn/start",
  ).length;
  await setup.internals.messageDispatchController.persistQueuedMessage({
    version: 1,
    clientUserMessageId: "queued-before-background-compact",
    targetKind: "agent",
    targetId: "owner-a",
    projectId: "project-a",
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    body: "already queued",
    dispatchMode: "queue",
    requestedDispatchMode: "queue",
    createdAt: new Date().toISOString(),
  });
  setup.idle();
  const compactAck = deferred<unknown>();
  setup.transport.response = async (method) => {
    if (method === "thread/compact/start") {
      return compactAck.promise;
    }
    return {};
  };

  const compact = setup.coordinator.compactOwner("owner-a", {
    clientCompactionId: "background-compact-queue",
  });
  await vi.waitFor(() =>
    expect(
      setup.transport.requestCalls.some(
        (call) => call.method === "thread/compact/start",
      ),
    ).toBe(true),
  );

  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "queued-during-background-compact",
      body: "send after compaction",
    }),
  ).rejects.toThrow(
    "Wait for context compaction to finish before sending a message",
  );
  await expect(
    setup.coordinator.steerQueuedMessages("agent", "owner-a", "project-a"),
  ).rejects.toThrow(
    "Wait for context compaction to finish before steering queued messages",
  );
  expect(
    setup.transport.requestCalls.some((call) => call.method === "turn/start"),
  ).toBe(true);
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(turnStartCount);
  await setup.internals.messageDispatchController.maybeDispatchNextQueuedMessage(
    {
      kind: "agent",
      projectId: "project-a",
      agentId: "owner-a",
    },
  );
  expect(
    setup.transport.requestCalls.some((call) => call.method === "turn/start"),
  ).toBe(true);
  expect(
    setup.transport.requestCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(turnStartCount);

  compactAck.resolve({});
  await setup.turn("background-compact-turn");
  await setup.compactItem(
    "background-compact-item",
    false,
    "thread-owner-a",
    "background-compact-turn",
  );
  await setup.compactItem(
    "background-compact-item",
    true,
    "thread-owner-a",
    "background-compact-turn",
  );
  await setup.turn("background-compact-turn", true);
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

test("old-thread compaction markers do not advance a cycle", async () => {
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
  expect(setup.owner().contextLifecycle!.cycle).toBe(0);
});

test("rawResponseItem/completed persists automatic completion before interruption", async () => {
  const setup = await harness();
  await setup.send("first");
  const turnId = setup.liveOwner().activeTurnId!;
  await setup.internals.appServerRouter.handleNotification({
    method: "rawResponseItem/completed",
    params: {
      threadId: "thread-owner-a",
      turnId,
      item: { type: "contextCompaction", id: "raw-completed" },
    },
  });
  expect(setup.owner().contextLifecycle).toEqual({ cycle: 1 });
  expect(setup.durableState.projects[0].compactionMarkers).toMatchObject([
    { providerItemId: "raw-completed", completed: true },
  ]);

  await setup.internals.appServerRouter.handleNotification({
    method: "turn/completed",
    params: {
      threadId: "thread-owner-a",
      turn: { id: turnId, status: "interrupted", items: [] },
    },
  });
  expect(setup.owner().contextLifecycle).toEqual({ cycle: 1 });
  expect(setup.durableState.projects[0].compactionMarkers).toMatchObject([
    { providerItemId: "raw-completed", completed: true },
  ]);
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

test("real router preserves MCP request, progress, error, result, and snapshot data", async () => {
  const setup = await harness();
  const threadId = "thread-owner-a";
  const turnId = "mcp-progress-turn";
  const notify = (method: string, params: Record<string, unknown>) =>
    setup.internals.appServerRouter.handleNotification({
      method,
      params: { threadId, ...params },
    });
  const readItem = (itemId: string) =>
    setup.internals.state.projects[0].conversations
      .find((entry) => entry.id === "owner-a-conversation")
      ?.timelineItems?.find((entry) => entry.id === itemId);

  await notify("item/started", {
    turnId,
    item: {
      id: "mcp-call-a",
      type: "mcpToolCall",
      server: "custom",
      tool: "nested_tool",
      arguments: { request: { branch: ["a", "b"] } },
      status: "inProgress",
    },
  });
  await notify("item/started", {
    turnId,
    item: {
      id: "mcp-call-b",
      type: "mcpToolCall",
      server: "custom",
      tool: "other_tool",
      arguments: { request: { branch: ["b"] } },
      status: "inProgress",
    },
  });
  await notify("item/mcpToolCall/progress", {
    turnId,
    itemId: "mcp-call-a",
    delta: "a1",
  });
  await notify("item/mcpToolCall/progress", {
    turnId,
    itemId: "mcp-call-b",
    delta: "b1",
  });
  await notify("item/mcpToolCall/progress", {
    turnId,
    itemId: "mcp-call-a",
    delta: "a2",
  });
  await notify("item/mcpToolCall/progress", {
    turnId,
    itemId: "mcp-call-a",
    delta: "",
  });

  const beforeResult = readItem("mcp-call-a");
  expect(beforeResult?.kind).toBe("activity");
  const beforeDetail = JSON.parse(
    beforeResult?.kind === "activity" ? (beforeResult.detail ?? "{}") : "{}",
  ) as { request?: unknown; progress?: string; result?: unknown };
  expect(beforeDetail.request).toEqual({ request: { branch: ["a", "b"] } });
  expect(beforeDetail.progress).toBe("a1a2");
  expect(beforeDetail.result).toBeUndefined();
  const interleaved = readItem("mcp-call-b");
  expect(
    interleaved?.kind === "activity" ? interleaved.detail : undefined,
  ).toContain('"progress": "b1"');

  await notify("item/completed", {
    turnId,
    item: {
      id: "mcp-call-a",
      type: "mcpToolCall",
      server: "custom",
      tool: "nested_tool",
      result: { status: "succeeded", response: { accepted: true } },
    },
  });
  const completed = readItem("mcp-call-a");
  const completedDetail = JSON.parse(
    completed?.kind === "activity" ? (completed.detail ?? "{}") : "{}",
  ) as { request?: unknown; progress?: string; result?: unknown };
  expect(completedDetail.request).toEqual({ request: { branch: ["a", "b"] } });
  expect(completedDetail.progress).toBe("a1a2");
  expect(completedDetail.result).toEqual({
    status: "succeeded",
    response: { accepted: true },
  });

  await notify("error", {
    itemId: "mcp-call-b",
    error: { message: "MCP call failed" },
  });
  const failed = readItem("mcp-call-b");
  expect(failed?.kind === "activity" ? failed.body : undefined).toBe(
    "custom/other_tool",
  );
  const failedDetail = JSON.parse(
    failed?.kind === "activity" ? (failed.detail ?? "{}") : "{}",
  ) as { request?: unknown; progress?: string; error?: string };
  expect(failedDetail.request).toEqual({ request: { branch: ["b"] } });
  expect(failedDetail.progress).toBe("b1");
  expect(failedDetail.error).toBe("MCP call failed");

  setup.internals.applyThreadSnapshot(
    "project-a",
    "owner-a",
    {
      id: threadId,
      status: { type: "idle" },
      turns: [
        {
          id: turnId,
          status: "completed",
          items: [
            {
              id: "mcp-call-a",
              type: "mcpToolCall",
              server: "custom",
              tool: "nested_tool",
              result: { status: "succeeded", response: { accepted: true } },
            },
          ],
        },
      ],
    },
    false,
  );
  const afterSnapshot = readItem("mcp-call-a");
  const snapshotDetail = JSON.parse(
    afterSnapshot?.kind === "activity" ? (afterSnapshot.detail ?? "{}") : "{}",
  ) as { request?: unknown; progress?: string; result?: unknown };
  expect(snapshotDetail.request).toEqual({ request: { branch: ["a", "b"] } });
  expect(snapshotDetail.progress).toBe("a1a2");
  expect(snapshotDetail.result).toEqual({
    status: "succeeded",
    response: { accepted: true },
  });

  await notify("item/started", {
    turnId,
    item: {
      id: "command-call",
      type: "commandExecution",
      command: "pnpm test",
      cwd: "/work/owner-a",
      status: "inProgress",
    },
  });
  await notify("warning", {
    itemId: "command-call",
    message: "command warning",
  });
  const command = readItem("command-call");
  expect(command?.kind === "activity" ? command.activityType : undefined).toBe(
    "command",
  );
  await notify("error", {
    itemId: "unknown-item",
    error: { message: "unknown item error" },
  });
  expect(readItem("unknown-item")).toBeUndefined();
});

test("real router only merges MCP notices for known MCP items in temporary sessions", async () => {
  const setup = await harness();
  const sessionId = "temporary-mcp-router";
  const session: TemporarySession = {
    id: sessionId,
    title: "Temporary MCP",
    threadId: "thread-temporary-mcp-router",
    scratchPath: "/tmp/ownerflow-temporary-mcp-router",
    presetKind: "owner",
    presetId: "frontend-owner",
    model: "gpt-5",
    permissions: { network: false, localRead: true, localWrite: false },
    createdAt: "2026-11-10T00:00:00.000Z",
    updatedAt: "2026-11-10T00:00:00.000Z",
    open: true,
    status: "Running",
    activeTurnId: "temporary-mcp-turn",
    conversation: {
      id: sessionId + "-conversation",
      kind: "temporary",
      title: "Temporary MCP",
      origin: "live",
      agentId: sessionId,
      messages: [],
      timelineItems: [],
    },
  };
  setup.internals.state.temporarySessions = [session];
  const notify = (method: string, params: Record<string, unknown>) =>
    setup.internals.appServerRouter.handleNotification({
      method,
      params: { threadId: session.threadId, ...params },
    });
  const readItem = (itemId: string) =>
    setup.internals.state.temporarySessions?.[0]?.conversation.timelineItems?.find(
      (item) => item.id === itemId,
    );

  await notify("item/started", {
    turnId: session.activeTurnId,
    item: {
      id: "temporary-known-mcp",
      type: "mcpToolCall",
      server: "custom",
      tool: "temporary_tool",
      arguments: { nested: { value: true } },
      status: "inProgress",
    },
  });
  await notify("error", {
    itemId: "temporary-known-mcp",
    error: { message: "temporary MCP failed" },
  });
  const known = readItem("temporary-known-mcp");
  expect(known?.kind === "activity" ? known.activityType : undefined).toBe(
    "mcpTool",
  );
  expect(known?.kind === "activity" ? known.detail : undefined).toContain(
    "temporary MCP failed",
  );

  await notify("item/started", {
    turnId: session.activeTurnId,
    item: {
      id: "temporary-command",
      type: "commandExecution",
      command: "pnpm test",
      cwd: "/work/temporary",
      status: "inProgress",
    },
  });
  await notify("warning", {
    itemId: "temporary-command",
    message: "ordinary temporary warning",
  });
  const command = readItem("temporary-command");
  expect(command?.kind === "activity" ? command.activityType : undefined).toBe(
    "command",
  );
  await notify("error", {
    itemId: "temporary-unknown",
    error: { message: "unknown temporary item" },
  });
  expect(readItem("temporary-unknown")).toBeUndefined();
});

test.each([
  {
    label: "Owner",
    threadId: "thread-owner-a",
    conversationId: "owner-a-conversation",
  },
  {
    label: "Worker",
    threadId: "thread-worker-a",
    conversationId: "worker-a-conversation",
  },
])(
  "command timeline events retain the saved body for $label completion and replay",
  async ({ threadId, conversationId }) => {
    const setup = await harness();
    const before = structuredClone(setup.internals.state);
    const events: CoordinatorEvent[] = [];
    setup.coordinator.subscribe((event) => events.push(event));
    const itemId = "command-empty-completion";
    const commandBody = "pnpm test --filter coordinator";
    const turnId = "command-empty-completion-turn";
    const notify = (
      method: "item/started" | "item/completed",
      command: string,
    ) =>
      setup.internals.appServerRouter.handleNotification({
        method,
        params: {
          threadId,
          turnId,
          item: {
            id: itemId,
            type: "commandExecution",
            command,
            cwd: "/work/ownerflow",
            status: method === "item/started" ? "inProgress" : "completed",
            ...(method === "item/completed"
              ? { aggregatedOutput: "30 tests passed" }
              : {}),
          },
        },
      });

    await notify("item/started", commandBody);
    await notify("item/completed", "");

    const itemEvents = events.filter(
      (event) =>
        event.type === "timeline.upserted" && event.item?.id === itemId,
    );
    expect(itemEvents).toHaveLength(2);
    expect(itemEvents[0]).toMatchObject({
      type: "timeline.upserted",
      conversationId,
      item: { kind: "activity", activityType: "command", body: commandBody },
    });
    expect(itemEvents[1]).toMatchObject({
      type: "timeline.upserted",
      conversationId,
      item: {
        kind: "activity",
        activityType: "command",
        body: commandBody,
        status: "completed",
        detail: "30 tests passed",
      },
    });

    const replayed = itemEvents.reduce(applyCoordinatorEvent, before);
    const replayedConversation = replayed.projects[0]?.conversations.find(
      (conversation) => conversation.id === conversationId,
    );
    expect(
      replayedConversation?.timelineItems?.find((item) => item.id === itemId),
    ).toMatchObject({
      kind: "activity",
      body: commandBody,
      status: "completed",
    });
  },
);

test("temporary command completion retains its saved body in SSE and reducer replay", async () => {
  const setup = await harness();
  const sessionId = "temporary-command-merge";
  const conversationId = sessionId + "-conversation";
  const threadId = "thread-temporary-command-merge";
  const session: TemporarySession = {
    id: sessionId,
    title: "Temporary command merge",
    threadId,
    scratchPath: "/tmp/ownerflow-temporary-command-merge",
    presetKind: "owner",
    presetId: "frontend-owner",
    model: "gpt-5",
    permissions: { network: false, localRead: true, localWrite: false },
    createdAt: "2026-11-10T00:00:00.000Z",
    updatedAt: "2026-11-10T00:00:00.000Z",
    open: true,
    status: "Running",
    activeTurnId: "temporary-command-merge-turn",
    conversation: {
      id: conversationId,
      kind: "temporary",
      title: "Temporary command merge",
      origin: "live",
      messages: [],
      timelineItems: [],
    },
  };
  setup.internals.state.temporarySessions = [session];
  const before = structuredClone(setup.internals.state);
  const events: CoordinatorEvent[] = [];
  setup.coordinator.subscribe((event) => events.push(event));
  const itemId = "temporary-command-empty-completion";
  const commandBody = "pnpm test --filter coordinator";
  const notify = (method: "item/started" | "item/completed", command: string) =>
    setup.internals.appServerRouter.handleNotification({
      method,
      params: {
        threadId,
        turnId: session.activeTurnId,
        item: {
          id: itemId,
          type: "commandExecution",
          command,
          cwd: "/tmp/ownerflow-temporary-command-merge",
          status: method === "item/started" ? "inProgress" : "completed",
          ...(method === "item/completed"
            ? { aggregatedOutput: "30 tests passed" }
            : {}),
        },
      },
    });

  await notify("item/started", commandBody);
  await notify("item/completed", "");

  const itemEvents = events.filter(
    (event) => event.type === "timeline.upserted" && event.item?.id === itemId,
  );
  expect(itemEvents).toHaveLength(2);
  expect(itemEvents[1]).toMatchObject({
    type: "timeline.upserted",
    sessionId,
    conversationId,
    item: {
      kind: "activity",
      activityType: "command",
      body: commandBody,
      status: "completed",
      detail: "30 tests passed",
    },
  });

  const replayed = itemEvents.reduce(applyCoordinatorEvent, before);
  expect(
    replayed.temporarySessions?.[0]?.conversation.timelineItems?.find(
      (item) => item.id === itemId,
    ),
  ).toMatchObject({ kind: "activity", body: commandBody, status: "completed" });
});

test("turn updates carry only changed Owner timeline rows and replay atomically", async () => {
  const setup = await harness();
  const project = setup.internals.state.projects[0]!;
  const ownerConversation = project.conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  const siblingConversation = project.conversations.find(
    (entry) => entry.id === "worker-a-conversation",
  )!;
  const historicItem: TimelineItem = {
    kind: "activity",
    id: "owner-history",
    activityType: "other",
    title: "Old activity",
  };
  const staleQueuedMessage: TimelineItem = {
    kind: "message",
    id: "stale-owner-queue",
    authorKind: "user",
    authorLabel: "You",
    body: "already accepted",
    createdAt: "2026-11-18T00:00:00.000Z",
    deliveryStatus: "queued",
  };
  const siblingItem: TimelineItem = {
    kind: "activity",
    id: "sibling-history",
    activityType: "other",
    title: "Sibling activity",
  };
  ownerConversation.timelineItems = [historicItem, staleQueuedMessage];
  siblingConversation.timelineItems = [siblingItem];
  const before = structuredClone(setup.internals.state);
  const events: CoordinatorEvent[] = [];
  setup.coordinator.subscribe((event) => events.push(event));

  await setup.internals.appServerRouter.handleNotification({
    method: "turn/started",
    params: {
      threadId: "thread-owner-a",
      turn: {
        id: "owner-incremental-turn",
        status: "inProgress",
        items: [
          {
            id: "owner-turn-message",
            type: "agentMessage",
            text: "New turn output",
          },
        ],
      },
    },
  });

  expect(events).toHaveLength(1);
  const event = events[0]!;
  expect(event).toMatchObject({
    type: "turn.updated",
    projectId: "project-a",
    conversationId: "owner-a-conversation",
    agent: {
      id: "owner-a",
      status: "Running",
      activeTurnId: "owner-incremental-turn",
    },
    items: [expect.objectContaining({ id: "owner-turn-message" })],
    removedItemIds: ["stale-owner-queue"],
  });
  expect(event).not.toHaveProperty("project");
  expect(event.items?.map((item) => item.id)).not.toContain("owner-history");
  expect(event.items?.map((item) => item.id)).not.toContain("sibling-history");
  expect(applyCoordinatorEvent(before, event)).toEqual(setup.internals.state);
  const finalProject = setup.internals.state.projects[0]!;
  expect(
    finalProject.conversations.find(
      (entry) => entry.id === "worker-a-conversation",
    )?.timelineItems,
  ).toEqual([siblingItem]);
});

test("turn updates include the Worker row and replay its duplicated status", async () => {
  const setup = await harness();
  const before = structuredClone(setup.internals.state);
  const events: CoordinatorEvent[] = [];
  setup.coordinator.subscribe((event) => events.push(event));

  await setup.internals.appServerRouter.handleNotification({
    method: "turn/started",
    params: {
      threadId: "thread-worker-a",
      turn: {
        id: "worker-incremental-turn",
        status: "inProgress",
        items: [],
      },
    },
  });

  expect(events).toHaveLength(1);
  const event = events[0]!;
  expect(event).toMatchObject({
    type: "turn.updated",
    conversationId: "worker-a-conversation",
    agent: {
      id: "worker-a",
      status: "Running",
      activeTurnId: "worker-incremental-turn",
    },
    worker: { id: "worker-a", status: "Running" },
    items: [],
    removedItemIds: [],
  });
  expect(applyCoordinatorEvent(before, event)).toEqual(setup.internals.state);
});

test("turn timing follows provider and live lifecycle starts for Owner, Worker, and Temporary", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const initialTime = new Date("2026-12-15T12:34:56.000Z");
  vi.setSystemTime(initialTime);
  try {
    const setup = await harness();
    const providerStartedAt = "2026-12-15T12:30:00.000Z";
    await setup.internals.appServerRouter.handleNotification({
      method: "turn/started",
      params: {
        threadId: "thread-owner-a",
        turn: {
          id: "timed-owner-turn",
          status: "inProgress",
          startedAt: Date.parse(providerStartedAt) / 1000,
          items: [],
        },
      },
    });
    expect(setup.liveOwner()).toMatchObject({
      activeTurnId: "timed-owner-turn",
      activeTurnStartedAt: providerStartedAt,
    });

    vi.setSystemTime(new Date(initialTime.getTime() + 5 * 60_000));
    await setup.turn("timed-owner-turn");
    expect(setup.liveOwner().activeTurnStartedAt).toBe(providerStartedAt);
    await setup.turn("timed-owner-turn", true);
    expect(setup.liveOwner().activeTurnId).toBeUndefined();
    expect(setup.liveOwner().activeTurnStartedAt).toBeUndefined();

    const resumedAt = new Date(initialTime.getTime() + 45 * 60_000);
    vi.setSystemTime(resumedAt);
    await setup.turn("timed-owner-next-turn");
    expect(setup.liveOwner()).toMatchObject({
      activeTurnId: "timed-owner-next-turn",
      activeTurnStartedAt: resumedAt.toISOString(),
    });

    const workerStartedAt = new Date(initialTime.getTime() + 60 * 60_000);
    vi.setSystemTime(workerStartedAt);
    await setup.internals.appServerRouter.handleNotification({
      method: "turn/started",
      params: {
        threadId: "thread-worker-a",
        turn: {
          id: "timed-worker-turn",
          status: "inProgress",
          startedAt: workerStartedAt.getTime() / 1000,
          items: [],
        },
      },
    });
    expect(setup.liveWorker()).toMatchObject({
      activeTurnId: "timed-worker-turn",
      activeTurnStartedAt: workerStartedAt.toISOString(),
    });
    await setup.internals.appServerRouter.handleNotification({
      method: "turn/completed",
      params: {
        threadId: "thread-worker-a",
        turn: {
          id: "timed-worker-turn",
          status: "completed",
          items: [],
        },
      },
    });
    expect(setup.liveWorker().activeTurnStartedAt).toBeUndefined();

    const session = await addRunningTemporarySession(setup);
    Object.assign(session, {
      status: "Idle",
      activeTurnId: undefined,
      activeTurnStartedAt: undefined,
    });
    const beforeTemporaryStart = structuredClone(setup.internals.state);
    const temporaryEvents: CoordinatorEvent[] = [];
    setup.coordinator.subscribe((event) => temporaryEvents.push(event));
    const temporaryStartedAt = new Date(initialTime.getTime() + 90 * 60_000);
    vi.setSystemTime(temporaryStartedAt);
    await setup.internals.appServerRouter.handleNotification({
      method: "turn/started",
      params: {
        threadId: session.threadId,
        turn: {
          id: "timed-temporary-turn",
          status: "inProgress",
          startedAt: temporaryStartedAt.getTime() / 1000,
          items: [
            {
              id: "timed-temporary-message",
              type: "agentMessage",
              text: "Working",
            },
          ],
        },
      },
    });
    expect(setup.internals.state.temporarySessions?.[0]).toMatchObject({
      activeTurnId: "timed-temporary-turn",
      activeTurnStartedAt: temporaryStartedAt.toISOString(),
    });
    const startedEvent = temporaryEvents.find(
      (event) => event.type === "turn.updated",
    );
    expect(startedEvent).toMatchObject({
      temporarySession: {
        activeTurnId: "timed-temporary-turn",
        activeTurnStartedAt: temporaryStartedAt.toISOString(),
      },
    });
    expect(applyCoordinatorEvent(beforeTemporaryStart, startedEvent!)).toEqual(
      setup.internals.state,
    );
    await setup.internals.appServerRouter.handleNotification({
      method: "turn/completed",
      params: {
        threadId: session.threadId,
        turn: {
          id: "timed-temporary-turn",
          status: "completed",
          items: [
            {
              id: "timed-temporary-message",
              type: "agentMessage",
              text: "Finished",
            },
          ],
        },
      },
    });
    expect(
      setup.internals.state.temporarySessions?.[0]?.activeTurnStartedAt,
    ).toBeUndefined();
    const temporaryTurnEvents = temporaryEvents.filter(
      (event) => event.type === "turn.updated",
    );
    expect(temporaryTurnEvents).toMatchObject([
      {
        type: "turn.updated",
        temporarySession: {
          activeTurnStartedAt: temporaryStartedAt.toISOString(),
        },
      },
      {
        type: "turn.updated",
        temporarySession: { activeTurnStartedAt: null },
      },
    ]);
    expect(
      temporaryEvents.reduce(applyCoordinatorEvent, beforeTemporaryStart),
    ).toEqual(setup.internals.state);

    const recoveredStartedAt = new Date(initialTime.getTime() + 120 * 60_000);
    setup.internals.temporarySessionController.applyThreadSnapshot(
      session.id,
      {
        id: session.threadId,
        status: { type: "active" },
        turns: [
          {
            id: "recovered-temporary-turn",
            status: "inProgress",
            startedAt: recoveredStartedAt.getTime() / 1000,
            items: [],
          },
        ],
      },
      false,
    );
    expect(setup.internals.state.temporarySessions?.[0]).toMatchObject({
      activeTurnId: "recovered-temporary-turn",
      activeTurnStartedAt: recoveredStartedAt.toISOString(),
    });
  } finally {
    vi.useRealTimers();
  }
});

test("assistant text notifications emit scoped deltas without accumulated message bodies", async () => {
  const setup = await harness();
  const project = setup.internals.state.projects[0]!;
  const conversation = project.conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  const streamingMessage: Message = {
    id: "streaming-owner-message",
    kind: "message",
    authorKind: "owner",
    authorLabel: "Owner A",
    body: "Already received ",
    createdAt: "2026-11-18T00:00:00.000Z",
    deliveryStatus: "sent",
  };
  conversation.timelineItems = [streamingMessage];
  conversation.messages = [streamingMessage];
  const before = structuredClone(setup.internals.state);
  const events: CoordinatorEvent[] = [];
  setup.coordinator.subscribe((event) => events.push(event));

  await setup.internals.appServerRouter.handleNotification({
    method: "item/agentMessage/delta",
    params: {
      threadId: "thread-owner-a",
      turnId: "owner-streaming-turn",
      itemId: "streaming-owner-message",
      delta: "new text only",
    },
  });

  expect(events).toEqual([
    {
      revision: before.revision + 1,
      type: "timeline.delta",
      projectId: "project-a",
      conversationId: "owner-a-conversation",
      itemId: "streaming-owner-message",
      delta: "new text only",
      turnId: "owner-streaming-turn",
    },
  ]);
  expect(
    setup.internals.state.projects[0]?.conversations.find(
      (entry) => entry.id === "owner-a-conversation",
    )?.messages[0]?.body,
  ).toBe("Already received new text only");
  expect(applyCoordinatorEvent(before, events[0]!)).toEqual(
    setup.internals.state,
  );
});

test("incoming message timestamps use first live receipt and survive snapshots", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const firstReceivedAt = new Date("2026-12-15T12:00:00.000Z");
  vi.setSystemTime(firstReceivedAt);
  try {
    const setup = await harness();
    const before = structuredClone(setup.internals.state);
    const events: CoordinatorEvent[] = [];
    setup.coordinator.subscribe((event) => events.push(event));
    const notify = (method: "item/started" | "item/completed", text: string) =>
      setup.internals.appServerRouter.handleNotification({
        method,
        params: {
          threadId: "thread-owner-a",
          turnId: "incoming-turn",
          item: {
            id: "incoming-owner-message",
            type: "agentMessage",
            text,
          },
        },
      });
    const findMessage = () =>
      setup.internals.state.projects[0]?.conversations
        .find((conversation) => conversation.id === "owner-a-conversation")
        ?.messages.find((message) => message.id === "incoming-owner-message");

    await notify("item/started", "");
    expect(findMessage()?.timestamp).toBe(firstReceivedAt.toISOString());

    vi.setSystemTime(new Date(firstReceivedAt.getTime() + 60_000));
    await notify("item/completed", "Completed reply");
    expect(findMessage()).toMatchObject({
      body: "Completed reply",
      timestamp: firstReceivedAt.toISOString(),
    });
    expect(
      events
        .filter((event) => event.type === "timeline.upserted")
        .reduce(applyCoordinatorEvent, before),
    ).toEqual(setup.internals.state);

    setup.internals.applyThreadSnapshot(
      "project-a",
      "owner-a",
      {
        id: "thread-owner-a",
        status: { type: "active" },
        turns: [
          {
            id: "incoming-turn",
            status: "inProgress",
            items: [
              {
                id: "incoming-owner-message",
                type: "agentMessage",
                text: "Completed reply",
              },
            ],
          },
        ],
      },
      false,
    );
    expect(findMessage()?.timestamp).toBe(firstReceivedAt.toISOString());
  } finally {
    vi.useRealTimers();
  }
});

test("authoritative Owner thread rebuild emits a scoped history invalidation after the wide event", async () => {
  const setup = await harness();
  const before = structuredClone(setup.internals.state);
  const events: CoordinatorEvent[] = [];
  setup.coordinator.subscribe((event) => events.push(event));

  setup.internals.applyThreadSnapshot(
    "project-a",
    "owner-a",
    {
      id: "thread-owner-a",
      status: { type: "idle" },
      turns: [
        {
          id: "history-rebuild-turn",
          status: "completed",
          items: [
            {
              id: "history-rebuild-message",
              type: "agentMessage",
              text: "Authoritative history",
            },
          ],
        },
      ],
    },
    false,
  );

  expect(events).toHaveLength(2);
  expect(events[0]).toMatchObject({ type: "project.upserted" });
  const invalidation = events[1]!;
  expect(invalidation).toMatchObject({
    type: "conversation.historyReplaced",
    projectId: "project-a",
    conversationId: "owner-a-conversation",
    scopedRevision: invalidation.revision,
  });
  expect(invalidation).not.toHaveProperty("project");
  expect(invalidation).not.toHaveProperty("items");
  const reduced = applyCoordinatorEvent(before, invalidation);
  expect(reduced.revision).toBe(invalidation.revision);
  expect(reduced.projects).toEqual(before.projects);
});

test("authoritative Temporary thread rebuild scopes history invalidation to its session", async () => {
  const setup = await harness();
  const sessionId = "temporary-history-rebuild";
  setup.internals.state.temporarySessions = [
    {
      id: sessionId,
      title: "Temporary history",
      threadId: "thread-temporary-history-rebuild",
      scratchPath: "/tmp/temporary-history-rebuild",
      presetKind: "owner",
      presetId: "frontend-owner",
      model: "gpt-5",
      permissions: { network: false, localRead: true, localWrite: false },
      createdAt: "2026-11-18T00:00:00.000Z",
      updatedAt: "2026-11-18T00:00:00.000Z",
      open: true,
      status: "Idle",
      conversation: {
        id: sessionId + "-conversation",
        kind: "temporary",
        title: "Temporary history",
        origin: "live",
        agentId: sessionId,
        messages: [],
        timelineItems: [],
      },
    },
  ];
  const events: CoordinatorEvent[] = [];
  setup.coordinator.subscribe((event) => events.push(event));

  setup.internals.temporarySessionController.applyThreadSnapshot(
    sessionId,
    {
      id: "thread-temporary-history-rebuild",
      status: { type: "idle" },
      turns: [],
    },
    false,
  );

  const invalidation = events.at(-1)!;
  expect(invalidation).toMatchObject({
    type: "conversation.historyReplaced",
    sessionId,
    conversationId: sessionId + "-conversation",
    scopedRevision: invalidation.revision,
  });
  expect(invalidation).not.toHaveProperty("projectId");
  expect(invalidation).not.toHaveProperty("session");
});

test("Temporary turn completion emits a delta for snapshot-only final rows", async () => {
  const setup = await harness();
  const sessionId = "temporary-turn-snapshot";
  const session: TemporarySession = {
    id: sessionId,
    title: "Temporary snapshot",
    threadId: "thread-temporary-turn-snapshot",
    scratchPath: "/tmp/temporary-turn-snapshot",
    presetKind: "owner",
    presetId: "frontend-owner",
    model: "gpt-5",
    permissions: { network: false, localRead: true, localWrite: false },
    createdAt: "2026-11-18T00:00:00.000Z",
    updatedAt: "2026-11-18T00:00:00.000Z",
    open: true,
    status: "Running",
    activeTurnId: "temporary-completed-turn",
    conversation: {
      id: sessionId + "-conversation",
      kind: "temporary",
      title: "Temporary snapshot",
      origin: "live",
      agentId: sessionId,
      messages: [],
      timelineItems: [],
    },
  };
  setup.internals.state.temporarySessions = [session];
  const before = structuredClone(setup.internals.state);
  const events: CoordinatorEvent[] = [];
  setup.coordinator.subscribe((event) => events.push(event));

  await setup.internals.appServerRouter.handleNotification({
    method: "turn/completed",
    params: {
      threadId: session.threadId,
      turn: {
        id: session.activeTurnId,
        status: "completed",
        items: [
          {
            id: "temporary-snapshot-final",
            type: "agentMessage",
            text: "Final row arrived only in the completed snapshot",
          },
        ],
      },
    },
  });

  const delta = events.find((event) => event.type === "turn.updated");
  expect(delta).toMatchObject({
    type: "turn.updated",
    sessionId,
    conversationId: sessionId + "-conversation",
    temporarySession: {
      id: sessionId,
      status: "Idle",
    },
    items: [expect.objectContaining({ id: "temporary-snapshot-final" })],
    removedItemIds: [],
  });
  expect(delta?.temporarySession).toMatchObject({
    activeTurnId: null,
    runtimeError: null,
  });
  expect(events.filter((event) => event.type === "turn.updated")).toHaveLength(
    1,
  );
  expect(applyCoordinatorEvent(before, delta!)).toEqual(setup.internals.state);
});

test("identical thread status echoes do not bump revision or emit an event", async () => {
  const setup = await harness();
  setup.liveOwner().status = "Idle";
  const revision = setup.internals.state.revision;
  const beforeStatusChange = structuredClone(setup.internals.state);
  const events: CoordinatorEvent[] = [];
  setup.coordinator.subscribe((event) => events.push(event));

  await setup.internals.appServerRouter.handleNotification({
    method: "thread/status/changed",
    params: {
      threadId: "thread-owner-a",
      status: { type: "idle" },
    },
  });

  expect(setup.internals.state.revision).toBe(revision);
  expect(events).toEqual([]);

  await setup.internals.appServerRouter.handleNotification({
    method: "thread/status/changed",
    params: {
      threadId: "thread-owner-a",
      status: { type: "active" },
    },
  });

  expect(setup.liveOwner().status).toBe("Running");
  expect(setup.internals.state.revision).toBe(revision + 1);
  expect(events).toMatchObject([{ type: "turn.updated" }]);
  expect(applyCoordinatorEvent(beforeStatusChange, events[0]!)).toEqual(
    setup.internals.state,
  );
});

test("reverts an accepted middle Owner turn on the same paginated thread and rebuilds the retained prefix", async () => {
  const setup = await harness();
  setup.liveOwner().status = "Idle";
  setup.liveOwner().activeTurnId = undefined;
  const project = setup.internals.state.projects[0]!;
  const ownerConversation = project.conversations.find(
    (entry) => entry.id === "owner-a-conversation",
  )!;
  const makeMessage = (
    id: string,
    turnId: string,
    itemId: string,
    body: string,
  ) => ({
    kind: "message" as const,
    id,
    authorKind: "user" as const,
    authorLabel: "User",
    body,
    createdAt: "2026-11-18T00:00:00.000Z",
    deliveryStatus: "sent" as const,
    clientUserMessageId: id,
    turnId,
    itemId,
  });
  ownerConversation.timelineItems = [
    makeMessage("message-0", "turn-0", "provider-user-0", "Before"),
    makeMessage("message-1", "turn-1", "provider-user-1", "Edit this"),
    makeMessage("message-2", "turn-2", "provider-user-2", "After"),
  ];
  ownerConversation.messages = ownerConversation.timelineItems.filter(
    (item): item is Extract<TimelineItem, { kind: "message" }> =>
      item.kind === "message",
  );
  setup.internals.persistedState.userMessageAttempts = [
    ...ownerConversation.timelineItems.map((item) => ({
      version: 1 as const,
      wireRequestId: item.id,
      targetKind: "agent" as const,
      targetId: "owner-a",
      projectId: "project-a",
      conversationId: "owner-a-conversation",
      threadId: "thread-owner-a",
      inputText: item.kind === "message" ? item.body : "",
      members: [
        {
          clientUserMessageId: item.id,
          body: item.kind === "message" ? item.body : "",
          dispatchMode: "queue" as const,
          createdAt: "2026-11-18T00:00:00.000Z",
        },
      ],
      createdAt: "2026-11-18T00:00:00.000Z",
    })),
  ];
  setup.internals.persistedState.userMessageOutcomes =
    ownerConversation.timelineItems.map((item) => ({
      version: 1 as const,
      clientUserMessageId: item.id,
      targetKind: "agent" as const,
      targetId: "owner-a",
      projectId: "project-a",
      body: item.kind === "message" ? item.body : "",
      dispatchMode: "queue" as const,
      outcome: "accepted" as const,
      turnId: item.kind === "message" ? item.turnId : undefined,
      createdAt: "2026-11-18T00:00:00.000Z",
      latestAttemptId: item.id,
    }));
  setup.internals.persistedState.projects[0]!.compactionMarkers = [
    {
      clientCompactionId: "removed-owner-marker",
      itemId: "removed-provider-compaction",
      ownerId: "owner-a",
      threadId: "thread-owner-a",
      createdAt: "2026-11-18T00:00:00.000Z",
    },
    {
      clientCompactionId: "other-owner-marker",
      itemId: "other-owner-compaction",
      ownerId: "owner-a",
      threadId: "thread-other",
      createdAt: "2026-11-18T00:00:00.000Z",
    },
    {
      clientCompactionId: "other-target-marker",
      itemId: "other-target-compaction",
      ownerId: "owner-b",
      threadId: "thread-other-owner",
      createdAt: "2026-11-18T00:00:00.000Z",
    },
  ];

  let threadReads = 0;
  setup.transport.response = async (method) => {
    if (method === "thread/read") {
      threadReads += 1;
      const turns = [
        {
          id: "turn-0",
          status: "completed",
          items: [
            {
              id: "provider-user-0",
              type: "userMessage",
              clientId: "message-0",
              content: [{ text: "Before" }],
            },
          ],
        },
        ...(threadReads === 1
          ? [
              {
                id: "turn-1",
                status: "completed",
                items: [
                  {
                    id: "provider-user-1",
                    type: "userMessage",
                    clientId: "message-1",
                    content: [{ text: "Edit this" }],
                  },
                ],
              },
              {
                id: "turn-2",
                status: "completed",
                items: [
                  {
                    id: "provider-user-2",
                    type: "userMessage",
                    clientId: "message-2",
                    content: [{ text: "After" }],
                  },
                ],
              },
            ]
          : []),
      ];
      return {
        thread: {
          id: "thread-owner-a",
          historyMode: "paginated",
          ephemeral: false,
          status: { type: "idle" },
          turns,
        },
      };
    }
    if (method === "thread/revert") {
      queueMicrotask(() => {
        void setup.internals.appServerRouter.handleNotification({
          method: "thread/reverted",
          params: { threadId: "thread-owner-a" },
        });
      });
      return { thread: { id: "thread-owner-a", turns: [] } };
    }
    return {};
  };

  const result = await setup.coordinator.revertOwnerConversation("owner-a", {
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    clientUserMessageId: "message-1",
  });
  expect(result).toMatchObject({
    accepted: true,
    threadId: "thread-owner-a",
    beforeTurnId: "turn-1",
    restoredInput: "Edit this",
  });
  expect(threadReads).toBe(2);
  expect(
    setup.internals.state.projects[0]?.conversations[0]?.messages.map(
      (item) => item.id,
    ),
  ).toEqual(["message-0"]);
  expect(setup.transport.requestCalls.map((call) => call.method)).toEqual([
    "thread/read",
    "thread/revert",
    "thread/read",
  ]);
  expect(
    setup.internals.persistedState.projects[0]!.compactionMarkers?.map(
      (marker) => marker.clientCompactionId,
    ),
  ).toEqual(["other-owner-marker", "other-target-marker"]);
});

test("keeps the Owner recovery gate when revert response succeeds but thread/reverted is lost", async () => {
  vi.useFakeTimers();
  try {
    const setup = await harness();
    await configureSingleRevertFixture(setup, "lost-notification");
    const pending = setup.coordinator.revertOwnerConversation("owner-a", {
      conversationId: "owner-a-conversation",
      threadId: "thread-owner-a",
      clientUserMessageId: "revert-message",
    });
    const timeoutAssertion = expect(pending).rejects.toMatchObject({
      requestOutcome: "uncertain",
      info: {
        message:
          "Conversation history may have changed; reload it before sending",
      },
    });
    await vi.waitFor(() =>
      expect(
        setup.transport.requestCalls.some(
          (call) => call.method === "thread/revert",
        ),
      ).toBe(true),
    );
    for (let index = 0; index < 20 && vi.getTimerCount() === 0; index += 1) {
      await Promise.resolve();
    }
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(10_001);
    await timeoutAssertion;
    const callsBeforeSend = setup.transport.requestCalls.length;
    const sendAssertion = expect(
      setup.coordinator.sendMessage("owner-a", {
        clientUserMessageId: "blocked-after-uncertain-revert",
        body: "must wait for recovery",
      }),
    ).rejects.toMatchObject({
      info: {
        message:
          "Conversation history may have changed; reload it before sending",
      },
      requestOutcome: "uncertain",
    });
    await sendAssertion;
    expect(
      setup.transport.requestCalls
        .slice(callsBeforeSend)
        .some(
          (call) =>
            call.method === "turn/start" || call.method === "turn/steer",
        ),
    ).toBe(false);

    await setup.internals.enqueueWorkerMessageToOwner({
      projectId: "project-a",
      ownerId: "owner-a",
      workerId: "worker-a",
      messageId: "worker-notice-during-uncertain-revert",
      body: "Worker notice waiting behind revert recovery",
    });
    await Promise.resolve();
    expect(
      setup.durableState.queuedMessages?.some(
        (record) =>
          record.clientUserMessageId ===
          "worker-notice-during-uncertain-revert",
      ),
    ).toBe(true);
    expect(
      setup.transport.requestCalls
        .slice(callsBeforeSend)
        .some(
          (call) =>
            call.method === "turn/start" || call.method === "turn/steer",
        ),
    ).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("treats a JSON-RPC internal error after revert submission as uncertain", async () => {
  const setup = await harness();
  await configureSingleRevertFixture(setup, "json-error");
  await expect(
    setup.coordinator.revertOwnerConversation("owner-a", {
      conversationId: "owner-a-conversation",
      threadId: "thread-owner-a",
      clientUserMessageId: "revert-message",
    }),
  ).rejects.toMatchObject({
    requestOutcome: "uncertain",
    info: {
      message:
        "Conversation history may have changed; reload it before sending",
    },
  });
  const callsBeforeSend = setup.transport.requestCalls.length;
  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "blocked-after-json-error",
      body: "must wait for recovery",
    }),
  ).rejects.toMatchObject({
    info: {
      message:
        "Conversation history may have changed; reload it before sending",
    },
    requestOutcome: "uncertain",
  });
  expect(
    setup.transport.requestCalls
      .slice(callsBeforeSend)
      .some(
        (call) => call.method === "turn/start" || call.method === "turn/steer",
      ),
  ).toBe(false);
});
