import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  workerPermissionForPreset,
  workerPermissionPolicy,
} from "./permissions";

describe("workerPermissionPolicy", () => {
  test("keeps a read-only Worker on its private staging root", () => {
    expect(
      workerPermissionPolicy({
        workspaceAccess: "read-only",
        ownerWorktreePath: "/repo/worktree",
        stagingPath: "/repo/../data/staging",
        temporaryDocumentsPath: "/data/temp/worker-a",
      }),
    ).toEqual({
      sandbox: "read-only",
      runtimeWorkspaceRoots: ["/data/staging", "/data/temp/worker-a"],
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: ["/data/staging", "/data/temp/worker-a"],
      },
    });
  });

  test("allows parallel workspace writers to share the Owner worktree", () => {
    expect(
      workerPermissionPolicy({
        workspaceAccess: "workspace-write",
        ownerWorktreePath: "/repo/worktree",
        stagingPath: "/data/staging",
        temporaryDocumentsPath: "/data/temp/worker-a",
      }),
    ).toMatchObject({
      runtimeWorkspaceRoots: [
        "/repo/worktree",
        "/data/staging",
        "/data/temp/worker-a",
      ],
      sandboxPolicy: {
        writableRoots: [
          "/repo/worktree",
          "/data/staging",
          "/data/temp/worker-a",
        ],
      },
    });
  });

  test("adds the application research checkout only when requested", () => {
    expect(
      workerPermissionPolicy({
        workspaceAccess: "read-only",
        ownerWorktreePath: "/repo/worktree",
        stagingPath: "/data/staging",
        temporaryDocumentsPath: "/data/temp/worker-a",
        researchRepositoriesPath: "/data/cloned_repositories",
      }),
    ).toMatchObject({
      runtimeWorkspaceRoots: [
        "/data/staging",
        "/data/temp/worker-a",
        "/data/cloned_repositories",
      ],
      sandboxPolicy: {
        writableRoots: [
          "/data/staging",
          "/data/temp/worker-a",
          "/data/cloned_repositories",
        ],
      },
    });
  });
});

test("only the research preset creates and allows the research checkout directory", async () => {
  const dataDir = await mkdtemp(
    join(tmpdir(), "ownerflow-worker-permissions-"),
  );
  const previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataDir;
  const researchPath = join(dataDir, "cloned_repositories");
  const input = {
    workspaceAccess: "read-only" as const,
    ownerWorktreePath: "/repo/worktree",
    stagingPath: "/data/staging",
    temporaryDocumentsPath: "/data/temp/worker-a",
  };
  try {
    const regular = await workerPermissionForPreset({
      ...input,
      presetId: "review-worker",
    });
    expect(regular.runtimeWorkspaceRoots).toEqual([
      "/data/staging",
      "/data/temp/worker-a",
    ]);
    await expect(access(researchPath)).rejects.toThrow();

    const research = await workerPermissionForPreset({
      ...input,
      presetId: "research-worker",
    });
    expect(research.runtimeWorkspaceRoots).toEqual([
      "/data/staging",
      "/data/temp/worker-a",
      researchPath,
    ]);
    await expect(access(researchPath)).resolves.toBeUndefined();
  } finally {
    if (previousDataDir === undefined) delete process.env.OWNERFLOW_DATA_DIR;
    else process.env.OWNERFLOW_DATA_DIR = previousDataDir;
    await rm(dataDir, { recursive: true, force: true });
  }
});
