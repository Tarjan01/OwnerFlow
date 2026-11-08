import type {
  PersistedMessageSenderV1,
  PersistedUserMessageAttemptMemberV1,
} from "@ownerflow/shared";

export function renderMessageInput(
  messages: readonly Pick<
    PersistedUserMessageAttemptMemberV1,
    "body" | "sender"
  >[],
): string {
  return messages
    .map((message, index) => {
      const role = message.sender?.kind ?? "user";
      const prefix = renderMessagePrefix(message.sender);
      const previousRole = messages[index - 1]?.sender?.kind ?? "user";
      const separator =
        index === 0 ? "" : previousRole === role ? "\n" : "\n---\n";
      return separator + prefix + message.body;
    })
    .join("");
}

export function renderSingleMessageInput(
  body: string,
  sender?: PersistedMessageSenderV1,
): string {
  return renderMessageInput([{ body, sender }]);
}

function renderMessagePrefix(sender?: PersistedMessageSenderV1): string {
  return sender
    ? (sender.kind === "owner" ? "Owner " : "Worker ") + sender.name + ": "
    : "user: ";
}
