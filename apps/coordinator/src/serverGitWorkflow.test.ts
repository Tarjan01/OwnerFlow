import { execFileSync } from "node:child_process";
import { request as requestHttp } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  Agent,
  BrowserState,
  Conversation,
  PersistedProjectV1,
  PersistedStateV1,
  Project,
} from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";
import type { ProtocolFetch } from "@ownerflow/agent-protocol";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";
import type { ProjectTrustStore } from "./project/lifecycle";

class GitWorkflowTransport implements AppServerTransport {
  readonly deletedThreads: string[] = [];
  readonly startedThreads: Array<{ cwd: string; threadId: string }> = [];
  readonly startedTurns: string[] = [];
  nextTurnStatus: "inProgress" | "completed" = "inProgress";
  private nextTurnStartGate?: {
    entered: () => void;
    release: Promise<void>;
  };

  pauseNextTurnStart(): { entered: Promise<void>; release: () => void } {
    let entered!: () => void;
    let release!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.nextTurnStartGate = { entered, release: releasePromise };
    return { entered: enteredPromise, release };
  }

  async initialize(): Promise<unknown> {
    return {};
  }
  async request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (method === "account/read") {
      return { account: { type: "apiKey" }, requiresOpenaiAuth: true } as T;
    }
    if (method === "model/list") {
      return {
        data: [
          {
            id: "gpt-5",
            model: "gpt-5",
            displayName: "GPT-5",
            description: "Test model",
            hidden: false,
            isDefault: true,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: [
              { reasoningEffort: "medium", description: "Balanced" },
            ],
          },
        ],
      } as T;
    }
    if (method === "config/value/write") return {} as T;
    if (method === "config/read") {
      const cwd = (params as { cwd?: string } | undefined)?.cwd ?? repoRoot;
      return {
        config: { projects: { [cwd]: { trust_level: "trusted" } } },
      } as T;
    }
    if (method === "thread/start") {
      const cwd = (params as { cwd: string }).cwd;
      const threadId = "thread-http-source-" + this.startedThreads.length;
      this.startedThreads.push({ cwd, threadId });
      return { thread: { id: threadId, cwd } } as T;
    }
    if (method === "thread/delete") {
      this.deletedThreads.push((params as { threadId: string }).threadId);
      return {} as T;
    }
    if (method === "turn/start") {
      const turnId = "turn-http-source-" + this.startedTurns.length;
      this.startedTurns.push(turnId);
      const gate = this.nextTurnStartGate;
      this.nextTurnStartGate = undefined;
      if (gate) {
        gate.entered();
        await gate.release;
      }
      return {
        turn: { id: turnId, status: this.nextTurnStatus, items: [] },
      } as T;
    }
    throw new Error("Unexpected app-server request: " + method);
  }
  async notify(): Promise<void> {}
  async respond(): Promise<void> {}
  async reject(): Promise<void> {}
  stop(): void {}
}

let server: Awaited<ReturnType<typeof createCoordinatorServer>> | undefined;
let tempRoot: string;
let repoRoot: string;
let ownerWorktreePath: string;

function git(args: string[], cwd = repoRoot): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function requestJson(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const request = requestHttp(url, {
      method,
      headers:
        body === undefined
          ? undefined
          : {
              "content-type": "application/json",
              "content-length": Buffer.byteLength(payload),
            },
    });
    request.on("error", reject);
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        }),
      );
    });
    request.end(payload);
  });
}

function installProject(
  runtime: Awaited<ReturnType<typeof createCoordinatorServer>>["runtime"],
  project: Project,
  persistedProject: PersistedProjectV1,
): void {
  const state = runtime as unknown as {
    state: BrowserState;
    persistedState: PersistedStateV1;
  };
  state.state = {
    revision: 1,
    runtime: {
      status: "ready",
      message: "Ready",
      modelCatalog: {
        status: "ready",
        models: [
          {
            id: "gpt-5",
            model: "gpt-5",
            displayName: "GPT-5",
            description: "Test model",
            hidden: false,
            isDefault: true,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: [
              { reasoningEffort: "medium", description: "Balanced" },
            ],
          },
        ],
      },
    },
    projects: [project],
    activeProjectId: project.id,
    temporarySessions: [],
  };
  state.persistedState = { version: 1, projects: [persistedProject] };
}

afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  await rm(tempRoot, { recursive: true, force: true });
});

test("project Git routes list local branches, persist selection, preview, and merge reviewed HEADs", async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-git-workflow-http-"));
  repoRoot = join(tempRoot, "repo");
  ownerWorktreePath = join(tempRoot, "owner");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Test"]);
  git(["config", "user.email", "ownerflow-test@example.invalid"]);
  await writeFile(join(repoRoot, "base.txt"), "base\n");
  git(["add", "base.txt"]);
  git(["commit", "-m", "base"]);
  git(["branch", "alternate"]);
  git(["worktree", "add", "-b", "owner/test", ownerWorktreePath, "HEAD"]);
  const gitCommonDir = join(repoRoot, git(["rev-parse", "--git-common-dir"]));

  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new GitWorkflowTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();

  const owner: Agent = {
    id: "owner-http",
    kind: "owner",
    name: "HTTP Owner",
    prompt: "prompt",
    status: "Idle",
    origin: "live",
    conversationId: "owner-http-conversation",
    threadId: "thread-http",
    branch: "owner/test",
    worktreePath: ownerWorktreePath,
  };
  const project: Project = {
    id: "project-git-http",
    name: "Git HTTP",
    repoPath: repoRoot,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [owner],
    ownerRequests: [],
    gitCommonDir,
    defaultBranch: "main",
  };
  const persistedProject: PersistedProjectV1 = {
    id: project.id,
    name: project.name,
    repoRoot,
    gitCommonDir,
    importedAt: "2026-11-23T00:00:00.000Z",
    trust: "trusted",
    owners: [
      {
        id: owner.id,
        clientCreateOwnerId: "create-owner-http",
        name: owner.name,
        prompt: owner.prompt,
        branch: owner.branch!,
        worktreePath: owner.worktreePath!,
        threadId: owner.threadId!,
      },
    ],
    defaultBranch: "main",
  };
  installProject(server.runtime, project, persistedProject);

  const deletionStatus = await requestJson(
    server.url + "/api/owners/" + owner.id + "/delete-status",
    "GET",
  );
  expect(deletionStatus).toMatchObject({
    status: 200,
    body: {
      ownerId: owner.id,
      worktreeStatus: { availability: "available", clean: true },
    },
  });

  const branches = await requestJson(
    server.url + "/api/projects/" + project.id + "/git/branches",
    "GET",
  );
  expect(branches).toMatchObject({
    status: 200,
    body: {
      branches: ["alternate", "main", "owner/test"],
      defaultBranch: "main",
    },
  });

  const selected = await requestJson(
    server.url + "/api/projects/" + project.id + "/git/default-branch",
    "PUT",
    { defaultBranch: "alternate" },
  );
  expect(selected).toMatchObject({
    status: 200,
    body: { defaultBranch: "alternate" },
  });
  expect(git(["branch", "--show-current"])).toBe("alternate");

  await writeFile(join(ownerWorktreePath, "owner.txt"), "reviewed change\n");
  git(["add", "owner.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner change"], ownerWorktreePath);
  const previewResponse = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/diff",
    "GET",
  );
  expect(previewResponse.status).toBe(200);
  expect(previewResponse.body).toMatchObject({
    targetBranch: "alternate",
    sourceClean: true,
    ownerClean: true,
    targetInOwnerHistory: true,
    mergeReady: true,
  });
  expect(typeof previewResponse.body.reviewId).toBe("string");
  expect(previewResponse.body.diff).toContain("reviewed change");
  expect(previewResponse.body.diff).toContain("=== Committed: target ");
  expect(previewResponse.body.diff).not.toContain("=== Staged:");

  await writeFile(join(repoRoot, "source-dirty.txt"), "source dirty\n");
  await writeFile(join(ownerWorktreePath, "owner-dirty.txt"), "owner dirty\n");
  const dirtyPreview = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/diff",
    "GET",
  );
  expect(dirtyPreview.status).toBe(200);
  expect(dirtyPreview.body).toMatchObject({
    sourceClean: false,
    ownerClean: false,
    mergeReady: false,
  });
  expect(dirtyPreview.body.diff).toContain("=== Staged:");
  expect(dirtyPreview.body).not.toHaveProperty("reviewId");
  const dirtyOidPayload = {
    targetBranch: previewResponse.body.targetBranch,
    reviewedTargetHead: previewResponse.body.targetHead,
    reviewedOwnerHead: previewResponse.body.ownerHead,
  };
  const missingReview = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/merge",
    "POST",
    dirtyOidPayload,
  );
  expect(missingReview.status).not.toBe(200);
  const supersededPayload = {
    ...dirtyOidPayload,
    reviewId: previewResponse.body.reviewId,
  };
  const supersededWhileDirty = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/merge",
    "POST",
    supersededPayload,
  );
  expect(supersededWhileDirty.status).not.toBe(200);
  await rm(join(repoRoot, "source-dirty.txt"));
  await rm(join(ownerWorktreePath, "owner-dirty.txt"));
  const supersededAfterCleanup = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/merge",
    "POST",
    supersededPayload,
  );
  expect(supersededAfterCleanup.status).not.toBe(200);
  const freshPreview = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/diff",
    "GET",
  );
  expect(freshPreview.body.reviewId).not.toBe(previewResponse.body.reviewId);

  const mergeResponse = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/merge",
    "POST",
    {
      reviewId: freshPreview.body.reviewId,
      targetBranch: freshPreview.body.targetBranch,
      reviewedTargetHead: freshPreview.body.targetHead,
      reviewedOwnerHead: freshPreview.body.ownerHead,
    },
  );
  expect(mergeResponse).toMatchObject({
    status: 200,
    body: { targetBranch: "alternate", merged: true },
  });
  expect(git(["rev-parse", "alternate"])).toBe(freshPreview.body.ownerHead);

  await rm(ownerWorktreePath, { recursive: true, force: true });
  const missingStatus = await requestJson(
    server.url + "/api/owners/" + owner.id + "/delete-status",
    "GET",
  );
  expect(missingStatus).toMatchObject({
    status: 200,
    body: {
      ownerId: owner.id,
      worktreeStatus: {
        availability: "missing",
        clean: null,
      },
    },
  });

  const deleteMissingWorktree = await requestJson(
    server.url + "/api/owners/" + owner.id + "/delete",
    "POST",
    {
      clientDeleteOwnerId: "delete-owner-missing-worktree",
      worktreeMode: "remove",
      confirmRemoval: true,
    },
  );
  expect(deleteMissingWorktree).toMatchObject({
    status: 200,
    body: { accepted: true, worktreeRemoved: true },
  });
}, 10_000);

