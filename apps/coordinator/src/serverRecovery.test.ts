import { request as requestHttp } from "node:http";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type {
  BrowserState,
  DiagnosticsRecord,
  Message,
  PersistedQueuedMessageV1,
  PersistedStateV1,
} from "@ownerflow/shared";
import { expect, test, vi } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { AppServerRequestError } from "./app-server/client";
import { CoordinatorLogger } from "./diagnostics/logger";
import { createCoordinatorServer } from "./server";
import { initialMessageConflictState } from "./messaging/recoveryTestFixture";

class RecoveryTransport implements AppServerTransport {
  readonly calls: string[] = [];
  stopped = false;

  async initialize(): Promise<unknown> {
    return {};
  }
  async request<T = unknown>(method: string): Promise<T> {
    this.calls.push(method);
    if (method === "account/read") {
      return { account: { type: "apiKey" }, requiresOpenaiAuth: true } as T;
    }
    if (method === "thread/resume") {
      return {
        thread: { id: "thread-a", status: { type: "idle" }, turns: [] },
      } as T;
    }
    throw new Error("Unexpected request: " + method);
  }
  async notify(): Promise<void> {}
  async respond(): Promise<void> {}
  async reject(): Promise<void> {}
  stop(): void {
    this.stopped = true;
  }
}

class SendErrorTransport extends RecoveryTransport {
  constructor(private readonly sendError: Error) {
    super();
  }

  override async request<T = unknown>(method: string): Promise<T> {
    if (method === "thread/resume") {
      return {
        thread: {
          id: "thread-a",
          status: { type: "active" },
          turns: [{ id: "active-turn", status: "inProgress", items: [] }],
        },
      } as T;
    }
    if (method === "turn/start" || method === "turn/steer") {
      throw this.sendError;
    }
    return super.request<T>(method);
  }
}

class CapturingTurnTransport extends RecoveryTransport {
  readonly turnRequests: Array<{ method: string; params: any }> = [];
  private turnCounter = 0;

  override async request<T = unknown>(
    method: string,
    params?: unknown,
  ): Promise<T> {
    if (method === "account/read") {
      this.calls.push(method);
      return { account: { type: "apiKey" }, requiresOpenaiAuth: true } as T;
    }
    if (method === "model/list") {
      this.calls.push(method);
      return { data: [] } as T;
    }
    if (method === "thread/resume") {
      this.calls.push(method);
      const threadId = (params as { threadId: string }).threadId;
      return {
        thread: {
          id: threadId,
          status: { type: "idle" },
          turns: [],
        },
        sandbox: { type: "readOnly" },
      } as T;
    }
    if (method === "turn/start") {
      this.calls.push(method);
      this.turnRequests.push({ method, params });
      this.turnCounter += 1;
      return {
        turn: {
          id: "captured-start-turn-" + this.turnCounter,
          status: "inProgress",
          items: [],
        },
      } as T;
    }
    if (method === "turn/steer") {
      this.calls.push(method);
      this.turnRequests.push({ method, params });
      this.turnCounter += 1;
      return { turnId: "captured-steer-turn-" + this.turnCounter } as T;
    }
    return super.request<T>(method);
  }
}

function request(
  url: string,
  method = "GET",
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = requestHttp(url, {
      method,
      headers: {
        ...(payload
          ? {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(payload)),
            }
          : {}),
        ...headers,
      },
    });
    req.on("error", reject);
    req.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        }),
      );
    });
    req.end(payload);
  });
}

function requestBytes(
  url: string,
  headers?: Record<string, string>,
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const req = requestHttp(url, { headers });
    req.on("error", reject);
    req.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        }),
      );
    });
    req.end();
  });
}

