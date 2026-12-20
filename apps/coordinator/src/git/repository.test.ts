import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  inspectManagedWorktree,
  inspectProjectSource,
  inspectRepository,
  listLocalBranches,
  mergeSourceToOwner,
  mergeOwnerToSource,
  readOwnerCheckoutChanges,
  removeManagedWorktree,
  readGitCheckoutStatus,
  readOwnerDiffPreview,
  readProjectSourceCheckoutStatus,
  switchProjectSourceBranch,
} from "./repository";

let tempRoot: string;
let repoRoot: string;
let ownerWorktreePath: string;
let gitCommonDir: string;

function git(args: string[], cwd = repoRoot): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function gitAt(gitDir: string, args: string[]): string {
  return git(["--git-dir", gitDir, "--work-tree", repoRoot, ...args]);
}

function absoluteGitDir(repositoryPath: string): string {
  return git(["rev-parse", "--absolute-git-dir"], repositoryPath).trim();
}

function submoduleGitDir(parentPath: string, name: string): string {
  return git(
    ["rev-parse", "--path-format=absolute", "--git-path", "modules/" + name],
    parentPath,
  ).trim();
}

function nestedModuleGitDir(parentGitDir: string, name: string): string {
  return git([
    "--git-dir",
    parentGitDir,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "modules/" + name,
  ]).trim();
}

async function makeOwnerTrackIgnoredEnv(): Promise<void> {
  await writeFile(join(repoRoot, ".gitignore"), "ignored.txt\n.env\n");
  git(["add", ".gitignore"]);
  git(["commit", "-m", "ignore local env"]);
  git(["merge", "--ff-only", "main"], ownerWorktreePath);
  await writeFile(join(ownerWorktreePath, ".env"), "Owner env\n");
  git(["add", "-f", ".env"], ownerWorktreePath);
  git(["commit", "-m", "track env on Owner branch"], ownerWorktreePath);
}

function branchHeads(): string[] {
  return git([
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    "refs/heads",
  ])
    .trim()
    .split("\n")
    .filter(Boolean);
}

async function initializeRepository(): Promise<void> {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-default-branch-"));
  repoRoot = join(tempRoot, "source");
  ownerWorktreePath = join(tempRoot, "owner");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Test"]);
  git(["config", "user.email", "ownerflow-test@example.invalid"]);
  await writeFile(join(repoRoot, "tracked.txt"), "base\n");
  await writeFile(join(repoRoot, ".gitignore"), "ignored.txt\n");
  git(["add", "tracked.txt", ".gitignore"]);
  git(["commit", "-m", "base"]);
  git(["branch", "alternate"]);
  git(["worktree", "add", "-b", "owner/test", ownerWorktreePath, "HEAD"]);
  gitCommonDir = git(["rev-parse", "--git-common-dir"]).trim();
  if (!gitCommonDir.startsWith("/")) {
    gitCommonDir = join(repoRoot, gitCommonDir);
  }
}

async function addInitializedSubmodule(ignoreAll = false): Promise<{
  ownerSubmoduleFile: string;
  sourceSubmoduleFile: string;
  commonConfigPath: string;
}> {
  const submoduleSourcePath = join(tempRoot, "submodule-source");
  await mkdir(submoduleSourcePath);
  git(["init", "-b", "main"], submoduleSourcePath);
  git(["config", "user.name", "OwnerFlow Test"], submoduleSourcePath);
  git(
    ["config", "user.email", "ownerflow-test@example.invalid"],
    submoduleSourcePath,
  );
  await writeFile(join(submoduleSourcePath, "entry.txt"), "submodule data\n");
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
  git(["config", "-f", ".gitmodules", "submodule.nested.update", "checkout"]);
  if (ignoreAll) {
    git(["config", "-f", ".gitmodules", "submodule.nested.ignore", "all"]);
  }
  git(["add", ".gitmodules"]);
  git(["commit", "-m", "add submodule"]);
  git(["merge", "--ff-only", "main"], ownerWorktreePath);
  git(
    ["-c", "protocol.file.allow=always", "submodule", "update", "--init"],
    ownerWorktreePath,
  );

  return {
    ownerSubmoduleFile: join(ownerWorktreePath, "nested", "entry.txt"),
    sourceSubmoduleFile: join(repoRoot, "nested", "entry.txt"),
    commonConfigPath: join(gitCommonDir, "config"),
  };
}

async function addNestedInitializedSubmodule(): Promise<string> {
  const childSourcePath = join(tempRoot, "nested-child-source");
  await mkdir(childSourcePath);
  git(["init", "-b", "main"], childSourcePath);
  git(["config", "user.name", "OwnerFlow Test"], childSourcePath);
  git(
    ["config", "user.email", "ownerflow-test@example.invalid"],
    childSourcePath,
  );
  await writeFile(join(childSourcePath, "entry.txt"), "nested data\n");
  git(["add", "entry.txt"], childSourcePath);
  git(["commit", "-m", "nested child base"], childSourcePath);

  const nestedSourcePath = join(tempRoot, "nested-source");
  await mkdir(nestedSourcePath);
  git(["init", "-b", "main"], nestedSourcePath);
  git(["config", "user.name", "OwnerFlow Test"], nestedSourcePath);
  git(
    ["config", "user.email", "ownerflow-test@example.invalid"],
    nestedSourcePath,
  );
  git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      childSourcePath,
      "child",
    ],
    nestedSourcePath,
  );
  git(
    ["config", "-f", ".gitmodules", "submodule.child.ignore", "all"],
    nestedSourcePath,
  );
  git(["add", ".gitmodules"], nestedSourcePath);
  git(["commit", "-m", "add ignored child submodule"], nestedSourcePath);

  git([
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    nestedSourcePath,
    "nested",
  ]);
  git(["commit", "-m", "add nested submodule"]);
  git(["merge", "--ff-only", "main"], ownerWorktreePath);
  git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "update",
      "--init",
      "--recursive",
    ],
    ownerWorktreePath,
  );

  return join(ownerWorktreePath, "nested", "child", "entry.txt");
}

async function pointOwnerNestedAtUnavailableChild(): Promise<{
  missingSha: string;
  ownerNestedPath: string;
  ownerNestedHead: string;
}> {
  const ownerNestedPath = join(ownerWorktreePath, "nested");
  const ownerChildSourcePath = join(tempRoot, "nested-child-source");
  const missingSha = await commitSubmoduleFile(
    ownerChildSourcePath,
    "nested-unavailable.txt",
    "not available from Owner or configured child URL\n",
  );
  git(
    ["update-index", "--cacheinfo", "160000," + missingSha + ",child"],
    ownerNestedPath,
  );
  git(["commit", "-m", "advance Owner to unavailable child"], ownerNestedPath);
  git(["submodule", "deinit", "--force", "--", "child"], ownerNestedPath);
  git(
    [
      "config",
      "-f",
      ".gitmodules",
      "submodule.child.url",
      join(tempRoot, "missing-child-source"),
    ],
    ownerNestedPath,
  );
  git(["add", ".gitmodules"], ownerNestedPath);
  git(["commit", "-m", "break nested submodule source URL"], ownerNestedPath);
  const ownerNestedHead = git(["rev-parse", "HEAD"], ownerNestedPath).trim();
  commitOwnerGitlink(ownerWorktreePath, "nested");
  return { missingSha, ownerNestedPath, ownerNestedHead };
}

async function commitSubmoduleFile(
  repositoryPath: string,
  fileName: string,
  contents: string,
): Promise<string> {
  await writeFile(join(repositoryPath, fileName), contents);
  git(["add", fileName], repositoryPath);
  git(["commit", "-m", "advance submodule"], repositoryPath);
  return git(["rev-parse", "HEAD"], repositoryPath).trim();
}

function commitOwnerGitlink(parentPath: string, submodulePath: string): void {
  git(["add", submodulePath], parentPath);
  git(["commit", "-m", "advance Owner gitlink"], parentPath);
}

