import type { PersistedProjectV1 } from "@ownerflow/shared";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import {
  ProjectLifecycleController,
  type ProjectLifecycleControllerHost,
} from "./lifecycle";
import { NativeProjectTrustStore } from "./nativeTrust";

vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  return { ...os, homedir: vi.fn(os.homedir) };
});

let tempRoot: string;

async function createRepository() {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-trust-"));
  const repoRoot = join(tempRoot, "repo");
  await mkdir(repoRoot);
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Test"]);
  git(["config", "user.email", "ownerflow-test@example.invalid"]);
  await writeFile(join(repoRoot, "base.txt"), "base\n");
  git(["add", "base.txt"]);
  git(["commit", "-m", "base"]);
  return {
    repoRoot,
    git,
    canonicalRoot: git(["rev-parse", "--show-toplevel"]),
  };
}

function createLifecycleHost(
  overrides: Partial<ProjectLifecycleControllerHost> = {},
  request = vi.fn(
    async (_method: string, _params: unknown): Promise<unknown> => ({}),
  ),
) {
  const acquireAppServer = vi.fn(async () => ({ request }));
  const host = {
    getProject: () => undefined,
    getPersistedProject: () => undefined,
    hasPersistedProjectName: () => false,
    findPersistedProjectByCanonicalRoot: () => undefined,
    commitImportedProject: async () => undefined,
    commitReopenedProject: async () => undefined,
    commitProjectClosed: async () => {
      throw new Error("Not used by this test");
    },
    rollbackProjectClose: async () => true,
    releaseProjectCloseCommit: () => undefined,
    getProjectAgent: () => undefined,
    waitForAgentTurnTerminal: async () => undefined,
    resumeOwnerThread: async () => undefined,
    resumeWorkerThread: async () => undefined,
    refreshImportedProject: async () => undefined,
    ensureProjectDefaultBranch: async () => true,
    pauseQueuedMessagesForProject: () => undefined,
    acquireAppServer,
    isShuttingDown: () => false,
    now: () => new Date(0),
    log: async () => undefined,
    ...overrides,
  } as unknown as ProjectLifecycleControllerHost;
  return { host, acquireAppServer, request };
}

afterEach(async () => {
  vi.mocked(homedir).mockReset();
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
});

test("resumes sessions skipped by a failed default-branch restore exactly once", async () => {
  const project = {
    id: "project-retry",
    open: true,
    owners: [{ id: "owner-retry" }],
    workers: [{ id: "worker-retry" }],
  } as unknown as PersistedProjectV1;
  const ensureProjectDefaultBranch = vi
    .fn<(projectId: string) => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const resumeOwnerThread = vi.fn(async () => undefined);
  const resumeWorkerThread = vi.fn(async () => undefined);
  const host = {
    ensureProjectDefaultBranch,
    getPersistedProject: () => project,
    resumeOwnerThread,
    resumeWorkerThread,
    isShuttingDown: () => false,
  } as unknown as ProjectLifecycleControllerHost;
  const lifecycle = new ProjectLifecycleController(host);

  await lifecycle.resumeOpenPersistedProjects([project]);
  expect(resumeOwnerThread).not.toHaveBeenCalled();
  expect(resumeWorkerThread).not.toHaveBeenCalled();

  await ensureProjectDefaultBranch(project.id);
  await Promise.all([
    lifecycle.resumeSkippedProjectSessions(project.id),
    lifecycle.resumeSkippedProjectSessions(project.id),
    lifecycle.resumeSkippedProjectSessions(project.id),
  ]);

  expect(resumeOwnerThread).toHaveBeenCalledTimes(1);
  expect(resumeWorkerThread).toHaveBeenCalledTimes(1);
  expect(resumeOwnerThread).toHaveBeenCalledWith(
    project.id,
    project.owners[0],
    {
      throwOnFailure: false,
      clearRuntimeRecovery: true,
      forceRecovery: true,
    },
  );
  expect(resumeWorkerThread).toHaveBeenCalledWith(
    project.id,
    project.workers?.[0],
    {
      throwOnFailure: false,
      forceRecovery: true,
      coldStart: true,
    },
  );
});