test("recovery repair honors the opt-in lightweight timeline snapshot", async () => {
  const history: Message[] = [
    {
      id: "history",
      authorKind: "owner",
      authorLabel: "Owner",
      kind: "message",
      body: "Historical row",
      createdAt: "2026-11-19T00:00:00.000Z",
      deliveryStatus: "sent",
    },
    {
      id: "queued",
      authorKind: "user",
      authorLabel: "User",
      kind: "message",
      body: "Queued row",
      createdAt: "2026-11-19T00:00:01.000Z",
      deliveryStatus: "queued",
      dispatchMode: "queue",
    },
  ];
  const state: BrowserState = {
    revision: 1,
    runtime: { status: "ready", message: "Ready" },
    activeProjectId: "project-repair",
    projects: [
      {
        id: "project-repair",
        name: "Repair",
        repoPath: "/repo",
        origin: "live",
        badge: "Live",
        selection: {
          kind: "conversation",
          conversationId: "conversation-repair",
        },
        memory: [],
        expandedFolderIds: [],
        conversations: [
          {
            id: "conversation-repair",
            kind: "owner",
            title: "Owner",
            origin: "live",
            messages: history,
            timelineItems: history,
          },
        ],
        agents: [],
        ownerRequests: [],
      },
    ],
  };
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new RecoveryTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => {},
  });
  try {
    await server.runtime.start();
    (server.runtime as unknown as { state: BrowserState }).state = state;
    vi.spyOn(server.runtime, "repairRecovery").mockResolvedValue(undefined);

    const full = await request(server.url + "/api/recovery/repair", "POST", {});
    expect(full.status).toBe(200);
    expect(full.body.state.projects[0].conversations[0].messages).toHaveLength(
      2,
    );

    const paged = await request(
      server.url + "/api/recovery/repair",
      "POST",
      {},
      { "x-ownerflow-timeline": "paged" },
    );
    expect(paged.status).toBe(200);
    expect(paged.body.state.projects[0].conversations[0].messages).toEqual([]);
    expect(paged.body.state.projects[0].conversations[0].timelineItems).toEqual(
      [expect.objectContaining({ id: "queued" })],
    );
  } finally {
    await server.close();
  }
});

function acceptedState(): PersistedStateV1 {
  const member = {
    clientUserMessageId: "accepted-before-restart",
    body: "Previously accepted",
    dispatchMode: "queue" as const,
    createdAt: "2026-11-08T00:00:00.000Z",
  };
  return {
    version: 1,
    activeProjectId: "project-a",
    projects: [
      {
        id: "project-a",
        name: "Project A",
        repoRoot: "/nonexistent/ownerflow-test",
        gitCommonDir: "/nonexistent/ownerflow-test/.git",
        importedAt: member.createdAt,
        trust: "trusted",
        owners: [
          {
            id: "owner-a",
            clientCreateOwnerId: "create-owner-a",
            name: "Owner A",
            prompt: "Work carefully",
            branch: "owner/a",
            worktreePath: "/nonexistent/ownerflow-test/owner",
            threadId: "thread-a",
          },
        ],
      },
    ],
    userMessageAttempts: [
      {
        version: 1,
        wireRequestId: "accepted-attempt",
        targetKind: "agent",
        targetId: "owner-a",
        projectId: "project-a",
        conversationId: "owner-a-conversation",
        threadId: "thread-a",
        inputText: "user: Previously accepted",
        members: [member],
        createdAt: member.createdAt,
      },
    ],
    queuedMessages: [
      {
        version: 1,
        clientUserMessageId: "unknown-head",
        targetKind: "agent",
        targetId: "owner-a",
        projectId: "project-a",
        conversationId: "owner-a-conversation",
        threadId: "thread-a",
        body: "Unknown before restart",
        dispatchMode: "queue",
        createdAt: "2026-11-07T23:59:00.000Z",
        requiresRetry: true,
        outcomeUnknown: true,
        error: "Previous send outcome is unknown",
      } satisfies PersistedQueuedMessageV1,
      {
        version: 1,
        ...member,
        targetKind: "agent",
        targetId: "owner-a",
        projectId: "project-a",
        conversationId: "owner-a-conversation",
        threadId: "thread-a",
        latestAttemptId: "accepted-attempt",
        acceptedTurnId: "accepted-turn",
      },
    ],
  };
}

