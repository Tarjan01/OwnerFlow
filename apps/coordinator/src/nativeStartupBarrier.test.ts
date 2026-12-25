import { request as requestHttp } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PersistedProjectV1,
  PersistedQueuedMessageV1,
  PersistedStateV1,
  PersistedUserMessageAttemptV1,
  PersistedUserMessageOutcomeV1,
  RepositoryInspectionResponse,
} from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";

const inspections = vi.hoisted(() => vi.fn());
vi.mock("./git/repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./git/repository")>();
  return { ...actual, inspectRepository: inspections };
});

import { createCoordinatorServer } from "./server";
import type { ProjectTrustStore } from "./project/lifecycle";

let dataRoot = "";
const servers: Array<Awaited<ReturnType<typeof createCoordinatorServer>>> = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  dataRoot = "";
});

async function post<T>(
  url: string,
  body: unknown,
): Promise<{
  status: number;
  body: T;
}> {
  return new Promise((resolve, reject) => {
    const request = requestHttp(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.on("end", () => {
          try {
            resolve({
              status: response.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as T,
            });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}

function oldProject(repoRoot: string): PersistedProjectV1 {
  return {
    id: "project-old",
    name: "Old project",
    repoRoot,
    gitCommonDir: join(repoRoot, ".git"),
    importedAt: new Date(0).toISOString(),
    trust: "trusted",
    owners: [
      {
        id: "owner-old",
        clientCreateOwnerId: "create-old",
        name: "Old Owner",
        prompt: "Old prompt",
        model: "app-model",
        branch: "owner/old",
        worktreePath: join(repoRoot, "owner-old"),
        threadId: "app-thread-old",
        runtimeKind: "app-server",
      },
    ],
  };
}

function oldQueuedMessage(projectId: string): PersistedQueuedMessageV1 {
  return {
    version: 1,
    clientUserMessageId: "old-uncertain-message",
    targetKind: "agent",
    targetId: "owner-old",
    projectId,
    conversationId: "owner-old-conversation",
    threadId: "app-thread-old",
    body: "Keep this queued message",
    dispatchMode: "queue",
    createdAt: new Date(0).toISOString(),
    outcomeUnknown: true,
    error: "Previous send outcome is unknown",
  };
}

function inspection(repoPath: string): RepositoryInspectionResponse {
  const canonicalRoot = repoPath;
  return {
    repoPath,
    canonicalRoot,
    trustBackend: "native",
    commonDir: join(canonicalRoot, ".git"),
    currentBranch: "main",
    currentHead: canonicalRoot.endsWith("new-repo") ? "new-head" : "old-head",
    shortHead: canonicalRoot.endsWith("new-repo") ? "new-head" : "old-head",
    clean: true,
    dirtyPaths: [],
    isBare: false,
    alreadyTrusted: false,
    trustKeyPath: 'projects."' + canonicalRoot + '".trust_level',
  };
}

test("inspect/import routes wait for persisted history before responding or authorizing", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-start-barrier-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  inspections.mockImplementation(async (repoPath: string) =>
    inspection(repoPath),
  );

  let releaseReader!: (state: PersistedStateV1) => void;
  let signalReaderStarted!: () => void;
  const readerStarted = new Promise<void>((resolve) => {
    signalReaderStarted = resolve;
  });
  const gatedState = new Promise<PersistedStateV1>((resolve) => {
    releaseReader = resolve;
  });
  const old = oldProject("/synthetic/old-repo");
  const oldMessage = oldQueuedMessage(old.id);
  const reader = vi.fn(async () => {
    signalReaderStarted();
    return gatedState;
  });
  const writtenStates: PersistedStateV1[] = [];
  const writer = vi.fn(async (state: PersistedStateV1) => {
    writtenStates.push(structuredClone(state));
  });
  const trustedRoots = new Set<string>();
  const trustRoot = vi.fn(async (root: string) => {
    trustedRoots.add(root);
  });
  const trustStore: ProjectTrustStore = {
    isTrustedRoot: async (root) => trustedRoots.has(root),
    trustRoot,
  };
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-start-barrier-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "fixture-model": {
          contextWindowTokens: 96_000,
          outputReserveTokens: 8_000,
          supportedReasoningEfforts: ["low"],
          defaultReasoningEffort: "low",
        },
      }),
    },
    createAppServer: () => {
      throw new Error("Native startup must not create App Server");
    },
    nativeTrustStore: trustStore,
    persistedStateReader: reader,
    persistedStateWriter: writer,
  });
  servers.push(server);
  await readerStarted;

  let signalAllStartsEntered!: () => void;
  let startCallCount = 0;
  const allStartsEntered = new Promise<void>((resolve) => {
    signalAllStartsEntered = resolve;
  });
  const realStart = server.runtime.start.bind(server.runtime);
  const startSpy = vi
    .spyOn(server.runtime, "start")
    .mockImplementation(async () => {
      startCallCount += 1;
      if (startCallCount === 3) signalAllStartsEntered();
      await realStart();
    });

  let inspectSettled = false;
  let importedSettled = false;
  let routePromises: Promise<unknown>[] = [];
  try {
    const oldInspectionPromise = post<RepositoryInspectionResponse>(
      server.url + "/api/repositories/inspect",
      { repoPath: old.repoRoot },
    ).then((result) => {
      inspectSettled = true;
      return result;
    });
    const newInspectionPromise = post<RepositoryInspectionResponse>(
      server.url + "/api/repositories/inspect",
      { repoPath: "/synthetic/new-repo" },
    );
    const importPromise = post<{
      project: { id: string; repoPath: string };
    }>(server.url + "/api/projects/import", {
      repoPath: "/synthetic/new-repo",
      projectName: "New project",
      canonicalRoot: "/synthetic/new-repo",
      expectedHead: "new-head",
      confirmTrust: true,
    }).then((result) => {
      importedSettled = true;
      return result;
    });
    routePromises = [oldInspectionPromise, newInspectionPromise, importPromise];
    await allStartsEntered;
    expect(startSpy).toHaveBeenCalledTimes(3);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(inspectSettled).toBe(false);
    expect(importedSettled).toBe(false);
    expect(writer).not.toHaveBeenCalled();
    expect(trustRoot).not.toHaveBeenCalled();
    expect(inspections).not.toHaveBeenCalled();

    releaseReader({
      version: 1,
      projects: [old],
      queuedMessages: [oldMessage],
    });
    const oldInspection = await oldInspectionPromise;
    const newInspection = await newInspectionPromise;
    const imported = await importPromise;

    expect(oldInspection).toMatchObject({
      status: 200,
      body: {
        canonicalRoot: old.repoRoot,
        alreadyImported: true,
        existingProjectId: old.id,
      },
    });
    expect(newInspection).toMatchObject({
      status: 200,
      body: { canonicalRoot: "/synthetic/new-repo" },
    });
    expect(newInspection.body.alreadyImported).toBeUndefined();
    expect(imported.status).toBe(200);
    expect(imported.body.project.repoPath).toBe("/synthetic/new-repo");
    expect(trustRoot).toHaveBeenCalledWith("/synthetic/new-repo");
    const saved = (
      server.runtime as unknown as { persistedState: PersistedStateV1 }
    ).persistedState;
    expect(saved.projects.map((project) => project.id)).toEqual([
      old.id,
      imported.body.project.id,
    ]);
    expect(saved.queuedMessages).toEqual([oldMessage]);
    expect(writer).toHaveBeenCalledTimes(1);
    expect(writer).toHaveBeenCalledWith(saved);
    expect(writtenStates).toEqual([
      expect.objectContaining({
        projects: expect.arrayContaining([
          expect.objectContaining({ id: old.id }),
          expect.objectContaining({ id: imported.body.project.id }),
        ]),
        queuedMessages: [oldMessage],
      }),
    ]);
  } finally {
    releaseReader({
      version: 1,
      projects: [old],
      queuedMessages: [oldMessage],
    });
    await Promise.allSettled(routePromises);
  }
});

