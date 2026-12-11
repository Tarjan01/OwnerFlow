import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  Agent,
  PersistedOwnerV1,
  PersistedWorkerV1,
  BrowserState,
  PersistedProjectV1,
  PersistedStateV1,
  Project,
} from "@ownerflow/shared";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { Coordinator } from "../coordinator";
import { CoordinatorLogger } from "../diagnostics/logger";
import { inspectRepository } from "../git/repository";

let tempRoot: string;
let repoRoot: string;
let commonDir: string;

function git(args: string[]): string {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
}

async function createRepo(): Promise<void> {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-project-default-"));
  repoRoot = join(tempRoot, "repo");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Test"]);
  git(["config", "user.email", "ownerflow-test@example.invalid"]);
  await writeFile(join(repoRoot, "base.txt"), "base\n");
  git(["add", "base.txt"]);
  git(["commit", "-m", "base"]);
  git(["branch", "alternate"]);
  commonDir = await inspectRepository(repoRoot).then(
    (inspection) => inspection.commonDir,
  );
}

function makeProject(defaultBranch?: string): Project {
  return {
    id: "project-default",
    name: "Default Branch Project",
    repoPath: repoRoot,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    ownerRequests: [],
    gitCommonDir: commonDir,
    ...(defaultBranch ? { defaultBranch } : {}),
  };
}

function makePersistedProject(defaultBranch?: string): PersistedProjectV1 {
  return {
    id: "project-default",
    name: "Default Branch Project",
    repoRoot,
    gitCommonDir: commonDir,
    importedAt: "2026-11-23T00:00:00.000Z",
    trust: "trusted",
    owners: [],
    ...(defaultBranch ? { defaultBranch } : {}),
  };
}

function installState(
  coordinator: Coordinator,
  project: Project,
  persistedProject: PersistedProjectV1,
): void {
  const runtime = coordinator as unknown as {
    state: BrowserState;
    persistedState: PersistedStateV1;
  };
  runtime.state = {
    revision: 1,
    runtime: { status: "ready", message: "Ready" },
    projects: [project],
    activeProjectId: project.id,
    temporarySessions: [],
  };
  runtime.persistedState = { version: 1, projects: [persistedProject] };
}

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

test("persists the selected local default branch and switches the source checkout", async () => {
  await createRepo();
  let writtenState: PersistedStateV1 | undefined;
  const coordinator = new Coordinator({
    persistedStateWriter: async (state) => {
      writtenState = state;
    },
  });
  installState(coordinator, makeProject("main"), makePersistedProject("main"));

  await expect(
    coordinator.setProjectDefaultBranch("project-default", "alternate"),
  ).resolves.toEqual({ defaultBranch: "alternate" });

  expect(git(["branch", "--show-current"]).trim()).toBe("alternate");
  expect(writtenState?.projects[0]?.defaultBranch).toBe("alternate");
  expect(coordinator.snapshot().projects[0]?.defaultBranch).toBe("alternate");
});