beforeEach(async () => {
  await initializeRepository();
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

test("reads committed, staged, unstaged, and untracked source changes", async () => {
  git(["config", "core.autocrlf", "true"]);
  const baselineHead = git(["rev-parse", "HEAD"]).trim();
  await writeFile(join(repoRoot, "committed.txt"), "committed source change\n");
  git(["add", "committed.txt"]);
  git(["commit", "-m", "source change"]);
  await writeFile(join(repoRoot, "tracked.txt"), "staged source change\n");
  git(["add", "tracked.txt"]);
  await writeFile(join(repoRoot, "tracked.txt"), "unstaged source change\n");
  await writeFile(
    join(repoRoot, "new-source.txt"),
    "untracked source change\n",
  );
  await writeFile(join(repoRoot, "new-binary.bin"), Buffer.from([0, 255, 1]));
  await writeFile(join(repoRoot, "-"), "dash-named source change\n");
  await writeFile(join(repoRoot, "ignored.txt"), "ignored source change\n");

  const changes = await readOwnerCheckoutChanges({
    repoRoot,
    gitCommonDir,
    ownerCheckoutPath: repoRoot,
    baselineHead,
  });

  expect(changes.baselineHead).toBe(baselineHead);
  expect(changes.currentHead).toBe(git(["rev-parse", "HEAD"]).trim());
  expect(changes.diff).toContain("=== Committed: creation ");
  expect(changes.diff).toContain("committed source change");
  expect(changes.diff).toContain("=== Staged: current HEAD -> index ===");
  expect(changes.diff).toContain("staged source change");
  expect(changes.diff).toContain("=== Unstaged: index -> checkout ===");
  expect(changes.diff).toContain("unstaged source change");
  expect(changes.diff).toContain("=== Untracked files ===");
  expect(changes.diff).toContain("untracked source change");
  expect(changes.diff).toContain("b/new-source.txt");
  expect(changes.diff).toContain("GIT binary patch");
  expect(changes.diff).toContain("b/./-");
  expect(changes.diff).toContain("dash-named source change");
  expect(changes.diff).not.toContain("ignored source change");
});

test("preserves source index bytes during inspection, status, and Changes reads", async () => {
  const indexPath = join(repoRoot, ".git", "index");
  const gitConfigPath = join(repoRoot, ".git", "config");
  const indexBefore = await readFile(indexPath);
  const gitConfigBefore = await readFile(gitConfigPath);
  const trackedPath = join(repoRoot, "tracked.txt");
  const touchedAt = new Date("2030-01-01T00:00:00.000Z");
  const touchSameContent = async () => {
    await writeFile(trackedPath, "base\n");
    await utimes(trackedPath, touchedAt, touchedAt);
  };

  await touchSameContent();
  await expect(
    inspectProjectSource(repoRoot, gitCommonDir),
  ).resolves.toMatchObject({
    clean: true,
  });
  expect(await readFile(indexPath)).toEqual(indexBefore);

  await touchSameContent();
  await expect(
    readProjectSourceCheckoutStatus(repoRoot, gitCommonDir),
  ).resolves.toMatchObject({ availability: "available", clean: true });
  expect(await readFile(indexPath)).toEqual(indexBefore);

  await touchSameContent();
  const touchChanges = await readOwnerCheckoutChanges({
    repoRoot,
    gitCommonDir,
    ownerCheckoutPath: repoRoot,
    baselineHead: git(["rev-parse", "HEAD"]).trim(),
  });
  expect(touchChanges.diff).toBe("");
  expect(await readFile(indexPath)).toEqual(indexBefore);

  await writeFile(trackedPath, "real source edit\n");
  const editedChanges = await readOwnerCheckoutChanges({
    repoRoot,
    gitCommonDir,
    ownerCheckoutPath: repoRoot,
    baselineHead: git(["rev-parse", "HEAD"]).trim(),
  });
  expect(editedChanges.diff).toContain("+real source edit");
  expect(await readFile(indexPath)).toEqual(indexBefore);
  expect(await readFile(gitConfigPath)).toEqual(gitConfigBefore);
});

test("surfaces no-index failures that produce diagnostics without a patch", async () => {
  const embeddedRepository = join(repoRoot, "embedded");
  await mkdir(embeddedRepository);
  git(["init", "-b", "main"], embeddedRepository);
  await writeFile(join(embeddedRepository, "nested.txt"), "nested change\n");

  await expect(
    readOwnerCheckoutChanges({
      repoRoot,
      gitCommonDir,
      ownerCheckoutPath: repoRoot,
      baselineHead: git(["rev-parse", "HEAD"]).trim(),
    }),
  ).rejects.toMatchObject({
    name: "GitError",
    stderr: expect.stringContaining("Could not access"),
  });
});

test("surfaces Git errors while resolving a source branch head", async () => {
  await writeFile(
    join(repoRoot, ".git", "refs", "heads", "main"),
    "not-a-commit-object\n",
  );

  await expect(
    inspectProjectSource(repoRoot, gitCommonDir),
  ).rejects.toMatchObject({ name: "GitError" });
});

test("uses the empty-tree baseline through an unborn checkout's first commit", async () => {
  const unbornRoot = join(tempRoot, "unborn");
  await mkdir(unbornRoot);
  git(["init", "-b", "main"], unbornRoot);
  git(["config", "user.name", "OwnerFlow Test"], unbornRoot);
  git(["config", "user.email", "ownerflow-test@example.invalid"], unbornRoot);
  const unbornCommonDir = git(
    ["rev-parse", "--git-common-dir"],
    unbornRoot,
  ).trim();
  const commonDir = unbornCommonDir.startsWith("/")
    ? unbornCommonDir
    : join(unbornRoot, unbornCommonDir);

  await expect(
    readOwnerCheckoutChanges({
      repoRoot: unbornRoot,
      gitCommonDir: commonDir,
      ownerCheckoutPath: unbornRoot,
      baselineHead: null,
    }),
  ).resolves.toEqual({ baselineHead: null, currentHead: null, diff: "" });

  await writeFile(join(unbornRoot, "HEAD"), "untracked file named HEAD\n");
  await expect(
    inspectProjectSource(unbornRoot, commonDir),
  ).resolves.toMatchObject({
    currentBranch: "main",
    currentHead: null,
    shortHead: null,
  });
  const headFileChanges = await readOwnerCheckoutChanges({
    repoRoot: unbornRoot,
    gitCommonDir: commonDir,
    ownerCheckoutPath: unbornRoot,
    baselineHead: null,
  });
  expect(headFileChanges).toMatchObject({
    baselineHead: null,
    currentHead: null,
  });
  expect(headFileChanges.diff).toContain("b/HEAD");
  expect(headFileChanges.diff).toContain("untracked file named HEAD");

  await writeFile(join(unbornRoot, "staged.txt"), "staged before commit\n");
  git(["add", "staged.txt"], unbornRoot);
  await writeFile(join(unbornRoot, "staged.txt"), "unstaged before commit\n");
  await writeFile(
    join(unbornRoot, "untracked.txt"),
    "untracked before commit\n",
  );
  const unbornChanges = await readOwnerCheckoutChanges({
    repoRoot: unbornRoot,
    gitCommonDir: commonDir,
    ownerCheckoutPath: unbornRoot,
    baselineHead: null,
  });
  expect(unbornChanges.currentHead).toBeNull();
  expect(unbornChanges.diff).toContain("staged before commit");
  expect(unbornChanges.diff).toContain("unstaged before commit");
  expect(unbornChanges.diff).toContain("untracked before commit");

  git(["add", "untracked.txt", "HEAD"], unbornRoot);
  git(["commit", "-m", "first commit"], unbornRoot);
  const firstHead = git(["rev-parse", "HEAD"], unbornRoot).trim();
  const firstCommitChanges = await readOwnerCheckoutChanges({
    repoRoot: unbornRoot,
    gitCommonDir: commonDir,
    ownerCheckoutPath: unbornRoot,
    baselineHead: null,
  });
  expect(firstCommitChanges.currentHead).toBe(firstHead);
  expect(firstCommitChanges.diff).toContain(
    "=== Committed: creation empty -> current ",
  );
  expect(firstCommitChanges.diff).toContain("staged before commit");
  expect(firstCommitChanges.diff).toContain("untracked before commit");

  await writeFile(join(unbornRoot, "staged.txt"), "second commit\n");
  git(["add", "staged.txt"], unbornRoot);
  git(["commit", "-m", "second commit"], unbornRoot);
  const secondCommitChanges = await readOwnerCheckoutChanges({
    repoRoot: unbornRoot,
    gitCommonDir: commonDir,
    ownerCheckoutPath: unbornRoot,
    baselineHead: null,
  });
  expect(secondCommitChanges.currentHead).toBe(
    git(["rev-parse", "HEAD"], unbornRoot).trim(),
  );
  expect(secondCommitChanges.diff).toContain("second commit");
});

test("source checkout reads reject a non-imported path and report identity loss", async () => {
  await expect(
    readOwnerCheckoutChanges({
      repoRoot,
      gitCommonDir,
      ownerCheckoutPath: ownerWorktreePath,
      baselineHead: git(["rev-parse", "HEAD"]).trim(),
    }),
  ).rejects.toThrow("Source Owner path is not the imported checkout");

  await expect(
    readProjectSourceCheckoutStatus(repoRoot, join(tempRoot, "wrong-git-dir")),
  ).resolves.toMatchObject({ availability: "unavailable", clean: null });
});

test("removes a clean initialized submodule without changing source config", async () => {
  const submodule = await addInitializedSubmodule();
  const commonConfigBefore = await readFile(submodule.commonConfigPath, "utf8");

  await removeManagedWorktree(
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    false,
    true,
  );

  await expect(stat(ownerWorktreePath)).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(git(["branch", "--list", "owner/test"]).trim()).toBe("owner/test");
  await expect(readFile(submodule.sourceSubmoduleFile, "utf8")).resolves.toBe(
    "submodule data\n",
  );
  await expect(readFile(submodule.commonConfigPath, "utf8")).resolves.toBe(
    commonConfigBefore,
  );
  expect(git(["status", "--porcelain=v1", "-z"])).toBe("");
});

test("submodule ignore settings cannot hide changes from the discard guard", async () => {
  const submodule = await addInitializedSubmodule(true);
  const commonConfigBefore = await readFile(submodule.commonConfigPath, "utf8");
  await writeFile(submodule.ownerSubmoduleFile, "Owner submodule change\n");

  await expect(inspectRepository(ownerWorktreePath)).resolves.toMatchObject({
    clean: true,
  });
  await expect(
    inspectManagedWorktree(repoRoot, gitCommonDir, ownerWorktreePath, true),
  ).resolves.toMatchObject({ clean: false, dirtyPaths: ["nested"] });
  await expect(
    removeManagedWorktree(
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      false,
      true,
    ),
  ).rejects.toThrow("Cannot remove a dirty managed worktree without force");
  await expect(readFile(submodule.ownerSubmoduleFile, "utf8")).resolves.toBe(
    "Owner submodule change\n",
  );

  await removeManagedWorktree(
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    true,
    true,
  );

  await expect(stat(ownerWorktreePath)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(readFile(submodule.sourceSubmoduleFile, "utf8")).resolves.toBe(
    "submodule data\n",
  );
  await expect(readFile(submodule.commonConfigPath, "utf8")).resolves.toBe(
    commonConfigBefore,
  );
});

test("nested submodule ignore settings cannot hide changes from the discard guard", async () => {
  const nestedFile = await addNestedInitializedSubmodule();
  await writeFile(nestedFile, "Owner nested submodule change\n");

  await expect(inspectRepository(ownerWorktreePath)).resolves.toMatchObject({
    clean: true,
  });
  await expect(
    inspectManagedWorktree(repoRoot, gitCommonDir, ownerWorktreePath, true),
  ).resolves.toMatchObject({
    clean: false,
    dirtyPaths: expect.arrayContaining(["nested", "nested/child"]),
  });
  await expect(
    removeManagedWorktree(
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      false,
      true,
    ),
  ).rejects.toThrow("Cannot remove a dirty managed worktree without force");
  await expect(readFile(nestedFile, "utf8")).resolves.toBe(
    "Owner nested submodule change\n",
  );
});

test("nested submodule status failures block removal and retain Git diagnostics", async () => {
  await addNestedInitializedSubmodule();
  const nestedRepositoryPath = join(ownerWorktreePath, "nested", "child");
  const nestedIndexPath = resolve(
    nestedRepositoryPath,
    git(["rev-parse", "--git-path", "index"], nestedRepositoryPath).trim(),
  );
  await writeFile(nestedIndexPath, "invalid git index\n");

  await expect(
    inspectManagedWorktree(repoRoot, gitCommonDir, ownerWorktreePath, true),
  ).rejects.toMatchObject({
    name: "GitError",
    message: expect.stringContaining("fatal:"),
    stderr: expect.stringContaining("fatal:"),
  });
  await expect(
    removeManagedWorktree(
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      false,
      true,
    ),
  ).rejects.toThrow();
  await expect(stat(ownerWorktreePath)).resolves.toBeDefined();
});

test("removes an ordinary managed worktree and preserves its branch", async () => {
  await removeManagedWorktree(
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    false,
    true,
  );

  await expect(stat(ownerWorktreePath)).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(git(["branch", "--list", "owner/test"]).trim()).toBe("owner/test");
  expect(git(["status", "--porcelain=v1", "-z"])).toBe("");
});

test("enumerates local branches and safely switches only after allowed source changes", async () => {
  await expect(listLocalBranches(repoRoot, gitCommonDir)).resolves.toEqual([
    "alternate",
    "main",
    "owner/test",
  ]);

  await writeFile(join(repoRoot, "source-notes.txt"), "keep this\n");
  await expect(
    switchProjectSourceBranch({
      repoRoot,
      gitCommonDir,
      previousDefaultBranch: "main",
      targetBranch: "alternate",
    }),
  ).rejects.toThrow("changes outside FlowMemory/");
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
  expect(await readFile(join(repoRoot, "source-notes.txt"), "utf8")).toBe(
    "keep this\n",
  );
});

test("does not enumerate a same-named tag as a local branch", async () => {
  git(["tag", "main"]);
  await expect(listLocalBranches(repoRoot, gitCommonDir)).resolves.toEqual([
    "alternate",
    "main",
    "owner/test",
  ]);
  await expect(inspectRepository(repoRoot)).resolves.toMatchObject({
    currentBranch: "main",
  });

  git(["switch", "--detach", "HEAD"]);
  await switchProjectSourceBranch({
    repoRoot,
    gitCommonDir,
    previousDefaultBranch: "main",
    targetBranch: "main",
  });
  expect(git(["symbolic-ref", "--quiet", "HEAD"]).trim()).toBe(
    "refs/heads/main",
  );
});

test("a branch switch preserves ignored .env bytes when the target tracks that path", async () => {
  await writeFile(join(repoRoot, ".gitignore"), "ignored.txt\n.env\n");
  git(["add", ".gitignore"]);
  git(["commit", "-m", "ignore local env"]);
  git(["branch", "-f", "alternate", "main"]);
  git(["switch", "alternate"]);
  await writeFile(join(repoRoot, ".env"), "tracked env\n");
  git(["add", "-f", ".env"]);
  git(["commit", "-m", "track env on alternate"]);
  git(["switch", "main"]);
  await writeFile(join(repoRoot, ".env"), "local ignored bytes\n");
  const mainHead = git(["rev-parse", "main"]).trim();

  await expect(
    switchProjectSourceBranch({
      repoRoot,
      gitCommonDir,
      previousDefaultBranch: "main",
      targetBranch: "alternate",
    }),
  ).rejects.toThrow(/overwrit/i);

  expect(git(["branch", "--show-current"]).trim()).toBe("main");
  expect(git(["rev-parse", "main"]).trim()).toBe(mainHead);
  expect(await readFile(join(repoRoot, ".env"), "utf8")).toBe(
    "local ignored bytes\n",
  );
});

test("clean detached source can restore its saved local branch", async () => {
  const head = git(["rev-parse", "main"]).trim();
  git(["switch", "--detach", head]);

  await expect(
    switchProjectSourceBranch({
      repoRoot,
      gitCommonDir,
      previousDefaultBranch: "main",
      targetBranch: "main",
    }),
  ).resolves.toMatchObject({ sourceHead: head });
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
});

test("merge preserves ignored .env bytes when the Owner commit tracks that path", async () => {
  await makeOwnerTrackIgnoredEnv();
  await writeFile(join(repoRoot, ".env"), "local ignored bytes\n");
  const targetHead = git(["rev-parse", "main"]).trim();
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  expect(preview.mergeReady).toBe(true);
  const branchHeadsBefore = branchHeads();

  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow(/overwrit/i);

  expect(git(["rev-parse", "main"]).trim()).toBe(targetHead);
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
  expect(await readFile(join(repoRoot, ".env"), "utf8")).toBe(
    "local ignored bytes\n",
  );
  expect(branchHeads()).toEqual(branchHeadsBefore);
});

test("commits FlowMemory to the previously selected default branch before switching", async () => {
  await mkdir(join(repoRoot, "FlowMemory"));
  await writeFile(join(repoRoot, "FlowMemory", "guide.md"), "source memory\n");

  const result = await switchProjectSourceBranch({
    repoRoot,
    gitCommonDir,
    previousDefaultBranch: "main",
    targetBranch: "alternate",
  });

  expect(result.memoryCommit).toBeTruthy();
  expect(git(["branch", "--show-current"]).trim()).toBe("alternate");
  expect(git(["show", "main:FlowMemory/guide.md"])).toBe("source memory\n");
  expect(git(["status", "--porcelain"])).toBe("");
});

test("commits staged, unstaged, new, and deleted FlowMemory paths before switching", async () => {
  await mkdir(join(repoRoot, "FlowMemory"));
  await writeFile(join(repoRoot, "FlowMemory", "staged.md"), "before\n");
  await writeFile(join(repoRoot, "FlowMemory", "unstaged.md"), "before\n");
  await writeFile(join(repoRoot, "FlowMemory", "deleted.md"), "remove me\n");
  git(["add", "FlowMemory"]);
  git(["commit", "-m", "FlowMemory baseline"]);
  git(["branch", "-f", "alternate", "HEAD"]);

  await writeFile(join(repoRoot, "FlowMemory", "staged.md"), "staged\n");
  git(["add", "FlowMemory/staged.md"]);
  await writeFile(join(repoRoot, "FlowMemory", "unstaged.md"), "unstaged\n");
  await writeFile(join(repoRoot, "FlowMemory", "new.md"), "new\n");
  await rm(join(repoRoot, "FlowMemory", "deleted.md"));

  const result = await switchProjectSourceBranch({
    repoRoot,
    gitCommonDir,
    previousDefaultBranch: "main",
    targetBranch: "alternate",
  });

  expect(result.memoryCommit).toBeTruthy();
  expect(git(["show", "main:FlowMemory/staged.md"])).toBe("staged\n");
  expect(git(["show", "main:FlowMemory/unstaged.md"])).toBe("unstaged\n");
  expect(git(["show", "main:FlowMemory/new.md"])).toBe("new\n");
  expect(git(["ls-tree", "main", "FlowMemory/deleted.md"])).toBe("");
  expect(git(["branch", "--show-current"]).trim()).toBe("alternate");
  expect(git(["status", "--porcelain"])).toBe("");
});

test("refuses to commit FlowMemory on a branch other than the saved default", async () => {
  git(["switch", "alternate"]);
  await mkdir(join(repoRoot, "FlowMemory"));
  await writeFile(join(repoRoot, "FlowMemory", "guide.md"), "do not move\n");

  await expect(
    switchProjectSourceBranch({
      repoRoot,
      gitCommonDir,
      previousDefaultBranch: "main",
      targetBranch: "main",
    }),
  ).rejects.toThrow("differs from the saved default branch");
  expect(git(["branch", "--show-current"]).trim()).toBe("alternate");
  expect(git(["status", "--porcelain"])).toContain("FlowMemory/");
});

test("blocks changing the default to the checked-out branch while source files are dirty", async () => {
  git(["switch", "alternate"]);
  await writeFile(join(repoRoot, "source-notes.txt"), "keep this\n");

  await expect(
    switchProjectSourceBranch({
      repoRoot,
      gitCommonDir,
      previousDefaultBranch: "main",
      targetBranch: "alternate",
    }),
  ).rejects.toThrow("changes outside FlowMemory/");
  expect(git(["branch", "--show-current"]).trim()).toBe("alternate");
  expect(await readFile(join(repoRoot, "source-notes.txt"), "utf8")).toBe(
    "keep this\n",
  );
});

test("diff preview includes committed, staged, unstaged, and unignored untracked content", async () => {
  await writeFile(
    join(ownerWorktreePath, "committed.txt"),
    "committed content\n",
  );
  git(["add", "committed.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner committed change"], ownerWorktreePath);
  await writeFile(join(ownerWorktreePath, "staged.txt"), "staged content\n");
  git(["add", "staged.txt"], ownerWorktreePath);
  await writeFile(join(ownerWorktreePath, "tracked.txt"), "unstaged content\n");
  await writeFile(
    join(ownerWorktreePath, "untracked.txt"),
    "untracked content\n",
  );
  await writeFile(join(ownerWorktreePath, "ignored.txt"), "ignored content\n");

  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  expect(preview.diff).toContain("committed.txt");
  expect(preview.diff).toContain("staged.txt");
  expect(preview.diff).toContain("unstaged content");
  expect(preview.diff).toContain("untracked.txt");
  expect(preview.diff).toContain("untracked content");
  expect(preview.diff).not.toContain("ignored.txt");
  expect(preview.sourceClean).toBe(true);
  expect(preview.ownerClean).toBe(false);
  expect(preview.mergeReady).toBe(false);
});

test("diff preview reports the explicit 32 MiB limit without returning partial output", async () => {
  await writeFile(
    join(ownerWorktreePath, "large.txt"),
    Buffer.alloc(33 * 1024 * 1024, 97),
  );

  await expect(
    readOwnerDiffPreview({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
    }),
  ).rejects.toThrow("Owner diff exceeds the 32 MiB preview limit");
});

test("diff preview preserves committed and staged layers when worktree returns to target content", async () => {
  await writeFile(join(ownerWorktreePath, "tracked.txt"), "committed Owner\n");
  git(["add", "tracked.txt"], ownerWorktreePath);
  git(["commit", "-m", "committed Owner layer"], ownerWorktreePath);
  await writeFile(join(ownerWorktreePath, "tracked.txt"), "staged layer\n");
  git(["add", "tracked.txt"], ownerWorktreePath);
  await writeFile(join(ownerWorktreePath, "tracked.txt"), "base\n");

  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  expect(preview.diff).toContain("=== Committed: target ");
  expect(preview.diff).toContain("=== Staged: Owner HEAD -> index ===");
  expect(preview.diff).toContain("=== Unstaged: index -> worktree ===");
  expect(preview.diff).toContain("committed Owner");
  expect(preview.diff).toContain("staged layer");
  expect(preview.diff).toContain("-staged layer\n+base");
});

test("FlowMemory switching treats a root backslash filename as outside and preserves rename paths", async () => {
  const originalHead = git(["rev-parse", "HEAD"]).trim();
  await mkdir(join(repoRoot, "FlowMemory"));
  await writeFile(join(repoRoot, "FlowMemory", "note.md"), "memory\n");
  await writeFile(join(repoRoot, "FlowMemory\\outside.txt"), "outside\n");
  git(["add", "FlowMemory", "FlowMemory\\outside.txt"]);

  await expect(
    switchProjectSourceBranch({
      repoRoot,
      gitCommonDir,
      previousDefaultBranch: "main",
      targetBranch: "alternate",
    }),
  ).rejects.toThrow("changes outside FlowMemory/");
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(originalHead);
  expect(git(["ls-files", "--cached", "-z"]).split("\0")).toContain(
    "FlowMemory\\outside.txt",
  );

  git(["reset", "--hard", "HEAD"]);
  await rm(join(repoRoot, "FlowMemory\\outside.txt"), { force: true });
  await mkdir(join(repoRoot, "FlowMemory"));
  await writeFile(join(repoRoot, "FlowMemory", "note.md"), "rename source\n");
  git(["add", "FlowMemory/note.md"]);
  git(["commit", "-m", "FlowMemory rename source"]);
  git(["mv", "FlowMemory/note.md", "outside.md"]);
  await expect(
    switchProjectSourceBranch({
      repoRoot,
      gitCommonDir,
      previousDefaultBranch: "main",
      targetBranch: "alternate",
    }),
  ).rejects.toThrow("changes outside FlowMemory/");
  expect(git(["branch", "--show-current"]).trim()).toBe("main");
  expect(git(["status", "--porcelain=v1", "-z"])).toContain("outside.md");
  expect(git(["status", "--porcelain=v1", "-z"])).toContain(
    "FlowMemory/note.md",
  );
});

test("syncs a clean source commit into Owner with fast-forward", async () => {
  await writeFile(join(repoRoot, "source.txt"), "source\n");
  git(["add", "source.txt"]);
  git(["commit", "-m", "source change"]);
  const sourceHead = git(["rev-parse", "main"]).trim();

  const result = await mergeSourceToOwner({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  expect(result).toMatchObject({
    sourceHead,
    ownerHead: sourceHead,
    outcome: "fast-forward",
    merged: true,
    conflicts: [],
  });
  expect(git(["rev-parse", "HEAD"], ownerWorktreePath).trim()).toBe(sourceHead);
});

test("reports up-to-date when source is already an Owner ancestor", async () => {
  await writeFile(join(repoRoot, "source.txt"), "source\n");
  git(["add", "source.txt"]);
  git(["commit", "-m", "source change"]);
  const sourceHead = git(["rev-parse", "main"]).trim();
  git(["merge", "--ff-only", "main"], ownerWorktreePath);
  await writeFile(join(ownerWorktreePath, "owner.txt"), "owner\n");
  git(["add", "owner.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner change"], ownerWorktreePath);
  const ownerHead = git(["rev-parse", "HEAD"], ownerWorktreePath).trim();

  await expect(
    mergeSourceToOwner({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
    }),
  ).resolves.toMatchObject({
    sourceHead,
    ownerHeadBefore: ownerHead,
    ownerHead,
    outcome: "up-to-date",
    merged: false,
    conflicts: [],
  });
  expect(
    git(["rev-list", "--parents", "-n", "1", "HEAD"], ownerWorktreePath)
      .trim()
      .split(" "),
  ).toHaveLength(2);
});

test("creates a merge commit when source and Owner diverge", async () => {
  await writeFile(join(repoRoot, "source.txt"), "source\n");
  git(["add", "source.txt"]);
  git(["commit", "-m", "source change"]);
  const sourceHead = git(["rev-parse", "main"]).trim();
  await writeFile(join(ownerWorktreePath, "owner.txt"), "owner\n");
  git(["add", "owner.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner change"], ownerWorktreePath);
  const ownerBefore = git(["rev-parse", "HEAD"], ownerWorktreePath).trim();

  const result = await mergeSourceToOwner({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  expect(result).toMatchObject({
    sourceHead,
    ownerHeadBefore: ownerBefore,
    outcome: "merge-commit",
    merged: true,
    conflicts: [],
  });
  const ownerAfter = git(["rev-parse", "HEAD"], ownerWorktreePath).trim();
  expect(ownerAfter).toBe(result.ownerHead);
  expect(
    git(["rev-list", "--parents", "-n", "1", "HEAD"], ownerWorktreePath)
      .trim()
      .split(" "),
  ).toHaveLength(3);
});

test("rejects dirty source or Owner before source sync", async () => {
  await writeFile(join(repoRoot, "source-dirty.txt"), "dirty\n");
  await expect(
    mergeSourceToOwner({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
    }),
  ).rejects.toThrow("Source checkout has changes");
  await rm(join(repoRoot, "source-dirty.txt"));

  await writeFile(join(ownerWorktreePath, "owner-dirty.txt"), "dirty\n");
  await expect(
    mergeSourceToOwner({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
    }),
  ).rejects.toThrow("Owner worktree has changes");
});

test("rejects merge, rebase, and cherry-pick states before source sync", async () => {
  const markers = [
    { kind: "merge", path: "MERGE_HEAD", directory: false },
    { kind: "rebase", path: "rebase-merge", directory: true },
    { kind: "cherry-pick", path: "CHERRY_PICK_HEAD", directory: false },
  ] as const;
  for (const marker of markers) {
    const markerPath = resolve(
      ownerWorktreePath,
      git(["rev-parse", "--git-path", marker.path], ownerWorktreePath).trim(),
    );
    if (marker.directory) {
      await mkdir(markerPath);
    } else {
      await writeFile(markerPath, git(["rev-parse", "HEAD"]));
    }
    try {
      expect(
        (await readGitCheckoutStatus(ownerWorktreePath)).operation,
      ).toEqual(expect.objectContaining({ kind: marker.kind }));
      await expect(
        mergeSourceToOwner({
          repoRoot,
          gitCommonDir,
          ownerWorktreePath,
          ownerBranch: "owner/test",
          targetBranch: "main",
        }),
      ).rejects.toThrow(`Owner worktree has a ${marker.kind} in progress`);
    } finally {
      await rm(markerPath, { recursive: marker.directory, force: true });
    }
  }
});

test("preserves a pre-merge hook failure while retaining the merge state", async () => {
  await writeFile(join(repoRoot, "source.txt"), "source\n");
  git(["add", "source.txt"]);
  git(["commit", "-m", "source change"]);
  await writeFile(join(ownerWorktreePath, "owner.txt"), "owner\n");
  git(["add", "owner.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner change"], ownerWorktreePath);

  const hooksPath = join(tempRoot, "hooks");
  await mkdir(hooksPath);
  const hookPath = join(hooksPath, "pre-merge-commit");
  await writeFile(
    hookPath,
    "#!/bin/sh\necho pre-merge hook failed >&2\nexit 1\n",
  );
  await chmod(hookPath, 0o755);
  git(["config", "core.hooksPath", hooksPath], ownerWorktreePath);

  await expect(
    mergeSourceToOwner({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
    }),
  ).rejects.toThrow("pre-merge hook failed");
  expect(await readGitCheckoutStatus(ownerWorktreePath)).toMatchObject({
    operation: { kind: "merge", conflictPaths: [] },
  });
});

test("retains source sync conflicts and supports merge-back after resolution", async () => {
  await writeFile(join(repoRoot, "shared.txt"), "source base\n");
  git(["add", "shared.txt"]);
  git(["commit", "-m", "shared base"]);
  await writeFile(join(repoRoot, "shared.txt"), "source change\n");
  git(["add", "shared.txt"]);
  git(["commit", "-m", "source conflict"]);
  const sourceHead = git(["rev-parse", "main"]).trim();

  await writeFile(join(ownerWorktreePath, "shared.txt"), "owner change\n");
  git(["add", "shared.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner conflict"], ownerWorktreePath);

  const conflict = await mergeSourceToOwner({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  expect(conflict).toMatchObject({
    sourceHead,
    outcome: "conflict",
    merged: false,
    conflicts: ["shared.txt"],
  });
  expect(
    (await readGitCheckoutStatus(ownerWorktreePath)).operation,
  ).toMatchObject({ kind: "merge", conflictPaths: ["shared.txt"] });

  await writeFile(join(ownerWorktreePath, "shared.txt"), "resolved\n");
  git(["add", "shared.txt"], ownerWorktreePath);
  git(["commit", "-m", "resolve source sync"], ownerWorktreePath);
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  expect(preview.mergeReady).toBe(true);
  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).resolves.toMatchObject({ merged: true, targetHead: preview.ownerHead });
});

test("merge requires clean worktrees and exact reviewed target and Owner HEADs", async () => {
  await writeFile(join(ownerWorktreePath, "owner.txt"), "owner change\n");
  git(["add", "owner.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner change"], ownerWorktreePath);
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  expect(preview.mergeReady).toBe(true);

  await writeFile(join(repoRoot, "source-dirty.txt"), "dirty\n");
  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("Source checkout has changes");
  await rm(join(repoRoot, "source-dirty.txt"));

  await writeFile(join(ownerWorktreePath, "owner-dirty.txt"), "dirty\n");
  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("Owner worktree has changes");
  await rm(join(ownerWorktreePath, "owner-dirty.txt"));

  git(["switch", "main"]);
  await writeFile(join(repoRoot, "target.txt"), "new target\n");
  git(["add", "target.txt"]);
  git(["commit", "-m", "target advanced"], repoRoot);
  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("target branch changed since review");

  const currentPreview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  expect(currentPreview.targetHead).not.toBe(preview.targetHead);
  expect(currentPreview.mergeReady).toBe(false);
  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: currentPreview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("behind or diverged");
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(currentPreview.targetHead);
});

test("rejects a changed Owner HEAD and fast-forwards only a reviewed descendant", async () => {
  await writeFile(join(ownerWorktreePath, "first.txt"), "first\n");
  git(["add", "first.txt"], ownerWorktreePath);
  git(["commit", "-m", "first Owner commit"], ownerWorktreePath);
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  await writeFile(join(ownerWorktreePath, "second.txt"), "second\n");
  git(["add", "second.txt"], ownerWorktreePath);
  git(["commit", "-m", "second Owner commit"], ownerWorktreePath);
  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("Owner HEAD changed since review");

  const currentPreview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  expect(currentPreview.mergeReady).toBe(true);
  const result = await mergeOwnerToSource({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
    reviewedTargetHead: currentPreview.targetHead,
    reviewedOwnerHead: currentPreview.ownerHead,
  });
  expect(result).toMatchObject({ merged: true, targetBranch: "main" });
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(currentPreview.ownerHead);
  expect(git(["show", "HEAD:second.txt"])).toBe("second\n");
});

test("pins an available submodule gitlink and updates after Owner removal", async () => {
  await addInitializedSubmodule();
  const remoteSubmodulePath = join(tempRoot, "submodule-source");
  const ownerModulePath = join(ownerWorktreePath, "nested");
  const targetModulePath = join(repoRoot, "nested");
  const sha = await commitSubmoduleFile(
    remoteSubmodulePath,
    "available.txt",
    "available from configured source\n",
  );
  git(["fetch", "origin", sha], ownerModulePath);
  git(["checkout", "--detach", sha], ownerModulePath);
  git(["fetch", "origin", sha], targetModulePath);
  const targetBranches = git(
    ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"],
    targetModulePath,
  );
  commitOwnerGitlink(ownerWorktreePath, "nested");
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).resolves.toMatchObject({ merged: true, targetHead: preview.ownerHead });

  expect(git(["rev-parse", "HEAD"], targetModulePath).trim()).toBe(sha);
  expect(
    git(
      ["rev-parse", "--verify", "refs/ownerflow/gitlinks/" + sha + "^{commit}"],
      targetModulePath,
    ).trim(),
  ).toBe(sha);
  expect(
    git(
      ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"],
      targetModulePath,
    ),
  ).toBe(targetBranches);

  await removeManagedWorktree(
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    false,
    true,
  );
  git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "update",
      "--init",
      "--checkout",
      "--recursive",
    ],
    repoRoot,
  );
  expect(git(["rev-parse", "HEAD"], targetModulePath).trim()).toBe(sha);
});

test("imports Owner-only commits from a deinitialized Owner module GitDir", async () => {
  await addInitializedSubmodule();
  const ownerModulePath = join(ownerWorktreePath, "nested");
  const targetModulePath = join(repoRoot, "nested");
  const sha = await commitSubmoduleFile(
    ownerModulePath,
    "deinitialized-owner-only.txt",
    "stored only in the deinitialized Owner module GitDir\n",
  );
  commitOwnerGitlink(ownerWorktreePath, "nested");
  git(["submodule", "deinit", "--force", "--", "nested"], ownerWorktreePath);
  git(["submodule", "deinit", "--force", "--", "nested"], repoRoot);
  const ownerModuleGitDir = submoduleGitDir(ownerWorktreePath, "nested");
  const targetModuleGitDir = submoduleGitDir(repoRoot, "nested");
  const ownerRefsBefore = gitAt(ownerModuleGitDir, [
    "for-each-ref",
    "--format=%(refname) %(objectname)",
  ]);
  const ownerConfigBefore = await readFile(
    join(ownerModuleGitDir, "config"),
    "utf8",
  );
  expect(
    gitAt(ownerModuleGitDir, ["cat-file", "-e", sha + "^{commit}"]).trim(),
  ).toBe("");
  expect(() =>
    gitAt(targetModuleGitDir, ["cat-file", "-e", sha + "^{commit}"]),
  ).toThrow();
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await mergeOwnerToSource({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
    reviewedTargetHead: preview.targetHead,
    reviewedOwnerHead: preview.ownerHead,
  });

  expect(git(["rev-parse", "HEAD"], targetModulePath).trim()).toBe(sha);
  expect(
    git(
      ["rev-parse", "--verify", "refs/ownerflow/gitlinks/" + sha + "^{commit}"],
      targetModulePath,
    ).trim(),
  ).toBe(sha);
  expect(
    git(["submodule", "status", "--", "nested"], ownerWorktreePath)[0],
  ).toBe("-");
  expect(
    gitAt(ownerModuleGitDir, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
    ]),
  ).toBe(ownerRefsBefore);
  expect(await readFile(join(ownerModuleGitDir, "config"), "utf8")).toBe(
    ownerConfigBefore,
  );
  expect(ownerRefsBefore).not.toContain("refs/ownerflow/transfers/");
});

test("materializes alternates-only gitlink objects before Owner removal", async () => {
  await addInitializedSubmodule();
  const ownerModulePath = join(ownerWorktreePath, "nested");
  const targetModulePath = join(repoRoot, "nested");
  const ownerModuleGitDir = absoluteGitDir(ownerModulePath);
  const targetModuleGitDir = absoluteGitDir(targetModulePath);
  const sha = await commitSubmoduleFile(
    ownerModulePath,
    "alternate-only.txt",
    "copy this object closure into target storage\n",
  );
  await writeFile(
    join(targetModuleGitDir, "objects", "info", "alternates"),
    ownerModuleGitDir + "/objects\n",
  );
  commitOwnerGitlink(ownerWorktreePath, "nested");
  expect(
    git(["cat-file", "-e", sha + "^{commit}"], targetModulePath).trim(),
  ).toBe("");
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await mergeOwnerToSource({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
    reviewedTargetHead: preview.targetHead,
    reviewedOwnerHead: preview.ownerHead,
  });
  await removeManagedWorktree(
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    false,
    true,
  );

  expect(git(["cat-file", "-t", sha], targetModulePath).trim()).toBe("commit");
  expect(git(["show", sha + ":alternate-only.txt"], targetModulePath)).toBe(
    "copy this object closure into target storage\n",
  );
  expect(
    git(
      ["rev-parse", "--verify", "refs/ownerflow/gitlinks/" + sha + "^{commit}"],
      targetModulePath,
    ).trim(),
  ).toBe(sha);
});

test("rejects a nested gitlink checkout that would replace an ignored .env", async () => {
  await addInitializedSubmodule();
  const ownerModulePath = join(ownerWorktreePath, "nested");
  const targetModulePath = join(repoRoot, "nested");
  const ignoredEnv = join(targetModulePath, ".env");
  const localEnv = "target local secret\n";
  await writeFile(
    join(absoluteGitDir(targetModulePath), "info", "exclude"),
    ".env\n",
  );
  await writeFile(ignoredEnv, localEnv);
  await writeFile(join(ownerModulePath, ".env"), "Owner tracked env\n");
  git(["add", "-f", ".env"], ownerModulePath);
  git(["commit", "-m", "track nested Owner env"], ownerModulePath);
  const ownerModuleHead = git(["rev-parse", "HEAD"], ownerModulePath).trim();
  commitOwnerGitlink(ownerWorktreePath, "nested");
  const originalSourceHead = git(["rev-parse", "HEAD"]).trim();
  const originalTargetModuleHead = git(
    ["rev-parse", "HEAD"],
    targetModulePath,
  ).trim();
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("Submodule nested at " + ownerModuleHead);

  expect(git(["rev-parse", "HEAD"]).trim()).toBe(originalSourceHead);
  expect(git(["rev-parse", "HEAD"], targetModulePath).trim()).toBe(
    originalTargetModuleHead,
  );
  expect(await readFile(ignoredEnv, "utf8")).toBe(localEnv);
  await expect(stat(ownerWorktreePath)).resolves.toBeDefined();
});

test("imports and pins Owner-only nested submodule commits", async () => {
  await addNestedInitializedSubmodule();
  const ownerChildPath = join(ownerWorktreePath, "nested", "child");
  const ownerParentPath = join(ownerWorktreePath, "nested");
  const targetChildPath = join(repoRoot, "nested", "child");
  const childSha = await commitSubmoduleFile(
    ownerChildPath,
    "owner-only.txt",
    "only available from Owner\n",
  );
  commitOwnerGitlink(ownerParentPath, "child");
  commitOwnerGitlink(ownerWorktreePath, "nested");
  expect(() =>
    git(["cat-file", "-e", childSha + "^{commit}"], targetChildPath),
  ).toThrow();

  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  await mergeOwnerToSource({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
    reviewedTargetHead: preview.targetHead,
    reviewedOwnerHead: preview.ownerHead,
  });

  expect(git(["rev-parse", "HEAD"], targetChildPath).trim()).toBe(childSha);
  expect(
    git(
      [
        "rev-parse",
        "--verify",
        "refs/ownerflow/gitlinks/" + childSha + "^{commit}",
      ],
      targetChildPath,
    ).trim(),
  ).toBe(childSha);
  await removeManagedWorktree(
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    false,
    true,
  );
  git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "update",
      "--init",
      "--checkout",
      "--recursive",
    ],
    repoRoot,
  );
  expect(git(["rev-parse", "HEAD"], targetChildPath).trim()).toBe(childSha);
});

test("initializes a target submodule from the Owner's local checkout", async () => {
  await addInitializedSubmodule();
  const ownerModulePath = join(ownerWorktreePath, "nested");
  const targetModulePath = join(repoRoot, "nested");
  git(["submodule", "deinit", "--force", "--", "nested"], repoRoot);
  const sourceConfigAfterDeinit = await readFile(
    join(gitCommonDir, "config"),
    "utf8",
  );
  const ownerHead = git(["rev-parse", "HEAD"], ownerModulePath).trim();
  await writeFile(join(ownerWorktreePath, "owner.txt"), "owner change\n");
  git(["add", "owner.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner change"], ownerWorktreePath);
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await mergeOwnerToSource({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
    reviewedTargetHead: preview.targetHead,
    reviewedOwnerHead: preview.ownerHead,
  });

  expect(git(["rev-parse", "HEAD"], targetModulePath).trim()).toBe(ownerHead);
  expect(await readFile(join(gitCommonDir, "config"), "utf8")).toBe(
    sourceConfigAfterDeinit,
  );
  expect(sourceConfigAfterDeinit).not.toContain(ownerWorktreePath);
});

test("merge preview and execution require recursively clean submodule checkouts", async () => {
  const submodule = await addInitializedSubmodule(true);
  await writeFile(join(ownerWorktreePath, "owner.txt"), "owner change\n");
  git(["add", "owner.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner change"], ownerWorktreePath);

  await writeFile(
    submodule.sourceSubmoduleFile,
    "dirty source nested module\n",
  );
  const dirtySourcePreview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  expect(dirtySourcePreview.sourceClean).toBe(false);
  expect(dirtySourcePreview.mergeReady).toBe(false);
  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: dirtySourcePreview.targetHead,
      reviewedOwnerHead: dirtySourcePreview.ownerHead,
    }),
  ).rejects.toThrow("Source checkout has changes");
  await writeFile(submodule.sourceSubmoduleFile, "submodule data\n");

  await writeFile(submodule.ownerSubmoduleFile, "dirty Owner nested module\n");
  const dirtyOwnerPreview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });
  expect(dirtyOwnerPreview.ownerClean).toBe(false);
  expect(dirtyOwnerPreview.mergeReady).toBe(false);
  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: dirtyOwnerPreview.targetHead,
      reviewedOwnerHead: dirtyOwnerPreview.ownerHead,
    }),
  ).rejects.toThrow("Owner worktree has changes");
});

