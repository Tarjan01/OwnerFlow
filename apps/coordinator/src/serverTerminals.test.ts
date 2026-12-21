import { request as requestHttp } from "node:http";
import { randomUUID } from "node:crypto";
import type { TerminalServerMessage } from "@ownerflow/shared";
import { WebSocket } from "ws";
import { afterEach, expect, test, vi } from "vitest";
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

function post(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const request = requestHttp(
      url,
      { method: "POST", headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: response.statusCode ?? 0,
            body: text ? (JSON.parse(text) as unknown) : undefined,
          });
        });
      },
    );
    request.on("error", reject);
    request.end();
  });
}

function createSessionUrl(baseUrl: string): string {
  return baseUrl + "/api/terminals";
}

function terminalSocketUrl(baseUrl: string, sessionId: string): string {
  const base = new URL(baseUrl);
  return `ws://${base.host}/api/terminals/${encodeURIComponent(sessionId)}`;
}

function openTerminal(
  url: string,
  origin?: string,
  fetchSite?: string,
): Promise<WebSocket> {
  const headers: Record<string, string> = {};
  if (origin) headers.origin = origin;
  if (fetchSite) headers["sec-fetch-site"] = fetchSite;
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers });
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function waitForSocketClose(socket: WebSocket): Promise<number> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve(1006);
  return new Promise((resolve) => {
    socket.once("close", (code) => resolve(code));
  });
}

function waitForMessage(
  socket: WebSocket,
  predicate: (message: TerminalServerMessage) => boolean,
): Promise<TerminalServerMessage> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for terminal message")),
      5000,
    );
    const onMessage = (data: Buffer) => {
      const message = JSON.parse(data.toString()) as TerminalServerMessage;
      if (!predicate(message)) return;
      clearTimeout(timeout);
      socket.off("message", onMessage);
      resolve(message);
    };
    socket.on("message", onMessage);
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

