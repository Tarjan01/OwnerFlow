import { describe, expect, test } from "vitest";
import type {
  PersistedCompactionMarkerV1,
  CompactOwnerResponse,
} from "@ownerflow/shared";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import {
  CompactionController,
  type CompactionControllerHost,
} from "./compaction";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const finalizationCases = [
  {
    name: "shutdown",
    message: "Coordinator shutdown",
    ownerMode: "restore" as const,
  },
  {
    name: "transport failure",
    message: "Protocol error: transport lost",
    ownerMode: "error" as const,
  },
];

describe("CompactionController finalization", () => {
  test.each(finalizationCases)(
    "$name waits for successful marker persistence",
    async ({ message, ownerMode }) => {
      const persistenceStarted = createDeferred<void>();
      const persistenceFinished = createDeferred<void>();
      const markers: PersistedCompactionMarkerV1[] = [];
      const activities: string[] = [];
      const logs: CoordinatorLogRecord[] = [];
      let finishedOperations = 0;

      const host: CompactionControllerHost = {
        getOwnerSnapshot: () => ({
          projectId: "project-a",
          ownerId: "owner-a",
          kind: "owner",
          threadId: "thread-a",
          status: "Idle",
        }),
        getTimelineTarget: () => ({
          projectId: "project-a",
          conversationId: "conversation-a",
        }),
        hasPendingActionForOwner: () => false,
        setCompactionPending: () => {},
        dispatchOwnerMessages() {},
        assertProjectLifecycleAllowsMutation() {},
        assertOwnerMutationAvailable() {},
        beginProjectOperation: () => ({
          projectId: "project-a",
          promise: Promise.resolve(),
        }),
        finishProjectOperation: () => {
          finishedOperations += 1;
        },
        startOwnerCompaction: async () => {},
        findPersistedCompaction: () => undefined,
        listPersistedCompactionMarkers: () => markers,
        persistCompactionMarker: async (_projectId, marker) => {
          persistenceStarted.resolve();
          await persistenceFinished.promise;
          markers.push(marker);
        },
        restoreOwnerStatusAfterCompaction: () => true,
        setOwnerError: () => {},
        upsertCompactionActivity: (_projectId, _conversationId, marker) => {
          activities.push(marker.itemId);
        },
        createDeferredPromise: createDeferred,
        now: () => new Date("2026-10-22T00:00:00.000Z"),
        log: async (record) => {
          logs.push(record);
        },
      };
      const controller = new CompactionController(host);
      const result = controller.compactOwner("owner-a", {
        clientCompactionId: "compact-finalization-success",
      });
      const outcome: Promise<
        | { status: "fulfilled"; value: CompactOwnerResponse }
        | { status: "rejected"; reason: unknown }
      > = result.then(
        (value) => ({ status: "fulfilled", value }),
        (reason) => ({ status: "rejected", reason }),
      );

      controller.bindTurn("owner-a", "thread-a", "turn-a");
      await controller.observeItem(
        "owner-a",
        "thread-a",
        "turn-a",
        "item-a",
        true,
      );
      const completion = controller.observeTurn(
        "owner-a",
        "thread-a",
        "turn-a",
        "completed",
      );
      await persistenceStarted.promise;

      let cleanupSettled = false;
      const cleanup = controller
        .rejectAllPending(message, ownerMode)
        .then(() => {
          cleanupSettled = true;
        });
      await Promise.resolve();
      expect(cleanupSettled).toBe(false);
      expect(finishedOperations).toBe(0);

      persistenceFinished.resolve();
      await completion;
      await cleanup;
      expect(await outcome).toEqual({
        status: "fulfilled",
        value: {
          accepted: true,
          ownerId: "owner-a",
          threadId: "thread-a",
          clientCompactionId: "compact-finalization-success",
        },
      });
      expect(finishedOperations).toBe(1);
      expect(markers).toHaveLength(1);
      expect(activities).toEqual(["compaction-compact-finalization-success"]);
      expect(logs.map((record) => record.event)).toEqual([
        "owner.compaction.completed",
      ]);
    },
  );

  test.each(finalizationCases)(
    "$name waits for failed marker persistence and rejects once",
    async ({ message, ownerMode }) => {
      const persistenceStarted = createDeferred<void>();
      const persistenceFinished = createDeferred<void>();
      const markers: PersistedCompactionMarkerV1[] = [];
      const activities: string[] = [];
      const logs: CoordinatorLogRecord[] = [];
      let finishedOperations = 0;

      const host: CompactionControllerHost = {
        getOwnerSnapshot: () => ({
          projectId: "project-a",
          ownerId: "owner-a",
          kind: "owner",
          threadId: "thread-a",
          status: "Idle",
        }),
        getTimelineTarget: () => ({
          projectId: "project-a",
          conversationId: "conversation-a",
        }),
        hasPendingActionForOwner: () => false,
        setCompactionPending: () => {},
        dispatchOwnerMessages() {},
        assertProjectLifecycleAllowsMutation() {},
        assertOwnerMutationAvailable() {},
        beginProjectOperation: () => ({
          projectId: "project-a",
          promise: Promise.resolve(),
        }),
        finishProjectOperation: () => {
          finishedOperations += 1;
        },
        startOwnerCompaction: async () => {},
        findPersistedCompaction: () => undefined,
        listPersistedCompactionMarkers: () => markers,
        persistCompactionMarker: async () => {
          persistenceStarted.resolve();
          await persistenceFinished.promise;
          throw new Error("marker persistence failed");
        },
        restoreOwnerStatusAfterCompaction: () => true,
        setOwnerError: () => {},
        upsertCompactionActivity: (_projectId, _conversationId, marker) => {
          activities.push(marker.itemId);
        },
        createDeferredPromise: createDeferred,
        now: () => new Date("2026-10-22T00:00:00.000Z"),
        log: async (record) => {
          logs.push(record);
        },
      };
      const controller = new CompactionController(host);
      const result = controller.compactOwner("owner-a", {
        clientCompactionId: "compact-finalization-failure",
      });
      const outcome = result.then(
        () => ({ status: "fulfilled" as const }),
        (reason: Error) => ({ status: "rejected" as const, reason }),
      );

      controller.bindTurn("owner-a", "thread-a", "turn-a");
      await controller.observeItem(
        "owner-a",
        "thread-a",
        "turn-a",
        "item-a",
        true,
      );
      const completion = controller.observeTurn(
        "owner-a",
        "thread-a",
        "turn-a",
        "completed",
      );
      await persistenceStarted.promise;

      let cleanupSettled = false;
      const cleanup = controller
        .rejectAllPending(message, ownerMode)
        .then(() => {
          cleanupSettled = true;
        });
      await Promise.resolve();
      expect(cleanupSettled).toBe(false);
      expect(finishedOperations).toBe(0);

      persistenceFinished.resolve();
      await completion;
      await cleanup;
      await expect(outcome).resolves.toEqual({
        status: "rejected",
        reason: expect.objectContaining({
          message: "marker persistence failed",
        }),
      });
      expect(finishedOperations).toBe(1);
      expect(markers).toHaveLength(0);
      expect(activities).toHaveLength(0);
      expect(logs.map((record) => record.event)).toEqual([
        "owner.compaction.failed",
      ]);
    },
  );
});

