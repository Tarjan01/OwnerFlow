import { request as requestHttp, type IncomingMessage } from "node:http";
import type { CoordinatorEvent, RuntimeState } from "@ownerflow/shared";
import { expect, test, vi } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { CoordinatorLogger } from "./diagnostics/logger";
import { createCoordinatorServer } from "./server";

async function startServer() {
  const transport: AppServerTransport = {
    initialize: async () => ({}),
    request: async <T = unknown>(method: string) =>
      (method === "account/read"
        ? { account: { type: "apiKey" }, requiresOpenaiAuth: true }
        : { data: [] }) as T,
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
  return server;
}

function openEvents(url: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = requestHttp(url + "/api/events", resolve);
    request.once("error", reject);
    request.end();
  });
}

function collectFrames(response: IncomingMessage) {
  let text = "";
  response.setEncoding("utf8");
  response.on("data", (chunk: string) => {
    text += chunk;
  });
  // Overloaded streams intentionally terminate before the HTTP response ends.
  response.on("error", () => {});
  return () => text;
}

function interceptHeartbeatInterval() {
  const originalSetInterval = globalThis.setInterval;
  const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
  const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
  let fireHeartbeat: (() => void) | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  setIntervalSpy.mockImplementation((handler, timeout, ...args) => {
    const timer = originalSetInterval(handler, timeout, ...args);
    if (timeout === 15_000 && typeof handler === "function") {
      heartbeatTimer = timer;
      fireHeartbeat = () => handler(...args);
    }
    return timer;
  });
  return {
    fire: () => {
      if (!fireHeartbeat) {
        throw new Error("SSE heartbeat interval was not registered");
      }
      fireHeartbeat();
    },
    timer: () => heartbeatTimer,
    setIntervalSpy,
    clearIntervalSpy,
  };
}

function spyOnSubscriptions(server: Awaited<ReturnType<typeof startServer>>) {
  const subscribe = server.runtime.subscribe.bind(server.runtime);
  const unsubscribes: Array<ReturnType<typeof vi.fn>> = [];
  vi.spyOn(server.runtime, "subscribe").mockImplementation((listener) => {
    const unsubscribe = vi.fn(subscribe(listener));
    unsubscribes.push(unsubscribe);
    return unsubscribe;
  });
  return unsubscribes;
}

test("sends comment heartbeats without a state revision and clears on close", async () => {
  const server = await startServer();
  const heartbeat = interceptHeartbeatInterval();
  const unsubscribes = spyOnSubscriptions(server);
  let stream: IncomingMessage | undefined;
  try {
    stream = await openEvents(server.url);
    const text = collectFrames(stream);
    await vi.waitFor(() => expect(text()).toContain(": connected"));
    const revision = server.runtime.snapshot().revision;

    heartbeat.fire();
    await vi.waitFor(() => expect(text()).toContain(": keep-alive\n\n"));
    expect(server.runtime.snapshot().revision).toBe(revision);
    expect(unsubscribes[0]).not.toHaveBeenCalled();

    stream.destroy();
    await vi.waitFor(() => expect(unsubscribes[0]).toHaveBeenCalledTimes(1));
    expect(heartbeat.clearIntervalSpy).toHaveBeenCalledWith(heartbeat.timer());
    const textAfterClose = text();
    heartbeat.fire();
    expect(text()).toBe(textAfterClose);
  } finally {
    stream?.destroy();
    heartbeat.setIntervalSpy.mockRestore();
    heartbeat.clearIntervalSpy.mockRestore();
    await server.close();
  }
});

