import { describe, expect, test } from "vitest";
import type { Agent, Message, Project } from "@ownerflow/shared";
import { createOwnerConversation } from "../project/state";
import {
  projectThreadSnapshot,
  type ThreadSnapshotInput,
} from "./threadSnapshot";

function input(
  queuedClientUserMessageIds: ReadonlySet<string>,
): ThreadSnapshotInput {
  const agent: Agent = {
    id: "owner",
    kind: "owner",
    name: "Owner",
    prompt: "",
    status: "Running",
    origin: "live",
    conversationId: "conversation",
    threadId: "thread",
    activeTurnId: "turn",
  };
  const queued: Message = {
    id: "queued",
    clientUserMessageId: "queued",
    authorKind: "user",
    authorLabel: "User",
    kind: "message",
    body: "Queue me",
    createdAt: "2026-01-01T00:00:00.000Z",
    deliveryStatus: "queued",
    dispatchMode: "queue",
  };
  const conversation = createOwnerConversation(
    "conversation",
    "Owner",
    "owner",
  );
  conversation.timelineItems = [queued];
  conversation.messages = [queued];
  const project: Project = {
    id: "project",
    name: "Project",
    repoPath: "/project",
    origin: "live",
    badge: "Live",
    selection: { kind: "conversation", conversationId: "conversation" },
    memory: [],
    expandedFolderIds: [],
    conversations: [conversation],
    agents: [agent],
    ownerRequests: [],
  };
  return {
    project,
    agent,
    thread: {
      status: { type: "active" },
      turns: [
        {
          id: "turn",
          status: "inProgress",
          items: [{ id: "provider", type: "agentMessage", text: "Working" }],
        },
      ],
    },
    recoveryFailed: false,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    compactionMarkers: [],
    pendingCompaction: false,
    queuedClientUserMessageIds,
    isRejectedCompactionItem: () => false,
    attributeMessage: (item) => item,
  };
}

describe("projectThreadSnapshot queued messages", () => {
  test("preserves only authoritative queued items while rebuilding history", () => {
    const kept = projectThreadSnapshot(input(new Set(["queued"]))).project;
    expect(
      kept.conversations[0]?.timelineItems?.map((item) => item.id),
    ).toEqual(["provider", "queued"]);

    const removed = projectThreadSnapshot(input(new Set())).project;
    expect(
      removed.conversations[0]?.timelineItems?.map((item) => item.id),
    ).toEqual(["provider"]);
  });
});
