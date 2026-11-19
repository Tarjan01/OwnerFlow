import { request as requestHttp, type IncomingMessage } from "node:http";
import { gunzipSync } from "node:zlib";
import type {
  ActivityItem,
  BrowserState,
  Conversation,
  CoordinatorEvent,
  Message,
  Project,
  TemporarySession,
  TimelineActionItem,
} from "@ownerflow/shared";
import { expect, test, vi, afterEach } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";

class TimelineTransport implements AppServerTransport {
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

let server: Awaited<ReturnType<typeof createCoordinatorServer>> | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

function requestBytes(
  url: string,
  headers: Record<string, string> = {},
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const request = requestHttp(url, { headers });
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

function openEvents(url: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = requestHttp(url, resolve);
    request.once("error", reject);
    request.end();
  });
}

function fixture() {
  const historicalMessages: Message[] = Array.from(
    { length: 600 },
    (_, index) => ({
      id: `history-${String(index).padStart(3, "0")}`,
      authorKind: "owner",
      authorLabel: "Owner",
      kind: "message",
      body: `Historical row ${index}`,
      createdAt: new Date(index * 1000).toISOString(),
      deliveryStatus: "sent",
    }),
  );
  const activity: ActivityItem = {
    kind: "activity",
    id: "activity-final",
    activityType: "command",
    title: "Command output",
    body: "Build",
    status: "completed",
    detail: "large finalized output",
  };
  const approval = {
    kind: "action",
    id: "approval-pending",
    status: "pending",
    title: "Confirm command",
    actionKind: "item/commandExecution/requestApproval",
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "command-1",
    startedAtMs: 1,
    command: "pnpm test",
    cwd: "/repo",
  } as TimelineActionItem;
  const queued: Message = {
    id: "queued-message",
    authorKind: "user",
    authorLabel: "User",
    kind: "message",
    body: "Queued for the next turn",
    createdAt: new Date().toISOString(),
    deliveryStatus: "queued",
    dispatchMode: "queue",
    clientUserMessageId: "queued-message",
  };
  const conversation: Conversation = {
    id: "conversation-1",
    kind: "owner",
    title: "Owner",
    origin: "live",
    messages: [...historicalMessages, queued],
    timelineItems: [...historicalMessages, activity, approval, queued],
  };
  const project: Project = {
    id: "project-1",
    name: "Project",
    repoPath: "/repo",
    origin: "live",
    badge: "Live",
    selection: { kind: "conversation", conversationId: conversation.id },
    memory: [],
    expandedFolderIds: [],
    conversations: [conversation],
    agents: [],
    ownerRequests: [],
  };
  const temporaryConversation: Conversation = {
    id: "temporary-conversation",
    kind: "temporary",
    title: "Temporary",
    origin: "live",
    messages: historicalMessages.slice(0, 1),
    timelineItems: historicalMessages.slice(0, 1),
  };
  const temporarySession = {
    id: "session-1",
    conversation: temporaryConversation,
  } as TemporarySession;
  const state: BrowserState = {
    revision: 12,
    runtime: { status: "ready", message: "Ready" },
    activeProjectId: project.id,
    projects: [project],
    temporarySessions: [temporarySession],
  };
  return { state, project, conversation, historicalMessages };
}

async function startTimelineServer(): Promise<ReturnType<typeof fixture>> {
  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new TimelineTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();
  const data = fixture();
  (server.runtime as unknown as { state: BrowserState }).state = data.state;
  vi.spyOn(server.runtime, "refreshGitStatuses").mockResolvedValue(data.state);
  vi.spyOn(server.runtime, "refreshModelCatalog").mockResolvedValue(undefined);
  return data;
}

