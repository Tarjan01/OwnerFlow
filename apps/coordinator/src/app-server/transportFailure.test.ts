import { describe, expect, test } from "vitest";
import type { Project } from "@ownerflow/shared";
import { projectTransportFailure } from "./transportFailure";

function projectFixture(): Project {
  return {
    id: "project",
    name: "Project",
    repoPath: "/project",
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [
      {
        id: "owner-conversation",
        kind: "owner",
        title: "Owner",
        origin: "live",
        messages: [],
        timelineItems: [],
      },
      {
        id: "worker-conversation",
        kind: "worker",
        title: "Worker",
        origin: "live",
        messages: [],
        timelineItems: [],
      },
    ],
    agents: [
      {
        id: "owner",
        kind: "owner",
        name: "Owner",
        prompt: "",
        status: "Running",
        origin: "live",
        conversationId: "owner-conversation",
        activeTurnId: "owner-turn",
        threadId: "owner-thread",
      },
      {
        id: "worker",
        kind: "worker",
        name: "Worker",
        prompt: "",
        status: "Running",
        origin: "live",
        conversationId: "worker-conversation",
        activeTurnId: "worker-turn",
        threadId: "worker-thread",
        parentOwnerId: "owner",
      },
    ],
    workers: [
      {
        id: "worker",
        ownerId: "owner",
        clientCreateWorkerId: "create-worker",
        name: "Worker",
        task: "task",
        prompt: "",
        presetId: "preset",
        model: "model",
        threadId: "worker-thread",
        workspaceAccess: "read-only",
        status: "Running",
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
    ownerRequests: [],
  };
}

describe("projectTransportFailure", () => {
  test("projects active agents to Error, pauses them, and reports Workers without pending sends", () => {
    const result = projectTransportFailure({
      projects: [projectFixture()],
      message: "App Server exited",
      pendingSendClientIdsByOwnerId: new Map(),
      createNoticeId: () => "notice",
    });

    expect(result.affectedProjectIds).toEqual(["project"]);
    expect(result.pausedTargets).toHaveLength(2);
    expect(result.workerNotices).toEqual([
      {
        projectId: "project",
        ownerId: "owner",
        workerId: "worker",
        messageId: "worker-error:worker:worker-turn",
      },
    ]);
    expect(result.projects[0]?.agents).toMatchObject([
      { id: "owner", status: "Error", activeTurnId: undefined },
      { id: "worker", status: "Error", activeTurnId: undefined },
    ]);
    expect(result.projects[0]?.conversations[0]?.timelineItems).toMatchObject([
      { activityType: "error", body: "App Server exited" },
    ]);
  });

  test("does not add a duplicate Worker notice when its send is already pending", () => {
    const result = projectTransportFailure({
      projects: [projectFixture()],
      message: "App Server exited",
      pendingSendClientIdsByOwnerId: new Map([["worker", "send-1"]]),
      createNoticeId: () => "notice",
    });

    expect(result.workerNotices).toEqual([]);
  });
});
