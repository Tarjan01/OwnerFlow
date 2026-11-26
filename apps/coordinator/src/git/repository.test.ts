import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  inspectManagedWorktree,
  inspectRepository,
  listLocalBranches,
  mergeOwnerToSource,
  removeManagedWorktree,
  readOwnerDiffPreview,
  switchProjectSourceBranch,
} from "./repository";

let tempRoot: string;
let repoRoot: string;
let ownerWorktreePath: string;
let gitCommonDir: string;

function git(args: string[], cwd = repoRoot): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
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

beforeEach(async () => {
  await initializeRepository();
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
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
