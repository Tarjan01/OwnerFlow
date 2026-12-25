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

test("restores Owner and Worker auto-compact overrides without cross-agent leakage", () => {
  const ownerRecord = {
    ...owner("owner-compact", "owner/owner-compact"),
    modelAutoCompactTokenLimit: 310_000,
  };
  const workerRecord = {
    ...worker("worker-compact", ownerRecord.id),
    modelAutoCompactTokenLimit: 95_000,
  };
  const project = createLiveProjectSkeleton({
    id: "project-compact",
    name: "Project",
    repoRoot: "/work/project",
    gitCommonDir: "/work/project/.git",
    importedAt: "2026-11-21T00:00:00.000Z",
    trust: "trusted",
    owners: [ownerRecord],
    workers: [workerRecord],
  });

  expect(
    project.agents.find((entry) => entry.id === ownerRecord.id),
  ).toMatchObject({
    kind: "owner",
    modelAutoCompactTokenLimit: 310_000,
  });
  expect(
    project.agents.find((entry) => entry.id === workerRecord.id),
  ).toMatchObject({
    kind: "worker",
    modelAutoCompactTokenLimit: 95_000,
  });
  expect(project.workers?.[0]?.modelAutoCompactTokenLimit).toBe(95_000);
});

test("does not hydrate a Worker whose persisted auto-compact limit is over the shared cap", () => {
  expect(() =>
    createLiveProjectSkeleton({
      id: "project-invalid-limit",
      name: "Project",
      repoRoot: "/work/project",
      gitCommonDir: "/work/project/.git",
      importedAt: "2026-11-21T00:00:00.000Z",
      trust: "trusted",
      owners: [owner("owner-invalid-limit", "owner/invalid")],
      workers: [
        {
          ...worker("worker-invalid-limit", "owner-invalid-limit"),
          modelAutoCompactTokenLimit: 1_000_001,
        },
      ],
    }),
  ).toThrow("modelAutoCompactTokenLimit must be an integer from 1 to 1000000");
});

test("hydrates source checkout origin and path for Owners and their Workers", () => {
  const directOwner: PersistedOwnerV1 = {
    ...owner("owner-source", ""),
    worktreePath: "/work/project",
    worktreeOrigin: "source",
    sourceBaselineHead: null,
  };
  const persisted: PersistedProjectV1 = {
    id: "project-source",
    name: "Project",
    repoRoot: "/work/project",
    gitCommonDir: "/work/project/.git",
    importedAt: "2026-11-21T00:00:00.000Z",
    trust: "trusted",
    owners: [directOwner],
    workers: [worker("worker-source", directOwner.id)],
  };

  const project = createLiveProjectSkeleton(persisted);

  expect(
    project.agents.find((agent) => agent.id === directOwner.id),
  ).toMatchObject({
    worktreeOrigin: "source",
    worktreePath: "/work/project",
  });
  expect(
    project.agents.find((agent) => agent.id === "worker-source"),
  ).toMatchObject({
    worktreeOrigin: "source",
    worktreePath: "/work/project",
  });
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

test("hydrates only completed persisted compaction markers into Owner history", () => {
  const completedMarker = {
    clientCompactionId: "completed",
    itemId: "completed-marker",
    providerItemId: "provider-completed",
    ownerId: "owner-a",
    threadId: "thread-owner-a",
    createdAt: "2026-11-21T00:00:00.000Z",
    completed: true as const,
  };
  const incompleteMarker = {
    clientCompactionId: "incomplete",
    itemId: "incomplete-marker",
    providerItemId: "provider-incomplete",
    ownerId: "owner-a",
    threadId: "thread-owner-a",
    createdAt: "2026-11-21T00:00:00.000Z",
  };
  const persisted: PersistedProjectV1 = {
    id: "project-a",
    name: "Project",
    repoRoot: "/work/project",
    gitCommonDir: "/work/project/.git",
    importedAt: "2026-11-21T00:00:00.000Z",
    trust: "trusted",
    owners: [owner("owner-a", "owner/owner-a")],
    compactionMarkers: [incompleteMarker, completedMarker],
  };

  const project = createLiveProjectSkeleton(persisted);

  expect(
    project.conversations[0]?.timelineItems?.map((item) => item.id),
  ).toEqual(["completed-marker"]);
  expect(persisted.compactionMarkers).toEqual([
    incompleteMarker,
    completedMarker,
  ]);
});