test("frontend merge waits for an in-flight source Memory mutation", async () => {
  await createRepo();
  const ownerWorktreePath = join(tempRoot, "owner");
  git(["worktree", "add", "-b", "owner/test", ownerWorktreePath, "HEAD"]);
  await writeFile(join(ownerWorktreePath, "owner.txt"), "owner change\n");
  execFileSync("git", ["add", "owner.txt"], {
    cwd: ownerWorktreePath,
    encoding: "utf8",
  });
  execFileSync("git", ["commit", "-m", "owner change"], {
    cwd: ownerWorktreePath,
    encoding: "utf8",
  });

  const owner: Agent = {
    id: "owner-default",
    kind: "owner",
    name: "Backend Owner",
    prompt: "prompt",
    status: "Idle",
    origin: "live",
    conversationId: "owner-default-conversation",
    threadId: "thread-default",
    branch: "owner/test",
    worktreePath: ownerWorktreePath,
  };
  const project = { ...makeProject("main"), agents: [owner] };
  const persistedProject = {
    ...makePersistedProject("main"),
    owners: [
      {
        id: owner.id,
        clientCreateOwnerId: "create-owner-default",
        name: owner.name,
        prompt: owner.prompt,
        branch: owner.branch!,
        worktreePath: owner.worktreePath!,
        threadId: owner.threadId!,
      } as PersistedOwnerV1,
    ],
  };
  const coordinator = new Coordinator({
    persistedStateWriter: async () => undefined,
  });
  installState(coordinator, project, persistedProject);
  const preview = await coordinator.getOwnerDiffPreview(project.id, owner.id);
  const runtime = coordinator as unknown as {
    projectSourceMutationOrdering: {
      acquire(projectId: string): Promise<() => void>;
    };
  };
  const releaseMemoryWrite =
    await runtime.projectSourceMutationOrdering.acquire(project.id);
  let mergeSettled = false;
  const merge = coordinator
    .mergeOwnerToDefaultBranch(project.id, owner.id, {
      reviewId: preview.reviewId!,
      targetBranch: preview.targetBranch,
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    })
    .then((result) => {
      mergeSettled = true;
      return result;
    });
  await Promise.resolve();

  expect(mergeSettled).toBe(false);
  expect(git(["rev-parse", "main"]).trim()).toBe(preview.targetHead);
  expect(git(["branch", "--show-current"]).trim()).toBe("main");

  releaseMemoryWrite();
  await expect(merge).resolves.toMatchObject({
    merged: true,
    targetBranch: "main",
  });
  expect(git(["rev-parse", "main"]).trim()).toBe(preview.ownerHead);
});

test("commits only FlowMemory on the saved default before switching and blocks other dirty files", async () => {
  await createRepo();
  const coordinator = new Coordinator({
    persistedStateWriter: async () => undefined,
  });
  installState(coordinator, makeProject("main"), makePersistedProject("main"));

  await mkdir(join(repoRoot, "FlowMemory"));
  await writeFile(join(repoRoot, "FlowMemory", "guide.md"), "memory\n");
  await coordinator.setProjectDefaultBranch("project-default", "alternate");
  expect(git(["show", "main:FlowMemory/guide.md"])).toBe("memory\n");
  expect(git(["branch", "--show-current"]).trim()).toBe("alternate");

  await writeFile(join(repoRoot, "source-notes.txt"), "preserve\n");
  await expect(
    coordinator.setProjectDefaultBranch("project-default", "main"),
  ).rejects.toThrow("changes outside FlowMemory/");
  expect(git(["branch", "--show-current"]).trim()).toBe("alternate");
  expect(await readFile(join(repoRoot, "source-notes.txt"), "utf8")).toBe(
    "preserve\n",
  );
});

test("recovers a legacy project's Owner history on a dirty current default branch", async () => {
  await createRepo();
  const ownerWorktreePath = join(tempRoot, "owner");
  git(["worktree", "add", "-b", "owner/test", ownerWorktreePath, "HEAD"]);
  await writeFile(join(repoRoot, "source-notes.txt"), "preserve\n");
  const sourceHead = git(["rev-parse", "HEAD"]);
  const persistedProject: PersistedProjectV1 = {
    ...makePersistedProject(),
    open: true,
    owners: [
      {
        id: "owner-default",
        clientCreateOwnerId: "create-owner-default",
        name: "Gameplay Owner",
        prompt: "prompt",
        branch: "owner/test",
        worktreePath: ownerWorktreePath,
        threadId: "thread-default",
      },
    ],
  };
  let writtenState: PersistedStateV1 | undefined;
  const coordinator = new Coordinator({
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
    persistedStateReader: async () => ({
      version: 1,
      projects: [persistedProject],
    }),
    persistedStateWriter: async (state) => {
      writtenState = state;
    },
    createAppServer: () => ({
      initialize: async () => ({}),
      async request<T = unknown>(method: string): Promise<T> {
        if (method === "account/read")
          return { account: { type: "apiKey" } } as T;
        if (method === "model/list") return { data: [] } as T;
        if (method !== "thread/resume")
          throw new Error("Unexpected request: " + method);
        return {
          thread: {
            id: "thread-default",
            status: { type: "idle" },
            turns: [
              {
                id: "turn-before-restart",
                status: "completed",
                items: [
                  {
                    id: "message-before-restart",
                    type: "agentMessage",
                    text: "Saved reply",
                  },
                ],
              },
            ],
          },
        } as T;
      },
      notify: async () => {},
      respond: async () => {},
      reject: async () => {},
      stop: () => {},
    }),
  });
  onTestFinished(() => coordinator.shutdown());

  await coordinator.start();
  const project = coordinator.snapshot().projects[0];
  expect(project?.conversations[0]?.messages).toMatchObject([
    { id: "message-before-restart", body: "Saved reply" },
  ]);
  expect(writtenState?.projects[0]?.defaultBranch).toBe("main");
  expect(project?.defaultBranch).toBe("main");
  expect(project?.defaultBranchError).toBeUndefined();
  expect(git(["rev-parse", "HEAD"])).toBe(sourceHead);
  expect(git(["status", "--short"])).toBe("?? source-notes.txt\n");
  expect(await readFile(join(repoRoot, "source-notes.txt"), "utf8")).toBe(
    "preserve\n",
  );
});

