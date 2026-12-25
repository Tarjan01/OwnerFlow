import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Agent,
  Conversation,
  PersistedProjectV1,
  PersistedQueuedMessageV1,
  PersistedWorkerV1,
  PersistedStateV1,
  Project,
} from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";
import {
  appendProtocolContextEntries,
  createProtocolContextCheckpoint,
  estimateProtocolTextTokens,
  forkProtocolSessionRef,
  markProtocolContextCompleted,
  updateProtocolContextUsageBaseline,
  type ProtocolFetch,
} from "@ownerflow/agent-protocol";
import { AppServerRequestError } from "../app-server/client";
import { Coordinator } from "../coordinator";
import { renderMessageInput } from "../messaging/render";
import { renderOwnerDeveloperInstruction } from "../promptRegistry";
import { EXEC_COMMAND_TOOL } from "./execCommand";

let dataRoot = "";
afterEach(async () => {
  vi.unstubAllEnvs();
  if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
});

function responseFrame(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
}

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

function setupCoordinator(
  fetch: ProtocolFetch,
  persistedStateWriter: (state: PersistedStateV1) => Promise<void> = async () =>
    undefined,
  protocolEnv: NodeJS.ProcessEnv = {
    OPENAI_API_KEY: "test-provider-key",
    OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
      "gpt-test": {
        contextWindowTokens: 2_000_000,
        outputReserveTokens: 10_000,
      },
    }),
  },
) {
  const coordinator = new Coordinator({
    protocolEnv,
    protocolFetch: fetch,
    persistedStateWriter,
  });
  const internals = coordinator as unknown as {
    state: ReturnType<Coordinator["snapshot"]>;
    persistedState: PersistedStateV1;
    appServer: import("../coordinator").AppServerTransport | null;
    protocolRuntime: {
      startSession(
        model: string,
      ): import("@ownerflow/agent-protocol").ProtocolSessionRefV1;
      resumeSession(
        ref: import("@ownerflow/agent-protocol").ProtocolSessionRefV1,
        model: string,
      ): void;
    };
    protocolContextBudgetInput(input: {
      ref: import("@ownerflow/agent-protocol").ProtocolSessionRefV1;
      model: string;
      instructions: string;
      newInputText: string;
    }): { contextTokens: number; postSampleAdditionalTokens: number };
    runProtocolAgentTurn(input: {
      projectId: string;
      agent: Agent;
      body: string;
      clientUserMessageId: string;
      dispatchMode: "queue";
      sender?: import("@ownerflow/shared").PersistedMessageSenderV1;
      bodyAlreadyRendered?: boolean;
      queuedBatch?: {
        wireRequestId: string;
        members: readonly PersistedQueuedMessageV1[];
        persistPreparedAttempt(
          attempt: import("@ownerflow/shared").PersistedUserMessageAttemptV1,
        ): Promise<boolean>;
      };
    }): Promise<{ turnId: string; acceptedAt: string }>;
    getMessageDispatchReadiness(target: {
      kind: "agent";
      projectId: string;
      agentId: string;
    }): { ready: boolean; message?: string };
    getMessageDispatchRetryReadiness(
      target: { kind: "agent"; projectId: string; agentId: string },
      record: PersistedQueuedMessageV1,
    ): { ready: boolean; message?: string };
  };
  const ref = internals.protocolRuntime.startSession("gpt-test");
  const agent: Agent = {
    id: "owner-a",
    kind: "owner",
    name: "Owner A",
    prompt: "",
    model: "gpt-test",
    status: "Idle",
    origin: "live",
    conversationId: "owner-a-conversation",
    worktreePath: dataRoot,
    threadId: "ownerflow-thread-" + ref.runtimeId,
  };
  const conversation: Conversation = {
    id: agent.conversationId,
    kind: "owner",
    title: agent.name,
    origin: "live",
    agentId: agent.id,
    messages: [],
    timelineItems: [],
  };
  const project: Project = {
    id: "project-a",
    name: "Project A",
    repoPath: dataRoot,
    origin: "live",
    badge: "Live",
    selection: { kind: "conversation", conversationId: conversation.id },
    memory: [],
    expandedFolderIds: [],
    conversations: [conversation],
    agents: [agent],
    workers: [],
    ownerRequests: [],
    open: true,
  };
  const persistedProject: PersistedProjectV1 = {
    id: project.id,
    name: project.name,
    repoRoot: project.repoPath,
    gitCommonDir: join(project.repoPath, ".git"),
    importedAt: new Date().toISOString(),
    trust: "trusted",
    owners: [
      {
        id: agent.id,
        clientCreateOwnerId: "create-owner-a",
        name: agent.name,
        prompt: "",
        model: agent.model,
        effort: agent.effort,
        branch: "owner/a",
        worktreePath: dataRoot,
        threadId: agent.threadId!,
        runtimeKind: "protocol",
        protocolRef: ref,
      },
    ],
  };
  internals.persistedState = {
    version: 1,
    activeProjectId: project.id,
    projects: [persistedProject],
  };
  internals.state = {
    ...coordinator.snapshot(),
    projects: [project],
    activeProjectId: project.id,
  };
  return { coordinator, internals, agent, ref };
}

async function queuedInput(
  input: ReturnType<typeof setupCoordinator>,
): Promise<{
  input: Parameters<typeof input.internals.runProtocolAgentTurn>[0];
  attempts: import("@ownerflow/shared").PersistedUserMessageAttemptV1[];
  record: PersistedQueuedMessageV1;
}> {
  const record: PersistedQueuedMessageV1 = {
    version: 1,
    clientUserMessageId: "queued-client-message",
    targetKind: "agent",
    targetId: input.agent.id,
    projectId: "project-a",
    conversationId: input.agent.conversationId,
    threadId: input.agent.threadId,
    body: "queued request",
    dispatchMode: "queue",
    createdAt: new Date().toISOString(),
  };
  const attempts: import("@ownerflow/shared").PersistedUserMessageAttemptV1[] =
    [];
  input.internals.persistedState.queuedMessages = [record];
  return {
    input: {
      projectId: "project-a",
      agent: input.agent,
      body: renderMessageInput([record]),
      bodyAlreadyRendered: true,
      clientUserMessageId: record.clientUserMessageId,
      dispatchMode: "queue",
      queuedBatch: {
        wireRequestId: "wire-attempt",
        members: [record],
        persistPreparedAttempt: async (attempt) => {
          attempts.push(attempt);
          input.internals.persistedState.queuedMessages = [
            {
              ...record,
              latestAttemptId: attempt.wireRequestId,
              outcomeUnknown: true,
            },
          ];
          return true;
        },
      },
    },
    attempts,
    record,
  };
}

function requestBody(fetch: ProtocolFetch, index = 0): Record<string, unknown> {
  const init = vi.mocked(fetch).mock.calls[index]?.[1] as
    RequestInit | undefined;
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

function requestBodies(fetch: ProtocolFetch): Record<string, unknown>[] {
  return vi
    .mocked(fetch)
    .mock.calls.map(
      ([, init]) =>
        JSON.parse(String((init as RequestInit | undefined)?.body)) as Record<
          string,
          unknown
        >,
    );
}

function seedCompletedProtocolHistory(
  setup: ReturnType<typeof setupCoordinator>,
  usageTotalTokens: number,
  agent: Agent = setup.agent,
  instructions = agent.kind === "owner"
    ? renderOwnerDeveloperInstruction({
        ownerName: agent.name,
        resolvedProfilePrompt: agent.prompt,
      })
    : "Worker test instructions",
) {
  let checkpoint = appendProtocolContextEntries(
    createProtocolContextCheckpoint({
      contextId: "protocol-seeded-context",
      lineageId: "protocol-seeded-lineage",
      instructions,
      cache: { key: "old-prefix", generation: "old-generation" },
    }),
    [
      { kind: "user_message", messageId: "history-u1", text: "older question" },
      { kind: "assistant_message", text: "older answer" },
      {
        kind: "user_message",
        messageId: "history-u2",
        text: "second question",
      },
      { kind: "assistant_message", text: "second answer" },
      { kind: "user_message", messageId: "history-u3", text: "third question" },
      { kind: "assistant_message", text: "third answer" },
      {
        kind: "user_message",
        messageId: "history-u4",
        text: "fourth question",
      },
      { kind: "assistant_message", text: "fourth answer" },
    ],
  );
  checkpoint = markProtocolContextCompleted(
    checkpoint,
    checkpoint.entries.length,
  );
  checkpoint = updateProtocolContextUsageBaseline(checkpoint, {
    totalTokens: usageTotalTokens,
    coveredThroughCursor: checkpoint.entries.length,
    model: agent.model!,
    cacheGeneration: "old-generation",
  });
  agent.modelAutoCompactTokenLimit = 100;
  const ref = {
    ...setup.ref,
    responseId: "old-response-id",
    continuationId: "old-response-id",
    cache: { key: "old-prefix" },
    contextCheckpoint: checkpoint,
  };
  if (agent.kind === "owner") {
    setup.internals.persistedState.projects[0]!.owners[0]!.protocolRef = ref;
  } else {
    const worker = setup.internals.persistedState.projects[0]!.workers?.find(
      (entry) => entry.id === agent.id,
    );
    if (!worker) throw new Error("Missing persisted Protocol Worker");
    worker.protocolRef = ref;
  }
  setup.internals.protocolRuntime.resumeSession(ref, "gpt-test");
  return { checkpoint, ref, instructions };
}

function setupProtocolWorker(
  setup: ReturnType<typeof setupCoordinator>,
  developerInstructions: string,
): Agent {
  const worker: Agent = {
    ...setup.agent,
    kind: "worker",
    name: "Worker A",
    parentOwnerId: "owner-parent",
    prompt: "Selected Worker profile",
    task: "Protocol instruction fixture",
  };
  const parentOwner: Agent = {
    ...setup.agent,
    id: "owner-parent",
    name: "Parent Owner",
    kind: "owner",
    prompt: "",
  };
  const project = setup.internals.state.projects[0]!;
  project.agents = [worker, parentOwner];
  project.workers = [];
  const persistedProject = setup.internals.persistedState.projects[0]!;
  persistedProject.owners = [];
  const persistedWorker: PersistedWorkerV1 = {
    id: worker.id,
    clientCreateWorkerId: "create-worker-a",
    ownerId: "owner-parent",
    name: worker.name,
    task: worker.task!,
    prompt: worker.prompt,
    presetId: "worker-profile-a",
    model: worker.model!,
    threadId: worker.threadId!,
    runtimeKind: "protocol",
    protocolRef: setup.ref,
    workspaceAccess: "workspace-write",
    createdAt: new Date().toISOString(),
    developerContext: {
      developerInstructions,
      provenance: "thread-start",
    },
  };
  persistedProject.workers = [persistedWorker];
  project.workers = [{ ...persistedWorker, status: "Idle" }];
  return worker;
}

test.each([
  ["owner", "high"],
  ["worker", "low"],
] as const)(
  "Coordinator preserves selected %s effort through first request and tool continuation",
  async (kind, effort) => {
    dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-effort-tool-"));
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const fetch = vi
      .fn<ProtocolFetch>()
      .mockResolvedValueOnce(
        sse([
          responseFrame("response.output_item.added", {
            item: {
              id: "effort-tool-item",
              type: "function_call",
              call_id: "effort-tool-call",
              name: "mock_tool",
              arguments: "{}",
            },
          }),
          responseFrame("response.function_call_arguments.done", {
            item_id: "effort-tool-item",
            arguments: "{}",
          }),
          responseFrame("response.completed", {
            response: { id: "effort-tool-first", status: "requires_action" },
          }),
        ]),
      )
      .mockResolvedValueOnce(
        sse([
          responseFrame("response.output_text.delta", { delta: "continued" }),
          responseFrame("response.completed", {
            response: { id: "effort-tool-next", status: "completed" },
          }),
        ]),
      );
    const setup = setupCoordinator(fetch);
    const agent =
      kind === "worker"
        ? setupProtocolWorker(setup, "Worker selected effort")
        : setup.agent;
    agent.effort = effort;
    if (kind === "worker") {
      const worker = setup.internals.persistedState.projects[0]?.workers?.[0];
      if (worker) worker.effort = effort;
    } else {
      const owner = setup.internals.persistedState.projects[0]?.owners[0];
      if (owner) owner.effort = effort;
    }

    await setup.internals.runProtocolAgentTurn({
      projectId: "project-a",
      agent,
      body: "start tool turn",
      clientUserMessageId: "effort-tool-input",
      dispatchMode: "queue",
    });

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    for (const body of requestBodies(fetch)) {
      expect(body).toMatchObject({
        model: "gpt-test",
        reasoning: { effort },
      });
    }
    const continuation = requestBody(fetch, 1);
    expect(continuation.input).toEqual([
      expect.objectContaining({
        type: "function_call_output",
        call_id: "effort-tool-call",
      }),
    ]);
    await setup.coordinator.shutdown();
  },
);

test("Coordinator omits Responses reasoning extension when a legacy Protocol Owner has no selected effort", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-effort-legacy-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    sse([
      responseFrame("response.completed", {
        response: { id: "legacy-effort-response", status: "completed" },
      }),
    ]),
  );
  const setup = setupCoordinator(fetch);
  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: setup.agent,
    body: "legacy owner turn",
    clientUserMessageId: "legacy-effort-input",
    dispatchMode: "queue",
  });
  expect(requestBody(fetch)).toMatchObject({ model: "gpt-test" });
  expect(requestBody(fetch)).not.toHaveProperty("reasoning");
  await setup.coordinator.shutdown();
});

