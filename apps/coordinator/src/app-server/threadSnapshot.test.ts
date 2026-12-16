import { describe, expect, test } from "vitest";
import type {
  Agent,
  Conversation,
  Message,
  Project,
  TimelineActionItem,
  TimelineItem,
} from "@ownerflow/shared";
import { createWorkerConversation } from "../project/state";
import {
  projectThreadSnapshot,
  type ThreadSnapshotInput,
} from "./threadSnapshot";
import { projectTurnSnapshot } from "./turnSnapshot";

function snapshotInput(): ThreadSnapshotInput {
  const agent: Agent = {
    id: "owner",
    kind: "owner",
    name: "Owner",
    prompt: "",
    status: "Idle",
    origin: "live",
    conversationId: "conversation",
    threadId: "thread",
  };
  const project: Project = {
    id: "project",
    name: "Project",
    repoPath: "/project",
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [agent],
    ownerRequests: [],
  };
  return {
    project,
    agent,
    thread: { status: { type: "idle" }, turns: [] },
    recoveryFailed: false,
    now: () => new Date("2026-01-01T00:00:00Z"),
    compactionMarkers: [],
    pendingCompaction: false,
    queuedClientUserMessageIds: new Set<string>(),
    isRejectedCompactionItem: () => false,
    attributeMessage: (item) => item,
  };
}

