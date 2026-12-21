import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PersistedTemporarySessionV1,
  TemporarySession,
} from "@ownerflow/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  TemporarySessionController,
  type TemporaryAppServerLease,
  type TemporarySessionControllerHost,
} from "./controller";
import { resolveTemporarySessionPolicy } from "./policy";
import { temporarySessionScratchPath } from "../support/paths";

let dataDirectory: string;

beforeEach(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-temporary-base-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  if (dataDirectory) {
    await rm(dataDirectory, { recursive: true, force: true });
  }
});

function fixture(open: boolean, threadId = "thread-existing") {
  const sessionId = "temporary-a";
  const scratchPath = temporarySessionScratchPath(sessionId);
  const permissions = { network: false, localRead: true, localWrite: true };
  const persisted: PersistedTemporarySessionV1 = {
    id: sessionId,
    clientCreateTemporarySessionId: "create-temporary-a",
    title: "Temporary session",
    ...(threadId ? { threadId } : {}),
    scratchPath,
    presetKind: "owner",
    presetId: "owner-profile",
    model: "gpt-5",
    effort: "medium",
    permissions,
    effectivePolicy: resolveTemporarySessionPolicy(permissions, scratchPath),
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    open,
    developerInstructions: "Saved temporary prompt",
  };
  const appServer = {
    request: vi.fn(async (method: string) => ({
      thread: {
        id: method === "thread/start" ? "thread-new" : threadId,
        status: { type: "idle" },
        turns: [],
      },
      sandbox: {
        type: "workspaceWrite",
        writableRoots: [scratchPath],
      },
    })),
    isCurrent: () => true,
  } satisfies TemporaryAppServerLease;
  let session: TemporarySession;
  const host = {
    getTemporarySessionById: () => session,
    getPersistedTemporarySessionById: () => persisted,
    updateTemporarySession: (
      _sessionId: string,
      patch: Partial<TemporarySession>,
    ) => {
      session = { ...session, ...patch };
      return session;
    },
    updatePersistedTemporarySession: vi.fn(async () => undefined),
    acquireAppServer: async () => appServer,
    isShuttingDown: () => false,
    assertAcceptingRequests: () => undefined,
    getActiveTurnId: () => undefined,
    projectUserMessageEcho: (_id: string, item: never) => [item],
    removeTemporaryConversationItem: () => undefined,
    emitTemporaryHistoryReplaced: () => undefined,
    queue: { listQueuedMessages: () => [] },
    now: () => new Date("2026-12-22T00:00:00.000Z"),
  } as unknown as TemporarySessionControllerHost;
  const controller = new TemporarySessionController(host);
  session = controller.createSessionSnapshot(persisted);
  return { appServer, controller, host, persisted, session: () => session };
}

test("Temporary thread start includes empty base instructions and keeps session settings", async () => {
  const setup = fixture(true, "");
  const bootstrap = (
    setup.controller as unknown as {
      bootstrapThread: (
        sessionId: string,
        session: TemporarySession,
        persisted: PersistedTemporarySessionV1,
        lease: TemporaryAppServerLease,
      ) => Promise<{ threadId: string; session: TemporarySession }>;
    }
  ).bootstrapThread;

  const started = await bootstrap.call(
    setup.controller,
    setup.persisted.id,
    setup.session(),
    setup.persisted,
    setup.appServer,
  );

  expect(setup.appServer.request).toHaveBeenCalledWith("thread/start", {
    cwd: setup.persisted.scratchPath,
    baseInstructions: "",
    developerInstructions: "Saved temporary prompt",
    model: "gpt-5",
    sandbox: "workspace-write",
    ephemeral: false,
  });
  expect(started.threadId).toBe("thread-new");
});

test("Temporary recovery resumes the persisted thread with empty base instructions", async () => {
  const setup = fixture(true);

  await expect(
    setup.controller.resumePersistedSession(setup.persisted),
  ).resolves.toBeUndefined();

  expect(setup.appServer.request).toHaveBeenCalledWith("thread/resume", {
    threadId: "thread-existing",
    cwd: setup.persisted.scratchPath,
    baseInstructions: "",
    developerInstructions: "Saved temporary prompt",
    model: "gpt-5",
    sandbox: "workspace-write",
  });
  expect(setup.session().threadId).toBe("thread-existing");
});

test("Temporary user resume keeps the existing thread id and session settings", async () => {
  const setup = fixture(false);

  await setup.controller.resumeTemporarySession(setup.persisted.id, {
    clientResumeTemporarySessionId: "resume-temporary-a",
  });

  expect(setup.appServer.request).toHaveBeenCalledWith("thread/resume", {
    threadId: "thread-existing",
    cwd: setup.persisted.scratchPath,
    baseInstructions: "",
    developerInstructions: "Saved temporary prompt",
    model: "gpt-5",
    sandbox: "workspace-write",
  });
  expect(setup.session().threadId).toBe("thread-existing");
});