test.each([
  ["owner", "high"],
  ["worker", "low"],
] as const)(
  "Protocol %s Steer retains the selected effort in the retried provider request",
  async (kind, effort) => {
    dataRoot = await mkdtemp(
      join(tmpdir(), "ownerflow-protocol-effort-steer-"),
    );
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    let firstRequestAborted = false;
    let requestCount = 0;
    const fetch = vi
      .fn<ProtocolFetch>()
      .mockImplementation(async (_url, init) => {
        requestCount += 1;
        if (requestCount === 1) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    responseFrame("response.output_text.delta", {
                      delta: "partial response",
                    }),
                  ),
                );
                init?.signal?.addEventListener("abort", () => {
                  firstRequestAborted = true;
                  controller.error(
                    new Error("Protocol request interrupted locally"),
                  );
                });
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return sse([
          responseFrame("response.output_text.delta", {
            delta: "steered answer",
          }),
          responseFrame("response.completed", {
            response: { id: "effort-steer-final", status: "completed" },
          }),
        ]);
      });
    const setup = setupCoordinator(fetch);
    const agent =
      kind === "worker"
        ? setupProtocolWorker(setup, "Worker selected effort")
        : setup.agent;
    agent.effort = effort;
    if (kind === "worker") {
      const worker = setup.internals.persistedState.projects[0]?.workers?.[0];
      if (worker) worker.effort = effort;
    } else {
      const owner = setup.internals.persistedState.projects[0]?.owners[0];
      if (owner) owner.effort = effort;
    }

    const targetId = agent.id;
    const first = setup.coordinator.sendMessage(
      targetId,
      {
        clientUserMessageId: "effort-steer-first",
        body: "first request",
        dispatchMode: "queue",
      },
      { dispatchQueued: true },
    );
    await vi.waitFor(() => {
      const active = (
        setup.internals as unknown as {
          activeProtocolTurns: Map<string, unknown>;
        }
      ).activeProtocolTurns;
      expect(active.size).toBe(1);
    });
    const steered = setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: "effort-steer-second",
      body: "steer the first request",
      dispatchMode: "steer",
    });
    const [firstResponse, steerResponse] = await Promise.all([first, steered]);

    expect(firstRequestAborted).toBe(true);
    expect(steerResponse.turnId).toBe(firstResponse.turnId);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const body of requestBodies(fetch)) {
      expect(body).toMatchObject({
        model: "gpt-test",
        reasoning: { effort },
      });
    }
    await setup.coordinator.shutdown();
  },
);

test("Coordinator appends Protocol text deltas to one assistant timeline message", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-text-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    sse([
      responseFrame("response.created", {
        response: { id: "delta-response", status: "in_progress" },
      }),
      responseFrame("response.output_text.delta", { delta: "first " }),
      responseFrame("response.output_text.delta", { delta: "second " }),
      responseFrame("response.output_text.delta", { delta: "third." }),
      responseFrame("response.completed", {
        response: { id: "delta-response", status: "completed" },
      }),
    ]),
  );
  const setup = setupCoordinator(fetch);

  const result = await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: setup.agent,
    body: "question",
    clientUserMessageId: "delta-question",
    dispatchMode: "queue",
  });

  const conversation = setup.internals.state.projects[0]?.conversations[0];
  const assistantMessages = (conversation?.timelineItems ?? []).filter(
    (item) => item.kind === "message" && item.turnId === result.turnId,
  );
  expect(assistantMessages).toHaveLength(1);
  expect(assistantMessages[0]).toMatchObject({
    id: `protocol-message:${setup.agent.id}:${result.turnId}`,
    body: "first second third.",
  });
  expect(
    conversation?.messages.filter((item) => item.kind === "message"),
  ).toHaveLength(1);
  expect(conversation?.messages[0]).toMatchObject({
    body: "first second third.",
  });
});

test.each([
  [undefined, "user: direct request"],
  [{ kind: "owner", name: "Owner B" }, "Owner Owner B: direct request"],
  [{ kind: "worker", name: "Worker B" }, "Worker Worker B: direct request"],
] as const)(
  "Coordinator direct Protocol input renders one role prefix (%s)",
  async (sender, expectedInput) => {
    dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-prefix-"));
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
      sse([
        responseFrame("response.completed", {
          response: { id: "prefix-response", status: "completed" },
        }),
      ]),
    );
    const setup = setupCoordinator(fetch);
    await setup.internals.runProtocolAgentTurn({
      projectId: "project-a",
      agent: setup.agent,
      body: "direct request",
      clientUserMessageId: "direct-prefix",
      dispatchMode: "queue",
      ...(sender ? { sender } : {}),
    });

    expect(requestBody(fetch).input).toBe(expectedInput);
  },
);

test("Protocol automatic compaction sends an isolated summary then replays the retained three turns", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-auto-compact-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_text.delta", {
          delta: "Earlier history summary.",
        }),
        responseFrame("response.completed", {
          response: { id: "summary-response", status: "completed" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_text.delta", { delta: "New answer." }),
        responseFrame("response.completed", {
          response: {
            id: "main-response-after-compaction",
            status: "completed",
            usage: { input_tokens: 90, output_tokens: 4, total_tokens: 94 },
          },
        }),
      ]),
    );
  const setup = setupCoordinator(fetch);
  const original = seedCompletedProtocolHistory(setup, 4_998);
  setup.agent.modelAutoCompactTokenLimit = 5_000;

  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: setup.agent,
    body: "x",
    clientUserMessageId: "after-compaction-input",
    dispatchMode: "queue",
  });

  await vi.waitFor(() => {
    const checkpoint =
      setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef
        ?.contextCheckpoint;
    expect(
      checkpoint?.entries.some((entry) => entry.kind === "compaction_summary"),
    ).toBe(true);
  });
  const bodies = requestBodies(fetch);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(bodies[0]).not.toHaveProperty("previous_response_id");
  expect(bodies[0]).toMatchObject({
    model: "gpt-test",
    instructions: original.instructions,
    tools: [],
    input: [
      { role: "user", content: "older question" },
      { role: "assistant", content: "older answer" },
      {
        role: "user",
        content:
          "Summarize the preceding conversation history. Preserve user goals, decisions, constraints, and relevant tool results. Do not invent facts.",
      },
    ],
  });
  expect(bodies[1]).not.toHaveProperty("previous_response_id");
  expect(bodies[1]).toMatchObject({
    model: "gpt-test",
    instructions: original.instructions,
    input: [
      { role: "assistant", content: "Earlier history summary." },
      { role: "user", content: "second question" },
      { role: "assistant", content: "second answer" },
      { role: "user", content: "third question" },
      { role: "assistant", content: "third answer" },
      { role: "user", content: "fourth question" },
      { role: "assistant", content: "fourth answer" },
      { role: "user", content: "user: x" },
    ],
  });
  expect(
    (bodies[0]?.input as unknown[]).every((item) => typeof item !== "string"),
  ).toBe(true);
  expect(
    (bodies[1]?.input as unknown[]).every((item) => typeof item !== "string"),
  ).toBe(true);
  expect(bodies[1]?.prompt_cache_key).not.toBe("old-prefix");
  const compacted =
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef
      ?.contextCheckpoint;
  expect(compacted?.entries.slice(0, 8)).toEqual(original.checkpoint.entries);
  expect(
    compacted?.entries.filter((entry) => entry.kind === "user_message"),
  ).toHaveLength(5);
  expect(compacted?.usageBaseline).toMatchObject({
    totalTokens: 94,
    coveredThroughCursor: compacted?.entries.length,
    model: "gpt-test",
  });

  const compactedRef =
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef;
  if (!compactedRef) throw new Error("Missing compacted Protocol ref");
  const coldFetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    sse([
      responseFrame("response.completed", {
        response: {
          id: "cold-response-after-compaction",
          status: "completed",
          usage: { input_tokens: 100, output_tokens: 2, total_tokens: 102 },
        },
      }),
    ]),
  );
  const cold = setupCoordinator(coldFetch);
  cold.internals.persistedState.projects[0]!.owners[0]!.protocolRef =
    compactedRef;
  cold.internals.persistedState.projects[0]!.owners[0]!.threadId =
    setup.agent.threadId!;
  cold.internals.state.projects[0]!.agents[0]!.threadId = setup.agent.threadId;
  cold.internals.protocolRuntime.resumeSession(compactedRef, "gpt-test");
  await cold.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: cold.agent,
    body: "after cold recovery",
    clientUserMessageId: "after-compaction-cold-input",
    dispatchMode: "queue",
  });
  await vi.waitFor(() => expect(coldFetch).toHaveBeenCalledTimes(1));
  const coldBody = requestBody(coldFetch);
  expect(coldBody).not.toHaveProperty("previous_response_id");
  expect(coldBody.input).toMatchObject([
    { role: "assistant", content: "Earlier history summary." },
    { role: "user", content: "second question" },
    { role: "assistant", content: "second answer" },
    { role: "user", content: "third question" },
    { role: "assistant", content: "third answer" },
    { role: "user", content: "fourth question" },
    { role: "assistant", content: "fourth answer" },
    { role: "user", content: "user: x" },
    { role: "assistant", content: "New answer." },
    { role: "user", content: "user: after cold recovery" },
  ]);
  expect(
    (coldBody.input as unknown[]).every((item) => typeof item !== "string"),
  ).toBe(true);
  expect(JSON.stringify(coldBody.input)).not.toContain("older question");
});

