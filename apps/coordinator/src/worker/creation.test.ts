import type { Agent, Project, WorkerPreset } from "@ownerflow/shared";
import { expect, test, vi } from "vitest";
import {
  WorkerCreationController,
  type WorkerCreationControllerHost,
} from "./creation";

test("removes an unpersisted Worker's temporary documents after thread-start failure", async () => {
  const owner = {
    id: "owner-a",
    kind: "owner",
    name: "Owner",
    prompt: "Coordinate work.",
    model: "gpt-5",
    status: "Idle",
    origin: "live",
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    worktreeOrigin: "source",
    worktreePath: "/work/project-a",
  } as Agent;
  const project = {
    id: "project-a",
    name: "Project A",
    repoPath: "/work/project-a",
    repoRoot: "/work/project-a",
    gitCommonDir: "/work/project-a/.git",
    agents: [owner],
    workers: [],
    conversations: [],
    memory: [],
    expandedFolderIds: [],
    ownerRequests: [],
  } as unknown as Project;
  const preset = {
    recordId: "preset-a",
    name: "Review Worker",
    model: "gpt-5",
    effort: "medium",
    prompt: "Review the requested change.",
    workspaceAccess: "workspace-write",
    origin: "seed",
    seedId: "review-worker",
    createdAt: "2026-11-08T00:00:00.000Z",
    updatedAt: "2026-11-08T00:00:00.000Z",
  } as WorkerPreset;
  let startedThreadInput:
    | {
        cwd: string;
        developerInstructions: string;
        runtimeWorkspaceRoots: string[];
      }
    | undefined;
  const removeWorkerTemporaryDocuments = vi.fn(async () => undefined);
  const host = {
    assertAcceptingRequests: vi.fn(),
    assertProjectLifecycleAllowsMutation: vi.fn(),
    getPersistedWorkerByCreateId: vi.fn(() => undefined),
    getWorkerSnapshot: vi.fn(() => undefined),
    getProject: vi.fn(() => project),
    getOwner: vi.fn(() => owner),
    getWorkerPreset: vi.fn(async () => preset),
    createPendingWorkerPresetDraft: vi.fn(async () => ({}) as never),
    resolveWorkerSettings: vi.fn(() => ({ model: "gpt-5", effort: "medium" })),
    allocateWorkerName: vi.fn(() => ({ name: "Worker", release: vi.fn() })),
    prepareWorkerArtifactStaging: vi.fn(async () => "/data/staging/worker-a"),
    removeWorkerArtifactStaging: vi.fn(async () => undefined),
    prepareWorkerTemporaryDocuments: vi.fn(async () => "/data/temp/worker-a"),
    removeWorkerTemporaryDocuments,
    beginProjectOperation: vi.fn((projectId: string) => ({
      projectId,
      promise: Promise.resolve(),
    })),
    finishProjectOperation: vi.fn(),
    acquireWorkerCreationTransport: vi.fn(async () => ({
      isCurrent: () => true,
      prepareMcpBinding: () => undefined,
      startThread: async (input: {
        cwd: string;
        developerInstructions: string;
        runtimeWorkspaceRoots: string[];
      }) => {
        startedThreadInput = input;
        throw new Error("thread startup failed");
      },
      unsubscribeThread: vi.fn(async () => undefined),
    })),
    persistCreatedWorker: vi.fn(async () => undefined),
    publishCreatedWorker: vi.fn(() => project),
    applyWorkerThreadSnapshot: vi.fn(),
    updateWorkerRuntime: vi.fn(async () => true),
    dispatchWorkerUserMessage: vi.fn(),
    dispatchCreatedWorkerMessage: vi.fn(async () => undefined),
    enqueueWorkerMessageToOwner: vi.fn(async () => undefined),
    refreshProjectGitStatus: vi.fn(async () => project),
    createDeferredPromise: <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      return { promise, resolve, reject };
    },
    now: () => new Date("2026-11-08T00:00:00.000Z"),
    log: vi.fn(async () => undefined),
  } as unknown as WorkerCreationControllerHost;
  const controller = new WorkerCreationController(host);

  await expect(
    controller.createWorker("project-a", owner.id, {
      clientCreateWorkerId: "create-worker-a",
      task: "Review the change",
      message: "Inspect the diff",
      preset: preset.name,
    }),
  ).rejects.toThrow("thread startup failed");

  expect(startedThreadInput?.developerInstructions).toContain(
    "/data/temp/worker-a",
  );
  expect(startedThreadInput?.developerInstructions).toContain(
    "Do not commit or",
  );
  expect(startedThreadInput?.runtimeWorkspaceRoots).toContain(
    "/data/temp/worker-a",
  );
  expect(startedThreadInput?.cwd).toBe("/work/project-a");
  expect(startedThreadInput?.runtimeWorkspaceRoots).toContain(
    "/work/project-a",
  );
  expect(removeWorkerTemporaryDocuments).toHaveBeenCalledWith(
    "project-a",
    owner.id,
    expect.stringMatching(/^worker-/),
  );
  expect(host.persistCreatedWorker).not.toHaveBeenCalled();
});

test("rejects an over-limit Worker override before resolving project or preset", async () => {
  const host = {
    assertAcceptingRequests: vi.fn(),
  } as unknown as WorkerCreationControllerHost;

  expect(() =>
    new WorkerCreationController(host).createWorker("project-a", "owner-a", {
      clientCreateWorkerId: "over-limit-worker",
      task: "Implement",
      message: "Start",
      custom: "Custom Worker",
      model: "fixture-model",
      effort: "medium",
      systemPrompt: "Prompt",
      workspaceAccess: "read-only",
      modelAutoCompactTokenLimit: 1_000_001,
    }),
  ).toThrow("modelAutoCompactTokenLimit must be an integer from 1 to 1000000");
  expect(host.assertAcceptingRequests).toHaveBeenCalledTimes(1);
});