test("fetches an uninitialized Owner gitlink from its configured URL", async () => {
  await addInitializedSubmodule();
  const remoteSubmodulePath = join(tempRoot, "submodule-source");
  const targetModulePath = join(repoRoot, "nested");
  const sha = await commitSubmoduleFile(
    remoteSubmodulePath,
    "remote-only.txt",
    "available from the configured URL\n",
  );
  git(["submodule", "deinit", "--force", "--", "nested"], ownerWorktreePath);
  git(
    ["update-index", "--cacheinfo", "160000," + sha + ",nested"],
    ownerWorktreePath,
  );
  git(
    ["commit", "-m", "advance uninitialized Owner gitlink"],
    ownerWorktreePath,
  );
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await mergeOwnerToSource({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
    reviewedTargetHead: preview.targetHead,
    reviewedOwnerHead: preview.ownerHead,
  });

  expect(git(["rev-parse", "HEAD"], targetModulePath).trim()).toBe(sha);
  expect(
    git(
      ["rev-parse", "--verify", "refs/ownerflow/gitlinks/" + sha + "^{commit}"],
      targetModulePath,
    ).trim(),
  ).toBe(sha);
  expect(
    git(["submodule", "status", "--", "nested"], ownerWorktreePath)[0],
  ).toBe("-");
});

