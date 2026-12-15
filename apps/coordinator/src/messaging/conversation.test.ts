import { describe, expect, test } from "vitest";
import type { ActivityItem, Conversation } from "@ownerflow/shared";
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
