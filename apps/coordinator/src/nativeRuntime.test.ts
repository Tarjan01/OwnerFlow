import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ModelCatalogState,
  PersistedOwnerV1,
  PersistedProjectV1,
  PersistedStateV1,
} from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";
import { createOpenAIResponsesProtocol } from "@ownerflow/agent-protocol";
import { Coordinator, type AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";
import type { ProjectTrustStore } from "./project/lifecycle";
import type { WorkerControllerHost } from "./worker/controller";

let dataRoot = "";
afterEach(async () => {
  vi.unstubAllEnvs();
  if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  dataRoot = "";
});

function emptyState(): PersistedStateV1 {
  return { version: 1, projects: [], temporarySessions: [] };
}

const modelCapabilities = JSON.stringify({
  "fixture-model": {
    contextWindowTokens: 128_000,
    outputReserveTokens: 8_000,
    supportedReasoningEfforts: ["low", "high"],
    defaultReasoningEffort: "low",
  },
});

function trustStore(isTrustedRoot = false): ProjectTrustStore {
  return {
    isTrustedRoot: async () => isTrustedRoot,
    trustRoot: async () => undefined,
  };
}

test("native boot loads only synthetic Protocol catalog and never creates App Server", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-runtime-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const createAppServer = vi.fn((): AppServerTransport => {
    throw new Error("native runtime must not construct App Server");
  });
  const protocolFetch = vi.fn();
  const coordinator = new Coordinator({
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-native-key",
      OWNERFLOW_MODEL_CAPABILITIES: modelCapabilities,
    },
    createAppServer,
    protocolFetch: protocolFetch as never,
    nativeTrustStore: trustStore(),
    persistedStateReader: async () => emptyState(),
    persistedStateWriter: async () => undefined,
  });

  await coordinator.start();
  expect(createAppServer).not.toHaveBeenCalled();
  expect(protocolFetch).not.toHaveBeenCalled();
  expect(coordinator.snapshot().runtime).toMatchObject({
    status: "ready",
    message: "Native Protocol ready",
    modelCatalog: {
      status: "ready",
      models: [
        {
          id: "fixture-model",
          model: "fixture-model",
          defaultReasoningEffort: "low",
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
            { reasoningEffort: "high", description: "" },
          ],
        },
      ],
    },
  });
  await coordinator.shutdown();
});

test("native model catalog is shared by startup, settings, and refresh without App Server or config disclosure", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-settings-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const secretKey = "synthetic-native-settings-secret";
  const baseUrl = "https://synthetic.invalid/v1";
  const rawCapabilities = JSON.stringify({
    "settings-native-model": {
      contextWindowTokens: 192_000,
      outputReserveTokens: 12_000,
      supportedReasoningEfforts: ["medium", "high"],
      defaultReasoningEffort: "high",
    },
  });
  const createAppServer = vi.fn((): AppServerTransport => {
    throw new Error("Native settings must not construct App Server");
  });
  const protocolFetch = vi.fn();
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: secretKey,
      OPENAI_BASE_URL: baseUrl,
      OWNERFLOW_MODEL_CAPABILITIES: rawCapabilities,
    },
    createAppServer,
    protocolFetch: protocolFetch as never,
    nativeTrustStore: trustStore(),
    persistedStateReader: async () => emptyState(),
    persistedStateWriter: async () => undefined,
  });
  const settingsResponse = await fetch(server.url + "/api/settings");
  expect(settingsResponse.status).toBe(200);
  const settingsBody = (await settingsResponse.json()) as {
    settings: { models: ModelCatalogState };
  };
  const startupCatalog = server.runtime.snapshot().runtime.modelCatalog;
  const settingsCatalog = settingsBody.settings.models;
  const stateResponse = await fetch(server.url + "/api/state");
  expect(stateResponse.status).toBe(200);
  const stateBody = (await stateResponse.json()) as {
    state: { runtime: { modelCatalog?: ModelCatalogState } };
  };
  const refreshedCatalog = stateBody.state.runtime.modelCatalog;
  expect(startupCatalog).toMatchObject({
    status: "ready",
    models: [
      {
        id: "settings-native-model",
        model: "settings-native-model",
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", description: "" },
          { reasoningEffort: "high", description: "" },
        ],
      },
    ],
  });
  expect(settingsCatalog).toEqual(startupCatalog);
  expect(refreshedCatalog).toEqual(startupCatalog);
  const publicResponse = JSON.stringify({ startupCatalog, settingsCatalog });
  expect(publicResponse).not.toContain(secretKey);
  expect(publicResponse).not.toContain(baseUrl);
  expect(publicResponse).not.toContain(rawCapabilities);
  expect(createAppServer).not.toHaveBeenCalled();
  expect(protocolFetch).not.toHaveBeenCalled();
  await server.close();
});

