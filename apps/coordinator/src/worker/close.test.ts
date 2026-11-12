import type { Agent, Project, Worker } from "@ownerflow/shared";
import { describe, expect, test, vi } from "vitest";
import { WorkerCloseController, type WorkerCloseControllerHost } from "./close";

describe("worker close lifecycle", () => {
  test("deletes the Worker thread and binding without stopping the shared App Server", async () => {
    const owner = {
      id: "owner-1",
      kind: "owner",
      name: "Owner",
      prompt: "",
      status: "Idle",
      origin: "live",
      conversationId: "owner-1-conversation",
    } as Agent;
    const worker = {
      id: "worker-1",
      ownerId: owner.id,
      clientCreateWorkerId: "create-worker-1",
      name: "Worker",
      task: "Inspect lifecycle cleanup",
      prompt: "",
      presetId: "implementation",
      model: "test-model",
      threadId: "thread-worker-1",
      workspaceAccess: "workspace-write",
      status: "Idle",
      createdAt: "2026-01-01T00:00:00.000Z",
    } as Worker;
    const project = { id: "project-1" } as Project;
    const snapshot = { project, owner, worker };
    const deleteThread = vi.fn(async () => undefined);
    const stop = vi.fn();
    const discardWorkerBindings = vi.fn();
    const removeWorkerTemporaryDocuments = vi.fn(async () => undefined);
    const commitWorkerClosed = vi.fn(async () => project);
    const host = {
      getWorkerSnapshot: vi.fn(() => snapshot),
      assertAcceptingRequests: vi.fn(),
      assertProjectLifecycleAllowsMutation: vi.fn(),
      hasPendingActionForWorker: vi.fn(() => false),
      hasPendingCompactionForWorker: vi.fn(() => false),
      hasWorkerOperation: vi.fn(() => false),
      hasQueuedMessagesForWorker: vi.fn(() => false),
      enqueueWorkerCloseOperation: vi.fn(
        (_workerId: string, operation: () => unknown) => operation(),
      ),
      acquireWorkerCloseTransport: vi.fn(async () => ({
        isCurrent: () => true,
        deleteThread,
        stop,
      })),
      discardWorkerBindings,
      archiveWorkerArtifacts: vi.fn(async () => []),
      persistWorkerArchive: vi.fn(async () => undefined),
      removeWorkerArtifactStaging: vi.fn(async () => undefined),
      removeWorkerTemporaryDocuments,
      commitWorkerClosed,
      beginProjectOperation: vi.fn(() => ({
        projectId: project.id,
        promise: Promise.resolve(),
      })),
      finishProjectOperation: vi.fn(),
      log: vi.fn(async () => undefined),
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    } as unknown as WorkerCloseControllerHost;
    const controller = new WorkerCloseController(host);

    const response = await controller.closeWorker(project.id, worker.id, {
      clientCloseWorkerId: "close-worker-1",
    });

    expect(response.accepted).toBe(true);
    expect(deleteThread).toHaveBeenCalledWith(worker.threadId);
    expect(discardWorkerBindings).toHaveBeenCalledWith(project.id, worker.id);
    expect(stop).not.toHaveBeenCalled();
    expect(removeWorkerTemporaryDocuments).toHaveBeenCalledWith(
      project.id,
      worker.ownerId,
      worker.id,
    );
    expect(
      removeWorkerTemporaryDocuments.mock.invocationCallOrder[0],
    ).toBeLessThan(commitWorkerClosed.mock.invocationCallOrder[0]);
  });

  test("keeps the Worker record and retries scratch cleanup before commit", async () => {
    const owner = {
      id: "owner-1",
      kind: "owner",
      name: "Owner",
      prompt: "",
      status: "Idle",
      origin: "live",
      conversationId: "owner-1-conversation",
    } as Agent;
    const worker = {
      id: "worker-1",
      ownerId: owner.id,
      clientCreateWorkerId: "create-worker-1",
      name: "Worker",
      task: "Inspect lifecycle cleanup",
      prompt: "",
      presetId: "implementation",
      model: "test-model",
      threadId: "thread-worker-1",
      workspaceAccess: "workspace-write",
      status: "Idle",
      createdAt: "2026-01-01T00:00:00.000Z",
    } as Worker;
    const project = { id: "project-1" } as Project;
    const snapshot = { project, owner, worker };
    const removeWorkerTemporaryDocuments = vi
      .fn()
      .mockRejectedValueOnce(new Error("scratch cleanup failed"))
      .mockResolvedValue(undefined);
    const commitWorkerClosed = vi.fn(async () => project);
    const host = {
      getWorkerSnapshot: vi.fn(() => snapshot),
      assertAcceptingRequests: vi.fn(),
      assertProjectLifecycleAllowsMutation: vi.fn(),
      hasPendingActionForWorker: vi.fn(() => false),
      hasPendingCompactionForWorker: vi.fn(() => false),
      hasWorkerOperation: vi.fn(() => false),
      hasQueuedMessagesForWorker: vi.fn(() => false),
      enqueueWorkerCloseOperation: vi.fn(
        (_workerId: string, operation: () => unknown) => operation(),
      ),
      acquireWorkerCloseTransport: vi.fn(async () => ({
        isCurrent: () => true,
        deleteThread: vi.fn(async () => undefined),
      })),
      discardWorkerBindings: vi.fn(),
      archiveWorkerArtifacts: vi.fn(async () => []),
      persistWorkerArchive: vi.fn(async () => undefined),
      removeWorkerArtifactStaging: vi.fn(async () => undefined),
      removeWorkerTemporaryDocuments,
      commitWorkerClosed,
      beginProjectOperation: vi.fn(() => ({
        projectId: project.id,
        promise: Promise.resolve(),
      })),
      finishProjectOperation: vi.fn(),
      log: vi.fn(async () => undefined),
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    } as unknown as WorkerCloseControllerHost;
    const controller = new WorkerCloseController(host);
    const request = { clientCloseWorkerId: "close-worker-retry" };

    await expect(
      controller.closeWorker(project.id, worker.id, request),
    ).rejects.toThrow("scratch cleanup failed");
    expect(commitWorkerClosed).not.toHaveBeenCalled();

    const response = await controller.closeWorker(
      project.id,
      worker.id,
      request,
    );

    expect(response.accepted).toBe(true);
    expect(removeWorkerTemporaryDocuments).toHaveBeenCalledTimes(2);
    expect(commitWorkerClosed).toHaveBeenCalledTimes(1);
  });
});
