import { request as requestHttp } from "node:http";
import type {
  DiagnosticsRecord,
  PersistedQueuedMessageV1,
  PersistedStateV1,
} from "@ownerflow/shared";
import { expect, test, vi } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { CoordinatorLogger } from "./diagnostics/logger";
import { createCoordinatorServer } from "./server";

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

function request(
  url: string,
  method = "GET",
  body?: unknown,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = requestHttp(url, {
      method,
      headers: payload
        ? {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(payload),
          }
        : undefined,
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