test("Protocol Steer submitted during automatic summary is included once after compaction", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-steer-summary-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  let releaseSummary!: () => void;
  const summaryGate = new Promise<void>((resolve) => {
    releaseSummary = resolve;
  });
  const fetch = vi.fn<ProtocolFetch>().mockImplementation(async () => {
    if (fetch.mock.calls.length === 1) {
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                responseFrame("response.output_text.delta", {
                  delta: "History summary.",
                }),
              ),
            );
            await summaryGate;
            controller.enqueue(
              new TextEncoder().encode(
                responseFrame("response.completed", {
                  response: {
                    id: "steer-summary-response",
                    status: "completed",
                  },
                }),
              ),
            );
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return sse([
      responseFrame("response.output_text.delta", {
        delta: "Answer after compact steer.",
      }),
      responseFrame("response.completed", {
        response: { id: "steer-summary-main", status: "completed" },
      }),
    ]);
  });
  const setup = setupCoordinator(fetch);
  seedCompletedProtocolHistory(setup, 4_998);
  setup.agent.modelAutoCompactTokenLimit = 5_000;
  const initial = setup.coordinator.sendMessage(
    "owner-a",
    {
      clientUserMessageId: "summary-steer-initial",
      body: "initial after summary",
      dispatchMode: "queue",
    },
    { dispatchQueued: true },
  );
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const steer = setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "summary-steer-input",
    body: "preserve this steer",
    dispatchMode: "steer",
  });
  releaseSummary();

  const [initialResult, steerResult] = await Promise.all([initial, steer]);
  expect(steerResult.turnId).toBe(initialResult.turnId);
  expect(fetch).toHaveBeenCalledTimes(2);
  const main = requestBody(fetch, 1);
  const input = main.input as Array<Record<string, unknown>>;
  expect(input.at(-2)).toEqual({
    role: "user",
    content: "user: initial after summary",
  });
  expect(input.at(-1)).toEqual({
    role: "user",
    content: "user: preserve this steer",
  });
  expect(input.every((entry) => typeof entry !== "string")).toBe(true);
  expect(
    input.filter(
      (entry) =>
        entry.role === "user" && entry.content === "user: preserve this steer",
    ),
  ).toHaveLength(1);
  await setup.coordinator.shutdown();
});

test("selected model output reserve can trigger before an Owner soft limit", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-protocol-capacity-trigger-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_text.delta", {
          delta: "Capacity summary.",
        }),
        responseFrame("response.completed", {
          response: { id: "capacity-summary", status: "completed" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.completed", {
          response: { id: "capacity-main", status: "completed" },
        }),
      ]),
    );
  const setup = setupCoordinator(fetch, async () => undefined, {
    OPENAI_API_KEY: "test-provider-key",
    OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
      "gpt-test": {
        contextWindowTokens: 128_000,
        outputReserveTokens: 8_000,
      },
    }),
  });
  seedCompletedProtocolHistory(setup, 119_998);
  setup.agent.modelAutoCompactTokenLimit = 200_000;

  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: setup.agent,
    body: "x",
    clientUserMessageId: "capacity-trigger-input",
    dispatchMode: "queue",
  });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

  expect(requestBodies(fetch)[0]).toMatchObject({ tools: [] });
  expect(requestBodies(fetch)[0]).not.toHaveProperty("previous_response_id");
});

test("Protocol Owner and Worker apply independent soft limits for the same model capability", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-agent-limits-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const ownerFetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    sse([
      responseFrame("response.completed", {
        response: { id: "owner-default-limit", status: "completed" },
      }),
    ]),
  );
  const ownerSetup = setupCoordinator(ownerFetch);
  const ownerHistory = seedCompletedProtocolHistory(ownerSetup, 4_999);
  ownerSetup.agent.modelAutoCompactTokenLimit = 300_000;
  await ownerSetup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: ownerSetup.agent,
    body: "x",
    clientUserMessageId: "owner-limit-input",
    dispatchMode: "queue",
  });
  await vi.waitFor(() => expect(ownerFetch).toHaveBeenCalledTimes(1));
  expect(
    ownerSetup.internals.persistedState.projects[0]?.owners[0]?.protocolRef
      ?.contextCheckpoint?.entries,
  ).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "compaction_summary" }),
    ]),
  );
  expect(ownerHistory.checkpoint.usageBaseline?.model).toBe("gpt-test");

  const workerFetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_text.delta", {
          delta: "Worker summary.",
        }),
        responseFrame("response.completed", {
          response: { id: "worker-summary-limit", status: "completed" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.completed", {
          response: { id: "worker-main-limit", status: "completed" },
        }),
      ]),
    );
  const workerSetup = setupCoordinator(workerFetch);
  const worker = setupProtocolWorker(workerSetup, "Worker test instructions");
  const workerHistory = seedCompletedProtocolHistory(
    workerSetup,
    4_999,
    worker,
    "Worker test instructions",
  );
  worker.modelAutoCompactTokenLimit = 5_000;
  workerSetup.internals.persistedState.projects[0]!.workers![0]!.modelAutoCompactTokenLimit = 5_000;
  await workerSetup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: worker,
    body: "x",
    clientUserMessageId: "worker-limit-input",
    dispatchMode: "queue",
  });
  await vi.waitFor(() => expect(workerFetch).toHaveBeenCalledTimes(2));
  expect(requestBodies(workerFetch)[0]).toMatchObject({ tools: [] });
  expect(
    workerSetup.internals.persistedState.projects[0]?.workers?.[0]?.protocolRef?.contextCheckpoint?.entries.some(
      (entry) => entry.kind === "compaction_summary",
    ),
  ).toBe(true);
  expect(workerHistory.checkpoint.usageBaseline?.model).toBe("gpt-test");
});

test("missing selected model capability rejects a Protocol request before fetch", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-protocol-missing-capability-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>();
  const setup = setupCoordinator(fetch, async () => undefined, {
    OPENAI_API_KEY: "test-provider-key",
    OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
      "some-other-model": {
        contextWindowTokens: 128_000,
        outputReserveTokens: 8_000,
      },
    }),
  });

  await expect(
    setup.internals.runProtocolAgentTurn({
      projectId: "project-a",
      agent: setup.agent,
      body: "must not fetch",
      clientUserMessageId: "missing-capability-input",
      dispatchMode: "queue",
    }),
  ).rejects.toThrow(
    "OWNERFLOW_MODEL_CAPABILITIES has no entry for selected model gpt-test",
  );
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  [undefined, "OWNERFLOW_MODEL_CAPABILITIES is required"],
  ["not-json", "OWNERFLOW_MODEL_CAPABILITIES is invalid JSON"],
  [
    JSON.stringify({ "gpt-test": { contextWindowTokens: 128_000 } }),
    "outputReserveTokens must be a non-negative safe integer",
  ],
  [
    JSON.stringify({
      "gpt-test": { contextWindowTokens: 8_000, outputReserveTokens: 8_000 },
    }),
    "contextWindowTokens must exceed outputReserveTokens",
  ],
] as const)(
  "invalid Protocol model capability config rejects before fetch (%s)",
  async (capabilities, expectedError) => {
    dataRoot = await mkdtemp(
      join(tmpdir(), "ownerflow-protocol-bad-capability-"),
    );
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const fetch = vi.fn<ProtocolFetch>();
    const setup = setupCoordinator(fetch, async () => undefined, {
      OPENAI_API_KEY: "test-provider-key",
      ...(capabilities === undefined
        ? {}
        : { OWNERFLOW_MODEL_CAPABILITIES: capabilities }),
    });

    await expect(
      setup.internals.runProtocolAgentTurn({
        projectId: "project-a",
        agent: setup.agent,
        body: "must not fetch",
        clientUserMessageId: "invalid-capability-input",
        dispatchMode: "queue",
      }),
    ).rejects.toThrow(expectedError);
    expect(fetch).not.toHaveBeenCalled();
  },
);

test("no-sample budget estimates instructions, visible summary and active text, not compressed archive", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-protocol-no-sample-budget-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const setup = setupCoordinator(vi.fn<ProtocolFetch>());
  const instructions = "current role instructions";
  let checkpoint = appendProtocolContextEntries(
    createProtocolContextCheckpoint({
      contextId: "no-sample-context",
      lineageId: "no-sample-lineage",
      instructions,
    }),
    [
      {
        kind: "user_message",
        messageId: "archived-user",
        text: "archived text must not count after compaction",
      },
      { kind: "assistant_message", text: "recent active answer" },
    ],
  );
  checkpoint = appendProtocolContextEntries(checkpoint, [
    {
      kind: "compaction_summary",
      throughCursor: 1,
      text: "visible summary",
    },
  ]);

  const budget = setup.internals.protocolContextBudgetInput({
    ref: { ...setup.ref, contextCheckpoint: checkpoint },
    model: "gpt-test",
    instructions,
    newInputText: "new input",
  });

  expect(budget).toEqual({
    contextTokens:
      estimateProtocolTextTokens(instructions) +
      estimateProtocolTextTokens(JSON.stringify([EXEC_COMMAND_TOOL])) +
      estimateProtocolTextTokens("visible summary") +
      estimateProtocolTextTokens("recent active answer"),
    postSampleAdditionalTokens: estimateProtocolTextTokens("new input"),
  });
  expect(budget.contextTokens).toBeGreaterThan(0);
});

test("tool output that crosses budget is persisted then replayed once after compaction", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-tool-compact-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_item.added", {
          item: {
            id: "pending-tool-item",
            type: "function_call",
            call_id: "pending-tool-call",
            name: "mock_tool",
            arguments: "{}",
          },
        }),
        responseFrame("response.function_call_arguments.done", {
          item_id: "pending-tool-item",
          arguments: "{}",
        }),
        responseFrame("response.completed", {
          response: {
            id: "primary-tool-response",
            status: "requires_action",
            usage: {
              input_tokens: 4_991,
              output_tokens: 4,
              total_tokens: 4_995,
            },
          },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_text.delta", {
          delta: "Summary of earlier rounds.",
        }),
        responseFrame("response.completed", {
          response: { id: "tool-summary-response", status: "completed" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_text.delta", { delta: "Done." }),
        responseFrame("response.completed", {
          response: {
            id: "continued-tool-response",
            status: "completed",
            usage: { input_tokens: 160, output_tokens: 5, total_tokens: 165 },
          },
        }),
      ]),
    );
  const setup = setupCoordinator(fetch);
  seedCompletedProtocolHistory(setup, 4_990);
  setup.agent.modelAutoCompactTokenLimit = 5_000;

  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: setup.agent,
    body: "run a tool",
    clientUserMessageId: "tool-turn-input",
    dispatchMode: "queue",
  });

  await vi.waitFor(() => {
    const entries =
      setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef
        ?.contextCheckpoint?.entries ?? [];
    expect(
      entries.filter((entry) => entry.kind === "tool_output_accepted"),
    ).toHaveLength(1);
  });
  const bodies = requestBodies(fetch);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(bodies[1]).toMatchObject({ tools: [] });
  expect(bodies[1]).not.toHaveProperty("previous_response_id");
  expect(bodies[2]).not.toHaveProperty("previous_response_id");
  expect(bodies[2]).toMatchObject({
    prompt_cache_key: expect.not.stringMatching("old-prefix"),
  });
  const replayedInput = bodies[2]?.input as Array<Record<string, unknown>>;
  expect(
    replayedInput.filter((entry) => entry.type === "function_call"),
  ).toMatchObject([
    {
      type: "function_call",
      call_id: "pending-tool-call",
      name: "mock_tool",
    },
  ]);
  expect(
    replayedInput.filter((entry) => entry.type === "function_call_output"),
  ).toMatchObject([
    {
      type: "function_call_output",
      call_id: "pending-tool-call",
      output: '{"error":"Protocol tool is unsupported: mock_tool"}',
    },
  ]);
  expect(
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef?.contextCheckpoint?.entries.filter(
      (entry) => entry.kind === "tool_call",
    ),
  ).toHaveLength(1);
  expect(
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef
      ?.contextCheckpoint?.usageBaseline?.totalTokens,
  ).toBe(165);
});

