import { request as requestHttp } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Agent,
  BrowserState,
  PersistedProjectV1,
  PersistedStateV1,
  Project,
} from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";
import { OwnerTodoStore } from "./todo/store";

class TodoTransport implements AppServerTransport {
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
let dataDir = "";

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
  dataDir = "";
});

function installProject(
  runtime: Awaited<ReturnType<typeof createCoordinatorServer>>["runtime"],
  project: Project,
  persistedProject: PersistedProjectV1,
): void {
  const state = runtime as unknown as {
    state: BrowserState;
    persistedState: PersistedStateV1;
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
  method: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const request = requestHttp(url, {
      method,
      headers:
        body === undefined
          ? undefined
          : {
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

test("Owner To-do routes list completed items and update title and status in the existing store", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ownerflow-owner-todos-http-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDir);
  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new TodoTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();

  const owner: Agent = {
    id: "owner-http",
    kind: "owner",
    name: "HTTP Owner",
    prompt: "prompt",
    status: "Idle",
    origin: "live",
    conversationId: "conversation-http",
    branch: "owner/http",
    worktreePath: "/repo/owner",
    threadId: "thread-http",
  };
  const project: Project = {
    id: "project-http",
    name: "HTTP Project",
    repoPath: "/repo",
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [owner],
    ownerRequests: [],
  };
  const persistedProject: PersistedProjectV1 = {
    id: project.id,
    name: project.name,
    repoRoot: project.repoPath,
    gitCommonDir: "/repo/.git",
    importedAt: "2026-12-19T00:00:00.000Z",
    trust: "trusted",
    owners: [
      {
        id: owner.id,
        clientCreateOwnerId: "create-owner-http",
        name: owner.name,
        prompt: owner.prompt,
        branch: owner.branch!,
        worktreePath: owner.worktreePath!,
        threadId: owner.threadId!,
      },
    ],
  };
  installProject(server.runtime, project, persistedProject);
  (
    server.runtime as unknown as { persistedState: PersistedStateV1 }
  ).persistedState.queuedMessages = [
    {
      version: 1,
      clientUserMessageId: "owner-queued-test",
      targetKind: "agent",
      targetId: owner.id,
      projectId: project.id,
      conversationId: owner.conversationId,
      body: "A pending message",
      dispatchMode: "queue",
      createdAt: "2026-12-20T00:00:00.000Z",
    },
  ];

  const store = (
    server.runtime as unknown as { ownerTodoStore: OwnerTodoStore }
  ).ownerTodoStore;
  const todoRequest = {
    projectId: project.id,
    ownerId: owner.id,
    repoRoot: project.repoPath,
    worktreePath: owner.worktreePath!,
  };
  await store.execute({
    ...todoRequest,
    operation: "todo_create",
    body: { title: "Completed item" },
  });
  await store.execute({
    ...todoRequest,
    operation: "todo_update",
    body: { id: 1, status: "completed" },
  });
  await store.execute({
    ...todoRequest,
    operation: "todo_create",
    body: { title: "Current item" },
  });

  const listPath = server.url + "/api/owners/owner-http/todos";
  await expect(requestJson(listPath, "GET")).resolves.toMatchObject({
    status: 200,
    body: {
      status: "succeeded",
      operation: "todo_list",
      queuedMessageCount: 1,
      items: [
        { id: 1, title: "Completed item", status: "completed" },
        { id: 2, title: "Current item", status: "pending" },
      ],
    },
  });

  await expect(
    requestJson(listPath + "/2", "PATCH", {
      title: "Edited current item",
      status: "in_progress",
    }),
  ).resolves.toMatchObject({
    status: 200,
    body: { status: "succeeded", operation: "todo_update", id: 2 },
  });
  await expect(requestJson(listPath, "GET")).resolves.toMatchObject({
    body: {
      items: [
        { id: 1, title: "Completed item", status: "completed" },
        { id: 2, title: "Edited current item", status: "in_progress" },
      ],
    },
  });
  await expect(
    requestJson(listPath + "/2", "PATCH", { workers: ["worker-1"] }),
  ).resolves.toMatchObject({ status: 400 });
});

test("Owner To-do routes isolate duplicate Owner and To-do IDs by project", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ownerflow-owner-todos-scope-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDir);
  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new TodoTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();

  const createProject = (projectId: string, projectName: string) => {
    const owner: Agent = {
      id: "owner-shared",
      kind: "owner",
      name: projectName + " Owner",
      prompt: "prompt",
      status: "Idle",
      origin: "live",
      conversationId: "conversation-" + projectId,
      branch: "owner/" + projectId,
      worktreePath: "/" + projectId + "/owner",
      threadId: "thread-" + projectId,
    };
    const project: Project = {
      id: projectId,
      name: projectName,
      repoPath: "/" + projectId,
      origin: "live",
      badge: "Live",
      selection: { kind: "empty" },
      memory: [],
      expandedFolderIds: [],
      conversations: [],
      agents: [owner],
      ownerRequests: [],
    };
    const persistedProject: PersistedProjectV1 = {
      id: project.id,
      name: project.name,
      repoRoot: project.repoPath,
      gitCommonDir: project.repoPath + "/.git",
      importedAt: "2026-12-19T00:00:00.000Z",
      trust: "trusted",
      owners: [
        {
          id: owner.id,
          clientCreateOwnerId: "create-" + owner.id,
          name: owner.name,
          prompt: owner.prompt,
          branch: owner.branch!,
          worktreePath: owner.worktreePath!,
          threadId: owner.threadId!,
        },
      ],
    };
    return { owner, project, persistedProject };
  };
  const projectA = createProject("project-a", "Project A");
  const projectB = createProject("project-b", "Project B");
  const runtimeState = server.runtime as unknown as {
    state: BrowserState;
    persistedState: PersistedStateV1;
  };
  runtimeState.state = {
    revision: 1,
    runtime: { status: "ready", message: "Ready" },
    projects: [projectA.project, projectB.project],
    activeProjectId: projectB.project.id,
    temporarySessions: [],
  };
  runtimeState.persistedState = {
    version: 1,
    projects: [projectA.persistedProject, projectB.persistedProject],
  };

  const store = (
    server.runtime as unknown as { ownerTodoStore: OwnerTodoStore }
  ).ownerTodoStore;
  for (const [project, title] of [
    [projectA, "Project A task"],
    [projectB, "Project B task"],
  ] as const) {
    await store.execute({
      projectId: project.project.id,
      ownerId: project.owner.id,
      repoRoot: project.project.repoPath,
      worktreePath: project.owner.worktreePath!,
      operation: "todo_create",
      body: { title },
    });
  }

  const basePath = server.url + "/api/owners/owner-shared/todos";
  await expect(
    requestJson(basePath + "?projectId=project-b", "GET"),
  ).resolves.toMatchObject({
    status: 200,
    body: {
      items: [{ id: 1, title: "Project B task", status: "pending" }],
    },
  });
  await expect(
    requestJson(basePath + "/1?projectId=project-b", "PATCH", {
      title: "Edited Project B task",
      status: "in_progress",
    }),
  ).resolves.toMatchObject({
    status: 200,
    body: { status: "succeeded", operation: "todo_update", id: 1 },
  });
  await expect(
    requestJson(basePath + "/1", "PATCH", {
      title: "Ambiguous edit",
      status: "completed",
    }),
  ).resolves.toMatchObject({
    status: 404,
    body: { error: "Context target not found" },
  });
  await expect(
    requestJson(basePath + "?projectId=project-a", "GET"),
  ).resolves.toMatchObject({
    status: 200,
    body: {
      items: [{ id: 1, title: "Project A task", status: "pending" }],
    },
  });
  await expect(
    requestJson(basePath + "?projectId=project-b", "GET"),
  ).resolves.toMatchObject({
    status: 200,
    body: {
      items: [{ id: 1, title: "Edited Project B task", status: "in_progress" }],
    },
  });
  await expect(requestJson(basePath, "GET")).resolves.toMatchObject({
    status: 404,
    body: { error: "Context target not found" },
  });
});
