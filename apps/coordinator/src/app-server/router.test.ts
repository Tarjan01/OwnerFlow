import { describe, expect, test } from "vitest";
import type {
  AppServerOwnerContext,
  AppServerRouterHost,
  AutomaticCompactionIdentity,
  AutomaticCompactionTerminalIdentity,
} from "./router";
import { AppServerRouter } from "./router";
import type { Conversation, TemporarySession } from "@ownerflow/shared";

function conversation(id: string): Conversation {
  return {
    id,
    kind: "owner",
    title: id,
    origin: "live",
    messages: [],
  };
}

function ownerContext(
  ownerId: string,
  ownerKind: "owner" | "worker",
  threadId: string,
): AppServerOwnerContext {
  return {
    projectId: "project",
    ownerId,
    ownerKind,
    ownerName: ownerId,
    conversationId: ownerId + "-conversation",
    threadId,
    status: "Idle",
  };
}

function usage(inputTokens: number, modelContextWindow: number | null) {
  return {
    total: {
      totalTokens: inputTokens + 2,
      inputTokens,
      cachedInputTokens: 1,
      cacheWriteInputTokens: 0,
      outputTokens: 2,
      reasoningOutputTokens: 0,
    },
    last: {
      totalTokens: inputTokens + 2,
      inputTokens,
      cachedInputTokens: 1,
      cacheWriteInputTokens: 0,
      outputTokens: 2,
      reasoningOutputTokens: 0,
    },
    modelContextWindow,
  };
}

function temporaryContext(threadId: string) {
  const session: TemporarySession = {
    id: "temporary-session",
    title: "Temporary",
    threadId,
    scratchPath: "/tmp/temporary-session",
    presetKind: "owner",
    presetId: "owner",
    model: "model",
    permissions: { network: false, localRead: true, localWrite: false },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    open: true,
    status: "Idle",
    conversation: {
      ...conversation("temporary-conversation"),
      kind: "temporary",
    },
  };
  return { session, conversation: session.conversation };
}

