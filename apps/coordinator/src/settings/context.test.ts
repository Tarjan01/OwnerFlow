import type {
  PersistedOwnerV1,
  PersistedProjectV1,
  PersistedWorkerV1,
  PersistedTemporarySessionV1,
} from "@ownerflow/shared";
import { expect, test, vi } from "vitest";
import { ContextService, type ContextServiceHost } from "./context";

function fixture() {
  const owner: PersistedOwnerV1 = {
    id: "owner-a",
    clientCreateOwnerId: "create-a",
    name: "Backend Owner",
    prompt: "Profile",
    branch: "owner/backend",
    worktreePath: "/work/owner-a",
    threadId: "thread-a",
  };
  const project: PersistedProjectV1 = {
    id: "project-a",
    name: "Project",
    repoRoot: "/work/project",
    gitCommonDir: "/work/project/.git",
    importedAt: "2026-11-08T00:00:00.000Z",
    trust: "trusted",
    owners: [owner],
  };
  const host: ContextServiceHost = {
    isAppServerAvailable: () => true,
    appServerUnavailableMessage: () => "Unavailable",
    getOwnerContextDelivery: vi.fn(() => ({
      state: "accepted" as const,
      turnId: "turn-a",
    })),
    getOwnerContextAdditionalContext: vi.fn(() => undefined),
    readThread: vi.fn(async () => ({})),
    getWorkerArtifactStagingPath: () => undefined,
    getWorkerTemporaryDocumentsPath: () => "/data/temp/worker-a",
    loadContextSections: vi.fn(async () => ({
      skills: { status: "empty" as const, items: [] },
      mcpServers: { status: "empty" as const, items: [] },
      effectiveConfig: { status: "empty" as const, items: [] },
    })),
  };
  const service = new ContextService(host);
  return { owner, project, host, service };
}

test.each([0, 4])(
  "cycle %i without frozen values is waiting for dispatch",
  async (cycle) => {
    const setup = fixture();
    if (cycle) setup.owner.contextLifecycle = { cycle };
    const response = await setup.service.assembleContext(
      { kind: "owner", project: setup.project, owner: setup.owner },
      true,
    );
    expect(response.applicationContext).toMatchObject({
      status: "empty",
      records: [],
    });
    expect(response.applicationContext.message).toContain(
      `Cycle ${cycle} awaits`,
    );
    expect(setup.host.getOwnerContextDelivery).not.toHaveBeenCalled();
    expect(response.developerInstructions.status).toBe("unavailable");
  },
);

test.each(["accepted", "in-flight", "uncertain", "awaiting-dispatch"] as const)(
  "Inspector shows frozen values and honest %s metadata",
  async (state) => {
    const setup = fixture();
    setup.owner.contextLifecycle = {
      cycle: 2,
      snapshot: {
        frozenAt: "2026-11-08T00:00:00.000Z",
        values: [
          "OwnerFlow context cycle=2; segment=1\nFrozen workflow",
          "OwnerFlow context cycle=2; segment=2\nFrozen state",
        ],
        ...(state !== "awaiting-dispatch"
          ? { clientUserMessageId: "message-a" }
          : {}),
      },
    };
    setup.host.getOwnerContextDelivery = () => ({
      state: state === "awaiting-dispatch" ? "uncertain" : state,
    });
    const target = {
      kind: "owner" as const,
      project: setup.project,
      owner: setup.owner,
    };
    const first = await setup.service.assembleContext(target, false);
    setup.project.name = "Changed current project";
    const refreshed = await setup.service.assembleContext(target, true);
    expect(refreshed.applicationContext).toEqual(first.applicationContext);
    expect(first.applicationContext.records[0]).toMatchObject({
      source: "ownerflow-persisted",
      temporalScope: "historical-exact",
      value: { cycle: 2, frozenAt: "2026-11-08T00:00:00.000Z", state },
    });
    expect(first.applicationContext.records[0].detail).toContain(
      "not model consumption",
    );
    expect(
      first.applicationContext.records.slice(1).map((record) => record.value),
    ).toEqual(setup.owner.contextLifecycle.snapshot!.values);
  },
);