test("explicit async-question input reaches Owner, Worker, and Temporary start and steer unchanged", async () => {
  const taskRoot = await mkdtemp(join(tmpdir(), "ownerflow-async-choice-"));
  const dataDir = join(taskRoot, "data");
  const repoRoot = join(taskRoot, "repo");
  const scratchPath = join(
    dataDir,
    "temporary-sessions",
    "temporary-async-wire",
    "scratch",
  );
  const previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataDir;
  await mkdir(repoRoot, { recursive: true });
  await mkdir(scratchPath, { recursive: true });

  const state = acceptedState();
  state.queuedMessages = [];
  state.userMessageAttempts = [];
  state.userMessageOutcomes = [];
  const project = state.projects[0]!;
  project.repoRoot = repoRoot;
  project.gitCommonDir = join(repoRoot, ".git");
  project.artifactStorage = { mode: "project-local" };
  project.owners[0]!.worktreePath = repoRoot;
  project.workers = [
    {
      id: "worker-async-wire",
      clientCreateWorkerId: "create-worker-async-wire",
      ownerId: "owner-a",
      name: "Wire Worker",
      task: "Verify structured input",
      prompt: "Work carefully",
      presetId: "implementation-worker",
      model: "gpt-5",
      threadId: "worker-async-wire-thread",
      workspaceAccess: "read-only",
      createdAt: "2026-11-20T00:00:00.000Z",
    },
  ];
  state.temporarySessions = [
    {
      id: "temporary-async-wire",
      clientCreateTemporarySessionId: "create-temporary-async-wire",
      title: "Wire Temporary",
      threadId: "temporary-async-wire-thread",
      scratchPath,
      presetKind: "owner",
      presetId: "frontend-owner",
      model: "gpt-5",
      permissions: { network: false, localRead: true, localWrite: false },
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      open: false,
      developerInstructions: "Temporary session instructions",
    },
  ];
  const writes: PersistedStateV1[] = [];
  const transport = new CapturingTurnTransport();
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => state,
    persistedStateWriter: async (next) => {
      writes.push(structuredClone(next));
    },
  });

  try {
    await server.runtime.start();
    const envelope =
      '<send_user_message_question_reply>[{"questionItemId":"[\\"request_user_input_async\\",\\"agent-message\\",0]","question":"Pick one","answer":"Option A"}]</send_user_message_question_reply>';
    const targets = [
      {
        path: "/api/owners/owner-a/messages",
        resumePath: undefined,
        id: "async-wire-owner",
      },
      {
        path: "/api/workers/worker-async-wire/messages",
        resumePath: undefined,
        id: "async-wire-worker",
      },
      {
        path: "/api/temporary-sessions/temporary-async-wire/messages",
        resumePath: "/api/temporary-sessions/temporary-async-wire/resume",
        id: "async-wire-temporary",
      },
    ];

    for (const target of targets) {
      if (target.resumePath) {
        const resumed = await request(
          server.url + target.resumePath,
          "POST",
          { clientResumeTemporarySessionId: target.id + "-resume" },
        );
        expect(
          resumed.status,
          `${target.resumePath} response: ${JSON.stringify(resumed.body)}`,
        ).toBe(200);
        expect(resumed.body, `${target.resumePath} response body`).toMatchObject(
          { accepted: true, clientResumeTemporarySessionId: target.id + "-resume" },
        );
      }
      const started = await request(server.url + target.path, "POST", {
        clientUserMessageId: target.id + "-start",
        body: envelope,
        inputKind: "codex-async-question-reply",
        dispatchMode: "queue",
      });
      expect(
        started.status,
        `${target.path} start response: ${JSON.stringify(started.body)}`,
      ).toBe(200);
      expect(started.body, `${target.path} start response body`).toMatchObject({
        accepted: true,
        outcome: "accepted",
      });

      const steered = await request(server.url + target.path, "POST", {
        clientUserMessageId: target.id + "-steer",
        body: envelope,
        inputKind: "codex-async-question-reply",
        dispatchMode: "steer",
      });
      expect(
        steered.status,
        `${target.path} steer response: ${JSON.stringify(steered.body)}`,
      ).toBe(200);
      expect(steered.body, `${target.path} steer response body`).toMatchObject({
        accepted: true,
        outcome: "accepted",
      });
    }

    expect(transport.turnRequests.map((entry) => entry.method)).toEqual([
      "turn/start",
      "turn/steer",
      "turn/start",
      "turn/steer",
      "turn/start",
      "turn/steer",
    ]);
    expect(
      transport.turnRequests.map(
        (entry) => (entry.params as { input: Array<{ text: string }> }).input[0]!.text,
      ),
    ).toEqual(Array.from({ length: 6 }, () => envelope));

    const attempts = writes.flatMap((write) => write.userMessageAttempts ?? []);
    const outcomes = writes.flatMap((write) => write.userMessageOutcomes ?? []);
    for (const target of targets) {
      for (const suffix of ["start", "steer"]) {
        const clientUserMessageId = target.id + "-" + suffix;
        expect(
          outcomes.find(
            (entry) => entry.clientUserMessageId === clientUserMessageId,
          ),
        ).toMatchObject({
          clientUserMessageId,
          body: envelope,
          inputKind: "codex-async-question-reply",
          dispatchMode: suffix === "start" ? "queue" : "steer",
        });
        if (suffix === "steer") continue;

        const attempt = attempts.find((entry) =>
          entry.members.some(
            (member) => member.clientUserMessageId === clientUserMessageId,
          ),
        );
        expect(attempt).toMatchObject({
          inputText: envelope,
          members: [
            {
              clientUserMessageId,
              inputKind: "codex-async-question-reply",
            },
          ],
        });
      }
    }

    const invalidKind = await request(
      server.url + "/api/owners/owner-a/messages",
      "POST",
      {
        clientUserMessageId: "async-wire-invalid",
        body: envelope,
        inputKind: "user-prefix-is-not-a-format",
      },
    );
    expect(invalidKind.status).toBe(400);
    expect(transport.turnRequests).toHaveLength(6);
  } finally {
    await server.close();
    if (previousDataDir === undefined) {
      delete process.env.OWNERFLOW_DATA_DIR;
    } else {
      process.env.OWNERFLOW_DATA_DIR = previousDataDir;
    }
    await rm(taskRoot, { recursive: true, force: true });
  }
});