test.each([true, false])(
  "forked compact child replays its pending tool batch then hot-continues with accepted ID (cache extension: %s)",
  async (withStaleCacheExtension) => {
    dataRoot = await mkdtemp(
      join(tmpdir(), "ownerflow-protocol-fork-compact-tool-"),
    );
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    let setup!: ReturnType<typeof setupCoordinator>;
    let acceptedMarkerExistedBeforeContinuationFetch = false;
    const fetch = vi
      .fn<ProtocolFetch>()
      .mockImplementation(async (_url, init) => {
        const request = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        const history =
          setup.internals.persistedState.projects[0]?.workers?.[0]?.protocolRef
            ?.contextCheckpoint?.entries ?? [];
        if (fetch.mock.calls.length === 1) {
          return sse([
            responseFrame("response.output_item.added", {
              item: {
                id: "fork-pending-call-item",
                type: "function_call",
                call_id: "fork-pending-call",
                name: "mock_tool",
                arguments: "{}",
              },
            }),
            responseFrame("response.function_call_arguments.done", {
              item_id: "fork-pending-call-item",
              arguments: "{}",
            }),
            responseFrame("response.completed", {
              response: {
                id: "fork-primary-response",
                status: "requires_action",
                usage: {
                  input_tokens: 800,
                  output_tokens: 2,
                  total_tokens: 800,
                },
              },
            }),
          ]);
        }
        if (fetch.mock.calls.length === 2) {
          expect(request.tools).toEqual([]);
          return sse([
            responseFrame("response.output_text.delta", {
              delta: "new summary for older fork history",
            }),
            responseFrame("response.completed", {
              response: { id: "fork-summary-response", status: "completed" },
            }),
          ]);
        }
        if (fetch.mock.calls.length === 3) {
          acceptedMarkerExistedBeforeContinuationFetch = history.some(
            (entry) =>
              entry.kind === "tool_output_accepted" &&
              entry.callId === "fork-pending-call",
          );
          return sse([
            responseFrame("response.completed", {
              response: {
                id: "fork-continued-response",
                status: "completed",
                usage: {
                  input_tokens: 220,
                  output_tokens: 4,
                  total_tokens: 224,
                },
              },
            }),
          ]);
        }
        if (fetch.mock.calls.length === 4) {
          return sse([
            responseFrame("response.completed", {
              response: {
                id: "fork-parent-notification-response",
                status: "completed",
              },
            }),
          ]);
        }
        return sse([
          responseFrame("response.completed", {
            response: {
              id: "fork-next-hot-response",
              status: "completed",
              usage: { input_tokens: 220, output_tokens: 4, total_tokens: 224 },
            },
          }),
        ]);
      });
    setup = setupCoordinator(fetch);
    const worker = setupProtocolWorker(setup, "Worker test instructions");
    const persistedProject = setup.internals.persistedState.projects[0]!;
    let parentCheckpoint = appendProtocolContextEntries(
      createProtocolContextCheckpoint({
        contextId: "fork-parent-context",
        lineageId: "fork-parent-lineage",
        instructions: "Worker test instructions",
        cache: {
          key: "fork-parent-cache",
          generation: "fork-parent-generation",
        },
      }),
      Array.from({ length: 5 }, (_, index) => [
        {
          kind: "user_message" as const,
          messageId: "fork-parent-user-" + index,
          text: "question " + index,
        },
        { kind: "assistant_message" as const, text: "answer " + index },
      ]).flat(),
    );
    parentCheckpoint = markProtocolContextCompleted(
      parentCheckpoint,
      parentCheckpoint.entries.length,
    );
    parentCheckpoint = appendProtocolContextEntries(parentCheckpoint, [
      {
        kind: "compaction_summary",
        throughCursor: 2,
        text: "summary of the earliest parent turn",
      },
    ]);
    const parentRef = {
      ...setup.ref,
      responseId: "stale-parent-response",
      continuationId: "stale-parent-response",
      contextCheckpoint: parentCheckpoint,
    };
    const childRef = forkProtocolSessionRef(parentRef, parentCheckpoint, {
      runtimeId: "fork-child-runtime",
      sessionId: "fork-child-session",
      contextId: "fork-child-context",
      lineageId: "fork-child-lineage",
      cacheKey: "fork-child-cache",
      cacheGeneration: "fork-child-generation",
    });
    const activeChildRef = {
      ...childRef,
      responseId: "stale-child-response",
      continuationId: "stale-child-response",
      ...(withStaleCacheExtension
        ? {
            cache: {
              ...childRef.cache,
              extensions: { previous_response_id: "stale-cache-extension" },
            },
          }
        : {}),
    };
    persistedProject.owners = [
      {
        id: "owner-parent",
        clientCreateOwnerId: "create-owner-parent",
        name: "Parent Owner",
        prompt: "",
        model: "gpt-test",
        branch: "owner/parent",
        worktreePath: dataRoot,
        threadId: setup.agent.threadId!,
        runtimeKind: "protocol",
        protocolRef: parentRef,
      },
    ];
    const persistedWorker = persistedProject.workers![0]!;
    persistedWorker.protocolRef = activeChildRef;
    persistedWorker.threadId = "ownerflow-thread-" + activeChildRef.runtimeId;
    persistedWorker.modelAutoCompactTokenLimit = 810;
    worker.threadId = persistedWorker.threadId;
    worker.modelAutoCompactTokenLimit = 810;
    const projectWorker = setup.internals.state.projects[0]!.workers![0]!;
    projectWorker.threadId = persistedWorker.threadId;
    projectWorker.modelAutoCompactTokenLimit = 810;

    setup.internals.protocolRuntime.resumeSession(activeChildRef, "gpt-test");

    await setup.internals.runProtocolAgentTurn({
      projectId: "project-a",
      agent: worker,
      body: "run the forked tool",
      clientUserMessageId: "fork-active-user",
      dispatchMode: "queue",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    const bodies = requestBodies(fetch);
    expect(bodies[2]).not.toHaveProperty("previous_response_id");
    const input = bodies[2]?.input as Array<Record<string, unknown>>;
    expect(
      input.filter((entry) => entry.type === "function_call"),
    ).toMatchObject([
      {
        type: "function_call",
        call_id: "fork-pending-call",
        name: "mock_tool",
      },
    ]);
    expect(
      input.filter((entry) => entry.type === "function_call_output"),
    ).toMatchObject([
      {
        type: "function_call_output",
        call_id: "fork-pending-call",
        output: '{"error":"Protocol tool is unsupported: mock_tool"}',
      },
    ]);
    const allWireItems = bodies.flatMap((body) =>
      Array.isArray(body.input)
        ? (body.input as Array<Record<string, unknown>>)
        : [],
    );
    expect(
      allWireItems.filter(
        (entry) =>
          entry.type === "function_call" &&
          entry.call_id === "fork-pending-call",
      ),
    ).toHaveLength(1);
    expect(
      allWireItems.filter(
        (entry) =>
          entry.type === "function_call_output" &&
          entry.call_id === "fork-pending-call",
      ),
    ).toHaveLength(1);
    expect(acceptedMarkerExistedBeforeContinuationFetch).toBe(false);
    expect(
      setup.internals.persistedState.projects[0]!.workers![0]!.protocolRef
        ?.continuationId,
    ).toBe("fork-continued-response");
    const finalChildCheckpoint =
      setup.internals.persistedState.projects[0]!.workers![0]!.protocolRef
        ?.contextCheckpoint;
    expect(finalChildCheckpoint?.parent).toMatchObject({
      contextId: parentCheckpoint.contextId,
      lineageId: parentCheckpoint.lineageId,
      entryCursor: parentCheckpoint.entries.length,
    });
    expect(
      finalChildCheckpoint?.entries.filter(
        (entry) =>
          entry.kind === "tool_output_accepted" &&
          entry.callId === "fork-pending-call",
      ),
    ).toHaveLength(1);

    await setup.internals.runProtocolAgentTurn({
      projectId: "project-a",
      agent: worker,
      body: "the next hot turn",
      clientUserMessageId: "fork-next-hot-user",
      dispatchMode: "queue",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
    expect(requestBodies(fetch)[4]).toMatchObject({
      previous_response_id: "fork-continued-response",
      input: "user: the next hot turn",
    });
    expect(requestBodies(fetch)[4]).not.toHaveProperty("stale-cache-extension");
    expect(requestBodies(fetch)[4]).not.toMatchObject({
      previous_response_id: "stale-cache-extension",
    });
    expect(
      setup.internals.persistedState.projects[0]!.workers![0]!.protocolRef
        ?.continuationId,
    ).toBe("fork-next-hot-response");
  },
);

test("cold replay of a fork with an unresolved parent tool call still refuses fetch", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-protocol-fork-pending-reject-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>();
  const setup = setupCoordinator(fetch);
  const parentCheckpoint = appendProtocolContextEntries(
    createProtocolContextCheckpoint({
      contextId: "fork-pending-parent-context",
      lineageId: "fork-pending-parent-lineage",
      instructions: "Worker test instructions",
    }),
    [
      {
        kind: "tool_call",
        callId: "old-unresolved-fork-call",
        name: "mock_tool",
        arguments: {},
      },
    ],
  );
  const parentRef = {
    ...setup.ref,
    contextCheckpoint: parentCheckpoint,
  };
  const childRef = forkProtocolSessionRef(parentRef, parentCheckpoint, {
    runtimeId: "fork-pending-child-runtime",
    sessionId: "fork-pending-child-session",
    contextId: "fork-pending-child-context",
    lineageId: "fork-pending-child-lineage",
    cacheKey: "fork-pending-child-cache",
    cacheGeneration: "fork-pending-child-generation",
  });
  const worker = setupProtocolWorker(setup, "Worker test instructions");
  const project = setup.internals.persistedState.projects[0]!;
  project.owners = [
    {
      id: "owner-parent",
      clientCreateOwnerId: "create-owner-parent",
      name: "Parent Owner",
      prompt: "",
      model: "gpt-test",
      branch: "owner/parent",
      worktreePath: dataRoot,
      threadId: setup.agent.threadId!,
      runtimeKind: "protocol",
      protocolRef: parentRef,
    },
  ];
  project.workers![0]!.protocolRef = childRef;

  await expect(
    setup.internals.runProtocolAgentTurn({
      projectId: "project-a",
      agent: worker,
      body: "do not replay unresolved fork history",
      clientUserMessageId: "fork-pending-cold-input",
      dispatchMode: "queue",
    }),
  ).rejects.toThrow("Protocol context has an unresolved tool result");
  expect(fetch).not.toHaveBeenCalled();
});

test("summary failure after accepted tool call retains the persisted result and does not retry", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-protocol-summary-failure-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_item.added", {
          item: {
            id: "failed-summary-tool-item",
            type: "function_call",
            call_id: "failed-summary-tool-call",
            name: "mock_tool",
            arguments: "{}",
          },
        }),
        responseFrame("response.function_call_arguments.done", {
          item_id: "failed-summary-tool-item",
          arguments: "{}",
        }),
        responseFrame("response.completed", {
          response: {
            id: "accepted-before-summary-failure",
            status: "requires_action",
            usage: {
              input_tokens: 4_991,
              output_tokens: 4,
              total_tokens: 4_995,
            },
          },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { message: "summary unavailable" } }),
        {
          status: 503,
          headers: { "content-type": "application/json" },
        },
      ),
    );
  const setup = setupCoordinator(fetch);
  seedCompletedProtocolHistory(setup, 4_990);
  setup.agent.modelAutoCompactTokenLimit = 5_000;

  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: setup.agent,
    body: "run a tool",
    clientUserMessageId: "summary-failure-input",
    dispatchMode: "queue",
  });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  const checkpoint =
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef
      ?.contextCheckpoint;
  expect(
    checkpoint?.entries.filter((entry) => entry.kind === "tool_output"),
  ).toHaveLength(1);
  expect(
    checkpoint?.entries.some((entry) => entry.kind === "tool_output_accepted"),
  ).toBe(false);
  expect(
    checkpoint?.entries.some((entry) => entry.kind === "compaction_summary"),
  ).toBe(false);
  await vi.waitFor(() => {
    expect(
      setup.internals.state.projects[0]?.agents[0]?.runtimeError,
    ).toContain("Protocol context compaction summary failed");
  });

  const persistedRef =
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef;
  if (!persistedRef) throw new Error("Missing ref after summary failure");
  const coldFetch = vi.fn<ProtocolFetch>();
  const cold = setupCoordinator(coldFetch);
  cold.internals.persistedState.projects[0]!.owners[0]!.protocolRef =
    persistedRef;
  cold.internals.persistedState.projects[0]!.owners[0]!.threadId =
    setup.agent.threadId!;
  cold.internals.state.projects[0]!.agents[0]!.threadId = setup.agent.threadId;
  cold.internals.protocolRuntime.resumeSession(persistedRef, "gpt-test");
  await expect(
    cold.internals.runProtocolAgentTurn({
      projectId: "project-a",
      agent: cold.agent,
      body: "do not replay pending result",
      clientUserMessageId: "pending-result-after-restart",
      dispatchMode: "queue",
    }),
  ).rejects.toThrow("Protocol context has an unresolved tool result");
  expect(coldFetch).not.toHaveBeenCalled();
});

