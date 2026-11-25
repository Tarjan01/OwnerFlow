import type {
  PersistedOwnerV1,
  PersistedProjectV1,
  PersistedWorkerV1,
} from "@ownerflow/shared";
import { expect, test } from "vitest";
import { createLiveProjectSkeleton } from "./state";

function owner(id: string, branch: string): PersistedOwnerV1 {
  return {
    id,
    clientCreateOwnerId: "create-" + id,
    name: id,
    prompt: "Owner profile",
    model: "gpt-6.1-sol",
    branch,
    worktreePath: "/work/" + id,
    threadId: "thread-" + id,
    worktreeOrigin: "created",
  };
}

function worker(id: string, ownerId: string): PersistedWorkerV1 {
  return {
    id,
    clientCreateWorkerId: "create-" + id,
    ownerId,
    name: id,
    task: "Implement a task",
    prompt: "Worker profile",
    presetId: "implementation-worker",
    model: "gpt-6.1-sol",
    threadId: "thread-" + id,
    workspaceAccess: "workspace-write",
    createdAt: "2026-11-21T00:00:00.000Z",
  };
}

test("hydrates multiple Owners and keeps each Worker under its persisted Owner ID", () => {
  const persisted: PersistedProjectV1 = {
    id: "project-a",
    name: "Project",
    repoRoot: "/work/project",
    gitCommonDir: "/work/project/.git",
    baseCommit: "source-head",
    importedAt: "2026-11-21T00:00:00.000Z",
    trust: "trusted",
    owners: [
      owner("owner-a", "owner/owner-a"),
      owner("owner-b", "owner/owner-b"),
    ],
    workers: [worker("worker-a", "owner-a"), worker("worker-b", "owner-b")],
  };

  const project = createLiveProjectSkeleton(persisted);

  expect(
    project.agents
      .filter((agent) => agent.kind === "owner")
      .map((agent) => agent.id),
  ).toEqual(["owner-a", "owner-b"]);
  expect(
    project.agents.find((agent) => agent.id === "worker-a")?.parentOwnerId,
  ).toBe("owner-a");
  expect(
    project.agents.find((agent) => agent.id === "worker-b")?.parentOwnerId,
  ).toBe("owner-b");
  expect(
    project.conversations
      .filter((conversation) => conversation.kind === "owner")
      .map((conversation) => conversation.agentId),
  ).toEqual(["owner-a", "owner-b"]);
});

test("hydrates a persisted project default branch", () => {
  const persisted: PersistedProjectV1 = {
    id: "project-default-branch",
    name: "Project",
    repoRoot: "/work/project",
    gitCommonDir: "/work/project/.git",
    importedAt: "2026-11-21T00:00:00.000Z",
    trust: "trusted",
    owners: [],
    defaultBranch: "release/next",
  };

  expect(createLiveProjectSkeleton(persisted).defaultBranch).toBe(
    "release/next",
  );
  expect(
    createLiveProjectSkeleton({ ...persisted, defaultBranch: undefined })
      .defaultBranch,
  ).toBeUndefined();
});
