import type {
  PersistedQueuedMessageV1,
  PersistedUserMessageAttemptMemberV1,
  PersistedUserMessageAttemptV1,
  PersistedUserMessageOutcomeV1,
  MessageImageAttachmentReference,
  TimelineItem,
  UserDispatchMode,
} from "@ownerflow/shared";
import type { Message } from "@ownerflow/shared";

type CurrentMessageRecord =
  PersistedQueuedMessageV1 | PersistedUserMessageOutcomeV1;

interface ProjectedMessageSnapshot {
  clientUserMessageId: string;
  body: string;
  inlineImages?: MessageImageAttachmentReference[];
  sender?: PersistedUserMessageAttemptMemberV1["sender"];
  dispatchMode: UserDispatchMode;
  createdAt: string;
}

export function projectUserMessageEcho(input: {
  item: TimelineItem;
  attempts: readonly PersistedUserMessageAttemptV1[];
  queuedMessages: readonly PersistedQueuedMessageV1[];
  outcomes: readonly PersistedUserMessageOutcomeV1[];
  timelineItems: readonly TimelineItem[];
}): TimelineItem[] {
  const { item } = input;
  if (item.kind !== "message" || item.authorKind !== "user") {
    return [item];
  }

  const messageId = item.clientUserMessageId ?? item.id;
  const attempt = input.attempts.find(
    (record) => record.wireRequestId === messageId,
  );
  if (attempt) {
    const directMember =
      attempt.members.length === 1 &&
      attempt.members[0]?.clientUserMessageId === messageId &&
      attempt.wireRequestId === messageId
        ? attempt.members[0]
        : undefined;
    if (directMember) {
      const current = findCurrentRecord(input, messageId);
      if (
        !current ||
        (current.latestAttemptId !== undefined &&
          current.latestAttemptId !== attempt.wireRequestId)
      ) {
        return [];
      }
      return [
        projectMemberMessage(
          item,
          {
            ...directMember,
            dispatchMode:
              directMember.requestedDispatchMode ?? directMember.dispatchMode,
          },
          current,
          findTimelineMessage(input.timelineItems, messageId),
        ),
      ];
    }

    const projected = attempt.members.flatMap((member) => {
      const current = findCurrentRecord(input, member.clientUserMessageId);
      if (current?.latestAttemptId !== attempt.wireRequestId) {
        return [];
      }
      return [
        projectMemberMessage(
          item,
          member,
          current,
          findTimelineMessage(input.timelineItems, member.clientUserMessageId),
        ),
      ];
    });
    return projected;
  }

  const current = findCurrentRecord(input, messageId);
  const existing = findTimelineMessage(input.timelineItems, messageId);
  if (!current && !existing) {
    return [item];
  }
  const member: ProjectedMessageSnapshot = current
    ? {
        clientUserMessageId: current.clientUserMessageId,
        body: current.body,
        ...(current.inlineImages
          ? {
              inlineImages: current.inlineImages.map((image) => ({ ...image })),
            }
          : {}),
        ...(current.sender ? { sender: current.sender } : {}),
        dispatchMode: current.dispatchMode,
        ...(current.requestedDispatchMode
          ? { requestedDispatchMode: current.requestedDispatchMode }
          : {}),
        ...(current.artifactReferences
          ? { artifactReferences: [...current.artifactReferences] }
          : {}),
        createdAt: current.createdAt,
      }
    : {
        clientUserMessageId: messageId,
        body: existing?.body ?? item.body,
        ...(existing?.source ? { sender: existing.source } : {}),
        dispatchMode: existing?.dispatchMode ?? "queue",
        createdAt: existing?.createdAt ?? item.createdAt,
      };
  return [projectMemberMessage(item, member, current, existing)];
}

function findCurrentRecord(
  input: {
    queuedMessages: readonly PersistedQueuedMessageV1[];
    outcomes: readonly PersistedUserMessageOutcomeV1[];
  },
  clientUserMessageId: string,
): CurrentMessageRecord | undefined {
  return (
    input.queuedMessages.find(
      (record) => record.clientUserMessageId === clientUserMessageId,
    ) ??
    input.outcomes.find(
      (record) => record.clientUserMessageId === clientUserMessageId,
    )
  );
}

function findTimelineMessage(
  timelineItems: readonly TimelineItem[],
  clientUserMessageId: string,
): Message | undefined {
  return timelineItems.find(
    (entry): entry is Message =>
      entry.kind === "message" &&
      (entry.id === clientUserMessageId ||
        entry.clientUserMessageId === clientUserMessageId),
  );
}

function projectMemberMessage(
  echo: Message,
  member: ProjectedMessageSnapshot,
  current: CurrentMessageRecord | undefined,
  existing: Message | undefined,
): Message {
  const sender = member.sender ?? current?.sender ?? existing?.source;
  const inlineImages =
    member.inlineImages ?? current?.inlineImages ?? existing?.inlineImages;
  const accepted = Boolean(
    current &&
    (("outcome" in current && current.outcome === "accepted") ||
      ("acceptedTurnId" in current && current.acceptedTurnId)),
  );
  const deliveryStatus =
    existing?.deliveryStatus ??
    (accepted
      ? "sent"
      : current && "outcomeUnknown" in current && current.outcomeUnknown
        ? "uncertain"
        : current && "requiresRetry" in current && current.requiresRetry
          ? "failed"
          : "queued");
  const currentError =
    current && "error" in current ? current.error : undefined;

  return {
    ...echo,
    ...existing,
    id: member.clientUserMessageId,
    kind: "message",
    body: member.body,
    ...(inlineImages?.length
      ? { inlineImages: inlineImages.map((image) => ({ ...image })) }
      : {}),
    authorKind: sender?.kind ?? existing?.authorKind ?? "user",
    authorLabel: sender
      ? (sender.kind === "owner" ? "Owner " : "Worker ") + sender.name
      : (existing?.authorLabel ?? "User"),
    ...(sender ? { source: sender } : {}),
    createdAt: existing?.createdAt ?? member.createdAt,
    ...((current?.acceptedAt ?? existing?.timestamp ?? echo.timestamp) !==
    undefined
      ? {
          timestamp:
            current?.acceptedAt ?? existing?.timestamp ?? echo.timestamp,
        }
      : {}),
    deliveryStatus,
    ...(existing?.deliveryError || currentError
      ? { deliveryError: existing?.deliveryError ?? currentError }
      : {}),
    ...(existing?.requiresRetry ||
    (current && "requiresRetry" in current && current.requiresRetry)
      ? { requiresRetry: true }
      : {}),
    clientUserMessageId: member.clientUserMessageId,
    dispatchMode: member.dispatchMode,
  };
}
