import type {
  RemoveQueuedMessageResponse,
  RetryQueuedMessageResponse,
  SendMessageResponse,
} from "@ownerflow/shared";
import { expect, test, vi } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";
import { CoordinatorLogger } from "./diagnostics/logger";

function transport(): AppServerTransport {
  return {
    initialize: async () => ({}),
    request: async <T = unknown>() => ({ data: [] }) as T,
    notify: async () => {},
    respond: async () => {},
    reject: async () => {},
    stop: () => {},
  };
}

async function createServer() {
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => {},
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
  });
  await server.runtime.start();
  return server;
}

test("routes Owner and Worker queue actions with explicit project scope", async () => {
  const server = await createServer();
  const retry = vi
    .spyOn(server.runtime, "retryQueuedMessage")
    .mockResolvedValue({
      accepted: true,
      clientUserMessageId: "message-1",
      dispatchMode: "queue",
      outcome: "queued",
      queued: true,
    } satisfies RetryQueuedMessageResponse);
  const remove = vi
    .spyOn(server.runtime, "removeQueuedMessage")
    .mockResolvedValue({
      accepted: true,
      clientUserMessageId: "message-1",
      removed: true,
    } satisfies RemoveQueuedMessageResponse);
  const resend = vi
    .spyOn(server.runtime, "resendAcceptedMessage")
    .mockResolvedValue({
      accepted: true,
      clientUserMessageId: "resend-message-1",
      dispatchMode: "queue",
      outcome: "queued",
      queued: true,
    } satisfies SendMessageResponse);

  try {
    for (const [kind, targetId] of [
      ["owners", "owner-1"],
      ["workers", "worker-1"],
    ] as const) {
      for (const action of ["retry", "remove", "resend"] as const) {
        const response = await fetch(
          server.url + `/api/${kind}/${targetId}/messages/message-1/${action}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ projectId: "project-b" }),
          },
        );
        expect(response.status).toBe(200);
      }
    }

    expect(retry.mock.calls).toEqual([
      ["agent", "owner-1", "message-1", "project-b"],
      ["agent", "worker-1", "message-1", "project-b"],
    ]);
    expect(remove.mock.calls).toEqual([
      ["agent", "owner-1", "message-1", "project-b"],
      ["agent", "worker-1", "message-1", "project-b"],
    ]);
    expect(resend.mock.calls).toEqual([
      ["agent", "owner-1", "message-1", "project-b"],
      ["agent", "worker-1", "message-1", "project-b"],
    ]);
  } finally {
    await server.close();
  }
});

test("rejects Owner and Worker queue actions without project scope", async () => {
  const server = await createServer();
  const retry = vi.spyOn(server.runtime, "retryQueuedMessage");
  const remove = vi.spyOn(server.runtime, "removeQueuedMessage");
  const resend = vi.spyOn(server.runtime, "resendAcceptedMessage");

  try {
    for (const [kind, targetId] of [
      ["owners", "owner-1"],
      ["workers", "worker-1"],
    ] as const) {
      for (const action of ["retry", "remove", "resend"] as const) {
        const response = await fetch(
          server.url + `/api/${kind}/${targetId}/messages/message-1/${action}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          },
        );
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
          error: "Invalid request body",
          detail: "projectId must be a non-empty string",
        });
      }
    }

    expect(retry).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(resend).not.toHaveBeenCalled();
  } finally {
    await server.close();
  }
});

test("temporary-session queue actions remain keyed by session id", async () => {
  const server = await createServer();
  const retry = vi
    .spyOn(server.runtime, "retryQueuedMessage")
    .mockResolvedValue({
      accepted: true,
      clientUserMessageId: "message-1",
      dispatchMode: "queue",
      outcome: "queued",
      queued: true,
    } satisfies RetryQueuedMessageResponse);

  try {
    const response = await fetch(
      server.url + "/api/temporary-sessions/session-1/messages/message-1/retry",
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    expect(retry).toHaveBeenCalledExactlyOnceWith(
      "temporary-session",
      "session-1",
      "message-1",
    );
  } finally {
    await server.close();
  }
});