test("failed remote gitlink acquisition restores source HEAD and retains Owner", async () => {
  const unavailableSourcePath = join(tempRoot, "unavailable-source");
  const advancePath = join(tempRoot, "unavailable-advance");
  await mkdir(unavailableSourcePath);
  git(["init", "-b", "main"], unavailableSourcePath);
  git(["config", "user.name", "OwnerFlow Test"], unavailableSourcePath);
  git(
    ["config", "user.email", "ownerflow-test@example.invalid"],
    unavailableSourcePath,
  );
  await writeFile(join(unavailableSourcePath, "entry.txt"), "unavailable\n");
  git(["add", "entry.txt"], unavailableSourcePath);
  git(["commit", "-m", "unavailable submodule commit"], unavailableSourcePath);
  const originalHead = git(["rev-parse", "HEAD"]).trim();
  git(["clone", unavailableSourcePath, advancePath], repoRoot);
  git(["config", "user.name", "OwnerFlow Test"], advancePath);
  git(["config", "user.email", "ownerflow-test@example.invalid"], advancePath);
  const missingSha = await commitSubmoduleFile(
    advancePath,
    "new-commit.txt",
    "unavailable from configured source\n",
  );
  git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      unavailableSourcePath,
      "unavailable",
    ],
    ownerWorktreePath,
  );
  git(["commit", "-m", "add initial Owner submodule"], ownerWorktreePath);
  git(
    ["submodule", "deinit", "--force", "--", "unavailable"],
    ownerWorktreePath,
  );
  git(
    ["update-index", "--cacheinfo", "160000," + missingSha + ",unavailable"],
    ownerWorktreePath,
  );
  git(
    [
      "config",
      "-f",
      ".gitmodules",
      "submodule.unavailable.url",
      join(tempRoot, "missing-submodule-source"),
    ],
    ownerWorktreePath,
  );
  git(["add", ".gitmodules"], ownerWorktreePath);
  git(["commit", "-m", "break submodule source URL"], ownerWorktreePath);
  expect(() =>
    git(
      ["cat-file", "-e", missingSha + "^{commit}"],
      submoduleGitDir(ownerWorktreePath, "unavailable"),
    ),
  ).toThrow();
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("Submodule unavailable at " + missingSha);

  expect(git(["rev-parse", "HEAD"]).trim()).toBe(originalHead);
  expect(git(["status", "--porcelain=v1", "-z"])).toBe("");
  await expect(stat(join(repoRoot, "unavailable"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(stat(ownerWorktreePath)).resolves.toBeDefined();
});

test("nested checkout failure restores the original recursive source state", async () => {
  await addNestedInitializedSubmodule();
  const targetNestedPath = join(repoRoot, "nested");
  const targetChildPath = join(targetNestedPath, "child");
  git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "update",
      "--init",
      "--recursive",
    ],
    repoRoot,
  );
  git(["switch", "-c", "target-local"], targetNestedPath);
  const originalHead = git(["rev-parse", "HEAD"]).trim();
  const originalNestedHead = git(
    ["rev-parse", "HEAD"],
    targetNestedPath,
  ).trim();
  const originalNestedBranch = git(
    ["branch", "--show-current"],
    targetNestedPath,
  ).trim();
  const originalChildHead = git(["rev-parse", "HEAD"], targetChildPath).trim();
  git(["checkout", "--detach", originalChildHead], targetChildPath);
  const { missingSha, ownerNestedHead } =
    await pointOwnerNestedAtUnavailableChild();
  git(["submodule", "deinit", "--force", "--", "nested"], ownerWorktreePath);
  expect(git(["submodule", "status", "--", "nested"], repoRoot)[0]).toBe("-");
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("Submodule nested/child at " + missingSha);

  expect(git(["rev-parse", "HEAD"]).trim()).toBe(originalHead);
  expect(git(["rev-parse", "HEAD"], targetNestedPath).trim()).toBe(
    originalNestedHead,
  );
  expect(git(["branch", "--show-current"], targetNestedPath).trim()).toBe(
    originalNestedBranch,
  );
  expect(git(["rev-parse", "HEAD"], targetChildPath).trim()).toBe(
    originalChildHead,
  );
  expect(git(["branch", "--show-current"], targetChildPath).trim()).toBe("");
  expect(
    git(
      ["for-each-ref", "--format=%(refname)", "refs/ownerflow/gitlinks"],
      targetNestedPath,
    ),
  ).not.toContain("refs/ownerflow/gitlinks/" + ownerNestedHead);
  expect(git(["status", "--porcelain=v1", "-z"])).toBe("");
  await expect(stat(ownerWorktreePath)).resolves.toBeDefined();
});

