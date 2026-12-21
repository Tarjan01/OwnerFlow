import { expect, test, vi } from "vitest";
import {
  createWorkerCreationTransport,
  createWorkerRecoveryTransport,
  type WorkerTransportHost,
} from "./transport";

test("Worker start and resume requests retain their fields with empty base instructions", async () => {
  const appServer = {
    request: vi.fn(async (method: string) => ({
      thread: {
        id: method === "thread/start" ? "thread-new" : "thread-existing",
      },
    })),
  };
  const binding = {
    config: { mcp_servers: { ownerflow: { enabled: true } } },
    handle: { register: vi.fn(), discard: vi.fn() },
  };
  const host = {
    ensureAppServer: async () => appServer,
    createBindingLease: () => binding,
    isCurrent: () => true,
    discardWorkerBindings: vi.fn(),
  } as unknown as WorkerTransportHost;

  const creation = await createWorkerCreationTransport(
    host,
    "project-a",
    "owner-a",
    "worker-a",
  );
  await expect(
    creation.startThread({
      cwd: "/work/owner-a",
      developerInstructions: "Worker profile context",
      model: "gpt-5",
      sandbox: "workspace-write",
      runtimeWorkspaceRoots: ["/work/owner-a", "/work/staging/worker-a"],
      modelContextWindow: 128000,
    }),
  ).resolves.toMatchObject({ threadId: "thread-new" });

  expect(appServer.request).toHaveBeenCalledWith("thread/start", {
    cwd: "/work/owner-a",
    baseInstructions: "",
    developerInstructions: "Worker profile context",
    model: "gpt-5",
    sandbox: "workspace-write",
    runtimeWorkspaceRoots: ["/work/owner-a", "/work/staging/worker-a"],
    config: {
      mcp_servers: { ownerflow: { enabled: true } },
      model_context_window: 128000,
    },
  });

  const recovery = await createWorkerRecoveryTransport(
    host,
    "project-a",
    "owner-a",
    "worker-a",
  );
  await expect(
    recovery.resumeThread({
      threadId: "thread-existing",
      cwd: "/work/owner-a",
      developerInstructions: "Worker profile context",
      model: "gpt-5",
      sandbox: "workspace-write",
      runtimeWorkspaceRoots: ["/work/owner-a", "/work/staging/worker-a"],
      modelAutoCompactTokenLimit: 100000,
    }),
  ).resolves.toMatchObject({ threadId: "thread-existing" });

  expect(appServer.request).toHaveBeenLastCalledWith("thread/resume", {
    threadId: "thread-existing",
    cwd: "/work/owner-a",
    baseInstructions: "",
    developerInstructions: "Worker profile context",
    model: "gpt-5",
    sandbox: "workspace-write",
    runtimeWorkspaceRoots: ["/work/owner-a", "/work/staging/worker-a"],
    config: {
      mcp_servers: { ownerflow: { enabled: true } },
      model_auto_compact_token_limit: 100000,
    },
  });
});
