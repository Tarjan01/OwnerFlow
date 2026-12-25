import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { PersistedStateV1 } from "@ownerflow/shared";
import {
  createEmptyPersistedState,
  getStateFilePath,
  readPersistedState,
  writePersistedState,
} from "./persistence";

let tempDataDir = "";
let previousDataDir: string | undefined;

describe("persistence", () => {
  beforeEach(async () => {
    tempDataDir = await mkdtemp(join(tmpdir(), "ownerflow-persistence-"));
    previousDataDir = process.env.OWNERFLOW_DATA_DIR;
    process.env.OWNERFLOW_DATA_DIR = tempDataDir;
  });

  afterEach(async () => {
    if (previousDataDir === undefined) {
      delete process.env.OWNERFLOW_DATA_DIR;
    } else {
      process.env.OWNERFLOW_DATA_DIR = previousDataDir;
    }

    if (tempDataDir) {
      await rm(tempDataDir, { recursive: true, force: true });
    }
  });

  test("returns an empty state when no file exists", async () => {
    await expect(readPersistedState()).resolves.toEqual(
      createEmptyPersistedState(),
    );
  });

  test("removes the retired Artifact storage field from persisted state", async () => {
    await writeFile(
      getStateFilePath(),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: "project-a",
            artifactStorage: { mode: "project-local", lockedAt: "2026-12-01" },
          },
        ],
      }),
      "utf8",
    );

    await expect(readPersistedState()).resolves.toEqual({
      version: 1,
      projects: [{ id: "project-a" }],
    });
    const saved = JSON.parse(await readFile(getStateFilePath(), "utf8"));
    expect(saved.projects[0]).not.toHaveProperty("artifactStorage");
  });

  test("writes and reloads the persisted owner mapping without temp-file leftovers", async () => {
    const state: PersistedStateV1 = {
      version: 1,
      projects: [
        {
          id: "project-live-1",
          name: "Live Repo",
          repoRoot: "/work/repos/live-repo",
          gitCommonDir: "/work/repos/live-repo/.git",
          baseCommit: "0123456789abcdef0123456789abcdef01234567",
          importedAt: "2026-08-18T00:00:00.000Z",
          trust: "trusted",
          developmentStage: null,
          owners: [
            {
              id: "owner-1",
              clientCreateOwnerId: "owner-1-create",
              name: "Frontend Owner",
              prompt: "Keep the UI concise and truthful.",
              presetId: "frontend-owner",
              modelAutoCompactTokenLimit: 320_000,
              branch: "owner/frontend-owner-1234",
              worktreePath: "/tmp/ownerflow/worktrees/owner-1",
              threadId: "thread-1",
              contextLifecycle: {
                cycle: 2,
                snapshot: {
                  frozenAt: "2026-11-08T00:00:00.000Z",
                  values: ["OwnerFlow context cycle=2; segment=1\nFrozen text"],
                  clientUserMessageId: "message-2",
                },
              },
            },
          ],
          compactionMarkers: [
            {
              clientCompactionId: "compact-1",
              itemId: "compaction-compact-1",
              providerItemId: "provider-1",
              ownerId: "owner-1",
              threadId: "thread-1",
              createdAt: "2026-11-08T00:00:00.000Z",
              completed: true,
            },
          ],
        },
      ],
    };

    await writePersistedState(state);

    await expect(readPersistedState()).resolves.toEqual(state);
    await expect(readdir(tempDataDir)).resolves.toEqual(["state.json"]);
    expect(getStateFilePath()).toBe(join(tempDataDir, "state.json"));
    const legacyState = structuredClone(state);
    delete legacyState.projects[0].owners[0].contextLifecycle;
    delete legacyState.projects[0].compactionMarkers![0].completed;
    await writePersistedState(legacyState);
    await expect(readPersistedState()).resolves.toEqual(legacyState);
  });

  test("round-trips the source Owner origin and unborn baseline", async () => {
    const state: PersistedStateV1 = {
      version: 1,
      projects: [
        {
          id: "project-source",
          name: "Source Project",
          repoRoot: "/work/source",
          gitCommonDir: "/work/source/.git",
          importedAt: "2026-12-12T00:00:00.000Z",
          trust: "trusted",
          owners: [
            {
              id: "owner-source",
              clientCreateOwnerId: "create-source",
              name: "Source Owner",
              prompt: "prompt",
              branch: "main",
              worktreePath: "/work/source",
              threadId: "thread-source",
              worktreeOrigin: "source",
              sourceBaselineHead: null,
            },
          ],
        },
      ],
    };

    await writePersistedState(state);

    await expect(readPersistedState()).resolves.toEqual(state);
  });

  test("rejects invalid persisted Worker context settings", async () => {
    await writeFile(
      getStateFilePath(),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: "project-a",
            workers: [
              {
                id: "worker-a",
                modelContextWindow: 0,
              },
            ],
          },
        ],
      }),
      "utf8",
    );

    await expect(readPersistedState()).rejects.toThrow(
      "Persisted Worker modelContextWindow must be a positive integer",
    );
  });

  test("rejects over-limit Owner and Worker soft limits before state is restored", async () => {
    await writeFile(
      getStateFilePath(),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: "project-a",
            owners: [],
            workers: [
              {
                id: "worker-a",
                modelAutoCompactTokenLimit: 1_000_001,
              },
            ],
          },
        ],
      }),
      "utf8",
    );

    await expect(readPersistedState()).rejects.toThrow(
      "Persisted Worker modelAutoCompactTokenLimit must be an integer from 1 to 1000000",
    );

    await writeFile(
      getStateFilePath(),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: "project-owner-a",
            owners: [
              {
                id: "owner-a",
                modelAutoCompactTokenLimit: 1_000_001,
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    await expect(readPersistedState()).rejects.toThrow(
      "Persisted Owner modelAutoCompactTokenLimit must be an integer from 1 to 1000000",
    );
  });

  test("rejects invalid persisted project development stages", async () => {
    await writeFile(
      getStateFilePath(),
      JSON.stringify({
        version: 1,
        projects: [
          {
            id: "project-a",
            developmentStage: "invalid",
          },
        ],
      }),
      "utf8",
    );

    await expect(readPersistedState()).rejects.toThrow(
      "Persisted Project developmentStage must be mvp, mmp, mlp, null, or absent",
    );
  });

  test("round-trips an explicit development-stage clear", async () => {
    const state: PersistedStateV1 = {
      version: 1,
      projects: [
        {
          id: "project-stage-clear",
          name: "Stage Clear",
          repoRoot: "/work/repos/stage-clear",
          gitCommonDir: "/work/repos/stage-clear/.git",
          importedAt: "2026-11-18T00:00:00.000Z",
          trust: "trusted",
          owners: [],
          developmentStage: null,
        },
      ],
    };

    await writePersistedState(state);

    await expect(readPersistedState()).resolves.toEqual(state);
  });
});
