import { request as requestHttp } from "node:http";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Agent, BrowserState, Project } from "@ownerflow/shared";
import { afterEach, expect, onTestFinished, test } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";
import { TemporaryDocumentStore } from "./storage/temporaryDocuments";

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
let externalRoot: string | undefined;
let server: Awaited<ReturnType<typeof createCoordinatorServer>> | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (root) {
    await rm(root, { recursive: true, force: true });
    root = undefined;
  }
  if (externalRoot) {
    await rm(externalRoot, { recursive: true, force: true });
    externalRoot = undefined;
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
  const modifiedAt = (await stat(join(root!, "README.md"))).mtimeMs;
  expect(Date.parse(content.headers["last-modified"] as string)).toBe(
    Math.floor(modifiedAt / 1_000) * 1_000,
  );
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
    modifiedAt: (await stat(join(root!, "large.md"))).mtime.toISOString(),
  });
});

test("previews local images outside the project and confirms larger images", async () => {
  await startResourceServer();
  const imageDir = await mkdtemp(join(tmpdir(), "ownerflow-http-images-"));
  onTestFinished(() => rm(imageDir, { recursive: true, force: true }));
  const imagePath = join(imageDir, "terrain comparison.png");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYoQAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(imagePath, png);
  const resourceUrl = server!.url + "/api/projects/project-source/resources/";
  const imageUrl = resourceUrl + "image?path=" + encodeURIComponent(imagePath);

  const image = await requestBytes(imageUrl);
  expect(image.status).toBe(200);
  expect(image.headers["content-type"]).toBe("image/png");
  expect(image.body).toEqual(png);
  expect(
    (
      await requestBytes(
        resourceUrl + "content?path=" + encodeURIComponent(imagePath),
      )
    ).status,
  ).toBe(400);

  const largePng = Buffer.alloc(1_000_001);
  png.copy(largePng);
  await writeFile(imagePath, largePng);
  const confirmation = await requestBytes(imageUrl);
  expect(JSON.parse(confirmation.body.toString("utf8"))).toEqual({
    confirmationRequired: true,
    path: imagePath,
    sizeBytes: largePng.length,
    modifiedAt: (await stat(imagePath)).mtime.toISOString(),
  });
  const confirmed = await requestBytes(
    imageUrl + "&confirmedSizeBytes=" + largePng.length,
  );
  expect(confirmed.headers["content-type"]).toBe("image/png");
  expect(confirmed.body.equals(largePng)).toBe(true);

  await writeFile(imagePath, "A text file with a .png extension");
  const text = await requestBytes(imageUrl);
  expect(text.status).toBe(415);
});