test("cold start retries a persisted Owner recovery failure exactly once", async () => {
  const owner = {
    id: "owner-recovery-retry",
    recoveryError: "thread/resume failed",
  } as PersistedProjectV1["owners"][number];
  const project = {
    id: "project-recovery-retry",
    open: true,
    owners: [owner],
  } as PersistedProjectV1;
  const resumeOwnerThread = vi.fn(async () => undefined);
  const lifecycle = new ProjectLifecycleController({
    ensureProjectDefaultBranch: vi.fn(async () => true),
    resumeOwnerThread,
    resumeWorkerThread: vi.fn(async () => undefined),
    isShuttingDown: () => false,
  } as unknown as ProjectLifecycleControllerHost);

  await lifecycle.resumeOpenPersistedProjects([project]);

  expect(resumeOwnerThread).toHaveBeenCalledTimes(1);
  expect(resumeOwnerThread).toHaveBeenCalledWith(project.id, owner, {
    forceRecovery: true,
  });
});

test("reimporting an already-open project resumes sessions skipped by a failed restore once", async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-lifecycle-import-"));
  const repoRoot = join(tempRoot, "repo");
  await mkdir(repoRoot);
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Test"]);
  git(["config", "user.email", "ownerflow-test@example.invalid"]);
  await writeFile(join(repoRoot, "base.txt"), "base\n");
  git(["add", "base.txt"]);
  git(["commit", "-m", "base"]);
  const canonicalRoot = git(["rev-parse", "--show-toplevel"]);
  const commonDir = git(["rev-parse", "--git-common-dir"]);
  const absoluteCommonDir = commonDir.startsWith("/")
    ? commonDir
    : join(repoRoot, commonDir);
  const owner = {
    id: "owner-import-retry",
    clientCreateOwnerId: "create-owner-import-retry",
    name: "Backend Owner",
    prompt: "prompt",
    branch: "owner/retry",
    worktreePath: join(tempRoot, "owner"),
    threadId: "thread-owner-import-retry",
  } as PersistedProjectV1["owners"][number];
  const worker = {
    id: "worker-import-retry",
    ownerId: owner.id,
    clientCreateWorkerId: "create-worker-import-retry",
    name: "Review Worker",
    task: "Review the changes",
    prompt: "prompt",
    presetId: "reviewer",
    model: "gpt-6.1-sol",
    threadId: "thread-worker-import-retry",
    workspaceAccess: "read-only",
    status: "Idle",
    createdAt: new Date(0).toISOString(),
  } as unknown as NonNullable<PersistedProjectV1["workers"]>[number];
  const persistedProject = {
    id: "project-import-retry",
    name: "Imported project",
    repoRoot: canonicalRoot,
    gitCommonDir: absoluteCommonDir,
    open: true,
    defaultBranch: "main",
    importedAt: new Date(0).toISOString(),
    trust: "trusted",
    owners: [owner],
    workers: [worker],
  } as PersistedProjectV1;
  const project = {
    id: persistedProject.id,
    open: true,
  } as import("@ownerflow/shared").Project;
  let restoreReady = false;
  const resumeOwnerThread = vi.fn(async () => undefined);
  const resumeWorkerThread = vi.fn(async () => undefined);
  const host = {
    getProject: () => project,
    getPersistedProject: () => persistedProject,
    findPersistedProjectByCanonicalRoot: () => persistedProject,
    hasPersistedProjectName: () => false,
    acquireAppServer: async () => ({
      request: async (method: string) =>
        method === "config/read"
          ? {
              config: {
                projects: { [canonicalRoot]: { trust_level: "trusted" } },
              },
            }
          : {},
    }),
    ensureProjectDefaultBranch: async () => restoreReady,
    resumeOwnerThread,
    resumeWorkerThread,
    isShuttingDown: () => false,
    now: () => new Date(),
    log: async () => undefined,
  } as unknown as ProjectLifecycleControllerHost;
  const lifecycle = new ProjectLifecycleController(host);

  await lifecycle.resumeOpenPersistedProjects([persistedProject]);
  expect(resumeOwnerThread).not.toHaveBeenCalled();
  expect(resumeWorkerThread).not.toHaveBeenCalled();
  restoreReady = true;

  vi.mocked(homedir).mockReturnValueOnce(repoRoot);
  await expect(
    lifecycle.inspectRepository({ repoPath: "~" }),
  ).resolves.toMatchObject({
    repoPath: repoRoot,
    canonicalRoot,
    alreadyTrusted: true,
  });

  vi.mocked(homedir).mockReturnValueOnce(tempRoot);
  const imported = await lifecycle.importProject({
    repoPath: "~/repo",
    projectName: persistedProject.name,
    canonicalRoot,
    expectedHead: git(["rev-parse", "HEAD"]),
  });
  expect(imported.project.id).toBe(persistedProject.id);
  await lifecycle.resumeSkippedProjectSessions(persistedProject.id);

  expect(resumeOwnerThread).toHaveBeenCalledTimes(1);
  expect(resumeWorkerThread).toHaveBeenCalledTimes(1);
});

