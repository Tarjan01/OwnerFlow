import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PersistedOwnerV1,
  PersistedQueuedMessageV1,
  PersistedStateV1,
  PersistedTemporarySessionV1,
  PersistedUserMessageAttemptV1,
  PersistedUserMessageOutcomeV1,
} from "@ownerflow/shared";
import {
  createOpenAIResponsesProtocol,
  type ProtocolFetch,
} from "@ownerflow/agent-protocol";
import { afterEach, expect, test, vi } from "vitest";
import { Coordinator, type AppServerTransport } from "./coordinator";
import type { ProjectTrustStore } from "./project/lifecycle";
import { temporarySessionScratchPath } from "./support/paths";

const PROJECT_ID = "project-mixed-runtime";
const READY_PROTOCOL_OWNER_ID = "owner-protocol-ready";
const FENCED_PROTOCOL_OWNER_ID = "owner-protocol-fenced";
const LEGACY_OWNER_ID = "owner-appserver-ready";
const LEGACY_ACCEPTED_OWNER_ID = "owner-appserver-accepted";
const LEGACY_UNCERTAIN_OWNER_ID = "owner-appserver-uncertain";
const TEMPORARY_ID = "temporary-old-session";
const ACCEPTED_MESSAGE_ID = "accepted-before-native";
const PROTOCOL_QUEUE_ID = "protocol-queued-before-native";
const LEGACY_QUEUE_ID = "legacy-queued-before-native";
const TEMPORARY_QUEUE_ID = "temporary-queued-before-native";
const UNCERTAIN_QUEUE_ID = "legacy-uncertain-before-native";
const FENCED_QUEUE_ID = "protocol-fenced-before-native";

let dataRoot = "";

afterEach(async () => {
  vi.unstubAllEnvs();
  if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  dataRoot = "";
});

