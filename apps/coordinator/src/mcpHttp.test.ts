import { execFileSync } from "node:child_process";
import { request as requestHttp } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { readPersistedState, writePersistedState } from "./storage/persistence";
import { createCoordinatorServer } from "./server";
import type { AppServerTransport } from "./coordinator";

const roots: Array<string> = [];
let previousDataDir: string | undefined;

class RouteTransport implements AppServerTransport {
  readonly requestCalls: Array<{ method: string; params: unknown }> = [];
  private turnNumber = 0;

  async initialize(): Promise<unknown> {
    return {};
  }

  async request<T = unknown>(method: string, params: unknown): Promise<T> {
    this.requestCalls.push({ method, params });
    if (method === "account/read") {
      return { account: { type: "apiKey" }, requiresOpenaiAuth: true } as T;
    }
    if (method === "model/list") {
      return {
        data: [
          {
            id: "model-default",
            model: "gpt-5",
            displayName: "GPT-5",
            description: "Test model",
            hidden: false,
            isDefault: true,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: [
              { reasoningEffort: "medium", description: "Balanced" },
            ],
          },
        ],
      } as T;
    }
    if (method === "config/read") {
      return { config: { projects: {} }, origins: {} } as T;
    }
    if (method === "thread/resume") {
      const threadId = (params as { threadId: string }).threadId;
      return {
        thread: { id: threadId, status: { type: "idle" }, turns: [] },
      } as T;
    }
    if (method === "turn/start") {
      this.turnNumber += 1;
      return {
        turn: {
          id: "http-worker-turn-" + this.turnNumber,
          status: "inProgress",
          items: [],
        },
      } as T;
    }
    if (method === "turn/steer") {
      const expectedTurnId = (params as { expectedTurnId?: unknown })
        .expectedTurnId;
      return {
        turnId:
          typeof expectedTurnId === "string"
            ? expectedTurnId
            : "http-worker-steer-turn",
      } as T;
    }
    throw new Error("Unexpected request: " + method);
  }

  async notify(): Promise<void> {}
  async respond(): Promise<void> {}
  async reject(): Promise<void> {}
  stop(): void {}
}

function post(
  url: string,
  token: string | undefined,
  body: unknown,
): Promise<{ statusCode: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const request = requestHttp(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
        ...(token ? { authorization: "Bearer " + token } : {}),
      },
    });
    request.on("error", reject);
    request.on("response", (response) => {
      const chunks: Array<Buffer> = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          statusCode: response.statusCode ?? 0,
          body: JSON.parse(text),
        });
      });
    });
    request.end(payload);
  });
}

function postBytes(
  url: string,
  contentType: string,
  body: Buffer,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = requestHttp(url, {
      method: "POST",
      headers: {
        "content-type": contentType,
        "content-length": body.byteLength,
      },
    });
    request.on("error", reject);
    request.on("response", (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    request.end(body);
  });
}

