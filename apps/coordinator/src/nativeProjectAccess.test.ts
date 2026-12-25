import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PersistedProjectV1, PersistedStateV1 } from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";

const gitAccess = vi.hoisted(() => ({
  listBranches: vi.fn(async () => ["main"]),
  listWorktrees: vi.fn(async () => []),
}));

vi.mock("./git/repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./git/repository")>();
  return {
    ...actual,
    listLocalBranches: gitAccess.listBranches,
    listProjectGitWorktrees: gitAccess.listWorktrees,
  };
});

import { Coordinator } from "./coordinator";
import type { ProjectTrustStore } from "./project/lifecycle";

let dataRoot = "";
const coordinators: Coordinator[] = [];
afterEach(async () => {
  await Promise.all(
    coordinators.splice(0).map((coordinator) => coordinator.shutdown()),
  );
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  dataRoot = "";
});

function project(repoRoot: string): PersistedProjectV1 {
  return {
    id: "project-history",
    name: "History",
    repoRoot,
    gitCommonDir: join(repoRoot, ".git"),
    open: false,
    importedAt: new Date(0).toISOString(),
    trust: "trusted",
    owners: [],
  };
}

test("native branches and worktrees reject untrusted history before Git, then allow an authorized root", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-project-access-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataRoot);
  const record = project(join(dataRoot, "untrusted-repository"));
  const trustStore: ProjectTrustStore = {
    isTrustedRoot: async () => false,
    trustRoot: async () => undefined,
  };
  const coordinator = new Coordinator({
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-project-access-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "fixture-model": {
          contextWindowTokens: 96_000,
          outputReserveTokens: 8_000,
          supportedReasoningEfforts: ["low"],
          defaultReasoningEffort: "low",
        },
      }),
    },
    nativeTrustStore: trustStore,
    persistedStateReader: async (): Promise<PersistedStateV1> => ({
      version: 1,
      projects: [record],
    }),
    persistedStateWriter: async () => undefined,
  });
  coordinators.push(coordinator);

  await coordinator.start();
  await expect(coordinator.getProjectGitBranches(record.id)).rejects.toThrow(
    "Project trust confirmation is required before accessing this project",
  );
  await expect(coordinator.getProjectWorktrees(record.id)).rejects.toThrow(
    "Project trust confirmation is required before accessing this project",
  );
  expect(gitAccess.listBranches).not.toHaveBeenCalled();
  expect(gitAccess.listWorktrees).not.toHaveBeenCalled();
  await coordinator.shutdown();

  const trustedRoot = join(dataRoot, "authorized-repository");
  await mkdir(trustedRoot);
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: trustedRoot, encoding: "utf8" }).trim();
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow test"]);
  git(["config", "user.email", "test@example.invalid"]);
  await writeFile(join(trustedRoot, "file.txt"), "synthetic\n");
  git(["add", "file.txt"]);
  git(["commit", "-m", "fixture"]);
  const authorizedRecord = project(trustedRoot);
  const authorizedCoordinator = new Coordinator({
    runtimeKind: "protocol",
    protocolEnv: {
      OPENAI_API_KEY: "synthetic-project-access-key",
      OWNERFLOW_MODEL_CAPABILITIES: JSON.stringify({
        "fixture-model": {
          contextWindowTokens: 96_000,
          outputReserveTokens: 8_000,
          supportedReasoningEfforts: ["low"],
          defaultReasoningEffort: "low",
        },
      }),
    },
    nativeTrustStore: {
      isTrustedRoot: async (root) => root === trustedRoot,
      trustRoot: async () => undefined,
    },
    persistedStateReader: async (): Promise<PersistedStateV1> => ({
      version: 1,
      projects: [authorizedRecord],
    }),
    persistedStateWriter: async () => undefined,
  });
  coordinators.push(authorizedCoordinator);
  await authorizedCoordinator.start();
  await expect(
    authorizedCoordinator.getProjectGitBranches(authorizedRecord.id),
  ).resolves.toEqual({
    branches: ["main"],
    defaultBranch: null,
  });
  await expect(
    authorizedCoordinator.getProjectWorktrees(authorizedRecord.id),
  ).resolves.toEqual({
    worktrees: [],
  });
  expect(gitAccess.listBranches).toHaveBeenCalledTimes(1);
  expect(gitAccess.listWorktrees).toHaveBeenCalledTimes(1);
  await coordinator.shutdown();
});