test("resumes a persisted source Owner without refreshing the saved-branch index", async () => {
  await createRepo();
  const owner: PersistedOwnerV1 = {
    id: "owner-source-saved-branch",
    clientCreateOwnerId: "create-source-saved-branch",
    name: "Source Owner",
    prompt: "prompt",
    branch: "main",
    worktreePath: repoRoot,
    threadId: "thread-source-saved-branch",
    worktreeOrigin: "source",
    sourceBaselineHead: git(["rev-parse", "HEAD"]).trim(),
  };
  const persistedProject: PersistedProjectV1 = {
    ...makePersistedProject("main"),
    open: true,
    owners: [owner],
  };
  const resumeInputs: Array<{ cwd: string; threadId: string }> = [];
  const coordinator = new Coordinator({
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
    persistedStateReader: async () => ({
      version: 1,
      projects: [persistedProject],
    }),
    persistedStateWriter: async () => undefined,
    createAppServer: () => ({
      initialize: async () => ({}),
      async request<T = unknown>(method: string, params?: unknown): Promise<T> {
        if (method === "account/read")
          return { account: { type: "apiKey" } } as T;
        if (method === "model/list") return { data: [] } as T;
        if (method !== "thread/resume")
          throw new Error("Unexpected request: " + method);
        resumeInputs.push(params as { cwd: string; threadId: string });
        return {
          thread: {
            id: owner.threadId,
            status: { type: "idle" },
            turns: [],
          },
        } as T;
      },
      notify: async () => {},
      respond: async () => {},
      reject: async () => {},
      stop: () => {},
    }),
  });
  onTestFinished(() => coordinator.shutdown());

  const indexPath = join(commonDir, "index");
  const indexBytes = await readFile(indexPath);
  const sameContentTouch = new Date(Date.now() - 120_000);
  await utimes(join(repoRoot, "base.txt"), sameContentTouch, sameContentTouch);

  await coordinator.start();

  expect(await readFile(indexPath)).toEqual(indexBytes);
  expect(resumeInputs).toMatchObject([
    { threadId: owner.threadId, cwd: repoRoot },
  ]);
  expect(coordinator.snapshot().projects[0]?.agents[0]).toMatchObject({
    id: owner.id,
    worktreeOrigin: "source",
    worktreePath: repoRoot,
  });
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
});

test("restores a saved local branch from a clean detached source checkout", async () => {
  await createRepo();
  git(["switch", "--detach", "main"]);
  const coordinator = new Coordinator({
    persistedStateWriter: async () => undefined,
  });
  installState(coordinator, makeProject("main"), makePersistedProject("main"));
  const runtime = coordinator as unknown as {
    ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
  };

  await expect(
    runtime.ensureProjectDefaultBranch("project-default"),
  ).resolves.toBe(true);
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
});

