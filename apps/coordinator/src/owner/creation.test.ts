import type {
  Agent,
  PersistedOwnerV1,
  PersistedRetainedWorktreeV1,
  Project,
  RepositoryInspectionResponse,
} from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addManagedWorktree,
  inspectManagedWorktree,
  inspectProjectSource,
  inspectRepository,
} from "../git/repository";
import { EMPTY_BASE_INSTRUCTIONS } from "../app-server/protocol";
import {
  OwnerCreationController,
  type OwnerCreationControllerHost,
} from "./creation";

vi.mock("../git/repository", () => ({
  addManagedWorktree: vi.fn(async () => {}),
  inspectManagedWorktree: vi.fn(),
  inspectProjectSource: vi.fn(),
  inspectRepository: vi.fn(),
  removeManagedWorktree: vi.fn(),
  GitError: class GitError extends Error {},
}));

let dataDirectory: string;
afterEach(async () => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  if (dataDirectory) await rm(dataDirectory, { recursive: true, force: true });
});

function sourceInspection(
  currentHead: string | null,
  currentBranch = "main",
): RepositoryInspectionResponse {
  return {
    repoPath: "/work/project",
    canonicalRoot: "/work/project",
    commonDir: "/work/project/.git",
    currentBranch,
    currentHead,
    shortHead: currentHead?.slice(0, 7) ?? null,
    clean: true,
    dirtyPaths: [],
    isBare: false,
    alreadyTrusted: false,
    trustKeyPath: 'projects."/work/project".trust_level',
  };
}

function createProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "project-a",
    name: "Project",
    repoPath: "/work/project",
    gitCommonDir: "/work/project/.git",
    baseCommit: "import-time-base",
    defaultBranch: "main",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    workers: [],
    ownerRequests: [],
    retainedWorktrees: [],
    ...overrides,
  } as Project;
}

function createSetup(
  options: {
    project?: Project;
    retainedWorktrees?: PersistedRetainedWorktreeV1[];
  } = {},
) {
  let currentProject = options.project ?? createProject();
  let retainedWorktrees = options.retainedWorktrees ?? [];
  const persistedOwners: PersistedOwnerV1[] = [];
  let threadCount = 0;
  let blockThreadStart = false;
  let signalThreadStart!: () => void;
  let releaseThreadStart!: () => void;
  const threadStartStarted = new Promise<void>((resolve) => {
    signalThreadStart = resolve;
  });
  const threadStartGate = new Promise<void>((resolve) => {
    releaseThreadStart = resolve;
  });
  const startThread = vi.fn(async ({ cwd }: { cwd: string }) => {
    signalThreadStart();
    if (blockThreadStart) await threadStartGate;
    threadCount += 1;
    const threadId = "thread-" + threadCount;
    return { threadId, thread: { id: threadId, cwd } };
  });
  const host: OwnerCreationControllerHost = {
    getProject: () => currentProject,
    getPersistedProject: () => ({
      repoRoot: currentProject.repoPath,
      gitCommonDir: currentProject.gitCommonDir!,
      defaultBranch: currentProject.defaultBranch,
      retainedWorktrees,
    }),
    findPersistedOwnerByCreateId: (_projectId, clientCreateOwnerId) =>
      persistedOwners.find(
        (owner) => owner.clientCreateOwnerId === clientCreateOwnerId,
      ),
    resolveCreateOwnerSettings: (model, effort) => ({
      model,
      effort: effort ?? "medium",
    }),
    resolveOwnerEffort: (owner) => owner.effort ?? "medium",
    assertProjectLifecycleAllowsMutation: () => {},
    acquireProjectSourceMutation: async () => () => {},
    beginProjectOperation: () => ({
      projectId: currentProject.id,
      promise: Promise.resolve(),
    }),
    finishProjectOperation: () => {},
    acquireAppServer: async () => ({
      writeWorktreeTrust: async () => {},
      readWorktreeTrustLevel: async () => "trusted",
      startThread,
      unsubscribeThread: async () => {},
    }),
    createOwnerMcpBinding: () => undefined,
    persistCreatedOwner: async ({ owner, adoptedWorktreePath }) => {
      persistedOwners.push(owner);
      if (adoptedWorktreePath) {
        retainedWorktrees = retainedWorktrees.filter(
          (worktree) => worktree.worktreePath !== adoptedWorktreePath,
        );
      }
    },
    publishCreatedOwner: ({ baseProject, owner, adoptedWorktreePath }) => {
      const ownerAgent = {
        ...owner,
        kind: "owner",
        status: "Idle",
        origin: "live",
        conversationId: owner.id + "-conversation",
      } as Agent;
      currentProject = {
        ...baseProject,
        agents: [...baseProject.agents, ownerAgent],
        conversations: [
          ...baseProject.conversations,
          {
            id: owner.id + "-conversation",
            kind: "owner",
            title: owner.name,
            origin: "live",
            agentId: owner.id,
            messages: [],
            timelineItems: [],
          },
        ],
        retainedWorktrees: (baseProject.retainedWorktrees ?? []).filter(
          (worktree) => worktree.worktreePath !== adoptedWorktreePath,
        ),
      };
      return { project: currentProject, owner: ownerAgent };
    },
    applyOwnerThreadSnapshot: () => {},
    refreshProjectGitStatus: async () => currentProject,
    createDeferredPromise: <Value>() => {
      let resolve!: (value: Value) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      return { promise, resolve, reject };
    },
    log: async () => {},
  };
  return {
    host,
    startThread,
    persistedOwners,
    blockThreadStart: () => {
      blockThreadStart = true;
    },
    threadStartStarted,
    releaseThreadStart,
    updateProject: (updater: (project: Project) => Project) => {
      currentProject = updater(currentProject);
    },
    setPersistedRetainedWorktrees: (
      worktrees: PersistedRetainedWorktreeV1[],
    ) => {
      retainedWorktrees = worktrees;
    },
    get project() {
      return currentProject;
    },
  };
}