function completionFixture(seed: PersistedCompactionMarkerV1[] = []) {
  const started = createDeferred<void>();
  const markers = structuredClone(seed);
  const host: CompactionControllerHost = {
    getOwnerSnapshot: () => ({
      projectId: "project-a",
      ownerId: "owner-a",
      kind: "owner",
      threadId: "thread-a",
      status: "Idle",
    }),
    getTimelineTarget: () => ({
      projectId: "project-a",
      conversationId: "conversation-a",
    }),
    hasPendingActionForOwner: () => false,
    setCompactionPending: () => {},
    dispatchOwnerMessages() {},
    assertProjectLifecycleAllowsMutation() {},
    assertOwnerMutationAvailable() {},
    beginProjectOperation: () => ({
      projectId: "project-a",
      promise: Promise.resolve(),
    }),
    finishProjectOperation() {},
    startOwnerCompaction: () => started.promise,
    findPersistedCompaction: (id) =>
      markers.find((marker) => marker.clientCompactionId === id),
    listPersistedCompactionMarkers: () => markers,
    persistCompactionMarker: async (_projectId, marker) => {
      const index = markers.findIndex(
        (entry) => entry.itemId === marker.itemId,
      );
      if (index < 0) markers.push(marker);
      else markers[index] = marker;
    },
    restoreOwnerStatusAfterCompaction: () => true,
    setOwnerError() {},
    upsertCompactionActivity() {},
    createDeferredPromise: createDeferred,
    now: () => new Date("2026-11-08T00:00:00.000Z"),
    log: async () => {},
  };
  return { started, markers, host, controller: new CompactionController(host) };
}