function sseResponse(responseId: string): Response {
  const frames = [
    `event: response.created\ndata: ${JSON.stringify({
      type: "response.created",
      response: { id: responseId, status: "in_progress" },
    })}\n\n`,
    `event: response.output_text.delta\ndata: ${JSON.stringify({
      type: "response.output_text.delta",
      delta: "Synthetic completion",
    })}\n\n`,
    `event: response.completed\ndata: ${JSON.stringify({
      type: "response.completed",
      response: { id: responseId, status: "completed" },
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(frames, {
    headers: { "content-type": "text/event-stream" },
  });
}

async function createSyntheticRepository(): Promise<{
  repoRoot: string;
  git(args: string[]): string;
}> {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-mixed-message-flow-"));
  const repoRoot = join(dataRoot, "repo");
  await mkdir(repoRoot);
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: dataRoot,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    }).trim();
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Synthetic Test"]);
  git(["config", "user.email", "synthetic@example.invalid"]);
  execFileSync(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--allow-empty",
      "-m",
      "fixture",
    ],
    {
      cwd: repoRoot,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: dataRoot,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    },
  );
  return { repoRoot, git };
}

function protocolRef(runtimeId: string, fenced = false) {
  return {
    version: 1 as const,
    runtimeId,
    sessionId: runtimeId + "-session",
    provider: "openai-responses" as const,
    ...(fenced
      ? { metadata: { coordinatorStatus: "ref-persistence-failed" } }
      : {}),
  };
}

function owner(
  id: string,
  runtime: "protocol" | "app-server",
): PersistedOwnerV1 {
  return {
    id,
    clientCreateOwnerId: "create-" + id,
    name: id,
    prompt: "Synthetic prompt",
    model: runtime === "protocol" ? "fixture-model" : "legacy-model",
    effort: runtime === "protocol" ? "low" : undefined,
    branch: "main",
    worktreePath: join(dataRoot, "repo"),
    threadId: "thread-" + id,
    ...(runtime === "protocol"
      ? {
          runtimeKind: "protocol" as const,
          protocolRef: protocolRef(
            "runtime-" + id,
            id === FENCED_PROTOCOL_OWNER_ID,
          ),
        }
      : {}),
  };
}

function queuedAgentMessage(
  targetId: string,
  clientUserMessageId: string,
  body: string,
  values: {
    acceptedTurnId?: string;
    latestAttemptId?: string;
    error?: string;
  } = {},
): PersistedQueuedMessageV1 {
  return {
    version: 1,
    clientUserMessageId,
    targetKind: "agent",
    targetId,
    projectId: PROJECT_ID,
    conversationId: targetId + "-conversation",
    threadId: "thread-" + targetId,
    body,
    dispatchMode: "queue",
    requestedDispatchMode: "queue",
    createdAt: "2026-12-24T00:00:00.000Z",
    ...(values.acceptedTurnId
      ? {
          acceptedTurnId: values.acceptedTurnId,
          acceptedAt: "2026-12-24T00:00:01.000Z",
        }
      : {}),
    ...(values.latestAttemptId
      ? { latestAttemptId: values.latestAttemptId }
      : {}),
    ...(values.error
      ? { requiresRetry: true, outcomeUnknown: true, error: values.error }
      : {}),
  };
}

function acceptedAttempt(
  record: PersistedQueuedMessageV1,
): PersistedUserMessageAttemptV1 {
  return {
    version: 1,
    wireRequestId: record.latestAttemptId!,
    targetKind: "agent",
    targetId: record.targetId,
    projectId: PROJECT_ID,
    conversationId: record.conversationId,
    threadId: record.threadId,
    inputText: "user: " + record.body,
    members: [
      {
        clientUserMessageId: record.clientUserMessageId,
        body: record.body,
        dispatchMode: "queue",
        requestedDispatchMode: "queue",
        createdAt: record.createdAt,
      },
    ],
    createdAt: "2026-12-24T00:00:00.000Z",
  };
}

function acceptedOutcome(
  record: PersistedQueuedMessageV1,
): PersistedUserMessageOutcomeV1 {
  return {
    version: 1,
    clientUserMessageId: record.clientUserMessageId,
    targetKind: "agent",
    targetId: record.targetId,
    projectId: PROJECT_ID,
    body: record.body,
    dispatchMode: "queue",
    requestedDispatchMode: "queue",
    outcome: "accepted",
    turnId: record.acceptedTurnId,
    createdAt: record.createdAt,
    acceptedAt: record.acceptedAt,
    latestAttemptId: record.latestAttemptId,
  };
}

function createInitialState(repoRoot: string): PersistedStateV1 {
  const accepted = queuedAgentMessage(
    LEGACY_ACCEPTED_OWNER_ID,
    ACCEPTED_MESSAGE_ID,
    "Already accepted before native startup",
    {
      acceptedTurnId: "turn-already-accepted",
      latestAttemptId: "attempt-already-accepted",
    },
  );
  const protocolQueued = queuedAgentMessage(
    READY_PROTOCOL_OWNER_ID,
    PROTOCOL_QUEUE_ID,
    "Deliver the native queued Protocol message",
  );
  const legacyQueued = queuedAgentMessage(
    LEGACY_OWNER_ID,
    LEGACY_QUEUE_ID,
    "Deliver the retained App Server message",
  );
  const temporaryQueued: PersistedQueuedMessageV1 = {
    version: 1,
    clientUserMessageId: TEMPORARY_QUEUE_ID,
    targetKind: "temporary-session",
    targetId: TEMPORARY_ID,
    conversationId: TEMPORARY_ID + "-conversation",
    threadId: "thread-temporary",
    body: "Keep the old Temporary queue asleep in native mode",
    dispatchMode: "queue",
    requestedDispatchMode: "queue",
    createdAt: "2026-12-24T00:00:00.000Z",
  };
  const uncertain = queuedAgentMessage(
    LEGACY_UNCERTAIN_OWNER_ID,
    UNCERTAIN_QUEUE_ID,
    "Do not automatically retry this uncertain message",
    { error: "Previous request outcome is unknown" },
  );
  const fenced = queuedAgentMessage(
    FENCED_PROTOCOL_OWNER_ID,
    FENCED_QUEUE_ID,
    "Do not send behind a fenced Protocol session",
    { error: "Protocol session ref persistence failed" },
  );
  const owners = [
    owner(READY_PROTOCOL_OWNER_ID, "protocol"),
    owner(FENCED_PROTOCOL_OWNER_ID, "protocol"),
    owner(LEGACY_OWNER_ID, "app-server"),
    owner(LEGACY_ACCEPTED_OWNER_ID, "app-server"),
    owner(LEGACY_UNCERTAIN_OWNER_ID, "app-server"),
  ];
  const temporary: PersistedTemporarySessionV1 = {
    id: TEMPORARY_ID,
    clientCreateTemporarySessionId: "create-temporary-old-session",
    title: "Old Temporary session",
    threadId: "thread-temporary",
    scratchPath: temporarySessionScratchPath(TEMPORARY_ID),
    presetKind: "owner",
    presetId: "owner-profile",
    model: "legacy-model",
    permissions: { network: false, localRead: true, localWrite: true },
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: "2026-12-24T00:00:00.000Z",
    open: true,
    developerInstructions: "Synthetic Temporary instructions",
  };
  return {
    version: 1,
    activeProjectId: PROJECT_ID,
    projects: [
      {
        id: PROJECT_ID,
        name: "Mixed synthetic project",
        repoRoot,
        gitCommonDir: join(repoRoot, ".git"),
        open: true,
        baseCommit: "synthetic-head",
        defaultBranch: "main",
        importedAt: "2026-12-24T00:00:00.000Z",
        trust: "trusted",
        owners,
      },
    ],
    temporarySessions: [temporary],
    queuedMessages: [
      protocolQueued,
      accepted,
      legacyQueued,
      uncertain,
      fenced,
      temporaryQueued,
    ],
    userMessageAttempts: [acceptedAttempt(accepted)],
    userMessageOutcomes: [acceptedOutcome(accepted)],
  };
}

const modelCapabilities = JSON.stringify({
  "fixture-model": {
    contextWindowTokens: 128_000,
    outputReserveTokens: 8_000,
    supportedReasoningEfforts: ["low"],
    defaultReasoningEffort: "low",
  },
});

function syntheticTrustStore(repoRoot: string): ProjectTrustStore {
  return {
    isTrustedRoot: async (root) => root === repoRoot,
    trustRoot: async () => undefined,
  };
}

function waitUntil(check: () => void): Promise<void> {
  return vi.waitFor(check, { timeout: 3_000, interval: 10 });
}

test("mixed native and App Server restarts preserve queue identity and only dispatch eligible targets", async () => {
  const { repoRoot } = await createSyntheticRepository();
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  await mkdir(temporarySessionScratchPath(TEMPORARY_ID), { recursive: true });
  const initialState = createInitialState(repoRoot);
  const nativeWrites: PersistedStateV1[] = [];
  const nativeFetch = vi
    .fn<ProtocolFetch>()
    .mockImplementation(async () => sseResponse("native-accepted-response"));
  const createAppServerInNative = vi.fn((): AppServerTransport => {
    throw new Error("native startup must not construct App Server");
  });
  const nativeCoordinator = new Coordinator({
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-native-key",
      OWNERFLOW_MODEL_CAPABILITIES: modelCapabilities,
    },
    createProtocol: (options) => createOpenAIResponsesProtocol(options),
    protocolFetch: nativeFetch,
    createAppServer: createAppServerInNative,
    nativeTrustStore: syntheticTrustStore(repoRoot),
    persistedStateReader: async () => structuredClone(initialState),
    persistedStateWriter: async (state) => {
      nativeWrites.push(structuredClone(state));
    },
  });
  (
    nativeCoordinator as unknown as {
      ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
    }
  ).ensureProjectDefaultBranch = async () => true;

  await nativeCoordinator.start();
  expect(createAppServerInNative).not.toHaveBeenCalled();
  await waitUntil(() => expect(nativeWrites.length).toBeGreaterThan(0));
  const nativeState = nativeWrites.at(-1)!;
  expect(
    nativeState.queuedMessages?.map((record) => record.clientUserMessageId),
  ).toEqual(
    expect.arrayContaining([
      PROTOCOL_QUEUE_ID,
      LEGACY_QUEUE_ID,
      UNCERTAIN_QUEUE_ID,
      FENCED_QUEUE_ID,
      TEMPORARY_QUEUE_ID,
    ]),
  );
  expect(
    nativeState.queuedMessages?.map((record) => record.clientUserMessageId),
  ).not.toContain(ACCEPTED_MESSAGE_ID);

  const protocolTrigger = await nativeCoordinator.sendMessage(
    READY_PROTOCOL_OWNER_ID,
    {
      clientUserMessageId: "native-public-trigger",
      body: "Trigger eligible saved queue through the Coordinator API",
      dispatchMode: "queue",
    },
  );
  expect(protocolTrigger.accepted).toBe(true);
  await waitUntil(() => {
    const state = nativeWrites.at(-1);
    expect(nativeFetch).toHaveBeenCalledTimes(1);
    expect(
      state?.userMessageOutcomes?.some(
        (outcome) => outcome.clientUserMessageId === PROTOCOL_QUEUE_ID,
      ),
    ).toBe(true);
  });
  const nativeRequestBody = String(nativeFetch.mock.calls[0]?.[1]?.body);
  expect(nativeRequestBody).toContain(
    "Deliver the native queued Protocol message",
  );
  expect(nativeRequestBody).toContain(
    "Trigger eligible saved queue through the Coordinator API",
  );
  const nativeFinalState = nativeWrites.at(-1)!;
  expect(
    nativeFinalState.queuedMessages?.map(
      (record) => record.clientUserMessageId,
    ),
  ).toEqual(
    expect.arrayContaining([
      UNCERTAIN_QUEUE_ID,
      FENCED_QUEUE_ID,
      LEGACY_QUEUE_ID,
      TEMPORARY_QUEUE_ID,
    ]),
  );
  expect(
    nativeFinalState.queuedMessages?.map(
      (record) => record.clientUserMessageId,
    ),
  ).not.toContain(ACCEPTED_MESSAGE_ID);
  expect(nativeFinalState.userMessageOutcomes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        clientUserMessageId: ACCEPTED_MESSAGE_ID,
        targetId: LEGACY_ACCEPTED_OWNER_ID,
      }),
      expect.objectContaining({
        clientUserMessageId: PROTOCOL_QUEUE_ID,
        targetId: READY_PROTOCOL_OWNER_ID,
      }),
      expect.objectContaining({
        clientUserMessageId: "native-public-trigger",
        targetId: READY_PROTOCOL_OWNER_ID,
      }),
    ]),
  );
  expect(
    nativeFinalState.userMessageOutcomes?.filter(
      (outcome) => outcome.clientUserMessageId === PROTOCOL_QUEUE_ID,
    ),
  ).toHaveLength(1);
  expect(nativeFinalState.userMessageAttempts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        targetKind: "agent",
        targetId: READY_PROTOCOL_OWNER_ID,
        members: expect.arrayContaining([
          expect.objectContaining({ clientUserMessageId: PROTOCOL_QUEUE_ID }),
          expect.objectContaining({
            clientUserMessageId: "native-public-trigger",
          }),
        ]),
      }),
    ]),
  );
  const nativeTemporary = nativeCoordinator
    .snapshot()
    .temporarySessions?.find((session) => session.id === TEMPORARY_ID);
  expect(nativeTemporary?.threadId).toBe("thread-temporary");
  await nativeCoordinator.shutdown();

  const appServerCalls: Array<{ method: string; params: unknown }> = [];
  const appServer: AppServerTransport = {
    initialize: async () => undefined,
    request: async <T = unknown>(
      method: string,
      params: unknown,
    ): Promise<T> => {
      appServerCalls.push({ method, params });
      if (method === "account/read") {
        return { requiresOpenaiAuth: false } as T;
      }
      if (method === "model/list") return { data: [] } as T;
      if (method === "thread/resume") {
        const threadId = (params as { threadId: string }).threadId;
        return {
          thread: { id: threadId, status: { type: "idle" }, turns: [] },
          sandbox: { type: "workspaceWrite", writableRoots: [repoRoot] },
        } as T;
      }
      if (method === "turn/start") {
        return {
          turn: {
            id: "legacy-accepted-turn",
            status: "inProgress",
            items: [],
          },
        } as T;
      }
      throw new Error("Unexpected synthetic App Server request " + method);
    },
    notify: async () => undefined,
    respond: async () => undefined,
    reject: async () => undefined,
    stop: () => undefined,
  };
  const defaultWrites: PersistedStateV1[] = [];
  const defaultFetch = vi
    .fn<ProtocolFetch>()
    .mockImplementation(async () =>
      sseResponse("unexpected-default-protocol-send"),
    );
  const defaultCoordinator = new Coordinator({
    runtimeKind: "app-server",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-default-protocol-key",
      OWNERFLOW_MODEL_CAPABILITIES: modelCapabilities,
    },
    createProtocol: (options) => createOpenAIResponsesProtocol(options),
    protocolFetch: defaultFetch,
    createAppServer: () => appServer,
    persistedStateReader: async () => structuredClone(nativeFinalState),
    persistedStateWriter: async (state) => {
      defaultWrites.push(structuredClone(state));
    },
  });
  (
    defaultCoordinator as unknown as {
      ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
    }
  ).ensureProjectDefaultBranch = async () => true;

  await defaultCoordinator.start();
  const resumedThreads = appServerCalls
    .filter((call) => call.method === "thread/resume")
    .map((call) => (call.params as { threadId: string }).threadId);
  expect(resumedThreads).toEqual(
    expect.arrayContaining([
      "thread-" + LEGACY_OWNER_ID,
      "thread-" + LEGACY_ACCEPTED_OWNER_ID,
      "thread-" + LEGACY_UNCERTAIN_OWNER_ID,
      "thread-temporary",
    ]),
  );
  expect(resumedThreads).not.toContain("thread-" + READY_PROTOCOL_OWNER_ID);
  expect(resumedThreads).not.toContain("thread-" + FENCED_PROTOCOL_OWNER_ID);

  const appServerTrigger = await defaultCoordinator.sendMessage(
    LEGACY_OWNER_ID,
    {
      clientUserMessageId: "default-public-trigger",
      body: "Trigger retained App Server queue through the Coordinator API",
      dispatchMode: "queue",
    },
  );
  expect(appServerTrigger.accepted).toBe(true);
  await waitUntil(() => {
    const state = defaultWrites.at(-1);
    expect(
      state?.userMessageOutcomes?.some(
        (outcome) => outcome.clientUserMessageId === LEGACY_QUEUE_ID,
      ),
    ).toBe(true);
    expect(
      state?.userMessageOutcomes?.some(
        (outcome) => outcome.clientUserMessageId === "default-public-trigger",
      ),
    ).toBe(true);
  });

  const replay = await defaultCoordinator.sendMessage(READY_PROTOCOL_OWNER_ID, {
    clientUserMessageId: PROTOCOL_QUEUE_ID,
    body: "Deliver the native queued Protocol message",
    dispatchMode: "queue",
  });
  expect(replay).toMatchObject({
    accepted: true,
    clientUserMessageId: PROTOCOL_QUEUE_ID,
    outcome: "accepted",
    queued: false,
  });

  const previousAcceptedReplay = await defaultCoordinator.sendMessage(
    LEGACY_ACCEPTED_OWNER_ID,
    {
      clientUserMessageId: ACCEPTED_MESSAGE_ID,
      body: "Already accepted before native startup",
      dispatchMode: "queue",
    },
  );
  expect(previousAcceptedReplay).toMatchObject({
    accepted: true,
    clientUserMessageId: ACCEPTED_MESSAGE_ID,
    outcome: "accepted",
    queued: false,
  });
  expect(defaultFetch).not.toHaveBeenCalled();

  const defaultFinalState = defaultWrites.at(-1)!;
  expect(
    defaultFinalState.userMessageOutcomes?.filter(
      (outcome) => outcome.clientUserMessageId === PROTOCOL_QUEUE_ID,
    ),
  ).toHaveLength(1);
  expect(defaultFinalState.userMessageOutcomes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        clientUserMessageId: LEGACY_QUEUE_ID,
        targetId: LEGACY_OWNER_ID,
      }),
      expect.objectContaining({
        clientUserMessageId: "default-public-trigger",
        targetId: LEGACY_OWNER_ID,
      }),
    ]),
  );
  expect(
    defaultFinalState.queuedMessages?.map(
      (record) => record.clientUserMessageId,
    ),
  ).toEqual(
    expect.arrayContaining([
      UNCERTAIN_QUEUE_ID,
      FENCED_QUEUE_ID,
      TEMPORARY_QUEUE_ID,
    ]),
  );
  expect(
    appServerCalls.filter((call) => call.method === "turn/start"),
  ).toHaveLength(1);
  expect(
    defaultFinalState.userMessageOutcomes?.filter(
      (outcome) => outcome.clientUserMessageId === LEGACY_QUEUE_ID,
    ),
  ).toHaveLength(1);
  const appServerTurnRequest = appServerCalls.find(
    (call) => call.method === "turn/start",
  );
  expect(JSON.stringify(appServerTurnRequest?.params)).toContain(
    "Deliver the retained App Server message",
  );
  expect(defaultFetch).not.toHaveBeenCalled();
  await defaultCoordinator.shutdown();
});
