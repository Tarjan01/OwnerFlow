import type { Agent, PersistedOwnerV1, Project } from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OwnerCreationController,
  type OwnerCreationControllerHost,
} from "./creation";

vi.mock("../git/repository", () => ({
  addManagedWorktree: vi.fn(async () => {}),
  inspectManagedWorktree: vi.fn(),
  removeManagedWorktree: vi.fn(),
  GitError: class GitError extends Error {},
}));

let dataDirectory: string;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (dataDirectory) await rm(dataDirectory, { recursive: true, force: true });
});

test("creates an Owner with empty static instructions and defers cycle snapshot until dispatch", async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-creation-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  const project = {
    id: "project-a",
    name: "Project",
    repoPath: "/work/project",
    gitCommonDir: "/work/project/.git",
    baseCommit: "base",
    agents: [],
  } as unknown as Project;
  let persisted: PersistedOwnerV1 | undefined;
  const startThread = vi.fn(async (_input: unknown) => ({
    threadId: "thread-a",
    thread: { id: "thread-a" },
  }));
  const host: OwnerCreationControllerHost = {
    getProject: () => project,
    getPersistedProject: () => ({
      repoRoot: project.repoPath,
      gitCommonDir: project.gitCommonDir!,
    }),
    findPersistedOwnerByCreateId: () => undefined,
    resolveCreateOwnerSettings: (model, effort) => ({
      model,
      effort: effort ?? "medium",
    }),
    resolveOwnerEffort: () => "medium",
    assertProjectLifecycleAllowsMutation: () => {},
    beginProjectOperation: () => ({
      projectId: project.id,
      promise: Promise.resolve(),
    }),
    finishProjectOperation: () => {},
    acquireAppServer: async () => ({
      writeWorktreeTrust: async () => {},
      readWorktreeTrustLevel: async () => "trusted",
      startThread,
      unsubscribeThread: async () => {},
    }),
    createOwnerMcpBinding: () => undefined,
    persistCreatedOwner: async ({ owner }) => {
      persisted = owner;
    },
    publishCreatedOwner: ({ owner }) => ({
      project,
      owner: {
        ...owner,
        kind: "owner",
        status: "Idle",
        origin: "live",
        conversationId: "conversation-a",
      } as Agent,
    }),
    applyOwnerThreadSnapshot: () => {},
    refreshProjectGitStatus: async () => undefined,
    createDeferredPromise: <Value>() => {
      let resolve!: (value: Value) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      return { promise, resolve, reject };
    },
    log: async () => {},
  };
  const response = await new OwnerCreationController(host).createOwner(
    project.id,
    {
      clientCreateOwnerId: "create-a",
      name: "Backend Owner",
      prompt: "Owner profile",
      model: "gpt-6.1-sol",
    },
  );
  expect(response.owner.threadId).toBe("thread-a");
  expect(startThread).toHaveBeenCalledWith(
    expect.objectContaining({ developerInstructions: "" }),
  );
  expect(persisted?.developerContext).toEqual({
    developerInstructions: "",
    provenance: "thread-start",
  });
  expect(persisted?.contextLifecycle).toBeUndefined();
});