test("disconnects an SSE client when a heartbeat reaches the buffer limit", async () => {
  const server = await startServer();
  const heartbeat = interceptHeartbeatInterval();
  const unsubscribes = spyOnSubscriptions(server);
  let bufferedBytes = 0;
  let response: import("node:http").ServerResponse | undefined;
  server.server.prependListener("request", (request, stream) => {
    if (request.url === "/api/events") {
      response = stream;
      Object.defineProperty(response, "writableLength", {
        get: () => bufferedBytes,
      });
    }
  });
  let client: IncomingMessage | undefined;
  try {
    client = await openEvents(server.url);
    const text = collectFrames(client);
    await vi.waitFor(() => expect(text()).toContain(": connected"));
    bufferedBytes = 1024 * 1024;

    heartbeat.fire();

    expect(response!.destroyed).toBe(true);
    await vi.waitFor(() => expect(unsubscribes[0]).toHaveBeenCalledTimes(1));
    expect(heartbeat.clearIntervalSpy).toHaveBeenCalledWith(heartbeat.timer());
  } finally {
    client?.destroy();
    heartbeat.setIntervalSpy.mockRestore();
    heartbeat.clearIntervalSpy.mockRestore();
    await server.close();
  }
});

test("disconnects an overloaded SSE client before serializing more updates and allows snapshot resync", async () => {
  const server = await startServer();
  const streams: IncomingMessage[] = [];
  let bufferedBytes = 0;
  let overloadedResponse: import("node:http").ServerResponse | undefined;
  server.server.prependListener("request", (request, response) => {
    if (request.url === "/api/events" && !overloadedResponse) {
      overloadedResponse = response;
      Object.defineProperty(response, "writableLength", {
        get: () => bufferedBytes,
      });
    }
  });
  const subscribe = server.runtime.subscribe.bind(server.runtime);
  const unsubscribes: Array<ReturnType<typeof vi.fn>> = [];
  vi.spyOn(server.runtime, "subscribe").mockImplementation((listener) => {
    const unsubscribe = vi.fn(subscribe(listener));
    unsubscribes.push(unsubscribe);
    return unsubscribe;
  });
  const runtime = server.runtime as unknown as {
    emit(event: CoordinatorEvent): void;
    setRuntime(runtime: RuntimeState): void;
  };
  try {
    const stalled = await openEvents(server.url);
    streams.push(stalled);
    const stalledText = collectFrames(stalled);
    await vi.waitFor(() => expect(stalledText()).toContain("event: ready"));
    const healthy = await openEvents(server.url);
    streams.push(healthy);
    const healthyText = collectFrames(healthy);
    await vi.waitFor(() => expect(healthyText()).toContain("event: ready"));

    bufferedBytes = 1024 * 1024;
    const serialize = vi.fn(() => "only the healthy client serializes this");
    runtime.emit({
      revision: server.runtime.snapshot().revision + 1,
      type: "runtime.changed",
      runtime: {
        status: "ready",
        message: "Current runtime",
        toJSON: serialize,
      } as RuntimeState,
    });
    expect(overloadedResponse!.destroyed).toBe(true);
    expect(unsubscribes[0]).toHaveBeenCalled();
    expect(unsubscribes[1]).not.toHaveBeenCalled();
    expect(serialize).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(healthyText()).toContain(
        "only the healthy client serializes this",
      ),
    );

    runtime.setRuntime({
      status: "ready",
      message: "Snapshot after disconnect",
    });
    const reconnected = await openEvents(server.url);
    streams.push(reconnected);
    const reconnectedText = collectFrames(reconnected);
    const revision = server.runtime.snapshot().revision;
    await vi.waitFor(() =>
      expect(reconnectedText()).toContain(JSON.stringify({ revision })),
    );
    const state = await fetch(server.url + "/api/state").then((response) =>
      response.json(),
    );
    expect(state.state.runtime.message).toBe("Snapshot after disconnect");
    expect(state.state.revision).toBeGreaterThanOrEqual(revision);

    runtime.setRuntime({ status: "ready", message: "Live after reconnect" });
    await vi.waitFor(() =>
      expect(reconnectedText()).toContain("Live after reconnect"),
    );
    await vi.waitFor(() =>
      expect(healthyText()).toContain("Live after reconnect"),
    );
    healthy.destroy();
    await vi.waitFor(() => expect(unsubscribes[1]).toHaveBeenCalled());
  } finally {
    for (const stream of streams) stream.destroy();
    await server.close();
  }
});