test("reopens a saved branch when a same-named tag exists", async () => {
  await createRepo();
  git(["tag", "main"]);
  const inspection = await inspectRepository(repoRoot);
  expect(inspection.currentBranch).toBe("main");

  const coordinator = new Coordinator({
    persistedStateWriter: async () => undefined,
  });
  installState(coordinator, makeProject("main"), makePersistedProject("main"));
  const runtime = coordinator as unknown as {
    ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
  };

  await expect(
    runtime.ensureProjectDefaultBranch("project-default"),
  ).resolves.toBe(true);
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
});

test("keeps a clean unborn import reopenable on its symbolic local branch", async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-project-unborn-"));
  repoRoot = join(tempRoot, "repo");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  commonDir = (await inspectRepository(repoRoot)).commonDir;
  const coordinator = new Coordinator({
    persistedStateWriter: async () => undefined,
  });
  installState(coordinator, makeProject("main"), makePersistedProject("main"));
  const runtime = coordinator as unknown as {
    ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
  };

  await expect(
    runtime.ensureProjectDefaultBranch("project-default"),
  ).resolves.toBe(true);
  const inspection = await inspectRepository(repoRoot);
  expect(inspection.currentBranch).toBe("main");
  expect(inspection.currentHead).toBeNull();
  expect(inspection.clean).toBe(true);
});

test("resumes a persisted source Owner on a dirty unborn default branch", async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-project-source-unborn-"));
  repoRoot = join(tempRoot, "repo");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  commonDir = (await inspectRepository(repoRoot)).commonDir;
  await writeFile(join(repoRoot, "first-change.txt"), "before first commit\n");
  const owner: PersistedOwnerV1 = {
    id: "owner-source-unborn",
    clientCreateOwnerId: "create-source-unborn",
    name: "Source Owner",
    prompt: "prompt",
    branch: "main",
    worktreePath: repoRoot,
    threadId: "thread-source-unborn",
    worktreeOrigin: "source",
    sourceBaselineHead: null,
  };
  const persistedProject: PersistedProjectV1 = {
    ...makePersistedProject("main"),
    open: true,
    owners: [owner],
  };
  const resumeInputs: Array<{ cwd: string }> = [];
  const coordinator = new Coordinator({
    logger: new CoordinatorLogger({ writeLine: async () => {} }),
    persistedStateReader: async () => ({
      version: 1,
      projects: [persistedProject],
    }),
    persistedStateWriter: async () => undefined,
    createAppServer: () => ({
      initialize: async () => ({}),
      async request<T = unknown>(method: string, params?: unknown): Promise<T> {
        if (method === "account/read")
          return { account: { type: "apiKey" } } as T;
        if (method === "model/list") return { data: [] } as T;
        if (method !== "thread/resume")
          throw new Error("Unexpected request: " + method);
        resumeInputs.push(params as { cwd: string });
        return {
          thread: {
            id: owner.threadId,
            status: { type: "idle" },
            turns: [],
          },
        } as T;
      },
      notify: async () => {},
      respond: async () => {},
      reject: async () => {},
      stop: () => {},
    }),
  });
  onTestFinished(() => coordinator.shutdown());

  await coordinator.start();

  expect(resumeInputs).toMatchObject([
    { threadId: owner.threadId, cwd: repoRoot },
  ]);
  expect(coordinator.snapshot().projects[0]?.agents[0]).toMatchObject({
    id: owner.id,
    worktreeOrigin: "source",
    worktreePath: repoRoot,
  });
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
  expect((await inspectRepository(repoRoot)).currentHead).toBeNull();
  expect(git(["status", "--short"])).toBe("?? first-change.txt\n");
  expect(await readFile(join(repoRoot, "first-change.txt"), "utf8")).toBe(
    "before first commit\n",
  );
});

test("does not reopen a dirty unborn project without a persisted source Owner", async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-project-unborn-dirty-"));
  repoRoot = join(tempRoot, "repo");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  commonDir = (await inspectRepository(repoRoot)).commonDir;
  await writeFile(join(repoRoot, "first-change.txt"), "keep uncommitted\n");
  const coordinator = new Coordinator({
    persistedStateWriter: async () => undefined,
  });
  installState(coordinator, makeProject("main"), makePersistedProject("main"));
  const runtime = coordinator as unknown as {
    ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
  };

  await expect(
    runtime.ensureProjectDefaultBranch("project-default"),
  ).resolves.toBe(false);
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
  expect(await readFile(join(repoRoot, "first-change.txt"), "utf8")).toBe(
    "keep uncommitted\n",
  );
});

