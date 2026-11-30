import { describe, expect, test, vi } from "vitest";
import type {
  Agent,
  PersistedWorkerV1,
  Project,
  Worker,
} from "@ownerflow/shared";
import { createWorker, createWorkerAgent } from "./state";
import { WorkerTerminalController } from "./terminal";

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

function createController(
  listTurnArtifactReferences: () => Promise<string[]>,
  enqueueWorkerMessageToOwner: ReturnType<typeof vi.fn> = vi.fn(async () => {}),
  applyWorkerTurnSnapshot: () => void = () => undefined,
) {
  const owner: Agent = {
    id: "owner-a",
    kind: "owner",
    name: "Owner",
    prompt: "Coordinate the work.",
    status: "Running",
    activeTurnId: "turn-a",
    origin: "live",
    conversationId: "owner-a-conversation",
    worktreePath: "/work/owner-a",
    threadId: "thread-owner-a",
  };
  const worker: Worker = createWorker(persistedWorker);
  const workerAgent = {
    ...createWorkerAgent(worker, owner, "Running"),
    activeTurnId: "turn-a",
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
    agents: [owner, workerAgent],
    workers: [worker],
    ownerRequests: [],
  };
  const resolveTurnWaiter = vi.fn();
  const applyWorkerTerminalPersistenceFailure = vi.fn();
  const log = vi.fn(async () => {});
  const controller = new WorkerTerminalController({
    getWorkerSnapshot: () => ({ project, owner: workerAgent, worker }),
    getTerminalError: () => undefined,
    clearTerminalError: () => undefined,
    applyWorkerTurnSnapshot,
    applyWorkerTerminalPersistenceFailure,
    clearWorkerTerminalPersistenceFailure: () => undefined,
    getWorkerTurnMessage: () => undefined,
    enqueueWorkerMessageToOwner,
    log,
    resolveTurnWaiter,
    listTurnArtifactReferences,
  });
  return {
    controller,
    enqueueWorkerMessageToOwner,
    resolveTurnWaiter,
    applyWorkerTerminalPersistenceFailure,
    log,
  };
}

const completedTurn = {
  id: "turn-a",
  status: "completed",
  items: [
    {
      type: "agentMessage",
      id: "final-message",
      phase: "final_answer",
      text: "Conclusion saved in test-fix",
    },
  ],
};

