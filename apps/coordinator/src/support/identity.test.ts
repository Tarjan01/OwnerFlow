import { expect, test } from "vitest";
import { sameSendIdentity, sameTemporarySendIdentity } from "./identity";

const reference = {
  id: "image-1",
  placeholder: "[Image #1]",
  start: 0,
  end: 10,
};

test("Owner and Worker send identity preserves idempotent image retries", () => {
  const input = {
    ownerId: "owner-1",
    body: reference.placeholder,
    clientUserMessageId: "message-1",
    inlineImages: [reference],
  };
  expect(
    sameSendIdentity(input, { ...input, inlineImages: [{ ...reference }] }),
  ).toBe(true);
  expect(
    sameSendIdentity(input, {
      ...input,
      inlineImages: [{ ...reference, id: "image-2" }],
    }),
  ).toBe(false);
});

test("temporary session send identity includes image references", () => {
  const input = {
    sessionId: "temporary-1",
    body: reference.placeholder,
    clientUserMessageId: "message-1",
    inlineImages: [reference],
  };
  expect(
    sameTemporarySendIdentity(input, {
      ...input,
      inlineImages: [{ ...reference }],
    }),
  ).toBe(true);
  expect(
    sameTemporarySendIdentity(input, {
      ...input,
      inlineImages: [{ ...reference, id: "image-2" }],
    }),
  ).toBe(false);
});
