import { expect, test, vi } from "vitest";
import {
  createWorkerCreationTransport,
  createWorkerRecoveryTransport,
  type WorkerTransportHost,
} from "./transport";

test("Protocol Workers remain Protocol and legacy App Server recovery stays separate", async () => {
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
  const protocolRef = {
    version: 1 as const,
    runtimeId: "runtime-worker",
    sessionId: "session-worker",
    provider: "test-provider",
  };
  const host = {
    ensureAppServer: async () => appServer,
    createBindingLease: () => binding,
    isCurrent: () => true,
    discardWorkerBindings: vi.fn(),
    createProtocolSession: vi.fn(() => protocolRef),
    resumeProtocolSession: vi.fn(),
    isProtocolSessionCurrent: () => true,
    discardProtocolSession: vi.fn(),
  } as unknown as WorkerTransportHost;

  const creation = await createWorkerCreationTransport(
    host,
    "project-a",
    "owner-a",
    "worker-a",
    "protocol",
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
  ).resolves.toMatchObject({
    threadId: "ownerflow-thread-runtime-worker",
    runtimeKind: "protocol",
    protocolRef,
  });
  expect(host.createProtocolSession).toHaveBeenCalledWith("gpt-5");
  expect(appServer.request).not.toHaveBeenCalled();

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

  expect(appServer.request).toHaveBeenCalledWith("thread/resume", {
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

test("App Server Worker creation keeps trust-bound transport and does not start Protocol", async () => {
  const appServer = {
    request: vi.fn(async (method: string) => ({
      thread: { id: method === "thread/start" ? "app-thread" : "resumed" },
    })),
  };
  const binding = {
    config: { mcp_servers: { ownerflow: { enabled: true } } },
    handle: { register: vi.fn(), discard: vi.fn() },
  };
  const host = {
    ensureAppServer: async () => appServer,
    createBindingLease: vi.fn(() => binding),
    isCurrent: () => true,
    discardWorkerBindings: vi.fn(),
    createProtocolSession: vi.fn(),
    resumeProtocolSession: vi.fn(),
    isProtocolSessionCurrent: () => true,
    discardProtocolSession: vi.fn(),
  } as unknown as WorkerTransportHost;

  const creation = await createWorkerCreationTransport(
    host,
    "project-a",
    "owner-a",
    "worker-a",
    "app-server",
  );
  const started = await creation.startThread({
    cwd: "/work/owner-a",
    developerInstructions: "Worker context",
    model: "app-model",
    sandbox: "read-only",
    runtimeWorkspaceRoots: ["/work/owner-a"],
    modelContextWindow: 64000,
  });

  expect(started).toEqual({
    thread: { id: "app-thread" },
    threadId: "app-thread",
  });
  expect(appServer.request).toHaveBeenCalledWith("thread/start", {
    cwd: "/work/owner-a",
    developerInstructions: "Worker context",
    model: "app-model",
    sandbox: "read-only",
    runtimeWorkspaceRoots: ["/work/owner-a"],
    config: {
      mcp_servers: { ownerflow: { enabled: true } },
      model_context_window: 64000,
    },
  });
  expect(host.createProtocolSession).not.toHaveBeenCalled();
  expect(creation.runtimeKind).toBe("app-server");
});