describe("projectThreadSnapshot", () => {
  test("preserves trusted message times and leaves unknown history times absent", () => {
    const input = snapshotInput();
    const providerTime = "2026-01-01T00:01:00.000Z";
    const liveReceiptTime = "2026-01-01T00:02:00.000Z";
    const earlierTime = "2026-01-01T00:00:00.000Z";
    const existingProviderMessage: Message = {
      id: "provider-time",
      kind: "message",
      authorKind: "owner",
      authorLabel: "Owner",
      body: "Provider timestamp",
      createdAt: earlierTime,
      timestamp: earlierTime,
      deliveryStatus: "sent",
    };
    const existingLiveReceipt: Message = {
      ...existingProviderMessage,
      id: "live-receipt",
      body: "First live receipt",
      timestamp: liveReceiptTime,
    };
    const conversation: Conversation = {
      id: input.agent.conversationId,
      kind: "owner",
      title: "Owner",
      origin: "live",
      agentId: input.agent.id,
      messages: [existingProviderMessage, existingLiveReceipt],
      timelineItems: [existingProviderMessage, existingLiveReceipt],
    };
    input.project.conversations = [conversation];
    input.thread = {
      status: { type: "active" },
      turns: [
        {
          id: "turn",
          status: "inProgress",
          items: [
            {
              id: "provider-time",
              type: "agentMessage",
              text: "Provider timestamp",
              timestamp: providerTime,
            },
            {
              id: "live-receipt",
              type: "agentMessage",
              text: "First live receipt",
            },
            {
              id: "unknown-time",
              type: "agentMessage",
              text: "No timestamp available",
            },
          ],
        },
      ],
    };

    const result = projectThreadSnapshot(input);
    const messages = result.project.conversations[0]?.timelineItems ?? [];
    expect(messages.find((item) => item.id === "provider-time")).toMatchObject({
      timestamp: providerTime,
    });
    expect(messages.find((item) => item.id === "live-receipt")).toMatchObject({
      timestamp: liveReceiptTime,
    });
    expect(
      messages.find((item) => item.id === "unknown-time"),
    ).not.toHaveProperty("timestamp");
    expect(result.project.agents[0]?.activeTurnStartedAt).toBeUndefined();
  });

  test("restores provider start time for an already-running turn", () => {
    const input = snapshotInput();
    const startedAt = "2026-01-01T00:03:00.000Z";
    input.thread = {
      status: { type: "active" },
      turns: [
        {
          id: "running-turn",
          status: "inProgress",
          startedAt: Date.parse(startedAt) / 1000,
          items: [],
        },
      ],
    };

    const result = projectThreadSnapshot(input);

    expect(result.project.agents[0]).toMatchObject({
      activeTurnId: "running-turn",
      activeTurnStartedAt: startedAt,
    });
  });

  test("preserves approval actions omitted from the provider thread snapshot", () => {
    const input = snapshotInput();
    const agent: Agent = {
      ...input.agent,
      kind: "worker",
      status: "Action required",
      activeTurnId: "turn",
    };
    const conversation = createWorkerConversation(
      agent.conversationId,
      agent.name,
      agent.id,
    );
    const approval: TimelineActionItem = {
      kind: "action",
      actionKind: "item/commandExecution/requestApproval",
      id: "1",
      status: "pending",
      title: "Command approval",
      threadId: agent.threadId ?? "",
      turnId: "turn",
      itemId: "command-item",
      startedAtMs: 1,
      reason: null,
      command: "pnpm test",
      cwd: "/project",
    };
    input.agent = agent;
    input.project = {
      ...input.project,
      agents: [agent],
      conversations: [
        { ...conversation, timelineItems: [approval], messages: [] },
      ],
    };
    input.thread = {
      status: { type: "active", activeFlags: ["waitingOnApproval"] },
      turns: [
        {
          id: "turn",
          status: "inProgress",
          items: [
            {
              id: "command-item",
              type: "commandExecution",
              command: "pnpm test",
              cwd: "/project",
              status: "inProgress",
            },
          ],
        },
      ],
    };

    const result = projectThreadSnapshot(input);
    const timelineItems = result.project.conversations[0]?.timelineItems ?? [];

    expect(timelineItems).toContainEqual(approval);
    expect(timelineItems.map((item) => item.id)).toEqual(["command-item", "1"]);
    expect(result.project.agents[0]).toMatchObject({
      status: "Action required",
      activeTurnId: "turn",
    });
  });

  test("keeps an error for the current active turn", () => {
    const input = snapshotInput();
    input.thread = {
      status: { type: "active" },
      turns: [{ id: "turn", status: "inProgress", items: [] }],
    };
    input.terminalError = {
      turnId: "turn",
      phase: "pending",
      message: "failed",
    };

    const result = projectThreadSnapshot(input);

    expect(result.terminalError).toEqual(input.terminalError);
    expect(result.project.agents[0]).toMatchObject({
      status: "Error",
      activeTurnId: "turn",
      runtimeError: "failed",
    });
    expect(input.project.agents[0].status).toBe("Idle");
  });

  test("restores attributed messages and compaction markers without duplicates", () => {
    const input = snapshotInput();
    input.thread = {
      status: { type: "idle" },
      turns: [
        {
          id: "turn",
          status: "completed",
          items: [
            {
              id: "message",
              type: "userMessage",
              content: [{ text: "hello" }],
            },
            { id: "image", type: "imageView", path: "/tmp/image.png" },
            { id: "provider-compaction", type: "contextCompaction" },
            {
              id: "provider-incomplete-compaction",
              type: "contextCompaction",
            },
          ],
        },
      ],
    };
    input.compactionMarkers = [
      {
        clientCompactionId: "compact",
        itemId: "marker",
        providerItemId: "provider-compaction",
        ownerId: "owner",
        threadId: "thread",
        createdAt: "2026-01-01T00:00:00Z",
        completed: true,
      },
      {
        clientCompactionId: "incomplete-compact",
        itemId: "incomplete-marker",
        providerItemId: "provider-incomplete-compaction",
        ownerId: "owner",
        threadId: "thread",
        createdAt: "2026-01-01T00:00:00Z",
      },
    ];
    input.attributeMessage = (item) =>
      item.kind === "message"
        ? { ...item, authorKind: "worker", authorLabel: "Worker Alice" }
        : item;

    const result = projectThreadSnapshot(input);
    const conversation = result.project.conversations[0];

    expect(conversation.messages).toMatchObject([
      { id: "message", turnId: "turn", authorKind: "worker", body: "hello" },
    ]);
    expect(conversation.timelineItems?.map((item) => item.id)).toEqual([
      "message",
      "image",
      "marker",
    ]);
    expect(conversation.timelineItems?.[1]).toMatchObject({
      title: "Viewed Image",
      body: "/tmp/image.png",
    });
    expect(result.project.selection).toEqual({
      kind: "conversation",
      conversationId: "conversation",
    });
  });
});

test("preserves unresolved Worker actions across a thread snapshot rebuild", () => {
  const input = snapshotInput();
  const agent: Agent = {
    ...input.agent,
    id: "worker",
    kind: "worker",
    name: "Worker",
    conversationId: "worker-conversation",
    threadId: "worker-thread",
    status: "Action required",
  };
  const pendingAction: TimelineItem = {
    kind: "action",
    id: "request-1",
    actionKind: "item/commandExecution/requestApproval",
    status: "pending",
    title: "Command approval",
    threadId: "worker-thread",
    turnId: "worker-turn",
    itemId: "command-1",
    startedAtMs: 1,
    command: "curl https://example.test",
    cwd: "/worktree",
    availableDecisions: ["accept", "decline"],
  };
  const respondingAction: TimelineItem = {
    ...pendingAction,
    id: "request-2",
    status: "responding",
  };
  const resolvedAction: TimelineItem = {
    ...pendingAction,
    id: "request-3",
    status: "resolved",
  };
  const conversation = createWorkerConversation(
    agent.conversationId,
    agent.name,
    agent.id,
  );
  conversation.timelineItems = [
    pendingAction,
    respondingAction,
    resolvedAction,
  ];
  const project: Project = {
    ...input.project,
    agents: [agent],
    conversations: [conversation],
  };

  const result = projectThreadSnapshot({
    ...input,
    project,
    agent,
    thread: {
      id: agent.threadId,
      status: { type: "active", activeFlags: ["waitingOnApproval"] },
      turns: [
        {
          id: "worker-turn",
          status: "inProgress",
          items: [
            {
              id: "command-1",
              type: "commandExecution",
              command: "curl https://example.test",
              cwd: "/worktree",
              status: "inProgress",
            },
          ],
        },
      ],
    },
  });
  const items = result.project.conversations[0]?.timelineItems ?? [];

  expect(items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "request-1", status: "pending" }),
      expect.objectContaining({ id: "request-2", status: "responding" }),
    ]),
  );
  expect(items.some((item) => item.id === "request-3")).toBe(false);
});

