import { expect, test } from "vitest";
import { renderMessageInput, renderSingleMessageInput } from "./render";

test("renders user and sender records in original order with role separators", () => {
  expect(
    renderMessageInput([
      { body: "first", sender: undefined },
      { body: "second", sender: undefined },
      { body: "report", sender: { kind: "worker", name: "Alice" } },
      { body: "follow up", sender: { kind: "worker", name: "Bob" } },
      { body: "decision", sender: { kind: "owner", name: "Backend" } },
    ]),
  ).toBe(
    "user: first\nuser: second\n---\nWorker Alice: report\nWorker Bob: follow up\n---\nOwner Backend: decision",
  );
});

test("renders a direct user send without changing the body", () => {
  expect(renderSingleMessageInput("# heading\n---\nbody")).toBe(
    "user: # heading\n---\nbody",
  );
});

test("renders an explicitly tagged Codex async-question envelope as a singleton wire input", () => {
  const envelope =
    '<send_user_message_question_reply>[{"questionItemId":"q","question":"Where?","answer":"Use main"}]</send_user_message_question_reply>';

  expect(
    renderSingleMessageInput(
      envelope,
      undefined,
      "codex-async-question-reply",
    ),
  ).toBe(envelope);
  expect(
    renderMessageInput([
      {
        body: envelope,
        sender: undefined,
        inputKind: "codex-async-question-reply",
      },
    ]),
  ).toBe(envelope);
  expect(() =>
    renderMessageInput([
      { body: "ordinary", sender: undefined },
      {
        body: envelope,
        sender: undefined,
        inputKind: "codex-async-question-reply",
      },
    ]),
  ).toThrow("Structured message input must be dispatched as a singleton batch");
});
