import { expect, test, vi } from "vitest";
import {
  appendProtocolContextEntries,
  createProtocolContextCheckpoint,
  createOpenAIResponsesProtocol,
  type ProtocolContextEntryV1,
  type ProtocolFetch,
  type ProtocolSessionRefV1,
} from "@ownerflow/agent-protocol";
import {
  CoordinatorProtocolRuntime,
  ProtocolConfigurationError,
} from "./runtime";

function sse(frames: string[]): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frames.join("")));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function frame(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function runtimeWithFetch(fetch: ProtocolFetch, apiKey = "test-key") {
  return new CoordinatorProtocolRuntime({
    env: { OPENAI_API_KEY: apiKey },
    factory: (options) => createOpenAIResponsesProtocol({ ...options, fetch }),
  });
}

test("Protocol context sanitizer redacts only token, session_token and id_token keys/text", () => {
  const runtime = runtimeWithFetch(vi.fn<ProtocolFetch>());
  const value = runtime.sanitizeContextValue({
    Token: "token-value",
    SESSION_TOKEN: "session-value",
    Id_Token: "id-value",
    sessionToken: "camel-case-value",
  });
  const text = runtime.sanitizeContextText(
    '"token":"token-value", Session_Token: session-value, ID_TOKEN=id-value, sessionToken: leave-this',
  );

  expect(value).toEqual({
    Token: "[redacted]",
    SESSION_TOKEN: "[redacted]",
    Id_Token: "[redacted]",
    sessionToken: "camel-case-value",
  });
  expect(text).toContain('"token":"[redacted]"');
  expect(text).toContain("Session_Token: [redacted]");
  expect(text).toContain("ID_TOKEN=[redacted]");
  expect(text).toContain("sessionToken: leave-this");
  expect(text).not.toContain("token-value");
  expect(text).not.toContain("session-value");
  expect(text).not.toContain("id-value");
});

test("Protocol model capabilities are resolved only for the exact selected model with bounded errors", () => {
  const runtime = new CoordinatorProtocolRuntime({
    env: {
      OPENAI_API_KEY: "test-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "fixture-model": {
          contextWindowTokens: 128_000,
          outputReserveTokens: 8_000,
        },
        "second-model": {
          contextWindowTokens: 64_000,
          outputReserveTokens: 4_000,
        },
        irrelevant: "ignored for fixture-model",
      }),
    },
  });
  expect(runtime.resolveModelCapabilities("fixture-model")).toEqual({
    contextWindowTokens: 128_000,
    outputReserveTokens: 8_000,
  });
  expect(runtime.resolveModelCapabilities("second-model")).toEqual({
    contextWindowTokens: 64_000,
    outputReserveTokens: 4_000,
  });
  expect(() => runtime.resolveModelCapabilities("other-model")).toThrow(
    "OWNERFLOW_MODEL_CAPABILITIES has no entry for selected model other-model",
  );

  for (const envValue of [undefined, "not-json", "[]"]) {
    const missing = new CoordinatorProtocolRuntime({
      env: {
        OPENAI_API_KEY: "test-key",
        ...(envValue === undefined
          ? {}
          : { OWNERFLOW_MODEL_CAPABILITIES: envValue }),
      },
    });
    expect(() => missing.resolveModelCapabilities("fixture-model")).toThrow(
      "OWNERFLOW_MODEL_CAPABILITIES",
    );
  }

  const invalidBudget = new CoordinatorProtocolRuntime({
    env: {
      OPENAI_API_KEY: "test-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "fixture-model": {
          contextWindowTokens: 8_000,
          outputReserveTokens: 8_000,
        },
      }),
    },
  });
  expect(() => invalidBudget.resolveModelCapabilities("fixture-model")).toThrow(
    "contextWindowTokens must exceed outputReserveTokens",
  );
});