test("native settings and refresh report invalid catalog config and default refresh still uses App Server", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-native-settings-invalid-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const createAppServer = vi.fn((): AppServerTransport => {
    throw new Error("Native settings must not construct App Server");
  });
  const invalid = new Coordinator({
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-native-settings-secret",
      OWNERFLOW_MODEL_CAPABILITIES: "not-json",
    },
    createAppServer,
    nativeTrustStore: trustStore(),
    persistedStateReader: async () => emptyState(),
    persistedStateWriter: async () => undefined,
  });
  await invalid.start();
  expect((await invalid.getSystemSettings()).models).toMatchObject({
    status: "error",
    models: [],
    error:
      "Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES is invalid JSON",
  });
  expect(await invalid.refreshModelCatalog()).toMatchObject({
    status: "error",
    error:
      "Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES is invalid JSON",
  });
  expect(invalid.snapshot().runtime.modelCatalog).toMatchObject({
    status: "error",
    error:
      "Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES is invalid JSON",
  });
  expect(createAppServer).not.toHaveBeenCalled();
  await invalid.shutdown();

  const appServerCalls: string[] = [];
  const appServer: AppServerTransport = {
    initialize: async () => undefined,
    request: async <T = unknown>(method: string): Promise<T> => {
      appServerCalls.push(method);
      if (method === "account/read") return { requiresOpenaiAuth: false } as T;
      if (method === "model/list")
        return {
          data: [
            {
              id: "app-server-model",
              model: "app-server-model",
              displayName: "App Server model",
              description: "synthetic",
              hidden: false,
              isDefault: true,
              defaultReasoningEffort: "low",
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "" },
              ],
            },
          ],
        } as T;
      throw new Error("Unexpected App Server request " + method);
    },
    notify: async () => undefined,
    respond: async () => undefined,
    reject: async () => undefined,
    stop: () => undefined,
  };
  const appServerCoordinator = new Coordinator({
    createAppServer: () => appServer,
    persistedStateReader: async () => emptyState(),
    persistedStateWriter: async () => undefined,
  });
  await appServerCoordinator.start();
  await expect(
    appServerCoordinator.refreshModelCatalog(),
  ).resolves.toMatchObject({
    status: "ready",
    models: [{ model: "app-server-model" }],
  });
  expect(
    appServerCalls.filter((method) => method === "model/list"),
  ).toHaveLength(2);
  await appServerCoordinator.shutdown();
});