async function flushNotification(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function createRouterFixture() {
  const owners = [
    ownerContext("owner", "owner", "owner-thread"),
    ownerContext("worker", "worker", "worker-thread"),
  ];
  const temporary = temporaryContext("temporary-thread");
  let ownerSample: unknown;
  let workerSample: unknown;
  let temporarySample: unknown;
  const appendedOwnerText: unknown[][] = [];
  const appendedTemporaryText: unknown[][] = [];
  const temporaryItems: unknown[][] = [];
  const invalidated: string[] = [];
  const automaticStarts: AutomaticCompactionIdentity[] = [];
  const automaticCompletions: AutomaticCompactionIdentity[] = [];
  const automaticTerminalCompletions: AutomaticCompactionTerminalIdentity[] =
    [];
  const workgroupSettlements: unknown[][] = [];
  const workgroupSettlementOrder: string[] = [];
  const host = {
    isAcceptingAppServerEvents: () => true,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    findOwnerContextByThreadId: (threadId: string) =>
      owners.find((context) => context.threadId === threadId),
    findTemporaryContextByThreadId: (threadId: string) =>
      threadId === temporary.session.threadId ? temporary : undefined,
    findTemporaryContextFromParams: (params: Record<string, unknown>) => {
      const threadId = params.threadId;
      return threadId === temporary.session.threadId ? temporary : undefined;
    },
    tokenUsage: {
      recordOwner: (context: AppServerOwnerContext, sample: unknown) => {
        if (context.ownerId === "owner") ownerSample = sample;
        if (context.ownerId === "worker") workerSample = sample;
      },
      recordTemporary: (_context: unknown, sample: unknown) => {
        temporarySample = sample;
      },
      invalidateOwner: (context: AppServerOwnerContext, turnId: string) => {
        invalidated.push(context.threadId + ":" + turnId);
        if (context.ownerId === "owner" && ownerSample) {
          ownerSample = { ...(ownerSample as object), freshness: "stale" };
        }
      },
      invalidateTemporary: (_context: unknown, turnId: string) => {
        invalidated.push("temporary-thread:" + turnId);
        if (temporarySample) {
          temporarySample = {
            ...(temporarySample as object),
            freshness: "stale",
          };
        }
      },
    },
    pendingCompactionThreadIdForTurn: () => undefined,
    pendingCompactionThreadIdForItem: () => undefined,
    actions: {
      recordOwnerAction: () => undefined,
      resolveOwnerAction: () => undefined,
      recordTemporaryAction: () => undefined,
      resolveTemporaryAction: () => undefined,
    },
    owner: {
      applyThreadSnapshot: () => undefined,
      applyTurnSnapshot: () => undefined,
      updateStatus: () => undefined,
      getTerminalError: () => undefined,
      setTerminalError: () => undefined,
      clearTerminalError: () => undefined,
      setError: () => undefined,
      upsertItem: () => undefined,
      appendItemText: (...args: unknown[]) => {
        appendedOwnerText.push(args);
      },
      updateFileChange: () => undefined,
      refreshGitStatus: async () => undefined,
      resolveTurnWaiter: () => undefined,
    },
    worker: {
      applyThreadSnapshot: () => undefined,
      applyTurnSnapshot: () => undefined,
      handleTurnCompleted: async () => undefined,
      clearErrorOnNewTurnContent: () => undefined,
      enqueueTurnOperation: async (
        _workerId: string,
        operation: () => Promise<void>,
      ) => operation(),
      handleAppServerFailure: () => undefined,
    },
    temporary: {
      applyThreadSnapshot: () => undefined,
      applyTurnSnapshot: () => undefined,
      completeTurn: async () => undefined,
      applyThreadStatusChanged: () => undefined,
      upsertItem: (...args: unknown[]) => temporaryItems.push(args),
      appendItemText: (...args: unknown[]) => {
        appendedTemporaryText.push(args);
      },
      updateFileChange: () => undefined,
      recordNotice: async () => undefined,
      failActiveSessions: () => undefined,
    },
    compaction: {
      bindTurn: () => undefined,
      isPendingOperationTurn: () => false,
      observeTurn: async () => undefined,
      observeItem: async () => false,
      resolveProviderMarker: async () => undefined,
      rejectAllPending: async () => undefined,
    },
    automaticCompaction: {
      begin: (identity: AutomaticCompactionIdentity) =>
        automaticStarts.push(identity),
      complete: (identity: AutomaticCompactionIdentity) =>
        automaticCompletions.push(identity),
      completeTurn: (identity: AutomaticCompactionTerminalIdentity) =>
        automaticTerminalCompletions.push(identity),
    },
    queue: {
      finalizeAcceptedAgentMessages: async () => undefined,
      pauseAgentTarget: () => undefined,
      dispatchProjectMessages: async () => undefined,
    },
    settleWorkgroupTurn: (...args: unknown[]) => {
      workgroupSettlements.push(args);
      workgroupSettlementOrder.push("settled");
    },
    beginProjectOperation: () => ({}),
    finishProjectOperation: () => undefined,
    rejectPendingProjectCloses: () => undefined,
    rejectPendingOwnerTurns: () => undefined,
  } as unknown as AppServerRouterHost;
  const router = new AppServerRouter(host);
  return {
    router,
    handlers: router.createHandlers(),
    host,
    values: {
      get ownerSample() {
        return ownerSample;
      },
      get workerSample() {
        return workerSample;
      },
      get temporarySample() {
        return temporarySample;
      },
      invalidated,
      appendedOwnerText,
      appendedTemporaryText,
      temporaryItems,
      automaticStarts,
      automaticCompletions,
      automaticTerminalCompletions,
      workgroupSettlements,
      workgroupSettlementOrder,
      owners,
    },
  };
}

describe("AppServerRouter token usage notifications", () => {
  test("keeps raw samples isolated and ignores unknown or compaction turns", async () => {
    const fixture = createRouterFixture();
    const notify = fixture.handlers.onNotification;
    notify({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "owner-thread",
        turnId: "owner-turn",
        tokenUsage: usage(10, null),
      },
    });
    notify({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "worker-thread",
        turnId: "worker-turn",
        tokenUsage: usage(20, 100),
      },
    });
    notify({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "temporary-thread",
        turnId: "temporary-turn",
        tokenUsage: usage(30, 200),
      },
    });
    notify({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "unknown-thread",
        turnId: "unknown-turn",
        tokenUsage: usage(99, 100),
      },
    });
    await flushNotification();

    expect(fixture.values.ownerSample).toMatchObject({
      threadId: "owner-thread",
      turnId: "owner-turn",
      tokenUsage: { modelContextWindow: null },
      freshness: "fresh",
    });
    expect(fixture.values.workerSample).toMatchObject({
      threadId: "worker-thread",
      tokenUsage: { last: { inputTokens: 20 } },
    });
    expect(fixture.values.temporarySample).toMatchObject({
      threadId: "temporary-thread",
      tokenUsage: { last: { inputTokens: 30 } },
    });

    notify({
      method: "item/completed",
      params: {
        threadId: "owner-thread",
        turnId: "compact-turn",
        item: { id: "compaction-item", type: "contextCompaction" },
      },
    });
    await flushNotification();
    expect(fixture.values.invalidated).toContain("owner-thread:compact-turn");
    expect(fixture.values.ownerSample).toMatchObject({ freshness: "stale" });

    notify({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "owner-thread",
        turnId: "owner-turn",
        tokenUsage: usage(40, 100),
      },
    });
    await flushNotification();
    expect(fixture.values.ownerSample).toMatchObject({
      turnId: "owner-turn",
      freshness: "stale",
    });

    notify({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "owner-thread",
        turnId: "compact-turn",
        tokenUsage: usage(45, 100),
      },
    });
    await flushNotification();
    expect(fixture.values.ownerSample).toMatchObject({
      turnId: "owner-turn",
      freshness: "stale",
    });

    notify({
      method: "turn/started",
      params: {
        threadId: "owner-thread",
        turn: { id: "ordinary-turn", items: [] },
      },
    });
    await flushNotification();
    notify({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "owner-thread",
        turnId: "ordinary-turn",
        tokenUsage: usage(50, 100),
      },
    });
    await flushNotification();
    expect(fixture.values.ownerSample).toMatchObject({
      turnId: "ordinary-turn",
      freshness: "fresh",
    });

    notify({
      method: "item/completed",
      params: {
        threadId: "owner-thread",
        turnId: "old-compaction-turn",
        item: { id: "replayed-compaction", type: "contextCompaction" },
      },
    });
    await flushNotification();
    expect(fixture.values.invalidated).toEqual(["owner-thread:compact-turn"]);
    expect(fixture.values.ownerSample).toMatchObject({
      turnId: "ordinary-turn",
      freshness: "fresh",
    });

    notify({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "owner-thread",
        turnId: "owner-turn",
        tokenUsage: usage(60, 100),
      },
    });
    await flushNotification();
    expect(fixture.values.ownerSample).toMatchObject({
      turnId: "ordinary-turn",
      freshness: "fresh",
    });
  });

  test("invalidates a temporary compaction item before returning", async () => {
    const fixture = createRouterFixture();
    fixture.handlers.onNotification({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "temporary-thread",
        turnId: "temporary-turn",
        tokenUsage: usage(30, 200),
      },
    });
    await flushNotification();
    fixture.handlers.onNotification({
      method: "item/started",
      params: {
        threadId: "temporary-thread",
        turnId: "temporary-compaction-turn",
        item: { id: "temporary-compaction", type: "contextCompaction" },
      },
    });
    await flushNotification();
    expect(fixture.values.invalidated).toContain(
      "temporary-thread:temporary-compaction-turn",
    );
    expect(fixture.values.temporarySample).toMatchObject({
      freshness: "stale",
    });
  });

  test("invalidates a compaction item carried by a turn snapshot", async () => {
    const fixture = createRouterFixture();
    fixture.handlers.onNotification({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "owner-thread",
        turnId: "ordinary-turn",
        tokenUsage: usage(10, 100),
      },
    });
    await flushNotification();
    fixture.handlers.onNotification({
      method: "turn/started",
      params: {
        threadId: "owner-thread",
        turn: {
          id: "snapshot-compaction-turn",
          items: [{ id: "snapshot-compaction", type: "contextCompaction" }],
        },
      },
    });
    await flushNotification();
    expect(fixture.values.invalidated).toContain(
      "owner-thread:snapshot-compaction-turn",
    );
    expect(fixture.values.ownerSample).toMatchObject({ freshness: "stale" });
  });

  test("routes active automatic compaction lifecycle by exact target and turn", async () => {
    const fixture = createRouterFixture();
    const notify = fixture.handlers.onNotification;

    notify({
      method: "turn/started",
      params: {
        threadId: "owner-thread",
        turn: {
          id: "owner-compaction-turn",
          status: "inProgress",
          items: [{ id: "owner-compaction-item", type: "contextCompaction" }],
        },
      },
    });
    notify({
      method: "turn/started",
      params: {
        threadId: "worker-thread",
        turn: {
          id: "worker-compaction-turn",
          status: "inProgress",
          items: [{ id: "worker-compaction-item", type: "contextCompaction" }],
        },
      },
    });
    notify({
      method: "turn/started",
      params: {
        threadId: "temporary-thread",
        turn: {
          id: "temporary-compaction-turn",
          status: "inProgress",
          items: [
            { id: "temporary-compaction-item", type: "contextCompaction" },
          ],
        },
      },
    });
    await flushNotification();

    expect(fixture.values.automaticStarts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: { kind: "agent", projectId: "project", agentId: "owner" },
          threadId: "owner-thread",
          turnId: "owner-compaction-turn",
          itemId: "owner-compaction-item",
        }),
        expect.objectContaining({
          target: { kind: "agent", projectId: "project", agentId: "worker" },
          threadId: "worker-thread",
          turnId: "worker-compaction-turn",
          itemId: "worker-compaction-item",
        }),
        expect.objectContaining({
          target: { kind: "temporary-session", sessionId: "temporary-session" },
          threadId: "temporary-thread",
          turnId: "temporary-compaction-turn",
          itemId: "temporary-compaction-item",
        }),
      ]),
    );

    notify({
      method: "item/completed",
      params: {
        threadId: "owner-thread",
        turnId: "owner-compaction-turn",
        item: { id: "owner-compaction-item", type: "contextCompaction" },
      },
    });
    notify({
      method: "turn/completed",
      params: {
        threadId: "worker-thread",
        turn: {
          id: "worker-compaction-turn",
          status: "failed",
          items: [{ id: "worker-compaction-item", type: "contextCompaction" }],
        },
      },
    });
    notify({
      method: "turn/completed",
      params: {
        threadId: "temporary-thread",
        turn: {
          id: "temporary-compaction-turn",
          status: "completed",
          items: [
            { id: "temporary-compaction-item", type: "contextCompaction" },
          ],
        },
      },
    });
    await flushNotification();

    expect(fixture.values.automaticCompletions).toEqual([
      expect.objectContaining({
        target: { kind: "agent", projectId: "project", agentId: "owner" },
        threadId: "owner-thread",
        turnId: "owner-compaction-turn",
        itemId: "owner-compaction-item",
      }),
    ]);
    expect(fixture.values.automaticTerminalCompletions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: { kind: "agent", projectId: "project", agentId: "worker" },
          threadId: "worker-thread",
          turnId: "worker-compaction-turn",
        }),
        expect.objectContaining({
          target: { kind: "temporary-session", sessionId: "temporary-session" },
          threadId: "temporary-thread",
          turnId: "temporary-compaction-turn",
        }),
      ]),
    );

    notify({
      method: "turn/completed",
      params: {
        threadId: "owner-thread",
        turn: {
          id: "replayed-owner-turn",
          status: "completed",
          items: [{ id: "replayed-owner-item", type: "contextCompaction" }],
        },
      },
    });
    await flushNotification();
    expect(fixture.values.automaticStarts).toHaveLength(3);
  });

  test("serializes exact Owner token usage behind the lifecycle lane", async () => {
    const fixture = createRouterFixture();
    const notify = fixture.handlers.onNotification;
    notify({
      method: "item/completed",
      params: {
        threadId: "owner-thread",
        turnId: "compact-turn",
        item: { id: "compact-item", type: "contextCompaction" },
      },
    });
    await flushNotification();
    expect(fixture.values.invalidated).toContain("owner-thread:compact-turn");

    let releaseLane!: () => void;
    const laneBlocker = new Promise<void>((resolve) => {
      releaseLane = resolve;
    });
    fixture.router.afterOwnerThreadLifecycle("owner-thread", () => laneBlocker);
    notify({
      method: "turn/started",
      params: {
        threadId: "owner-thread",
        turn: { id: "ordinary-turn", status: "inProgress", items: [] },
      },
    });
    notify({
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "owner-thread",
        turnId: "ordinary-turn",
        tokenUsage: usage(50, 100),
      },
    });
    await flushNotification();
    expect(fixture.values.ownerSample).toBeUndefined();

    releaseLane();
    await flushNotification();
    expect(fixture.values.ownerSample).toMatchObject({
      turnId: "ordinary-turn",
      freshness: "fresh",
    });
  });
});