test("historical static instructions expose warm-thread compatibility limits", async () => {
  const setup = fixture();
  setup.owner.developerContext = {
    developerInstructions: "Old static workflow",
    provenance: "thread-start",
  };
  const response = await setup.service.assembleContext(
    { kind: "owner", project: setup.project, owner: setup.owner },
    false,
  );
  expect(response.developerInstructions.records[0]).toMatchObject({
    value: "Old static workflow",
    temporalScope: "historical-exact",
  });
  expect(response.developerInstructions.records[0].detail).toContain(
    "until cold resume",
  );
});

test("Worker and temporary contexts retain their own static instructions", async () => {
  const setup = fixture();
  const worker: PersistedWorkerV1 = {
    id: "worker-a",
    clientCreateWorkerId: "worker-create",
    ownerId: setup.owner.id,
    name: "Alice",
    task: "Task",
    prompt: "Worker profile",
    presetId: "preset",
    model: "gpt-6.1-sol",
    threadId: "thread-worker",
    workspaceAccess: "read-only",
    createdAt: "2026-11-08T00:00:00.000Z",
    developerContext: {
      developerInstructions: "Worker instructions",
      provenance: "thread-start",
    },
  };
  const workerResponse = await setup.service.assembleContext(
    { kind: "worker", project: setup.project, owner: setup.owner, worker },
    false,
  );
  expect(workerResponse.applicationContext.status).toBe("empty");
  expect(workerResponse.developerInstructions.records[0].value).toBe(
    "Worker instructions",
  );
  expect(workerResponse.runtimeInputs.records).toContainEqual(
    expect.objectContaining({
      label: "Temporary documents path",
      value: "/data/temp/worker-a",
    }),
  );
  const session: PersistedTemporarySessionV1 = {
    id: "session-a",
    clientCreateTemporarySessionId: "temporary-create",
    title: "Temporary",
    threadId: "thread-temporary",
    scratchPath: "/tmp/scratch",
    presetKind: "owner",
    presetId: "owner",
    model: "gpt-6.1-sol",
    developerInstructions: "Temporary instructions",
    createdAt: "2026-11-08T00:00:00.000Z",
    updatedAt: "2026-11-08T00:00:00.000Z",
    permissions: { network: false, localRead: true, localWrite: false },
  };
  const temporaryResponse = await setup.service.assembleContext(
    { kind: "temporary-session", session },
    false,
  );
  expect(temporaryResponse.applicationContext.status).toBe("empty");
  expect(temporaryResponse.developerInstructions.records[0].value).toBe(
    "Temporary instructions",
  );
  expect(setup.host.getOwnerContextDelivery).not.toHaveBeenCalled();
});

test("Inspector includes cycle-scoped scratch context attached to a legacy snapshot", async () => {
  const setup = fixture();
  setup.owner.contextLifecycle = {
    cycle: 2,
    snapshot: {
      frozenAt: "2026-11-08T00:00:00.000Z",
      values: ["OwnerFlow context cycle=2; segment=1\nFrozen legacy context"],
      clientUserMessageId: "message-a",
    },
  };
  setup.host.getOwnerContextAdditionalContext = vi.fn(() => ({
    "ownerflow-temporary-documents-cycle-2": {
      kind: "application" as const,
      value: "Temporary document directory: /data/temp/owner-a",
    },
    "ownerflow-worker-context-01": {
      kind: "application" as const,
      value: "Duplicate base context entry",
    },
  }));

  const response = await setup.service.assembleContext(
    { kind: "owner", project: setup.project, owner: setup.owner },
    true,
  );

  expect(response.applicationContext.records).toContainEqual(
    expect.objectContaining({
      label: "ownerflow-temporary-documents-cycle-2",
      value: "Temporary document directory: /data/temp/owner-a",
    }),
  );
  expect(response.applicationContext.records).not.toContainEqual(
    expect.objectContaining({ label: "ownerflow-worker-context-01" }),
  );
});
