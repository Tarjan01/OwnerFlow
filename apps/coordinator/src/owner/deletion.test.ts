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

  test("persists and logs a worktree cleanup failure after Owner detach", async () => {
    const owner = {
      id: "owner-2",
      kind: "owner",
      name: "Owner",
      prompt: "",
      status: "Idle",
      origin: "live",
      conversationId: "owner-2-conversation",
      threadId: "thread-owner-2",
      worktreePath: "/work/owner-2",
      branch: "owner/owner-2",
    } as Agent;
    const project = { id: "project-2", agents: [owner] } as Project;
    let persistedDeletion:
      import("@ownerflow/shared").PersistedOwnerDeletionV1 | undefined;
    const deferredPromise = <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      return { promise, resolve, reject };
    };
    const persistOwnerDeletionCleanupFailure = vi.fn(
      async ({ message }: { clientDeleteOwnerId: string; message: string }) => {
        persistedDeletion = {
          ...persistedDeletion!,
          status: "cleanup-failed",
          error: message,
        };
      },
    );
    const log = vi.fn(async () => undefined);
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
        childWorkers: [],
        retainedWorktree: {
          worktreePath: owner.worktreePath,
          branch: owner.branch,
          repoRoot: "/work",
          gitCommonDir: "/work/.git",
        },
      })),
      getProject: vi.fn(() => project),
      getOwnerDeletion: vi.fn(() => persistedDeletion),
      getProjectGitRoots: vi.fn(() => ({
        repoRoot: "/work",
        gitCommonDir: "/work/.git",
      })),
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
      acquireAppServer: vi.fn(async () => ({
        deleteThread: vi.fn(async () => undefined),
      })),
      discardOwnerBindings: vi.fn(),
      discardWorkerBindings: vi.fn(),
      readGitCheckoutStatus: vi.fn(async () => ({
        availability: "available",
      })),
      inspectManagedWorktree: vi.fn(async () => ({ clean: true })),
      removeManagedWorktree: vi.fn(async () => {
        throw new Error("submodule deinit failed");
      }),
      persistOwnerDetach: vi.fn(async ({ deletion }) => {
        persistedDeletion = deletion;
      }),
      removeOwnerTemporaryDocuments: vi.fn(async () => undefined),
      publishOwnerDetach: vi.fn(),
      removeWorkerRecordsForOwner: vi.fn(),
      persistOwnerWorktreeRemoved: vi.fn(async () => undefined),
      publishOwnerWorktreeRemoved: vi.fn(),
      persistOwnerDeletionCleanupFailure,
      refreshProjectGitStatus: vi.fn(async () => undefined),
      log,
    } as unknown as OwnerDeletionControllerHost;
    const controller = new OwnerDeletionController(host);

    await expect(
      controller.deleteOwner(owner.id, {
        clientDeleteOwnerId: "delete-owner-2",
        worktreeMode: "remove",
        confirmRemoval: true,
        confirmDiscardChanges: false,
      }),
    ).rejects.toThrow("submodule deinit failed");

    expect(persistedDeletion).toMatchObject({
      status: "cleanup-failed",
      error: "submodule deinit failed",
      worktreeRemoved: false,
    });
    expect(persistOwnerDeletionCleanupFailure).toHaveBeenCalledWith({
      clientDeleteOwnerId: "delete-owner-2",
      message: "submodule deinit failed",
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "owner.delete.worktree.failed",
        detail: "submodule deinit failed",
      }),
    );
  });
});
