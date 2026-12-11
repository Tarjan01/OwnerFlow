import { request as requestHttp } from "node:http";
import { gunzipSync } from "node:zlib";
import type {
  ActivityItem,
  BrowserState,
  CoordinatorEvent,
  SendMessageResponse,
} from "@ownerflow/shared";
import { expect, test, vi } from "vitest";
import {
  findActivityDetail,
  serializeActivityDetails,
} from "./activityDetails";
import { createCoordinatorServer } from "./server";
import { CoordinatorLogger } from "./diagnostics/logger";

test("preserves queued-message response arrays in lazy mode", () => {
  const responses: SendMessageResponse[] = [
    {
      accepted: true,
      clientUserMessageId: "queued-1",
      dispatchMode: "steer",
      outcome: "accepted",
      queued: false,
      turnId: "turn-1",
    },
    {
      accepted: false,
      clientUserMessageId: "queued-2",
      dispatchMode: "steer",
      error: "Target turn changed",
    },
  ];

  expect(
    JSON.parse(serializeActivityDetails(responses, true)),
  ).toEqual(responses);
});

function fixture(): BrowserState {
  const activity: ActivityItem = {
    kind: "activity",
    id: "command / 中文",
    activityType: "command",
    title: "Ran command",
    body: "pnpm test",
    status: "completed",
    detail: "完整输出\n".repeat(10000),
  };
  const conversation = {
    id: "conversation-1",
    kind: "owner" as const,
    title: "Owner",
    origin: "live" as const,
    messages: [],
    timelineItems: [
      activity,
      {
        ...activity,
        id: "running",
        status: "inProgress",
        detail: "Live output",
      },
    ],
  };
  return {
    revision: 1,
    runtime: { status: "ready", message: "Ready" },
    activeProjectId: "project-1",
    projects: [
      {
        id: "project-1",
        name: "Project",
        repoPath: "/nonexistent/ownerflow-test",
        origin: "live",
        badge: "Live",
        selection: { kind: "conversation", conversationId: conversation.id },
        memory: [],
        expandedFolderIds: [],
        conversations: [conversation],
        agents: [],
        ownerRequests: [],
      },
    ],
  };
}

test("projects finalized details consistently without changing runtime state or inline live output", () => {
  const state = fixture();
  const item = state.projects[0]!.conversations[0]!.timelineItems![0]!;
  const full = JSON.stringify({ revision: state.revision, state });
  const lazy = serializeActivityDetails(
    { revision: state.revision, state },
    true,
  );
  const projected = JSON.parse(lazy);
  const summary = projected.state.projects[0].conversations[0].timelineItems[0];
  expect(summary.detail).toBeUndefined();
  expect(summary.detailUrl).toContain("/api/activity-details?");
  expect(
    new URL(summary.detailUrl, "http://local").searchParams.get("itemId"),
  ).toBe(item.id);
  expect(
    projected.state.projects[0].conversations[0].timelineItems[1].detail,
  ).toBe("Live output");
  expect(lazy.length).toBeLessThan(full.length / 10);
  expect(JSON.stringify({ revision: state.revision, state })).toBe(full);
  expect(serializeActivityDetails({ state }, false)).toBe(
    JSON.stringify({ state }),
  );
  const project = state.projects[0]!;
  expect(
    JSON.parse(serializeActivityDetails({ project }, true)).project
      .conversations[0].timelineItems[0],
  ).toEqual(summary);
  const session = { id: "session-1", conversation: project.conversations[0] };
  const sessionSummary = JSON.parse(serializeActivityDetails({ session }, true))
    .session.conversation.timelineItems[0];
  expect(
    new URL(sessionSummary.detailUrl, "http://local").searchParams.get(
      "sessionId",
    ),
  ).toBe(session.id);
  expect(
    JSON.parse(
      serializeActivityDetails(
        {
          type: "timeline.upserted",
          projectId: project.id,
          conversationId: project.conversations[0]!.id,
          item,
        },
        true,
      ),
    ).item,
  ).toEqual(summary);
  const projectedTurn = JSON.parse(
    serializeActivityDetails(
      {
        type: "turn.updated",
        projectId: project.id,
        conversationId: project.conversations[0]!.id,
        items: [item],
      },
      true,
    ),
  );
  expect(projectedTurn.items[0]).toEqual(summary);
  const nonCollapsible = { ...item, activityType: "other" };
  expect(
    JSON.parse(
      serializeActivityDetails(
        {
          projectId: project.id,
          conversationId: project.conversations[0]!.id,
          item: nonCollapsible,
        },
        true,
      ),
    ).item.detail,
  ).toBe((item as ActivityItem).detail);
  expect(
    findActivityDetail(
      state,
      { projectId: project.id, conversationId: "wrong" },
      item.id,
    ),
  ).toBeUndefined();
  expect(
    findActivityDetail(
      {
        ...state,
        temporarySessions: [
          session as NonNullable<BrowserState["temporarySessions"]>[number],
        ],
      },
      { sessionId: session.id, conversationId: project.conversations[0]!.id },
      item.id,
    ),
  ).toBe(item);
  expect(
    findActivityDetail(
      {
        ...state,
        temporarySessions: [
          session as NonNullable<BrowserState["temporarySessions"]>[number],
        ],
      },
      { sessionId: session.id, conversationId: "wrong" },
      item.id,
    ),
  ).toBeUndefined();
});