function createRequest(
  clientCreateOwnerId: string,
  name: string,
  worktree:
    | { kind: "new" }
    | { kind: "retained"; worktreePath: string }
    | { kind: "source" },
) {
  return {
    clientCreateOwnerId,
    name,
    prompt: "Owner profile",
    model: "gpt-6.1-sol",
    worktree,
  };
}

test("creates and replays a source Owner at the imported checkout", async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-creation-source-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  vi.mocked(inspectProjectSource).mockResolvedValue(
    sourceInspection("full-source-head-0123456789"),
  );
  const setup = createSetup();
  const controller = new OwnerCreationController(setup.host);
  const request = createRequest("create-source", "Source Owner", {
    kind: "source",
  });

  const response = await controller.createOwner("project-a", request);
  const replay = await controller.createOwner("project-a", request);

  expect(response.owner).toMatchObject({
    worktreeOrigin: "source",
    worktreePath: "/work/project",
    branch: "main",
  });
  expect(setup.persistedOwners[0]).toMatchObject({
    worktreeOrigin: "source",
    sourceBaselineHead: "full-source-head-0123456789",
    worktreePath: "/work/project",
  });
  expect(setup.startThread).toHaveBeenCalledWith(
    expect.objectContaining({ cwd: "/work/project" }),
  );
  expect(
    vi.mocked(inspectProjectSource).mock.invocationCallOrder[0],
  ).toBeLessThan(setup.startThread.mock.invocationCallOrder[0]!);
  expect(addManagedWorktree).not.toHaveBeenCalled();
  expect(inspectProjectSource).toHaveBeenCalledWith(
    "/work/project",
    "/work/project/.git",
  );
  expect(replay.owner.id).toBe(response.owner.id);
  expect(setup.startThread).toHaveBeenCalledTimes(1);
});

test("persists a null baseline for a source Owner on an unborn checkout", async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-creation-source-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  vi.mocked(inspectProjectSource).mockResolvedValue(sourceInspection(null));
  const setup = createSetup();
  const controller = new OwnerCreationController(setup.host);

  await controller.createOwner(
    "project-a",
    createRequest("create-unborn-source", "Source Owner", {
      kind: "source",
    }),
  );

  expect(setup.persistedOwners[0]).toMatchObject({
    worktreeOrigin: "source",
    sourceBaselineHead: null,
  });
});

test("allows concurrent source Owner creation while preserving one shared path", async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-creation-source-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  vi.mocked(inspectProjectSource).mockResolvedValue(
    sourceInspection("shared-source-head"),
  );
  const setup = createSetup();
  setup.blockThreadStart();
  const controller = new OwnerCreationController(setup.host);
  const first = controller.createOwner(
    "project-a",
    createRequest("create-source-a", "Source Owner A", { kind: "source" }),
  );
  await setup.threadStartStarted;
  const second = controller.createOwner(
    "project-a",
    createRequest("create-source-b", "Source Owner B", { kind: "source" }),
  );

  setup.releaseThreadStart();
  const responses = await Promise.all([first, second]);

  expect(new Set(responses.map((entry) => entry.owner.id)).size).toBe(2);
  expect(responses.map((entry) => entry.owner.worktreePath)).toEqual([
    "/work/project",
    "/work/project",
  ]);
  expect(
    setup.project.agents.filter((agent) => agent.kind === "owner"),
  ).toHaveLength(2);
  expect(setup.startThread).toHaveBeenCalledTimes(2);
  expect(addManagedWorktree).not.toHaveBeenCalled();
});

