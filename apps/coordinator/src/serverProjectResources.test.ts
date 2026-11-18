import { request as requestHttp } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { BrowserState, Project } from "@ownerflow/shared";
import { afterEach, expect, test } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";

class ResourceTransport implements AppServerTransport {
  async initialize(): Promise<unknown> {
    return {};
  }
  async request<T = unknown>(method: string): Promise<T> {
    if (method === "model/list") return { data: [] } as T;
    if (method === "account/read") {
      return { account: { type: "apiKey" }, requiresOpenaiAuth: true } as T;
    }
    throw new Error("Unexpected app-server request: " + method);
  }
  async notify(): Promise<void> {}
  async respond(): Promise<void> {}
  async reject(): Promise<void> {}
  stop(): void {}
}

let root: string | undefined;
let server: Awaited<ReturnType<typeof createCoordinatorServer>> | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (root) {
    await rm(root, { recursive: true, force: true });
    root = undefined;
  }
});

function requestBytes(url: string): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const request = requestHttp(url);
    request.on("error", reject);
    request.on("response", (response) => {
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
    request.end();
  });
}

function installProject(
  runtime: Awaited<ReturnType<typeof createCoordinatorServer>>["runtime"],
  project: Project,
): void {
  const state = runtime as unknown as { state: BrowserState };
  state.state = {
    revision: 1,
    runtime: { status: "ready", message: "Ready" },
    projects: [project],
    activeProjectId: project.id,
    temporarySessions: [],
  };
}

async function startResourceServer(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "ownerflow-http-resources-"));
  await writeFile(join(root, "README.md"), "# Source\n");
  await writeFile(join(root, "notes.txt"), "plain text\n");
  await writeFile(join(root, "data.json"), '{"ready": true}\n');
  await writeFile(join(root, "notes.png"), "Text named like an image.\n");
  await writeFile(join(root, "broken.png"), Buffer.from([0, 1, 2, 3]));
  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new ResourceTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();
  installProject(server.runtime, {
    id: "project-source",
    name: "Source",
    repoPath: root,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    ownerRequests: [],
  });
}

test("lists one level and returns exact raw byte headers", async () => {
  await startResourceServer();
  const listing = await requestBytes(
    server!.url + "/api/projects/project-source/resources?path=",
  );
  expect(listing.status).toBe(200);
  expect(JSON.parse(listing.body.toString("utf8")).entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: "README.md",
        path: "README.md",
        sizeBytes: Buffer.byteLength("# Source\n"),
      }),
      expect.objectContaining({
        name: "notes.txt",
        path: "notes.txt",
        sizeBytes: Buffer.byteLength("plain text\n"),
      }),
    ]),
  );
  for (const entry of JSON.parse(listing.body.toString("utf8")).entries) {
    if (entry.kind === "file") {
      expect(entry).not.toHaveProperty("previewKind");
      expect(entry).not.toHaveProperty("mediaType");
    }
  }

  const content = await requestBytes(
    server!.url +
      "/api/projects/project-source/resources/content?path=README.md",
  );
  expect(content.status).toBe(200);
  expect(content.headers["content-type"]).toBe("text/markdown");
  expect(content.headers["content-length"]).toBe(String(content.body.length));
  expect(content.body.toString("utf8")).toBe("# Source\n");

  for (const [path, text] of [
    ["data.json", '{"ready": true}\n'],
    ["notes.txt", "plain text\n"],
    ["notes.png", "Text named like an image.\n"],
  ]) {
    const response = await requestBytes(
      server!.url +
        "/api/projects/project-source/resources/content?path=" +
        encodeURIComponent(path),
    );
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("text/plain");
    expect(response.headers["content-length"]).toBe(
      String(response.body.length),
    );
    expect(response.body.toString("utf8")).toBe(text);
  }
});

test("maps resource failures and unsupported content to the agreed statuses", async () => {
  await startResourceServer();
  const unsupported = await requestBytes(
    server!.url +
      "/api/projects/project-source/resources/content?path=broken.png",
  );
  expect(unsupported.status).toBe(415);
  expect(unsupported.body.toString("utf8")).toContain(
    "not supported for preview",
  );

  const invalid = await requestBytes(
    server!.url +
      "/api/projects/project-source/resources/content?path=..%2Fsecret.md",
  );
  expect(invalid.status).toBe(400);

  const missing = await requestBytes(
    server!.url +
      "/api/projects/project-source/resources/content?path=missing.md",
  );
  expect(missing.status).toBe(404);

  const projectMissing = await requestBytes(
    server!.url + "/api/projects/missing/resources?path=",
  );
  expect(projectMissing.status).toBe(404);

  const arbitraryRoot = await requestBytes(
    server!.url + "/api/projects/project-source/resources?path=&root=%2Ftmp",
  );
  expect(arbitraryRoot.status).toBe(400);

  const changed = server!.runtime.readProjectResource;
  server!.runtime.readProjectResource = async () => {
    const { ProjectResourceError } = await import("./project/resources");
    throw new ProjectResourceError("changed", "Project resource changed");
  };
  const changedResponse = await requestBytes(
    server!.url +
      "/api/projects/project-source/resources/content?path=README.md",
  );
  server!.runtime.readProjectResource = changed;
  expect(changedResponse.status).toBe(409);
});

test("returns the shared confirmation DTO for oversized files", async () => {
  await startResourceServer();
  await writeFile(join(root!, "large.md"), Buffer.alloc(1_000_001, 65));
  const response = await requestBytes(
    server!.url +
      "/api/projects/project-source/resources/content?path=large.md",
  );
  expect(response.status).toBe(200);
  expect(response.headers["content-type"]).toContain("application/json");
  expect(JSON.parse(response.body.toString("utf8"))).toEqual({
    confirmationRequired: true,
    path: "large.md",
    sizeBytes: 1_000_001,
  });
});
