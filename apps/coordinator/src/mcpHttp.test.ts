import { execFileSync } from "node:child_process";
import { request as requestHttp } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { writePersistedState } from "./storage/persistence";
import { createCoordinatorServer } from "./server";
import type { AppServerTransport } from "./coordinator";

const roots: Array<string> = [];
let previousDataDir: string | undefined;

class RouteTransport implements AppServerTransport {
  readonly requestCalls: Array<{ method: string; params: unknown }> = [];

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

test("serves the authenticated local MCP bridge and rejects unknown credentials", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "ownerflow-mcp-http-repo-"));
  const dataDir = await mkdtemp(join(tmpdir(), "ownerflow-mcp-http-data-"));
  roots.push(repoRoot, dataDir);
  previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataDir;
  execFileSync("git", ["init", "-b", "main"], { cwd: repoRoot });
  await mkdir(join(repoRoot, "FlowMemory"), { recursive: true });
  await writeFile(join(repoRoot, "AGENTS.md"), "# Guidance\n");
  await writePersistedState({
    version: 1,
    activeProjectId: "project-a",
    projects: [
      {
        id: "project-a",
        name: "Project A",
        repoRoot,
        gitCommonDir: join(repoRoot, ".git"),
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
      ?.ownerflow_memory as Record<string, unknown> | undefined;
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
        operation: "read",
        path: "AGENTS.md",
      }),
    ).resolves.toMatchObject({
      statusCode: 200,
      body: { status: "succeeded" },
    });
    await expect(
      post("http://127.0.0.1:" + address.port + "/api/internal/mcp", "wrong", {
        operation: "list",
      }),
    ).resolves.toMatchObject({ statusCode: 401 });
  } finally {
    await handle.close();
  }
});