test("creates an Owner from current source HEAD with empty static instructions", async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-creation-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  vi.mocked(inspectRepository).mockResolvedValue(
    sourceInspection("current-source-head"),
  );
  const setup = createSetup();
  const config = { mcp_servers: { ownerflow: { enabled: true } } };
  setup.host.createOwnerMcpBinding = () => ({
    config,
    register: vi.fn(),
    discard: vi.fn(),
  });
  const response = await new OwnerCreationController(setup.host).createOwner(
    "project-a",
    createRequest("create-a", "Backend Owner", { kind: "new" }),
  );

  expect(response.owner.threadId).toBe("thread-1");
  expect(setup.startThread).toHaveBeenCalledWith(
    expect.objectContaining({
      baseInstructions: EMPTY_BASE_INSTRUCTIONS,
      config,
      developerInstructions: "",
      model: "gpt-6.1-sol",
    }),
  );
  expect(addManagedWorktree).toHaveBeenCalledWith(
    "/work/project",
    expect.stringMatching(/^owner\/backend-owner-/),
    expect.stringMatching(/owner-[^/]+$/),
    "current-source-head",
  );
  expect(setup.persistedOwners[0]?.developerContext).toEqual({
    developerInstructions: "",
    provenance: "thread-start",
  });
  expect(setup.persistedOwners[0]?.contextLifecycle).toBeUndefined();
});

test("Owner creation reads source HEAD only after the source mutation gate releases", async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-creation-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  let releaseGate!: () => void;
  let signalGateAcquired!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const acquired = new Promise<void>((resolve) => {
    signalGateAcquired = resolve;
  });
  const setup = createSetup();
  setup.host.acquireProjectSourceMutation = async () => {
    signalGateAcquired();
    await gate;
    return () => {};
  };
  vi.mocked(inspectRepository).mockResolvedValueOnce(
    sourceInspection("alternate-source-head", "alternate"),
  );
  const creating = new OwnerCreationController(setup.host).createOwner(
    "project-a",
    createRequest("create-a", "Backend Owner", { kind: "new" }),
  );
  await acquired;

  expect(inspectRepository).not.toHaveBeenCalled();
  setup.updateProject((project) => ({
    ...project,
    defaultBranch: "alternate",
  }));
  releaseGate();
  await creating;

  expect(addManagedWorktree).toHaveBeenCalledWith(
    "/work/project",
    expect.stringMatching(/^owner\/backend-owner-/),
    expect.stringMatching(/owner-[^/]+$/),
    "alternate-source-head",
  );
});

test("creates multiple Owners with separate branches, worktrees, and threads", async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-creation-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  vi.mocked(inspectRepository).mockResolvedValue(
    sourceInspection("current-source-head"),
  );
  const retainedWorktrees = [
    {
      worktreePath: "/work/retained-a",
      branch: "owner/retained-a",
      repoRoot: "/work/project",
      gitCommonDir: "/work/project/.git",
    },
    {
      worktreePath: "/work/retained-b",
      branch: "owner/retained-b",
      repoRoot: "/work/project",
      gitCommonDir: "/work/project/.git",
    },
  ];
  const setup = createSetup({ retainedWorktrees });
  const controller = new OwnerCreationController(setup.host);

  const first = await controller.createOwner(
    "project-a",
    createRequest("create-a", "Backend Owner", { kind: "new" }),
  );
  const second = await controller.createOwner(
    "project-a",
    createRequest("create-b", "Frontend Owner", { kind: "new" }),
  );

  expect(new Set([first.owner.id, second.owner.id]).size).toBe(2);
  expect(new Set([first.owner.branch, second.owner.branch]).size).toBe(2);
  expect(
    new Set([first.owner.worktreePath, second.owner.worktreePath]).size,
  ).toBe(2);
  expect(new Set([first.owner.threadId, second.owner.threadId]).size).toBe(2);
  expect(
    setup.project.agents.filter((agent) => agent.kind === "owner"),
  ).toHaveLength(2);
  expect(addManagedWorktree).toHaveBeenCalledTimes(2);
});

