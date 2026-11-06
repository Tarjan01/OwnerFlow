import { expect, test } from "vitest";
import type { Agent, Message } from "./domain";
import { createInitialState } from "./state";
import { getWorkerAttention } from "./selectors";

function createAttentionFixture(input: {
  workerStatus: Agent["status"];
  ownerStatus: Agent["status"];
  activeTurnId?: string;
  runtimeError?: string;
  runtimeErrorNoticeId?: string;
  ownerRuntimeError?: string;
  errorNoticeStatus?: Message["deliveryStatus"];
}): {
  project: ReturnType<typeof createInitialState>["projects"][number];
  worker: Agent;
} {
  const project = createInitialState().projects[0];
  if (!project) {
    throw new Error("Expected an initial project fixture");
  }
  const worker = project.agents.find((agent) => agent.kind === "worker");
  const owner = project.agents.find((agent) => agent.kind === "owner");
  if (!worker || !owner) {
    throw new Error("Expected Worker and Owner fixtures");
  }
  const nextWorker: Agent = {
    ...worker,
    status: input.workerStatus,
    activeTurnId: input.activeTurnId,
    runtimeError: input.runtimeError,
    runtimeErrorNoticeId: input.runtimeErrorNoticeId,
  };
  const nextOwner: Agent = {
    ...owner,
    status: input.ownerStatus,
    runtimeError: input.ownerRuntimeError,
  };
  const errorNotice: Message | undefined = input.errorNoticeStatus
    ? {
        id: "worker-error-notice",
        clientUserMessageId: "worker-error-notice",
        authorKind: "worker",
        authorLabel: "Worker " + worker.name,
        source: {
          kind: "worker",
          name: worker.name,
          workerId: worker.id,
          workerError: true,
        },
        kind: "message",
        body: "Worker failed",
        createdAt: "2026-11-04T00:00:00.000Z",
        deliveryStatus: input.errorNoticeStatus,
      }
    : undefined;
  return {
    project: {
      ...project,
      agents: project.agents.map((agent) =>
        agent.id === worker.id
          ? nextWorker
          : agent.id === owner.id
            ? nextOwner
            : agent,
      ),
      conversations: project.conversations.map((conversation) =>
        conversation.id === owner.conversationId && errorNotice
          ? {
              ...conversation,
              messages: [...conversation.messages, errorNotice],
              timelineItems: [
                ...(conversation.timelineItems ?? []),
                errorNotice,
              ],
            }
          : conversation,
      ),
    },
    worker: nextWorker,
  };
}

test("shows yellow only after the Worker error notice is delivered and keeps it after Owner success", () => {
  const noticeQueuedWhileOwnerRuns = createAttentionFixture({
    workerStatus: "Error",
    ownerStatus: "Running",
    runtimeError: "Worker failed",
    errorNoticeStatus: "queued",
  });
  const noticeDeliveredWhileOwnerRuns = createAttentionFixture({
    workerStatus: "Error",
    ownerStatus: "Running",
    runtimeError: "Worker failed",
    errorNoticeStatus: "sent",
  });
  const ownerFinishedNormally = createAttentionFixture({
    workerStatus: "Error",
    ownerStatus: "Idle",
    runtimeError: "Worker failed",
    errorNoticeStatus: "sent",
  });

  expect(
    getWorkerAttention(
      noticeQueuedWhileOwnerRuns.project,
      noticeQueuedWhileOwnerRuns.worker,
    ),
  ).toEqual({
    label: "Error",
    level: "error",
  });
  expect(
    getWorkerAttention(
      noticeDeliveredWhileOwnerRuns.project,
      noticeDeliveredWhileOwnerRuns.worker,
    ),
  ).toEqual({ label: "Error", level: "warning" });
  expect(
    getWorkerAttention(
      ownerFinishedNormally.project,
      ownerFinishedNormally.worker,
    ),
  ).toEqual({ label: "Error", level: "warning" });
});