test("Coordinator persists one ordered full Protocol context and cold-replays it without the old continuation", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-checkpoint-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const toolName =
    "lookup Authorization: Bearer private-token-value api_key: test-provider-key";
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.created", {
          response: { id: "checkpoint-first-response", status: "in_progress" },
        }),
        responseFrame("response.output_text.delta", { delta: "Checking." }),
        responseFrame("response.reasoning_summary_text.delta", {
          delta: "Need one tool call.",
        }),
        responseFrame("response.output_item.added", {
          item: {
            id: "checkpoint-item-1",
            type: "function_call",
            call_id: "checkpoint-call-1",
            name: toolName,
            arguments: "{}",
          },
        }),
        responseFrame("response.function_call_arguments.done", {
          item_id: "checkpoint-item-1",
          arguments: "{}",
        }),
        responseFrame("response.completed", {
          response: { id: "checkpoint-first-response", status: "completed" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.created", {
          response: { id: "checkpoint-second-response", status: "in_progress" },
        }),
        responseFrame("response.output_text.delta", {
          delta: "Tool result received.",
        }),
        responseFrame("response.completed", {
          response: { id: "checkpoint-second-response", status: "completed" },
        }),
      ]),
    );
  const setup = setupCoordinator(fetch);
  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: setup.agent,
    body: "remember the first turn",
    clientUserMessageId: "checkpoint-user-1",
    dispatchMode: "queue",
  });
  await vi.waitFor(() => {
    expect(fetch).toHaveBeenCalledTimes(2);
    const checkpoint =
      setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef
        ?.contextCheckpoint;
    expect(
      checkpoint?.entries.some(
        (entry) => entry.kind === "tool_output_accepted",
      ),
    ).toBe(true);
  });

  const firstCheckpoint =
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef
      ?.contextCheckpoint;
  expect(firstCheckpoint?.entries.map((entry) => entry.kind)).toEqual([
    "user_message",
    "assistant_message",
    "reasoning_summary",
    "tool_call",
    "tool_output",
    "tool_output_accepted",
    "assistant_message",
  ]);
  const toolCall = firstCheckpoint?.entries.find(
    (entry) => entry.kind === "tool_call",
  );
  const toolOutput = firstCheckpoint?.entries.find(
    (entry) => entry.kind === "tool_output",
  );
  expect(toolCall).toMatchObject({
    callId: "checkpoint-call-1",
    name: "lookup Authorization: Bearer [redacted] api_key: [redacted]",
  });
  expect(toolOutput).toMatchObject({
    callId: "checkpoint-call-1",
    output:
      '{"error":"Protocol tool is unsupported: lookup Authorization: Bearer [redacted] api_key: [redacted]"}',
  });
  if (toolOutput?.kind !== "tool_output") {
    throw new Error("Expected checkpointed tool result");
  }
  expect(JSON.parse(toolOutput.output)).toMatchObject({
    error:
      "Protocol tool is unsupported: lookup Authorization: Bearer [redacted] api_key: [redacted]",
  });
  const checkpointText = JSON.stringify(firstCheckpoint);
  expect(checkpointText).not.toContain("private-token-value");
  expect(checkpointText).not.toContain("test-provider-key");
  expect(checkpointText).not.toContain("lastResponse");
  expect(
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef,
  ).not.toHaveProperty("providerState.lastResponse");
  const secondRequest = JSON.parse(
    String(
      vi.mocked(fetch).mock.calls[1]?.[1] &&
        (vi.mocked(fetch).mock.calls[1]?.[1] as RequestInit).body,
    ),
  ) as Record<string, unknown>;
  expect(secondRequest).toMatchObject({
    previous_response_id: "checkpoint-first-response",
    input: [
      {
        type: "function_call_output",
        call_id: "checkpoint-call-1",
        output:
          toolOutput && toolOutput.kind === "tool_output"
            ? toolOutput.output
            : "",
      },
    ],
  });

  const coldFetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    sse([
      responseFrame("response.completed", {
        response: { id: "checkpoint-cold-response", status: "completed" },
      }),
    ]),
  );
  const cold = setupCoordinator(coldFetch);
  const persistedRef =
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef;
  if (!persistedRef) throw new Error("Missing persisted Protocol ref");
  cold.internals.persistedState.projects[0]!.owners[0]!.protocolRef =
    persistedRef;
  cold.internals.state.projects[0]!.agents[0]!.threadId = setup.agent.threadId;
  cold.internals.protocolRuntime.resumeSession(persistedRef, "gpt-test");
  await cold.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: cold.agent,
    body: "continue after restart",
    clientUserMessageId: "checkpoint-user-2",
    dispatchMode: "queue",
  });
  await vi.waitFor(() => expect(coldFetch).toHaveBeenCalledTimes(1));
  const coldBody = JSON.parse(
    String(
      vi.mocked(coldFetch).mock.calls[0]?.[1] &&
        (vi.mocked(coldFetch).mock.calls[0]?.[1] as RequestInit).body,
    ),
  ) as Record<string, unknown>;
  const coldInput = coldBody.input as unknown[];
  expect(coldBody).not.toHaveProperty("previous_response_id");
  expect(coldBody).toMatchObject({
    prompt_cache_key: persistedRef.cache?.key,
    input: [
      { role: "user", content: "user: remember the first turn" },
      { role: "assistant", content: "Checking." },
      { role: "assistant", content: "Need one tool call." },
      {
        type: "function_call",
        call_id: "checkpoint-call-1",
        name: "lookup Authorization: Bearer [redacted] api_key: [redacted]",
      },
      {
        type: "function_call_output",
        call_id: "checkpoint-call-1",
        output:
          toolOutput && toolOutput.kind === "tool_output"
            ? toolOutput.output
            : "",
      },
      { role: "assistant", content: "Tool result received." },
      { role: "user", content: "user: continue after restart" },
    ],
  });
  expect(
    coldInput.filter(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        (item as { content?: string }).content ===
          "user: continue after restart",
    ),
  ).toHaveLength(1);
});

test.each(["owner", "worker"] as const)(
  "Protocol %s direct send succeeds without an App Server",
  async (kind) => {
    dataRoot = await mkdtemp(
      join(tmpdir(), "ownerflow-protocol-no-app-server-"),
    );
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
      sse([
        responseFrame("response.completed", {
          response: { id: "no-app-server-response", status: "completed" },
        }),
      ]),
    );
    const setup = setupCoordinator(fetch);
    const worker =
      kind === "worker"
        ? setupProtocolWorker(setup, "worker instructions")
        : undefined;
    const targetId = worker?.id ?? setup.agent.id;
    const response = await setup.coordinator.sendMessage(
      targetId,
      {
        clientUserMessageId: "direct-no-app-server",
        body: "direct Protocol message",
      },
      { dispatchQueued: true },
    );

    expect(response).toMatchObject({ accepted: true, outcome: "accepted" });
    expect(setup.internals.appServer).toBeNull();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(requestBody(fetch).input).toBe("user: direct Protocol message");
  },
);

test("Protocol Steer during a real tool execution persists one result and appends the new input in the same continuation", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-steer-tool-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const gate = join(dataRoot, "steer-tool-gate");
  const neverStarted = join(dataRoot, "steer-tool-never-started");
  const executionCount = join(dataRoot, "steer-tool-execution-count");
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_item.added", {
          item: {
            id: "steer-tool-item",
            type: "function_call",
            call_id: "steer-tool-call",
            name: "exec_command",
            arguments: JSON.stringify({
              cmd: `while [ ! -f '${gate}' ]; do sleep 0.01; done; printf x >> '${executionCount}'; printf tool-done`,
            }),
          },
        }),
        responseFrame("response.function_call_arguments.done", {
          item_id: "steer-tool-item",
          arguments: JSON.stringify({
            cmd: `while [ ! -f '${gate}' ]; do sleep 0.01; done; printf x >> '${executionCount}'; printf tool-done`,
          }),
        }),
        responseFrame("response.output_item.added", {
          item: {
            id: "steer-unstarted-item",
            type: "function_call",
            call_id: "steer-unstarted-call",
            name: "exec_command",
            arguments: JSON.stringify({
              cmd: `printf x >> '${neverStarted}'`,
            }),
          },
        }),
        responseFrame("response.function_call_arguments.done", {
          item_id: "steer-unstarted-item",
          arguments: JSON.stringify({
            cmd: `printf x >> '${neverStarted}'`,
          }),
        }),
        responseFrame("response.completed", {
          response: { id: "steer-tool-response", status: "requires_action" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.output_text.delta", {
          delta: "steer tool explained",
        }),
        responseFrame("response.completed", {
          response: { id: "steer-tool-final", status: "completed" },
        }),
      ]),
    );
  const setup = setupCoordinator(fetch);
  const first = setup.coordinator.sendMessage(
    "owner-a",
    {
      clientUserMessageId: "steer-tool-first",
      body: "run the gated command",
      dispatchMode: "queue",
    },
    { dispatchQueued: true },
  );
  await vi.waitFor(() => {
    const activities =
      setup.internals.state.projects[0]?.conversations[0]?.timelineItems?.filter(
        (item) =>
          item.kind === "activity" && item.id.includes("steer-tool-call"),
      );
    expect(activities).toHaveLength(1);
  });
  const steer = setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "steer-tool-second",
    body: "explain the command result",
    dispatchMode: "steer",
  });
  await writeFile(gate, "release\n");

  const [firstResponse, steerResponse] = await Promise.all([first, steer]);
  expect(steerResponse.turnId).toBe(firstResponse.turnId);
  expect(fetch).toHaveBeenCalledTimes(2);
  const secondBody = requestBody(fetch, 1);
  const input = secondBody.input as Array<Record<string, unknown>>;
  expect(
    input.filter((entry) => entry.type === "function_call_output"),
  ).toEqual(
    expect.arrayContaining([
      {
        type: "function_call_output",
        call_id: "steer-tool-call",
        output: expect.stringContaining("tool-done"),
      },
      {
        type: "function_call_output",
        call_id: "steer-unstarted-call",
        output: JSON.stringify({
          error: "Tool call was not executed because the turn was steered",
        }),
      },
    ]),
  );
  expect(input.at(-1)).toEqual({
    role: "user",
    content: "user: explain the command result",
  });
  expect(input.filter((entry) => entry.type === "function_call")).toHaveLength(
    2,
  );
  expect(
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef?.contextCheckpoint?.entries.filter(
      (entry) =>
        entry.kind === "tool_output" && entry.callId === "steer-tool-call",
    ),
  ).toHaveLength(1);
  expect(await readFile(executionCount, "utf8")).toBe("x");
  await expect(readFile(neverStarted, "utf8")).rejects.toThrow();
  await setup.coordinator.shutdown();
});

