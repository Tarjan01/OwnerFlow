import type {
  PersistedStateV1,
  PersistedWorkerV1,
  PersistedQueuedMessageV1,
} from "@ownerflow/shared";
import { expect, test, vi } from "vitest";
import { Coordinator } from "../coordinator";
import { CoordinatorLogger } from "../diagnostics/logger";
import { initialMessageConflictState } from "./recoveryTestFixture";
import { projectUserMessageEcho } from "./projection";
import {
  detectInitialMessageRepairs,
  repairInitialMessageIdentities,
} from "./recovery";

test("repairs proven accepted initial collisions atomically while preserving provider evidence and projection", () => {
  const state = initialMessageConflictState();
  const original = structuredClone(state);
  const repairs = detectInitialMessageRepairs(state);
  expect(repairs).toHaveLength(1);
  const repaired = repairInitialMessageIdentities(state, repairs);
  expect(state).toEqual(original);
  expect(repaired.queuedMessages).toBeUndefined();
  expect(repaired.userMessageOutcomes?.[0]).toEqual(
    original.userMessageOutcomes?.[0],
  );
  const accepted = repaired.userMessageOutcomes?.[1];
  expect(accepted).toMatchObject({
    targetId: "worker-new",
    turnId: "current-turn",
    body: "Current input",
    latestAttemptId: "current-attempt",
  });
  expect(accepted?.clientUserMessageId).not.toBe(
    state.queuedMessages?.[0]?.clientUserMessageId,
  );
  expect(repaired.userMessageAttempts?.[0]).toMatchObject({
    wireRequestId: "current-attempt",
    inputText: original.userMessageAttempts?.[0]?.inputText,
    members: [{ clientUserMessageId: accepted?.clientUserMessageId }],
  });
  expect(detectInitialMessageRepairs(repaired)).toEqual([]);
  const projected = projectUserMessageEcho({
    item: {
      kind: "message",
      id: "provider-item",
      authorKind: "user",
      authorLabel: "User",
      deliveryStatus: "sent",
      body: original.userMessageAttempts![0]!.inputText,
      createdAt: "2026-11-12T00:00:00.000Z",
      clientUserMessageId: "current-attempt",
    },
    attempts: repaired.userMessageAttempts!,
    outcomes: repaired.userMessageOutcomes!,
    queuedMessages: [],
    timelineItems: [],
  });
  expect(projected).toMatchObject([
    {
      id: accepted?.clientUserMessageId,
      body: "Current input",
      deliveryStatus: "sent",
    },
  ]);
  expect(repaired.userMessageAttempts?.[0]?.inputText).not.toContain(
    accepted!.clientUserMessageId,
  );
});

test.each([
  [
    "missing acceptance",
    (state: PersistedStateV1) => {
      delete state.queuedMessages![0]!.acceptedTurnId;
    },
  ],
  [
    "unknown outcome",
    (state: PersistedStateV1) => {
      state.queuedMessages![0]!.outcomeUnknown = true;
    },
  ],
  [
    "missing attempt",
    (state: PersistedStateV1) => {
      state.userMessageAttempts = [];
    },
  ],
  [
    "different attempt body",
    (state: PersistedStateV1) => {
      state.userMessageAttempts![0]!.members[0]!.body = "Different";
    },
  ],
  [
    "different attempt target",
    (state: PersistedStateV1) => {
      state.userMessageAttempts![0]!.targetId = "other";
    },
  ],
  [
    "different thread",
    (state: PersistedStateV1) => {
      state.userMessageAttempts![0]!.threadId = "other-thread";
    },
  ],
  [
    "duplicate attempt",
    (state: PersistedStateV1) => {
      state.userMessageAttempts!.push({ ...state.userMessageAttempts![0]! });
    },
  ],
  [
    "new identity retained by another attempt",
    (state: PersistedStateV1) => {
      state.userMessageAttempts!.push({
        ...state.userMessageAttempts![0]!,
        wireRequestId: "another-attempt",
        members: [
          {
            ...state.userMessageAttempts![0]!.members[0]!,
            clientUserMessageId:
              "mcp:create_worker:owner-a:recovered:worker-new:message",
          },
        ],
      });
    },
  ],
  [
    "ambiguous batch",
    (state: PersistedStateV1) => {
      state.userMessageAttempts![0]!.members.push({
        ...state.userMessageAttempts![0]!.members[0]!,
      });
    },
  ],
  [
    "ordinary message",
    (state: PersistedStateV1) => {
      state.projects[0]!.workers![0]!.clientCreateWorkerId = "browser-create";
    },
  ],
  [
    "same target conflict",
    (state: PersistedStateV1) => {
      state.userMessageOutcomes![0]!.targetId = "worker-new";
    },
  ],
  [
    "duplicate queue identity",
    (state: PersistedStateV1) => {
      state.queuedMessages!.push({ ...state.queuedMessages![0]! });
    },
  ],
  [
    "new identity already used",
    (state: PersistedStateV1) => {
      state.userMessageOutcomes!.push({
        ...state.userMessageOutcomes![0]!,
        clientUserMessageId:
          "mcp:create_worker:owner-a:recovered:worker-new:message",
      });
    },
  ],
] as const)("does not offer repair for %s", (_name, mutate) => {
  const state = initialMessageConflictState();
  mutate(state);
  expect(detectInitialMessageRepairs(state)).toEqual([]);
});

test("does not offer a partial repair when another collision has insufficient evidence", () => {
  const state = initialMessageConflictState();
  state.queuedMessages!.push({
    ...state.queuedMessages![0]!,
    clientUserMessageId: "unsupported-message",
    targetId: "another-worker",
  });
  state.userMessageOutcomes!.push({
    ...state.userMessageOutcomes![0]!,
    clientUserMessageId: "unsupported-message",
  });
  expect(detectInitialMessageRepairs(state)).toEqual([]);
});

test("creation persistence rejects a message ID retained by a historical outcome before storing Worker or queue", async () => {
  const state = initialMessageConflictState();
  const worker = state.projects[0]!.workers![0]!;
  const record = state.queuedMessages![0]!;
  state.projects[0]!.workers = [];
  state.queuedMessages = [];
  const writer = vi.fn(async () => {});
  const runtime = new Coordinator({
    persistedStateWriter: writer,
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
  });
  const internals = runtime as unknown as {
    persistedState: PersistedStateV1;
    createWorkerControllerHost(): {
      persistCreatedWorker(
        projectId: string,
        worker: PersistedWorkerV1,
        record: PersistedQueuedMessageV1,
      ): Promise<void>;
    };
  };
  internals.persistedState = state;
  await expect(
    internals
      .createWorkerControllerHost()
      .persistCreatedWorker("project-a", worker, record),
  ).rejects.toThrow("clientUserMessageId conflicts");
  expect(writer).not.toHaveBeenCalled();
  expect(internals.persistedState.projects[0]!.workers).toEqual([]);
  expect(internals.persistedState.queuedMessages).toEqual([]);
});
