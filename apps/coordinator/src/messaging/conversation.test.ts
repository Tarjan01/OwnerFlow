import { describe, expect, test } from "vitest";
import type { ActivityItem, Conversation, Message } from "@ownerflow/shared";
import { upsertTimelineItem } from "./conversation";

function conversation(): Conversation {
  return {
    id: "conversation-1",
    kind: "owner",
    title: "Owner",
    origin: "live",
    messages: [],
    timelineItems: [],
  };
}

function commandActivity(
  body: string,
  status: string,
  detail?: string,
): ActivityItem {
  return {
    kind: "activity",
    id: "command-1",
    activityType: "command",
    title: "Ran command",
    body,
    status,
    ...(detail ? { detail } : {}),
  };
}

describe("command timeline upserts", () => {
  test("keeps the command when a later update omits its body", () => {
    const started = upsertTimelineItem(
      conversation(),
      commandActivity("sed -n '1,20p' file.ts", "inProgress"),
    );

    const completed = upsertTimelineItem(
      started,
      commandActivity("", "completed", "output"),
    );

    expect(completed.timelineItems?.[0]).toMatchObject({
      body: "sed -n '1,20p' file.ts",
      status: "completed",
      detail: "output",
    });
  });

  test("uses a non-empty command body from the latest update", () => {
    const started = upsertTimelineItem(
      conversation(),
      commandActivity("sed old", "inProgress"),
    );

    const updated = upsertTimelineItem(
      started,
      commandActivity("rg new", "completed"),
    );

    expect(updated.timelineItems?.[0]).toMatchObject({ body: "rg new" });
  });
});

test("preserves the first trusted message time across later item updates", () => {
  const firstReceivedAt = "2026-12-15T10:00:00.000Z";
  const original: Message = {
    id: "message-1",
    kind: "message",
    authorKind: "owner",
    authorLabel: "Owner",
    body: "Streaming reply",
    createdAt: firstReceivedAt,
    timestamp: firstReceivedAt,
    deliveryStatus: "sent",
  };
  const updated = upsertTimelineItem(
    { ...conversation(), timelineItems: [original] },
    {
      ...original,
      body: "Completed reply",
      timestamp: "2026-12-15T10:01:00.000Z",
    },
  );

  expect(updated.timelineItems?.[0]).toMatchObject({
    body: "Completed reply",
    createdAt: firstReceivedAt,
    timestamp: firstReceivedAt,
  });
});