test("native legacy Owner display default is not sent as selected effort after boot or refresh", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-legacy-effort-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const repoRoot = join(dataRoot, "legacy-effort-repo");
  await mkdir(repoRoot);
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: dataRoot,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    }).trim();
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow synthetic test"]);
  git(["config", "user.email", "synthetic@example.invalid"]);
  await writeFile(join(repoRoot, "base.txt"), "synthetic\n");
  git(["add", "base.txt"]);
  git(["commit", "-m", "fixture"]);

  let responseCount = 0;
  const requestBodies: Array<Record<string, unknown>> = [];
  const protocolFetch = vi.fn(
    async (_url: string | URL, init?: RequestInit) => {
      requestBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
      );
      responseCount += 1;
      return new Response(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: "legacy-effort-response-" + responseCount,
            status: "completed",
          },
        })}\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
  const appServerFactory = vi.fn((): AppServerTransport => {
    throw new Error("Native effort test must not create App Server");
  });
  const owner: PersistedOwnerV1 = {
    id: "owner-legacy-no-effort",
    clientCreateOwnerId: "create-owner-legacy-no-effort",
    name: "Legacy Owner",
    prompt: "Synthetic prompt",
    model: "fixture-model",
    branch: "main",
    worktreePath: repoRoot,
    threadId: "thread-legacy-no-effort",
    runtimeKind: "protocol",
    protocolRef: {
      version: 1,
      runtimeId: "runtime-legacy-no-effort",
      sessionId: "session-legacy-no-effort",
      provider: "openai-responses",
    },
  };
  const persistedProject: PersistedProjectV1 = {
    id: "project-legacy-no-effort",
    name: "Legacy effort project",
    repoRoot,
    gitCommonDir: join(repoRoot, ".git"),
    open: true,
    defaultBranch: "main",
    importedAt: new Date(0).toISOString(),
    trust: "trusted",
    owners: [owner],
  };
  const initialState: PersistedStateV1 = {
    version: 1,
    projects: [persistedProject],
  };
  const writes: PersistedStateV1[] = [];
  const coordinator = new Coordinator({
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-legacy-effort-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "fixture-model": {
          contextWindowTokens: 128_000,
          outputReserveTokens: 8_000,
          supportedReasoningEfforts: ["low", "high"],
          defaultReasoningEffort: "high",
        },
      }),
    },
    protocolFetch: protocolFetch as never,
    createAppServer: appServerFactory,
    nativeTrustStore: trustStore(true),
    persistedStateReader: async () => structuredClone(initialState),
    persistedStateWriter: async (state) => {
      writes.push(structuredClone(state));
    },
  });

  try {
    await coordinator.start();
    const displayedOwner = coordinator
      .snapshot()
      .projects[0]?.agents.find((agent) => agent.id === owner.id);
    expect(displayedOwner?.effort).toBe("high");
    expect(
      (coordinator as unknown as { persistedState: PersistedStateV1 })
        .persistedState.projects[0]?.owners[0]?.effort,
    ).toBeUndefined();

    await coordinator.refreshModelCatalog();
    expect(
      coordinator
        .snapshot()
        .projects[0]?.agents.find((agent) => agent.id === owner.id)?.effort,
    ).toBe("high");
    await coordinator.sendMessage(owner.id, {
      clientUserMessageId: "legacy-effort-first-message",
      body: "First message from legacy owner",
      dispatchMode: "queue",
    });
    await coordinator.refreshModelCatalog();
    await coordinator.sendMessage(owner.id, {
      clientUserMessageId: "legacy-effort-after-refresh",
      body: "Message after catalog refresh",
      dispatchMode: "queue",
    });

    expect(requestBodies).toHaveLength(2);
    expect(requestBodies).toEqual([
      expect.objectContaining({ model: "fixture-model" }),
      expect.objectContaining({ model: "fixture-model" }),
    ]);
    expect(requestBodies[0]).not.toHaveProperty("reasoning");
    expect(requestBodies[1]).not.toHaveProperty("reasoning");
    expect(writes.length).toBeGreaterThan(0);
    for (const state of writes) {
      expect(state.projects[0]?.owners[0]?.effort).toBeUndefined();
    }
    expect(appServerFactory).not.toHaveBeenCalled();
  } finally {
    await coordinator.shutdown();
  }
});

test("default boot still initializes App Server with no Protocol configuration", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-appserver-runtime-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const calls: string[] = [];
  const transport: AppServerTransport = {
    initialize: async () => {
      calls.push("initialize");
    },
    request: async <T = unknown>(method: string): Promise<T> => {
      calls.push(method);
      if (method === "account/read") {
        return { requiresOpenaiAuth: false } as T;
      }
      if (method === "model/list") return { data: [] } as T;
      throw new Error("Unexpected request " + method);
    },
    notify: async () => undefined,
    respond: async () => undefined,
    reject: async () => undefined,
    stop: () => calls.push("stop"),
  };
  const createAppServer = vi.fn(() => transport);
  const protocolFetch = vi.fn();
  const coordinator = new Coordinator({
    createAppServer,
    protocolFetch: protocolFetch as never,
    persistedStateReader: async () => emptyState(),
    persistedStateWriter: async () => undefined,
  });

  await coordinator.start();
  expect(createAppServer).toHaveBeenCalledTimes(1);
  expect(calls).toEqual(["initialize", "account/read", "model/list"]);
  expect(protocolFetch).not.toHaveBeenCalled();
  expect(coordinator.snapshot().runtime.status).toBe("ready");
  await coordinator.shutdown();
});