test("adopts only the selected retained worktree and starts a new thread", async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-creation-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  const retainedWorktrees = [
    {
      worktreePath: "/work/retained-a",
      branch: "owner/retained-a",
      repoRoot: "/work/project",
      gitCommonDir: "/work/project/.git",
    },
    {
      worktreePath: "/work/retained-b",
      branch: "owner/retained-b",
      repoRoot: "/work/project",
      gitCommonDir: "/work/project/.git",
    },
  ];
  const activeOwner = {
    id: "owner-active",
    kind: "owner",
    name: "Active Owner",
    prompt: "",
    status: "Idle",
    origin: "live",
    conversationId: "owner-active-conversation",
    worktreePath: "/work/active",
  } as Agent;
  const setup = createSetup({
    project: createProject({ agents: [activeOwner] }),
    retainedWorktrees,
  });
  vi.mocked(inspectManagedWorktree).mockResolvedValue(
    sourceInspection("retained-head", "owner/retained-b"),
  );
  const controller = new OwnerCreationController(setup.host);
  const request = createRequest("create-adopted", "New Owner", {
    kind: "retained",
    worktreePath: "/work/retained-b",
  });

  const response = await controller.createOwner("project-a", request);

  expect(response.owner.id).not.toBe(activeOwner.id);
  expect(response.owner.worktreePath).toBe("/work/retained-b");
  expect(response.owner.branch).toBe("owner/retained-b");
  expect(response.owner.worktreeOrigin).toBe("adopted");
  expect(response.owner.threadId).toBe("thread-1");
  expect(setup.startThread).toHaveBeenCalledWith(
    expect.objectContaining({ cwd: "/work/retained-b" }),
  );
  expect(addManagedWorktree).not.toHaveBeenCalled();
  expect(setup.persistedOwners[0]?.worktreePath).toBe("/work/retained-b");
  await expect(
    controller.createOwner("project-a", request),
  ).resolves.toMatchObject({ owner: { id: response.owner.id } });
  await expect(
    controller.createOwner("project-a", {
      ...request,
      worktree: { kind: "retained", worktreePath: "/work/retained-a" },
    }),
  ).rejects.toThrow("clientCreateOwnerId conflicts with an existing Owner");
  expect(setup.startThread).toHaveBeenCalledTimes(1);
});

test("publishes against the latest Project after gated Owner creation", async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "ownerflow-creation-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  const retainedWorktrees = [
    {
      worktreePath: "/work/retained-a",
      branch: "owner/retained-a",
      repoRoot: "/work/project",
      gitCommonDir: "/work/project/.git",
    },
    {
      worktreePath: "/work/retained-b",
      branch: "owner/retained-b",
      repoRoot: "/work/project",
      gitCommonDir: "/work/project/.git",
    },
  ];
  const originalOwner = {
    id: "owner-original",
    kind: "owner",
    name: "Original Owner",
    prompt: "",
    status: "Idle",
    origin: "live",
    conversationId: "owner-original-conversation",
    worktreePath: "/work/original",
  } as Agent;
  const originalConversation: Project["conversations"][number] = {
    id: "owner-original-conversation",
    kind: "owner",
    title: "Original Owner",
    origin: "live",
    agentId: originalOwner.id,
    messages: [],
    timelineItems: [],
  };
  const setup = createSetup({
    project: createProject({
      agents: [originalOwner],
      conversations: [originalConversation],
      selection: {
        kind: "conversation",
        conversationId: originalConversation.id,
      },
      retainedWorktrees,
    }),
    retainedWorktrees,
  });
  setup.blockThreadStart();
  vi.mocked(inspectManagedWorktree).mockResolvedValue(
    sourceInspection("retained-head", "owner/retained-b"),
  );

  const creation = new OwnerCreationController(setup.host).createOwner(
    "project-a",
    createRequest("create-latest", "New Owner", {
      kind: "retained",
      worktreePath: "/work/retained-b",
    }),
  );
  await setup.threadStartStarted;

  const concurrentOwner = {
    id: "owner-concurrent",
    kind: "owner",
    name: "Concurrent Owner",
    prompt: "",
    status: "Active",
    origin: "live",
    conversationId: "owner-concurrent-conversation",
    worktreePath: "/work/concurrent",
  } as Agent;
  const concurrentConversation: Project["conversations"][number] = {
    id: concurrentOwner.conversationId,
    kind: "owner",
    title: concurrentOwner.name,
    origin: "live",
    agentId: concurrentOwner.id,
    messages: [],
    timelineItems: [],
  };
  const concurrentRetainedWorktree = {
    worktreePath: "/work/retained-c",
    branch: "owner/retained-c",
    repoRoot: "/work/project",
    gitCommonDir: "/work/project/.git",
  };
  setup.updateProject((project) => ({
    ...project,
    agents: [
      ...project.agents.filter((agent) => agent.id !== originalOwner.id),
      concurrentOwner,
    ],
    conversations: [
      ...project.conversations.filter(
        (conversation) => conversation.id !== originalConversation.id,
      ),
      concurrentConversation,
    ],
    selection: {
      kind: "conversation",
      conversationId: concurrentConversation.id,
    },
    currentBranch: "latest-source-branch",
    retainedWorktrees: [
      ...(project.retainedWorktrees ?? []),
      concurrentRetainedWorktree,
    ],
  }));
  setup.setPersistedRetainedWorktrees([
    ...retainedWorktrees,
    concurrentRetainedWorktree,
  ]);
  setup.releaseThreadStart();

  const response = await creation;

  expect(response.project.agents.map((agent) => agent.id)).toEqual([
    concurrentOwner.id,
    response.owner.id,
  ]);
  expect(
    response.project.agents.find((agent) => agent.id === concurrentOwner.id)
      ?.status,
  ).toBe("Active");
  expect(
    response.project.conversations.map((conversation) => conversation.id),
  ).toEqual([concurrentConversation.id, response.owner.conversationId]);
  expect(response.project.selection).toEqual({
    kind: "conversation",
    conversationId: concurrentConversation.id,
  });
  expect(response.project.currentBranch).toBe("latest-source-branch");
  expect(
    response.project.retainedWorktrees?.map(
      (worktree) => worktree.worktreePath,
    ),
  ).toEqual(["/work/retained-a", "/work/retained-c"]);
  expect(
    response.project.agents.some((agent) => agent.id === originalOwner.id),
  ).toBe(false);
});