test("rollback does not rewrite source after an external branch switch", async () => {
  await addNestedInitializedSubmodule();
  const originalHead = git(["rev-parse", "HEAD"]).trim();
  const ownerNestedPath = join(ownerWorktreePath, "nested");
  const sourceGitDir = absoluteGitDir(repoRoot);
  await writeFile(
    join(sourceGitDir, "hooks", "post-merge"),
    "#!/bin/sh\ngit -C '" +
      repoRoot +
      "' branch external-checkout HEAD && git -C '" +
      repoRoot +
      "' switch external-checkout\n",
  );
  await chmod(join(sourceGitDir, "hooks", "post-merge"), 0o755);

  await writeFile(
    join(ownerNestedPath, "owner-change.txt"),
    "new parent commit\n",
  );
  git(["add", "owner-change.txt"], ownerNestedPath);
  git(["commit", "-m", "advance Owner nested module"], ownerNestedPath);
  commitOwnerGitlink(ownerWorktreePath, "nested");

  const unavailableSourcePath = join(tempRoot, "unavailable-source");
  const advancePath = join(tempRoot, "unavailable-advance");
  await mkdir(unavailableSourcePath);
  git(["init", "-b", "main"], unavailableSourcePath);
  git(["config", "user.name", "OwnerFlow Test"], unavailableSourcePath);
  git(
    ["config", "user.email", "ownerflow-test@example.invalid"],
    unavailableSourcePath,
  );
  await writeFile(
    join(unavailableSourcePath, "entry.txt"),
    "unavailable baseline\n",
  );
  git(["add", "entry.txt"], unavailableSourcePath);
  git(["commit", "-m", "unavailable baseline"], unavailableSourcePath);
  git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      unavailableSourcePath,
      "unavailable",
    ],
    ownerWorktreePath,
  );
  git(["commit", "-m", "add unavailable Owner submodule"], ownerWorktreePath);
  git(["clone", unavailableSourcePath, advancePath], repoRoot);
  git(["config", "user.name", "OwnerFlow Test"], advancePath);
  git(["config", "user.email", "ownerflow-test@example.invalid"], advancePath);
  const missingSha = await commitSubmoduleFile(
    advancePath,
    "new-commit.txt",
    "not available from Owner or configured source\n",
  );
  git(
    ["submodule", "deinit", "--force", "--", "unavailable"],
    ownerWorktreePath,
  );
  git(
    ["update-index", "--cacheinfo", "160000," + missingSha + ",unavailable"],
    ownerWorktreePath,
  );
  git(
    [
      "config",
      "-f",
      ".gitmodules",
      "submodule.unavailable.url",
      join(tempRoot, "missing-source"),
    ],
    ownerWorktreePath,
  );
  git(["add", ".gitmodules"], ownerWorktreePath);
  git(["commit", "-m", "point at unavailable commit"], ownerWorktreePath);
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("Source checkout changed externally");

  expect(git(["branch", "--show-current"]).trim()).toBe("external-checkout");
  expect(git(["rev-parse", "HEAD"]).trim()).toBe(preview.ownerHead);
  expect(git(["rev-parse", "refs/heads/main"]).trim()).toBe(originalHead);
  expect(git(["rev-parse", "HEAD:nested"]).trim()).toBe(
    git(["rev-parse", "HEAD:nested"], ownerWorktreePath).trim(),
  );
  await expect(stat(ownerWorktreePath)).resolves.toBeDefined();
});

