import type { Agent, Project } from "@ownerflow/shared";
import { describe, expect, test, vi } from "vitest";
import {
  OwnerDeletionController,
  type OwnerDeletionControllerHost,
} from "./deletion";

describe("owner deletion lifecycle", () => {
  test("deletes Owner and child Worker threads and bindings without stopping the shared App Server", async () => {
    const owner = {
      id: "owner-1",
      kind: "owner",
      name: "Owner",
      prompt: "",
      status: "Idle",
      origin: "live",
      conversationId: "owner-1-conversation",
      threadId: "thread-owner-1",
      worktreePath: "/work/owner-1",
      branch: "owner/owner-1",
    } as Agent;
    const workerAgent = {
      ...owner,
      id: "worker-1",
      kind: "worker",
      parentOwnerId: owner.id,
      threadId: "thread-worker-1",
    } as Agent;
    const project = {
      id: "project-1",
      agents: [owner, workerAgent],
    } as Project;
    const deleteThread = vi.fn(async () => undefined);
    const stop = vi.fn();
    const discardOwnerBindings = vi.fn();
    const discardWorkerBindings = vi.fn();
    const deferredPromise = <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      return { promise, resolve, reject };
    };
    const removeOwnerTemporaryDocuments = vi
      .fn()
      .mockRejectedValueOnce(new Error("scratch cleanup failed"))
      .mockResolvedValue(undefined);
    const persistOwnerDetach = vi.fn(async () => undefined);
    const removeWorkerRecordsForOwner = vi.fn();
    const host = {
      getOwnerSnapshot: vi.fn(() => ({ project, owner })),
      getOwnerDeletionSnapshot: vi.fn(() => ({
        projectId: project.id,
        persistedOwner: {
          threadId: owner.threadId,
          worktreePath: owner.worktreePath,
        },
        repoRoot: "/work",
        gitCommonDir: "/work/.git",
        childWorkers: [
          {
            id: workerAgent.id,
            ownerId: owner.id,
            threadId: workerAgent.threadId,
          },
        ],
        retainedWorktree: {
          worktreePath: owner.worktreePath,
          branch: owner.branch,
          repoRoot: "/work",
          gitCommonDir: "/work/.git",
        },
      })),
      getProject: vi.fn(() => project),
      getOwnerDeletion: vi.fn(() => undefined),
      getProjectGitRoots: vi.fn(() => undefined),
      assertProjectLifecycleAllowsMutation: vi.fn(),
      hasPendingActionForOwnerTree: vi.fn(() => false),
      hasPendingCompactionForOwner: vi.fn(() => false),
      assertOwnerMutationAvailable: vi.fn(),
      beginProjectOperation: vi.fn(() => ({
        projectId: project.id,
        promise: Promise.resolve(),
      })),
      finishProjectOperation: vi.fn(),
      createDeferredPromise: deferredPromise,
      acquireAppServer: vi.fn(async () => ({ deleteThread, stop })),
      discardOwnerBindings,
      discardWorkerBindings,
      readGitCheckoutStatus: vi.fn(),
      inspectManagedWorktree: vi.fn(),
      removeManagedWorktree: vi.fn(),
      persistOwnerDetach,
      removeOwnerTemporaryDocuments,
      publishOwnerDetach: vi.fn(),
      removeWorkerRecordsForOwner,
      persistOwnerWorktreeRemoved: vi.fn(),
      publishOwnerWorktreeRemoved: vi.fn(),
      persistOwnerDeletionCleanupFailure: vi.fn(),
      refreshProjectGitStatus: vi.fn(async () => undefined),
      log: vi.fn(async () => undefined),
    } as unknown as OwnerDeletionControllerHost;
    const controller = new OwnerDeletionController(host);

    const request = {
      clientDeleteOwnerId: "delete-owner-1",
      worktreeMode: "keep",
    } as const;

    await expect(controller.deleteOwner(owner.id, request)).rejects.toThrow(
      "scratch cleanup failed",
    );
    expect(persistOwnerDetach).not.toHaveBeenCalled();
    expect(removeWorkerRecordsForOwner).not.toHaveBeenCalled();

    const response = await controller.deleteOwner(owner.id, request);

    expect(response.accepted).toBe(true);
    expect(deleteThread).toHaveBeenCalledTimes(4);
    expect(discardOwnerBindings).toHaveBeenCalledWith(project.id, owner.id);
    expect(discardWorkerBindings).toHaveBeenCalledWith(
      project.id,
      workerAgent.id,
    );
    expect(stop).not.toHaveBeenCalled();
    expect(removeOwnerTemporaryDocuments).toHaveBeenCalledTimes(2);
    expect(
      removeOwnerTemporaryDocuments.mock.invocationCallOrder[1],
    ).toBeLessThan(persistOwnerDetach.mock.invocationCallOrder[0]);
  });
});