test("Protocol runtime sends tool output only after exact token-key redaction", async () => {
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        frame("response.output_item.added", {
          item: {
            id: "item-token-redaction",
            type: "function_call",
            call_id: "call-token-redaction",
            name: "exec_command",
            arguments: "{}",
          },
        }),
        frame("response.completed", {
          response: {
            id: "response-before-token-redaction",
            status: "completed",
          },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        frame("response.completed", {
          response: {
            id: "response-after-token-redaction",
            status: "completed",
          },
        }),
      ]),
    );
  const runtime = runtimeWithFetch(fetch);
  const ref = runtime.startSession("gpt-test");

  await runtime.runTurn(
    ref,
    { input: "run command", model: "gpt-test" },
    {
      onAccepted: () => {},
      onEvent: () => {},
      onRef: () => {},
      onTool: async (call) => ({
        callId: call.callId,
        output:
          '{"token":"token-value","session_token":"session-value","id_token":"id-value"}',
      }),
    },
  );

  const continuation = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)) as {
    input: Array<{ output?: string }>;
    previous_response_id?: string;
  };
  expect(continuation.input[0]?.output).toBe(
    '{"token":"[redacted]","session_token":"[redacted]","id_token":"[redacted]"}',
  );
  expect(continuation.previous_response_id).toBe(
    "response-before-token-redaction",
  );
  expect(continuation.input[0]?.output).not.toContain("token-value");
  expect(continuation.input[0]?.output).not.toContain("session-value");
  expect(continuation.input[0]?.output).not.toContain("id-value");
});

test.each(["hot", "replay"] as const)(
  "Protocol runtime appends queued text only after prepared tool output on the same natural %s continuation",
  async (continuationMode) => {
    const fetch = vi
      .fn<ProtocolFetch>()
      .mockResolvedValueOnce(
        sse([
          frame("response.output_item.added", {
            item: {
              id: "item-append-tool",
              type: "function_call",
              call_id: "call-append-tool",
              name: "exec_command",
              arguments: "{}",
            },
          }),
          frame("response.completed", {
            response: {
              id: "response-before-append",
              status: "requires_action",
            },
          }),
        ]),
      )
      .mockResolvedValueOnce(
        sse([
          frame("response.completed", {
            response: {
              id: "response-after-append",
              status: "completed",
            },
          }),
        ]),
      );
    const runtime = runtimeWithFetch(fetch);
    const initialRef = runtime.startSession("gpt-test");
    let contextCheckpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-append-runtime",
        lineageId: "lineage-append-runtime",
        instructions: "instructions",
      }),
      [{ kind: "user_message", messageId: "initial-message", text: "initial" }],
    );
    const ref = { ...initialRef, contextCheckpoint };
    runtime.resumeSession(ref, "gpt-test");
    const callbackOrder: string[] = [];
    const result = await runtime.runTurn(
      ref,
      {
        input: [],
        model: "gpt-test",
        contextCheckpoint,
        providerExtensions: { reasoning: { effort: "medium" } },
      },
      {
        onAccepted: () => {},
        onEvent: () => {},
        onRef: (_nextRef, context) => {
          const entries: ProtocolContextEntryV1[] = [];
          for (const event of context?.events ?? []) {
            if (event.type === "tool_call") {
              entries.push({
                kind: "tool_call",
                callId: event.callId,
                name: event.name,
                arguments: event.arguments,
              });
            }
          }
          entries.push(
            ...(context?.toolResults ?? []).map((toolResult) => ({
              kind: "tool_output_accepted" as const,
              callId: toolResult.callId,
            })),
          );
          if (entries.length > 0) {
            contextCheckpoint = appendProtocolContextEntries(
              contextCheckpoint,
              entries,
            );
          }
        },
        onToolResultsPrepared: (results) => {
          callbackOrder.push("tool-results-persisted");
          contextCheckpoint = appendProtocolContextEntries(
            contextCheckpoint,
            results.map((toolResult) => ({
              kind: "tool_output" as const,
              callId: toolResult.callId,
              ...(toolResult.name === undefined
                ? {}
                : { name: toolResult.name }),
              output: String(toolResult.output),
            })),
          );
        },
        getContinuationAppendInput: () => {
          callbackOrder.push("append-collected");
          return ["append A", "append B"];
        },
        prepareToolContinuation: ({ ref: continuationRef, appendInput }) => {
          callbackOrder.push("continuation-prepared");
          expect(appendInput).toEqual(["append A", "append B"]);
          return continuationMode === "replay"
            ? { ...continuationRef, contextCheckpoint }
            : undefined;
        },
        shouldSteer: () => false,
        getSteerInput: vi.fn(),
        onTool: async (call) => ({
          callId: call.callId,
          output: "durably prepared tool result",
          name: call.name,
        }),
      },
    );

    expect(callbackOrder).toEqual([
      "tool-results-persisted",
      "append-collected",
      "continuation-prepared",
    ]);
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ outcome: "accepted" });
    expect(fetch).toHaveBeenCalledTimes(2);
    const continuationBody = JSON.parse(
      String(fetch.mock.calls[1]?.[1]?.body),
    ) as {
      input: Array<{
        content?: string;
        output?: string;
        role?: string;
        type?: string;
      }>;
      previous_response_id?: string;
      reasoning?: { effort?: string };
    };
    expect(
      continuationBody.input.filter(
        (item) => item.output === "durably prepared tool result",
      ),
    ).toHaveLength(1);
    expect(
      continuationBody.input.filter(
        (item) => item.role === "user" && item.content === "append A",
      ),
    ).toHaveLength(1);
    expect(
      continuationBody.input.filter(
        (item) => item.role === "user" && item.content === "append B",
      ),
    ).toHaveLength(1);
    expect(continuationBody.previous_response_id).toBe(
      continuationMode === "hot" ? "response-before-append" : undefined,
    );
    expect(continuationBody.reasoning).toEqual({ effort: "medium" });
    if (continuationMode === "hot") {
      expect(continuationBody.input).not.toContainEqual({
        role: "user",
        content: "initial",
      });
    }
    expect(result.outcome).toBe("accepted");
    expect(result.steered).toBeUndefined();
  },
);

