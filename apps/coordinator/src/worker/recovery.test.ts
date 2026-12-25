import { expect, test, vi } from "vitest";
import type { Agent, PersistedWorkerV1, Project } from "@ownerflow/shared";
import { WorkerRecoveryController } from "./recovery";
import type { WorkerRecoveryControllerHost } from "./recovery";
import { createWorker, createWorkerAgent } from "./state";
import type { JsonRecord } from "../support/json";
import type { WorkerRuntimeUpdate } from "./controller";

const persistedWorker: PersistedWorkerV1 = {
  id: "worker-a",
  clientCreateWorkerId: "worker-a-create",
  ownerId: "owner-a",
  name: "Alice",
  task: "Fix the feature",
  prompt: "Work carefully.",
  presetId: "implementation-worker",
  model: "gpt-5",
  threadId: "thread-worker-a",
  workspaceAccess: "workspace-write",
  createdAt: "2026-11-01T00:00:00.000Z",
};

const owner: Agent = {
  id: "owner-a",
  kind: "owner",
  name: "Owner",
  prompt: "Coordinate the work.",
  status: "Idle",
  origin: "live",
  conversationId: "owner-a-conversation",
  branch: "owner/owner-a",
  worktreePath: "/work/owner-a",
  threadId: "thread-owner-a",
};

const project: Project = {
  id: "project-a",
  name: "Project A",
  repoPath: "/work/project-a",
  origin: "live",
  badge: "Live",
  selection: { kind: "empty" },
  memory: [],
  expandedFolderIds: [],
  conversations: [],
  agents: [
    owner,
    createWorkerAgent(createWorker(persistedWorker), owner, "Recovery failed"),
  ],
  workers: [createWorker(persistedWorker)],
  ownerRequests: [],
};

test("rejects an over-limit persisted Worker override before recovery activation", async () => {
  const getProject = vi.fn();
  const acquireWorkerRecoveryTransport = vi.fn();
  const host = {
    getProject,
    acquireWorkerRecoveryTransport,
  } as unknown as WorkerRecoveryControllerHost;
  await expect(
    new WorkerRecoveryController(host).resumeWorker("project-a", {
      ...persistedWorker,
      modelAutoCompactTokenLimit: 1_000_001,
    }),
  ).rejects.toThrow(
    "modelAutoCompactTokenLimit must be an integer from 1 to 1000000",
  );
  expect(getProject).not.toHaveBeenCalled();
  expect(acquireWorkerRecoveryTransport).not.toHaveBeenCalled();
});

test("cold start resumes Worker metadata without persisting lifecycle status", async () => {
  const updates: WorkerRuntimeUpdate[] = [];
  let resumedInstructions = "";
  let resumedRoots: string[] = [];
  const host: WorkerRecoveryControllerHost = {
    getProject: () => project,
    getOwner: () => owner,
    prepareWorkerArtifactStaging: async () => "/data/staging/worker-a",
    prepareWorkerTemporaryDocuments: async () => "/data/temp/worker-a",
    isShuttingDown: () => false,
    beginProjectOperation: (projectId) => ({
      projectId,
      promise: Promise.resolve(),
    }),
    finishProjectOperation: () => undefined,
    acquireWorkerRecoveryTransport: async () => ({
      isCurrent: () => true,
      discardExistingMcpBinding: () => undefined,
      prepareMcpBinding: () => ({
        register: () => undefined,
        discard: () => undefined,
      }),
      resumeThread: async ({
        threadId,
        developerInstructions,
        runtimeWorkspaceRoots,
      }) => {
        resumedInstructions = developerInstructions;
        resumedRoots = runtimeWorkspaceRoots;
        return {
          threadId,
          thread: {
            id: threadId,
            status: { type: "idle" },
            turns: [],
          },
        };
      },
    }),
    updateWorkerRuntime: async (_projectId, _workerId, values) => {
      updates.push(values);
      return true;
    },
    applyWorkerThreadSnapshot: () => undefined,
    interruptWorkerOperation: async () => undefined,
    waitForWorkerTurnTerminal: async () => undefined,
  };

  await new WorkerRecoveryController(host).resumeWorker(
    "project-a",
    persistedWorker,
    { forceRecovery: true, coldStart: true },
  );

  expect(updates[0]).toMatchObject({
    threadId: persistedWorker.threadId,
    developerContext: { provenance: "legacy-resume" },
  });
  expect(updates[0]).not.toHaveProperty("status");
  expect(updates[0]).not.toHaveProperty("writeLeaseStatus");
  expect(resumedInstructions).toContain("/data/temp/worker-a");
  expect(resumedInstructions).toContain("Do not commit or");
  expect(resumedRoots).toContain("/data/temp/worker-a");
});