test("routes only incoming agent-message text deltas to their conversation", async () => {
  const fixture = createRouterFixture();
  const notify = fixture.handlers.onNotification;

  notify({
    method: "item/agentMessage/delta",
    params: {
      threadId: "owner-thread",
      turnId: "owner-turn",
      itemId: "owner-message",
      delta: "one chunk",
    },
  });
  notify({
    method: "item/agentMessage/delta",
    params: {
      threadId: "temporary-thread",
      itemId: "temporary-message",
      delta: "another chunk",
    },
  });
  await flushNotification();

  expect(fixture.values.appendedOwnerText).toEqual([
    [
      "project",
      "owner-conversation",
      "owner-message",
      "one chunk",
      "owner-turn",
    ],
  ]);
  expect(fixture.values.appendedTemporaryText).toEqual([
    ["temporary-session", "temporary-message", "another chunk"],
  ]);
});

test("associates a live Temporary async choice with its provider turn", async () => {
  const fixture = createRouterFixture();

  fixture.handlers.onNotification({
    method: "item/completed",
    params: {
      threadId: "temporary-thread",
      turnId: "temporary-turn",
      item: {
        type: "agentMessage",
        id: "question-item",
        text: "Choose a route",
        delivery: "async",
        questions: [{ title: "Which route?", options: ["A", "B"] }],
      },
    },
  });
  await flushNotification();

  expect(fixture.values.temporaryItems).toMatchObject([
    [
      "temporary-session",
      {
        kind: "message",
        turnId: "temporary-turn",
        asyncQuestions: [
          { id: '["request_user_input_async","question-item",0]' },
        ],
      },
    ],
  ]);
});

