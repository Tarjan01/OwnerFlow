import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type {
  Agent,
  Conversation,
  PersistedProjectV1,
  PersistedQueuedMessageV1,
  PersistedStateV1,
  PersistedUserMessageAttemptV1,
  PersistedUserMessageOutcomeV1,
  PersistedWorkerV1,
  Project,
  SendMessageResponse,
  WorkerSendResponse,
  Worker,
} from "@ownerflow/shared";
import type {
  ProtocolFetch,
  ProtocolSessionRefV1,
} from "@ownerflow/agent-protocol";
import { Coordinator } from "../coordinator";
import type { AppServerTransport } from "../coordinator";
import { CoordinatorLogger } from "../diagnostics/logger";
import { createCoordinatorServer } from "../server";
import {
  MessageDispatchController,
  type MessageDispatchControllerHost,
  type QueuedMessageBatchDispatch,
} from "../messaging/dispatch";

let dataRoot = "";

afterEach(async () => {
  vi.unstubAllEnvs();
  if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  dataRoot = "";
});

function responseFrame(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
}

function sse(frames: string[]): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frames.join("")));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function appServerTransport(): AppServerTransport {
  return {
    initialize: async () => ({}),
    request: async <T = unknown>() => ({}) as T,
    notify: async () => {},
    respond: async () => {},
    reject: async () => {},
    stop: () => {},
  };
}

const target = {
  kind: "agent" as const,
  projectId: "project",
  agentId: "owner",
};