test("source sync route retains conflicts, refreshes status, and merges back after resolution", async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-source-sync-http-"));
  repoRoot = join(tempRoot, "repo");
  ownerWorktreePath = join(tempRoot, "owner");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Test"]);
  git(["config", "user.email", "ownerflow-test@example.invalid"]);
  await writeFile(join(repoRoot, "shared.txt"), "base\n");
  git(["add", "shared.txt"]);
  git(["commit", "-m", "base"]);
  git(["worktree", "add", "-b", "owner/test", ownerWorktreePath, "HEAD"]);
  const gitCommonDir = join(repoRoot, git(["rev-parse", "--git-common-dir"]));

  const transport = new GitWorkflowTransport();
  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();

  const owner: Agent = {
    id: "owner-sync-http",
    kind: "owner",
    name: "Sync Owner",
    prompt: "prompt",
    status: "Idle",
    origin: "live",
    conversationId: "owner-sync-conversation",
    threadId: "thread-sync",
    branch: "owner/test",
    worktreePath: ownerWorktreePath,
  };
  const project: Project = {
    id: "project-sync-http",
    name: "Source Sync",
    repoPath: repoRoot,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [
      {
        id: owner.conversationId,
        kind: "owner",
        title: owner.name,
        origin: "live",
        messages: [],
      } satisfies Conversation,
    ],
    agents: [owner],
    ownerRequests: [],
    gitCommonDir,
    defaultBranch: "main",
  };
  const persistedProject: PersistedProjectV1 = {
    id: project.id,
    name: project.name,
    repoRoot,
    gitCommonDir,
    importedAt: "2026-12-20T00:00:00.000Z",
    trust: "trusted",
    owners: [
      {
        id: owner.id,
        clientCreateOwnerId: "create-owner-sync-http",
        name: owner.name,
        prompt: owner.prompt,
        branch: owner.branch!,
        worktreePath: owner.worktreePath!,
        threadId: owner.threadId!,
      },
    ],
    defaultBranch: "main",
  };
  installProject(server.runtime, project, persistedProject);

  await writeFile(join(repoRoot, "shared.txt"), "source 1\n");
  git(["add", "shared.txt"]);
  git(["commit", "-m", "source 1"]);
  const firstSourceHead = git(["rev-parse", "HEAD"]);
  const fastForward = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/sync",
    "POST",
    {},
  );
  expect(fastForward).toMatchObject({
    status: 200,
    body: { outcome: "fast-forward", sourceHead: firstSourceHead },
  });

  await writeFile(join(repoRoot, "shared.txt"), "source 2\n");
  git(["add", "shared.txt"]);
  git(["commit", "-m", "source 2"]);
  const secondSourceHead = git(["rev-parse", "HEAD"]);
  await writeFile(join(ownerWorktreePath, "shared.txt"), "owner 2\n");
  git(["add", "shared.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner 2"], ownerWorktreePath);

  const conflict = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/sync",
    "POST",
    {},
  );
  expect(conflict).toMatchObject({
    status: 200,
    body: {
      outcome: "conflict",
      sourceHead: secondSourceHead,
      conflicts: ["shared.txt"],
    },
  });
  expect(
    server.runtime.snapshot().projects[0]?.agents[0]?.worktreeStatus,
  ).toMatchObject({
    operation: { kind: "merge", conflictPaths: ["shared.txt"] },
  });

  await writeFile(join(ownerWorktreePath, "shared.txt"), "resolved\n");
  git(["add", "shared.txt"], ownerWorktreePath);
  git(["commit", "-m", "resolve source sync"], ownerWorktreePath);
  const preview = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/diff",
    "GET",
  );
  expect(preview).toMatchObject({
    status: 200,
    body: { mergeReady: true, targetHead: secondSourceHead },
  });
  const merged = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/merge",
    "POST",
    {
      reviewId: preview.body.reviewId,
      targetBranch: preview.body.targetBranch,
      reviewedTargetHead: preview.body.targetHead,
      reviewedOwnerHead: preview.body.ownerHead,
    },
  );
  expect(merged).toMatchObject({ status: 200, body: { merged: true } });
  expect(git(["rev-parse", "HEAD"])).toBe(preview.body.ownerHead);

  const runtime = server.runtime as unknown as {
    ownerTurnOrdering: {
      acquire(ownerId: string): Promise<() => void>;
    };
  };
  const originalAcquire = runtime.ownerTurnOrdering.acquire.bind(
    runtime.ownerTurnOrdering,
  );
  let nextSyncGate: { promise: Promise<void>; started: () => void } | undefined;
  let sendAttemptedSignal: (() => void) | undefined;
  runtime.ownerTurnOrdering.acquire = async (ownerId) => {
    if (nextSyncGate) {
      const gate = nextSyncGate;
      nextSyncGate = undefined;
      const release = await originalAcquire(ownerId);
      gate.started();
      await gate.promise;
      return release;
    }
    sendAttemptedSignal?.();
    return originalAcquire(ownerId);
  };
  const holdNextSync = () => {
    let release!: () => void;
    let started!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    const syncStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    nextSyncGate = { promise, started };
    return { syncStarted, release };
  };
  const runtimeState = server.runtime as unknown as { state: BrowserState };
  const setOwnerIdle = () => {
    runtimeState.state = {
      ...runtimeState.state,
      projects: runtimeState.state.projects.map((entry) =>
        entry.id === project.id
          ? {
              ...entry,
              agents: entry.agents.map((agent) =>
                agent.id === owner.id
                  ? {
                      ...agent,
                      status: "Idle" as const,
                      activeTurnId: undefined,
                    }
                  : agent,
              ),
            }
          : entry,
      ),
    };
  };

  const directSyncGate = holdNextSync();
  const syncPromise = server.runtime.syncSourceToOwner(project.id, owner.id);
  await directSyncGate.syncStarted;
  let sendSettled = false;
  const directSendAttempted = new Promise<void>((resolve) => {
    sendAttemptedSignal = resolve;
  });
  const sendPromise = server.runtime
    .sendMessage(
      owner.id,
      {
        clientUserMessageId: "send-during-source-sync",
        body: "send after source sync",
        dispatchMode: "queue",
      },
      { dispatchQueued: true },
    )
    .finally(() => {
      sendSettled = true;
    });
  await directSendAttempted;
  expect(sendSettled).toBe(false);
  expect(transport.startedTurns).toHaveLength(0);
  sendAttemptedSignal = undefined;
  directSyncGate.release();
  await syncPromise;
  await sendPromise;
  expect(transport.startedTurns).toHaveLength(1);

  setOwnerIdle();
  await writeFile(join(repoRoot, "source-again.txt"), "source again\n");
  git(["add", "source-again.txt"]);
  git(["commit", "-m", "source again"]);
  const queuedSyncGate = holdNextSync();
  const queuedSyncPromise = server.runtime.syncSourceToOwner(
    project.id,
    owner.id,
  );
  await queuedSyncGate.syncStarted;
  let batchSettled = false;
  const batchAttempted = new Promise<void>((resolve) => {
    sendAttemptedSignal = resolve;
  });
  transport.nextTurnStatus = "completed";
  const batchPromise = server.runtime
    .sendMessage(owner.id, {
      clientUserMessageId: "queued-batch-during-sync",
      body: "queued batch after sync",
      dispatchMode: "queue",
    })
    .finally(() => {
      batchSettled = true;
    });
  await batchAttempted;
  expect(batchSettled).toBe(false);
  expect(transport.startedTurns).toHaveLength(1);
  sendAttemptedSignal = undefined;
  queuedSyncGate.release();
  await queuedSyncPromise;
  await batchPromise;
  expect(transport.startedTurns).toHaveLength(2);

  setOwnerIdle();
  await writeFile(join(repoRoot, "source-turn-race.txt"), "source turn race\n");
  git(["add", "source-turn-race.txt"]);
  git(["commit", "-m", "source turn race"]);
  const queuedOwnerHeadBeforeStart = git(
    ["rev-parse", "HEAD"],
    ownerWorktreePath,
  );
  const turnStartGate = transport.pauseNextTurnStart();
  const normalQueuedSend = requestJson(
    server.url + "/api/owners/" + owner.id + "/messages",
    "POST",
    {
      clientUserMessageId: "real-queued-dispatch-during-sync",
      body: "send through the Owner FIFO",
      dispatchMode: "queue",
    },
  );
  await turnStartGate.entered;
  let syncAtTurnStartSettled = false;
  let syncAtTurnStartAttempted!: () => void;
  const syncAtTurnStartAcquire = new Promise<void>((resolve) => {
    syncAtTurnStartAttempted = resolve;
  });
  sendAttemptedSignal = syncAtTurnStartAttempted;
  const syncAtTurnStart = server.runtime
    .syncSourceToOwner(project.id, owner.id)
    .finally(() => {
      syncAtTurnStartSettled = true;
    });
  await syncAtTurnStartAcquire;
  expect(syncAtTurnStartSettled).toBe(false);
  expect(git(["rev-parse", "HEAD"], ownerWorktreePath)).toBe(
    queuedOwnerHeadBeforeStart,
  );
  sendAttemptedSignal = undefined;
  turnStartGate.release();
  const normalQueuedResult = await normalQueuedSend;
  expect(normalQueuedResult.status).toBe(200);
  await expect(syncAtTurnStart).resolves.toMatchObject({
    outcome: "fast-forward",
    merged: true,
  });
  expect(git(["rev-parse", "HEAD"], ownerWorktreePath)).toBe(
    git(["rev-parse", "main"]),
  );
  expect(transport.startedTurns).toHaveLength(3);

  setOwnerIdle();
  await writeFile(join(repoRoot, "sync-failure.txt"), "dirty\n");
  await expect(
    server.runtime.syncSourceToOwner(project.id, owner.id),
  ).rejects.toThrow("Source checkout has changes");
  await rm(join(repoRoot, "sync-failure.txt"));
  await expect(
    server.runtime.sendMessage(owner.id, {
      clientUserMessageId: "queued-batch-after-sync-failure",
      body: "queued batch after failed sync",
      dispatchMode: "queue",
    }),
  ).resolves.toMatchObject({ accepted: true });
  expect(transport.startedTurns).toHaveLength(4);
}, 15_000);