test("Owner removal is blocked while a gitlink commit exists only in Owner storage", async () => {
  await addInitializedSubmodule();
  const ownerModulePath = join(ownerWorktreePath, "nested");
  const targetModulePath = join(repoRoot, "nested");
  const ownerOnlySha = await commitSubmoduleFile(
    ownerModulePath,
    "owner-only.txt",
    "keep Owner until this object is retained\n",
  );
  commitOwnerGitlink(ownerWorktreePath, "nested");

  await expect(
    removeManagedWorktree(
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      false,
      true,
    ),
  ).rejects.toThrow("target lacks submodule commit nested at " + ownerOnlySha);
  await expect(stat(ownerWorktreePath)).resolves.toBeDefined();
  expect(() =>
    git(["cat-file", "-e", ownerOnlySha + "^{commit}"], targetModulePath),
  ).toThrow();
});

test("Owner cleanup checks gitlinks when its submodule is uninitialized", async () => {
  await addInitializedSubmodule();
  const ownerModulePath = join(ownerWorktreePath, "nested");
  const targetModulePath = join(repoRoot, "nested");
  const ownerOnlySha = await commitSubmoduleFile(
    ownerModulePath,
    "uninitialized-owner-only.txt",
    "Owner module store is the remaining source\n",
  );
  git(["submodule", "deinit", "--force", "--", "nested"], ownerWorktreePath);
  git(
    ["update-index", "--cacheinfo", "160000," + ownerOnlySha + ",nested"],
    ownerWorktreePath,
  );
  git(
    ["commit", "-m", "advance uninitialized Owner gitlink"],
    ownerWorktreePath,
  );

  await expect(
    removeManagedWorktree(
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      false,
      true,
    ),
  ).rejects.toThrow("target lacks submodule commit nested at " + ownerOnlySha);
  await expect(stat(ownerWorktreePath)).resolves.toBeDefined();
  expect(() =>
    git(["cat-file", "-e", ownerOnlySha + "^{commit}"], targetModulePath),
  ).toThrow();
});