test("native inspection is read-only and confirmed import persists trust without App Server calls", async () => {
  const { repoRoot, git, canonicalRoot } = await createRepository();
  const trustPath = join(tempRoot, "isolated", "native-trust.json");
  const store = new NativeProjectTrustStore(trustPath);
  const { host, acquireAppServer } = createLifecycleHost();
  const lifecycle = new ProjectLifecycleController(host, store);

  const inspected = await lifecycle.inspectRepository({ repoPath: repoRoot });
  expect(inspected).toMatchObject({
    canonicalRoot,
    trustBackend: "native",
    alreadyTrusted: false,
  });
  await expect(readFile(trustPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(acquireAppServer).not.toHaveBeenCalled();

  const imported = await lifecycle.importProject({
    repoPath: repoRoot,
    projectName: "Native project",
    canonicalRoot,
    expectedHead: git(["rev-parse", "HEAD"]),
    confirmTrust: true,
  });
  expect(imported.project.name).toBe("Native project");
  expect(imported.inspection.alreadyTrusted).toBe(false);
  expect(JSON.parse(await readFile(trustPath, "utf8"))).toEqual({
    roots: [canonicalRoot],
  });
  expect(
    await new NativeProjectTrustStore(trustPath).isTrustedRoot(canonicalRoot),
  ).toBe(true);
  expect(acquireAppServer).not.toHaveBeenCalled();
});

test("native existing projects require confirmation and identity mismatches never authorize", async () => {
  const { repoRoot, git, canonicalRoot } = await createRepository();
  const trustPath = join(tempRoot, "native-trust.json");
  const store = new NativeProjectTrustStore(trustPath);
  const existingProject = {
    id: "project-historical",
    name: "Historical project",
    repoRoot: canonicalRoot,
    gitCommonDir: join(repoRoot, ".git"),
    open: true,
    defaultBranch: "main",
    importedAt: new Date(0).toISOString(),
    trust: "trusted",
    owners: [],
  } as PersistedProjectV1;
  const ensureProjectDefaultBranch = vi.fn(async () => true);
  const commitReopenedProject = vi.fn(async () => undefined);
  const { host, acquireAppServer } = createLifecycleHost({
    getProject: () => ({ id: existingProject.id, open: true }) as never,
    getPersistedProject: () => existingProject,
    findPersistedProjectByCanonicalRoot: () => existingProject,
    ensureProjectDefaultBranch,
    commitReopenedProject,
  });
  const lifecycle = new ProjectLifecycleController(host, store);
  const cancelPendingProjectClose = vi.spyOn(
    lifecycle as unknown as {
      cancelPendingProjectClose: (projectId: string) => unknown;
    },
    "cancelPendingProjectClose",
  );
  const initialHead = git(["rev-parse", "HEAD"]);
  const baseRequest = {
    repoPath: repoRoot,
    projectName: existingProject.name,
    canonicalRoot,
    expectedHead: initialHead,
  };

  await expect(lifecycle.importProject(baseRequest)).rejects.toThrow(
    "Explicit trust confirmation is required",
  );
  expect(cancelPendingProjectClose).not.toHaveBeenCalled();
  expect(ensureProjectDefaultBranch).not.toHaveBeenCalled();
  expect(commitReopenedProject).not.toHaveBeenCalled();
  expect(await store.isTrustedRoot(canonicalRoot)).toBe(false);

  await expect(
    lifecycle.importProject({
      ...baseRequest,
      canonicalRoot: join(tempRoot, "different-repository"),
      confirmTrust: true,
    }),
  ).rejects.toThrow("Repository canonical root changed after inspection");

  await writeFile(join(repoRoot, "second.txt"), "second\n");
  git(["add", "second.txt"]);
  git(["commit", "-m", "second"]);
  await expect(
    lifecycle.importProject({ ...baseRequest, confirmTrust: true }),
  ).rejects.toThrow("Repository HEAD changed after inspection");

  expect(cancelPendingProjectClose).not.toHaveBeenCalled();
  expect(ensureProjectDefaultBranch).not.toHaveBeenCalled();
  expect(commitReopenedProject).not.toHaveBeenCalled();
  expect(await store.isTrustedRoot(canonicalRoot)).toBe(false);
  expect(acquireAppServer).not.toHaveBeenCalled();

  const imported = await lifecycle.importProject({
    ...baseRequest,
    expectedHead: git(["rev-parse", "HEAD"]),
    confirmTrust: true,
  });
  expect(imported.project.id).toBe(existingProject.id);
  expect(ensureProjectDefaultBranch).toHaveBeenCalledTimes(1);
  expect(await store.isTrustedRoot(canonicalRoot)).toBe(true);
  expect(acquireAppServer).not.toHaveBeenCalled();
});

test("native trust store serializes updates, reloads roots, and rejects malformed data", async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-trust-store-"));
  const trustPath = join(tempRoot, "native-trust.json");
  const store = new NativeProjectTrustStore(trustPath);

  await Promise.all([store.trustRoot("/repo/a"), store.trustRoot("/repo/b")]);
  expect(JSON.parse(await readFile(trustPath, "utf8"))).toEqual({
    roots: ["/repo/a", "/repo/b"],
  });
  const reloadedStore = new NativeProjectTrustStore(trustPath);
  await expect(reloadedStore.isTrustedRoot("/repo/a")).resolves.toBe(true);
  await expect(reloadedStore.isTrustedRoot("/repo/b")).resolves.toBe(true);

  await writeFile(trustPath, "not json");
  await expect(reloadedStore.isTrustedRoot("/repo/a")).rejects.toThrow();
  await writeFile(
    trustPath,
    JSON.stringify({ roots: ["/repo/a"], extra: true }),
  );
  await expect(reloadedStore.isTrustedRoot("/repo/a")).rejects.toThrow(
    "Native project trust store is invalid",
  );
});

test("default App Server trust still writes and verifies without confirmTrust", async () => {
  const { repoRoot, git, canonicalRoot } = await createRepository();
  let configReadCount = 0;
  const request = vi.fn(async (method: string, _params: unknown) => {
    if (method === "config/read") {
      configReadCount += 1;
      return {
        config: {
          projects: {
            [canonicalRoot]:
              configReadCount === 1 ? {} : { trust_level: "trusted" },
          },
        },
      };
    }
    return {};
  });
  const { host, acquireAppServer } = createLifecycleHost({}, request);
  const lifecycle = new ProjectLifecycleController(host);

  const imported = await lifecycle.importProject({
    repoPath: repoRoot,
    projectName: "App Server project",
    canonicalRoot,
    expectedHead: git(["rev-parse", "HEAD"]),
  });
  expect(imported).toMatchObject({
    project: { name: "App Server project" },
    inspection: {
      canonicalRoot,
      trustBackend: "app-server",
      alreadyTrusted: false,
    },
  });
  expect(acquireAppServer).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    "config/read",
    "config/value/write",
    "config/read",
  ]);
  expect(request).toHaveBeenNthCalledWith(2, "config/value/write", {
    keyPath: imported.inspection.trustKeyPath,
    value: "trusted",
    mergeStrategy: "upsert",
  });
});