test.each([
  ["start", "item", "turn"],
  ["start", "turn", "item"],
  ["item", "start", "turn"],
  ["item", "turn", "start"],
  ["turn", "start", "item"],
  ["turn", "item", "start"],
])(
  "manual completion waits for all rendezvous signals: %s/%s/%s",
  async (...order) => {
    const setup = completionFixture();
    const pending = setup.controller.compactOwner("owner-a", {
      clientCompactionId: "manual",
    });
    setup.controller.bindTurn("owner-a", "thread-a", "turn-a");
    await setup.controller.observeItem(
      "owner-a",
      "thread-a",
      "turn-a",
      "item-a",
      false,
    );
    expect(setup.markers).toHaveLength(0);
    for (const [index, event] of order.entries()) {
      if (event === "start") {
        setup.started.resolve();
        await Promise.resolve();
      }
      if (event === "item")
        await setup.controller.observeItem(
          "owner-a",
          "thread-a",
          "turn-a",
          "item-a",
          true,
        );
      if (event === "turn")
        await setup.controller.observeTurn(
          "owner-a",
          "thread-a",
          "turn-a",
          "completed",
        );
      if (index < 2) expect(setup.markers).toHaveLength(0);
    }
    await pending;
    expect(setup.markers).toHaveLength(1);
    expect(setup.markers[0]).toMatchObject({
      completed: true,
      providerItemId: "item-a",
      clientCompactionId: "manual",
    });
    await setup.controller.observeItem(
      "owner-a",
      "thread-a",
      "turn-a",
      "item-a",
      true,
    );
    expect(setup.markers).toHaveLength(1);
  },
);

test.each(["failed", "interrupted", "rejected"])(
  "%s manual compaction does not record success",
  async (failure) => {
    const setup = completionFixture();
    const pending = setup.controller
      .compactOwner("owner-a", { clientCompactionId: "manual-failure" })
      .catch((error: Error) => error.message);
    setup.controller.bindTurn("owner-a", "thread-a", "turn-a");
    await setup.controller.observeItem(
      "owner-a",
      "thread-a",
      "turn-a",
      "item-a",
      false,
    );
    if (failure === "rejected") setup.started.reject(new Error("rejected"));
    else {
      setup.started.resolve();
      await setup.controller.observeTurn(
        "owner-a",
        "thread-a",
        "turn-a",
        failure,
      );
    }
    expect(await pending).toMatch(/failed|interrupted|rejected/);
    await setup.controller.observeItem(
      "owner-a",
      "thread-a",
      "turn-a",
      "item-a",
      true,
    );
    expect(setup.markers).toHaveLength(0);
  },
);

test("exact automatic identities never bind an unrelated historical marker", async () => {
  const setup = completionFixture();
  setup.markers.push({
    clientCompactionId: "historical",
    itemId: "historical-item",
    ownerId: "owner-a",
    threadId: "thread-a",
    createdAt: "2026-11-07T00:00:00.000Z",
  });
  await setup.controller.observeItem(
    "owner-a",
    "thread-a",
    "automatic-turn",
    "automatic-item",
    true,
  );
  expect(setup.markers).toHaveLength(2);
  expect(setup.markers[0].providerItemId).toBeUndefined();
  expect(setup.markers[1]).toMatchObject({
    clientCompactionId: "server:automatic-item",
    completed: true,
  });
});