test("settles a Worker turn only after its report and Owner queue dispatch finish", async () => {
  const fixture = createRouterFixture();
  const worker = fixture.values.owners.find(
    (owner) => owner.ownerKind === "worker",
  );
  if (!worker) throw new Error("Worker fixture is missing");
  worker.activeTurnId = "worker-turn";
  worker.parentOwnerId = "owner";
  const order: string[] = [];
  let releaseDispatch!: () => void;
  const dispatchGate = new Promise<void>((resolve) => {
    releaseDispatch = resolve;
  });
  fixture.host.worker.handleTurnCompleted = async () => {
    order.push("report-enqueued");
  };
  fixture.host.queue.finalizeAcceptedAgentMessages = async () => {
    order.push("queue-finalized");
  };
  fixture.host.queue.dispatchProjectMessages = async () => {
    order.push("dispatch-started");
    await dispatchGate;
    order.push("dispatch-finished");
  };
  fixture.host.settleWorkgroupTurn = (...args) => {
    order.push("settled");
    fixture.values.workgroupSettlements.push(args);
  };

  fixture.handlers.onNotification({
    method: "turn/completed",
    params: {
      threadId: "worker-thread",
      turn: { id: "worker-turn", status: "completed", items: [] },
    },
  });
  await flushNotification();

  expect(order).toEqual([
    "report-enqueued",
    "queue-finalized",
    "dispatch-started",
  ]);
  expect(fixture.values.workgroupSettlements).toEqual([]);

  releaseDispatch();
  await flushNotification();

  expect(order).toEqual([
    "report-enqueued",
    "queue-finalized",
    "dispatch-started",
    "dispatch-finished",
    "settled",
  ]);
  expect(fixture.values.workgroupSettlements).toEqual([
    ["project", "owner", "worker", "worker-turn"],
  ]);
});