function queuedRecord(id: string): PersistedQueuedMessageV1 {
  return {
    version: 1,
    clientUserMessageId: id,
    targetKind: "agent",
    targetId: target.agentId,
    projectId: target.projectId,
    conversationId: "conversation",
    threadId: "thread",
    body: id,
    dispatchMode: "queue",
    requestedDispatchMode: "queue",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function preparedAttempt(
  batch: QueuedMessageBatchDispatch,
): PersistedUserMessageAttemptV1 {
  const first = batch.members[0]!;
  return {
    version: 1,
    wireRequestId: batch.wireRequestId,
    targetKind: first.targetKind,
    targetId: first.targetId,
    projectId: first.projectId,
    conversationId: first.conversationId,
    threadId: first.threadId,
    inputText: batch.members.map((member) => member.body).join("\n"),
    members: batch.members.map((member) => ({
      clientUserMessageId: member.clientUserMessageId,
      body: member.body,
      dispatchMode: member.dispatchMode,
      requestedDispatchMode: member.requestedDispatchMode,
      createdAt: member.createdAt,
    })),
    createdAt: first.createdAt,
  };
}

function createController(initialRecords: PersistedQueuedMessageV1[] = []) {
  const records = [...initialRecords];
  const attempts = new Map<string, PersistedUserMessageAttemptV1>();
  const outcomes = new Map<string, PersistedUserMessageOutcomeV1>();
  let activeProtocolRun = false;
  let controller!: MessageDispatchController;
  const host = {
    assertAcceptingRequests: vi.fn(),
    assertAppServerAvailable: vi.fn(),
    isShuttingDown: () => false,
    getTargetSnapshot: () => ({
      target,
      exists: true,
      open: true,
      status: "Running" as const,
      activeTurnId: "turn-1",
      runtimeError: undefined,
      closePending: false,
      pendingAction: false,
      pendingCompaction: false,
      ownerMutationBusy: false,
    }),
    getDispatchReadiness: () =>
      activeProtocolRun
        ? { ready: false as const, message: "Protocol turn is active" }
        : { ready: true as const },
    getRetryReadiness: () => ({ ready: true as const }),
    clearTerminalErrorIfUnchanged: async () => true,
    beginProjectQueueOperation: () => ({
      projectId: target.projectId,
      promise: Promise.resolve(),
    }),
    finishProjectQueueOperation: vi.fn(),
    findQueuedMessage: (id: string) =>
      records.find((record) => record.clientUserMessageId === id),
    findUserMessageOutcome: (id: string) => outcomes.get(id),
    findUserMessageAttempt: (id: string) => attempts.get(id),
    listQueuedMessages: () => records,
    removeMessageImageDrafts: async () => undefined,
    persistQueuedMessage: vi.fn(async (record: PersistedQueuedMessageV1) => {
      if (
        !records.some(
          (entry) => entry.clientUserMessageId === record.clientUserMessageId,
        )
      ) {
        records.push(record);
      }
    }),
    persistQueuedMessageAttempt: vi.fn(
      async (attempt: PersistedUserMessageAttemptV1) => {
        attempts.set(attempt.wireRequestId, attempt);
        for (const record of records) {
          if (
            attempt.members.some(
              (member) =>
                member.clientUserMessageId === record.clientUserMessageId,
            )
          ) {
            record.latestAttemptId = attempt.wireRequestId;
            record.outcomeUnknown = true;
          }
        }
        return true;
      },
    ),
    persistAcceptedUserMessageOutcomes: vi.fn(
      async (next: readonly PersistedUserMessageOutcomeV1[]) => {
        for (const outcome of next) {
          outcomes.set(outcome.clientUserMessageId, outcome);
        }
        for (let index = records.length - 1; index >= 0; index -= 1) {
          if (outcomes.has(records[index]!.clientUserMessageId)) {
            records.splice(index, 1);
          }
        }
      },
    ),
    persistAcceptedQueuedMessageMarkers: vi.fn(async () => undefined),
    updateQueuedMessagesRetryState: vi.fn(async () => undefined),
    updateQueuedMessageRetryState: vi.fn(async () => undefined),
    removeQueuedMessages: vi.fn(async () => []),
    restoreQueuedAgentMessage: vi.fn(),
    restoreQueuedTemporaryMessage: vi.fn(),
    updateQueuedAgentMessageTimeline: vi.fn(),
    updateQueuedTemporaryMessageTimeline: vi.fn(),
    recordQueuedAgentMessageTimeline: vi.fn(),
    recordQueuedTemporaryMessageTimeline: vi.fn(),
    removeQueuedAgentMessageTimeline: vi.fn(),
    removeQueuedTemporaryMessageTimeline: vi.fn(),
    markQueuedMessagesSending: vi.fn(),
    markQueuedMessagesAccepted: vi.fn(),
    dispatchSteeredQueuedMessage: vi.fn(),
    canSteerActiveTurn: () => activeProtocolRun,
    dispatchQueuedMessages: vi.fn(async (batch: QueuedMessageBatchDispatch) => {
      await batch.persistPreparedAttempt(preparedAttempt(batch));
      return { turnId: "turn-1" };
    }),
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    log: vi.fn(async () => undefined),
  } as unknown as MessageDispatchControllerHost;
  controller = new MessageDispatchController(host);
  return {
    controller,
    host,
    records,
    attempts,
    outcomes,
    setActiveProtocolRun(value: boolean) {
      activeProtocolRun = value;
    },
  };
}

function createProtocolCoordinator(
  kind: "owner" | "worker",
  fetch: ProtocolFetch,
) {
  const coordinator = new Coordinator({
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-provider-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "gpt-test": {
          contextWindowTokens: 2_000_000,
          outputReserveTokens: 10_000,
        },
      }),
    },
    protocolFetch: fetch,
    persistedStateWriter: async () => undefined,
  });
  const internals = coordinator as unknown as {
    state: ReturnType<Coordinator["snapshot"]>;
    persistedState: PersistedStateV1;
    protocolRuntime: {
      startSession(model: string): ProtocolSessionRefV1;
    };
  };
  const id = kind === "owner" ? "owner" : "worker";
  const ref = internals.protocolRuntime.startSession("gpt-test");
  const parentRef =
    kind === "worker"
      ? internals.protocolRuntime.startSession("gpt-test")
      : undefined;
  const parentOwner: Agent | undefined =
    kind === "worker"
      ? {
          id: "parent-owner",
          kind: "owner",
          name: "Parent Owner",
          prompt: "",
          model: "gpt-test",
          status: "Idle",
          origin: "live",
          conversationId: "parent-owner-conversation",
          worktreePath: dataRoot,
          threadId: `ownerflow-thread-${parentRef!.runtimeId}`,
        }
      : undefined;
  const agent: Agent = {
    id,
    kind,
    name: kind === "owner" ? "Owner" : "Worker",
    prompt: "",
    model: "gpt-test",
    effort: "medium",
    status: "Idle",
    origin: "live",
    conversationId: `${id}-conversation`,
    ...(kind === "worker" ? { parentOwnerId: "parent-owner" } : {}),
    worktreePath: dataRoot,
    threadId: `ownerflow-thread-${ref.runtimeId}`,
  };
  const conversation: Conversation = {
    id: agent.conversationId,
    kind,
    title: agent.name,
    origin: "live",
    agentId: agent.id,
    messages: [],
    timelineItems: [],
  };
  const parentConversation: Conversation | undefined = parentOwner
    ? {
        id: parentOwner.conversationId,
        kind: "owner",
        title: parentOwner.name,
        origin: "live",
        agentId: parentOwner.id,
        messages: [],
        timelineItems: [],
      }
    : undefined;
  const worker =
    kind === "worker"
      ? ({
          id: agent.id,
          ownerId: parentOwner!.id,
          name: agent.name,
          task: "synthetic task",
          workspaceAccess: "workspace-write",
        } as unknown as Worker)
      : undefined;
  const project: Project = {
    id: "project",
    name: "Project",
    repoPath: dataRoot,
    origin: "live",
    badge: "Live",
    selection: { kind: "conversation", conversationId: conversation.id },
    memory: [],
    expandedFolderIds: [],
    conversations: [
      ...(parentConversation ? [parentConversation] : []),
      conversation,
    ],
    agents: [...(parentOwner ? [parentOwner] : []), agent],
    workers: worker ? [worker] : [],
    ownerRequests: [],
    open: true,
  };
  const persistedOwner = {
    id: parentOwner?.id ?? agent.id,
    clientCreateOwnerId: "create-owner",
    name: parentOwner?.name ?? agent.name,
    prompt: parentOwner?.prompt ?? agent.prompt,
    model: parentOwner?.model ?? agent.model,
    branch: "owner/main",
    worktreePath: dataRoot,
    threadId: parentOwner?.threadId ?? agent.threadId,
    effort: "medium",
    runtimeKind: "protocol",
    protocolRef: parentRef ?? ref,
  } as unknown as PersistedProjectV1["owners"][number];
  const persistedWorker =
    kind === "worker"
      ? ({
          id: agent.id,
          clientCreateWorkerId: "create-worker",
          ownerId: parentOwner!.id,
          name: agent.name,
          task: "synthetic task",
          model: agent.model,
          effort: "medium",
          threadId: agent.threadId,
          presetId: "synthetic-worker",
          workspaceAccess: "workspace-write",
          runtimeKind: "protocol",
          protocolRef: ref,
        } as unknown as PersistedWorkerV1)
      : undefined;
  const persistedProject = {
    id: project.id,
    name: project.name,
    repoRoot: project.repoPath,
    gitCommonDir: join(dataRoot, ".git"),
    importedAt: new Date().toISOString(),
    trust: "trusted",
    owners: [persistedOwner],
    ...(persistedWorker ? { workers: [persistedWorker] } : {}),
  } as PersistedProjectV1;
  internals.persistedState = {
    version: 1,
    activeProjectId: project.id,
    projects: [persistedProject],
  };
  internals.state = {
    ...coordinator.snapshot(),
    runtime: { status: "ready", message: "synthetic ready" },
    projects: [project],
    activeProjectId: project.id,
  };
  return { coordinator, internals, agent };
}