test("old manual notifications cannot bind or complete a later compaction", async () => {
  const setup = completionFixture();
  setup.started.resolve();
  const first = setup.controller.compactOwner("owner-a", {
    clientCompactionId: "first",
  });
  setup.controller.bindTurn("owner-a", "thread-a", "turn-first");
  await setup.controller.observeItem(
    "owner-a",
    "thread-a",
    "turn-first",
    "item-first",
    true,
  );
  await setup.controller.observeTurn(
    "owner-a",
    "thread-a",
    "turn-first",
    "completed",
  );
  await first;
  const second = setup.controller.compactOwner("owner-a", {
    clientCompactionId: "second",
  });
  setup.controller.bindTurn("owner-a", "thread-a", "turn-first");
  await setup.controller.observeTurn(
    "owner-a",
    "thread-a",
    "turn-first",
    "completed",
  );
  await setup.controller.observeItem(
    "owner-a",
    "thread-a",
    "turn-first",
    "item-first",
    true,
  );
  setup.controller.bindTurn("owner-a", "thread-a", "turn-second");
  await setup.controller.observeItem(
    "owner-a",
    "thread-a",
    "turn-second",
    "item-second",
    true,
  );
  await setup.controller.observeTurn(
    "owner-a",
    "thread-a",
    "turn-second",
    "completed",
  );
  await second;
  expect(setup.markers).toHaveLength(2);
});

test.each(["automatic", "manual-after-restart"])(
  "a completed %s item cannot make its started hint authoritative",
  async (origin) => {
    const oldMarker: PersistedCompactionMarkerV1 = {
      clientCompactionId: "old-manual",
      itemId: "compaction-old-manual",
      providerItemId: "old-item",
      ownerId: "owner-a",
      threadId: "thread-a",
      createdAt: "2026-11-07T00:00:00.000Z",
      completed: true,
    };
    const setup = completionFixture(
      origin === "manual-after-restart" ? [oldMarker] : [],
    );
    if (origin === "automatic") {
      await setup.controller.observeItem(
        "owner-a",
        "thread-a",
        "old-turn",
        "old-item",
        true,
      );
    }
    const result = setup.controller.compactOwner("owner-a", {
      clientCompactionId: "new-manual",
    });
    const outcome = result.then(
      () => "completed",
      () => "rejected",
    );
    setup.started.resolve();
    setup.controller.bindTurn("owner-a", "thread-a", "old-turn");
    await setup.controller.observeItem(
      "owner-a",
      "thread-a",
      "old-turn",
      "old-item",
      true,
    );
    await setup.controller.observeTurn(
      "owner-a",
      "thread-a",
      "old-turn",
      "completed",
    );
    setup.controller.bindTurn("owner-a", "thread-a", "new-turn");
    await setup.controller.observeItem(
      "owner-a",
      "thread-a",
      "new-turn",
      "new-item",
      true,
    );
    expect(setup.controller.hasPendingForOwner("owner-a")).toBe(true);
    await setup.controller.observeTurn(
      "owner-a",
      "thread-a",
      "new-turn",
      "completed",
    );
    const stillPending = setup.controller.hasPendingForOwner("owner-a");
    await setup.controller.rejectAllPending("test cleanup", "restore");
    expect(await outcome).toBe("completed");
    expect(stillPending).toBe(false);
    expect(setup.markers).toHaveLength(2);
  },
);

test.each(["completed", "failed", "interrupted"])(
  "a provisional old %s terminal cannot determine the new item's outcome",
  async (oldStatus) => {
    const setup = completionFixture();
    const result = setup.controller.compactOwner("owner-a", {
      clientCompactionId: "new-manual",
    });
    const outcome = result.then(
      () => "completed",
      () => "rejected",
    );
    setup.started.resolve();
    setup.controller.bindTurn("owner-a", "thread-a", "old-turn");
    await setup.controller.observeTurn(
      "owner-a",
      "thread-a",
      "old-turn",
      oldStatus,
      "Old failure",
    );
    expect(setup.controller.hasPendingForOwner("owner-a")).toBe(true);
    await setup.controller.observeItem(
      "owner-a",
      "thread-a",
      "new-turn",
      "new-item",
      true,
    );
    expect(setup.controller.hasPendingForOwner("owner-a")).toBe(true);
    expect(setup.markers).toHaveLength(0);
    await setup.controller.observeTurn(
      "owner-a",
      "thread-a",
      "new-turn",
      "completed",
    );
    const stillPending = setup.controller.hasPendingForOwner("owner-a");
    await setup.controller.rejectAllPending("test cleanup", "restore");
    expect(await outcome).toBe("completed");
    expect(stillPending).toBe(false);
  },
);