test("recovery-failed native startup rejects inspect and import without trust or state writes", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-recovery-block-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const repoRoot = join(dataRoot, "recovery-repo");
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
  inspections.mockImplementation(async (repoPath: string) =>
    inspection(repoPath),
  );

  const old = oldProject(repoRoot);
  old.open = true;
  old.defaultBranch = "main";
  old.owners = [
    {
      id: "owner-valid-protocol",
      clientCreateOwnerId: "create-valid-owner",
      name: "Owner",
      prompt: "Synthetic prompt",
      model: "fixture-model",
      effort: "low",
      branch: "main",
      worktreePath: repoRoot,
      threadId: "thread-owner",
      runtimeKind: "protocol",
      protocolRef: {
        version: 1,
        runtimeId: "runtime-owner",
        sessionId: "session-owner",
        provider: "openai-responses",
      },
    },
  ];
  const ownerId = old.owners[0]!.id;
  const oldMessage: PersistedQueuedMessageV1 = {
    version: 1,
    clientUserMessageId: "accepted-recovery-message",
    targetKind: "agent",
    targetId: ownerId,
    projectId: old.id,
    conversationId: ownerId + "-conversation",
    threadId: "thread-owner",
    body: "Accepted before native recovery failure",
    dispatchMode: "queue",
    createdAt: new Date(0).toISOString(),
    acceptedAt: new Date(0).toISOString(),
    acceptedTurnId: "accepted-turn-before-recovery-failure",
    latestAttemptId: "accepted-attempt-before-recovery-failure",
  };
  const acceptedAttempt: PersistedUserMessageAttemptV1 = {
    version: 1,
    wireRequestId: "accepted-attempt-before-recovery-failure",
    targetKind: "agent",
    targetId: ownerId,
    projectId: old.id,
    conversationId: oldMessage.conversationId,
    threadId: oldMessage.threadId,
    inputText: "user: " + oldMessage.body,
    members: [
      {
        clientUserMessageId: oldMessage.clientUserMessageId,
        body: oldMessage.body,
        dispatchMode: "queue",
        createdAt: oldMessage.createdAt,
      },
    ],
    createdAt: oldMessage.createdAt,
  };
  const conflictingOutcome: PersistedUserMessageOutcomeV1 = {
    version: 1,
    clientUserMessageId: oldMessage.clientUserMessageId,
    targetKind: "agent",
    targetId: "different-owner",
    projectId: old.id,
    body: "Conflicting old identity",
    dispatchMode: "queue",
    outcome: "accepted",
    turnId: "different-turn",
    createdAt: oldMessage.createdAt,
    acceptedAt: oldMessage.acceptedAt,
    latestAttemptId: oldMessage.latestAttemptId,
  };
  const initialState: PersistedStateV1 = {
    version: 1,
    projects: [old],
    queuedMessages: [oldMessage],
    userMessageAttempts: [acceptedAttempt],
    userMessageOutcomes: [conflictingOutcome],
  };
  const writer = vi.fn(async (_state: PersistedStateV1) => undefined);
  const trustedRoots = new Set([repoRoot]);
  const trustRoot = vi.fn(async (root: string) => {
    trustedRoots.add(root);
  });
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-recovery-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "fixture-model": {
          contextWindowTokens: 96_000,
          outputReserveTokens: 8_000,
          supportedReasoningEfforts: ["low"],
          defaultReasoningEffort: "low",
        },
      }),
    },
    createAppServer: () => {
      throw new Error("Native recovery test must not create App Server");
    },
    nativeTrustStore: {
      isTrustedRoot: async (root) => trustedRoots.has(root),
      trustRoot,
    },
    persistedStateReader: async () => structuredClone(initialState),
    persistedStateWriter: writer,
  });
  servers.push(server);

  await server.runtime.start();
  expect(server.runtime.snapshot().runtime).toMatchObject({
    status: "recovery-failed",
    message: "Persisted project recovery failed",
  });
  const startupWriteCount = writer.mock.calls.length;
  const startupPersistedState = structuredClone(
    (server.runtime as unknown as { persistedState: PersistedStateV1 })
      .persistedState,
  );
  const inspectionCallsBefore = inspections.mock.calls.length;
  const inspectResult = await post<Record<string, unknown>>(
    server.url + "/api/repositories/inspect",
    { repoPath: "/synthetic/new-repo" },
  );
  const importResult = await post<Record<string, unknown>>(
    server.url + "/api/projects/import",
    {
      repoPath: "/synthetic/new-repo",
      projectName: "New project",
      canonicalRoot: "/synthetic/new-repo",
      expectedHead: "new-head",
      confirmTrust: true,
    },
  );

  expect(inspectResult.status).toBe(500);
  expect(JSON.stringify(inspectResult.body)).toContain(
    "Persisted project recovery failed",
  );
  expect(importResult.status).toBe(500);
  expect(JSON.stringify(importResult.body)).toContain(
    "Persisted project recovery failed",
  );
  expect(inspections.mock.calls.length).toBe(inspectionCallsBefore);
  expect(trustRoot).not.toHaveBeenCalled();
  expect(writer).toHaveBeenCalledTimes(startupWriteCount);
  const state = (
    server.runtime as unknown as { persistedState: PersistedStateV1 }
  ).persistedState;
  expect(state).toEqual(startupPersistedState);
  expect(state.projects).toEqual([old]);
  expect(state.queuedMessages).toEqual([oldMessage]);
});
