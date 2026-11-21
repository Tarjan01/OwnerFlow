import type {
  PersistedMessageSenderV1,
  PersistedUserMessageAttemptMemberV1,
} from "@ownerflow/shared";

export function renderMessageInput(
  messages: readonly Pick<
    PersistedUserMessageAttemptMemberV1,
    "body" | "sender" | "inputKind"
  >[],
): string {
  const structuredMessages = messages.filter((message) => message.inputKind);
  if (structuredMessages.length > 0) {
    if (messages.length !== 1 || structuredMessages.length !== 1) {
      throw new Error(
        "Structured message input must be dispatched as a singleton batch",
      );
    }
    return messages[0]!.body;
  }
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
  inputKind?: PersistedUserMessageAttemptMemberV1["inputKind"],
): string {
  if (inputKind) {
    return body;
  }
  return renderMessageInput([{ body, sender }]);
}

function renderMessagePrefix(sender?: PersistedMessageSenderV1): string {
  return sender
    ? (sender.kind === "owner" ? "Owner " : "Worker ") + sender.name + ": "
    : "user: ";
}