async function invokeTurn(
  runtime: CoordinatorProtocolRuntime,
  input = "hello",
) {
  const ref = runtime.startSession("gpt-test");
  let acceptedCount = 0;
  const events: string[] = [];
  const result = await runtime.runTurn(
    ref,
    { input, model: "gpt-test" },
    {
      onAccepted: () => {
        acceptedCount += 1;
      },
      onEvent: (event) => {
        events.push(event.type);
      },
      onRef: () => {},
      onTool: async (call) => ({ callId: call.callId, output: "ok" }),
    },
  );
  return { result, acceptedCount, events };
}

test("Protocol runtime resumes callIds, persists opaque ref, and projects cached usage", async () => {
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        frame("response.output_item.added", {
          item: {
            id: "item-tool",
            type: "function_call",
            call_id: "provider-call-original",
            name: "exec_command",
            arguments: '{"cmd":"pwd"}',
          },
        }),
        frame("response.completed", {
          response: {
            id: "provider-response-1",
            status: "requires_action",
          },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        frame("response.output_text.delta", { delta: "done" }),
        frame("response.completed", {
          response: {
            id: "provider-response-2",
            status: "completed",
            usage: {
              input_tokens: 20,
              output_tokens: 4,
              total_tokens: 24,
              input_tokens_details: { cached_tokens: 11 },
            },
          },
        }),
      ]),
    );
  const factory = (
    options: Parameters<typeof createOpenAIResponsesProtocol>[0],
  ) => createOpenAIResponsesProtocol({ ...options, fetch });
  const runtime = new CoordinatorProtocolRuntime({
    env: {
      OPENAI_API_KEY: "test-key",
      OPENAI_BASE_URL: "https://mock.test/v1",
    },
    factory,
  });
  const ref = runtime.startSession("gpt-test");
  const events: string[] = [];
  const calls: string[] = [];
  let accepted = false;
  const updatedRefs: string[] = [];

  await runtime.runTurn(
    ref,
    {
      input: "run a command",
      model: "gpt-test",
      tools: [{ type: "function" }],
    },
    {
      onAccepted: () => {
        accepted = true;
      },
      onEvent: (event) => {
        events.push(event.type);
      },
      onRef: (next) => {
        updatedRefs.push(next.continuationId ?? "");
      },
      onTool: async (call) => {
        calls.push(call.callId);
        return { callId: "ignored-by-runtime", output: "ok", name: call.name };
      },
    },
  );

  const continuationBody = JSON.parse(
    String(fetch.mock.calls[1]?.[1]?.body),
  ) as { input: Array<{ call_id?: string }> };
  expect(accepted).toBe(true);
  expect(calls).toEqual(["provider-call-original"]);
  expect(continuationBody.input[0]?.call_id).toBe("provider-call-original");
  expect(updatedRefs).toEqual(["provider-response-1", "provider-response-2"]);
  expect(events).toContain("text");
  expect(events).toContain("usage");
  expect(ref.runtimeId).not.toContain("provider-response");
});

