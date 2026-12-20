import { describe, expect, test, vi } from "vitest";
import type {
  MessageImageAttachmentReference,
  PersistedQueuedMessageV1,
  PersistedUserMessageAttemptV1,
  PersistedUserMessageOutcomeV1,
  SendMessageResponse,
} from "@ownerflow/shared";
import {
  MessageDispatchController,
  splitQueuedMessageBatchMembers,
  type MessageDispatchControllerHost,
} from "./dispatch";
import { renderMessageInput } from "./render";
import { samePersistedMessageIdentity } from "./identity";

const imageReference: MessageImageAttachmentReference = {
  id: "image-1",
  placeholder: "[Image #1]",
  start: 0,
  end: 10,
};

function queuedRecord(id: string): PersistedQueuedMessageV1 {
  return {
    version: 1,
    clientUserMessageId: id,
    targetKind: "agent",
    targetId: "owner",
    projectId: "project",
    conversationId: "conversation",
    threadId: "thread",
    body: id,
    dispatchMode: "queue",
    requestedDispatchMode: "queue",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

test("dispatch batching keeps structured user inputs singleton between FIFO runs", () => {
  const tagged = {
    ...queuedRecord("answer-1"),
    inputKind: "codex-async-question-reply" as const,
  };
  const taggedAfter = {
    ...queuedRecord("answer-2"),
    inputKind: "codex-async-question-reply" as const,
  };
  expect(
    splitQueuedMessageBatchMembers([
      queuedRecord("before-1"),
      queuedRecord("before-2"),
      tagged,
      queuedRecord("after-1"),
      taggedAfter,
    ]).map((batch) => batch.map((record) => record.clientUserMessageId)),
  ).toEqual([
    ["before-1", "before-2"],
    ["answer-1"],
    ["after-1"],
    ["answer-2"],
  ]);
});

test("dispatch batching keeps image messages singleton between FIFO runs", () => {
  expect(
    splitQueuedMessageBatchMembers([
      queuedRecord("before"),
      { ...queuedRecord("image"), inlineImages: [imageReference] },
      queuedRecord("after"),
    ]).map((batch) => batch.map((record) => record.clientUserMessageId)),
  ).toEqual([["before"], ["image"], ["after"]]);
});

test("persisted message identity includes image references", () => {
  const message = {
    targetKind: "agent" as const,
    targetId: "owner",
    projectId: "project",
    body: imageReference.placeholder,
    inlineImages: [imageReference],
    dispatchMode: "queue" as const,
  };
  expect(
    samePersistedMessageIdentity(message, {
      ...message,
      inlineImages: [{ ...imageReference }],
    }),
  ).toBe(true);
  expect(
    samePersistedMessageIdentity(message, {
      ...message,
      inlineImages: [{ ...imageReference, id: "different-image" }],
    }),
  ).toBe(false);
});

test("retry restores structured input kind and image refs from the prepared attempt", async () => {
  const envelope =
    '<send_user_message_question_reply>[{"questionItemId":"q","question":"Where?","answer":"Use main"}]</send_user_message_question_reply> [Image #1]';
  const inlineImages = [
    {
      ...imageReference,
      start: envelope.indexOf(imageReference.placeholder),
      end:
        envelope.indexOf(imageReference.placeholder) +
        imageReference.placeholder.length,
    },
  ];
  const record: PersistedQueuedMessageV1 = {
    ...queuedRecord("answer"),
    body: envelope,
    latestAttemptId: "previous-attempt",
    requiresRetry: true,
    error: "previous attempt failed",
  };
  const previousAttempt: PersistedUserMessageAttemptV1 = {
    version: 1,
    wireRequestId: "previous-attempt",
    targetKind: "agent",
    targetId: "owner",
    projectId: "project",
    conversationId: "conversation",
    threadId: "thread",
    inputText: envelope,
    members: [
      {
        clientUserMessageId: record.clientUserMessageId,
        body: envelope,
        inlineImages,
        inputKind: "codex-async-question-reply",
        dispatchMode: "queue",
        requestedDispatchMode: "queue",
        createdAt: record.createdAt,
      },
    ],
    createdAt: record.createdAt,
  };
  const target = {
    kind: "agent" as const,
    projectId: "project",
    agentId: "owner",
  };
  const attempts = new Map([[previousAttempt.wireRequestId, previousAttempt]]);
  const acceptedOutcomes = new Map<string, unknown>();
  const dispatchedInputs: string[] = [];
  const dispatchedMembers: string[][] = [];
  const dispatchedImages: Array<MessageImageAttachmentReference[] | undefined> =
    [];
  const preparedAttempts: PersistedUserMessageAttemptV1[] = [];
  let clock = new Date(record.createdAt);
  const host = {
    assertAcceptingRequests: vi.fn(),
    assertAppServerAvailable: vi.fn(),
    isShuttingDown: () => false,
    getTargetSnapshot: () => ({
      target,
      exists: true,
      open: true,
      status: "Idle",
      activeTurnId: undefined,
      runtimeError: undefined,
      closePending: false,
      pendingAction: false,
      pendingCompaction: false,
      ownerMutationBusy: false,
    }),
    getDispatchReadiness: () => ({ ready: true }),
    getRetryReadiness: () => ({ ready: true }),
    clearTerminalErrorIfUnchanged: async () => true,
    beginProjectQueueOperation: () => ({
      projectId: "project",
      promise: Promise.resolve(),
    }),
    finishProjectQueueOperation: vi.fn(),
    findQueuedMessage: (id: string) =>
      id === record.clientUserMessageId ? record : undefined,
    findUserMessageOutcome: (id: string) => acceptedOutcomes.get(id),
    findUserMessageAttempt: (id: string) => attempts.get(id),
    listQueuedMessages: () => [record],
    persistQueuedMessage: async () => undefined,
    removeMessageImageDrafts: async () => undefined,
    persistQueuedMessageAttempt: async (
      attempt: PersistedUserMessageAttemptV1,
    ) => {
      preparedAttempts.push(attempt);
      attempts.set(attempt.wireRequestId, attempt);
      record.latestAttemptId = attempt.wireRequestId;
      return true;
    },
    persistAcceptedUserMessageOutcomes: async (next: unknown[]) => {
      for (const outcome of next as Array<{
        clientUserMessageId: string;
      }>) {
        acceptedOutcomes.set(outcome.clientUserMessageId, outcome);
      }
    },
    persistAcceptedQueuedMessageMarkers: async () => undefined,
    updateQueuedMessagesRetryState: async () => undefined,
    updateQueuedMessageRetryState: async (
      _current: PersistedQueuedMessageV1,
      patch: Record<string, unknown>,
    ) => {
      Object.assign(record, patch);
    },
    removeQueuedMessages: async () => [],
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
    dispatchQueuedMessages: async (batch: {
      wireRequestId: string;
      members: readonly PersistedQueuedMessageV1[];
      persistPreparedAttempt(
        attempt: PersistedUserMessageAttemptV1,
      ): Promise<boolean>;
    }) => {
      const inputText = renderMessageInput(batch.members);
      dispatchedInputs.push(inputText);
      dispatchedMembers.push(
        batch.members.map((member) => member.clientUserMessageId),
      );
      const first = batch.members[0]!;
      dispatchedImages.push(first.inlineImages);
      const attempt: PersistedUserMessageAttemptV1 = {
        version: 1,
        wireRequestId: batch.wireRequestId,
        targetKind: first.targetKind,
        targetId: first.targetId,
        projectId: first.projectId,
        conversationId: first.conversationId,
        threadId: first.threadId,
        inputText,
        members: batch.members.map((member) => ({
          clientUserMessageId: member.clientUserMessageId,
          body: member.body,
          ...(member.inlineImages
            ? {
                inlineImages: member.inlineImages.map((image) => ({
                  ...image,
                })),
              }
            : {}),
          ...(member.inputKind ? { inputKind: member.inputKind } : {}),
          dispatchMode: member.dispatchMode,
          requestedDispatchMode: member.requestedDispatchMode,
          createdAt: member.createdAt,
        })),
        createdAt: first.createdAt,
      };
      await batch.persistPreparedAttempt(attempt);
      clock = new Date("2026-01-01T00:02:00.000Z");
      return { turnId: "retried-turn" };
    },
    dispatchQueuedMessage: async () => undefined,
    dispatchSteeredQueuedMessage: async (): Promise<SendMessageResponse> => ({
      accepted: true,
      clientUserMessageId: record.clientUserMessageId,
    }),
    now: () => clock,
    log: async () => undefined,
  } as unknown as MessageDispatchControllerHost;
  const controller = new MessageDispatchController(host);

  await expect(
    controller.retryQueuedMessage(target, record.clientUserMessageId),
  ).resolves.toMatchObject({
    accepted: true,
    clientUserMessageId: "answer",
    outcome: "accepted",
  });

  expect(dispatchedMembers).toEqual([["answer"]]);
  expect(dispatchedInputs).toEqual([envelope]);
  expect(preparedAttempts[0]?.members[0]?.inlineImages).toEqual(inlineImages);
  expect(attempts.get(record.latestAttemptId!)?.members[0]?.inputKind).toBe(
    "codex-async-question-reply",
  );
  expect(dispatchedImages[0]).toEqual(inlineImages);
  expect(
    (acceptedOutcomes.get("answer") as PersistedUserMessageOutcomeV1)
      .inlineImages,
  ).toEqual(inlineImages);
  expect(acceptedOutcomes.get("answer")).toMatchObject({
    createdAt: record.createdAt,
    acceptedAt: "2026-01-01T00:02:00.000Z",
  });
  expect(host.markQueuedMessagesAccepted).toHaveBeenCalledWith([
    expect.objectContaining({
      clientUserMessageId: "answer",
      acceptedAt: "2026-01-01T00:02:00.000Z",
    }),
  ]);
});

describe("MessageDispatchController queue visibility", () => {
  test("records the queued timeline item before the queued response resolves", async () => {
    const records: PersistedQueuedMessageV1[] = [];
    const recordedIds: string[] = [];
    const steeredIds: string[] = [];
    let turnChangesAfterFirst = false;
    let acceptedPersistenceFailures = false;
    const target = {
      kind: "agent" as const,
      projectId: "project",
      agentId: "owner",
    };
    const host = {
      assertAcceptingRequests: vi.fn(),
      assertAppServerAvailable: vi.fn(),
      isShuttingDown: () => false,
      getTargetSnapshot: () => ({
        target,
        exists: true,
        open: true,
        status: "Running" as const,
        activeTurnId: "turn",
        runtimeError: undefined,
        closePending: false,
        pendingAction: false,
        pendingCompaction: false,
        ownerMutationBusy: false,
      }),
      getDispatchReadiness: () => ({
        ready: false as const,
        message: "Target turn is still active",
      }),
      getRetryReadiness: () => ({ ready: false as const, message: "busy" }),
      clearTerminalErrorIfUnchanged: async () => false,
      beginProjectQueueOperation: () => ({
        projectId: "project",
        promise: Promise.resolve(),
      }),
      finishProjectQueueOperation: vi.fn(),
      findQueuedMessage: (id: string) =>
        records.find((record) => record.clientUserMessageId === id),
      findUserMessageOutcome: () => undefined,
      findUserMessageAttempt: () => undefined,
      listQueuedMessages: () => records,
      persistQueuedMessage: async (record: PersistedQueuedMessageV1) => {
        records.push(record);
      },
      removeMessageImageDrafts: async () => undefined,
      persistAcceptedUserMessageOutcomes: async () => {
        if (acceptedPersistenceFailures) {
          throw new Error("accepted outcome persistence failed");
        }
      },
      persistAcceptedQueuedMessageMarkers: async () => {
        if (acceptedPersistenceFailures) {
          throw new Error("accepted marker persistence failed");
        }
      },
      persistAcceptedUserMessageOutcome: async () => {
        if (acceptedPersistenceFailures) {
          throw new Error("accepted outcome persistence failed");
        }
      },
      persistAcceptedQueuedMessageMarker: async () => {
        if (acceptedPersistenceFailures) {
          throw new Error("accepted marker persistence failed");
        }
      },
      updateQueuedMessageRetryState: async () => undefined,
      updateQueuedMessagesRetryState: async () => undefined,
      removeQueuedMessages: async () => [],
      restoreQueuedAgentMessage: vi.fn(),
      restoreQueuedTemporaryMessage: vi.fn(),
      updateQueuedAgentMessageTimeline: vi.fn(),
      updateQueuedTemporaryMessageTimeline: vi.fn(),
      recordQueuedAgentMessageTimeline: (record: PersistedQueuedMessageV1) => {
        recordedIds.push(record.clientUserMessageId);
      },
      recordQueuedTemporaryMessageTimeline: vi.fn(),
      removeQueuedAgentMessageTimeline: vi.fn(),
      removeQueuedTemporaryMessageTimeline: vi.fn(),
      markQueuedMessagesSending: vi.fn(),
      markQueuedMessagesAccepted: vi.fn(),
      dispatchQueuedMessages: async () => ({ turnId: "turn" }),
      dispatchQueuedMessage: async () => undefined,
      dispatchSteeredQueuedMessage: async (
        record: PersistedQueuedMessageV1,
      ): Promise<SendMessageResponse> => {
        steeredIds.push(record.clientUserMessageId);
        if (turnChangesAfterFirst && steeredIds.length === 2) {
          throw new Error("Target turn changed before queued message steer");
        }
        return {
          accepted: true,
          clientUserMessageId: record.clientUserMessageId,
          outcome: "accepted",
        };
      },
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      log: async () => undefined,
    } as unknown as MessageDispatchControllerHost;
    const controller = new MessageDispatchController(host);

    await expect(
      controller.enqueueMessage(queuedRecord("one")),
    ).resolves.toMatchObject({
      accepted: true,
      clientUserMessageId: "one",
      outcome: "queued",
      queued: true,
    });
    await expect(
      controller.enqueueMessage(queuedRecord("two")),
    ).resolves.toMatchObject({
      accepted: true,
      clientUserMessageId: "two",
      outcome: "queued",
      queued: true,
    });

    expect(recordedIds).toEqual(["one", "two"]);
    expect(records.map((record) => record.clientUserMessageId)).toEqual([
      "one",
      "two",
    ]);

    await expect(controller.steerQueuedMessages(target)).resolves.toMatchObject(
      [
        { accepted: true, clientUserMessageId: "one" },
        { accepted: true, clientUserMessageId: "two" },
      ],
    );
    expect(steeredIds).toEqual(["one", "two"]);

    steeredIds.length = 0;
    records[0]!.outcomeUnknown = true;
    const uncertain = await controller.steerQueuedMessages(target);
    expect(steeredIds).toEqual([]);
    expect(uncertain[0]).toMatchObject({
      accepted: false,
      clientUserMessageId: "one",
      queued: true,
    });
    expect(records.map((record) => record.clientUserMessageId)).toEqual([
      "one",
      "two",
    ]);
    records[0]!.outcomeUnknown = undefined;

    steeredIds.length = 0;
    turnChangesAfterFirst = true;
    const interrupted = await controller.steerQueuedMessages(target);
    expect(steeredIds).toEqual(["one", "two"]);
    expect(interrupted[1]).toMatchObject({
      accepted: false,
      clientUserMessageId: "two",
      queued: true,
    });
    expect(records.map((record) => record.clientUserMessageId)).toEqual([
      "one",
      "two",
    ]);

    const acceptedRecord = queuedRecord("accepted");
    records.splice(0, records.length, acceptedRecord);
    acceptedPersistenceFailures = true;
    const acceptedOutcome = {
      version: 1 as const,
      clientUserMessageId: "accepted",
      targetKind: "agent" as const,
      targetId: "owner",
      projectId: "project",
      body: "accepted",
      dispatchMode: "queue" as const,
      requestedDispatchMode: "queue" as const,
      outcome: "accepted" as const,
      turnId: "accepted-turn",
      createdAt: acceptedRecord.createdAt,
    };
    await expect(
      controller.persistAcceptedUserMessage(acceptedOutcome),
    ).rejects.toThrow("accepted marker persistence failed");
    await expect(
      controller.persistAcceptedUserMessage(acceptedOutcome),
    ).rejects.toThrow("accepted marker persistence failed");
    steeredIds.length = 0;
    await expect(controller.steerQueuedMessages(target)).resolves.toMatchObject(
      [
        {
          accepted: true,
          clientUserMessageId: "accepted",
          outcome: "accepted",
        },
      ],
    );
    expect(steeredIds).toEqual([]);
  });
});

describe("MessageDispatchController author-scoped queue steering", () => {
  function scopedController() {
    const target = {
      kind: "agent" as const,
      projectId: "project-a",
      agentId: "worker-1",
    };
    const record = (
      id: string,
      projectId = "project-a",
      targetId = "worker-1",
      sender?: PersistedQueuedMessageV1["sender"],
    ): PersistedQueuedMessageV1 => ({
      ...queuedRecord(id),
      projectId,
      targetId,
      ...(sender ? { sender } : {}),
    });
    const records = [
      record("user-1"),
      record("owner-1", "project-a", "worker-1", {
        kind: "owner",
        name: "Owner A",
      }),
      record("worker-1-a", "project-a", "worker-1", {
        kind: "worker",
        name: "Worker A",
        workerId: "worker-a",
      }),
      record("worker-1-a-second", "project-a", "worker-1", {
        kind: "worker",
        name: "Worker A",
        workerId: "worker-a",
      }),
      record("worker-2", "project-a", "worker-1", {
        kind: "worker",
        name: "Worker B",
        workerId: "worker-b",
      }),
      record("user-2"),
      record("other-project-worker", "project-b", "worker-1", {
        kind: "worker",
        name: "Worker A",
        workerId: "worker-a",
      }),
      record("other-target-worker", "project-a", "worker-2", {
        kind: "worker",
        name: "Worker A",
        workerId: "worker-a",
      }),
    ];
    const steeredIds: string[] = [];
    const host = {
      assertAcceptingRequests: vi.fn(),
      isShuttingDown: () => false,
      getTargetSnapshot: () => ({
        target,
        exists: true,
        open: true,
        status: "Running" as const,
        activeTurnId: "turn-a",
        runtimeError: undefined,
        closePending: false,
        pendingAction: false,
        pendingCompaction: false,
        ownerMutationBusy: false,
      }),
      getDispatchReadiness: vi.fn(() => ({
        ready: false as const,
        message: "Target turn is still active",
      })),
      getRetryReadiness: () => ({ ready: false as const, message: "busy" }),
      clearTerminalErrorIfUnchanged: async () => false,
      listQueuedMessages: (requested: typeof target) =>
        records.filter(
          (item) =>
            item.targetKind === "agent" &&
            item.projectId === requested.projectId &&
            item.targetId === requested.agentId,
        ),
      findQueuedMessage: (id: string) =>
        records.find((item) => item.clientUserMessageId === id),
      findUserMessageOutcome: () => undefined,
      findUserMessageAttempt: () => undefined,
      dispatchSteeredQueuedMessage: async (
        item: PersistedQueuedMessageV1,
      ): Promise<SendMessageResponse> => {
        steeredIds.push(item.clientUserMessageId);
        return {
          accepted: true,
          clientUserMessageId: item.clientUserMessageId,
          outcome: "accepted",
        };
      },
      log: async () => undefined,
    } as unknown as MessageDispatchControllerHost;
    return {
      target,
      records,
      steeredIds,
      getDispatchReadiness: host.getDispatchReadiness as ReturnType<
        typeof vi.fn
      >,
      controller: new MessageDispatchController(host),
    };
  }

  test.each([
    ["user", { kind: "user" } as const, ["user-1", "user-2"]],
    ["owner", { kind: "owner" } as const, ["owner-1"]],
    [
      "worker",
      { kind: "worker", workerId: "worker-a" } as const,
      ["worker-1-a", "worker-1-a-second"],
    ],
  ])(
    "steers only the target author's FIFO messages for %s",
    async (_label, author, expectedIds) => {
      const setup = scopedController();
      const result = await setup.controller.steerQueuedMessages(
        setup.target,
        author,
      );
      expect(setup.steeredIds).toEqual(expectedIds);
      expect(result.map((item) => item.clientUserMessageId)).toEqual(
        expectedIds,
      );
      expect(setup.records.map((item) => item.clientUserMessageId)).toContain(
        "user-1",
      );
      expect(setup.records.map((item) => item.clientUserMessageId)).toContain(
        "other-project-worker",
      );
      expect(setup.records.map((item) => item.clientUserMessageId)).toContain(
        "other-target-worker",
      );
      expect(setup.getDispatchReadiness).not.toHaveBeenCalled();
    },
  );

  test("steers all target authors when no selector is provided", async () => {
    const setup = scopedController();
    await setup.controller.steerQueuedMessages(setup.target);
    expect(setup.steeredIds).toEqual([
      "user-1",
      "owner-1",
      "worker-1-a",
      "worker-1-a-second",
      "worker-2",
      "user-2",
    ]);
  });
});