test("persisting the same client ID twice keeps one queued record", async () => {
  const setup = createController();
  const record = queuedRecord("append-a");

  await setup.controller.persistQueuedMessage(record);
  await setup.controller.persistQueuedMessage({ ...record });

  expect(setup.host.persistQueuedMessage).toHaveBeenCalledTimes(1);
  expect(setup.records.map((entry) => entry.clientUserMessageId)).toEqual([
    "append-a",
  ]);
});

test("append claims only the continuous marked FIFO prefix", async () => {
  const setup = createController([
    queuedRecord("ordinary-before"),
    queuedRecord("append-a"),
    { ...queuedRecord("retry-barrier"), requiresRetry: true },
    queuedRecord("append-b"),
  ]);

  setup.setActiveProtocolRun(true);
  const blockedHead = await setup.controller.claimProtocolAppendBatch(
    target,
    "turn-1",
    ["append-a", "append-b"],
  );

  expect(blockedHead).toBeUndefined();

  setup.records.splice(0, 1);
  const claim = await setup.controller.claimProtocolAppendBatch(
    target,
    "turn-1",
    ["append-a", "append-b"],
  );

  expect(claim?.members.map((record) => record.clientUserMessageId)).toEqual([
    "append-a",
  ]);
  claim?.release();
});