test("Protocol runtime keeps each session cache key across turns and recovery", async () => {
  const completed = (id: string) =>
    sse([
      frame("response.output_text.delta", { delta: "done" }),
      frame("response.completed", {
        response: { id, status: "completed" },
      }),
    ]);
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        frame("response.output_item.added", {
          item: {
            id: "item-tool-cache",
            type: "function_call",
            call_id: "provider-call-cache",
            name: "exec_command",
            arguments: '{"cmd":"pwd"}',
          },
        }),
        frame("response.completed", {
          response: { id: "response-cache-1", status: "requires_action" },
        }),
      ]),
    )
    .mockResolvedValueOnce(completed("response-cache-2"))
    .mockResolvedValueOnce(completed("response-cache-3"))
    .mockResolvedValueOnce(completed("response-cache-4"))
    .mockResolvedValueOnce(completed("response-cache-other"));
  const runtime = runtimeWithFetch(fetch);
  const startRef = runtime.startSession("gpt-test");
  let latestRef = startRef;
  const callbacks = () => ({
    onAccepted: () => {},
    onEvent: () => {},
    onRef: (ref: ProtocolSessionRefV1) => {
      latestRef = ref;
    },
    onTool: async (call: { callId: string; name: string }) => ({
      callId: call.callId,
      output: "ok",
      name: call.name,
    }),
  });

  await runtime.runTurn(
    startRef,
    {
      input: "run a command",
      model: "gpt-test",
      tools: [{ type: "function" }],
    },
    callbacks(),
  );
  await runtime.runTurn(
    latestRef,
    { input: "next turn", model: "gpt-test" },
    callbacks(),
  );
  const serializedRef = JSON.parse(
    JSON.stringify(latestRef),
  ) as ProtocolSessionRefV1;
  expect(typeof serializedRef.cache?.key === "string").toBe(true);

  const resumedRuntime = runtimeWithFetch(fetch);
  resumedRuntime.resumeSession(serializedRef, "gpt-test");
  await resumedRuntime.runTurn(
    serializedRef,
    { input: "after recovery", model: "gpt-test" },
    callbacks(),
  );

  const otherSession = resumedRuntime.startSession("gpt-test");
  await resumedRuntime.runTurn(
    otherSession,
    { input: "different session", model: "gpt-test" },
    callbacks(),
  );

  const keys = fetch.mock.calls.map(([, init]) => {
    const body = JSON.parse(String(init?.body)) as {
      prompt_cache_key?: unknown;
    };
    return body.prompt_cache_key;
  });
  expect(keys).toHaveLength(5);
  expect(keys.every((key) => typeof key === "string" && key.length > 0)).toBe(
    true,
  );
  expect(keys.slice(0, 4).every((key) => key === keys[0])).toBe(true);
  expect(typeof keys[4] === "string" && keys[4] !== keys[0]).toBe(true);
});

