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
