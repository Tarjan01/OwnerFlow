import type {
  Agent,
  BrowserState,
  PersistedProjectV1,
  Project,
} from "@ownerflow/shared";
import { expect, test } from "vitest";
import { Coordinator } from "../coordinator";
import { createLiveProjectSkeleton } from "./state";

function persistedProject(
  developmentStage?: PersistedProjectV1["developmentStage"],
): PersistedProjectV1 {
  return {
    id: "project-stage",
    name: "Stage Project",
    repoRoot: "/work/repos/stage-project",
    gitCommonDir: "/work/repos/stage-project/.git",
    importedAt: "2026-11-18T00:00:00.000Z",
    trust: "trusted",
    owners: [],
    ...(developmentStage === undefined ? {} : { developmentStage }),
  };
}

function liveProject(stage?: Project["developmentStage"]): Project {
  const owner: Agent = {
    id: "owner-stage",
    kind: "owner",
    name: "Stage Owner",
    prompt: "prompt",
    status: "Active",
    origin: "live",
    conversationId: "owner-stage-conversation",
    threadId: "thread-stage",
    branch: "owner/stage",
    worktreePath: "/work/repos/stage-project/owner",
  };
  return {
    id: "project-stage",
    name: "Stage Project",
    repoPath: "/work/repos/stage-project",
    origin: "live",
    badge: "Live",
    selection: {
      kind: "conversation",
      conversationId: owner.conversationId,
    },
    memory: [],
    expandedFolderIds: [],
    conversations: [
      {
        id: owner.conversationId,
        kind: "owner",
        title: owner.name,
        origin: "live",
        agentId: owner.id,
        messages: [],
        timelineItems: [],
      },
    ],
    agents: [owner],
    ownerRequests: [],
    ...(stage === undefined ? {} : { developmentStage: stage }),
  };
}

function installState(
  coordinator: Coordinator,
  project: Project,
  persisted: PersistedProjectV1,
): void {
  const runtime = coordinator as unknown as {
    state: BrowserState;
    persistedState: { version: 1; projects: PersistedProjectV1[] };
  };
  runtime.state = {
    revision: 1,
    runtime: { status: "ready", message: "Ready" },
    projects: [project],
    activeProjectId: project.id,
    temporarySessions: [],
  };
  runtime.persistedState = { version: 1, projects: [persisted] };
}

test("sets and explicitly clears a project stage without interrupting its active agent", async () => {
  const writes: PersistedProjectV1[][] = [];
  const coordinator = new Coordinator({
    persistedStateWriter: async (state) => {
      writes.push(state.projects.map((project) => ({ ...project })));
    },
  });
  const project = liveProject();
  installState(coordinator, project, persistedProject());

  await expect(
    coordinator.setProjectDevelopmentStage("project-stage", "mvp"),
  ).resolves.toEqual({ developmentStage: "mvp" });
  expect(coordinator.snapshot().projects[0]?.developmentStage).toBe("mvp");
  expect(writes.at(-1)?.[0]?.developmentStage).toBe("mvp");
  expect(coordinator.snapshot().projects[0]?.agents[0]?.status).toBe("Active");

  await expect(
    coordinator.setProjectDevelopmentStage("project-stage", null),
  ).resolves.toEqual({ developmentStage: null });
  expect(coordinator.snapshot().projects[0]?.developmentStage).toBeNull();
  expect(writes.at(-1)?.[0]?.developmentStage).toBeNull();
  expect(coordinator.snapshot().projects[0]?.agents[0]?.status).toBe("Active");
});

test("hydrates missing and explicit null distinctly", () => {
  expect(createLiveProjectSkeleton(persistedProject()).developmentStage).toBe(
    undefined,
  );
  expect(
    createLiveProjectSkeleton(persistedProject(null)).developmentStage,
  ).toBeNull();
  expect(
    createLiveProjectSkeleton(persistedProject("mmp")).developmentStage,
  ).toBe("mmp");
});

test("rejects invalid stages before persistence", async () => {
  const writes: PersistedProjectV1[][] = [];
  const coordinator = new Coordinator({
    persistedStateWriter: async (state) => {
      writes.push(state.projects);
    },
  });
  installState(coordinator, liveProject(), persistedProject());
  const events: Array<{ type: string; project?: Project }> = [];
  coordinator.subscribe((event) => events.push(event));

  await expect(
    coordinator.setProjectDevelopmentStage("project-stage", "invalid" as never),
  ).rejects.toThrow("Development stage is invalid");
  expect(writes).toHaveLength(0);
  expect(events).toHaveLength(0);
});

test("persists a stage mutation without disrupting the active Agent", async () => {
  let persistedState = persistedProject();
  const coordinator = new Coordinator({
    persistedStateReader: async () => ({
      version: 1,
      projects: [persistedState],
    }),
    persistedStateWriter: async (state) => {
      persistedState = state.projects[0]!;
    },
  });
  installState(coordinator, liveProject(), persistedState);
  const events: Array<{ type: string; project?: Project }> = [];
  coordinator.subscribe((event) => events.push(event));

  await coordinator.setProjectDevelopmentStage("project-stage", "mlp");

  expect(persistedState.developmentStage).toBe("mlp");
  expect(coordinator.snapshot().projects[0]?.agents[0]?.status).toBe("Active");
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    type: "project.upserted",
    project: { developmentStage: "mlp" },
  });
});