test("missing Protocol API key is a clear configuration error", () => {
  const runtime = new CoordinatorProtocolRuntime({ env: {} });
  expect(() => runtime.startSession("gpt-test")).toThrow(
    ProtocolConfigurationError,
  );
  expect(() => runtime.startSession("gpt-test")).toThrow("OPENAI_API_KEY");
});

test("resolves an explicit env-key reference without persisting the secret", () => {
  const runtime = new CoordinatorProtocolRuntime({
    env: {
      OPENAI_API_KEY: "env:OWNERFLOW_TEST_KEY",
      OWNERFLOW_TEST_KEY: "secret",
    },
    factory: vi.fn(() => ({
      startSession: () => ({
        getRef: () => ({
          version: 1 as const,
          runtimeId: "runtime",
          sessionId: "session",
          provider: "test",
        }),
      }),
    })) as never,
  });
  expect(() => runtime.startSession("gpt-test")).not.toThrow();
});

test.each([
  [400, "rejected"],
  [500, "uncertain"],
] as const)(
  "HTTP %s preserves %s without accepting from error events",
  async (status, outcome) => {
    const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
      json(
        {
          error: {
            message: "safe provider rejection",
            code: "bad_request",
          },
        },
        status,
      ),
    );
    const { result, acceptedCount, events } = await invokeTurn(
      runtimeWithFetch(fetch),
    );
    expect(result.outcome).toBe(outcome);
    expect(result.error?.status).toBe(status);
    expect(acceptedCount).toBe(0);
    expect(events).toContain("error");
    expect(events).toContain("turn_terminal");
  },
);

test("pre-response network errors remain uncertain and do not accept from events", async () => {
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockRejectedValue(new Error("socket reset before headers"));
  const { result, acceptedCount, events } = await invokeTurn(
    runtimeWithFetch(fetch),
  );
  expect(result.outcome).toBe("uncertain");
  expect(result.error?.message).toContain("socket reset");
  expect(acceptedCount).toBe(0);
  expect(events).toContain("error");
  expect(events).toContain("turn_terminal");
});

test("runtime steer interrupts an active response without converting it to a terminal failure", async () => {
  let rejectFetch!: (error: Error) => void;
  const fetch = vi.fn<ProtocolFetch>().mockImplementation(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        rejectFetch = reject;
        (init?.signal as AbortSignal | undefined)?.addEventListener(
          "abort",
          () => reject(new Error("Protocol request interrupted locally")),
        );
      }),
  );
  const runtime = runtimeWithFetch(fetch);
  const ref = runtime.startSession("gpt-test");
  const run = runtime.runTurn(
    ref,
    { input: "initial", model: "gpt-test" },
    {
      onAccepted: () => {},
      onEvent: () => {},
      onRef: () => {},
      onTool: async (call) => ({ callId: call.callId, output: "unused" }),
    },
  );
  await vi.waitFor(() => expect(runtime.hasActiveRun(ref)).toBe(true));
  expect(runtime.requestSteer(ref)).toBe(true);
  const result = await run;

  expect(result.steered).toBe(true);
  expect(result.outcome).toBe("uncertain");
  expect(runtime.hasActiveRun(ref)).toBe(false);
  rejectFetch(new Error("late old stream"));
});

test.each([400, 500])(
  "runtime preserves HTTP %s rejection/uncertainty when Steer races the response",
  async (status) => {
    let resolveResponse!: (response: Response) => void;
    const fetch = vi.fn<ProtocolFetch>(
      () => new Promise<Response>((resolve) => (resolveResponse = resolve)),
    );
    const runtime = runtimeWithFetch(fetch);
    const ref = runtime.startSession("gpt-test");
    const run = runtime.runTurn(
      ref,
      { input: "initial", model: "gpt-test" },
      {
        onAccepted: () => {},
        onEvent: () => {},
        onRef: () => {},
        onTool: async (call) => ({ callId: call.callId, output: "unused" }),
      },
    );
    await vi.waitFor(() => expect(runtime.hasActiveRun(ref)).toBe(true));
    expect(runtime.requestSteer(ref)).toBe(true);
    resolveResponse(json({ error: { message: "provider rejection" } }, status));
    const result = await run;

    expect(result.steered).toBeUndefined();
    expect(result.outcome).toBe(status === 400 ? "rejected" : "uncertain");
    expect(result.error?.status).toBe(status);
  },
);