async function startEmptyStateServer() {
  const transport = new RecoveryTransport();
  const originalRequest = transport.request.bind(transport);
  transport.request = async <T = unknown>(method: string): Promise<T> => {
    if (method === "model/list") {
      transport.calls.push(method);
      return { data: [] } as T;
    }
    return originalRequest<T>(method);
  };
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();
  return server;
}

test("revalidates state after refresh with instance, revision, and detail-specific weak ETags", async () => {
  const server = await startEmptyStateServer();
  let restartedServer:
    Awaited<ReturnType<typeof startEmptyStateServer>> | undefined;
  try {
    const first = await requestBytes(server.url + "/api/state");
    const firstEtag = first.headers.etag;
    expect(first.status).toBe(200);
    expect(firstEtag).toMatch(/^W\/"[^"]+"$/);
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    expect(first.headers.vary).toBe(
      "Accept-Encoding, X-OwnerFlow-Activity-Details, X-OwnerFlow-Timeline",
    );

    const refreshOrder: string[] = [];
    const refreshGit = vi
      .spyOn(server.runtime, "refreshGitStatuses")
      .mockImplementation(async () => {
        refreshOrder.push("git-memory");
        return server.runtime.snapshot();
      });
    const refreshModel = vi
      .spyOn(server.runtime, "refreshModelCatalog")
      .mockImplementation(async () => {
        refreshOrder.push("model");
        return undefined;
      });

    const strongTag = String(firstEtag).slice(2);
    const listedMatch = await requestBytes(server.url + "/api/state", {
      "if-none-match": 'W/"another-tag", ' + strongTag,
    });
    expect(listedMatch.status).toBe(304);
    expect(listedMatch.body).toHaveLength(0);
    expect(listedMatch.headers.etag).toBe(firstEtag);
    expect(listedMatch.headers["cache-control"]).toBe("private, no-cache");
    expect(listedMatch.headers.vary).toBe(
      "Accept-Encoding, X-OwnerFlow-Activity-Details, X-OwnerFlow-Timeline",
    );
    expect(refreshOrder).toEqual(["git-memory", "model"]);
    expect(refreshGit).toHaveBeenCalledTimes(1);
    expect(refreshModel).toHaveBeenCalledTimes(1);

    const wildcardMatch = await requestBytes(server.url + "/api/state", {
      "if-none-match": "*",
    });
    expect(wildcardMatch.status).toBe(304);
    expect(wildcardMatch.body).toHaveLength(0);

    const lazy = await requestBytes(server.url + "/api/state", {
      "if-none-match": String(firstEtag),
      "x-ownerflow-activity-details": "lazy",
    });
    expect(lazy.status).toBe(200);
    expect(lazy.headers.etag).not.toBe(firstEtag);
    const lazyMatch = await requestBytes(server.url + "/api/state", {
      "if-none-match": String(lazy.headers.etag),
      "x-ownerflow-activity-details": "lazy",
    });
    expect(lazyMatch.status).toBe(304);
    expect(lazyMatch.body).toHaveLength(0);

    const runtimeWithSetRuntime = server.runtime as unknown as {
      setRuntime(
        runtime: ReturnType<typeof server.runtime.snapshot>["runtime"],
      ): void;
    };
    refreshOrder.length = 0;
    refreshGit.mockImplementation(async () => {
      refreshOrder.push("git-memory");
      runtimeWithSetRuntime.setRuntime({
        ...server.runtime.snapshot().runtime,
        message: "Refreshed Git and Memory",
      });
      return server.runtime.snapshot();
    });
    refreshModel.mockImplementation(async () => {
      refreshOrder.push("model");
      return undefined;
    });
    const refreshed = await requestBytes(server.url + "/api/state", {
      "if-none-match": String(firstEtag),
    });
    expect(refreshOrder).toEqual(["git-memory", "model"]);
    expect(refreshGit).toHaveBeenCalledTimes(5);
    expect(refreshModel).toHaveBeenCalledTimes(5);
    expect(refreshed.status).toBe(200);
    expect(refreshed.headers.etag).not.toBe(firstEtag);

    restartedServer = await startEmptyStateServer();
    const otherInstance = await requestBytes(
      restartedServer.url + "/api/state",
      { "if-none-match": String(refreshed.headers.etag) },
    );
    expect(otherInstance.status).toBe(200);
    expect(otherInstance.headers.etag).not.toBe(refreshed.headers.etag);
  } finally {
    await server.close();
    await restartedServer?.close();
  }
});

