import { expect, test } from "vitest";
import type {
  PersistedUserMessageAttemptV1,
  TimelineItem,
} from "@ownerflow/shared";
import { projectUserMessageEcho } from "./projection";

const attempt: PersistedUserMessageAttemptV1 = {
  version: 1,
  wireRequestId: "wire-old",
  targetKind: "agent",
  targetId: "owner-a",
  projectId: "project-a",
  conversationId: "owner-a-conversation",
  threadId: "thread-a",
  inputText: "user: first\nuser: second\nuser: removed",
  members: ["first", "second", "removed"].map((clientUserMessageId) => ({
    clientUserMessageId,
    body: clientUserMessageId + " body",
    dispatchMode: "queue",
    createdAt: "2026-11-08T00:00:00.000Z",
  })),
  createdAt: "2026-11-08T00:00:00.000Z",
};

const echo: TimelineItem = {
  id: "provider-item",
  kind: "message",
  authorKind: "user",
  authorLabel: "User",
  body: attempt.inputText,
  createdAt: "2026-11-08T00:00:01.000Z",
  deliveryStatus: "sent",
  clientUserMessageId: attempt.wireRequestId,
};

test("filters stale and removed batch members and preserves local delivery state", () => {
  const projected = projectUserMessageEcho({
    item: echo,
    attempts: [attempt],
    queuedMessages: [
      {
        version: 1,
        clientUserMessageId: "second",
        targetKind: "agent",
        targetId: "owner-a",
        projectId: "project-a",
        conversationId: "owner-a-conversation",
        threadId: "thread-a",
        body: "second body",
        dispatchMode: "queue",
        createdAt: "2026-11-08T00:00:00.000Z",
        latestAttemptId: attempt.wireRequestId,
        outcomeUnknown: true,
      },
    ],
    outcomes: [
      {
        version: 1,
        clientUserMessageId: "first",
        targetKind: "agent",
        targetId: "owner-a",
        projectId: "project-a",
        body: "first body",
        dispatchMode: "queue",
        outcome: "accepted",
        turnId: "turn-new",
        createdAt: "2026-11-08T00:00:00.000Z",
        latestAttemptId: "wire-new",
      },
    ],
    timelineItems: [
      {
        id: "second",
        kind: "message",
        authorKind: "user",
        authorLabel: "User",
        body: "second body",
        createdAt: "2026-11-08T00:00:00.000Z",
        deliveryStatus: "uncertain",
        clientUserMessageId: "second",
      },
    ],
  });

  expect(projected).toMatchObject([
    {
      id: "second",
      clientUserMessageId: "second",
      body: "second body",
      deliveryStatus: "uncertain",
    },
  ]);
});

test("restores image marker references from persisted message records after restart", () => {
  const reference = {
    id: "image-after-restart",
    placeholder: "[Image #1]",
    start: 5,
    end: 15,
  };
  const item: TimelineItem = {
    ...echo,
    body: "Say: [Image #1]",
    clientUserMessageId: "queued-image",
  };
  const projected = projectUserMessageEcho({
    item,
    attempts: [],
    queuedMessages: [
      {
        version: 1,
        clientUserMessageId: "queued-image",
        targetKind: "agent",
        targetId: "owner-a",
        projectId: "project-a",
        conversationId: "owner-a-conversation",
        threadId: "thread-a",
        body: item.body,
        inlineImages: [reference],
        dispatchMode: "queue",
        createdAt: "2026-11-08T00:00:00.000Z",
      },
    ],
    outcomes: [],
    timelineItems: [],
  });

  expect(projected).toMatchObject([
    {
      id: "queued-image",
      body: "Say: [Image #1]",
      inlineImages: [reference],
      deliveryStatus: "queued",
    },
  ]);
});

test("an unlinked direct Owner attempt projects its current delivery record", () => {
  const directAttempt: PersistedUserMessageAttemptV1 = {
    version: 1,
    wireRequestId: "direct-message",
    targetKind: "agent",
    targetId: "owner-a",
    projectId: "project-a",
    conversationId: "owner-a-conversation",
    threadId: "thread-a",
    inputText: "user: direct body",
    additionalContext: {
      "ownerflow-temporary-documents-cycle-5": {
        kind: "application",
        value: "Temporary document directory: /data/owner/owner-a",
      },
    },
    members: [
      {
        clientUserMessageId: "direct-message",
        body: "direct body",
        dispatchMode: "queue",
        requestedDispatchMode: "steer",
        createdAt: "2026-11-08T00:00:00.000Z",
      },
    ],
    createdAt: "2026-11-08T00:00:00.000Z",
  };
  const directEcho: TimelineItem = {
    ...echo,
    body: directAttempt.inputText,
    clientUserMessageId: directAttempt.wireRequestId,
  };

  const projected = projectUserMessageEcho({
    item: directEcho,
    attempts: [directAttempt],
    queuedMessages: [],
    outcomes: [
      {
        version: 1,
        clientUserMessageId: "direct-message",
        targetKind: "agent",
        targetId: "owner-a",
        projectId: "project-a",
        body: "direct body",
        dispatchMode: "steer",
        requestedDispatchMode: "steer",
        outcome: "accepted",
        turnId: "turn-direct",
        createdAt: "2026-11-08T00:00:00.000Z",
      },
    ],
    timelineItems: [],
  });

  expect(projected).toMatchObject([
    {
      id: "direct-message",
      body: "direct body",
      deliveryStatus: "sent",
      dispatchMode: "steer",
    },
  ]);
});