test("natural continuation waits for the initial attempt settlement without redispatch", async () => {
  const setup = createController([queuedRecord("initial")]);
  let continuationMembers: string[] = [];
  let releaseInitialAcceptance!: () => void;
  let initialAcceptanceStarted!: () => void;
  let claimStarted!: () => void;
  const initialAcceptanceGate = new Promise<void>((resolve) => {
    releaseInitialAcceptance = resolve;
  });
  const initialAcceptance = new Promise<void>((resolve) => {
    initialAcceptanceStarted = resolve;
  });
  const claimStartedPromise = new Promise<void>((resolve) => {
    claimStarted = resolve;
  });
  let claimPromise:
    | ReturnType<MessageDispatchController["claimProtocolAppendBatch"]>
    | undefined;
  const persistOutcomes = vi
    .mocked(setup.host.persistAcceptedUserMessageOutcomes)
    .getMockImplementation()!;
  vi.mocked(
    setup.host.persistAcceptedUserMessageOutcomes,
  ).mockImplementationOnce(async (outcomes) => {
    if (outcomes.some((outcome) => outcome.clientUserMessageId === "initial")) {
      initialAcceptanceStarted();
      await initialAcceptanceGate;
    }
    await persistOutcomes(outcomes);
  });
  vi.mocked(setup.host.dispatchQueuedMessages).mockImplementationOnce(
    async (initialBatch) => {
      await initialBatch.persistPreparedAttempt(preparedAttempt(initialBatch));
      await setup.controller.persistQueuedMessage(queuedRecord("append-a"));
      setup.setActiveProtocolRun(true);
      queueMicrotask(() => {
        claimPromise = setup.controller.claimProtocolAppendBatch(
          target,
          "turn-1",
          ["append-a"],
        );
        claimStarted();
      });
      return { turnId: "turn-1" };
    },
  );

  const initialDispatch =
    setup.controller.maybeDispatchNextQueuedMessage(target);
  await Promise.all([initialAcceptance, claimStartedPromise]);
  releaseInitialAcceptance();
  const claim = await claimPromise!;
  expect(claim).toBeDefined();
  continuationMembers = claim!.members.map(
    (member) => member.clientUserMessageId,
  );
  await claim!.batch.persistPreparedAttempt(preparedAttempt(claim!.batch));
  await claim!.accept("turn-1");
  await initialDispatch;

  expect(continuationMembers).toEqual(["append-a"]);
  expect(setup.host.dispatchQueuedMessages).toHaveBeenCalledTimes(1);
  expect(setup.host.persistQueuedMessageAttempt).toHaveBeenCalledTimes(2);
  expect(setup.outcomes.get("append-a")).toMatchObject({
    outcome: "accepted",
    turnId: "turn-1",
  });
  expect(setup.records.map((entry) => entry.clientUserMessageId)).toEqual([]);
});

test("a dispatch lock that is closing does not make its continuation wait on itself", async () => {
  const setup = createController([queuedRecord("initial")]);
  let claimResolved = false;
  vi.mocked(setup.host.dispatchQueuedMessages).mockImplementationOnce(
    async (initialBatch) => {
      await initialBatch.persistPreparedAttempt(preparedAttempt(initialBatch));
      await setup.controller.persistQueuedMessage(queuedRecord("append-a"));
      setup.setActiveProtocolRun(false);

      const claimPromise = Promise.resolve(
        setup.controller.claimProtocolAppendBatch(target, "turn-1", [
          "append-a",
        ]),
      ).then((claim) => {
        claimResolved = true;
        claim?.release();
        return claim;
      });
      const timeout = new Promise<"timeout">((resolve) =>
        setTimeout(() => resolve("timeout"), 100),
      );
      const result = await Promise.race([claimPromise, timeout]);
      expect(result).toBeUndefined();
      expect(claimResolved).toBe(true);
      return { turnId: "turn-1" };
    },
  );

  await setup.controller.maybeDispatchNextQueuedMessage(target);
});

test("Owner and Worker HTTP message routes preserve appendToTurnId", async () => {
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => appServerTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
    logger: new CoordinatorLogger({ writeLine: async () => undefined }),
  });
  const ownerSend = vi.spyOn(server.runtime, "sendMessage").mockResolvedValue({
    accepted: true,
    clientUserMessageId: "owner-append",
    dispatchMode: "queue",
    outcome: "queued",
    queued: true,
  } satisfies SendMessageResponse);
  const workerSend = vi
    .spyOn(server.runtime, "sendWorkerMessage")
    .mockResolvedValue({
      accepted: true,
      worker: {} as Worker,
      clientUserMessageId: "worker-append",
      dispatchMode: "queue",
      outcome: "queued",
      queued: true,
    } satisfies WorkerSendResponse);

  try {
    const ownerResponse = await fetch(
      `${server.url}/api/owners/owner/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientUserMessageId: "owner-append",
          body: "owner text",
          dispatchMode: "queue",
          appendToTurnId: "owner-turn",
        }),
      },
    );
    const workerResponse = await fetch(
      `${server.url}/api/workers/worker/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientUserMessageId: "worker-append",
          body: "worker text",
          dispatchMode: "queue",
          appendToTurnId: "worker-turn",
        }),
      },
    );

    expect(ownerResponse.status).toBe(200);
    expect(workerResponse.status).toBe(200);
    expect(ownerSend).toHaveBeenCalledWith(
      "owner",
      expect.objectContaining({
        clientUserMessageId: "owner-append",
        appendToTurnId: "owner-turn",
        dispatchMode: "queue",
      }),
      expect.any(Object),
    );
    expect(workerSend).toHaveBeenCalledWith(
      "worker",
      expect.objectContaining({
        clientUserMessageId: "worker-append",
        appendToTurnId: "worker-turn",
        dispatchMode: "queue",
      }),
      expect.any(Object),
    );
  } finally {
    await server.close();
  }
});

