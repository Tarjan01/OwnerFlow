import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent, GitCheckoutStatus, Project } from "@ownerflow/shared";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  ProjectGitMemoryController,
  type ProjectGitMemoryControllerHost,
} from "./gitMemory";

let tempRoot: string;
let repoRoot: string;
let gitCommonDir: string;

function git(args: string[], cwd = repoRoot): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

async function initializeRepository(): Promise<void> {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-memory-git-"));
  repoRoot = join(tempRoot, "source");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Test"]);
  git(["config", "user.email", "ownerflow-test@example.invalid"]);
  await mkdir(join(repoRoot, "FlowMemory"));
  await writeFile(
    join(repoRoot, "FlowMemory", "decision.md"),
    "baseline memory\n",
  );
  await writeFile(join(repoRoot, "FlowMemory", "removed.md"), "remove me\n");
  await writeFile(join(repoRoot, "staged.txt"), "staged baseline\n");
  await writeFile(join(repoRoot, "unstaged.txt"), "unstaged baseline\n");
  git(["add", "FlowMemory", "staged.txt", "unstaged.txt"]);
  git(["commit", "-m", "base"]);
  git(["branch", "alternate"]);
  gitCommonDir = git(["rev-parse", "--git-common-dir"]).trim();
  if (!gitCommonDir.startsWith("/")) {
    gitCommonDir = join(repoRoot, gitCommonDir);
  }
}

function createController(
  defaultBranch: string | undefined,
  agents: Agent[] = [],
  onGitSnapshot?: (
    gitStatus: GitCheckoutStatus,
    agentWorktreeStatuses: ReadonlyMap<string, GitCheckoutStatus>,
  ) => void,
  gitCommonDirOverride: string | null = gitCommonDir,
) {
  const project: Project = {
    id: "project-memory",
    name: "Memory Project",
    repoPath: repoRoot,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents,
    ownerRequests: [],
    ...(gitCommonDirOverride ? { gitCommonDir: gitCommonDirOverride } : {}),
    ...(defaultBranch ? { defaultBranch } : {}),
  };
  const host: ProjectGitMemoryControllerHost = {
    listProjects: () => [project],
    getProject: (projectId) => (projectId === project.id ? project : undefined),
    applyProjectMemorySnapshot: () => project,
    applyProjectGitSnapshot: (_projectId, gitStatus, agentWorktreeStatuses) => {
      onGitSnapshot?.(gitStatus, agentWorktreeStatuses);
      return project;
    },
  };
  return new ProjectGitMemoryController(host);
}