test("Owner removal traverses nested gitdirs after the parent is deinitialized", async () => {
  await addNestedInitializedSubmodule();
  const ownerNestedPath = join(ownerWorktreePath, "nested");
  const ownerChildPath = join(ownerNestedPath, "child");
  const targetNestedPath = join(repoRoot, "nested");
  const targetChildPath = join(targetNestedPath, "child");
  const originalTargetNestedHead = git(
    ["rev-parse", "HEAD"],
    targetNestedPath,
  ).trim();
  const ownerOnlySha = await commitSubmoduleFile(
    ownerChildPath,
    "nested-owner-only.txt",
    "the nested module GitDir is the only remaining source\n",
  );
  commitOwnerGitlink(ownerNestedPath, "child");
  const ownerNestedHead = git(["rev-parse", "HEAD"], ownerNestedPath).trim();
  commitOwnerGitlink(ownerWorktreePath, "nested");
  git(["fetch", ownerNestedPath, ownerNestedHead], targetNestedPath);
  git(["submodule", "deinit", "--force", "--", "nested"], ownerWorktreePath);
  const ownerNestedGitDir = submoduleGitDir(ownerWorktreePath, "nested");
  const ownerChildGitDir = nestedModuleGitDir(ownerNestedGitDir, "child");

  expect(
    gitAt(ownerChildGitDir, [
      "cat-file",
      "-e",
      ownerOnlySha + "^{commit}",
    ]).trim(),
  ).toBe("");
  expect(() =>
    git(["cat-file", "-e", ownerOnlySha + "^{commit}"], targetChildPath),
  ).toThrow();
  await expect(
    removeManagedWorktree(
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      false,
      true,
    ),
  ).rejects.toThrow(
    "target lacks submodule commit nested/child at " + ownerOnlySha,
  );

  await expect(stat(ownerWorktreePath)).resolves.toBeDefined();
  expect(git(["rev-parse", "HEAD"], targetNestedPath).trim()).toBe(
    originalTargetNestedHead,
  );
});

