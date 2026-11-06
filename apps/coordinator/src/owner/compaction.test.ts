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
          threadId: "thread-a",
          status: "Idle",
        }),
        getTimelineTarget: () => ({
          projectId: "project-a",
          conversationId: "conversation-a",
        }),
        hasPendingActionForOwner: () => false,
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
          threadId: "thread-a",
          status: "Idle",
        }),
        getTimelineTarget: () => ({
          projectId: "project-a",
          conversationId: "conversation-a",
        }),
        hasPendingActionForOwner: () => false,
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