test("turns a delivered Worker error red when the Owner also fails", () => {
  const ownerFailed = createAttentionFixture({
    workerStatus: "Error",
    ownerStatus: "Error",
    runtimeError: "Worker failed",
    ownerRuntimeError: "Owner failed",
    errorNoticeStatus: "sent",
  });

  expect(getWorkerAttention(ownerFailed.project, ownerFailed.worker)).toEqual({
    label: "Error",
    level: "error",
  });
});

test("associates attention with the current terminal-report error notice", () => {
  const oldNoticeOnly = createAttentionFixture({
    workerStatus: "Error",
    ownerStatus: "Idle",
    runtimeError: "Report disk write failed",
    runtimeErrorNoticeId: "worker-terminal-report-error:worker:turn-new",
    errorNoticeStatus: "sent",
  });
  expect(
    getWorkerAttention(oldNoticeOnly.project, oldNoticeOnly.worker),
  ).toEqual({ label: "Error", level: "error" });

  const currentNoticeQueued = createAttentionFixture({
    workerStatus: "Error",
    ownerStatus: "Idle",
    runtimeError: "Report disk write failed",
    runtimeErrorNoticeId: "worker-error-notice",
    errorNoticeStatus: "queued",
  });
  expect(
    getWorkerAttention(currentNoticeQueued.project, currentNoticeQueued.worker),
  ).toEqual({ label: "Error", level: "error" });

  const currentNoticeSent = createAttentionFixture({
    workerStatus: "Error",
    ownerStatus: "Idle",
    runtimeError: "Report disk write failed",
    runtimeErrorNoticeId: "worker-error-notice",
    errorNoticeStatus: "sent",
  });
  expect(
    getWorkerAttention(currentNoticeSent.project, currentNoticeSent.worker),
  ).toEqual({ label: "Error", level: "warning" });

  const ownerFailedAfterDelivery = createAttentionFixture({
    workerStatus: "Error",
    ownerStatus: "Error",
    runtimeError: "Report disk write failed",
    ownerRuntimeError: "Owner failed",
    runtimeErrorNoticeId: "worker-error-notice",
    errorNoticeStatus: "sent",
  });
  expect(
    getWorkerAttention(
      ownerFailedAfterDelivery.project,
      ownerFailedAfterDelivery.worker,
    ),
  ).toEqual({ label: "Error", level: "error" });

  const workerRecovered = createAttentionFixture({
    workerStatus: "Running",
    ownerStatus: "Idle",
    activeTurnId: "turn-after-report-failure",
  });
  expect(
    getWorkerAttention(workerRecovered.project, workerRecovered.worker),
  ).toBeUndefined();
});

test("keeps a Worker error until new assistant content arrives", () => {
  const recovering = createAttentionFixture({
    workerStatus: "Error",
    ownerStatus: "Idle",
    runtimeError: "Previous Worker turn failed",
  });
  const runningWithoutContent = createAttentionFixture({
    workerStatus: "Running",
    ownerStatus: "Idle",
    activeTurnId: "new-turn",
    runtimeError: "Previous Worker turn failed",
  });
  const runningWithContent = createAttentionFixture({
    workerStatus: "Running",
    ownerStatus: "Idle",
    activeTurnId: "new-turn",
  });

  expect(getWorkerAttention(recovering.project, recovering.worker)).toEqual({
    label: "Error",
    level: "error",
  });
  expect(
    getWorkerAttention(
      runningWithoutContent.project,
      runningWithoutContent.worker,
    ),
  ).toEqual({ label: "Error", level: "error" });
  expect(
    getWorkerAttention(runningWithContent.project, runningWithContent.worker),
  ).toBeUndefined();
});

test("does not show an attention color for an interrupted Worker without an error", () => {
  const interrupted = createAttentionFixture({
    workerStatus: "Interrupted",
    ownerStatus: "Idle",
  });

  expect(
    getWorkerAttention(interrupted.project, interrupted.worker),
  ).toBeUndefined();
});