test("creates and closes sessions only for same-origin HTTP requests", async () => {
  vi.stubEnv("SHELL", "/bin/sh");
  const server = await startServer();
  try {
    const url = createSessionUrl(server.url);
    expect((await post(url)).status).toBe(403);
    expect(
      (
        await post(url, {
          origin: "http://cross-origin.example",
          "sec-fetch-site": "cross-site",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await post(url, {
          origin: server.url,
          "sec-fetch-site": "cross-site",
        })
      ).status,
    ).toBe(403);

    const response = await post(url, {
      origin: new URL(server.url).origin,
      "sec-fetch-site": "same-origin",
    });
    expect(response.status).toBe(201);
    const sessionId = (response.body as { sessionId: string }).sessionId;
    const closeUrl = server.url + "/api/terminals/" + sessionId + "/close";

    expect((await post(closeUrl)).status).toBe(403);
    expect(
      (
        await post(closeUrl, {
          origin: "http://cross-origin.example",
          "sec-fetch-site": "cross-site",
        })
      ).status,
    ).toBe(403);
    expect(
      (await post(closeUrl, { origin: new URL(server.url).origin })).status,
    ).toBe(200);

    const staleSocket = new WebSocket(
      terminalSocketUrl(server.url, sessionId),
      {
        headers: { origin: server.url },
      },
    );
    staleSocket.on("error", () => {});
    expect(await waitForSocketClose(staleSocket)).toBe(4404);
  } finally {
    await server.close();
  }
});

test("enforces WebSocket Origin and transports input, resize, output, and exit", async () => {
  vi.stubEnv("SHELL", "/bin/sh");
  const server = await startServer();
  let socket: WebSocket | undefined;
  try {
    const created = await post(createSessionUrl(server.url), {
      origin: server.url,
    });
    const sessionId = (created.body as { sessionId: string }).sessionId;
    const url = terminalSocketUrl(server.url, sessionId);

    await expect(openTerminal(url)).rejects.toThrow();
    await expect(
      openTerminal(url, "http://cross-origin.example", "cross-site"),
    ).rejects.toThrow();

    socket = await openTerminal(url, new URL(server.url).origin);
    socket.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
    const dimensions = waitForMessage(
      socket,
      (message) => message.type === "output" && message.data.includes("40 120"),
    );
    socket.send(JSON.stringify({ type: "input", data: "stty size\r" }));
    expect(await dimensions).toMatchObject({ type: "output" });

    const marker = "terminal-ws-output-" + randomUUID();
    const output = waitForMessage(
      socket,
      (message) => message.type === "output" && message.data.includes(marker),
    );
    socket.send(
      JSON.stringify({ type: "input", data: `printf '${marker}\\n'\r` }),
    );
    expect(await output).toMatchObject({ type: "output" });

    const exit = waitForMessage(socket, (message) => message.type === "exit");
    socket.send(JSON.stringify({ type: "input", data: "exit\r" }));
    expect(await exit).toMatchObject({ type: "exit", exitCode: 0 });
  } finally {
    socket?.terminate();
    await server.close();
  }
});

test("detaches on client disconnect, reattaches without buffered output, and close kills the session", async () => {
  vi.stubEnv("SHELL", "/bin/sh");
  const server = await startServer();
  let firstSocket: WebSocket | undefined;
  let secondSocket: WebSocket | undefined;
  try {
    const created = await post(createSessionUrl(server.url), {
      origin: server.url,
    });
    const sessionId = (created.body as { sessionId: string }).sessionId;
    const url = terminalSocketUrl(server.url, sessionId);
    firstSocket = await openTerminal(url, server.url);

    const detachedMarker = "terminal-detached-output-" + randomUUID();
    server.runtime.handleTerminalClientMessage(sessionId, {
      type: "input",
      data: `sleep 0.2; printf '${detachedMarker}\\n'\r`,
    });
    const firstSocketClosed = waitForSocketClose(firstSocket);
    firstSocket.close(1000, "client disconnected");
    await firstSocketClosed;
    await new Promise((resolve) => setTimeout(resolve, 350));

    secondSocket = await openTerminal(url, server.url);
    let receivedDetachedOutput = false;
    const onMessage = (data: Buffer) => {
      const message = JSON.parse(data.toString()) as TerminalServerMessage;
      receivedDetachedOutput ||=
        message.type === "output" && message.data.includes(detachedMarker);
    };
    secondSocket.on("message", onMessage);
    await new Promise((resolve) => setTimeout(resolve, 100));
    secondSocket.off("message", onMessage);
    expect(receivedDetachedOutput).toBe(false);

    const reattachedMarker = "terminal-reattached-output-" + randomUUID();
    const output = waitForMessage(
      secondSocket,
      (message) =>
        message.type === "output" && message.data.includes(reattachedMarker),
    );
    secondSocket.send(
      JSON.stringify({
        type: "input",
        data: `printf '${reattachedMarker}\\n'\r`,
      }),
    );
    await output;

    const closed = waitForSocketClose(secondSocket);
    secondSocket.send(JSON.stringify({ type: "close" }));
    expect(await closed).toBe(1000);

    const staleSocket = new WebSocket(url, { headers: { origin: server.url } });
    const staleClose = waitForSocketClose(staleSocket);
    staleSocket.on("error", () => {});
    expect(await staleClose).toBe(4404);
  } finally {
    firstSocket?.terminate();
    secondSocket?.terminate();
    await server.close();
  }
});

test("Coordinator restart leaves a previously persisted browser tab unavailable", async () => {
  vi.stubEnv("SHELL", "/bin/sh");
  const firstServer = await startServer();
  let restartedServer: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    const created = await post(createSessionUrl(firstServer.url), {
      origin: firstServer.url,
    });
    const sessionId = (created.body as { sessionId: string }).sessionId;
    await firstServer.close();

    restartedServer = await startServer();
    const staleSocket = new WebSocket(
      terminalSocketUrl(restartedServer.url, sessionId),
      { headers: { origin: restartedServer.url } },
    );
    staleSocket.on("error", () => {});
    expect(await waitForSocketClose(staleSocket)).toBe(4404);
  } finally {
    await firstServer.close();
    await restartedServer?.close();
  }
});
