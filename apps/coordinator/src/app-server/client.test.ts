import { EventEmitter } from "node:events";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { beforeEach, describe, expect, test, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

import {
  AppServerClient,
  type AppServerErrorInfo,
  formatAppServerErrorInfo,
  normalizeAppServerError,
  redactAppServerErrorText,
} from "./client";

class FakeReadable extends EventEmitter {
  setEncoding(_encoding: BufferEncoding): void {}

  emitData(chunk: string): void {
    this.emit("data", chunk);
  }
}

class FakeWritable extends EventEmitter {
  writes: string[] = [];
  writeBehavior: "success" | "throw" | "reject" | "callbackError" = "success";

  write(
    chunk: string,
    _encoding?: BufferEncoding,
    callback?: (error?: Error | null) => void,
  ): boolean | Promise<boolean> {
    this.writes.push(chunk);

    if (this.writeBehavior === "throw") {
      throw new Error("stdin write threw");
    }

    if (this.writeBehavior === "reject") {
      return Promise.reject(new Error("stdin write rejected"));
    }

    if (this.writeBehavior === "callbackError") {
      callback?.(new Error("stdin callback failed"));
      return true;
    }

    callback?.(null);
    return true;
  }
}

type FakeChild = EventEmitter & {
  stdout: FakeReadable;
  stderr: FakeReadable;
  stdin: FakeWritable;
  kill: ReturnType<typeof vi.fn>;
};

function createFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new FakeReadable();
  child.stderr = new FakeReadable();
  child.stdin = new FakeWritable();
  child.kill = vi.fn();
  return child;
}

const PREFIXED_HEADER_LABELS = [
  "X-Api-Key",
  "X-Access-Token",
  "X-Refresh-Token",
  "clientSecret",
  "dbPassword",
  "secretKey",
  "apiSecret",
  "proxy-authorization",
  "Authorization",
  "Cookie",
  "Set-Cookie",
] as const;