test("native source Protocol Owner preserves the checkout and rejects unsupported deletion", async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-source-checkout-http-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", join(tempRoot, "data"));
  repoRoot = join(tempRoot, "repo");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Test"]);
  git(["config", "user.email", "ownerflow-test@example.invalid"]);
  await writeFile(join(repoRoot, "base.txt"), "base\n");
  await writeFile(join(repoRoot, ".gitignore"), "ignored.txt\n");
  git(["add", "base.txt", ".gitignore"]);
  git(["commit", "-m", "base"]);
  const baselineHead = git(["rev-parse", "HEAD"]);
  const gitCommonDir = join(repoRoot, git(["rev-parse", "--git-common-dir"]));

  await writeFile(join(repoRoot, "preexisting-staged.txt"), "before create\n");
  git(["add", "preexisting-staged.txt"]);
  await writeFile(
    join(repoRoot, "preexisting-untracked.txt"),
    "before create\n",
  );

  const transport = new GitWorkflowTransport();
  const protocolFetch = vi.fn<ProtocolFetch>();
  const trustedRoots = new Set<string>();
  const nativeTrustStore: ProjectTrustStore = {
    isTrustedRoot: async (root) => trustedRoots.has(root),
    trustRoot: async (root) => {
      trustedRoots.add(root);
    },
  };
  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-owner-create-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "gpt-5": {
          contextWindowTokens: 128_000,
          outputReserveTokens: 8_000,
          supportedReasoningEfforts: ["medium"],
          defaultReasoningEffort: "medium",
        },
      }),
    },
    protocolFetch,
    createAppServer: () => {
      throw new Error("Native runtime must not create App Server");
    },
    nativeTrustStore,
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();

  const project: Project = {
    id: "project-source-http",
    name: "Source HTTP",
    repoPath: repoRoot,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    ownerRequests: [],
    gitCommonDir,
    defaultBranch: "main",
  };
  const persistedProject: PersistedProjectV1 = {
    id: project.id,
    name: project.name,
    repoRoot,
    gitCommonDir,
    importedAt: "2026-12-12T00:00:00.000Z",
    trust: "trusted",
    owners: [],
    defaultBranch: "main",
    baseCommit: baselineHead,
  };
  installProject(server.runtime, project, persistedProject);
  await server.runtime.importProject({
    repoPath: repoRoot,
    projectName: project.name,
    canonicalRoot: repoRoot,
    expectedHead: baselineHead,
    confirmTrust: true,
  });

  const created = await requestJson(
    server.url + "/api/projects/" + project.id + "/owners",
    "POST",
    {
      clientCreateOwnerId: "create-owner-source-http",
      model: "gpt-5",
      name: "Source Owner",
      prompt: "Work in the project checkout",
      worktree: { kind: "source" },
    },
  );
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  expect(created.body.owner).toMatchObject({
    worktreeOrigin: "source",
    worktreePath: repoRoot,
  });
  expect(transport.startedThreads).toEqual([]);
  expect(protocolFetch).not.toHaveBeenCalled();
  const invalidWorkerPreset = await requestJson(
    server.url + "/api/worker-presets",
    "POST",
    {
      name: "Over-limit Worker Preset",
      model: "gpt-5",
      effort: "medium",
      prompt: "Worker prompt",
      workspaceAccess: "read-only",
      modelAutoCompactTokenLimit: 1_000_001,
    },
  );
  expect(invalidWorkerPreset.status).toBe(400);
  expect(JSON.stringify(invalidWorkerPreset.body)).toContain(
    "modelAutoCompactTokenLimit must be an integer from 1 to 1000000",
  );
  expect(
    git(["worktree", "list", "--porcelain"])
      .split("\n")
      .filter((line) => line.startsWith("worktree ")),
  ).toEqual(["worktree " + repoRoot]);
  const sourceDeletionStatus = await requestJson(
    server.url + "/api/owners/" + created.body.owner.id + "/delete-status",
    "GET",
  );
  expect(sourceDeletionStatus).toMatchObject({
    status: 200,
    body: {
      ownerId: created.body.owner.id,
      worktreeStatus: { path: repoRoot, availability: "available" },
    },
  });

  await writeFile(join(repoRoot, "committed.txt"), "after create commit\n");
  git(["add", "committed.txt"]);
  git(["commit", "-m", "after create", "--", "committed.txt"]);
  const secondBaselineHead = git(["rev-parse", "HEAD"]);
  const secondCreated = await requestJson(
    server.url + "/api/projects/" + project.id + "/owners",
    "POST",
    {
      clientCreateOwnerId: "create-owner-source-http-second",
      model: "gpt-5",
      name: "Second Source Owner",
      prompt: "Work in the same project checkout",
      worktree: { kind: "source" },
    },
  );
  expect(secondCreated.status).toBe(200);
  expect(secondCreated.body.owner).toMatchObject({
    worktreeOrigin: "source",
    worktreePath: repoRoot,
  });
  expect(transport.startedThreads).toEqual([]);
  expect(protocolFetch).not.toHaveBeenCalled();
  const liveState = server.runtime as unknown as {
    persistedState: PersistedStateV1;
  };
  expect(liveState.persistedState.projects[0]?.owners).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: created.body.owner.id,
        runtimeKind: "protocol",
        protocolRef: expect.objectContaining({ provider: "openai-responses" }),
        sourceBaselineHead: baselineHead,
      }),
      expect.objectContaining({
        id: secondCreated.body.owner.id,
        runtimeKind: "protocol",
        protocolRef: expect.objectContaining({ provider: "openai-responses" }),
        sourceBaselineHead: secondBaselineHead,
      }),
    ]),
  );
  await writeFile(join(repoRoot, "staged-after.txt"), "after create staged\n");
  git(["add", "staged-after.txt"]);
  await writeFile(join(repoRoot, "base.txt"), "after create unstaged\n");
  await writeFile(
    join(repoRoot, "untracked-after.txt"),
    "after create untracked\n",
  );
  await writeFile(join(repoRoot, "ignored.txt"), "ignored after create\n");

  const changes = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      created.body.owner.id +
      "/changes",
    "GET",
  );
  expect(changes.status).toBe(200);
  expect(changes.body).toMatchObject({
    baselineHead,
    currentHead: git(["rev-parse", "HEAD"]),
  });
  expect(changes.body.diff).toContain("preexisting-staged.txt");
  expect(changes.body.diff).toContain("preexisting-untracked.txt");
  expect(changes.body.diff).toContain("after create commit");
  expect(changes.body.diff).toContain("after create staged");
  expect(changes.body.diff).toContain("after create unstaged");
  expect(changes.body.diff).toContain("after create untracked");
  expect(changes.body.diff).not.toContain("ignored after create");

  const secondChanges = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      secondCreated.body.owner.id +
      "/changes",
    "GET",
  );
  expect(secondChanges.status).toBe(200);
  expect(secondChanges.body).toMatchObject({
    baselineHead: secondBaselineHead,
    currentHead: git(["rev-parse", "HEAD"]),
  });
  expect(secondChanges.body.diff).not.toContain("after create commit");
  expect(secondChanges.body.diff).toContain("after create staged");

  const diff = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      created.body.owner.id +
      "/diff",
    "GET",
  );
  expect(diff.status).toBe(409);
  const merge = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      created.body.owner.id +
      "/merge",
    "POST",
    {
      reviewId: "managed-review",
      targetBranch: "main",
      reviewedTargetHead: baselineHead,
      reviewedOwnerHead: baselineHead,
    },
  );
  expect(merge.status).toBe(409);

  const statusBeforeDelete = git(["status", "--porcelain"]);
  const sourceIndexPath = join(repoRoot, ".git", "index");
  const sourceIndexBeforeDelete = await readFile(sourceIndexPath);
  const headBeforeDelete = git(["rev-parse", "HEAD"]);
  const preexistingUntrackedPath = join(repoRoot, "preexisting-untracked.txt");
  const untrackedAfterPath = join(repoRoot, "untracked-after.txt");
  const preexistingUntrackedBeforeDelete = await readFile(
    preexistingUntrackedPath,
  );
  const untrackedAfterBeforeDelete = await readFile(untrackedAfterPath);
  const rejectedRemove = await requestJson(
    server.url + "/api/owners/" + created.body.owner.id + "/delete",
    "POST",
    {
      clientDeleteOwnerId: "delete-owner-source-remove",
      worktreeMode: "remove",
      confirmRemoval: true,
    },
  );
  expect(rejectedRemove).toMatchObject({
    status: 409,
    body: {
      detail: "The project checkout cannot be removed",
    },
  });
  expect(transport.deletedThreads).toEqual([]);
  expect(git(["rev-parse", "HEAD"])).toBe(headBeforeDelete);
  expect(git(["status", "--porcelain"])).toBe(statusBeforeDelete);

  const kept = await requestJson(
    server.url + "/api/owners/" + created.body.owner.id + "/delete",
    "POST",
    {
      clientDeleteOwnerId: "delete-owner-source-keep",
      worktreeMode: "keep",
    },
  );
  expect(kept).toMatchObject({
    status: 500,
    body: {
      detail: "Protocol Owner/Worker deletion is unsupported in this MVP slice",
    },
  });
  expect(transport.deletedThreads).toEqual([]);
  const keptSecond = await requestJson(
    server.url + "/api/owners/" + secondCreated.body.owner.id + "/delete",
    "POST",
    {
      clientDeleteOwnerId: "delete-owner-source-keep-second",
      worktreeMode: "keep",
    },
  );
  expect(keptSecond).toMatchObject({
    status: 500,
    body: {
      detail: "Protocol Owner/Worker deletion is unsupported in this MVP slice",
    },
  });
  expect(transport.deletedThreads).toEqual([]);
  expect(protocolFetch).not.toHaveBeenCalled();
  expect(
    git(["worktree", "list", "--porcelain"])
      .split("\n")
      .filter((line) => line.startsWith("worktree ")),
  ).toEqual(["worktree " + repoRoot]);
  expect(await readFile(sourceIndexPath)).toEqual(sourceIndexBeforeDelete);
  expect(server.runtime.snapshot().projects[0]?.agents).toHaveLength(2);
  expect(
    server.runtime.snapshot().projects[0]?.retainedWorktrees ?? [],
  ).toEqual([]);
  expect(git(["rev-parse", "HEAD"])).toBe(headBeforeDelete);
  expect(git(["status", "--porcelain"])).toBe(statusBeforeDelete);
  expect(await readFile(preexistingUntrackedPath)).toEqual(
    preexistingUntrackedBeforeDelete,
  );
  expect(await readFile(untrackedAfterPath)).toEqual(
    untrackedAfterBeforeDelete,
  );
});