test("keeps a dirty source checkout intact and exposes a recoverable open error", async () => {
  await createRepo();
  git(["switch", "alternate"]);
  await writeFile(join(repoRoot, "uncommitted.txt"), "keep me\n");
  const coordinator = new Coordinator({
    persistedStateWriter: async () => undefined,
  });
  installState(coordinator, makeProject("main"), makePersistedProject("main"));
  const runtime = coordinator as unknown as {
    ensureProjectDefaultBranch(projectId: string): Promise<boolean>;
  };

  await expect(
    runtime.ensureProjectDefaultBranch("project-default"),
  ).resolves.toBe(false);
  expect(git(["branch", "--show-current"]).trim()).toBe("alternate");
  expect(await readFile(join(repoRoot, "uncommitted.txt"), "utf8")).toBe(
    "keep me\n",
  );
  expect(coordinator.snapshot().projects[0]).toMatchObject({
    defaultBranch: "main",
    defaultBranchError: expect.stringContaining("changes outside FlowMemory/"),
  });
});

test("branch retry resumes startup-skipped Owner and Worker sessions once", async () => {
  await createRepo();
  git(["switch", "alternate"]);
  await writeFile(join(repoRoot, "source-dirty.txt"), "preserve\n");
  const owner: Agent = {
    id: "owner-retry",
    kind: "owner",
    name: "Backend Owner",
    prompt: "prompt",
    status: "Idle",
    origin: "live",
    conversationId: "owner-retry-conversation",
    threadId: "thread-owner-retry",
    branch: "owner/retry",
    worktreePath: join(tempRoot, "owner-retry"),
  };
  const worker = {
    id: "worker-retry",
    kind: "worker",
    status: "Idle",
    ownerId: owner.id,
  } as unknown as Agent;
  const project = { ...makeProject("main"), agents: [owner, worker] };
  const persistedProject = {
    ...makePersistedProject("main"),
    owners: [
      {
        id: owner.id,
        clientCreateOwnerId: "create-owner-retry",
        name: owner.name,
        prompt: owner.prompt,
        branch: owner.branch!,
        worktreePath: owner.worktreePath!,
        threadId: owner.threadId!,
      } as PersistedOwnerV1,
    ],
    workers: [{ id: worker.id } as PersistedWorkerV1],
  };
  const coordinator = new Coordinator({
    persistedStateWriter: async () => undefined,
  });
  installState(coordinator, project, persistedProject);
  const lifecycle = (
    coordinator as unknown as {
      projectLifecycleController: {
        resumeOpenPersistedProjects(
          projects: readonly PersistedProjectV1[],
        ): Promise<void>;
        resumeProjectOwners(
          projectId: string,
          project: PersistedProjectV1,
          options?: unknown,
        ): Promise<void>;
        resumeProjectWorkers(
          projectId: string,
          project: PersistedProjectV1,
          options?: unknown,
        ): Promise<void>;
      };
    }
  ).projectLifecycleController;
  const resumeOwners = vi
    .spyOn(lifecycle, "resumeProjectOwners")
    .mockResolvedValue(undefined);
  const resumeWorkers = vi
    .spyOn(lifecycle, "resumeProjectWorkers")
    .mockResolvedValue(undefined);

  await lifecycle.resumeOpenPersistedProjects([persistedProject]);
  expect(resumeOwners).not.toHaveBeenCalled();
  expect(resumeWorkers).not.toHaveBeenCalled();
  await rm(join(repoRoot, "source-dirty.txt"));

  await coordinator.setProjectDefaultBranch("project-default", "main");
  await coordinator.setProjectDefaultBranch("project-default", "main");

  expect(resumeOwners).toHaveBeenCalledTimes(1);
  expect(resumeWorkers).toHaveBeenCalledTimes(1);
});