test("native catalog failures remain explicit and do not initialize App Server", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-invalid-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const createAppServer = vi.fn((): AppServerTransport => {
    throw new Error("native runtime must not construct App Server");
  });
  const coordinator = new Coordinator({
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-native-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "fixture-model": {
          contextWindowTokens: 128_000,
          outputReserveTokens: 8_000,
        },
      }),
    },
    createAppServer,
    nativeTrustStore: trustStore(),
    persistedStateReader: async () => emptyState(),
    persistedStateWriter: async () => undefined,
  });

  await coordinator.start();
  expect(createAppServer).not.toHaveBeenCalled();
  expect(coordinator.snapshot().runtime).toMatchObject({
    status: "error",
    message: "Native Protocol configuration is unavailable",
    modelCatalog: {
      status: "error",
      error:
        "Native model catalog entry for model fixture-model requires supportedReasoningEfforts",
    },
  });
  await coordinator.shutdown();
});

test("native boot does not inspect, restore, or wake an untrusted persisted project", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-untrusted-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const repoRoot = join(dataRoot, "untrusted-repo-does-not-exist");
  const protocolFactory = vi.fn((options) =>
    createOpenAIResponsesProtocol(options),
  );
  const createAppServer = vi.fn((): AppServerTransport => {
    throw new Error("native runtime must not construct App Server");
  });
  const project: PersistedProjectV1 = {
    id: "project-untrusted",
    name: "Untrusted",
    repoRoot,
    gitCommonDir: join(repoRoot, ".git"),
    importedAt: new Date(0).toISOString(),
    trust: "trusted",
    owners: [
      {
        id: "owner-protocol",
        clientCreateOwnerId: "create-owner",
        name: "Owner",
        prompt: "Prompt",
        model: "fixture-model",
        effort: "low",
        branch: "owner/fixture",
        worktreePath: join(repoRoot, "owner-worktree-does-not-exist"),
        threadId: "protocol-thread",
        runtimeKind: "protocol",
        protocolRef: {
          version: 1,
          runtimeId: "runtime-owner",
          sessionId: "session-owner",
          provider: "openai-responses",
        },
      },
    ],
  };
  const coordinator = new Coordinator({
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-native-key",
      OWNERFLOW_MODEL_CAPABILITIES: modelCapabilities,
    },
    createProtocol: protocolFactory,
    createAppServer,
    nativeTrustStore: trustStore(false),
    persistedStateReader: async () => ({ version: 1, projects: [project] }),
    persistedStateWriter: async () => undefined,
  });

  await coordinator.start();
  await coordinator.refreshGitStatuses();
  expect(createAppServer).not.toHaveBeenCalled();
  expect(protocolFactory).not.toHaveBeenCalled();
  expect(
    coordinator.snapshot().projects[0]?.agents[0]?.runtimeError,
  ).toBeUndefined();
  await coordinator.shutdown();
});