describe("Worker terminal queue reports", () => {
  test("queues the final Worker message with semantic Artifact references", async () => {
    const { controller, enqueueWorkerMessageToOwner } = createController(
      async () => ["Alice/test-fix"],
    );

    await controller.handleWorkerTurnCompleted(
      "project-a",
      "worker-a",
      completedTurn,
      "turn-a",
    );

    expect(enqueueWorkerMessageToOwner).toHaveBeenCalledWith({
      projectId: "project-a",
      ownerId: "owner-a",
      workerId: "worker-a",
      messageId: "worker-turn:worker-a:turn-a",
      body: "Conclusion saved in test-fix\nArtifacts: Alice/test-fix",
      artifactReferences: ["Alice/test-fix"],
    });
  });

  test("distinguishes an empty Artifact list from a failed lookup", async () => {
    const empty = createController(async () => []);
    await empty.controller.handleWorkerTurnCompleted(
      "project-a",
      "worker-a",
      completedTurn,
      "turn-a",
    );
    expect(empty.enqueueWorkerMessageToOwner.mock.calls[0]?.[0]?.body).toBe(
      "Conclusion saved in test-fix",
    );

    const { controller, enqueueWorkerMessageToOwner } = createController(
      async () => {
        throw new Error("EACCES /private/project/worker/draft.md");
      },
    );

    await controller.handleWorkerTurnCompleted(
      "project-a",
      "worker-a",
      completedTurn,
      "turn-a",
    );

    const body = enqueueWorkerMessageToOwner.mock.calls[0]?.[0]?.body;
    expect(body).toBe(
      "Conclusion saved in test-fix\nSubmitted Artifacts could not be verified. Use artifact_list to check.",
    );
    expect(body).not.toContain("/private/project");
    expect(enqueueWorkerMessageToOwner.mock.calls[0]?.[0]).not.toHaveProperty(
      "workerError",
    );
  });

  test("retries one terminal report write with the same message identity", async () => {
    const enqueue = vi
      .fn()
      .mockRejectedValueOnce(new Error("first write failed"))
      .mockResolvedValueOnce(undefined);
    const { controller, applyWorkerTerminalPersistenceFailure } =
      createController(async () => [], enqueue);

    await controller.handleWorkerTurnCompleted(
      "project-a",
      "worker-a",
      completedTurn,
      "turn-a",
    );

    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls[1]?.[0]).toEqual(enqueue.mock.calls[0]?.[0]);
    expect(applyWorkerTerminalPersistenceFailure).not.toHaveBeenCalled();
  });

  test("handles a terminal report write failure after its single retry", async () => {
    const enqueue = vi.fn().mockRejectedValue(new Error("write failed"));
    const {
      controller,
      enqueueWorkerMessageToOwner,
      applyWorkerTerminalPersistenceFailure,
      resolveTurnWaiter,
      log,
    } = createController(async () => [], enqueue);

    await expect(
      controller.handleWorkerTurnCompleted(
        "project-a",
        "worker-a",
        completedTurn,
        "turn-a",
      ),
    ).resolves.toBeUndefined();

    expect(enqueueWorkerMessageToOwner).toHaveBeenCalledTimes(3);
    expect(enqueueWorkerMessageToOwner.mock.calls[2]?.[0]).toEqual({
      projectId: "project-a",
      ownerId: "owner-a",
      workerId: "worker-a",
      messageId: "worker-terminal-report-error:worker-a:turn-a",
      body: "Worker finished, but OwnerFlow could not deliver the final message. Inspect the Worker conversation and submitted Artifacts.",
      workerError: true,
    });
    expect(enqueueWorkerMessageToOwner.mock.calls[2]?.[0]?.body).not.toContain(
      "Conclusion saved in test-fix",
    );
    expect(applyWorkerTerminalPersistenceFailure).toHaveBeenCalledWith(
      "project-a",
      "worker-a",
      "turn-a",
      "write failed",
      "worker-terminal-report-error:worker-a:turn-a",
    );
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "worker.terminal-report.persist.failed",
        projectId: "project-a",
        ownerId: "owner-a",
        detail: "write failed",
      }),
    );
    expect(resolveTurnWaiter).toHaveBeenCalledTimes(1);

    await controller.handleWorkerTurnCompleted(
      "project-a",
      "worker-a",
      completedTurn,
      "turn-a",
    );
    expect(enqueueWorkerMessageToOwner).toHaveBeenCalledTimes(3);
    expect(resolveTurnWaiter).toHaveBeenCalledTimes(2);
  });

  test("keeps handled notice persistence failure local to the Worker", async () => {
    const enqueue = vi
      .fn()
      .mockRejectedValueOnce(new Error("terminal report write failed"))
      .mockRejectedValueOnce(new Error("terminal report write failed"))
      .mockRejectedValueOnce(new Error("error notice write failed"));
    const {
      controller,
      applyWorkerTerminalPersistenceFailure,
      enqueueWorkerMessageToOwner,
      log,
    } = createController(async () => [], enqueue);

    await expect(
      controller.handleWorkerTurnCompleted(
        "project-a",
        "worker-a",
        completedTurn,
        "turn-a",
      ),
    ).resolves.toBeUndefined();

    expect(enqueueWorkerMessageToOwner).toHaveBeenCalledTimes(3);
    expect(applyWorkerTerminalPersistenceFailure).toHaveBeenCalledWith(
      "project-a",
      "worker-a",
      "turn-a",
      "terminal report write failed",
      "worker-terminal-report-error:worker-a:turn-a",
    );
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "error",
        event: "worker.terminal-report.error-notice.persist.failed",
        detail: "error notice write failed",
      }),
    );
  });

  test("does not send a report-delivery notice when the turn snapshot fails", async () => {
    const enqueue = vi.fn(async () => {});
    const applyWorkerTurnSnapshot = vi.fn(() => {
      throw new Error("turn snapshot failed");
    });
    const { controller, applyWorkerTerminalPersistenceFailure } =
      createController(async () => [], enqueue, applyWorkerTurnSnapshot);

    await expect(
      controller.handleWorkerTurnCompleted(
        "project-a",
        "worker-a",
        completedTurn,
        "turn-a",
      ),
    ).rejects.toThrow("turn snapshot failed");

    expect(enqueue).not.toHaveBeenCalled();
    expect(applyWorkerTerminalPersistenceFailure).toHaveBeenCalledWith(
      "project-a",
      "worker-a",
      "turn-a",
      "turn snapshot failed",
    );
  });

  test("deduplicates a repeated terminal event by turn identity", async () => {
    const { controller, enqueueWorkerMessageToOwner, resolveTurnWaiter } =
      createController(async () => []);

    await controller.handleWorkerTurnCompleted(
      "project-a",
      "worker-a",
      completedTurn,
      "turn-a",
    );
    await controller.handleWorkerTurnCompleted(
      "project-a",
      "worker-a",
      completedTurn,
      "turn-a",
    );

    expect(enqueueWorkerMessageToOwner).toHaveBeenCalledTimes(1);
    expect(resolveTurnWaiter).toHaveBeenCalledTimes(2);
  });
});