beforeEach(async () => {
  await initializeRepository();
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

test("Memory mutations remain uncommitted until the explicit commit operation", async () => {
  const controller = createController("main");
  const initialHead = git(["rev-parse", "HEAD"]).trim();
  const path = "FlowMemory/new.md";

  const created = await controller.createMemory(
    "project-memory",
    path,
    "first\n",
  );
  expect(created).toMatchObject({ status: "succeeded", operation: "create" });
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(initialHead);
  expect(git(["status", "--porcelain"])).toContain("?? FlowMemory/new.md");

  const updated = await controller.updateMemory(
    "project-memory",
    path,
    "first\n",
    "second\n",
  );
  expect(updated).toMatchObject({ status: "succeeded", operation: "update" });
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(initialHead);
  expect(await readFile(join(repoRoot, "FlowMemory", "new.md"), "utf8")).toBe(
    "second\n",
  );

  const replaced = await controller.replaceLineMemory(
    "project-memory",
    path,
    1,
    "second",
    "third",
  );
  expect(replaced).toEqual({
    status: "succeeded",
    operation: "replace_line",
    path,
    lineNumber: 1,
  });
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(initialHead);
  expect(await readFile(join(repoRoot, "FlowMemory", "new.md"), "utf8")).toBe(
    "third\n",
  );

  const committed = await controller.commitMemory("project-memory");
  expect(committed).toMatchObject({
    status: "succeeded",
    operation: "commit",
    commitHash: expect.any(String),
  });
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(committed.commitHash);
  expect(git(["show", "main:" + path])).toBe("third\n");
  const committedHead = git(["rev-parse", "HEAD"]).trim();

  const prepared = await controller
    .getMemoryOperations("project-memory")
    .prepareDelete("FlowMemory/removed.md", "remove me\n");
  expect(prepared.status).toBe("awaiting_approval");

  const deleted = await controller.deleteMemory(
    "project-memory",
    "FlowMemory/removed.md",
    "remove me\n",
  );
  expect(deleted).toMatchObject({ status: "succeeded", operation: "delete" });
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(committedHead);
  expect(git(["show", "HEAD:FlowMemory/removed.md"])).toBe("remove me\n");
  expect(git(["status", "--porcelain"])).toContain(" D FlowMemory/removed.md");

  const deleteCommit = await controller.commitMemory("project-memory");
  expect(deleteCommit).toMatchObject({
    status: "succeeded",
    operation: "commit",
    commitHash: expect.any(String),
  });
  expect(git(["ls-tree", "main", "FlowMemory/removed.md"])).toBe("");
  const deletedHead = git(["rev-parse", "HEAD"]).trim();
  await expect(
    controller.commitMemory("project-memory"),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "commit",
    message: "No pending FlowMemory changes to commit",
  });
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(deletedHead);
});

test("explicitly commits only FlowMemory to the saved default branch", async () => {
  git(["switch", "alternate"]);
  const controller = createController("alternate");

  await writeFile(join(repoRoot, "staged.txt"), "staged change\n");
  git(["add", "staged.txt"]);
  await writeFile(join(repoRoot, "unstaged.txt"), "unstaged change\n");
  await writeFile(join(repoRoot, "untracked.txt"), "untracked change\n");
  const updated = await controller.updateMemory(
    "project-memory",
    "FlowMemory/decision.md",
    "baseline memory\n",
    "memory edit\n",
  );
  const deleted = await controller.deleteMemory(
    "project-memory",
    "FlowMemory/removed.md",
    "remove me\n",
  );
  const created = await controller.createMemory(
    "project-memory",
    "FlowMemory/selected.md",
    "saved branch\n",
  );

  expect(updated.status).toBe("succeeded");
  expect(deleted.status).toBe("succeeded");
  expect(created.status).toBe("succeeded");
  expect(git(["show", "HEAD:FlowMemory/decision.md"])).toBe(
    "baseline memory\n",
  );
  const commit = await controller.commitMemory("project-memory");
  expect(commit).toMatchObject({
    status: "succeeded",
    operation: "commit",
    commitHash: expect.any(String),
  });
  expect(git(["branch", "--show-current"]).trim()).toBe("alternate");
  expect(git(["show", "alternate:FlowMemory/selected.md"])).toBe(
    "saved branch\n",
  );
  expect(git(["show", "alternate:FlowMemory/decision.md"])).toBe(
    "memory edit\n",
  );
  expect(git(["ls-tree", "alternate", "FlowMemory/removed.md"])).toBe("");
  expect(git(["ls-tree", "main", "FlowMemory/selected.md"])).toBe("");
  expect(git(["show", "main:FlowMemory/decision.md"])).toBe(
    "baseline memory\n",
  );
  expect(git(["show", "HEAD:staged.txt"])).toBe("staged baseline\n");
  expect(git(["status", "--porcelain"])).toContain("M  staged.txt");
  expect(git(["status", "--porcelain"])).toContain(" M unstaged.txt");
  expect(git(["status", "--porcelain"])).toContain("?? untracked.txt");
});

test("Owner deletion status is strict without changing the ordinary project snapshot", async () => {
  const submoduleSourcePath = join(tempRoot, "submodule-source");
  await mkdir(submoduleSourcePath);
  git(["init", "-b", "main"], submoduleSourcePath);
  git(["config", "user.name", "OwnerFlow Test"], submoduleSourcePath);
  git(
    ["config", "user.email", "ownerflow-test@example.invalid"],
    submoduleSourcePath,
  );
  await writeFile(join(submoduleSourcePath, "entry.txt"), "submodule base\n");
  git(["add", "entry.txt"], submoduleSourcePath);
  git(["commit", "-m", "submodule base"], submoduleSourcePath);

  git([
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    submoduleSourcePath,
    "nested",
  ]);
  git(["config", "-f", ".gitmodules", "submodule.nested.ignore", "all"]);
  git(["add", ".gitmodules"]);
  git(["commit", "-m", "add ignored submodule"]);

  const ownerWorktreePath = join(tempRoot, "owner-submodule");
  git(["worktree", "add", "-b", "owner/test", ownerWorktreePath, "HEAD"]);
  git(
    ["-c", "protocol.file.allow=always", "submodule", "update", "--init"],
    ownerWorktreePath,
  );
  const owner = {
    id: "owner-submodule",
    kind: "owner",
    name: "Owner",
    prompt: "",
    status: "Idle",
    origin: "live",
    conversationId: "owner-submodule-conversation",
    worktreePath: ownerWorktreePath,
  } as Agent;
  await writeFile(
    join(ownerWorktreePath, "nested", "entry.txt"),
    "uncommitted Owner change\n",
  );
  let snapshotOwnerStatus: GitCheckoutStatus | undefined;
  const controller = createController(
    "main",
    [owner],
    (_gitStatus, statuses) => {
      snapshotOwnerStatus = statuses.get(owner.id);
    },
  );

  await controller.refreshProjectGitStatus("project-memory");
  const deletionStatus = await controller.getOwnerDeletionWorktreeStatus(
    owner.id,
  );

  expect(snapshotOwnerStatus).toMatchObject({ clean: true });
  expect(deletionStatus).toMatchObject({
    availability: "available",
    clean: false,
    changedPaths: ["nested"],
  });
});

test("source snapshot and deletion status reads preserve the source index", async () => {
  const owner = {
    id: "source-owner",
    kind: "owner",
    name: "Source Owner",
    prompt: "",
    status: "Idle",
    origin: "live",
    conversationId: "source-owner-conversation",
    worktreePath: repoRoot,
    worktreeOrigin: "source",
  } as Agent;
  const indexPath = join(repoRoot, ".git", "index");
  const indexBefore = await readFile(indexPath);
  const trackedPath = join(repoRoot, "staged.txt");
  await writeFile(trackedPath, "staged baseline\n");
  const touchedAt = new Date("2030-01-01T00:00:00.000Z");
  await utimes(trackedPath, touchedAt, touchedAt);

  let sourceSnapshotStatus: GitCheckoutStatus | undefined;
  const controller = createController(
    "main",
    [owner],
    (_gitStatus, statuses) => {
      sourceSnapshotStatus = statuses.get(owner.id);
    },
  );

  await controller.refreshProjectGitStatus("project-memory");
  expect(sourceSnapshotStatus).toMatchObject({
    availability: "available",
    clean: true,
  });
  expect(await readFile(indexPath)).toEqual(indexBefore);

  await expect(
    controller.getOwnerDeletionWorktreeStatus(owner.id),
  ).resolves.toMatchObject({ availability: "available", clean: true });
  expect(await readFile(indexPath)).toEqual(indexBefore);
});

test.each([
  ["missing default branch", undefined, "main"],
  ["detached source checkout", "main", "detached"],
  ["different source branch", "main", "alternate"],
] as const)(
  "rejects %s before writing Memory",
  async (_case, defaultBranch, checkout) => {
    if (checkout === "detached") {
      git(["switch", "--detach", "HEAD"]);
    } else if (checkout !== "main") {
      git(["switch", checkout]);
    }
    const controller = createController(defaultBranch);

    const result = await controller.createMemory(
      "project-memory",
      "FlowMemory/rejected.md",
      "should not be written\n",
    );
    const lineReplacement = await controller.replaceLineMemory(
      "project-memory",
      "FlowMemory/decision.md",
      1,
      "baseline memory",
      "should not be written",
    );

    expect(result.status).toBe("failed");
    expect(lineReplacement).toMatchObject({
      status: "failed",
      operation: "replace_line",
    });
    await expect(
      readFile(join(repoRoot, "FlowMemory", "rejected.md"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(join(repoRoot, "FlowMemory", "decision.md"), "utf8"),
    ).resolves.toBe("baseline memory\n");
    expect(git(["status", "--porcelain"])).not.toContain("FlowMemory/");
  },
);

test("returns the actual explicit commit failure and leaves Memory files in place", async () => {
  const hooksPath = join(tempRoot, "hooks");
  await mkdir(hooksPath);
  const preCommitHook = join(hooksPath, "pre-commit");
  await writeFile(
    preCommitHook,
    "#!/bin/sh\necho memory-commit-blocked >&2\nexit 1\n",
  );
  await chmod(preCommitHook, 0o755);
  git(["config", "core.hooksPath", hooksPath]);
  const controller = createController("main");
  const initialHead = git(["rev-parse", "HEAD"]).trim();

  await writeFile(
    join(repoRoot, "FlowMemory", "uncommitted.md"),
    "written but not committed\n",
  );
  const result = await controller.commitMemory("project-memory");

  expect(result).toMatchObject({ status: "failed", operation: "commit" });
  expect(result.message).toContain("memory-commit-blocked");
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(initialHead);
  await expect(
    readFile(join(repoRoot, "FlowMemory", "uncommitted.md"), "utf8"),
  ).resolves.toBe("written but not committed\n");
  expect(git(["ls-tree", "main", "FlowMemory/uncommitted.md"])).toBe("");
});

test.each([
  ["missing default branch", undefined, "main", "valid"],
  ["missing Git metadata", "main", "main", "missing"],
  ["wrong source identity", "main", "main", "wrong"],
  ["detached source checkout", "main", "detached", "valid"],
  ["different source branch", "main", "alternate", "valid"],
] as const)(
  "rejects explicit commit for %s without changing Memory or HEAD",
  async (_case, defaultBranch, checkout, metadata) => {
    if (checkout === "detached") {
      git(["switch", "--detach", "HEAD"]);
    } else if (checkout !== "main") {
      git(["switch", checkout]);
    }
    const initialHead = git(["rev-parse", "HEAD"]).trim();
    const commonDir =
      metadata === "missing"
        ? null
        : metadata === "wrong"
          ? join(tempRoot, "other.git")
          : gitCommonDir;
    const controller = createController(
      defaultBranch,
      [],
      undefined,
      commonDir,
    );
    await writeFile(
      join(repoRoot, "FlowMemory", "pending.md"),
      "keep this pending\n",
    );

    const result = await controller.commitMemory("project-memory");

    expect(result.status).toBe("failed");
    expect(git(["rev-parse", "HEAD"]).trim()).toBe(initialHead);
    await expect(
      readFile(join(repoRoot, "FlowMemory", "pending.md"), "utf8"),
    ).resolves.toBe("keep this pending\n");
    expect(git(["status", "--porcelain"])).toContain("FlowMemory/pending.md");
  },
);

test("reports a Memory write and explicit commit when Git status refresh fails", async () => {
  const controller = createController("main", [], () => {
    throw new Error("status refresh unavailable");
  });
  const initialHead = git(["rev-parse", "HEAD"]).trim();

  const write = await controller.createMemory(
    "project-memory",
    "FlowMemory/status-refresh.md",
    "keep this file\n",
  );
  expect(write).toMatchObject({
    status: "failed",
    operation: "create",
    message: expect.stringContaining(
      "was written, but Git status refresh failed: status refresh unavailable",
    ),
  });
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(initialHead);
  await expect(
    readFile(join(repoRoot, "FlowMemory", "status-refresh.md"), "utf8"),
  ).resolves.toBe("keep this file\n");

  const replaced = await controller.replaceLineMemory(
    "project-memory",
    "FlowMemory/decision.md",
    1,
    "baseline memory",
    "updated line",
  );
  expect(replaced).toMatchObject({
    status: "failed",
    operation: "replace_line",
    path: "FlowMemory/decision.md",
    lineNumber: 1,
    message: expect.stringContaining(
      "Project Memory replace_line was written, but Git status refresh failed",
    ),
  });
  await expect(
    readFile(join(repoRoot, "FlowMemory", "decision.md"), "utf8"),
  ).resolves.toBe("updated line\n");

  const commit = await controller.commitMemory("project-memory");
  expect(commit).toMatchObject({
    status: "failed",
    operation: "commit",
    commitHash: expect.any(String),
    message: expect.stringContaining("but Git status refresh failed"),
  });
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(commit.commitHash);
  expect(git(["show", "HEAD:FlowMemory/status-refresh.md"])).toBe(
    "keep this file\n",
  );
  expect(commit.message).toContain(commit.commitHash);
  expect(commit.message).toContain("status refresh unavailable");
});