test("reads text only from the project and its active Owner roots", async () => {
  externalRoot = await mkdtemp(join(tmpdir(), "ownerflow-text-reference-"));
  const previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  const dataRoot = join(externalRoot, "owner-data");
  process.env.OWNERFLOW_DATA_DIR = dataRoot;
  try {
    await startResourceServer();
    const ownerWorktree = join(externalRoot, "owner-worktree");
    const temporaryDocuments = new TemporaryDocumentStore(
      dataRoot,
    ).ownerDirectory("project-source", "owner-source");
    await mkdir(join(root!, "FlowMemory"), { recursive: true });
    await mkdir(ownerWorktree, { recursive: true });
    await mkdir(temporaryDocuments, { recursive: true });

    const owner: Agent = {
      id: "owner-source",
      kind: "owner",
      name: "Source Owner",
      prompt: "",
      status: "Idle",
      origin: "live",
      conversationId: "conversation-owner-source",
      worktreePath: ownerWorktree,
    };
    const runtimeState = server!.runtime as unknown as { state: BrowserState };
    runtimeState.state.projects[0]!.agents = [owner];

    const memoryPath = join(root!, "FlowMemory", "guide.md");
    const worktreePath = join(ownerWorktree, "main.ts");
    const temporaryDocumentPath = join(temporaryDocuments, "draft.md");
    await writeFile(memoryPath, "# Project Memory\n");
    await writeFile(worktreePath, "const answer = 42;\n");
    await writeFile(temporaryDocumentPath, "# Owner draft\n");
    await symlink(worktreePath, join(ownerWorktree, "linked.ts"));

    const resourceUrl =
      server!.url + "/api/projects/project-source/resources/text?path=";
    for (const [path, text, mediaType] of [
      [memoryPath, "# Project Memory\n", "text/markdown"],
      [worktreePath, "const answer = 42;\n", "text/plain"],
      [temporaryDocumentPath, "# Owner draft\n", "text/markdown"],
    ]) {
      const content = await requestBytes(
        resourceUrl + encodeURIComponent(path),
      );
      expect(content.status).toBe(200);
      expect(content.headers["content-type"]).toBe(mediaType);
      expect(content.body.toString("utf8")).toBe(text);
    }

    await expect(
      server!.runtime.readProjectTextReference("project-source", {
        path: memoryPath,
      }),
    ).resolves.toMatchObject({
      kind: "content",
      metadata: { path: memoryPath, mediaType: "text/markdown" },
    });

    const largePath = join(temporaryDocuments, "large.md");
    await writeFile(largePath, Buffer.alloc(1_000_001, 65));
    const largeUrl = resourceUrl + encodeURIComponent(largePath);
    const confirmation = await requestBytes(largeUrl);
    expect(confirmation.status).toBe(200);
    expect(JSON.parse(confirmation.body.toString("utf8"))).toEqual({
      confirmationRequired: true,
      path: largePath,
      sizeBytes: 1_000_001,
      modifiedAt: (await stat(largePath)).mtime.toISOString(),
    });

    const confirmed = await requestBytes(
      largeUrl + "&confirmedSizeBytes=1000001",
    );
    expect(confirmed.status).toBe(200);
    expect(confirmed.headers["content-type"]).toBe("text/markdown");
    expect(confirmed.body).toHaveLength(1_000_001);

    const temporaryPath = join(externalRoot, "outside-project.md");
    const temporaryText = "# Temporary document\n";
    await writeFile(temporaryPath, temporaryText);
    const temporaryResult = await server!.runtime.readProjectTextReference(
      "project-source",
      { path: temporaryPath },
    );
    expect(temporaryResult.kind).toBe("content");
    if (temporaryResult.kind === "content") {
      expect(temporaryResult.metadata).toEqual({
        path: temporaryPath,
        sizeBytes: Buffer.byteLength(temporaryText),
        mediaType: "text/markdown",
        modifiedAt: (await stat(temporaryPath)).mtime.toISOString(),
      });
      expect(temporaryResult.bytes.toString("utf8")).toBe(temporaryText);
      expect(temporaryResult.bytes.byteLength).toBe(
        Buffer.byteLength(temporaryText),
      );
    }

    const unsupportedPath = join(ownerWorktree, "binary.txt");
    await writeFile(unsupportedPath, Buffer.from([0, 1, 2, 3]));
    expect(
      (await requestBytes(resourceUrl + encodeURIComponent(unsupportedPath)))
        .status,
    ).toBe(415);

    const outsidePath = join(tmpdir(), "..", "outside-authorized-roots.md");
    for (const rejectedPath of [
      outsidePath,
      join(ownerWorktree, "linked.ts"),
      join(root!, ".git", "config"),
    ]) {
      expect(
        (await requestBytes(resourceUrl + encodeURIComponent(rejectedPath)))
          .status,
      ).toBe(400);
    }

    expect(
      (
        await requestBytes(
          resourceUrl +
            encodeURIComponent(join(temporaryDocuments, "missing.md")),
        )
      ).status,
    ).toBe(404);
  } finally {
    if (previousDataDir === undefined) delete process.env.OWNERFLOW_DATA_DIR;
    else process.env.OWNERFLOW_DATA_DIR = previousDataDir;
  }
});