test.each(["owner", "worker"] as const)(
  "Protocol %s public Steer preempts the first response stream and keeps one turn id",
  async (kind) => {
    dataRoot = await mkdtemp(
      join(tmpdir(), "ownerflow-protocol-steer-stream-"),
    );
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    let firstRequestAborted = false;
    let requestCount = 0;
    const fetch = vi
      .fn<ProtocolFetch>()
      .mockImplementation(async (_url, init) => {
        requestCount += 1;
        if (requestCount === 1) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    responseFrame("response.output_text.delta", {
                      delta: "partial old response",
                    }),
                  ),
                );
                init?.signal?.addEventListener("abort", () => {
                  firstRequestAborted = true;
                  controller.error(
                    new Error("Protocol request interrupted locally"),
                  );
                });
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return sse([
          responseFrame("response.output_text.delta", {
            delta: "new steered response",
          }),
          responseFrame("response.completed", {
            response: { id: "steer-response", status: "completed" },
          }),
        ]);
      });
    const setup = setupCoordinator(fetch);
    const worker =
      kind === "worker"
        ? setupProtocolWorker(setup, "Worker steer instructions")
        : undefined;
    const targetId = worker?.id ?? setup.agent.id;
    const first = setup.coordinator.sendMessage(
      targetId,
      {
        clientUserMessageId: "steer-first-input",
        body: "initial request",
        dispatchMode: "queue",
      },
      { dispatchQueued: true },
    );
    await vi.waitFor(() => {
      const active = (
        setup.internals as unknown as {
          activeProtocolTurns: Map<string, { turnId: string }>;
        }
      ).activeProtocolTurns;
      expect(active?.size).toBe(1);
    });
    await vi.waitFor(() => {
      const partial = setup.internals.state.projects[0]?.conversations
        .flatMap((entry) => entry.timelineItems ?? [])
        .find(
          (item) =>
            item.kind === "message" && item.body === "partial old response",
        );
      expect(partial).toBeDefined();
    });
    const ordinaryQueue = await setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: "steer-ordinary-queue",
      body: "wait until this logical turn finishes",
      dispatchMode: "queue",
    });
    expect(ordinaryQueue).toMatchObject({ outcome: "queued", queued: true });
    const steer = setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: "steer-second-input",
      body: "stop and explain the partial result",
      dispatchMode: "steer",
    });
    const duplicateSteer = setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: "steer-second-input",
      body: "stop and explain the partial result",
      dispatchMode: "steer",
    });
    const secondSteer = setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: "steer-third-input",
      body: "also include the next step",
      dispatchMode: "steer",
    });

    const [
      firstResponse,
      steerResponse,
      duplicateResponse,
      secondSteerResponse,
    ] = await Promise.all([first, steer, duplicateSteer, secondSteer]);
    await vi.waitFor(() => {
      expect(
        (
          setup.coordinator as unknown as {
            activeProtocolTurns: Map<string, unknown>;
          }
        ).activeProtocolTurns.size,
      ).toBe(0);
    });
    expect(firstRequestAborted).toBe(true);
    expect(firstResponse.turnId).toMatch(/^protocol-turn-/);
    expect(steerResponse.turnId).toBe(firstResponse.turnId);
    expect(duplicateResponse).toEqual(steerResponse);
    expect(secondSteerResponse.turnId).toBe(firstResponse.turnId);
    expect(fetch).toHaveBeenCalledTimes(2);
    const secondBody = requestBody(fetch, 1);
    expect(secondBody).not.toHaveProperty("previous_response_id");
    expect(secondBody.input).toEqual([
      { role: "user", content: "user: initial request" },
      { role: "user", content: "user: stop and explain the partial result" },
      { role: "user", content: "user: also include the next step" },
    ]);
    expect(JSON.stringify(secondBody.input)).not.toContain(
      "partial old response",
    );
    expect(JSON.stringify(secondBody.input)).not.toContain(
      "wait until this logical turn finishes",
    );
    expect(
      setup.internals.state.projects[0]?.conversations
        .flatMap((entry) => entry.timelineItems ?? [])
        .some(
          (item) =>
            item.kind === "message" &&
            item.body === "partial old response" &&
            item.deliveryError === "Response interrupted by same-turn Steer",
        ),
    ).toBe(true);
    await setup.coordinator.shutdown();
  },
);

test("Protocol Steer racing an accepted terminal preserves the completed response and appends new input once", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-protocol-steer-terminal-race-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  let finishFirst!: () => void;
  let firstRequestAborted = false;
  let requestCount = 0;
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockImplementation(async (_url, init) => {
      requestCount += 1;
      if (requestCount === 1) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  responseFrame("response.output_text.delta", {
                    delta: "completed old answer",
                  }),
                ),
              );
              init?.signal?.addEventListener("abort", () => {
                firstRequestAborted = true;
              });
              finishFirst = () => {
                controller.enqueue(
                  new TextEncoder().encode(
                    responseFrame("response.completed", {
                      response: { id: "steer-race-old", status: "completed" },
                    }),
                  ),
                );
                controller.close();
              };
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return sse([
        responseFrame("response.output_text.delta", { delta: "new answer" }),
        responseFrame("response.completed", {
          response: { id: "steer-race-new", status: "completed" },
        }),
      ]);
    });
  const setup = setupCoordinator(fetch);
  const initial = setup.coordinator.sendMessage(
    "owner-a",
    {
      clientUserMessageId: "steer-race-initial",
      body: "initial request",
      dispatchMode: "queue",
    },
    { dispatchQueued: true },
  );
  await vi.waitFor(() => expect(finishFirst).toBeTypeOf("function"));
  const steer = setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "steer-race-input",
    body: "follow-up steer",
    dispatchMode: "steer",
  });
  await vi.waitFor(() => expect(firstRequestAborted).toBe(true));
  finishFirst();
  const [initialResult, steerResult] = await Promise.all([initial, steer]);

  expect(steerResult.turnId).toBe(initialResult.turnId);
  expect(fetch).toHaveBeenCalledTimes(2);
  const replay = requestBody(fetch, 1);
  expect(replay.input).toEqual([
    { role: "user", content: "user: initial request" },
    { role: "assistant", content: "completed old answer" },
    { role: "user", content: "user: follow-up steer" },
  ]);
  expect(
    setup.internals.state.projects[0]?.conversations[0]?.timelineItems?.filter(
      (item) => item.kind === "message" && item.body === "completed old answer",
    ),
  ).toHaveLength(1);
  await setup.coordinator.shutdown();
});

test("Protocol Steer to an idle target is rejected without provider dispatch", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-steer-idle-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>();
  const setup = setupCoordinator(fetch);

  await expect(
    setup.coordinator.sendMessage("owner-a", {
      clientUserMessageId: "idle-steer",
      body: "do not start a turn",
      dispatchMode: "steer",
    }),
  ).rejects.toThrow("Target Protocol turn is not active");
  expect(fetch).not.toHaveBeenCalled();
});

test.each(["owner", "worker"] as const)(
  "Protocol %s queue Steer bypasses its own active dispatch lock without re-sending in-flight members",
  async (kind) => {
    dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-queue-steer-"));
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    let requestCount = 0;
    const fetch = vi
      .fn<ProtocolFetch>()
      .mockImplementation(async (_url, init) => {
        requestCount += 1;
        if (requestCount === 1) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                init?.signal?.addEventListener("abort", () => {
                  controller.error(new Error("steered locally"));
                });
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return sse([
          responseFrame("response.completed", {
            response: { id: "queue-steer-second", status: "completed" },
          }),
        ]);
      });
    const setup = setupCoordinator(fetch);
    const worker =
      kind === "worker"
        ? setupProtocolWorker(setup, "queue-steer worker instructions")
        : undefined;
    const targetId = worker?.id ?? setup.agent.id;
    const initial = setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: "queue-steer-initial",
      body: "initial input",
      dispatchMode: "queue",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const queued = await setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: "queue-steer-next",
      body: "queued steer input",
      dispatchMode: "queue",
    });
    expect(queued).toMatchObject({ outcome: "queued", queued: true });

    const steerResults = await setup.coordinator.steerQueuedMessages(
      "agent",
      targetId,
      "project-a",
    );
    const initialResult = await initial;

    expect(steerResults).toMatchObject([
      { accepted: true, clientUserMessageId: "queue-steer-next" },
    ]);
    expect(steerResults[0]?.turnId).toBe(initialResult.turnId);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(requestBody(fetch, 1).input).toEqual([
      { role: "user", content: "user: initial input" },
      { role: "user", content: "user: queued steer input" },
    ]);
    await vi.waitFor(() => {
      expect(
        (
          setup.coordinator as unknown as {
            activeProtocolTurns: Map<string, unknown>;
          }
        ).activeProtocolTurns.size,
      ).toBe(0);
    });
    await setup.coordinator.shutdown();
  },
);

test.each(["owner", "worker"] as const)(
  "Protocol %s queue Steer batches two queued messages FIFO in one accepted turn",
  async (kind) => {
    dataRoot = await mkdtemp(
      join(tmpdir(), "ownerflow-protocol-two-queued-steer-"),
    );
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    let requestCount = 0;
    const fetch = vi
      .fn<ProtocolFetch>()
      .mockImplementation(async (_url, init) => {
        requestCount += 1;
        if (requestCount === 1) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    responseFrame("response.output_text.delta", {
                      delta: "initial partial",
                    }),
                  ),
                );
                init?.signal?.addEventListener("abort", () => {
                  controller.error(
                    new Error("Protocol request interrupted locally"),
                  );
                });
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return sse([
          responseFrame("response.output_text.delta", {
            delta: "both queued Steers received",
          }),
          responseFrame("response.completed", {
            response: { id: "two-queued-steer-response", status: "completed" },
          }),
        ]);
      });
    const setup = setupCoordinator(fetch);
    const worker =
      kind === "worker"
        ? setupProtocolWorker(setup, "two queued Worker steer instructions")
        : undefined;
    const targetId = worker?.id ?? setup.agent.id;
    const initial = setup.coordinator.sendMessage(targetId, {
      clientUserMessageId: "two-queued-initial",
      body: "initial user input",
      dispatchMode: "queue",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await expect(
      setup.coordinator.sendMessage(targetId, {
        clientUserMessageId: "queued-steer-one",
        body: "one",
        dispatchMode: "queue",
      }),
    ).resolves.toMatchObject({ outcome: "queued", queued: true });
    await expect(
      setup.coordinator.sendMessage(targetId, {
        clientUserMessageId: "queued-steer-two",
        body: "two",
        dispatchMode: "queue",
      }),
    ).resolves.toMatchObject({ outcome: "queued", queued: true });

    const results = await setup.coordinator.steerQueuedMessages(
      "agent",
      targetId,
      "project-a",
    );
    const initialResult = await initial;

    expect(results).toMatchObject([
      { accepted: true, clientUserMessageId: "queued-steer-one" },
      { accepted: true, clientUserMessageId: "queued-steer-two" },
    ]);
    expect(results[0]?.turnId).toBe(initialResult.turnId);
    expect(results[1]?.turnId).toBe(initialResult.turnId);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(requestBody(fetch, 1).input).toEqual([
      { role: "user", content: "user: initial user input" },
      { role: "user", content: "user: one" },
      { role: "user", content: "user: two" },
    ]);
    expect(
      setup.internals.persistedState.userMessageOutcomes
        ?.filter((outcome) =>
          ["queued-steer-one", "queued-steer-two"].includes(
            outcome.clientUserMessageId,
          ),
        )
        .map((outcome) => outcome.clientUserMessageId),
    ).toEqual(["queued-steer-one", "queued-steer-two"]);
    await setup.coordinator.shutdown();
  },
);