test("negotiates gzip for state snapshots without changing entity bytes", async () => {
  const transport = new RecoveryTransport();
  const originalRequest = transport.request.bind(transport);
  transport.request = async <T = unknown>(method: string): Promise<T> => {
    if (method === "model/list") return { data: [] } as T;
    return originalRequest<T>(method);
  };
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => acceptedState(),
    persistedStateWriter: async () => undefined,
  });
  try {
    await server.runtime.start();
    const identity = await requestBytes(server.url + "/api/state", {
      "accept-encoding": "identity",
    });
    const gzip = await requestBytes(server.url + "/api/state", {
      "accept-encoding": "gzip",
    });
    const decompressed = gunzipSync(gzip.body);

    expect(identity.status).toBe(200);
    expect(identity.headers["content-type"]).toBe(
      "application/json; charset=utf-8",
    );
    expect(identity.headers["content-encoding"]).toBeUndefined();
    expect(identity.headers.vary).toBe(
      "Accept-Encoding, X-OwnerFlow-Activity-Details, X-OwnerFlow-Timeline",
    );
    expect(gzip.status).toBe(200);
    expect(gzip.headers["content-type"]).toBe(
      "application/json; charset=utf-8",
    );
    expect(gzip.headers["content-encoding"]).toBe("gzip");
    expect(gzip.headers.vary).toBe(
      "Accept-Encoding, X-OwnerFlow-Activity-Details, X-OwnerFlow-Timeline",
    );
    expect(decompressed.equals(identity.body)).toBe(true);
    expect(gzip.body.length).toBeLessThan(identity.body.length);

    const reduction =
      ((identity.body.length - gzip.body.length) / identity.body.length) * 100;
    console.info(
      "GET /api/state entity bytes: identity=" +
        identity.body.length +
        ", gzip=" +
        gzip.body.length +
        ", reduction=" +
        reduction.toFixed(2) +
        "%",
    );
  } finally {
    await server.close();
  }
});