test("serves on-demand timeline pages and projects lightweight state and SSE", async () => {
  const { state, project } = await startTimelineServer();
  const timelineQuery = "projectId=project-1&conversationId=conversation-1";

  const defaultState = await requestBytes(server!.url + "/api/state");
  const pagedState = await requestBytes(server!.url + "/api/state", {
    "x-ownerflow-activity-details": "lazy",
    "x-ownerflow-timeline": "paged",
  });
  expect(defaultState.status).toBe(200);
  expect(pagedState.status).toBe(200);
  expect(pagedState.headers.etag).not.toBe(defaultState.headers.etag);
  expect(pagedState.headers.vary).toContain("X-OwnerFlow-Timeline");
  expect(
    (
      await requestBytes(server!.url + "/api/state", {
        "x-ownerflow-activity-details": "lazy",
        "x-ownerflow-timeline": "paged",
        "if-none-match": String(defaultState.headers.etag),
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await requestBytes(server!.url + "/api/state", {
        "x-ownerflow-activity-details": "lazy",
        "x-ownerflow-timeline": "paged",
        "if-none-match": String(pagedState.headers.etag),
      })
    ).status,
  ).toBe(304);
  const fullConversation = JSON.parse(defaultState.body.toString()).state
    .projects[0].conversations[0];
  expect(fullConversation.timelineItems).toHaveLength(603);
  const lightConversation = JSON.parse(pagedState.body.toString()).state
    .projects[0].conversations[0];
  expect(lightConversation.messages).toEqual([]);
  expect(lightConversation.timelineItems).toMatchObject([
    { id: "approval-pending", status: "pending" },
    { id: "queued-message", deliveryStatus: "queued" },
  ]);
  expect(JSON.stringify(lightConversation)).not.toContain("Historical row");
  expect(JSON.stringify(lightConversation)).not.toContain(
    "large finalized output",
  );

  const runtimeState = server!.runtime as unknown as { state: BrowserState };
  const liveConversation = runtimeState.state.projects[0]!.conversations[0]!;
  const initialProjectForSse = structuredClone(project);
  liveConversation.timelineItems!.splice(590, 0, {
    kind: "activity",
    id: "historical-reasoning",
    activityType: "reasoning",
    title: "Thinking",
    body: "An older reasoning item",
  });

  const page0 = await requestBytes(
    server!.url + "/api/conversation-timeline?" + timelineQuery + "&page=0",
  );
  const page0Body = JSON.parse(page0.body.toString());
  expect(page0.status).toBe(200);
  expect(page0Body).toMatchObject({
    revision: state.revision,
    page: 0,
    pageCount: 3,
  });
  expect(page0Body.items).toHaveLength(256);
  expect(page0Body.items[0].id).toBe("history-345");
  expect(page0Body.items.at(-2).id).toBe("history-599");
  expect(page0Body.items.at(-1)).toMatchObject({
    id: "activity-final",
    detailUrl:
      "/api/activity-details?conversationId=conversation-1&itemId=activity-final&projectId=project-1",
  });
  expect(page0.body.toString()).not.toContain("large finalized output");

  const lastPage = await requestBytes(
    server!.url + "/api/conversation-timeline?" + timelineQuery + "&page=3",
  );
  expect(lastPage.status).toBe(200);
  const lastPageBody = JSON.parse(lastPage.body.toString());
  expect(lastPageBody).toMatchObject({ page: 2, pageCount: 3 });
  expect(lastPageBody.items).toHaveLength(89);
  expect(lastPageBody.items.at(-1).id).toBe("history-088");

  const gzipPage = await requestBytes(
    server!.url + "/api/conversation-timeline?" + timelineQuery + "&page=0",
    { "accept-encoding": "gzip" },
  );
  expect(gzipPage.headers["content-encoding"]).toBe("gzip");
  expect(JSON.parse(gunzipSync(gzipPage.body).toString())).toEqual(page0Body);

  const olderPage = await requestBytes(
    server!.url +
      "/api/conversation-timeline?" +
      timelineQuery +
      "&page=0&beforeItemId=history-345",
  );
  const olderBody = JSON.parse(olderPage.body.toString());
  expect(olderBody.items).toHaveLength(256);
  expect(olderBody.items[0].id).toBe("history-089");
  expect(olderBody.items.at(-1).id).toBe("history-344");

  const newerPage = await requestBytes(
    server!.url +
      "/api/conversation-timeline?" +
      timelineQuery +
      "&page=0&afterItemId=history-344",
  );
  expect(JSON.parse(newerPage.body.toString()).items[0].id).toBe("history-345");

  const projectConversation = liveConversation;
  const newMessage: Message = {
    id: "history-newest",
    authorKind: "owner",
    authorLabel: "Owner",
    kind: "message",
    body: "A new reply arrived",
    createdAt: new Date().toISOString(),
    deliveryStatus: "sent",
  };
  projectConversation.messages.push(newMessage);
  projectConversation.timelineItems!.push(newMessage);
  const anchoredPageAfterAppend = await requestBytes(
    server!.url +
      "/api/conversation-timeline?" +
      timelineQuery +
      "&page=0&afterItemId=history-344",
  );
  expect(
    JSON.parse(anchoredPageAfterAppend.body.toString()).items.map(
      (item: { id: string }) => item.id,
    ),
  ).toEqual(page0Body.items.map((item: { id: string }) => item.id));

  const missingAnchor = await requestBytes(
    server!.url +
      "/api/conversation-timeline?" +
      timelineQuery +
      "&page=0&beforeItemId=missing",
  );
  expect(missingAnchor.status).toBe(409);

  const missingConversation = await requestBytes(
    server!.url +
      "/api/conversation-timeline?projectId=project-1&conversationId=missing&page=0",
  );
  expect(missingConversation.status).toBe(404);
  const ambiguousScope = await requestBytes(
    server!.url +
      "/api/conversation-timeline?projectId=project-1&sessionId=session-1&conversationId=conversation-1&page=0",
  );
  expect(ambiguousScope.status).toBe(400);

  const temporaryPage = await requestBytes(
    server!.url +
      "/api/conversation-timeline?sessionId=session-1&conversationId=temporary-conversation&page=0",
  );
  expect(JSON.parse(temporaryPage.body.toString()).items).toMatchObject([
    { id: "history-000", body: "Historical row 0" },
  ]);

  const extraHistory: Message[] = Array.from({ length: 600 }, (_, index) => ({
    id: `extra-history-${String(index).padStart(3, "0")}`,
    authorKind: "owner",
    authorLabel: "Owner",
    kind: "message",
    body: `Additional historical row ${index}`,
    createdAt: new Date((index + 600) * 1000).toISOString(),
    deliveryStatus: "sent",
  }));
  liveConversation.messages.push(...extraHistory);
  liveConversation.timelineItems!.push(...extraHistory);
  const longerPagedState = await requestBytes(server!.url + "/api/state", {
    "x-ownerflow-activity-details": "lazy",
    "x-ownerflow-timeline": "paged",
  });
  const longerFullState = await requestBytes(server!.url + "/api/state");
  expect(longerPagedState.body.byteLength).toBe(pagedState.body.byteLength);
  expect(longerFullState.body.byteLength).toBeGreaterThan(
    defaultState.body.byteLength,
  );

  const stream = await openEvents(
    server!.url + "/api/events?activityDetails=lazy&timeline=paged",
  );
  stream.setEncoding("utf8");
  let frames = "";
  stream.on("data", (chunk: string) => {
    frames += chunk;
  });
  stream.on("error", () => {});
  try {
    await vi.waitFor(() => expect(frames).toContain("event: ready"));
    const runtime = server!.runtime as unknown as {
      emit(event: CoordinatorEvent): void;
    };
    runtime.emit({
      revision: server!.runtime.snapshot().revision + 1,
      type: "project.upserted",
      project: initialProjectForSse,
    });
    await vi.waitFor(() => expect(frames).toContain('"approval-pending"'));
    const update = frames
      .split("\n\n")
      .find((frame) => frame.startsWith("event: update\ndata: "));
    expect(update).toBeDefined();
    expect(update).not.toContain("Historical row");
    expect(update).not.toContain("large finalized output");
    expect(update).toContain("Queued for the next turn");
    const event = JSON.parse(
      update!.slice("event: update\ndata: ".length),
    ) as CoordinatorEvent;
    expect(event.project?.conversations[0]?.messages).toEqual([]);
    expect(event.project?.conversations[0]?.timelineItems).toHaveLength(2);

    const updates = () =>
      frames
        .split("\n\n")
        .filter((frame) => frame.startsWith("event: update\ndata: "));
    runtime.emit({
      revision: server!.runtime.snapshot().revision + 1,
      type: "project.upserted",
      project,
    });
    await vi.waitFor(() => expect(updates()).toHaveLength(2));
    expect(Buffer.byteLength(updates()[0]!)).toBe(
      Buffer.byteLength(updates()[1]!),
    );
  } finally {
    stream.destroy();
  }
});