test("cold start interrupts a restored active turn", async () => {
  const updates: WorkerRuntimeUpdate[] = [];
  const calls: string[] = [];
  const host: WorkerRecoveryControllerHost = {
    getProject: () => project,
    getOwner: () => owner,
    prepareWorkerArtifactStaging: async () => "/data/staging/worker-a",
    prepareWorkerTemporaryDocuments: async () => "/data/temp/worker-a",
    isShuttingDown: () => false,
    beginProjectOperation: (projectId) => ({
      projectId,
      promise: Promise.resolve(),
    }),
    finishProjectOperation: () => undefined,
    acquireWorkerRecoveryTransport: async () => ({
      isCurrent: () => true,
      discardExistingMcpBinding: () => undefined,
      prepareMcpBinding: () => ({
        register: () => undefined,
        discard: () => undefined,
      }),
      resumeThread: async ({ threadId }) => ({
        threadId,
        thread: {
          id: threadId,
          status: { type: "active" },
          turns: [{ id: "turn-active", status: "inProgress", items: [] }],
        },
      }),
    }),
    updateWorkerRuntime: async (_projectId, _workerId, values) => {
      updates.push(values);
      return true;
    },
    applyWorkerThreadSnapshot: () => undefined,
    interruptWorkerOperation: async (workerId) => {
      calls.push("interrupt:" + workerId);
      return undefined;
    },
    waitForWorkerTurnTerminal: async (_projectId, workerId, turnId) => {
      calls.push("wait:" + workerId + ":" + turnId);
    },
  };

  await new WorkerRecoveryController(host).resumeWorker(
    "project-a",
    persistedWorker,
    { forceRecovery: true, coldStart: true },
  );

  expect(calls).toEqual(["interrupt:worker-a", "wait:worker-a:turn-active"]);
  expect(updates[0]).not.toHaveProperty("status");
  expect(updates[0]).not.toHaveProperty("writeLeaseStatus");
});

test("cold start uses the idle App Server snapshot without storing status", async () => {
  const updates: WorkerRuntimeUpdate[] = [];
  const snapshots: JsonRecord[] = [];
  const worker: PersistedWorkerV1 = {
    ...persistedWorker,
    developerContext: {
      developerInstructions:
        "Historical Worker prompt\n\nArtifact staging directory:\n/legacy/artifacts/staging/worker-a",
      provenance: "thread-start",
    },
  };
  let resumedInstructions = "";
  let resumedRoots: string[] = [];
  const host: WorkerRecoveryControllerHost = {
    getProject: () => project,
    getOwner: () => owner,
    prepareWorkerArtifactStaging: async () => "/data/staging/worker-a",
    prepareWorkerTemporaryDocuments: async () => "/data/temp/worker-a",
    isShuttingDown: () => false,
    beginProjectOperation: (projectId) => ({
      projectId,
      promise: Promise.resolve(),
    }),
    finishProjectOperation: () => undefined,
    acquireWorkerRecoveryTransport: async () => ({
      isCurrent: () => true,
      discardExistingMcpBinding: () => undefined,
      prepareMcpBinding: () => ({
        register: () => undefined,
        discard: () => undefined,
      }),
      resumeThread: async ({
        threadId,
        developerInstructions,
        runtimeWorkspaceRoots,
      }) => {
        resumedInstructions = developerInstructions;
        resumedRoots = runtimeWorkspaceRoots;
        return {
          threadId,
          thread: { id: threadId, status: { type: "idle" }, turns: [] },
        };
      },
    }),
    updateWorkerRuntime: async (_projectId, _workerId, values) => {
      updates.push(values);
      return true;
    },
    applyWorkerThreadSnapshot: (_projectId, _workerId, thread) =>
      snapshots.push(thread),
    interruptWorkerOperation: async () => {
      throw new Error("Unexpected interrupt");
    },
    waitForWorkerTurnTerminal: async () => {
      throw new Error("Unexpected terminal wait");
    },
  };

  await new WorkerRecoveryController(host).resumeWorker("project-a", worker, {
    forceRecovery: true,
    coldStart: true,
  });

  expect(snapshots[0]?.status).toEqual({ type: "idle" });
  expect(updates[0]).not.toHaveProperty("status");
  expect(updates[0]).not.toHaveProperty("writeLeaseStatus");
  expect(resumedInstructions).toContain("Historical Worker prompt");
  expect(resumedInstructions).toContain(
    "Artifact staging directory:\n/data/staging/worker-a",
  );
  expect(resumedInstructions).not.toContain(
    "/legacy/artifacts/staging/worker-a",
  );
  expect(resumedInstructions).toContain("/data/temp/worker-a");
  expect(resumedInstructions).toContain("Do not commit or");
  expect(resumedInstructions).not.toContain(
    "You are a worker that is assigned",
  );
  expect(resumedRoots).toContain("/data/temp/worker-a");
  expect(updates[0]).not.toHaveProperty("developerContext");
});
