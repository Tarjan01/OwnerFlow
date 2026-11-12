import { describe, expect, test } from "vitest";
import { normalizeActionRequest, normalizeThreadItem } from "./protocol";

describe("normalizeActionRequest", () => {
  test("preserves provider command approval decision variants", () => {
    const action = normalizeActionRequest({
      id: 7,
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: "worker-thread",
        turnId: "worker-turn",
        itemId: "command-item",
        startedAtMs: 1,
        command: "curl https://example.test",
        availableDecisions: [
          "accept",
          { acceptWithExecpolicyAmendment: { execpolicy_amendment: [] } },
          { applyNetworkPolicyAmendment: { network_policy_amendment: {} } },
          "decline",
          "unknown",
          { unsupported: true },
        ],
      },
    });

    expect(action).toMatchObject({
      id: "7",
      availableDecisions: [
        "accept",
        "acceptWithExecpolicyAmendment",
        "applyNetworkPolicyAmendment",
        "decline",
      ],
    });
  });

  test("keeps an explicitly empty provider decision list empty", () => {
    const action = normalizeActionRequest({
      id: "empty",
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: "worker-thread",
        turnId: "worker-turn",
        itemId: "command-item",
        startedAtMs: 1,
        availableDecisions: [],
      },
    });

    expect(action).toMatchObject({ availableDecisions: [] });
  });
});

test("normalizes image view records to a path-only activity", () => {
  expect(
    normalizeThreadItem(
      { id: "image-1", type: "imageView", path: "/tmp/image.png" },
      "Worker",
      () => new Date("2026-01-01T00:00:00.000Z"),
    ),
  ).toMatchObject({
    id: "image-1",
    kind: "activity",
    activityType: "other",
    title: "Viewed Image",
    body: "/tmp/image.png",
  });
});
