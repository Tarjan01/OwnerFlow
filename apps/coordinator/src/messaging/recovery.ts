import type {
  PersistedQueuedMessageV1,
  PersistedStateV1,
  PersistedUserMessageOutcomeV1,
} from "@ownerflow/shared";
import {
  acceptedOutcomeFromQueuedMessage,
  samePersistedMessageIdentity,
} from "./identity";

export interface InitialMessageRepair {
  record: PersistedQueuedMessageV1;
  clientCreateWorkerId: string;
  outcome: PersistedUserMessageOutcomeV1;
}

// Only migrate accepted initial messages with complete, unambiguous evidence.
export function detectInitialMessageRepairs(
  state: PersistedStateV1,
): InitialMessageRepair[] {
  const repairs: InitialMessageRepair[] = [];
  for (const record of state.queuedMessages ?? []) {
    const previous = (state.userMessageOutcomes ?? []).filter(
      (outcome) => outcome.clientUserMessageId === record.clientUserMessageId,
    );
    if (previous.length === 0) continue;
    if (previous.length !== 1) return [];
    const prior = previous[0]!;
    if (samePersistedMessageIdentity(prior, record)) continue;
    const project = state.projects.find(
      (entry) => entry.id === record.projectId,
    );
    const worker = project?.workers?.find(
      (entry) => entry.id === record.targetId,
    );
    const attempts = (state.userMessageAttempts ?? []).filter(
      (entry) => entry.wireRequestId === record.latestAttemptId,
    );
    const attempt = attempts[0];
    if (
      record.targetKind !== "agent" ||
      !project ||
      project.open === false ||
      !worker ||
      !worker.clientCreateWorkerId.startsWith(
        "mcp:create_worker:" + worker.ownerId + ":",
      ) ||
      record.clientUserMessageId !== worker.clientCreateWorkerId + ":message" ||
      record.threadId !== worker.threadId ||
      !record.acceptedTurnId ||
      record.outcomeUnknown ||
      record.requiresRetry ||
      prior.targetKind !== "agent" ||
      prior.projectId !== project.id ||
      prior.targetId === worker.id ||
      project.workers?.some((entry) => entry.id === prior.targetId) ||
      project.owners.some((entry) => entry.id === prior.targetId) ||
      (state.queuedMessages ?? []).filter(
        (entry) => entry.clientUserMessageId === record.clientUserMessageId,
      ).length !== 1 ||
      !attempt ||
      attempts.length !== 1 ||
      attempt.wireRequestId === record.clientUserMessageId ||
      attempt.threadId !== record.threadId ||
      attempt.conversationId !== record.conversationId ||
      attempt.members.length !== 1 ||
      attempt.members[0]?.clientUserMessageId !== record.clientUserMessageId ||
      !samePersistedMessageIdentity(
        { ...attempt, ...attempt.members[0]! },
        record,
      ) ||
      attempt.members[0]?.createdAt !== record.createdAt
    )
      return [];
    const clientCreateWorkerId =
      "mcp:create_worker:" + worker.ownerId + ":recovered:" + worker.id;
    const clientUserMessageId = clientCreateWorkerId + ":message";
    if (
      (state.userMessageOutcomes ?? []).some(
        (entry) => entry.clientUserMessageId === clientUserMessageId,
      ) ||
      (state.queuedMessages ?? []).some(
        (entry) => entry.clientUserMessageId === clientUserMessageId,
      ) ||
      (state.userMessageAttempts ?? []).some((entry) =>
        entry.members.some(
          (member) => member.clientUserMessageId === clientUserMessageId,
        ),
      )
    )
      return [];
    const outcome = acceptedOutcomeFromQueuedMessage(record, attempt)!;
    repairs.push({
      record,
      clientCreateWorkerId,
      outcome: { ...outcome, clientUserMessageId },
    });
  }
  return repairs;
}

export function repairInitialMessageIdentities(
  state: PersistedStateV1,
  repairs: readonly InitialMessageRepair[],
): PersistedStateV1 {
  const byAttempt = new Map(
    repairs.map((repair) => [repair.record.latestAttemptId, repair]),
  );
  const queuedMessages = (state.queuedMessages ?? []).filter(
    (record) => !repairs.some((repair) => repair.record === record),
  );
  return {
    ...state,
    projects: state.projects.map((project) => ({
      ...project,
      ...(project.workers
        ? {
            workers: project.workers.map((worker) => {
              const repair = repairs.find(
                (entry) =>
                  entry.record.projectId === project.id &&
                  entry.record.targetId === worker.id,
              );
              return repair
                ? {
                    ...worker,
                    clientCreateWorkerId: repair.clientCreateWorkerId,
                  }
                : worker;
            }),
          }
        : {}),
    })),
    queuedMessages: queuedMessages.length ? queuedMessages : undefined,
    userMessageAttempts: state.userMessageAttempts?.map((attempt) => {
      const repair = byAttempt.get(attempt.wireRequestId);
      return repair
        ? {
            ...attempt,
            members: attempt.members.map((member) => ({
              ...member,
              clientUserMessageId: repair.outcome.clientUserMessageId,
            })),
          }
        : attempt;
    }),
    userMessageOutcomes: [
      ...(state.userMessageOutcomes ?? []),
      ...repairs.map((repair) => repair.outcome),
    ],
  };
}
