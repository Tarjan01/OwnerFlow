import { expect, test, vi } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { CoordinatorLogger } from "./diagnostics/logger";
import { createCoordinatorServer } from "./server";

test("routes Worker compaction with the existing request and response contract", async () => {
  const transport: AppServerTransport = {
    initialize: async () => ({}),
    request: async <T = unknown>() => ({ data: [] }) as T,
    notify: async () => {},
    respond: async () => {},
    reject: async () => {},
    stop: () => {},
  };
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => {},
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
  });
  await server.runtime.start();
  const request = { clientCompactionId: "compact-worker-1" };
  const result = {
    accepted: true,
    ownerId: "worker/1",
    threadId: "thread-worker-1",
    clientCompactionId: request.clientCompactionId,
  };
  const compactWorker = vi
    .spyOn(server.runtime, "compactWorker")
    .mockResolvedValue(result);

  try {
    const response = await fetch(
      server.url + "/api/workers/worker%2F1/compact",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(result);
    expect(compactWorker).toHaveBeenCalledWith(
      "worker/1",
      request,
      expect.objectContaining({ requestId: expect.any(String) }),
    );
  } finally {
    await server.close();
  }
});