test.each(["owner", "worker"] as const)(
  "Protocol %s delayed public remove lock rejects same-turn batch Steer without provider submission",
  async (kind) => {
    dataRoot = await mkdtemp(
      join(tmpdir(), "ownerflow-protocol-delayed-remove-"),
    );
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const removeId = "remove-lock-queued-input";
    let removeEntered!: () => void;
    let releaseRemove!: () => void;
    const removeAtHost = new Promise<void>((resolve) => {
      removeEntered = resolve;
    });
    const removeGate = new Promise<void>((resolve) => {
      releaseRemove = resolve;
    });
    let finishInitial!: () => void;
    const fetch = vi.fn<ProtocolFetch>().mockImplementation(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              finishInitial = () => {
                controller.enqueue(
                  new TextEncoder().encode(
                    responseFrame("response.completed", {
                      response: {
                        id: "delayed-remove-initial",
                        status: "completed",
                      },
                    }),
                  ),
                );
                controller.close();
              };
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const setup = setupCoordinator(fetch);
    const worker =
      kind === "worker"
        ? setupProtocolWorker(setup, "delayed-remove Worker instructions")
        : undefined;
    const targetId = worker?.id ?? setup.agent.id;
    const initial = setup.internals.runProtocolAgentTurn({
      projectId: "project-a",
      agent: worker ?? setup.agent,
      clientUserMessageId: "delayed-remove-initial",
      body: "initial active turn",
      dispatchMode: "queue",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const queuedRecord: PersistedQueuedMessageV1 = {
      version: 1,
      clientUserMessageId: removeId,
      targetKind: "agent",
      targetId,
      projectId: "project-a",
      conversationId: worker?.conversationId ?? setup.agent.conversationId,
      threadId: worker?.threadId ?? setup.agent.threadId,
      body: "must be removed, never submitted",
      dispatchMode: "queue",
      requestedDispatchMode: "steer",
      createdAt: new Date().toISOString(),
    };
    setup.internals.persistedState.queuedMessages = [queuedRecord];
    (
      setup.coordinator as unknown as {
        messageDispatchController: {
          restoreQueuedAgentMessage(record: PersistedQueuedMessageV1): void;
        };
      }
    ).messageDispatchController.restoreQueuedAgentMessage(queuedRecord);
    const dispatchController = (
      setup.coordinator as unknown as {
        messageDispatchController: {
          host: {
            removeQueuedMessages(
              records: readonly PersistedQueuedMessageV1[],
            ): Promise<PersistedQueuedMessageV1[]>;
          };
        };
      }
    ).messageDispatchController;
    const originalRemove = dispatchController.host.removeQueuedMessages.bind(
      dispatchController.host,
    );
    dispatchController.host.removeQueuedMessages = async (records) => {
      removeEntered();
      await removeGate;
      return originalRemove(records);
    };
    const remove = setup.coordinator.removeQueuedMessage(
      "agent",
      targetId,
      removeId,
      "project-a",
    );
    await vi.waitFor(() => {
      const controller = (
        setup.coordinator as unknown as {
          messageDispatchController: {
            queuedMessageOperationsByTarget: Map<
              string,
              { kind: string; clientUserMessageId: string }
            >;
          };
        }
      ).messageDispatchController;
      expect(
        controller.queuedMessageOperationsByTarget.get(
          "agent:project-a:" + targetId,
        ),
      ).toMatchObject({
        kind: "remove",
        clientUserMessageId: removeId,
      });
    });
    await removeAtHost;

    await expect(
      setup.coordinator.steerQueuedMessages("agent", targetId, "project-a"),
    ).rejects.toThrow("Queued message operation is already in progress");
    expect(fetch).toHaveBeenCalledTimes(1);

    releaseRemove();
    await expect(remove).resolves.toMatchObject({ removed: true });
    finishInitial();
    expect(
      setup.internals.persistedState.queuedMessages?.some(
        (record) => record.clientUserMessageId === removeId,
      ),
    ).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    await setup.coordinator.shutdown();
    await expect(initial).resolves.toMatchObject({
      turnId: expect.any(String),
    });
  },
);

test("two-batch queue Steer keeps every submitted item recoverable after an uncertain provider result and never resends them", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-protocol-queue-steer-uncertain-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  let requestCount = 0;
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockImplementation(async (_url, init) => {
      requestCount += 1;
      if (requestCount === 1) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              init?.signal?.addEventListener("abort", () => {
                controller.error(
                  new Error("Protocol request interrupted locally"),
                );
              });
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return new Response(JSON.stringify({ error: { message: "uncertain" } }), {
        status: 500,
      });
    });
  const setup = setupCoordinator(fetch);
  const initial = setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "queue-steer-failure-initial",
    body: "initial input",
    dispatchMode: "queue",
  });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "queue-steer-failure-one",
    body: "first steered input",
    dispatchMode: "queue",
  });
  await setup.coordinator.sendMessage("owner-a", {
    clientUserMessageId: "queue-steer-failure-two",
    body: "second steered input",
    dispatchMode: "queue",
  });

  const steered = await setup.coordinator.steerQueuedMessages(
    "agent",
    "owner-a",
    "project-a",
  );
  await expect(initial).rejects.toThrow();

  expect(fetch).toHaveBeenCalledTimes(2);
  expect(steered.map((entry) => entry.clientUserMessageId)).toEqual([
    "queue-steer-failure-one",
    "queue-steer-failure-two",
  ]);
  expect(steered.every((entry) => !entry.accepted && entry.queued)).toBe(true);
  expect(
    setup.internals.persistedState.queuedMessages
      ?.filter((entry) =>
        ["queue-steer-failure-one", "queue-steer-failure-two"].includes(
          entry.clientUserMessageId,
        ),
      )
      .map((entry) => ({
        id: entry.clientUserMessageId,
        unknown: entry.outcomeUnknown,
        retry: entry.requiresRetry,
      })),
  ).toEqual([
    { id: "queue-steer-failure-one", unknown: true, retry: true },
    { id: "queue-steer-failure-two", unknown: true, retry: true },
  ]);
  await setup.coordinator.shutdown();
});

test("legacy Owner direct send still requires an App Server", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-legacy-no-app-server-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>();
  const setup = setupCoordinator(fetch);
  delete setup.internals.persistedState.projects[0]!.owners[0]!.runtimeKind;
  delete setup.internals.persistedState.projects[0]!.owners[0]!.protocolRef;

  await expect(
    setup.coordinator.sendMessage(
      "owner-a",
      { clientUserMessageId: "legacy-no-app-server", body: "legacy request" },
      { dispatchQueued: true },
    ),
  ).rejects.toThrow("App Server is not available");
  expect(fetch).not.toHaveBeenCalled();
});

test("Coordinator queued Protocol single and batch bodies are not rendered twice", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-queued-input-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.completed", {
          response: { id: "queued-single", status: "completed" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.completed", {
          response: { id: "queued-batch", status: "completed" },
        }),
      ]),
    );
  const setup = setupCoordinator(fetch);
  const queued = await queuedInput(setup);
  const ownerSender = { kind: "owner" as const, name: "Owner B" };
  const singleMember = { ...queued.record, sender: ownerSender };
  const single = {
    ...queued.input,
    body: renderMessageInput([singleMember]),
    sender: ownerSender,
    bodyAlreadyRendered: true,
    queuedBatch: {
      ...queued.input.queuedBatch!,
      members: [singleMember],
    },
  };
  await setup.internals.runProtocolAgentTurn(single);
  expect(requestBody(fetch).input).toBe("Owner Owner B: queued request");

  const workerMember = {
    ...queued.record,
    clientUserMessageId: "queued-worker-message",
    body: "worker request",
    sender: { kind: "worker" as const, name: "Worker B" },
  };
  const members = [singleMember, workerMember];
  const batch = {
    ...queued.input,
    body: renderMessageInput(members),
    sender: ownerSender,
    bodyAlreadyRendered: true,
    queuedBatch: {
      ...queued.input.queuedBatch!,
      members,
    },
  };
  await setup.internals.runProtocolAgentTurn(batch);
  const batchBody = JSON.parse(
    String(fetch.mock.calls[1]?.[1]?.body),
  ) as Record<string, unknown>;
  expect(batchBody.input).toBe(
    "Owner Owner B: queued request\n---\nWorker Worker B: worker request",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(queued.attempts).toHaveLength(2);
});

test("Coordinator Protocol instructions use the Owner renderer and Worker snapshot separately from input", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-instructions-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.completed", {
          response: { id: "owner-instructions", status: "completed" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      sse([
        responseFrame("response.completed", {
          response: { id: "worker-instructions", status: "completed" },
        }),
      ]),
    );
  const setup = setupCoordinator(fetch);
  setup.agent.prompt = "Selected Owner profile fixture";
  setup.internals.persistedState.projects[0]!.owners[0]!.prompt =
    setup.agent.prompt;
  const expectedOwnerInstructions = renderOwnerDeveloperInstruction({
    ownerName: setup.agent.name,
    resolvedProfilePrompt: setup.agent.prompt,
  });
  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: setup.agent,
    body: "owner question",
    clientUserMessageId: "owner-question",
    dispatchMode: "queue",
  });
  const ownerBody = JSON.parse(
    String(fetch.mock.calls[0]?.[1]?.body),
  ) as Record<string, unknown>;
  expect(ownerBody.instructions).toBe(expectedOwnerInstructions);
  expect(ownerBody.input).toBe("user: owner question");

  const workerInstructions = "Complete rendered Worker system snapshot";
  const worker = setupProtocolWorker(setup, workerInstructions);
  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: worker,
    body: "worker question",
    clientUserMessageId: "worker-question",
    dispatchMode: "queue",
  });
  const workerBody = JSON.parse(
    String(fetch.mock.calls[1]?.[1]?.body),
  ) as Record<string, unknown>;
  expect(workerBody.instructions).toBe(workerInstructions);
  expect(workerBody.input).toBe("user: worker question");
});

test("Coordinator omits an empty persisted Worker instruction snapshot", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-protocol-empty-instructions-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    sse([
      responseFrame("response.completed", {
        response: { id: "empty-worker-instructions", status: "completed" },
      }),
    ]),
  );
  const setup = setupCoordinator(fetch);
  const worker = setupProtocolWorker(setup, "");
  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: worker,
    body: "worker question",
    clientUserMessageId: "worker-question",
    dispatchMode: "queue",
  });

  expect(requestBody(fetch)).not.toHaveProperty("instructions");
});