test.each([
  { kind: "owner", mode: "steer-busy" },
  { kind: "worker", mode: "steer-busy" },
  { kind: "owner", mode: "queue-wake" },
  { kind: "owner", mode: "remove-before-claim" },
  { kind: "owner", mode: "uncertain" },
] as const)(
  "Protocol $kind Append $mode preserves FIFO and turn safety",
  async ({ kind, mode }) => {
    dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-append-continuation-"));
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const toolGate = join(dataRoot, "append-tool-gate");
    let requestCount = 0;
    let firstRequestAborted = false;
    let continuationRequestAborted = false;
    let firstStreamController:
      ReadableStreamDefaultController<Uint8Array> | undefined;
    let continuationStreamController:
      ReadableStreamDefaultController<Uint8Array> | undefined;
    let resolveFirstStreamStarted!: () => void;
    const firstStreamStarted = new Promise<void>((resolve) => {
      resolveFirstStreamStarted = resolve;
    });
    let resolveContinuationStarted!: () => void;
    const continuationStarted = new Promise<void>((resolve) => {
      resolveContinuationStarted = resolve;
    });
    const fetch = vi
      .fn<ProtocolFetch>()
      .mockImplementation(async (_url, init) => {
        requestCount += 1;
        if (requestCount === 1) {
          init?.signal?.addEventListener("abort", () => {
            firstRequestAborted = true;
          });
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                firstStreamController = controller;
                controller.enqueue(
                  new TextEncoder().encode(
                    responseFrame("response.output_text.delta", {
                      delta: "first response is still streaming",
                    }),
                  ),
                );
                resolveFirstStreamStarted();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        if (requestCount === 2 && mode === "uncertain") {
          resolveContinuationStarted();
          return new Response(
            JSON.stringify({
              error: { message: "synthetic continuation 500" },
            }),
            { status: 500, headers: { "content-type": "application/json" } },
          );
        }
        if (requestCount === 2) {
          init?.signal?.addEventListener("abort", () => {
            continuationRequestAborted = true;
          });
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                continuationStreamController = controller;
                resolveContinuationStarted();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return sse([
          responseFrame("response.output_text.delta", {
            delta: "ordinary queued follow-up",
          }),
          responseFrame("response.completed", {
            response: {
              id: "append-next-turn-response",
              status: "completed",
            },
          }),
        ]);
      });
    const setup = createProtocolCoordinator(kind, fetch);
    const targetId = setup.agent.id;
    if (kind === "worker") {
      const workerCoordinator = setup.coordinator as unknown as {
        enqueueWorkerMessageToOwner: (...args: unknown[]) => Promise<void>;
      };
      vi.spyOn(
        workerCoordinator,
        "enqueueWorkerMessageToOwner",
      ).mockResolvedValue(undefined);
    }
    const send = (request: {
      clientUserMessageId: string;
      body: string;
      dispatchMode: "queue" | "steer";
      appendToTurnId?: string;
    }) =>
      kind === "owner"
        ? setup.coordinator.sendMessage(setup.agent.id, request)
        : setup.coordinator.sendWorkerMessage(setup.agent.id, request);
    const targetAgent = () =>
      setup.coordinator
        .snapshot()
        .projects[0]?.agents.find((agent) => agent.id === setup.agent.id);
    const releaseInitialToolResponse = (command: string) => {
      firstStreamController!.enqueue(
        new TextEncoder().encode(
          responseFrame("response.output_item.added", {
            item: {
              id: "append-tool-item",
              type: "function_call",
              call_id: "append-tool-call",
              name: "exec_command",
              arguments: JSON.stringify({ cmd: command }),
            },
          }) +
            responseFrame("response.completed", {
              response: {
                id: "initial-requires-action",
                status: "requires_action",
              },
            }),
        ),
      );
      firstStreamController!.close();
    };

    try {
      const initial = send({
        clientUserMessageId: "initial-message",
        body: "initial prompt",
        dispatchMode: "queue",
      });
      await firstStreamStarted;
      await vi.waitFor(() => {
        expect(targetAgent()?.appendableTurnId).toBeDefined();
      });
      const appendToTurnId = targetAgent()?.appendableTurnId;
      expect(appendToTurnId).toBeDefined();

      if (mode === "remove-before-claim") {
        releaseInitialToolResponse(
          `while [ ! -f '${toolGate}' ]; do sleep 0.01; done; printf synthetic-tool-output`,
        );
        await expect(initial).resolves.toMatchObject({
          outcome: "accepted",
          turnId: appendToTurnId,
        });
        const dispatchOperations = (
          setup.coordinator as unknown as {
            messageDispatchController: {
              queuedMessageOperationsByTarget: Map<string, { kind: string }>;
            };
          }
        ).messageDispatchController.queuedMessageOperationsByTarget;
        await vi.waitFor(() => {
          expect(
            dispatchOperations.get(`agent:project:${targetId}`),
          ).toBeUndefined();
        });
      }

      const appendA = await send({
        clientUserMessageId: "append-a",
        body: "append A",
        dispatchMode: "queue",
        appendToTurnId,
      });
      const appendB = await send({
        clientUserMessageId: "append-b",
        body: "append B",
        dispatchMode: "queue",
        appendToTurnId,
      });
      const ordinaryQueue = await send({
        clientUserMessageId: "ordinary-queue-after-append",
        body: "ordinary Queue after Append",
        dispatchMode: "queue",
      });
      const duplicateA = await send({
        clientUserMessageId: "append-a",
        body: "append A",
        dispatchMode: "queue",
        appendToTurnId,
      });
      expect(appendA).toMatchObject({ outcome: "queued", queued: true });
      expect(appendB).toMatchObject({ outcome: "queued", queued: true });
      expect(ordinaryQueue).toMatchObject({ outcome: "queued", queued: true });
      expect(duplicateA).toMatchObject({ outcome: "queued", queued: true });
      expect(
        setup.internals.persistedState.queuedMessages?.filter(
          (record) => record.clientUserMessageId === "append-a",
        ),
      ).toHaveLength(1);
      if (mode === "remove-before-claim") {
        await setup.coordinator.removeQueuedMessage(
          "agent",
          targetId,
          "append-a",
          "project",
        );
        expect(
          setup.internals.persistedState.queuedMessages?.some(
            (record) => record.clientUserMessageId === "append-a",
          ),
        ).toBe(false);
        await writeFile(toolGate, "release", "utf8");
      }

      if (mode !== "remove-before-claim") {
        releaseInitialToolResponse("printf synthetic-tool-output");
      }
      const initialResponse = await initial;
      expect(initialResponse).toMatchObject({
        outcome: "accepted",
        turnId: appendToTurnId,
      });
      await continuationStarted;

      const continuationBody = JSON.parse(
        String(fetch.mock.calls[1]?.[1]?.body),
      ) as {
        input: Array<{
          content?: string;
          output?: string;
          role?: string;
          type?: string;
        }>;
        previous_response_id?: string;
        reasoning?: { effort?: string };
      };
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(firstRequestAborted).toBe(false);
      expect(
        continuationBody.input.filter(
          (item) => item.type === "function_call_output",
        ),
      ).toHaveLength(1);
      expect(
        continuationBody.input.some(
          (item) =>
            item.role === "user" &&
            item.content === "user: ordinary Queue after Append",
        ),
      ).toBe(false);
      expect(
        continuationBody.input.filter(
          (item) => item.role === "user" && item.content === "user: append B",
        ),
      ).toHaveLength(1);
      if (mode === "remove-before-claim") {
        expect(
          continuationBody.input.some(
            (item) => item.role === "user" && item.content === "user: append A",
          ),
        ).toBe(false);
      } else {
        expect(
          continuationBody.input.filter(
            (item) => item.role === "user" && item.content === "user: append A",
          ),
        ).toHaveLength(1);
      }
      expect(continuationBody.previous_response_id).toBe(
        "initial-requires-action",
      );
      expect(JSON.stringify(continuationBody.input)).not.toContain(
        "initial prompt",
      );
      expect(continuationBody.reasoning).toEqual({ effort: "medium" });
      const messageDispatchController = (
        setup.coordinator as unknown as {
          messageDispatchController: {
            isAppendOperationInProgress(target: {
              kind: "agent";
              projectId: string;
              agentId: string;
            }): boolean;
          };
        }
      ).messageDispatchController;
      expect(
        messageDispatchController.isAppendOperationInProgress({
          kind: "agent",
          projectId: "project",
          agentId: targetId,
        }),
      ).toBe(true);

      if (mode === "uncertain") {
        await vi.waitFor(() => {
          expect(targetAgent()?.appendableTurnId).toBeUndefined();
          expect(setup.internals.persistedState.queuedMessages).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                clientUserMessageId: "append-a",
                outcomeUnknown: true,
                latestAttemptId: expect.any(String),
              }),
              expect.objectContaining({
                clientUserMessageId: "append-b",
                outcomeUnknown: true,
                latestAttemptId: expect.any(String),
              }),
              expect.objectContaining({
                clientUserMessageId: "ordinary-queue-after-append",
              }),
            ]),
          );
        });
        expect(continuationRequestAborted).toBe(false);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(
          setup.internals.persistedState.userMessageOutcomes?.some(
            (outcome) =>
              outcome.clientUserMessageId === "append-a" ||
              outcome.clientUserMessageId === "append-b",
          ),
        ).toBe(false);
        return;
      }

      if (mode === "steer-busy") {
        const steerOutcome = await Promise.race([
          send({
            clientUserMessageId: "steer-during-append-continuation",
            body: "Steer must wait for Append continuation lock",
            dispatchMode: "steer",
          }).then(
            () => ({ type: "resolved" as const }),
            (error: unknown) => ({
              type: "rejected" as const,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
          new Promise<{ type: "pending" }>((resolve) =>
            setTimeout(() => resolve({ type: "pending" }), 100),
          ),
        ]);
        expect(continuationRequestAborted).toBe(false);
        expect(steerOutcome).toEqual({
          type: "rejected",
          message: "Queued message operation is already in progress",
        });
        expect(
          setup.internals.persistedState.queuedMessages?.some(
            (record) =>
              record.clientUserMessageId === "steer-during-append-continuation",
          ),
        ).toBe(false);
        expect(
          setup.internals.persistedState.userMessageOutcomes?.some(
            (outcome) =>
              outcome.clientUserMessageId ===
              "steer-during-append-continuation",
          ),
        ).toBe(false);
      }
      expect(continuationRequestAborted).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(2);
      continuationStreamController!.enqueue(
        new TextEncoder().encode(
          responseFrame("response.output_text.delta", {
            delta: "natural continuation completed",
          }) +
            responseFrame("response.completed", {
              response: {
                id: "append-continuation-response",
                status: "completed",
              },
            }),
        ),
      );
      continuationStreamController!.close();
      await vi.waitFor(() => {
        expect(setup.internals.persistedState.userMessageOutcomes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              clientUserMessageId: "append-b",
              turnId: appendToTurnId,
            }),
            expect.objectContaining({
              clientUserMessageId: "ordinary-queue-after-append",
            }),
          ]),
        );
      });
      expect(fetch).toHaveBeenCalledTimes(3);
      const nextTurnBody = JSON.parse(
        String(fetch.mock.calls[2]?.[1]?.body),
      ) as { input: unknown };
      expect(JSON.stringify(nextTurnBody.input)).toContain(
        "user: ordinary Queue after Append",
      );
      expect(JSON.stringify(nextTurnBody.input)).not.toContain("append A");
      expect(JSON.stringify(nextTurnBody.input)).not.toContain("append B");
      const appendOutcomes =
        setup.internals.persistedState.userMessageOutcomes?.filter((outcome) =>
          ["append-a", "append-b"].includes(outcome.clientUserMessageId),
        ) ?? [];
      if (mode === "remove-before-claim") {
        expect(
          appendOutcomes.map((outcome) => outcome.clientUserMessageId),
        ).toEqual(["append-b"]);
        expect(JSON.stringify(continuationBody.input)).not.toContain(
          "append A",
        );
      } else {
        expect(
          appendOutcomes.map((outcome) => outcome.clientUserMessageId),
        ).toEqual(["append-a", "append-b"]);
        expect(
          continuationBody.input.filter(
            (item) => item.role === "user" && item.content === "user: append A",
          ),
        ).toHaveLength(1);
      }
      expect(
        continuationBody.input.filter(
          (item) => item.role === "user" && item.content === "user: append B",
        ),
      ).toHaveLength(1);
      expect(
        appendOutcomes.every((outcome) => outcome.turnId === appendToTurnId),
      ).toBe(true);
      const queueOutcome =
        setup.internals.persistedState.userMessageOutcomes?.find(
          (outcome) =>
            outcome.clientUserMessageId === "ordinary-queue-after-append",
        );
      expect(queueOutcome?.turnId).not.toBe(appendToTurnId);
      await vi.waitFor(() => {
        expect(targetAgent()?.appendableTurnId).toBeUndefined();
      });
    } finally {
      await setup.coordinator.shutdown();
    }
  },
);

