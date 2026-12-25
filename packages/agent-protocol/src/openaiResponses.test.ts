import { describe, expect, test, vi } from "vitest";

import {
  appendProtocolContextEntries,
  createOpenAIResponsesProtocol,
  createProtocolContextCheckpoint,
  type ProtocolFetch,
} from "./index";

function sseResponse(frames: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(frames.join("")));
      controller.close();
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    headers: { "content-type": "application/json" },
  });
}

function sseFrame(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
}

function completedResponse(
  id: string,
  extra: Record<string, unknown> = {},
): Response {
  return sseResponse([
    sseFrame("response.completed", {
      response: { id, status: "completed", ...extra },
    }),
    "data: [DONE]\n\n",
  ]);
}

function requestBody(
  fetchMock: ReturnType<typeof vi.fn>,
  index = 0,
): Record<string, unknown> {
  const init = fetchMock.mock.calls[index]?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

describe("OpenAI Responses protocol adapter", () => {
  test("normalizes text/reasoning/tool order, usage cache hits and unknown response fields", async () => {
    const fetchMock = vi.fn<ProtocolFetch>().mockResolvedValue(
      sseResponse([
        sseFrame("response.created", {
          response: {
            id: "resp-1",
            status: "in_progress",
            provider_extension: { keep: true },
          },
        }),
        sseFrame("response.output_text.delta", {
          delta: "hello",
          sequence_number: 2,
        }),
        sseFrame("response.reasoning_summary_text.delta", {
          delta: "thinking",
        }),
        sseFrame("response.output_item.added", {
          item: {
            id: "item-1",
            type: "function_call",
            call_id: "call-1",
            name: "lookup",
            arguments: "",
          },
        }),
        sseFrame("response.function_call_arguments.delta", {
          item_id: "item-1",
          delta: '{"q":',
        }),
        sseFrame("response.function_call_arguments.done", {
          item_id: "item-1",
          arguments: '{"q":"x"}',
        }),
        sseFrame("response.completed", {
          response: {
            id: "resp-1",
            status: "completed",
            usage: {
              input_tokens: 10,
              input_tokens_details: { cached_tokens: 4 },
              output_tokens: 5,
              total_tokens: 15,
            },
            provider_extension: { keep: true },
          },
        }),
        "data: [DONE]\n\n",
      ]),
    );
    const protocol = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      baseUrl: "https://provider.test/v1",
      fetch: fetchMock,
      idFactory: (prefix) => `${prefix}-fixed`,
    });
    const session = protocol.startSession({ runtimeId: "runtime-fixed" });
    const result = await session.runTurn({ input: "hello", model: "model-x" });

    expect(result.outcome).toBe("accepted");
    expect(result.responseId).toBe("resp-1");
    expect(result.session.continuationId).toBe("resp-1");
    expect(result.rawResponse).toMatchObject({
      provider_extension: { keep: true },
    });
    expect(
      result.events
        .filter((event) => event.type !== "provider_event")
        .map((event) => event.type),
    ).toEqual(["text", "reasoning", "tool_call", "usage", "turn_terminal"]);
    const tool = result.events.find((event) => event.type === "tool_call");
    expect(tool).toMatchObject({
      callId: "call-1",
      name: "lookup",
      arguments: '{"q":"x"}',
    });
    const usage = result.events.find((event) => event.type === "usage");
    expect(
      usage?.type === "usage" ? usage.usage.cachedInputTokens : undefined,
    ).toBe(4);
    expect(result.events.some((event) => event.type === "provider_event")).toBe(
      true,
    );
  });

  test("normalizes required-action tool call payloads", async () => {
    const fetchMock = vi.fn<ProtocolFetch>().mockResolvedValue(
      sseResponse([
        sseFrame("response.completed", {
          response: {
            id: "resp-action",
            status: "requires_action",
            required_action: {
              type: "submit_tool_outputs",
              submit_tool_outputs: {
                tool_calls: [
                  {
                    id: "call-required",
                    type: "function",
                    function: { name: "lookup", arguments: '{"id":1}' },
                  },
                ],
              },
            },
          },
        }),
      ]),
    );
    const session = createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: fetchMock,
    }).startSession({ runtimeId: "r" });
    const result = await session.runTurn({ input: "x" });
    expect(requestBody(fetchMock).input).toBe("x");
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        callId: "call-required",
        name: "lookup",
        arguments: '{"id":1}',
      }),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "turn_terminal",
        status: "requires_action",
      }),
    );
  });

  test("[DONE] without provider terminal emits a missing-terminal failure", async () => {
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(sseResponse(["data: [DONE]\n\n"]));
    const result = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: fetchMock,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(
      result.events.some(
        (event) =>
          event.type === "error" &&
          event.error.message.includes("without a provider terminal"),
      ),
    ).toBe(true);
    expect(result.events).toContainEqual(
      expect.objectContaining({ type: "turn_terminal", status: "failed" }),
    );
    expect(
      result.events.some(
        (event) =>
          event.type === "turn_terminal" && event.status === "completed",
      ),
    ).toBe(false);
  });

  test("preserves provider errors and fails when [DONE] follows an error", async () => {
    const fetchMock = vi.fn<ProtocolFetch>().mockResolvedValue(
      sseResponse([
        sseFrame("error", {
          error: { message: "provider stream error", code: "provider_error" },
        }),
        "data: [DONE]\n\n",
      ]),
    );
    const result = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: fetchMock,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(
      result.events.some(
        (event) =>
          event.type === "error" &&
          event.error.message === "provider stream error",
      ),
    ).toBe(true);
    expect(
      result.events.some(
        (event) =>
          event.type === "error" &&
          event.error.message.includes("without a provider terminal"),
      ),
    ).toBe(true);
    expect(result.events).toContainEqual(
      expect.objectContaining({ type: "turn_terminal", status: "failed" }),
    );
    expect(
      result.events.some(
        (event) =>
          event.type === "turn_terminal" && event.status === "completed",
      ),
    ).toBe(false);
  });

  test("normalizes JSON reasoning and function/custom output items", async () => {
    const fetchMock = vi.fn<ProtocolFetch>().mockResolvedValue(
      jsonResponse({
        id: "resp-json-items",
        status: "completed",
        output: [
          {
            id: "reasoning-1",
            type: "reasoning",
            summary: [{ type: "summary_text", text: "brief reasoning" }],
            encrypted_content: "opaque-reasoning",
          },
          {
            id: "call-item-1",
            type: "function_call",
            call_id: "call-json-item",
            name: "lookup",
            arguments: '{"x":1}',
          },
          {
            id: "custom-item-1",
            type: "custom_tool_call",
            call_id: "custom-json-item",
            name: "special",
            input: "custom input",
          },
        ],
      }),
    );
    const result = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: fetchMock,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "reasoning",
        delta: "brief reasoning",
        encryptedContent: "opaque-reasoning",
      }),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        callId: "call-json-item",
        name: "lookup",
        arguments: '{"x":1}',
      }),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        callId: "custom-json-item",
        name: "special",
        arguments: "custom input",
        toolType: "custom_tool_call",
      }),
    );
  });

  test("normalizes JSON Responses output text", async () => {
    const fetchMock = vi.fn<ProtocolFetch>().mockResolvedValue(
      jsonResponse({
        id: "resp-json-text",
        object: "response",
        status: "completed",
        output: [
          {
            id: "msg-json",
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "JSON answer" }],
          },
        ],
        usage: { input_tokens: 8, output_tokens: 3, total_tokens: 11 },
      }),
    );
    const result = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: fetchMock,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(result.outcome).toBe("accepted");
    expect(result.responseId).toBe("resp-json-text");
    expect(result.rawResponse).toMatchObject({
      id: "resp-json-text",
      output: expect.any(Array),
    });
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "text",
        delta: "JSON answer",
        text: "JSON answer",
      }),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({ type: "turn_terminal", status: "completed" }),
    );
  });

  test("normalizes JSON required_action and tool calls", async () => {
    const fetchMock = vi.fn<ProtocolFetch>().mockResolvedValue(
      jsonResponse({
        response: {
          id: "resp-json-tool",
          object: "response",
          status: "requires_action",
          required_action: {
            type: "submit_tool_outputs",
            submit_tool_outputs: {
              tool_calls: [
                {
                  id: "call-json",
                  type: "function",
                  function: { name: "lookup", arguments: '{"key":"value"}' },
                },
              ],
            },
          },
          usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
        },
      }),
    );
    const result = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: fetchMock,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(result.outcome).toBe("accepted");
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        callId: "call-json",
        name: "lookup",
        arguments: '{"key":"value"}',
      }),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "turn_terminal",
        status: "requires_action",
      }),
    );
  });

  test("JSON without a terminal status is accepted with a missing-terminal error", async () => {
    const fetchMock = vi.fn<ProtocolFetch>().mockResolvedValue(
      jsonResponse({
        id: "resp-json-open",
        status: "in_progress",
        output: [],
      }),
    );
    const result = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: fetchMock,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(result.outcome).toBe("accepted");
    expect(result.error?.message).toContain(
      "without a provider terminal status",
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({ type: "turn_terminal", status: "failed" }),
    );
    expect(
      result.events.some(
        (event) =>
          event.type === "turn_terminal" && event.status === "completed",
      ),
    ).toBe(false);
  });

  test("session.ref is a defensive copy", () => {
    const session = createOpenAIResponsesProtocol({ apiKey: "k" }).startSession(
      {
        runtimeId: "r",
      },
    );
    const exposed = session.ref;
    exposed.responseId = "mutated";
    expect(session.getRef().responseId).toBeUndefined();
  });

  test("rejects overlapping requests locally and interrupts only the active fetch", async () => {
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn<ProtocolFetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = (init as RequestInit | undefined)
            ?.signal as AbortSignal;
          signals.push(signal);
          signal.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        }),
    );
    const session = createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: fetchMock,
    }).startSession({ runtimeId: "r" });
    const activeTurn = session.runTurn({ input: "first" });
    const overlapping = await session.continueToolResults({
      results: [{ callId: "call-1", output: "result" }],
    });
    expect(overlapping.outcome).toBe("rejected");
    expect(overlapping.error).toMatchObject({
      type: "session_busy",
      code: "session_busy",
    });
    expect(overlapping.events).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signals).toHaveLength(1);

    session.interrupt();
    const interrupted = await activeTurn;
    expect(signals[0]?.aborted).toBe(true);
    expect(interrupted.outcome).toBe("uncertain");
  });

  test("continues tool results with the opaque response id and original call id", async () => {
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValueOnce(completedResponse("resp-first"))
      .mockResolvedValueOnce(completedResponse("resp-second"));
    const protocol = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      baseUrl: "https://provider.test/v1/responses",
      fetch: fetchMock,
    });
    const session = protocol.startSession({
      runtimeId: "runtime-1",
      cache: { key: "prefix-v1", retention: "24h" },
    });
    await session.runTurn({ input: "start", model: "model-x" });
    const result = await session.continueToolResults({
      results: [{ callId: "call-7", output: { ok: true } }],
    });

    expect(result.outcome).toBe("accepted");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "https://provider.test/v1/responses",
    );
    expect(requestBody(fetchMock, 1)).toMatchObject({
      previous_response_id: "resp-first",
      prompt_cache_key: "prefix-v1",
      prompt_cache_retention: "24h",
      input: [
        {
          type: "function_call_output",
          call_id: "call-7",
          output: { ok: true },
        },
      ],
    });
  });

  test("checkpoint replay includes local history once and omits the old continuation", async () => {
    const checkpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-a",
        lineageId: "lineage-a",
        instructions: "full instructions",
        cache: { key: "stable-key", generation: "generation-1" },
      }),
      [
        { kind: "user_message", messageId: "u1", text: "first question" },
        {
          kind: "tool_call",
          responseId: "old-response",
          callId: "call-1",
          name: "exec_command",
          arguments: { cmd: "pwd" },
        },
        {
          kind: "tool_output",
          callId: "call-1",
          output: '{"stdout":"/workspace"}',
        },
        { kind: "tool_output_accepted", callId: "call-1" },
        {
          kind: "assistant_message",
          responseId: "old-response",
          text: "The workspace is ready.",
        },
      ],
      { responseId: "old-response", continuationId: "old-response" },
    );
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(completedResponse("new-response"));
    const protocol = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      fetch: fetchMock,
    });
    const session = protocol.resumeSession({
      version: 1,
      runtimeId: "runtime-a",
      sessionId: "session-a",
      provider: "openai-responses",
      responseId: "old-response",
      continuationId: "old-response",
      cache: { key: "stable-key" },
      contextCheckpoint: checkpoint,
    });
    const exposed = session.getRef();
    const first = exposed.contextCheckpoint?.entries[0];
    if (first?.kind === "user_message") first.text = "mutated outside";

    await session.runTurn({
      input: "second question",
      contextCheckpoint: checkpoint,
    });
    const request = requestBody(fetchMock, 0);

    expect(request).not.toHaveProperty("previous_response_id");
    expect(request).toMatchObject({
      prompt_cache_key: "stable-key",
      instructions: "full instructions",
      input: [
        { role: "user", content: "first question" },
        {
          type: "function_call",
          call_id: "call-1",
          name: "exec_command",
          arguments: '{"cmd":"pwd"}',
        },
        {
          type: "function_call_output",
          call_id: "call-1",
          output: '{"stdout":"/workspace"}',
        },
        { role: "assistant", content: "The workspace is ready." },
        { role: "user", content: "second question" },
      ],
    });
    const replayedItems = request.input as unknown[];
    expect(replayedItems.every((item) => typeof item !== "string")).toBe(true);
    expect(replayedItems).toHaveLength(5);
    expect(session.getRef().contextCheckpoint?.entries[0]).toMatchObject({
      kind: "user_message",
      text: "first question",
    });
  });

  test("without checkpoint, structured object and array inputs keep their shape and defensive clone", async () => {
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValueOnce(completedResponse("object-response"))
      .mockResolvedValueOnce(completedResponse("array-response"));
    const protocol = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      fetch: fetchMock,
    });
    const objectInput = { type: "input_text", text: "object payload" };
    const objectTurn = protocol
      .startSession({ runtimeId: "runtime-object-input" })
      .runTurn({ input: objectInput });
    objectInput.text = "mutated after dispatch";
    await objectTurn;

    const arrayInput = [
      { type: "input_text", text: "array payload" },
      { type: "input_image", image_url: "data:image/png;base64,AA==" },
    ];
    const arrayTurn = protocol
      .startSession({ runtimeId: "runtime-array-input" })
      .runTurn({ input: arrayInput });
    arrayInput[0]!.text = "mutated after dispatch";
    await arrayTurn;

    expect(requestBody(fetchMock, 0).input).toEqual({
      type: "input_text",
      text: "object payload",
    });
    expect(requestBody(fetchMock, 1).input).toEqual([
      { type: "input_text", text: "array payload" },
      { type: "input_image", image_url: "data:image/png;base64,AA==" },
    ]);
  });

  test("checkpoint replay refuses an unresolved old tool call without contacting the provider", async () => {
    const checkpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-pending",
        lineageId: "lineage-pending",
        instructions: "instructions",
      }),
      [
        { kind: "user_message", messageId: "u1", text: "run a tool" },
        {
          kind: "tool_call",
          responseId: "old-response",
          callId: "pending-call",
          name: "exec_command",
          arguments: { cmd: "do not rerun" },
        },
      ],
    );
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(completedResponse("should-not-run"));
    const session = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      fetch: fetchMock,
    }).resumeSession({
      version: 1,
      runtimeId: "runtime-pending",
      sessionId: "session-pending",
      provider: "openai-responses",
      continuationId: "old-response",
      contextCheckpoint: checkpoint,
    });

    expect(() =>
      session.runTurn({ input: "later input", contextCheckpoint: checkpoint }),
    ).toThrow("unresolved tool result");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("replays one explicitly prepared persisted tool batch after a prefix switch", async () => {
    const checkpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-pending-replay",
        lineageId: "lineage-pending-replay",
        instructions: "instructions",
        cache: { key: "new-prefix", generation: "generation-2" },
      }),
      [
        { kind: "user_message", messageId: "u1", text: "run a tool" },
        {
          kind: "tool_call",
          responseId: "old-response",
          callId: "pending-call",
          name: "exec_command",
          arguments: { cmd: "already ran" },
        },
        {
          kind: "tool_output",
          callId: "pending-call",
          name: "exec_command",
          output: "redacted output",
        },
      ],
    );
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(completedResponse("continued-response"));
    const session = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      fetch: fetchMock,
    }).resumeSession({
      version: 1,
      runtimeId: "runtime-pending-replay",
      sessionId: "session-pending-replay",
      provider: "openai-responses",
      responseId: "old-response",
      continuationId: "old-response",
      cache: { key: "new-prefix" },
      contextCheckpoint: checkpoint,
    });

    const result = await session.continueToolResults({
      results: [
        {
          callId: "pending-call",
          name: "exec_command",
          output: "redacted output",
        },
      ],
      contextCheckpoint: checkpoint,
    });

    expect(result.outcome).toBe("accepted");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = requestBody(fetchMock);
    expect(body).not.toHaveProperty("previous_response_id");
    const input = body.input as Array<Record<string, unknown>>;
    expect(
      input.filter((entry) => entry.type === "function_call"),
    ).toHaveLength(1);
    expect(
      input.filter((entry) => entry.type === "function_call_output"),
    ).toHaveLength(1);
    expect(input).toMatchObject([
      { role: "user", content: "run a tool" },
      {
        type: "function_call",
        call_id: "pending-call",
        name: "exec_command",
        arguments: '{"cmd":"already ran"}',
      },
      {
        type: "function_call_output",
        call_id: "pending-call",
        output: "redacted output",
      },
    ]);
  });

  test("prepared tool replay appends private steer input without accepted-marker fabrication", async () => {
    const checkpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-steer-prepared",
        lineageId: "lineage-steer-prepared",
        instructions: "instructions",
      }),
      [
        { kind: "user_message", messageId: "u1", text: "run tool" },
        {
          kind: "tool_call",
          callId: "pending-steer-call",
          name: "exec_command",
          arguments: { cmd: "already executed" },
        },
        {
          kind: "tool_output",
          callId: "pending-steer-call",
          name: "exec_command",
          output: "bounded output",
        },
      ],
    );
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(completedResponse("steer-prepared-response"));
    const session = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      fetch: fetchMock,
    }).resumeSession({
      version: 1,
      runtimeId: "runtime-steer-prepared",
      sessionId: "session-steer-prepared",
      provider: "openai-responses",
      contextCheckpoint: checkpoint,
    });

    await session.continueToolResults({
      results: [
        {
          callId: "pending-steer-call",
          name: "exec_command",
          output: "bounded output",
        },
      ],
      contextCheckpoint: checkpoint,
      ...({
        steerInput: ["stop and explain"],
      } as Record<string, unknown>),
    } as never);

    const body = requestBody(fetchMock);
    expect(body.input).toEqual([
      { role: "user", content: "run tool" },
      {
        type: "function_call",
        call_id: "pending-steer-call",
        name: "exec_command",
        arguments: '{"cmd":"already executed"}',
      },
      {
        type: "function_call_output",
        call_id: "pending-steer-call",
        output: "bounded output",
      },
      { role: "user", content: "stop and explain" },
    ]);
    expect(JSON.stringify(body.input)).not.toContain("tool_output_accepted");
  });

  test("rejects a prepared continuation that differs from the persisted batch without fetch", () => {
    const checkpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "context-pending-mismatch",
        lineageId: "lineage-pending-mismatch",
        instructions: "instructions",
      }),
      [
        {
          kind: "tool_call",
          callId: "pending-call",
          name: "exec_command",
          arguments: { cmd: "already ran" },
        },
        {
          kind: "tool_output",
          callId: "pending-call",
          name: "exec_command",
          output: "persisted output",
        },
      ],
    );
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(completedResponse("should-not-run"));
    const session = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      fetch: fetchMock,
    }).startSession({ runtimeId: "runtime-pending-mismatch" });

    expect(() =>
      session.continueToolResults({
        results: [
          {
            callId: "different-call",
            name: "exec_command",
            output: "persisted output",
          },
        ],
        contextCheckpoint: checkpoint,
      }),
    ).toThrow("does not match its persisted call batch");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("checkpoint replay removes previous_response_id reintroduced by provider extensions", async () => {
    const checkpoint = createProtocolContextCheckpoint({
      contextId: "context-provider-extension",
      lineageId: "lineage-provider-extension",
      instructions: "instructions",
    });
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(completedResponse("replay-response"));
    const session = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      fetch: fetchMock,
    }).startSession({ runtimeId: "runtime-provider-extension" });

    await session.runTurn({
      input: "new input",
      contextCheckpoint: checkpoint,
      providerExtensions: {
        previous_response_id: "stale-provider-extension",
        provider_field: "retained",
      },
    });

    expect(requestBody(fetchMock)).not.toHaveProperty("previous_response_id");
    expect(requestBody(fetchMock)).toHaveProperty("provider_field", "retained");
  });

  test("checkpoint replay removes previous_response_id reintroduced by cache extensions", async () => {
    const checkpoint = createProtocolContextCheckpoint({
      contextId: "context-cache-extension",
      lineageId: "lineage-cache-extension",
      instructions: "instructions",
    });
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(completedResponse("replay-cache-response"));
    const session = createOpenAIResponsesProtocol({
      apiKey: "test-key",
      fetch: fetchMock,
    }).startSession({
      runtimeId: "runtime-cache-extension",
      cache: {
        key: "stable-cache",
        extensions: {
          previous_response_id: "stale-cache-extension",
          cache_field: "retained",
        },
      },
    });

    await session.runTurn({
      input: "new input",
      contextCheckpoint: checkpoint,
    });

    expect(requestBody(fetchMock)).not.toHaveProperty("previous_response_id");
    expect(requestBody(fetchMock)).toHaveProperty("cache_field", "retained");
  });

  test("distinguishes rejected, uncertain and accepted stream-disconnect outcomes", async () => {
    const rejected = vi.fn<ProtocolFetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ error: { message: "bad request", code: "invalid" } }),
        {
          status: 400,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const rejectedResult = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: rejected,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(rejectedResult.outcome).toBe("rejected");
    expect(rejectedResult.error?.code).toBe("invalid");

    const uncertain = vi.fn<ProtocolFetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "overloaded" } }), {
        status: 503,
      }),
    );
    const uncertainResult = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: uncertain,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(uncertainResult.outcome).toBe("uncertain");

    const disconnectBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            sseFrame("response.output_text.delta", { delta: "partial" }),
          ),
        );
        setTimeout(() => controller.error(new Error("connection dropped")), 0);
      },
    });
    const disconnected = vi.fn<ProtocolFetch>().mockResolvedValue(
      new Response(disconnectBody, {
        headers: { "content-type": "text/event-stream" },
      }),
    );
    const disconnectedResult = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: disconnected,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(disconnectedResult.outcome).toBe("accepted");
    expect(
      disconnectedResult.events.some((event) => event.type === "text"),
    ).toBe(true);
    expect(
      disconnectedResult.events.some(
        (event) => event.type === "error" && event.terminal,
      ),
    ).toBe(true);
    expect(
      disconnectedResult.events.some((event) => event.type === "turn_terminal"),
    ).toBe(true);
  });

  test("network failure is uncertain and interrupt only aborts the local request", async () => {
    let requestSignal: AbortSignal | undefined;
    const networkFailure = vi
      .fn<ProtocolFetch>()
      .mockImplementation(async (_url, init) => {
        requestSignal = (init as RequestInit | undefined)?.signal as
          AbortSignal | undefined;
        throw new Error("network down");
      });
    const failedResult = await createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: networkFailure,
    })
      .startSession({ runtimeId: "r" })
      .runTurn({ input: "x" });
    expect(failedResult.outcome).toBe("uncertain");
    expect(failedResult.error?.message).toBe("network down");

    let resolveFetch: (() => void) | undefined;
    const pending = vi.fn<ProtocolFetch>().mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          requestSignal = (init as RequestInit | undefined)?.signal as
            AbortSignal | undefined;
          resolveFetch = () => reject(new Error("aborted locally"));
          requestSignal?.addEventListener("abort", () => resolveFetch?.());
        }),
    );
    const session = createOpenAIResponsesProtocol({
      apiKey: "k",
      fetch: pending,
    }).startSession({ runtimeId: "r" });
    const turn = session.runTurn({ input: "x" });
    await Promise.resolve();
    session.interrupt();
    const interrupted = await turn;
    expect(requestSignal?.aborted).toBe(true);
    expect(interrupted.outcome).toBe("uncertain");
  });
});
