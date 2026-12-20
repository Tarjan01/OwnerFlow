import type { SendMessageResponse } from "@ownerflow/shared";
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

test("routes author-scoped Worker steer with explicit project scope and preserves legacy Steer All", async () => {
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => {},
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
  });
  await server.runtime.start();
  const steer = vi
    .spyOn(server.runtime, "steerQueuedMessages")
    .mockResolvedValue([] as SendMessageResponse[]);

  try {
    const scoped = await fetch(
      server.url + "/api/workers/worker-1/messages/steer-queue",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: "project-a",
          author: { kind: "worker", workerId: "worker-2" },
        }),
      },
    );
    expect(scoped.status).toBe(200);
    await expect(scoped.json()).resolves.toEqual([]);
    expect(steer).toHaveBeenNthCalledWith(1, "agent", "worker-1", "project-a", {
      kind: "worker",
      workerId: "worker-2",
    });

    const legacy = await fetch(
      server.url + "/api/owners/owner-1/messages/steer-queue",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    );
    expect(legacy.status).toBe(200);
    await expect(legacy.json()).resolves.toEqual([]);
    expect(steer).toHaveBeenNthCalledWith(
      2,
      "agent",
      "owner-1",
      undefined,
      undefined,
    );
  } finally {
    await server.close();
  }
});

test("rejects author-scoped agent steer without project scope", async () => {
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => {},
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
  });
  await server.runtime.start();
  const steer = vi.spyOn(server.runtime, "steerQueuedMessages");

  try {
    const response = await fetch(
      server.url + "/api/owners/owner-1/messages/steer-queue",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ author: { kind: "owner" } }),
      },
    );
    expect(response.status).toBe(400);
    expect(steer).not.toHaveBeenCalled();
  } finally {
    await server.close();
  }
});
