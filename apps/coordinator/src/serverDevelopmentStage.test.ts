import { request as requestHttp } from "node:http";
import type {
  BrowserState,
  PersistedProjectV1,
  Project,
} from "@ownerflow/shared";
import { afterEach, expect, test } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";

class StageTransport implements AppServerTransport {
  async initialize(): Promise<unknown> {
    return {};
  }
  async request<T = unknown>(method: string): Promise<T> {
    if (method === "account/read") {
      return { account: { type: "apiKey" }, requiresOpenaiAuth: true } as T;
    }
    if (method === "model/list") return { data: [] } as T;
    throw new Error("Unexpected app-server request: " + method);
  }
  async notify(): Promise<void> {}
  async respond(): Promise<void> {}
  async reject(): Promise<void> {}
  stop(): void {}
}

let server: Awaited<ReturnType<typeof createCoordinatorServer>> | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

function installProject(
  runtime: Awaited<ReturnType<typeof createCoordinatorServer>>["runtime"],
  project: Project,
  persistedProject: PersistedProjectV1,
): void {
  const state = runtime as unknown as {
    state: BrowserState;
    persistedState: { version: 1; projects: PersistedProjectV1[] };
  };
  state.state = {
    revision: 1,
    runtime: { status: "ready", message: "Ready" },
    projects: [project],
    activeProjectId: project.id,
    temporarySessions: [],
  };
  state.persistedState = { version: 1, projects: [persistedProject] };
}

function requestJson(
  url: string,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const request = requestHttp(url, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
      },
    });
    request.on("error", reject);
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        }),
      );
    });
    request.end(payload);
  });
}

test("validates, persists, and returns project development stage updates", async () => {
  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new StageTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();
  const project: Project = {
    id: "project-stage-http",
    name: "Stage HTTP",
    repoPath: "/work/repos/stage-http",
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    ownerRequests: [],
  };
  const persistedProject: PersistedProjectV1 = {
    id: project.id,
    name: project.name,
    repoRoot: project.repoPath,
    gitCommonDir: project.repoPath + "/.git",
    importedAt: "2026-11-18T00:00:00.000Z",
    trust: "trusted",
    owners: [],
  };
  installProject(server.runtime, project, persistedProject);

  await expect(
    requestJson(
      server.url + "/api/projects/project-stage-http/development-stage",
      { developmentStage: "mvp" },
    ),
  ).resolves.toMatchObject({ status: 200, body: { developmentStage: "mvp" } });
  expect(server.runtime.snapshot().projects[0]?.developmentStage).toBe("mvp");

  await expect(
    requestJson(
      server.url + "/api/projects/project-stage-http/development-stage",
      { developmentStage: null },
    ),
  ).resolves.toMatchObject({ status: 200, body: { developmentStage: null } });

  await expect(
    requestJson(
      server.url + "/api/projects/project-stage-http/development-stage",
      { developmentStage: "invalid" },
    ),
  ).resolves.toMatchObject({ status: 400 });
});