test("HTTP repair recovers proven initial-message collisions without restarting or resending", async () => {
  const state = initialMessageConflictState();
  const historical = structuredClone(state.userMessageOutcomes![0]);
  const transport = new RecoveryTransport();
  const originalRequest = transport.request.bind(transport);
  transport.request = async <T = unknown>(
    method: string,
    params?: unknown,
  ): Promise<T> => {
    if (method === "model/list") return { data: [] } as T;
    if (method === "turn/start") {
      transport.calls.push(method);
      return {
        turn: { id: "new-message-turn", status: "inProgress", items: [] },
      } as T;
    }
    if (method === "thread/resume") {
      transport.calls.push(method);
      return {
        thread: {
          id: (params as { threadId: string }).threadId,
          status: { type: "idle" },
          turns: [],
        },
      } as T;
    }
    return originalRequest<T>(method);
  };
  const writes: PersistedStateV1[] = [];
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
    persistedStateReader: async () => state,
    persistedStateWriter: async (next) => {
      writes.push(structuredClone(next));
    },
  });
  try {
    await expect(server.runtime.start()).rejects.toThrow(
      "clientUserMessageId conflicts",
    );
    const before = await request(server.url + "/api/state");
    expect(before.body.state.runtime).toMatchObject({
      status: "recovery-failed",
      repair: { kind: "worker-initial-message-conflict", messageCount: 1 },
    });
    const resumeCount = transport.calls.filter(
      (method) => method === "thread/resume",
    ).length;
    const repaired = await request(
      server.url + "/api/recovery/repair",
      "POST",
      {},
    );
    expect(repaired.status).toBe(200);
    expect(repaired.body.state.runtime.status).toBe("ready");
    expect(repaired.body.state.runtime.repair).toBeUndefined();
    await expect(server.runtime.start()).resolves.toBeUndefined();
    expect(
      transport.calls.filter((method) => method === "thread/resume"),
    ).toHaveLength(resumeCount);
    expect(transport.calls).not.toContain("turn/start");
    expect(transport.calls).not.toContain("turn/steer");
    const persisted = writes.at(-1)!;
    expect(persisted.queuedMessages).toBeUndefined();
    expect(persisted.userMessageOutcomes).toHaveLength(2);
    expect(persisted.userMessageOutcomes![0]).toEqual(historical);
    expect(persisted.userMessageOutcomes![1]).toMatchObject({
      targetId: "worker-new",
      turnId: "current-turn",
    });
    const second = await request(
      server.url + "/api/recovery/repair",
      "POST",
      {},
    );
    expect(second.status).toBe(500);
    expect(second.body.detail).toContain("no supported repair");
    expect(
      (await request(server.url + "/api/state")).body.state.runtime.status,
    ).toBe("ready");
    const send = await request(
      server.url + "/api/workers/worker-new/messages",
      "POST",
      {
        clientUserMessageId: "new-message-after-repair",
        body: "Continue work",
        dispatchMode: "queue",
      },
    );
    expect(send.status).toBe(200);
    expect(send.body.accepted).toBe(true);
    expect(
      transport.calls.filter((method) => method === "turn/start"),
    ).toHaveLength(1);
  } finally {
    await server.close();
  }
});

