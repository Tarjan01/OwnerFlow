import { request as requestHttp } from "node:http";
import { connect } from "node:net";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { BrowserState, Conversation, Project } from "@ownerflow/shared";
import { afterEach, expect, test } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";
import { MESSAGE_IMAGE_MAX_BYTES } from "@ownerflow/shared";
import { MessageAttachmentStore } from "./messaging/attachments";

class MessageImageTransport implements AppServerTransport {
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
let dataRoot: string | undefined;
let previousDataDir: string | undefined;
let server: Awaited<ReturnType<typeof createCoordinatorServer>> | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (previousDataDir === undefined) {
    delete process.env.OWNERFLOW_DATA_DIR;
  } else {
    process.env.OWNERFLOW_DATA_DIR = previousDataDir;
  }
  previousDataDir = undefined;
  if (root) {
    await rm(root, { recursive: true, force: true });
    root = undefined;
  }
});

function requestBytes(
  url: string,
  method: "GET" | "POST",
  body?: Buffer,
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const request = requestHttp(
      url,
      {
        method,
        ...(body ? { headers: { "content-type": "image/png" } } : {}),
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

function requestJson(url: string, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = requestHttp(
      url,
      { method: "POST", headers: { "content-type": "application/json" } },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.on("error", reject);
    request.end(JSON.stringify(body));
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

async function startServer(
  seed?: (store: MessageAttachmentStore) => Promise<void>,
): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "ownerflow-http-message-images-"));
  dataRoot = join(root, "ownerflow-data");
  const checkout = join(root, "checkout");
  await mkdir(dataRoot);
  await mkdir(checkout);
  previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataRoot;
  if (seed) {
    await seed(new MessageAttachmentStore(dataRoot));
  }
  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new MessageImageTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();
  const conversation: Conversation = {
    id: "conversation-image",
    kind: "owner",
    title: "Owner",
    origin: "live",
    messages: [],
  };
  installProject(server.runtime, {
    id: "project-image",
    name: "Images",
    repoPath: checkout,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [conversation],
    agents: [],
    ownerRequests: [],
  });
}

test("uploads and reads images through a conversation scoped route", async () => {
  await startServer();
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const imageUrl =
    server!.url + "/api/conversations/conversation-image/images/image-1";
  const upload = await requestBytes(imageUrl, "POST", image);
  expect(upload.status).toBe(200);
  expect(JSON.parse(upload.body.toString("utf8"))).toEqual({
    id: "image-1",
    mediaType: "image/png",
    byteSize: image.byteLength,
  });
  expect((await requestBytes(imageUrl, "POST", image)).status).toBe(200);

  const read = await requestBytes(imageUrl, "GET");
  expect(read.status).toBe(200);
  expect(read.headers["content-type"]).toBe("image/png");
  expect(read.body).toEqual(image);
  const store = (
    server!.runtime as unknown as {
      messageAttachmentStore: MessageAttachmentStore;
    }
  ).messageAttachmentStore;
  const stored = await store.resolveDraft("conversation-image", "image-1");
  expect(stored.path.startsWith(dataRoot!)).toBe(true);
  expect(stored.path.includes("message-image-drafts")).toBe(true);
  expect(stored.path.startsWith(join(root!, "checkout"))).toBe(false);
  await expect(
    store.resolveHistory("conversation-image", "image-1"),
  ).rejects.toMatchObject({ code: "not-found" });

  expect(
    (
      await requestBytes(
        server!.url + "/api/conversations/missing/images/image-1",
        "GET",
      )
    ).status,
  ).toBe(404);
});

test("startup removes stale drafts and preserves history reads", async () => {
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  await startServer(async (store) => {
    await store.saveDraft("conversation-image", "stale-draft", image);
    await store.saveDraft("conversation-image", "history-image", image);
    await store.promote("conversation-image", "history-image");
  });
  const store = (
    server!.runtime as unknown as {
      messageAttachmentStore: MessageAttachmentStore;
    }
  ).messageAttachmentStore;
  expect(
    (await store.readHistory("conversation-image", "history-image")).bytes,
  ).toEqual(image);
  await expect(
    store.resolveDraft("conversation-image", "stale-draft"),
  ).rejects.toMatchObject({ code: "not-found" });

  const read = await requestBytes(
    server!.url + "/api/conversations/conversation-image/images/history-image",
    "GET",
  );
  expect(read.status).toBe(200);
  expect(read.body).toEqual(image);
});

test("rejects unsupported bytes and an oversized declared upload", async () => {
  await startServer();
  const unsupported = await requestBytes(
    server!.url + "/api/conversations/conversation-image/images/bad-image",
    "POST",
    Buffer.from("not an image"),
  );
  expect(unsupported.status).toBe(415);

  const url = new URL(
    server!.url + "/api/conversations/conversation-image/images/large-image",
  );
  const response = await new Promise<Buffer>((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(
        [
          `POST ${url.pathname} HTTP/1.1`,
          `Host: ${url.host}`,
          `Content-Length: ${MESSAGE_IMAGE_MAX_BYTES + 1}`,
          "Connection: close",
          "",
          "",
        ].join("\r\n"),
      );
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => resolve(Buffer.concat(chunks)));
    socket.on("error", reject);
  });
  expect(response.toString("utf8").split("\r\n", 1)[0]).toContain("413");
});

test("rejects message image refs that do not identify a body marker", async () => {
  await startServer();
  const status = await requestJson(
    server!.url + "/api/owners/owner-a/messages",
    {
      clientUserMessageId: "message-a",
      body: "Look [Image #1]",
      inlineImages: [
        { id: "image-a", placeholder: "[Image #2]", start: 5, end: 15 },
      ],
    },
  );
  expect(status).toBe(400);
});