test("a Worker failure is retained for its old turn and cleared by new output", () => {
  const input = snapshotInput();
  const agent: Agent = {
    ...input.agent,
    kind: "worker",
    activeTurnId: "new-turn",
    runtimeError: "report failed",
  };
  const conversation = createWorkerConversation(
    "conversation",
    "Worker",
    agent.id,
  );
  const project = {
    ...input.project,
    agents: [agent],
    conversations: [conversation],
  };
  const turn = {
    id: "old-turn",
    status: "inProgress",
    items: [{ id: "message", type: "agentMessage", text: "output" }],
  };
  const options = {
    project,
    agent,
    conversation,
    turn,
    recoveryFailed: false,
    now: input.now,
    terminalPersistenceFailure: {
      projectId: project.id,
      turnId: "old-turn",
      message: "report failed",
      noticeId: "notice",
    },
    canClearWorkerRuntimeError: true,
    compactionMarkers: [],
    pendingCompaction: false,
    queuedClientUserMessageIds: new Set<string>(),
    isRejectedCompactionItem: () => false,
    attributeMessage: input.attributeMessage,
  };

  const oldTurn = projectTurnSnapshot(options);
  expect(oldTurn.project.agents[0]).toMatchObject({
    status: "Error",
    runtimeError: "report failed",
    runtimeErrorNoticeId: "notice",
  });
  expect(oldTurn.clearSupersededWorkerFailure).toBe(false);

  const newTurn = projectTurnSnapshot({
    ...options,
    turn: { ...turn, id: "new-turn" },
  });
  expect(newTurn.project.agents[0]).toMatchObject({
    status: "Running",
    activeTurnId: "new-turn",
    runtimeError: undefined,
  });
  expect(newTurn.clearSupersededWorkerFailure).toBe(true);
});

test("turn snapshots omit incomplete compaction markers and retain completed history", () => {
  const input = snapshotInput();
  const conversation: Conversation = {
    id: input.agent.conversationId,
    kind: "owner" as const,
    title: input.agent.name,
    origin: "live" as const,
    agentId: input.agent.id,
    messages: [],
    timelineItems: [
      {
        kind: "activity",
        id: "incomplete-marker",
        activityType: "compaction",
        title: "Context Compacted",
        status: "completed",
      },
    ],
  };
  const project = { ...input.project, conversations: [conversation] };

  const result = projectTurnSnapshot({
    project,
    agent: input.agent,
    conversation,
    turn: {
      id: "turn",
      status: "completed",
      items: [
        { id: "provider-incomplete", type: "contextCompaction" },
        { id: "provider-completed", type: "contextCompaction" },
      ],
    },
    recoveryFailed: false,
    now: input.now,
    canClearWorkerRuntimeError: true,
    compactionMarkers: [
      {
        clientCompactionId: "incomplete",
        itemId: "incomplete-marker",
        providerItemId: "provider-incomplete",
        ownerId: "owner",
        threadId: "thread",
        createdAt: "2026-01-01T00:00:00Z",
      },
      {
        clientCompactionId: "completed",
        itemId: "completed-marker",
        providerItemId: "provider-completed",
        ownerId: "owner",
        threadId: "thread",
        createdAt: "2026-01-01T00:00:00Z",
        completed: true,
      },
    ],
    pendingCompaction: false,
    queuedClientUserMessageIds: new Set<string>(),
    isRejectedCompactionItem: () => false,
    attributeMessage: input.attributeMessage,
  });

  expect(
    result.project.conversations[0]?.timelineItems
      ?.filter(
        (item) =>
          item.kind === "activity" && item.activityType === "compaction",
      )
      .map((item) => item.id),
  ).toEqual(["completed-marker"]);
});
