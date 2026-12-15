import type {
  PersistedQueuedMessageV1,
  PersistedUserMessageAttemptV1,
  PersistedUserMessageOutcomeV1,
} from "@ownerflow/shared";

type MessageIdentity = Pick<
  PersistedUserMessageOutcomeV1,
  | "targetKind"
  | "targetId"
  | "projectId"
  | "body"
  | "inputKind"
  | "sender"
  | "requestedDispatchMode"
  | "artifactReferences"
  | "inlineImages"
> & { dispatchMode?: PersistedUserMessageOutcomeV1["dispatchMode"] };

export function samePersistedMessageIdentity(
  left: MessageIdentity,
  right: MessageIdentity,
): boolean {
  return (
    left.targetKind === right.targetKind &&
    left.targetId === right.targetId &&
    (left.targetKind !== "agent" ||
      (Boolean(left.projectId) && left.projectId === right.projectId)) &&
    left.body === right.body &&
    left.inputKind === right.inputKind &&
    left.sender?.kind === right.sender?.kind &&
    left.sender?.name === right.sender?.name &&
    left.sender?.workerId === right.sender?.workerId &&
    left.sender?.workerError === right.sender?.workerError &&
    (left.requestedDispatchMode ?? left.dispatchMode ?? "queue") ===
      (right.requestedDispatchMode ?? right.dispatchMode ?? "queue") &&
    (left.artifactReferences?.length ?? 0) ===
      (right.artifactReferences?.length ?? 0) &&
    (left.artifactReferences ?? []).every(
      (reference, index) => reference === right.artifactReferences?.[index],
    ) &&
    JSON.stringify(left.inlineImages ?? []) ===
      JSON.stringify(right.inlineImages ?? [])
  );
}

export function acceptedOutcomeFromQueuedMessage(
  record: PersistedQueuedMessageV1,
  attempt?: PersistedUserMessageAttemptV1,
): PersistedUserMessageOutcomeV1 | undefined {
  if (!record.acceptedTurnId) return undefined;
  const evidence =
    attempt?.members.find(
      (member) => member.clientUserMessageId === record.clientUserMessageId,
    ) ?? record;
  return {
    version: 1,
    clientUserMessageId: record.clientUserMessageId,
    targetKind: record.targetKind,
    targetId: record.targetId,
    ...(record.projectId ? { projectId: record.projectId } : {}),
    body: evidence.body,
    ...(evidence.inlineImages?.length
      ? { inlineImages: evidence.inlineImages.map((image) => ({ ...image })) }
      : {}),
    ...(evidence.inputKind ? { inputKind: evidence.inputKind } : {}),
    ...(evidence.sender ? { sender: evidence.sender } : {}),
    dispatchMode: "queue",
    ...(evidence.requestedDispatchMode
      ? { requestedDispatchMode: evidence.requestedDispatchMode }
      : {}),
    ...(evidence.artifactReferences
      ? { artifactReferences: [...evidence.artifactReferences] }
      : {}),
    outcome: "accepted",
    turnId: record.acceptedTurnId,
    createdAt: evidence.createdAt,
    ...(record.acceptedAt ? { acceptedAt: record.acceptedAt } : {}),
    ...(record.latestAttemptId
      ? { latestAttemptId: record.latestAttemptId }
      : {}),
  };
}