test("repair storage failure preserves original identities and remains retryable", async () => {
  const state = initialMessageConflictState();
  const transport = new RecoveryTransport();
  let failRepairWrite = false;
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
    persistedStateReader: async () => state,
    persistedStateWriter: async () => {
      if (failRepairWrite) throw new Error("Repair disk write failed");
    },
  });
  try {
    await expect(server.runtime.start()).rejects.toThrow(
      "clientUserMessageId conflicts",
    );
    const internals = server.runtime as unknown as {
      persistedState: PersistedStateV1;
    };
    const before = structuredClone(internals.persistedState);
    failRepairWrite = true;
    const result = await request(
      server.url + "/api/recovery/repair",
      "POST",
      {},
    );
    expect(result.status).toBe(500);
    expect(internals.persistedState).toEqual(before);
    expect(server.runtime.snapshot().runtime).toMatchObject({
      status: "recovery-failed",
      repair: { messageCount: 1 },
    });
    failRepairWrite = false;
    const retry = await request(
      server.url + "/api/recovery/repair",
      "POST",
      {},
    );
    expect(retry.status).toBe(200);
    expect(internals.persistedState.queuedMessages).toBeUndefined();
    expect(transport.calls).not.toContain("turn/start");
    expect(transport.calls).not.toContain("turn/steer");
  } finally {
    await server.close();
  }
});

test("does not advertise or execute repairs with incomplete acceptance evidence", async () => {
  const state = initialMessageConflictState();
  state.userMessageAttempts![0]!.members[0]!.body = "Mismatched evidence";
  const writer = vi.fn(async () => {});
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new RecoveryTransport(),
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
    persistedStateReader: async () => state,
    persistedStateWriter: writer,
  });
  try {
    await expect(server.runtime.start()).rejects.toThrow(
      "clientUserMessageId conflicts",
    );
    const snapshot = await request(server.url + "/api/state");
    expect(snapshot.body.state.runtime.status).toBe("recovery-failed");
    expect(snapshot.body.state.runtime.repair).toBeUndefined();
    const before = writer.mock.calls.length;
    const repair = await request(
      server.url + "/api/recovery/repair",
      "POST",
      {},
    );
    expect(repair.status).toBe(500);
    expect(writer.mock.calls).toHaveLength(before);
  } finally {
    await server.close();
  }
});

test("server exposes recovery failure and closes after bootstrap persistence rejects", async () => {
  const transport = new RecoveryTransport();
  const markerError = new Error("Accepted marker persistence failed");
  const logRecords: DiagnosticsRecord[] = [];
  let writerCalls = 0;
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    logger: new CoordinatorLogger({
      writeLine: async (_path, line) => {
        logRecords.push(JSON.parse(line) as DiagnosticsRecord);
      },
    }),
    createAppServer: () => transport,
    persistedStateReader: async () => acceptedState(),
    persistedStateWriter: async () => {
      writerCalls += 1;
      throw markerError;
    },
  });
  try {
    await expect(server.runtime.start()).rejects.toBe(markerError);
    await expect(server.runtime.start()).rejects.toBe(markerError);
    const state = await request(server.url + "/api/state");
    expect(state).toMatchObject({
      status: 200,
      body: {
        state: {
          runtime: {
            status: "recovery-failed",
            detail: markerError.message,
          },
        },
      },
    });
    expect(state.body.state.runtime.repair).toBeUndefined();
    const unsupportedRepair = await request(
      server.url + "/api/recovery/repair",
      "POST",
      {},
    );
    expect(unsupportedRepair.status).toBe(500);
    expect(unsupportedRepair.body.detail).toContain("no supported repair");
    const send = await request(
      server.url + "/api/owners/owner-a/messages",
      "POST",
      {
        clientUserMessageId: "blocked-http-send",
        body: "Keep this draft",
      },
    );
    expect(send.status).toBe(500);
    expect(send.body.detail).toContain("Project recovery failed");
    const retry = await request(
      server.url + "/api/owners/owner-a/messages/unknown-head/retry",
      "POST",
    );
    expect(retry.status).toBe(500);
    expect(retry.body.detail).toBe(markerError.message);
    expect(transport.calls).not.toContain("turn/start");
    await vi.waitFor(() =>
      expect(logRecords).toContainEqual(
        expect.objectContaining({
          event: "coordinator.start.failed",
          detail: markerError.message,
        }),
      ),
    );
    expect(writerCalls).toBe(2);
    const internals = server.runtime as unknown as {
      persistedState: PersistedStateV1;
    };
    expect(
      internals.persistedState.queuedMessages?.map(
        (record) => record.clientUserMessageId,
      ),
    ).toEqual(["unknown-head", "accepted-before-restart"]);
  } finally {
    await server.close();
    await server.close();
  }
  expect(transport.stopped).toBe(true);
});