test("2xx SSE failure stays accepted and reports a failed terminal", async () => {
  const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    sse([
      frame("response.created", {
        response: { id: "response-accepted", status: "in_progress" },
      }),
      frame("response.output_text.delta", { delta: "partial" }),
    ]),
  );
  const { result, acceptedCount, events } = await invokeTurn(
    runtimeWithFetch(fetch),
  );
  expect(result.outcome).toBe("accepted");
  expect(acceptedCount).toBe(1);
  expect(events).toContain("text");
  expect(events).toContain("error");
  expect(events).toContain("turn_terminal");
  expect(result.error?.type).toBe("stream_ended");
});

test("provider errors redact API key and bearer tokens from events/results", async () => {
  const apiKey = "sk-secret-provider-key-123456";
  const bearer = "bearer private-token-value";
  const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    json(
      {
        error: {
          message: `rejected ${apiKey}; Authorization: ${bearer}`,
          code: "invalid_api_key",
        },
      },
      401,
    ),
  );
  const { result, acceptedCount } = await invokeTurn(
    runtimeWithFetch(fetch, apiKey),
  );
  const serialized = JSON.stringify(result);
  expect(result.outcome).toBe("rejected");
  expect(acceptedCount).toBe(0);
  expect(serialized).not.toContain(apiKey);
  expect(serialized).not.toContain("private-token-value");
  expect(serialized).toContain("rejected");
  expect(result.error?.code).toBe("invalid_api_key");
  expect(result.error?.status).toBe(401);
  expect(result.error?.raw).toBeUndefined();
});

test("Protocol runtime carries full instructions through tool continuation, next turn, and resume", async () => {
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        frame("response.output_item.added", {
          item: {
            id: "instruction-tool-item",
            type: "function_call",
            call_id: "instruction-tool-call",
            name: "exec_command",
            arguments: '{"cmd":"true"}',
          },
        }),
        frame("response.completed", {
          response: {
            id: "instructions-first-response",
            status: "requires_action",
          },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        frame("response.completed", {
          response: {
            id: "instructions-continuation-response",
            status: "completed",
          },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        frame("response.completed", {
          response: { id: "instructions-next-response", status: "completed" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        frame("response.completed", {
          response: {
            id: "instructions-resumed-response",
            status: "completed",
          },
        }),
      ]),
    );
  const runtime = runtimeWithFetch(fetch);
  const instructions =
    "Complete stable system instructions from the role renderer.";
  let latestRef = runtime.startSession("gpt-test");
  const run = async (input: string) => {
    const result = await runtime.runTurn(
      latestRef,
      { input, model: "gpt-test", instructions },
      {
        onAccepted: () => {},
        onEvent: () => {},
        onRef: (ref) => {
          latestRef = ref;
        },
        onTool: async (call) => ({
          callId: call.callId,
          output: "tool output",
          name: call.name,
        }),
      },
    );
    latestRef = result.ref;
  };

  await run("first request");
  await run("next request");
  const serializedRef = JSON.parse(
    JSON.stringify(latestRef),
  ) as ProtocolSessionRefV1;
  runtime.resumeSession(serializedRef, "gpt-test");
  latestRef = serializedRef;
  await run("request after resume");

  const requestBodies = fetch.mock.calls.map(
    (call) => JSON.parse(String(call[1]?.body)) as Record<string, unknown>,
  );
  expect(requestBodies).toHaveLength(4);
  expect(requestBodies.map((body) => body.instructions)).toEqual([
    instructions,
    instructions,
    instructions,
    instructions,
  ]);
});