afterEach(async () => {
  if (previousDataDir === undefined) {
    delete process.env.OWNERFLOW_DATA_DIR;
  } else {
    process.env.OWNERFLOW_DATA_DIR = previousDataDir;
  }
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("serves the MCP bridge, steers queued Owner messages with images, and rejects unknown credentials", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "ownerflow-mcp-http-repo-"));
  const dataDir = await mkdtemp(join(tmpdir(), "ownerflow-mcp-http-data-"));
  roots.push(repoRoot, dataDir);
  previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataDir;
  execFileSync("git", ["init", "-b", "main"], { cwd: repoRoot });
  execFileSync("git", ["config", "user.name", "OwnerFlow Test"], {
    cwd: repoRoot,
  });
  execFileSync(
    "git",
    ["config", "user.email", "ownerflow-test@example.invalid"],
    {
      cwd: repoRoot,
    },
  );
  await mkdir(join(repoRoot, "FlowMemory"), { recursive: true });
  await writeFile(join(repoRoot, "AGENTS.md"), "# Guidance\n");
  execFileSync("git", ["add", "AGENTS.md"], { cwd: repoRoot });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=OwnerFlow Test",
      "-c",
      "user.email=ownerflow-test@example.invalid",
      "commit",
      "-m",
      "Add project guidance",
    ],
    { cwd: repoRoot },
  );
  await writePersistedState({
    version: 1,
    activeProjectId: "project-a",
    projects: [
      {
        id: "project-a",
        name: "Project A",
        repoRoot,
        gitCommonDir: join(repoRoot, ".git"),
        defaultBranch: "main",
        importedAt: "2026-08-28T00:00:00.000Z",
        trust: "trusted",
        owners: [
          {
            id: "owner-a",
            clientCreateOwnerId: "owner-create-a",
            name: "Owner A",
            prompt: "Work carefully.",
            branch: "owner/a",
            worktreePath: join(repoRoot, "worktree"),
            threadId: "thread-a",
          },
        ],
        workers: [
          {
            id: "worker-a",
            clientCreateWorkerId: "worker-create-a",
            ownerId: "owner-a",
            name: "Worker A",
            task: "Inspect the API",
            prompt: "Work carefully.",
            presetId: "custom-worker",
            model: "gpt-5",
            threadId: "thread-worker-a",
            workspaceAccess: "read-only",
            createdAt: "2026-11-08T00:00:00.000Z",
          },
        ],
      },
    ],
  });

  let transport: RouteTransport | undefined;
  const handle = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => {
      transport = new RouteTransport();
      return transport;
    },
  });
  try {
    await handle.runtime.start();
    const address = handle.server.address();
    if (!address || typeof address === "string" || !transport) {
      throw new Error("server did not bind");
    }
    const resume = transport.requestCalls.find(
      (call) => call.method === "thread/resume",
    );
    const config = (resume?.params as Record<string, unknown> | undefined)
      ?.config as Record<string, unknown> | undefined;
    const server = (config?.mcp_servers as Record<string, unknown> | undefined)
      ?.owner as Record<string, unknown> | undefined;
    const token = ((server?.env as Record<string, unknown> | undefined)
      ?.OWNERFLOW_MCP_TOKEN ?? "") as string;

    await expect(
      post(
        "http://127.0.0.1:" + address.port + "/api/internal/mcp",
        undefined,
        {
          operation: "list",
        },
      ),
    ).resolves.toMatchObject({ statusCode: 401 });
    await expect(
      post("http://127.0.0.1:" + address.port + "/api/internal/mcp", token, {
        operation: "document",
        mode: "read",
        path: "AGENTS.md",
      }),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: { status: "succeeded" },
    });

    const initialHead = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();
    await expect(
      post("http://127.0.0.1:" + address.port + "/api/internal/mcp", token, {
        operation: "document_create",
        path: "FlowMemory/explicit.md",
        content: "# Explicit commit\n",
      }),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: { status: "succeeded", operation: "document_create" },
    });
    expect(
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repoRoot,
        encoding: "utf8",
      }).trim(),
    ).toBe(initialHead);

    const committed = await post(
      "http://127.0.0.1:" + address.port + "/api/internal/mcp",
      token,
      { operation: "commit" },
    );
    expect(committed).toMatchObject({
      statusCode: 200,
      body: {
        status: "succeeded",
        operation: "commit",
        commitHash: expect.any(String),
      },
    });
    const commitHash = (committed.body as { commitHash?: string }).commitHash;
    expect(
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repoRoot,
        encoding: "utf8",
      }).trim(),
    ).toBe(commitHash);
    expect(
      execFileSync("git", ["show", "HEAD:FlowMemory/explicit.md"], {
        cwd: repoRoot,
        encoding: "utf8",
      }),
    ).toBe("# Explicit commit\n");
    await expect(
      post("http://127.0.0.1:" + address.port + "/api/internal/mcp", token, {
        operation: "commit",
      }),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: {
        status: "succeeded",
        operation: "commit",
        message: "No pending FlowMemory changes to commit",
      },
    });

    const workerApiSend = await post(
      "http://127.0.0.1:" + address.port + "/api/workers/worker-a/messages",
      undefined,
      {
        clientUserMessageId: "http-worker-idle-default",
        body: "Queue through the Worker API",
      },
    );
    expect(workerApiSend).toMatchObject({
      statusCode: 200,
      body: {
        accepted: true,
        clientUserMessageId: "http-worker-idle-default",
        dispatchMode: "steer",
        outcome: "accepted",
        queued: false,
      },
    });
    const startCalls = transport.requestCalls.filter(
      (call) => call.method === "turn/start",
    );
    expect(startCalls).toHaveLength(1);
    const startParams = startCalls[0]?.params as Record<string, unknown>;
    const wireRequestId = startParams.clientUserMessageId as string;
    expect(wireRequestId).not.toBe("http-worker-idle-default");
    expect(
      ((startParams.input as Array<Record<string, unknown>>)[0]
        ?.text as string) ?? "",
    ).toBe("user: Queue through the Worker API");
    let persisted = await readPersistedState();
    expect(persisted.userMessageAttempts).toMatchObject([
      {
        wireRequestId,
        targetId: "worker-a",
        members: [
          {
            clientUserMessageId: "http-worker-idle-default",
            requestedDispatchMode: "steer",
          },
        ],
      },
    ]);

    await expect(
      post("http://127.0.0.1:" + address.port + "/api/internal/mcp", token, {
        operation: "worker_send",
        name: "Worker A",
        message: "Steer through MCP while active",
      }),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: { accepted: true, queued: false },
    });
    const steerCalls = transport.requestCalls.filter(
      (call) => call.method === "turn/steer",
    );
    expect(steerCalls).toHaveLength(1);
    expect(
      transport.requestCalls.filter((call) => call.method === "turn/start"),
    ).toHaveLength(1);
    const steerParams = steerCalls[0]?.params as Record<string, unknown>;
    expect(steerParams.expectedTurnId).toBe("http-worker-turn-1");
    expect(
      ((steerParams.input as Array<Record<string, unknown>>)[0]
        ?.text as string) ?? "",
    ).toBe("Owner Owner A: Steer through MCP while active");
    persisted = await readPersistedState();
    const mcpOutcome = persisted.userMessageOutcomes?.find(
      (outcome) => outcome.body === "Steer through MCP while active",
    );
    expect(mcpOutcome).toMatchObject({
      dispatchMode: "steer",
      requestedDispatchMode: "steer",
      sender: { kind: "owner", name: "Owner A" },
    });
    const workerConversation = handle.runtime
      .snapshot()
      .projects[0]?.conversations.find(
        (conversation) => conversation.id === "worker-a-conversation",
      );
    const mcpMessages = workerConversation?.messages.filter(
      (message) => message.body === "Steer through MCP while active",
    );
    expect(mcpMessages).toMatchObject([
      {
        id: mcpOutcome?.clientUserMessageId,
        clientUserMessageId: mcpOutcome?.clientUserMessageId,
        authorKind: "owner",
        authorLabel: "Owner Owner A",
        source: { kind: "owner", name: "Owner A" },
        body: "Steer through MCP while active",
        dispatchMode: "steer",
        deliveryStatus: "sent",
      },
    ]);
    expect(
      (persisted.queuedMessages ?? []).some(
        (message) => message.body === "Steer through MCP while active",
      ),
    ).toBe(false);

    const ownerStart = await post(
      "http://127.0.0.1:" + address.port + "/api/owners/owner-a/messages",
      undefined,
      {
        clientUserMessageId: "http-owner-start",
        body: "Start the Owner turn for queue delivery",
      },
    );
    expect(ownerStart).toMatchObject({
      statusCode: 200,
      body: { accepted: true, queued: false },
    });

    const imageId = "http-queued-owner-image";
    const imageBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(
      await postBytes(
        "http://127.0.0.1:" +
          address.port +
          "/api/conversations/owner-a-conversation/images/" +
          imageId,
        "image/png",
        imageBytes,
      ),
    ).toBe(200);
    const queuedBody = "Review this screenshot [Image #1]";
    const imageMarker = "[Image #1]";
    const imageStart = queuedBody.indexOf(imageMarker);
    await expect(
      post(
        "http://127.0.0.1:" + address.port + "/api/owners/owner-a/messages",
        undefined,
        {
          clientUserMessageId: "http-owner-queued-image",
          body: queuedBody,
          dispatchMode: "queue",
          inlineImages: [
            {
              id: imageId,
              placeholder: imageMarker,
              start: imageStart,
              end: imageStart + imageMarker.length,
            },
          ],
        },
      ),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: {
        accepted: true,
        clientUserMessageId: "http-owner-queued-image",
        queued: true,
      },
    });

    const queueSummary = await post(
      "http://127.0.0.1:" + address.port + "/api/internal/mcp",
      token,
      { operation: "message_queue", mode: "summary" },
    );
    expect(queueSummary).toMatchObject({
      statusCode: 200,
      body: {
        queuedMessageCount: 1,
        messages: [
          {
            clientUserMessageId: "http-owner-queued-image",
            sender: "User",
            summary: queuedBody,
          },
        ],
      },
    });

    const queueRead = await post(
      "http://127.0.0.1:" + address.port + "/api/internal/mcp",
      token,
      { operation: "message_queue", mode: "read", sender: "user" },
    );
    expect(queueRead).toMatchObject({
      statusCode: 200,
      body: {
        mode: "read",
        queuedMessageCount: 1,
        messages: [
          {
            clientUserMessageId: "http-owner-queued-image",
            accepted: true,
          },
        ],
      },
    });
    expect(JSON.stringify(queueRead.body)).not.toContain(queuedBody);
    const ownerSteerCall = transport.requestCalls.find(
      (call) =>
        call.method === "turn/steer" &&
        (call.params as Record<string, unknown>).threadId === "thread-a",
    );
    expect(ownerSteerCall).toBeDefined();
    expect(ownerSteerCall?.params).toMatchObject({
      expectedTurnId: "http-worker-turn-2",
      input: expect.arrayContaining([
        expect.objectContaining({
          type: "text",
          text: expect.stringContaining(queuedBody),
        }),
        expect.objectContaining({ type: "localImage" }),
      ]),
    });
    persisted = await readPersistedState();
    expect(persisted.queuedMessages ?? []).not.toContainEqual(
      expect.objectContaining({
        clientUserMessageId: "http-owner-queued-image",
      }),
    );
    const ownerConversation = handle.runtime
      .snapshot()
      .projects[0]?.conversations.find(
        (conversation) => conversation.id === "owner-a-conversation",
      );
    expect(ownerConversation?.messages).toContainEqual(
      expect.objectContaining({
        clientUserMessageId: "http-owner-queued-image",
        body: queuedBody,
        authorKind: "user",
        deliveryStatus: "sent",
        inlineImages: [
          expect.objectContaining({ id: imageId, placeholder: imageMarker }),
        ],
      }),
    );

    await expect(
      post("http://127.0.0.1:" + address.port + "/api/internal/mcp", "wrong", {
        operation: "list",
      }),
    ).resolves.toMatchObject({ statusCode: 401 });
  } finally {
    await handle.close();
  }
});