test.each(["removed", "superseded"] as const)(
  "does not fall through when a direct Owner attempt was %s",
  (state) => {
    const directAttempt: PersistedUserMessageAttemptV1 = {
      version: 1,
      wireRequestId: "direct-message",
      targetKind: "agent",
      targetId: "owner-a",
      projectId: "project-a",
      conversationId: "owner-a-conversation",
      threadId: "thread-a",
      inputText: "user: direct body",
      members: [
        {
          clientUserMessageId: "direct-message",
          body: "direct body",
          dispatchMode: "queue",
          requestedDispatchMode: "steer",
          createdAt: "2026-11-08T00:00:00.000Z",
        },
      ],
      createdAt: "2026-11-08T00:00:00.000Z",
    };
    const directEcho: TimelineItem = {
      ...echo,
      id: "late-direct-provider-item",
      body: directAttempt.inputText,
      clientUserMessageId: directAttempt.wireRequestId,
    };
    const projected = projectUserMessageEcho({
      item: directEcho,
      attempts: [directAttempt],
      queuedMessages:
        state === "superseded"
          ? [
              {
                version: 1,
                clientUserMessageId: "direct-message",
                targetKind: "agent",
                targetId: "owner-a",
                projectId: "project-a",
                conversationId: "owner-a-conversation",
                threadId: "thread-a",
                body: "direct body",
                dispatchMode: "queue",
                requestedDispatchMode: "steer",
                createdAt: "2026-11-08T00:00:00.000Z",
                latestAttemptId: "retry-wire",
                outcomeUnknown: true,
              },
            ]
          : [],
      outcomes: [],
      timelineItems: [
        {
          id: "direct-message",
          kind: "message",
          authorKind: "user",
          authorLabel: "User",
          body: "direct body",
          createdAt: "2026-11-08T00:00:00.000Z",
          deliveryStatus: "uncertain",
          clientUserMessageId: "direct-message",
          ...(state === "superseded"
            ? { itemId: "retry-item", turnId: "retry-turn" }
            : {}),
        },
      ],
    });

    expect(projected).toEqual([]);
  },
);

test.each(["current", "superseded"] as const)(
  "preserves random-wire singleton %s attempt filtering",
  (state) => {
    const singleton: PersistedUserMessageAttemptV1 = {
      version: 1,
      wireRequestId: "random-wire",
      targetKind: "agent",
      targetId: "owner-a",
      projectId: "project-a",
      conversationId: "owner-a-conversation",
      threadId: "thread-a",
      inputText: "user: singleton body",
      members: [
        {
          clientUserMessageId: "singleton-message",
          body: "singleton body",
          dispatchMode: "queue",
          createdAt: "2026-11-08T00:00:00.000Z",
        },
      ],
      createdAt: "2026-11-08T00:00:00.000Z",
    };
    const singletonEcho: TimelineItem = {
      ...echo,
      body: singleton.inputText,
      clientUserMessageId: singleton.wireRequestId,
    };
    const projected = projectUserMessageEcho({
      item: singletonEcho,
      attempts: [singleton],
      queuedMessages: [
        {
          version: 1,
          clientUserMessageId: "singleton-message",
          targetKind: "agent",
          targetId: "owner-a",
          projectId: "project-a",
          conversationId: "owner-a-conversation",
          threadId: "thread-a",
          body: "singleton body",
          dispatchMode: "queue",
          createdAt: "2026-11-08T00:00:00.000Z",
          latestAttemptId:
            state === "current" ? singleton.wireRequestId : "new-wire",
          outcomeUnknown: true,
        },
      ],
      outcomes: [],
      timelineItems: [],
    });

    if (state === "current") {
      expect(projected).toMatchObject([
        { id: "singleton-message", body: "singleton body" },
      ]);
    } else {
      expect(projected).toEqual([]);
    }
  },
);