test("serves complete scoped details and lazy snapshots over gzip and SSE", async () => {
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => ({
      initialize: async () => ({}),
      request: async <T = unknown>() => ({ data: [] }) as T,
      notify: async () => {},
      respond: async () => {},
      reject: async () => {},
      stop: () => {},
    }),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => {},
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
  });
  let stream: import("node:http").IncomingMessage | undefined;
  try {
    await server.runtime.start();
    server.runtime.snapshot().projects = fixture().projects;
    vi.spyOn(server.runtime, "refreshGitStatuses").mockResolvedValue(
      server.runtime.snapshot(),
    );
    const response = await fetch(server.url + "/api/state", {
      headers: { "x-ownerflow-activity-details": "lazy" },
    });
    const snapshot = await response.json();
    const summary =
      snapshot.state.projects[0].conversations[0].timelineItems[0];
    expect(summary.detail).toBeUndefined();
    expect(
      (await fetch(server.url + summary.detailUrl).then((r) => r.json()))
        .detail,
    ).toBe(
      (
        fixture().projects[0]!.conversations[0]!
          .timelineItems![0] as ActivityItem
      ).detail,
    );
    expect(
      (
        await fetch(
          server.url + summary.detailUrl.replace("project-1", "missing"),
        )
      ).status,
    ).toBe(404);
    expect(
      (await fetch(server.url + "/api/activity-details?itemId=running")).status,
    ).toBe(400);
    const raw = await new Promise<Buffer>((resolve, reject) => {
      const request = requestHttp(
        server.url + "/api/state",
        {
          headers: {
            "accept-encoding": "gzip",
            "x-ownerflow-activity-details": "lazy",
          },
        },
        (r) => {
          expect(r.headers["content-encoding"]).toBe("gzip");
          const chunks: Buffer[] = [];
          r.on("data", (chunk) => chunks.push(chunk));
          r.on("end", () => resolve(Buffer.concat(chunks)));
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(
      JSON.parse(gunzipSync(raw).toString()).state.projects[0].conversations[0]
        .timelineItems[0],
    ).toEqual(summary);
    stream = await new Promise((resolve, reject) => {
      const request = requestHttp(
        server.url + "/api/events?activityDetails=lazy",
        resolve,
      );
      request.once("error", reject);
      request.end();
    });
    let frames = "";
    stream!.setEncoding("utf8");
    stream!.on("data", (chunk) => {
      frames += chunk;
    });
    await vi.waitFor(() => expect(frames).toContain("event: ready"));
    const runtime = server.runtime as unknown as {
      emit(event: CoordinatorEvent): void;
    };
    runtime.emit({
      revision: snapshot.revision + 1,
      type: "project.upserted",
      project: fixture().projects[0],
    });
    await vi.waitFor(() => expect(frames).toContain("detailUrl"));
    expect(frames).not.toContain("完整输出");
    expect(frames).toContain("Live output");
  } finally {
    stream?.destroy();
    await server.close();
  }
});