test.each([
  ["direct", 400, "rejected"],
  ["direct", 500, "uncertain"],
  ["direct", 0, "uncertain"],
  ["queued", 400, "rejected"],
  ["queued", 500, "uncertain"],
  ["queued", 0, "uncertain"],
] as const)(
  "Coordinator %s sends preserve Protocol outcome %s",
  async (mode, status, outcome) => {
    dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-outcome-"));
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const fetch = vi.fn<ProtocolFetch>();
    if (status === 0) {
      fetch.mockRejectedValue(new Error("socket reset before headers"));
    } else {
      fetch.mockResolvedValue(
        new Response(
          JSON.stringify({ error: { message: "provider failure" } }),
          {
            status,
            headers: { "content-type": "application/json" },
          },
        ),
      );
    }
    const setup = setupCoordinator(fetch);
    const queued = await queuedInput(setup);
    const input =
      mode === "queued"
        ? queued.input
        : {
            projectId: "project-a",
            agent: setup.agent,
            body: "direct request",
            clientUserMessageId: "direct-client-message",
            dispatchMode: "queue" as const,
          };

    const error = await setup.internals
      .runProtocolAgentTurn(input)
      .catch((value) => value);

    expect(error).toBeInstanceOf(AppServerRequestError);
    expect((error as AppServerRequestError).requestOutcome).toBe(outcome);
    expect(setup.internals.state.projects[0]?.agents[0]?.status).toBe("Idle");
    if (mode === "queued") {
      expect(queued.attempts).toHaveLength(1);
      expect(queued.attempts[0]?.wireRequestId).toBe("wire-attempt");
    }
  },
);

test.each(["direct", "queued"] as const)(
  "Coordinator %s treats a 2xx SSE stream failure as accepted and failed terminal",
  async (mode) => {
    dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-outcome-"));
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
      sse([
        responseFrame("response.created", {
          response: { id: "accepted-response", status: "in_progress" },
        }),
        responseFrame("response.output_text.delta", {
          delta: "partial answer",
        }),
      ]),
    );
    const setup = setupCoordinator(fetch);
    const queued = await queuedInput(setup);
    const result = await setup.internals.runProtocolAgentTurn(
      mode === "queued"
        ? queued.input
        : {
            projectId: "project-a",
            agent: setup.agent,
            body: "direct request",
            clientUserMessageId: "direct-client-message",
            dispatchMode: "queue",
          },
    );
    expect(result.turnId).toContain("protocol-turn-");
    if (mode === "queued") {
      expect(queued.attempts).toHaveLength(1);
    }
    const updated = setup.internals.state.projects[0]?.agents[0];
    expect(updated?.status).toBe("Error");
    expect(updated?.runtimeError).toContain("SSE stream ended");
  },
);

test("Coordinator keeps provider credentials out of the surfaced rejection", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-outcome-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    new Response(
      JSON.stringify({
        error: {
          message:
            "Rejected test-provider-key; Authorization: Bearer private-token-value",
          code: "invalid_api_key",
        },
      }),
      { status: 401, headers: { "content-type": "application/json" } },
    ),
  );
  const setup = setupCoordinator(fetch);
  const error = await setup.internals
    .runProtocolAgentTurn({
      projectId: "project-a",
      agent: setup.agent,
      body: "direct request",
      clientUserMessageId: "direct-client-message",
      dispatchMode: "queue",
    })
    .catch((value) => value);

  expect(error).toBeInstanceOf(AppServerRequestError);
  expect((error as Error).message).toContain("Rejected");
  expect(JSON.stringify(error)).not.toContain("test-provider-key");
  expect(JSON.stringify(error)).not.toContain("private-token-value");
  const persisted =
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef;
  expect(JSON.stringify(persisted)).not.toContain("test-provider-key");
  expect(JSON.stringify(persisted)).not.toContain("private-token-value");
});

test("Coordinator persists only a redacted accepted terminal provider error", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-outcome-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    sse([
      responseFrame("response.completed", {
        response: {
          id: "accepted-error-response",
          status: "failed",
          error: {
            message:
              "Request failed for test-provider-key; Authorization: Bearer private-token-value",
            code: "rate_limit_exceeded",
          },
        },
      }),
    ]),
  );
  const setup = setupCoordinator(fetch);
  await setup.internals.runProtocolAgentTurn({
    projectId: "project-a",
    agent: setup.agent,
    body: "direct request",
    clientUserMessageId: "direct-client-message",
    dispatchMode: "queue",
  });

  const updated = setup.internals.state.projects[0]?.agents[0];
  const persisted = setup.internals.persistedState;
  expect(updated?.runtimeError).toContain("Request failed");
  expect(JSON.stringify(updated)).not.toContain("test-provider-key");
  expect(JSON.stringify(updated)).not.toContain("private-token-value");
  expect(JSON.stringify(persisted)).not.toContain("test-provider-key");
  expect(JSON.stringify(persisted)).not.toContain("private-token-value");
});

test.each(["direct", "queued"] as const)(
  "initial accepted %s response stays accepted when ref persistence fails and fences the session",
  async (mode) => {
    dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-ref-failure-"));
    vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
    const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
      sse([
        responseFrame("response.completed", {
          response: {
            id: "initial-accepted-response",
            status: "completed",
            provider_debug: {
              raw_error:
                "test-provider-key; Authorization: Bearer private-token-value",
            },
          },
        }),
      ]),
    );
    let writes = 0;
    const setup = setupCoordinator(fetch, async () => {
      writes += 1;
      if (writes === 1) throw new Error("injected ref persistence failure");
    });
    const queued = await queuedInput(setup);
    const refWithOpaqueState = {
      ...setup.ref,
      providerState: { opaqueContinuation: { checkpoint: "keep-me" } },
    };
    setup.internals.protocolRuntime.resumeSession(
      refWithOpaqueState,
      "gpt-test",
    );
    setup.internals.persistedState.projects[0]!.owners[0]!.protocolRef =
      refWithOpaqueState;
    const input =
      mode === "queued"
        ? queued.input
        : {
            projectId: "project-a",
            agent: setup.agent,
            body: "accepted request",
            clientUserMessageId: "accepted-client-message",
            dispatchMode: "queue" as const,
          };

    const result = await setup.internals.runProtocolAgentTurn(input);

    expect(result.turnId).toContain("protocol-turn-");
    expect(setup.internals.state.projects[0]?.agents[0]?.status).toBe(
      "Recovery failed",
    );
    expect(writes).toBe(2);
    if (mode === "queued") expect(queued.attempts).toHaveLength(1);
    const failedRef =
      setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef;
    expect(failedRef?.metadata?.coordinatorStatus).toBe(
      "ref-persistence-failed",
    );
    expect(failedRef?.responseId).toBe("initial-accepted-response");
    expect(failedRef?.continuationId).toBe("initial-accepted-response");
    expect(failedRef?.providerState).toMatchObject({
      opaqueContinuation: { checkpoint: "keep-me" },
    });
    expect(failedRef?.providerState).not.toHaveProperty("lastResponse");
    expect(JSON.stringify(failedRef)).not.toContain("test-provider-key");
    expect(JSON.stringify(failedRef)).not.toContain("private-token-value");
    const retryInput =
      mode === "queued"
        ? queued.input
        : {
            projectId: "project-a",
            agent: setup.agent,
            body: "do not resend",
            clientUserMessageId: "next-client-message",
            dispatchMode: "queue" as const,
          };
    await expect(
      setup.internals.runProtocolAgentTurn(retryInput),
    ).rejects.toThrow("latest session ref was not persisted");
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

test("tool-result checkpoint write failure fences before provider continuation and never resends the command", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-ref-failure-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const commandCount = join(dataRoot, "command-count.txt");
  const callId = "provider-call-once";
  const fetch = vi
    .fn<ProtocolFetch>()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "response-with-tool",
          status: "requires_action",
          required_action: {
            type: "submit_tool_outputs",
            submit_tool_outputs: {
              tool_calls: [
                {
                  id: callId,
                  type: "function",
                  function: {
                    name: "exec_command",
                    arguments: JSON.stringify({
                      cmd: `printf x >> '${commandCount}'`,
                    }),
                  },
                },
              ],
            },
          },
        }),
        { headers: { "content-type": "application/json" } },
      ),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "accepted-continuation",
          status: "completed",
        }),
        { headers: { "content-type": "application/json" } },
      ),
    );
  let writes = 0;
  let signalRefFailure!: () => void;
  let signalMarkerWrite!: () => void;
  const continuationRefFailed = new Promise<void>((resolve) => {
    signalRefFailure = resolve;
  });
  const markerWriteFinished = new Promise<void>((resolve) => {
    signalMarkerWrite = resolve;
  });
  const setup = setupCoordinator(fetch, async () => {
    writes += 1;
    if (writes === 2) {
      signalRefFailure();
      throw new Error("injected continuation ref failure");
    }
    if (writes === 3) signalMarkerWrite();
  });
  const queued = await queuedInput(setup);

  const result = await setup.internals.runProtocolAgentTurn(queued.input);
  await continuationRefFailed;
  await markerWriteFinished;

  expect(result.turnId).toContain("protocol-turn-");
  expect(queued.attempts).toHaveLength(1);
  expect(writes).toBe(3);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await readFile(commandCount, "utf8")).toBe("x");
  expect(writes).toBe(3);
  expect(setup.internals.state.projects[0]?.agents[0]?.status).toBe(
    "Recovery failed",
  );
  const failedRef =
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef;
  expect(failedRef?.metadata?.coordinatorStatus).toBe("ref-persistence-failed");
  expect(() =>
    setup.internals.protocolRuntime.resumeSession(failedRef!, "gpt-test"),
  ).toThrow("latest session ref was not persisted");
  const restartedCoordinator = setupCoordinator(fetch);
  expect(() =>
    restartedCoordinator.internals.protocolRuntime.resumeSession(
      failedRef!,
      "gpt-test",
    ),
  ).toThrow("latest session ref was not persisted");
  await expect(
    setup.internals.runProtocolAgentTurn(queued.input),
  ).rejects.toThrow("latest session ref was not persisted");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await readFile(commandCount, "utf8")).toBe("x");
});

test("an unavailable state writer keeps the active Coordinator fenced despite marker failure", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-protocol-ref-failure-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const fetch = vi.fn<ProtocolFetch>().mockResolvedValue(
    sse([
      responseFrame("response.completed", {
        response: { id: "accepted-response", status: "completed" },
      }),
    ]),
  );
  let writes = 0;
  const setup = setupCoordinator(fetch, async () => {
    writes += 1;
    throw new Error("injected durable store outage");
  });
  const queued = await queuedInput(setup);

  const result = await setup.internals.runProtocolAgentTurn(queued.input);

  expect(result.turnId).toContain("protocol-turn-");
  expect(setup.internals.state.projects[0]?.agents[0]?.status).toBe(
    "Recovery failed",
  );
  expect(
    setup.internals.persistedState.projects[0]?.owners[0]?.protocolRef?.metadata
      ?.coordinatorStatus,
  ).toBeUndefined();
  expect(writes).toBe(3);
  expect(setup.internals.persistedState.queuedMessages?.[0]).toMatchObject({
    outcomeUnknown: true,
    error:
      "Protocol session ref persistence failed; recovery is required before retrying",
  });
  const target = {
    kind: "agent" as const,
    projectId: "project-a",
    agentId: setup.agent.id,
  };
  expect(setup.internals.getMessageDispatchReadiness(target)).toMatchObject({
    ready: false,
    gate: "protocol-ref-unavailable",
  });
  expect(
    setup.internals.getMessageDispatchRetryReadiness(target, queued.record),
  ).toMatchObject({ ready: false });
  const staleRef =
    setup.internals.persistedState.projects[0]!.owners[0]!.protocolRef!;
  expect(() =>
    setup.internals.protocolRuntime.resumeSession(staleRef, "gpt-test"),
  ).toThrow("latest session ref was not persisted");
  await expect(
    setup.internals.runProtocolAgentTurn(queued.input),
  ).rejects.toThrow("latest session ref was not persisted");
  expect(fetch).toHaveBeenCalledTimes(1);
});