test.each([
  ["start", "item", "turn"],
  ["start", "turn", "item"],
  ["item", "start", "turn"],
  ["item", "turn", "start"],
  ["turn", "start", "item"],
  ["turn", "item", "start"],
])(
  "unbound rendezvous retains exact terminal facts: %s/%s/%s",
  async (...order) => {
    const setup = completionFixture();
    const result = setup.controller.compactOwner("owner-a", {
      clientCompactionId: "unbound",
    });
    const outcome = result.then(
      () => "completed",
      () => "rejected",
    );
    setup.controller.bindTurn("owner-a", "thread-a", "stale-turn");
    await setup.controller.observeTurn(
      "owner-a",
      "thread-a",
      "stale-turn",
      "failed",
      "Stale failure",
    );
    for (const [index, event] of order.entries()) {
      if (event === "start") {
        setup.started.resolve();
        await Promise.resolve();
      }
      if (event === "item")
        await setup.controller.observeItem(
          "owner-a",
          "thread-a",
          "actual-turn",
          "actual-item",
          true,
        );
      if (event === "turn")
        await setup.controller.observeTurn(
          "owner-a",
          "thread-a",
          "actual-turn",
          "completed",
        );
      if (index < 2) expect(setup.markers).toHaveLength(0);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    const stillPending = setup.controller.hasPendingForOwner("owner-a");
    await setup.controller.rejectAllPending("test cleanup", "restore");
    expect(await outcome).toBe("completed");
    expect(stillPending).toBe(false);
    expect(setup.markers[0].providerItemId).toBe("actual-item");
  },
);

test.each(["failed", "interrupted"])(
  "early %s belongs only to the authoritative new item",
  async (status) => {
    const setup = completionFixture();
    setup.started.resolve();
    const result = setup.controller.compactOwner("owner-a", {
      clientCompactionId: "actual-failure",
    });
    const outcome = result.catch((error: Error) => error.message);
    setup.controller.bindTurn("owner-a", "thread-a", "stale-turn");
    await setup.controller.observeTurn(
      "owner-a",
      "thread-a",
      "stale-turn",
      "completed",
    );
    await setup.controller.observeTurn(
      "owner-a",
      "thread-a",
      "actual-turn",
      status,
      "Actual terminal error",
    );
    await setup.controller.observeItem(
      "owner-a",
      "thread-a",
      "actual-turn",
      "actual-item",
      true,
    );
    expect(await outcome).toBe("Actual terminal error");
    expect(setup.controller.hasPendingForOwner("owner-a")).toBe(false);
    expect(setup.markers).toHaveLength(0);
  },
);

test("a rejected old item cannot identify the next pending compaction", async () => {
  const setup = completionFixture();
  const rejected = setup.controller
    .compactOwner("owner-a", { clientCompactionId: "rejected-old" })
    .catch(() => undefined);
  await setup.controller.observeItem(
    "owner-a",
    "thread-a",
    "rejected-turn",
    "rejected-item",
    false,
  );
  setup.started.reject(new Error("Old request rejected"));
  await rejected;
  setup.host.startOwnerCompaction = async () => {};
  const result = setup.controller.compactOwner("owner-a", {
    clientCompactionId: "new-manual",
  });
  const outcome = result.then(
    () => "completed",
    () => "rejected",
  );
  setup.controller.bindTurn("owner-a", "thread-a", "rejected-turn");
  await setup.controller.observeItem(
    "owner-a",
    "thread-a",
    "rejected-turn",
    "rejected-item",
    true,
  );
  await setup.controller.observeTurn(
    "owner-a",
    "thread-a",
    "actual-turn",
    "completed",
  );
  await setup.controller.observeItem(
    "owner-a",
    "thread-a",
    "actual-turn",
    "actual-item",
    true,
  );
  const stillPending = setup.controller.hasPendingForOwner("owner-a");
  await setup.controller.rejectAllPending("test cleanup", "restore");
  expect(await outcome).toBe("completed");
  expect(stillPending).toBe(false);
  expect(setup.markers).toHaveLength(1);
  expect(setup.markers[0].clientCompactionId).toBe("new-manual");
});
