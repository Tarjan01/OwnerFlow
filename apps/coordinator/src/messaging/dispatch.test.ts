import { describe, expect, test, vi } from "vitest";
import type {
  PersistedQueuedMessageV1,
  SendMessageResponse,
} from "@ownerflow/shared";
import {
  MessageDispatchController,
  type MessageDispatchControllerHost,
} from "./dispatch";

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
      removeQueuedMessage: async () => undefined,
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