test("rejects an unrecorded retained worktree selector", async () => {
  const setup = createSetup();

  await expect(
    new OwnerCreationController(setup.host).createOwner(
      "project-a",
      createRequest("create-a", "Owner", {
        kind: "retained",
        worktreePath: "/work/unrecorded",
      }),
    ),
  ).rejects.toThrow("not retained by this project");
  expect(inspectManagedWorktree).not.toHaveBeenCalled();
});

test("rejects removed and active retained worktrees", async () => {
  const retainedWorktree = {
    worktreePath: "/work/retained",
    branch: "owner/retained",
    repoRoot: "/work/project",
    gitCommonDir: "/work/project/.git",
  };
  const removedSetup = createSetup({
    retainedWorktrees: [{ ...retainedWorktree, removed: true }],
  });
  await expect(
    new OwnerCreationController(removedSetup.host).createOwner(
      "project-a",
      createRequest("create-removed", "Owner", {
        kind: "retained",
        worktreePath: retainedWorktree.worktreePath,
      }),
    ),
  ).rejects.toThrow("worktree was removed");

  const activeOwner = {
    id: "owner-active",
    kind: "owner",
    name: "Active Owner",
    prompt: "",
    status: "Idle",
    origin: "live",
    conversationId: "owner-active-conversation",
    worktreePath: retainedWorktree.worktreePath,
  } as Agent;
  const activeSetup = createSetup({
    project: createProject({ agents: [activeOwner] }),
    retainedWorktrees: [retainedWorktree],
  });
  await expect(
    new OwnerCreationController(activeSetup.host).createOwner(
      "project-a",
      createRequest("create-active", "Owner", {
        kind: "retained",
        worktreePath: retainedWorktree.worktreePath,
      }),
    ),
  ).rejects.toThrow("already assigned to a live Owner");
  expect(inspectManagedWorktree).not.toHaveBeenCalled();
});

test("rejects an unavailable retained worktree", async () => {
  const retainedWorktree = {
    worktreePath: "/work/retained",
    branch: "owner/retained",
    repoRoot: "/work/project",
    gitCommonDir: "/work/project/.git",
  };
  const setup = createSetup({ retainedWorktrees: [retainedWorktree] });
  vi.mocked(inspectManagedWorktree).mockRejectedValue(new Error("missing"));

  await expect(
    new OwnerCreationController(setup.host).createOwner(
      "project-a",
      createRequest("create-unavailable", "Owner", {
        kind: "retained",
        worktreePath: retainedWorktree.worktreePath,
      }),
    ),
  ).rejects.toThrow("missing or unavailable");
  expect(addManagedWorktree).not.toHaveBeenCalled();
});