describe("app-server client", () => {
  beforeEach(() => {
    spawnMock.mockReset();
  });

  test("parses split JSONL chunks, multiple messages, empty lines, and malformed JSON", async () => {
    const child = createFakeChild();
    const onRequest = vi.fn();
    const onNotification = vi.fn();
    const onProtocolError = vi.fn();
    const onExit = vi.fn();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest,
      onNotification,
      onProtocolError,
      onExit,
    });

    const responsePromise = client.request("thread/start", {
      cwd: "/work/repos/live-repo",
    });

    await Promise.resolve();
    expect(child.stdin.writes[0]).toContain('"method":"thread/start"');

    child.stdout.emitData('{"id":1,"res');
    child.stdout.emitData(
      'ult":{"ok":true}}\n{"method":"warning","params":{"message":"be careful"}}\n\n{bad json}\n',
    );

    await expect(responsePromise).resolves.toEqual({ ok: true });
    expect(onRequest).not.toHaveBeenCalled();
    expect(onNotification).toHaveBeenCalledWith({
      method: "warning",
      params: { message: "be careful" },
    });
    expect(onProtocolError).toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();
  });

  test("serializes empty base instructions on thread start and resume", async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError: vi.fn(),
      onExit: vi.fn(),
    });

    const startPromise = client.request("thread/start", {
      cwd: "/work/repo",
      baseInstructions: "",
      developerInstructions: "Worker context",
      model: "gpt-5",
      sandbox: "workspace-write",
      runtimeWorkspaceRoots: ["/work/repo", "/work/staging"],
      config: { mcp_servers: { ownerflow: { enabled: true } } },
    });
    await Promise.resolve();
    const startFrame = JSON.parse(child.stdin.writes[0]!) as {
      id: number;
      method: string;
      params: Record<string, unknown>;
    };
    expect(startFrame).toMatchObject({
      method: "thread/start",
      params: {
        cwd: "/work/repo",
        baseInstructions: "",
        developerInstructions: "Worker context",
        model: "gpt-5",
        sandbox: "workspace-write",
        runtimeWorkspaceRoots: ["/work/repo", "/work/staging"],
        config: { mcp_servers: { ownerflow: { enabled: true } } },
      },
    });
    child.stdout.emitData(
      JSON.stringify({ id: startFrame.id, result: { started: true } }) + "\n",
    );
    await expect(startPromise).resolves.toEqual({ started: true });

    const resumePromise = client.request("thread/resume", {
      threadId: "thread-existing",
      cwd: "/work/repo",
      baseInstructions: "",
      developerInstructions: "Worker context",
      model: "gpt-5",
      sandbox: "workspace-write",
      runtimeWorkspaceRoots: ["/work/repo", "/work/staging"],
      config: { mcp_servers: { ownerflow: { enabled: true } } },
    });
    await Promise.resolve();
    const resumeFrame = JSON.parse(child.stdin.writes[1]!) as {
      id: number;
      method: string;
      params: Record<string, unknown>;
    };
    expect(resumeFrame).toMatchObject({
      method: "thread/resume",
      params: {
        threadId: "thread-existing",
        cwd: "/work/repo",
        baseInstructions: "",
        developerInstructions: "Worker context",
        model: "gpt-5",
        sandbox: "workspace-write",
        runtimeWorkspaceRoots: ["/work/repo", "/work/staging"],
        config: { mcp_servers: { ownerflow: { enabled: true } } },
      },
    });
    child.stdout.emitData(
      JSON.stringify({ id: resumeFrame.id, result: { resumed: true } }) + "\n",
    );
    await expect(resumePromise).resolves.toEqual({ resumed: true });
    client.stop();
  });

  test("starts app-server with native multi-agent mode disabled", () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError: vi.fn(),
      onExit: vi.fn(),
    });

    expect(spawnMock).toHaveBeenCalledWith(
      "codex",
      ["app-server", "--stdio", "--disable", "multi_agent"],
      expect.objectContaining({ stdio: ["pipe", "pipe", "pipe"] }),
    );
    client.stop();
  });

  test("routes server requests and rejects all outstanding calls with the child exit reason", async () => {
    const child = createFakeChild();
    const onRequest = vi.fn();
    const onNotification = vi.fn();
    const onProtocolError = vi.fn();
    const onExit = vi.fn();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest,
      onNotification,
      onProtocolError,
      onExit,
    });

    const pending = client.request("turn/start", {
      threadId: "thread-1",
    });
    const secondPending = client.request("thread/start", {
      cwd: "/work/repos/live-repo",
    });

    child.stdout.emitData(
      '{"id":99,"method":"item/commandExecution/requestApproval","params":{"threadId":"thread-1"}}\n',
    );

    expect(onRequest).toHaveBeenCalledWith({
      id: 99,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thread-1" },
    });
    expect(onNotification).not.toHaveBeenCalled();
    expect(onProtocolError).not.toHaveBeenCalled();

    child.emit("exit", 1, "SIGTERM");

    const [firstError, secondError] = await Promise.all([
      pending.catch((error: unknown) => error),
      secondPending.catch((error: unknown) => error),
    ]);
    expect(firstError).toBe(secondError);
    expect(firstError).toEqual(
      expect.objectContaining({
        name: "AppServerRequestError",
        message: "App Server exited: code=1 signal=SIGTERM",
        requestOutcome: "uncertain",
      }),
    );
    expect(onExit).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledWith({ code: 1, signal: "SIGTERM" });

    const afterFailure = client.request("thread/start", {
      cwd: "/work/repos/after-exit",
    });
    await expect(afterFailure).rejects.toMatchObject({
      message: "App Server exited: code=1 signal=SIGTERM",
      requestOutcome: "rejected",
    });

    client.stop();
    client.stop();
    child.emit("exit", 1, null);
    expect(child.kill).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledOnce();
  });

  test("rejects outstanding calls immediately when stopped", async () => {
    const child = createFakeChild();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError: vi.fn(),
      onExit: vi.fn(),
    });

    const pending = client.request("turn/start", {
      threadId: "thread-1",
    });
    await Promise.resolve();

    client.stop();
    client.stop();

    await expect(pending).rejects.toMatchObject({
      message: "App Server stopped",
      requestOutcome: "uncertain",
    });
    expect(child.kill).toHaveBeenCalledOnce();
    await expect(
      client.request("thread/start", { cwd: "/work/after-stop" }),
    ).rejects.toThrow("App Server stopped");
  });

  test("marks an App Server JSON-RPC rejection as definite", async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );
    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError: vi.fn(),
      onExit: vi.fn(),
    });

    const pending = client.request("turn/start", { threadId: "thread-1" });
    await Promise.resolve();
    child.stdout.emitData(
      '{"id":1,"error":{"code":-32602,"message":"Invalid request"}}\n',
    );

    await expect(pending).rejects.toMatchObject({
      message: "Invalid request",
      requestOutcome: "rejected",
    });
    client.stop();
  });

  test("waits for the child process streams to close after stop", async () => {
    const child = createFakeChild();
    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError: vi.fn(),
      onExit: vi.fn(),
    });
    let exited = false;
    const exit = client.waitForExit().then(() => {
      exited = true;
    });

    client.stop();
    child.emit("exit", 0, "SIGTERM");
    await Promise.resolve();
    expect(exited).toBe(false);

    child.emit("close", 0, "SIGTERM");
    await exit;
    expect(exited).toBe(true);
  });

  test.each([
    ["throws synchronously", "throw", "stdin write threw"],
    ["returns a rejected promise", "reject", "stdin write rejected"],
    ["calls back with an error", "callbackError", "stdin callback failed"],
  ] as const)(
    "rejects and cleans up a pending request when stdin %s",
    async (_label, writeBehavior, expectedMessage) => {
      const child = createFakeChild();
      const onProtocolError = vi.fn();

      spawnMock.mockReturnValue(
        child as unknown as ChildProcessWithoutNullStreams,
      );

      const client = new AppServerClient({
        onRequest: vi.fn(),
        onNotification: vi.fn(),
        onProtocolError,
        onExit: vi.fn(),
      });

      child.stdin.writeBehavior = writeBehavior;
      const failed = client.request("thread/start", { cwd: "/work/repo" });

      await expect(failed).rejects.toThrow(expectedMessage);

      child.stdout.emitData('{"id":1,"result":{"unexpected":true}}\n');
      expect(onProtocolError).toHaveBeenCalledWith(
        "Unexpected app-server response id 1",
      );

      child.stdin.writeBehavior = "success";
      const succeeding = client.request("thread/start", {
        cwd: "/work/next-repo",
      });
      await expect(succeeding).rejects.toThrow(
        "Protocol error: Unexpected app-server response id 1",
      );
    },
  );

  test("rejects all pending requests when child stdin emits an error", async () => {
    const child = createFakeChild();
    const onProtocolError = vi.fn();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError,
      onExit: vi.fn(),
    });

    const first = client.request("turn/start", { threadId: "thread-1" });
    const second = client.request("thread/start", { cwd: "/work/repo" });
    await Promise.resolve();

    child.stdin.emit("error", new Error("stdin disconnected"));

    await expect(first).rejects.toMatchObject({
      message: "Protocol error: stdin disconnected",
      requestOutcome: "uncertain",
    });
    await expect(second).rejects.toThrow("Protocol error: stdin disconnected");
    expect(onProtocolError).toHaveBeenCalledWith("stdin disconnected");

    child.stdout.emitData('{"id":1,"result":{}}\n{"id":2,"result":{}}\n');
    expect(onProtocolError).toHaveBeenCalledTimes(1);
    expect(onProtocolError).toHaveBeenCalledWith("stdin disconnected");
  });

  test.each([
    {
      name: "stdout emits an error",
      emit: (child: FakeChild) =>
        child.stdout.emit("error", new Error("stdout disconnected")),
      detail: "App Server stdout stream error: stdout disconnected",
    },
    {
      name: "stdout ends before the child exits",
      emit: (child: FakeChild) => child.stdout.emit("end"),
      detail: "App Server stdout ended",
    },
    {
      name: "stdout closes before the child exits",
      emit: (child: FakeChild) => child.stdout.emit("close"),
      detail: "App Server stdout ended",
    },
  ])("rejects all pending requests when $name", async ({ emit, detail }) => {
    const child = createFakeChild();
    const onProtocolError = vi.fn();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError,
      onExit: vi.fn(),
    });

    const first = client.request("turn/start", { threadId: "thread-1" });
    const second = client.request("thread/start", { cwd: "/work/repo" });
    emit(child);

    const [firstError, secondError] = await Promise.all([
      first.catch((error: unknown) => error),
      second.catch((error: unknown) => error),
    ]);
    expect(firstError).toBe(secondError);
    expect(firstError).toEqual(
      expect.objectContaining({
        name: "AppServerRequestError",
        message: "Protocol error: " + detail,
        requestOutcome: "uncertain",
      }),
    );
    expect(onProtocolError).toHaveBeenCalledOnce();
    expect(onProtocolError).toHaveBeenCalledWith(detail);
    await expect(
      client.request("thread/start", { cwd: "/work/after-stream-failure" }),
    ).rejects.toMatchObject({
      message: "Protocol error: " + detail,
      requestOutcome: "rejected",
    });
  });

  test.each([
    {
      name: "malformed JSON",
      frame: "{not json}\n",
      detail: "Malformed app-server JSON",
    },
    {
      name: "unsupported message shape",
      frame: "[]\n",
      detail: "Unsupported app-server message shape",
    },
    {
      name: "missing response id",
      frame: '{"id":null,"result":{}}\n',
      detail: "App Server response missing id",
    },
    {
      name: "unexpected response id",
      frame: '{"id":99,"result":{}}\n',
      detail: "Unexpected app-server response id 99",
    },
  ])(
    "rejects every pending request before reporting $name",
    async ({ frame, detail }) => {
      const child = createFakeChild();
      const onProtocolError = vi.fn();

      spawnMock.mockReturnValue(
        child as unknown as ChildProcessWithoutNullStreams,
      );

      const client = new AppServerClient({
        onRequest: vi.fn(),
        onNotification: vi.fn(),
        onProtocolError,
        onExit: vi.fn(),
      });

      const first = client.request("turn/start", { threadId: "thread-1" });
      const second = client.request("thread/start", { cwd: "/work/repo" });
      child.stdout.emitData(frame);

      const [firstError, secondError] = await Promise.all([
        first.catch((error: unknown) => error),
        second.catch((error: unknown) => error),
      ]);
      const reportedDetail = onProtocolError.mock.calls[0]?.[0];
      expect(typeof reportedDetail).toBe("string");
      if (detail) {
        expect(reportedDetail).toBe(detail);
      }
      expect(firstError).toBe(secondError);
      expect(firstError).toEqual(
        expect.objectContaining({
          name: "AppServerRequestError",
          message: "Protocol error: " + reportedDetail,
          requestOutcome: "uncertain",
        }),
      );
      expect(onProtocolError).toHaveBeenCalledOnce();

      client.stop();
      expect(onProtocolError).toHaveBeenCalledOnce();
      await expect(
        client.request("thread/start", { cwd: "/work/after-protocol-error" }),
      ).rejects.toMatchObject({
        message: "Protocol error: " + reportedDetail,
        requestOutcome: "rejected",
      });
    },
  );

  test("reports stderr stream errors through bounded diagnostics while stdout remains usable", async () => {
    const child = createFakeChild();
    const onStderr = vi.fn();
    const onProtocolError = vi.fn();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError,
      onExit: vi.fn(),
      onStderr,
    });
    const pending = client.request("turn/start", { threadId: "thread-1" });

    child.stderr.emit("error", new Error("authorization=Bearer sk-secret"));
    child.stdout.emitData('{"id":1,"result":{"ok":true}}\n');

    await expect(pending).resolves.toEqual({ ok: true });
    expect(onProtocolError).not.toHaveBeenCalled();
    expect(onStderr).toHaveBeenCalledWith(
      "App Server stderr stream error: authorization=[redacted]\n",
    );
    expect(onStderr.mock.calls[0]?.[0]).not.toContain("sk-secret");
  });

  test("redacts credential-bearing additional details and preserves metadata for long messages", async () => {
    const child = createFakeChild();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError: vi.fn(),
      onExit: vi.fn(),
    });
    const pending = client.request("turn/start", { threadId: "thread-1" });
    await Promise.resolve();

    child.stdout.emitData(
      JSON.stringify({
        id: 1,
        error: {
          message: "Provider unavailable",
          additionalDetails: "Bearer sk-live-secret",
        },
      }) + "\n",
    );

    const error = await pending.catch((value: unknown) => value);
    expect(error).toEqual(
      expect.objectContaining({
        info: expect.objectContaining({
          additionalDetails: "Bearer [redacted]",
        }),
      }),
    );
    expect(String(error)).not.toContain("sk-live-secret");

    const formatted = formatAppServerErrorInfo({
      message: "x".repeat(240),
      category: "providerFailure",
      upstreamStatus: 503,
      appServerCode: -32000,
      additionalDetails: "reason: upstream provider",
    });
    expect(formatted.length).toBeLessThanOrEqual(240);
    expect(formatted).toContain("(providerFailure, HTTP 503, RPC code -32000)");
    expect(formatted).toContain("; Details: reason: upstream provider");
  });

  test.each([
    {
      name: "prompt body",
      input: "prompt body: first-private, second-private",
      fragments: ["first-private", "second-private"],
    },
    {
      name: "reasoning content",
      input: "reasoning content: hidden-one; hidden-two",
      fragments: ["hidden-one", "hidden-two"],
    },
    {
      name: "file contents",
      input: "file contents: line-one, line-two",
      fragments: ["line-one", "line-two"],
    },
    {
      name: "Cookie header",
      input: "Cookie: session=private-a; refresh=private-b",
      fragments: ["private-a", "private-b"],
    },
    {
      name: "command output",
      input: "command_output=first-private,second-private",
      fragments: ["first-private", "second-private"],
    },
    {
      name: "camelCase prompt body",
      input: "promptBody=first-private, second-private",
      fragments: ["first-private", "second-private"],
    },
    {
      name: "camelCase reasoning content",
      input: "reasoningContent=hidden-one; hidden-two",
      fragments: ["hidden-one", "hidden-two"],
    },
    {
      name: "camelCase file contents",
      input: "fileContents=line-one, line-two",
      fragments: ["line-one", "line-two"],
    },
    {
      name: "camelCase command output",
      input: "commandOutput=first-private, second-private",
      fragments: ["first-private", "second-private"],
    },
    {
      name: "set-cookie header",
      input: "set-cookie: session=private-a; refresh=private-b",
      fragments: ["private-a", "private-b", "refresh"],
    },
    {
      name: "capitalized set-cookie header",
      input: "Set-Cookie: session=private-a; HttpOnly",
      fragments: ["private-a", "HttpOnly"],
    },
    {
      name: "X-Api-Key",
      input: "X-Api-Key: private-api",
      fragments: ["private-api"],
    },
    {
      name: "X-Access-Token",
      input: "X-Access-Token: private-access",
      fragments: ["private-access"],
    },
    {
      name: "x-refresh-token",
      input: "x-refresh-token=private-refresh",
      fragments: ["private-refresh"],
    },
    {
      name: "clientSecret",
      input: "clientSecret=private-secret",
      fragments: ["private-secret"],
    },
    {
      name: "client_secret",
      input: "client_secret=private-secret",
      fragments: ["private-secret"],
    },
    {
      name: "dbPassword",
      input: "dbPassword=private-password",
      fragments: ["private-password"],
    },
    {
      name: "secretKey",
      input: "secretKey=private-secret",
      fragments: ["private-secret"],
    },
    {
      name: "apiSecret",
      input: "apiSecret=private-secret",
      fragments: ["private-secret"],
    },
    {
      name: "proxy-authorization",
      input: "proxy-authorization: private-proxy",
      fragments: ["private-proxy"],
    },
  ])(
    "redacts the complete $name payload before and after formatting",
    ({ input, fragments }) => {
      const redacted = redactAppServerErrorText(input);
      const formatted = formatAppServerErrorInfo({ message: input });

      for (const fragment of fragments) {
        expect(redacted).not.toContain(fragment);
        expect(formatted).not.toContain(fragment);
      }
    },
  );

  test.each([
    "apiKey",
    "api_key",
    "api-key",
    "api key",
    "accessToken",
    "access_token",
    "access-token",
    "access token",
    "refreshToken",
    "refresh_token",
    "refresh-token",
    "refresh token",
    "token",
    "password",
    "secret",
  ])("redacts the complete %s standard credential tail", (label) => {
    const input = "Provider failed; " + label + "=one, two; three\nfour";
    const expected = "Provider failed; " + label + "=[redacted]";

    expect(redactAppServerErrorText(input)).toBe(expected);
    expect(formatAppServerErrorInfo({ message: input })).toBe(expected);
  });

  test.each([
    [String.raw`api_key="secret; more"`, `api_key="[redacted]"`],
    [String.raw`accessToken="one, two; \"three\""`, `accessToken="[redacted]"`],
    [String.raw`refresh-token='one; \'two\''`, `refresh-token='[redacted]'`],
    [String.raw`password="secret; more`, "password=[redacted]"],
    ["secret=Bearer secret", "secret=[redacted]"],
  ])(
    "keeps the contracted standard credential quote output for %s",
    (input, expected) => {
      expect(redactAppServerErrorText(input)).toBe(expected);
      expect(formatAppServerErrorInfo({ message: input })).toBe(expected);
    },
  );

  test.each([
    ["api_key=[redacted]", "api_key=[redacted]"],
    ["api_key=[redacted]; retrying", "api_key=[redacted]"],
    ["api_key=secret", "api_key=[redacted]"],
    ["x api key=[redacted]", "x api key=[redacted]"],
  ])(
    "keeps already-redacted credential output stable for %s",
    (input, expected) => {
      expect(redactAppServerErrorText(input)).toBe(expected);
      expect(redactAppServerErrorText(redactAppServerErrorText(input))).toBe(
        expected,
      );
    },
  );

  test("keeps normalization and formatted credential output idempotent", () => {
    const normalized = normalizeAppServerError({
      message: "Provider failed; api_key=one, two; three\nfour",
      category: "providerFailure",
      upstreamStatus: 503,
      code: -32000,
      additionalDetails:
        "reason: access_token=detail, second-detail\nthird-detail",
    });
    const renormalized = normalizeAppServerError(normalized);
    const formatted = formatAppServerErrorInfo(normalized.info);

    expect(renormalized.info).toEqual(normalized.info);
    expect(formatAppServerErrorInfo(renormalized.info)).toBe(formatted);
    expect(formatted).not.toMatch(
      /one|two|three|four|detail|second-detail|third-detail/,
    );
  });

  test.each(PREFIXED_HEADER_LABELS)(
    "preserves closed quoted %s values and safe trailing text",
    (label) => {
      const cases = [
        [
          String.raw`${label}="first, second; \"third\""; ordinary=keep`,
          `${label}="[redacted]"; ordinary=keep`,
        ],
        [
          String.raw`${label}='first, second; \'third\''; ordinary=keep`,
          `${label}='[redacted]'; ordinary=keep`,
        ],
        [
          String.raw`{"${label}":"first, second; \"third\"","ordinary":"keep"}`,
          `{"${label}":"[redacted]","ordinary":"keep"}`,
        ],
      ] as const;

      for (const [input, expected] of cases) {
        expect(redactAppServerErrorText(input)).toBe(expected);
        const normalized = normalizeAppServerError({ message: input });
        expect(normalized.info.message).toBe(expected);
        expect(formatAppServerErrorInfo(normalized.info)).toBe(expected);
      }
    },
  );

  test.each(PREFIXED_HEADER_LABELS)(
    "redacts unclosed and multiline %s values through the tail",
    (label) => {
      const cases = [
        [String.raw`${label}="first, second; third`, `${label}=[redacted]`],
        [`${label}=first, second; third\nfourth`, `${label}=[redacted]`],
      ] as const;

      for (const [input, expected] of cases) {
        expect(redactAppServerErrorText(input)).toBe(expected);
        const normalized = normalizeAppServerError({ message: input });
        expect(normalized.info.message).toBe(expected);
        expect(formatAppServerErrorInfo(normalized.info)).toBe(expected);
      }
    },
  );

  test.each(PREFIXED_HEADER_LABELS)(
    "keeps an already-redacted %s value stable",
    (label) => {
      const input = `${label}=[redacted]`;

      expect(redactAppServerErrorText(input)).toBe(input);
      expect(redactAppServerErrorText(redactAppServerErrorText(input))).toBe(
        input,
      );
      const normalized = normalizeAppServerError({ message: input });
      expect(normalized.info.message).toBe(input);
      expect(formatAppServerErrorInfo(normalized.info)).toBe(input);
    },
  );

  test.each(PREFIXED_HEADER_LABELS)(
    "preserves ordinary prose for %s without a value separator",
    (label) => {
      const input = `${label} validation failed`;

      expect(redactAppServerErrorText(input)).toBe(input);
      expect(formatAppServerErrorInfo({ message: input })).toBe(input);
    },
  );

  test("redacts quoted sensitive values with punctuation and escaped quotes", () => {
    const inputs = [
      String.raw`prompt="first-private, second-private; \"third-private\""`,
      String.raw`reasoning content='hidden-one; hidden-two; \'third-hidden\''`,
      String.raw`api_key="api-first, api-second; \"api-third\""`,
      String.raw`prompt="first-private, second-private; \"third-private"`,
      String.raw`promptBody="first-private, second-private; \"third-private\""`,
      String.raw`reasoningContent='hidden-one; hidden-two; \'third-hidden\''`,
      String.raw`X-Api-Key: "api-first, api-second; \"api-third\""`,
      String.raw`clientSecret='secret-first; secret-second; \'secret-third\''`,
    ];

    for (const input of inputs) {
      const outputs = [
        redactAppServerErrorText(input),
        formatAppServerErrorInfo({ message: input }),
      ];
      for (const output of outputs) {
        expect(output).not.toMatch(
          /first-private|second-private|third-private|hidden-one|hidden-two|third-hidden|api-first|api-second|api-third/,
        );
      }
    }
  });

  test("redacts multiline prefixed credentials completely", () => {
    const inputs = [
      "dbPassword=first-private, second-private\nthird-private",
      "secretKey: first-secret; second-secret\nthird-secret",
      "proxy-authorization: Bearer first-proxy; second-proxy\nthird-proxy",
    ];

    for (const input of inputs) {
      const outputs = [
        redactAppServerErrorText(input),
        formatAppServerErrorInfo({ message: input }),
      ];
      for (const output of outputs) {
        expect(output).not.toMatch(
          /first-private|second-private|third-private|first-secret|second-secret|third-secret|first-proxy|second-proxy|third-proxy/,
        );
      }
    }
  });

  test("redacts multiline camelCase values and cookie attributes", () => {
    const inputs = [
      "promptBody=first-private\nsecond-private",
      "reasoningContent: hidden-one\nhidden-two",
      "Set-Cookie: session=private-a; HttpOnly\nPath=/private",
    ];

    for (const input of inputs) {
      const outputs = [
        redactAppServerErrorText(input),
        formatAppServerErrorInfo({ message: input }),
      ];
      for (const output of outputs) {
        expect(output).not.toMatch(
          /first-private|second-private|hidden-one|hidden-two|private-a|HttpOnly|Path=\/private/,
        );
      }
    }
  });

  test("preserves ordinary prose containing sensitive label words", () => {
    const messages = [
      "reasoning effort xhigh is unsupported",
      "prompt configuration is invalid",
      "body parser failed",
      "secret sauce",
      "client secret rotation is pending",
      "API key validation failed",
      "proxy authorization failed",
      "reasoning content is unavailable",
      "prompt body was not supplied",
      "command output could not be captured",
      "file contents could not be read",
      "user message unavailable",
    ];

    for (const message of messages) {
      expect(redactAppServerErrorText(message)).toBe(message);
      expect(formatAppServerErrorInfo({ message })).toBe(message);
    }
  });

  test("redacts prefixed credentials in object additional details", () => {
    const error = normalizeAppServerError({
      error: {
        message: "Provider unavailable",
        additionalDetails: {
          reason: "clientSecret: private-object, second-private",
        },
      },
    });
    const formatted = formatAppServerErrorInfo(error.info);

    expect(error.info.additionalDetails).toBe(
      "reason: clientSecret: [redacted]",
    );
    expect(formatted).not.toMatch(/private-object|second-private/);
  });

  test("does not leak an unlabeled multiline continuation or sensitive known-key detail", async () => {
    const child = createFakeChild();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError: vi.fn(),
      onExit: vi.fn(),
    });
    const pending = client.request("turn/start", { threadId: "thread-1" });
    await Promise.resolve();

    child.stdout.emitData(
      JSON.stringify({
        id: 1,
        error: {
          message: "Provider unavailable",
          additionalDetails: {
            reason: "reasoningContent: first-private\nsecond-private",
            rawPayload: { token: "sk-nested-secret" },
          },
        },
      }) + "\n",
    );

    const error = await pending.catch((value: unknown) => value);
    const formatted = formatAppServerErrorInfo(
      (error as { info: AppServerErrorInfo }).info,
    );
    expect(formatted).not.toContain("first-private");
    expect(formatted).not.toContain("second-private");
    expect(formatted).not.toContain("sk-nested-secret");
    expect(formatted).toContain("Provider unavailable");
  });

  test("preserves ordinary comma and semicolon diagnostic text", () => {
    const ordinary = "Provider failed, retrying; connection refused";

    expect(redactAppServerErrorText(ordinary)).toBe(ordinary);
    expect(formatAppServerErrorInfo({ message: ordinary })).toBe(ordinary);
  });

  test.each([
    ["Bearer sk-live-secret", "sk-live-secret"],
    ["api_key=api-key-private", "api-key-private"],
    ['{"OWNERFLOW_MCP_TOKEN":"mcp-private"}', "mcp-private"],
  ])("keeps %s credential redaction active", (input, secret) => {
    expect(formatAppServerErrorInfo({ message: input })).not.toContain(secret);
  });

  test.each([
    {
      name: "a string category",
      codexErrorInfo: "serverOverloaded",
      category: "serverOverloaded",
      upstreamStatus: undefined,
    },
    {
      name: "a tagged HTTP error",
      codexErrorInfo: {
        httpConnectionFailed: {
          httpStatusCode: 503,
        },
      },
      category: "httpConnectionFailed",
      upstreamStatus: 503,
    },
  ])(
    "parses nested official-shape app-server errors with $name",
    async ({ codexErrorInfo, category, upstreamStatus }) => {
      const child = createFakeChild();

      spawnMock.mockReturnValue(
        child as unknown as ChildProcessWithoutNullStreams,
      );

      const client = new AppServerClient({
        onRequest: vi.fn(),
        onNotification: vi.fn(),
        onProtocolError: vi.fn(),
        onExit: vi.fn(),
      });

      const pending = client.request("turn/start", {
        threadId: "thread-1",
      });
      await Promise.resolve();

      child.stdout.emitData(
        JSON.stringify({
          id: 1,
          error: {
            code: -32000,
            data: {
              error: {
                message: "Provider unavailable",
                codexErrorInfo,
                additionalDetails: {
                  reason: "upstream provider",
                  rawPayload: { token: "sk-live-secret" },
                },
              },
            },
          },
        }) + "\n",
      );

      await expect(pending).rejects.toEqual(
        expect.objectContaining({
          name: "AppServerRequestError",
          message: "Provider unavailable",
          info: expect.objectContaining({
            category,
            upstreamStatus,
            appServerCode: -32000,
            additionalDetails: "reason: upstream provider",
          }),
        }),
      );
    },
  );

  test("emits raw protocol trace only when explicitly enabled", async () => {
    const child = createFakeChild();
    const onTrace = vi.fn();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const tracedClient = new AppServerClient(
      {
        onRequest: vi.fn(),
        onNotification: vi.fn(),
        onProtocolError: vi.fn(),
        onExit: vi.fn(),
        onTrace,
      },
      { traceRawProtocol: true },
    );

    const pending = tracedClient.request("thread/start", { cwd: "/work/repo" });
    await Promise.resolve();
    child.stdout.emitData('{"id":1,"result":{"ok":true}}\n');
    await expect(pending).resolves.toEqual({ ok: true });
    expect(onTrace).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ direction: "outgoing" }),
    );
    expect(onTrace).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        direction: "incoming",
        payload: '{"id":1,"result":{"ok":true}}',
      }),
    );

    const childWithoutTrace = createFakeChild();
    const onTraceOff = vi.fn();
    spawnMock.mockReturnValue(
      childWithoutTrace as unknown as ChildProcessWithoutNullStreams,
    );
    const quietClient = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError: vi.fn(),
      onExit: vi.fn(),
      onTrace: onTraceOff,
    });

    const quietPending = quietClient.request("thread/start", {
      cwd: "/work/repo",
    });
    await Promise.resolve();
    childWithoutTrace.stdout.emitData('{"id":1,"result":{"ok":true}}\n');
    await expect(quietPending).resolves.toEqual({ ok: true });
    expect(onTraceOff).not.toHaveBeenCalled();
  });

  test("forwards stderr to diagnostics handlers without mixing it into stdout parsing", async () => {
    const child = createFakeChild();
    const onStderr = vi.fn();

    spawnMock.mockReturnValue(
      child as unknown as ChildProcessWithoutNullStreams,
    );

    const client = new AppServerClient({
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      onProtocolError: vi.fn(),
      onExit: vi.fn(),
      onStderr,
    });

    const pending = client.request("thread/start", { cwd: "/work/repo" });
    await Promise.resolve();
    child.stderr.emitData("sensitive stderr\n");
    child.stdout.emitData('{"id":1,"result":{"ok":true}}\n');

    await expect(pending).resolves.toEqual({ ok: true });
    expect(onStderr).toHaveBeenCalledWith("sensitive stderr\n");
  });
});