test("state read failures remain HTTP errors rather than valid recovery snapshots", async () => {
  const readError = new Error("Persisted state is unavailable");
  const logRecords: DiagnosticsRecord[] = [];
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    logger: new CoordinatorLogger({
      writeLine: async (_path, line) => {
        logRecords.push(JSON.parse(line) as DiagnosticsRecord);
      },
    }),
    persistedStateReader: async () => {
      throw readError;
    },
  });
  try {
    await expect(server.runtime.start()).rejects.toBe(readError);
    const state = await request(server.url + "/api/state");
    expect(state.status).toBe(500);
    expect(state.body.detail).toBe(readError.message);
    expect(state.body.requestOutcome).toBeUndefined();
    await vi.waitFor(() =>
      expect(logRecords).toContainEqual(
        expect.objectContaining({
          event: "coordinator.start.failed",
          detail: readError.message,
        }),
      ),
    );
  } finally {
    await server.close();
  }
});

test("HTTP send errors preserve uncertain outcome metadata", async () => {
  const transport = new SendErrorTransport(
    new AppServerRequestError(
      { message: "Connection closed before response" },
      "uncertain",
    ),
  );
  const state = acceptedState();
  // Leave the recovered FIFO empty so this request exercises turn/steer and
  // reaches the AppServerRequestError HTTP path instead of being queued.
  state.queuedMessages = [];
  state.userMessageAttempts = [];
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => state,
    persistedStateWriter: async () => undefined,
  });
  try {
    await server.runtime.start();
    const send = await request(
      server.url + "/api/owners/owner-a/messages",
      "POST",
      {
        clientUserMessageId: "uncertain-http-send",
        body: "May have been sent",
        dispatchMode: "steer",
      },
    );
    expect(send.status).toBe(500);
    expect(send.body).toMatchObject({
      error: "Coordinator request failed",
      requestOutcome: "uncertain",
    });
    expect(send.body.detail).toContain("Connection closed before response");
  } finally {
    await server.close();
  }
});

test("HTTP send errors omit request outcome for an ordinary Error", async () => {
  const transport = new RecoveryTransport();
  const plainError = new Error("Provider request failed");
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => acceptedState(),
    persistedStateWriter: async () => undefined,
  });
  try {
    await server.runtime.start();
    const sendMessage = vi
      .spyOn(server.runtime, "sendMessage")
      .mockRejectedValueOnce(plainError);
    const send = await request(
      server.url + "/api/owners/owner-a/messages",
      "POST",
      {
        clientUserMessageId: "plain-http-send",
        body: "Provider error",
      },
    );
    expect(send.status).toBe(500);
    expect(send.body).toMatchObject({
      error: "Coordinator request failed",
      detail: plainError.message,
    });
    expect(send.body.requestOutcome).toBeUndefined();
    sendMessage.mockRestore();
  } finally {
    await server.close();
  }
});

test("HTTP send errors preserve a rejected App Server outcome", async () => {
  const transport = new SendErrorTransport(
    new AppServerRequestError(
      { message: "Provider rejected the request" },
      "rejected",
    ),
  );
  const state = acceptedState();
  state.queuedMessages = [];
  state.userMessageAttempts = [];
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => state,
    persistedStateWriter: async () => undefined,
  });
  try {
    await server.runtime.start();
    const send = await request(
      server.url + "/api/owners/owner-a/messages",
      "POST",
      {
        clientUserMessageId: "rejected-http-send",
        body: "Rejected by provider",
        dispatchMode: "steer",
      },
    );
    expect(send.status).toBe(500);
    expect(send.body).toMatchObject({
      error: "Coordinator request failed",
      requestOutcome: "rejected",
    });
    expect(send.body.detail).toContain("Provider rejected the request");
  } finally {
    await server.close();
  }
});