test("bounds real SSE response buffers when a client stops reading", async () => {
  const server = await startServer();
  let response: import("node:http").ServerResponse | undefined;
  server.server.prependListener("request", (request, stream) => {
    if (request.url === "/api/events") response = stream;
  });
  const client = await openEvents(server.url);
  client.pause();
  client.on("error", () => {});
  const runtime = server.runtime as unknown as {
    emit(event: CoordinatorEvent): void;
  };
  try {
    let maxBufferedBytes = 0;
    for (let index = 0; index < 1000; index += 1) {
      runtime.emit({
        revision: server.runtime.snapshot().revision + 1,
        type: "runtime.changed",
        runtime: { status: "ready", message: "x".repeat(64 * 1024) + index },
      });
      maxBufferedBytes = Math.max(maxBufferedBytes, response!.writableLength);
      if (index % 100 === 0)
        await new Promise((resolve) => setImmediate(resolve));
    }
    expect(response!.destroyed).toBe(true);
    expect(maxBufferedBytes).toBeLessThan(1024 * 1024 + 128 * 1024);
  } finally {
    client.destroy();
    await server.close();
  }
});

test("sends only the latest accumulated command output in a burst before later timeline events", async () => {
  const server = await startServer();
  const client = await openEvents(server.url);
  const text = collectFrames(client);
  const runtime = server.runtime as unknown as {
    emit(event: CoordinatorEvent): void;
  };
  let revision = server.runtime.snapshot().revision;
  const emitItem = (item: NonNullable<CoordinatorEvent["item"]>) =>
    runtime.emit({
      type: "timeline.upserted",
      revision: ++revision,
      projectId: "project-a",
      conversationId: "conversation-a",
      item,
    });
  const command = {
    kind: "activity",
    id: "command-a",
    activityType: "command",
    title: "Ran command",
    status: "inProgress",
  } as const;
  try {
    await vi.waitFor(() => expect(text()).toContain(": connected"));
    const chunk = "output ".repeat(12);
    for (let index = 1; index <= 240; index += 1) {
      emitItem({ ...command, detail: chunk.repeat(index) });
    }
    const firstOutputRevision = revision;
    const updates = () =>
      text()
        .split("\n\n")
        .flatMap((frame) =>
          frame.startsWith("event: update\ndata: ")
            ? [
                JSON.parse(
                  frame.slice("event: update\ndata: ".length),
                ) as CoordinatorEvent,
              ]
            : [],
        );
    await vi.waitFor(() => expect(updates()).toHaveLength(1));
    expect(updates()[0]).toMatchObject({
      revision: firstOutputRevision,
      item: { detail: chunk.repeat(240) },
    });

    const finalOutput = chunk.repeat(241);
    emitItem({ ...command, detail: finalOutput });
    emitItem({ ...command, status: "completed", detail: finalOutput });
    emitItem({
      kind: "message",
      id: "reply-a",
      authorKind: "owner",
      authorLabel: "Owner",
      body: "Reply after the command",
      createdAt: "2026-11-18T00:00:00.000Z",
      deliveryStatus: "sent",
    });
    await vi.waitFor(() => expect(updates()).toHaveLength(4));
    expect(updates().slice(1)).toMatchObject([
      { revision: firstOutputRevision + 1, item: { detail: finalOutput } },
      { revision: firstOutputRevision + 2, item: { status: "completed" } },
      { revision: firstOutputRevision + 3, item: { id: "reply-a" } },
    ]);
    expect(Buffer.byteLength(text())).toBeLessThan(65_536);
  } finally {
    client.destroy();
    await server.close();
  }
});
