import { expect, test, vi } from "vitest";
import type { PersistedOwnerV1 } from "@ownerflow/shared";
import {
  OwnerRecoveryController,
  type OwnerRecoveryControllerHost,
} from "./recovery";

function fixture() {
  const owner: PersistedOwnerV1 = {
    id: "owner-a",
    clientCreateOwnerId: "create-a",
    name: "Backend Owner",
    prompt: "Profile text",
    branch: "owner/backend",
    worktreePath: "/work/owner-a",
    threadId: "thread-a",
    contextLifecycle: {
      cycle: 3,
      snapshot: {
        frozenAt: "2026-11-08T00:00:00.000Z",
        values: ["Frozen request text"],
        clientUserMessageId: "accepted-message",
      },
    },
  };
  const resumeThread = vi.fn(async (_input: unknown) => ({
    thread: { id: owner.threadId, status: { type: "idle" }, turns: [] },
  }));
  const host: OwnerRecoveryControllerHost = {
    isProjectLoaded: () => true,
    isShuttingDown: () => false,
    isAppServerFailed: () => false,
    acquireAppServer: async () => ({ resumeThread, isCurrent: () => true }),
    createOwnerMcpBinding: () => undefined,
    discardOwnerBindings: vi.fn(),
    applyOwnerThreadSnapshot: vi.fn(),
    hasPersistedOwnerRecoveryError: () => false,
    persistRecoveredOwner: vi.fn(async () => {}),
    publishRecoveredOwner: vi.fn(),
    persistOwnerRecoveryFailure: vi.fn(async () => {}),
    publishOwnerRecoveryFailure: vi.fn(),
    dispatchNextQueuedMessage: vi.fn(),
    clearRuntimeRecoveryIfFailed: vi.fn(),
    formatAppServerError: (error) =>
      error instanceof Error ? error.message : String(error),
  };
  return {
    owner,
    resumeThread,
    host,
    controller: new OwnerRecoveryController(host),
  };
}

test.each([true, false])(
  "resume overrides static workflow while preserving historical metadata (%s)",
  async (legacy) => {
    const setup = fixture();
    if (legacy) {
      setup.owner.developerContext = {
        developerInstructions: "Historical workflow",
        provenance: "thread-start",
      };
    }
    const before = structuredClone(setup.owner);
    await setup.controller.resumeOwner("project-a", setup.owner);
    expect(setup.resumeThread).toHaveBeenCalledWith({
      threadId: "thread-a",
      cwd: "/work/owner-a",
      developerInstructions: "",
    });
    expect(setup.owner).toEqual(before);
    expect(setup.host.persistRecoveredOwner).not.toHaveBeenCalled();
    expect(setup.host.dispatchNextQueuedMessage).toHaveBeenCalledWith(
      "project-a",
      "owner-a",
    );
  },
);

test("resume failure retains the existing recovery path without dispatching", async () => {
  const setup = fixture();
  setup.resumeThread.mockRejectedValue(new Error("resume failed"));
  await expect(
    setup.controller.resumeOwner("project-a", setup.owner, {
      throwOnFailure: true,
    }),
  ).rejects.toThrow("resume failed");
  expect(setup.host.persistOwnerRecoveryFailure).toHaveBeenCalledWith(
    "project-a",
    "owner-a",
    "resume failed",
  );
  expect(setup.host.dispatchNextQueuedMessage).not.toHaveBeenCalled();
});

test("clearing a recovery error does not rewrite legacy developer context or freeze a cycle", async () => {
  const setup = fixture();
  setup.host.hasPersistedOwnerRecoveryError = () => true;
  await setup.controller.resumeOwner("project-a", setup.owner);
  expect(setup.host.persistRecoveredOwner).toHaveBeenCalledWith({
    projectId: "project-a",
    ownerId: "owner-a",
  });
});