test("Append without a natural continuation stays in FIFO until the next Protocol turn", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-append-fifo-fallback-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  let requestCount = 0;
  let firstStreamController:
    ReadableStreamDefaultController<Uint8Array> | undefined;
  const fetch = vi.fn<ProtocolFetch>().mockImplementation(async () => {
    requestCount += 1;
    if (requestCount === 1) {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            firstStreamController = controller;
            controller.enqueue(
              new TextEncoder().encode(
                responseFrame("response.output_text.delta", {
                  delta: "initial response",
                }),
              ),
            );
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return sse([
      responseFrame("response.output_text.delta", {
        delta: "queued follow-up",
      }),
      responseFrame("response.completed", {
        response: { id: "append-fallback-next-turn", status: "completed" },
      }),
    ]);
  });
  const setup = createProtocolCoordinator("owner", fetch);
  const targetAgent = () =>
    setup.coordinator
      .snapshot()
      .projects[0]?.agents.find((agent) => agent.id === setup.agent.id);

  try {
    const initial = setup.coordinator.sendMessage(setup.agent.id, {
      clientUserMessageId: "fallback-initial",
      body: "initial prompt",
      dispatchMode: "queue",
    });
    await vi.waitFor(() =>
      expect(targetAgent()?.appendableTurnId).toBeDefined(),
    );
    const appendToTurnId = targetAgent()?.appendableTurnId;
    const append = await setup.coordinator.sendMessage(setup.agent.id, {
      clientUserMessageId: "fallback-append",
      body: "append after completion",
      dispatchMode: "queue",
      appendToTurnId,
    });
    expect(append).toMatchObject({ outcome: "queued", queued: true });

    firstStreamController!.enqueue(
      new TextEncoder().encode(
        responseFrame("response.completed", {
          response: { id: "initial-no-tools", status: "completed" },
        }),
      ),
    );
    firstStreamController!.close();
    const initialResponse = await initial;
    await vi.waitFor(() => {
      expect(
        setup.internals.persistedState.userMessageOutcomes?.find(
          (outcome) => outcome.clientUserMessageId === "fallback-append",
        ),
      ).toBeDefined();
    });

    const firstBody = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as {
      input: unknown;
    };
    const secondBody = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)) as {
      input: unknown;
    };
    const appendOutcome =
      setup.internals.persistedState.userMessageOutcomes?.find(
        (outcome) => outcome.clientUserMessageId === "fallback-append",
      );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(firstBody.input)).not.toContain(
      "append after completion",
    );
    expect(
      JSON.stringify(secondBody.input).match(/user: append after completion/g),
    ).toHaveLength(1);
    expect(appendOutcome?.turnId).toBeDefined();
    expect(appendOutcome?.turnId).not.toBe(initialResponse.turnId);
  } finally {
    await setup.coordinator.shutdown();
  }
});

test.each(["owner", "worker"] as const)(
  "Protocol %s rejects an append request for an idle or mismatched turn",
  async (kind) => {
    dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-append-invalid-turn-"));
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const setup = createProtocolCoordinator(kind, vi.fn<ProtocolFetch>());
    const request = {
      clientUserMessageId: "stale-append",
      body: "must not be queued",
      dispatchMode: "queue" as const,
      appendToTurnId: "stale-turn",
    };
    try {
      if (kind === "owner") {
        await expect(
          setup.coordinator.sendMessage(setup.agent.id, request),
        ).rejects.toThrow("Target Protocol turn is not appendable");
      } else {
        await expect(
          setup.coordinator.sendWorkerMessage(setup.agent.id, request),
        ).rejects.toThrow("Target Protocol turn is not appendable");
      }
      expect(setup.internals.persistedState.queuedMessages).toBeUndefined();
    } finally {
      await setup.coordinator.shutdown();
    }
  },
);