test("cleans a new module GitDir pin after a later acquisition failure", async () => {
  const firstSourcePath = join(tempRoot, "aaa-source");
  await mkdir(firstSourcePath);
  git(["init", "-b", "main"], firstSourcePath);
  git(["config", "user.name", "OwnerFlow Test"], firstSourcePath);
  git(
    ["config", "user.email", "ownerflow-test@example.invalid"],
    firstSourcePath,
  );
  await writeFile(join(firstSourcePath, "entry.txt"), "first module\n");
  git(["add", "entry.txt"], firstSourcePath);
  git(["commit", "-m", "first module baseline"], firstSourcePath);
  git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      firstSourcePath,
      "aaa",
    ],
    ownerWorktreePath,
  );
  git(["commit", "-m", "add first Owner submodule"], ownerWorktreePath);
  const firstModuleSha = git(
    ["rev-parse", "HEAD:aaa"],
    ownerWorktreePath,
  ).trim();

  const unavailableSourcePath = join(tempRoot, "unavailable-source");
  const advancePath = join(tempRoot, "unavailable-advance");
  await mkdir(unavailableSourcePath);
  git(["init", "-b", "main"], unavailableSourcePath);
  git(["config", "user.name", "OwnerFlow Test"], unavailableSourcePath);
  git(
    ["config", "user.email", "ownerflow-test@example.invalid"],
    unavailableSourcePath,
  );
  await writeFile(
    join(unavailableSourcePath, "entry.txt"),
    "unavailable baseline\n",
  );
  git(["add", "entry.txt"], unavailableSourcePath);
  git(["commit", "-m", "unavailable baseline"], unavailableSourcePath);
  git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      unavailableSourcePath,
      "unavailable",
    ],
    ownerWorktreePath,
  );
  git(["commit", "-m", "add unavailable Owner submodule"], ownerWorktreePath);
  git(["clone", unavailableSourcePath, advancePath], repoRoot);
  git(["config", "user.name", "OwnerFlow Test"], advancePath);
  git(["config", "user.email", "ownerflow-test@example.invalid"], advancePath);
  const missingSha = await commitSubmoduleFile(
    advancePath,
    "new-commit.txt",
    "not available from Owner or configured source\n",
  );
  git(
    ["submodule", "deinit", "--force", "--", "unavailable"],
    ownerWorktreePath,
  );
  git(
    ["update-index", "--cacheinfo", "160000," + missingSha + ",unavailable"],
    ownerWorktreePath,
  );
  git(
    [
      "config",
      "-f",
      ".gitmodules",
      "submodule.unavailable.url",
      join(tempRoot, "missing-source"),
    ],
    ownerWorktreePath,
  );
  git(["add", ".gitmodules"], ownerWorktreePath);
  git(["commit", "-m", "point at unavailable commit"], ownerWorktreePath);
  const originalHead = git(["rev-parse", "HEAD"], repoRoot).trim();
  const preview = await readOwnerDiffPreview({
    repoRoot,
    gitCommonDir,
    ownerWorktreePath,
    ownerBranch: "owner/test",
    targetBranch: "main",
  });

  await expect(
    mergeOwnerToSource({
      repoRoot,
      gitCommonDir,
      ownerWorktreePath,
      ownerBranch: "owner/test",
      targetBranch: "main",
      reviewedTargetHead: preview.targetHead,
      reviewedOwnerHead: preview.ownerHead,
    }),
  ).rejects.toThrow("Submodule unavailable at " + missingSha);

  const firstTargetGitDir = submoduleGitDir(repoRoot, "aaa");
  expect(git(["rev-parse", "HEAD"], repoRoot).trim()).toBe(originalHead);
  await expect(stat(join(repoRoot, "aaa"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(
    gitAt(firstTargetGitDir, [
      "for-each-ref",
      "--format=%(refname)",
      "refs/ownerflow/gitlinks",
    ]),
  ).toBe("");
  expect(() =>
    gitAt(firstTargetGitDir, [
      "cat-file",
      "-e",
      "refs/ownerflow/gitlinks/" + firstModuleSha + "^{commit}",
    ]),
  ).toThrow();
  await expect(stat(ownerWorktreePath)).resolves.toBeDefined();
});