test("native bootstrap restores only Protocol agents and gates App Server queues per target", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-mixed-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const repoRoot = join(dataRoot, "trusted-repo");
  await mkdir(repoRoot);
  const protocolFactory = vi.fn((options) =>
    createOpenAIResponsesProtocol(options),
  );
  const createAppServer = vi.fn((): AppServerTransport => {
    throw new Error("native runtime must not construct App Server");
  });
  const nativeProject: PersistedProjectV1 = {
    id: "project-native",
    name: "Native",
    repoRoot,
    gitCommonDir: join(repoRoot, ".git"),
    importedAt: new Date(0).toISOString(),
    trust: "trusted",
    owners: [
      {
        id: "owner-native",
        clientCreateOwnerId: "create-native",
        name: "Native Owner",
        prompt: "Prompt",
        model: "fixture-model",
        effort: "low",
        branch: "owner/native",
        worktreePath: join(repoRoot, "native-owner"),
        threadId: "protocol-thread",
        runtimeKind: "protocol",
        protocolRef: {
          version: 1,
          runtimeId: "runtime-native",
          sessionId: "session-native",
          provider: "openai-responses",
        },
      },
    ],
  };
  const appServerProject: PersistedProjectV1 = {
    id: "project-appserver",
    name: "App Server",
    repoRoot: join(dataRoot, "legacy-repo"),
    gitCommonDir: join(dataRoot, "legacy-repo", ".git"),
    importedAt: new Date(0).toISOString(),
    trust: "trusted",
    owners: [
      {
        id: "owner-appserver",
        clientCreateOwnerId: "create-appserver",
        name: "App Server Owner",
        prompt: "Prompt",
        model: "legacy-model",
        branch: "owner/appserver",
        worktreePath: join(dataRoot, "legacy-owner"),
        threadId: "appserver-thread",
        runtimeKind: "app-server",
      },
    ],
  };
  const coordinator = new Coordinator({
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-native-key",
      OWNERFLOW_MODEL_CAPABILITIES: modelCapabilities,
    },
    createProtocol: protocolFactory,
    createAppServer,
    nativeTrustStore: trustStore(true),
    persistedStateReader: async () => ({
      version: 1,
      projects: [nativeProject, appServerProject],
    }),
    persistedStateWriter: async () => undefined,
  });
  (
    coordinator as unknown as {
      ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
    }
  ).ensureProjectDefaultBranch = async () => true;

  await coordinator.start();
  const getReadiness = (
    coordinator as unknown as {
      getMessageDispatchReadiness(target: {
        kind: "agent";
        projectId: string;
        agentId: string;
      }): { ready: boolean; gate?: string };
    }
  ).getMessageDispatchReadiness.bind(coordinator);
  expect(protocolFactory).toHaveBeenCalledTimes(1);
  expect(createAppServer).not.toHaveBeenCalled();
  expect(
    getReadiness({
      kind: "agent",
      projectId: nativeProject.id,
      agentId: "owner-native",
    }),
  ).toEqual({ ready: true });
  expect(
    getReadiness({
      kind: "agent",
      projectId: appServerProject.id,
      agentId: "owner-appserver",
    }),
  ).toMatchObject({ ready: false, gate: "runtime-unavailable" });
  await coordinator.shutdown();
});

test("new Worker transport follows its persisted parent Owner runtime kind", async () => {
  const appServerCalls: string[] = [];
  const appServer: AppServerTransport = {
    initialize: async () => undefined,
    request: async <T = unknown>(method: string): Promise<T> => {
      appServerCalls.push(method);
      return { thread: { id: "thread-app-worker" } } as T;
    },
    notify: async () => undefined,
    respond: async () => undefined,
    reject: async () => undefined,
    stop: () => undefined,
  };
  const coordinator = new Coordinator({
    protocolEnv: { OPENAI_API_KEY: "synthetic-worker-key" },
    createAppServer: () => appServer,
    persistedStateReader: async () => emptyState(),
    persistedStateWriter: async () => undefined,
  });
  const internals = coordinator as unknown as {
    persistedState: PersistedStateV1;
    appServer: AppServerTransport | null;
    createWorkerControllerHost(): WorkerControllerHost;
  };
  internals.appServer = appServer;
  const baseProject: PersistedProjectV1 = {
    id: "project-worker-runtime",
    name: "Project",
    repoRoot: "/synthetic/project",
    gitCommonDir: "/synthetic/project/.git",
    importedAt: new Date(0).toISOString(),
    trust: "trusted",
    owners: [
      {
        id: "owner-native",
        clientCreateOwnerId: "owner-create",
        name: "Owner",
        prompt: "Prompt",
        model: "fixture-model",
        branch: "main",
        worktreePath: "/synthetic/owner",
        threadId: "protocol-thread",
        runtimeKind: "protocol",
        protocolRef: {
          version: 1,
          runtimeId: "runtime-owner",
          sessionId: "session-owner",
          provider: "openai-responses",
        },
      },
    ],
  };
  internals.persistedState = { version: 1, projects: [baseProject] };
  const host = internals.createWorkerControllerHost();

  const protocolWorker = await host.acquireWorkerCreationTransport(
    baseProject.id,
    "owner-native",
    "worker-native",
  );
  expect(protocolWorker.runtimeKind).toBe("protocol");
  expect(appServerCalls).toEqual([]);

  internals.persistedState = {
    version: 1,
    projects: [
      {
        ...baseProject,
        owners: [{ ...baseProject.owners[0]!, runtimeKind: "app-server" }],
      },
    ],
  };
  const appServerWorker = await host.acquireWorkerCreationTransport(
    baseProject.id,
    "owner-native",
    "worker-appserver",
  );
  expect(appServerWorker.runtimeKind).toBe("app-server");
  expect(appServerCalls).toEqual([]);
  await coordinator.shutdown();
});