test("settles failed Owner turns only after queue finalization and dispatch", async () => {
  const fixture = createRouterFixture();
  const owner = fixture.values.owners.find(
    (entry) => entry.ownerKind === "owner",
  );
  if (!owner) throw new Error("Owner fixture is missing");
  owner.activeTurnId = "owner-turn";
  const order: string[] = [];
  let releaseDispatch!: () => void;
  const dispatchGate = new Promise<void>((resolve) => {
    releaseDispatch = resolve;
  });
  fixture.host.owner.applyTurnSnapshot = () => order.push("owner-terminal");
  fixture.host.owner.setError = () => order.push("owner-error");
  fixture.host.queue.finalizeAcceptedAgentMessages = async () => {
    order.push("queue-finalized");
  };
  fixture.host.owner.refreshGitStatus = async () => {
    order.push("git-refreshed");
  };
  fixture.host.queue.dispatchProjectMessages = async () => {
    order.push("dispatch-started");
    await dispatchGate;
    order.push("dispatch-finished");
  };
  fixture.host.settleWorkgroupTurn = (...args) => {
    order.push("settled");
    fixture.values.workgroupSettlements.push(args);
  };

  fixture.handlers.onNotification({
    method: "turn/completed",
    params: {
      threadId: "owner-thread",
      turn: { id: "owner-turn", status: "failed", items: [] },
    },
  });
  await flushNotification();

  expect(order).toEqual([
    "owner-terminal",
    "owner-error",
    "queue-finalized",
    "git-refreshed",
    "dispatch-started",
  ]);
  expect(fixture.values.workgroupSettlements).toEqual([]);

  releaseDispatch();
  await flushNotification();

  expect(order).toEqual([
    "owner-terminal",
    "owner-error",
    "queue-finalized",
    "git-refreshed",
    "dispatch-started",
    "dispatch-finished",
    "settled",
  ]);
  expect(fixture.values.workgroupSettlements).toEqual([
    ["project", "owner", "owner", "owner-turn"],
  ]);
});
