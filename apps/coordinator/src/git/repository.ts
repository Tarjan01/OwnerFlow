import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, resolve } from "node:path";
import type {
  GitCheckoutStatus,
  OwnerSyncResult,
  RepositoryInspectionResponse,
} from "@ownerflow/shared";

const execFileAsync = promisify(execFile);

const OWNERFLOW_MEMORY_COMMIT_MESSAGE = "OwnerFlow: update Project Memory";
const OWNERFLOW_LOCAL_EXCLUDE_ENTRY = "/.ownerflow/";
const MAX_SYNC_PATHS = 50;

export class GitError extends Error {
  stderr: string;

  constructor(message: string, stderr = "") {
    super(message);
    this.name = "GitError";
    this.stderr = stderr;
  }
}

async function runGit(
  args: Array<string>,
  cwd: string,
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });

    return {
      stdout: result.stdout as string,
      stderr: result.stderr as string,
    };
  } catch (error) {
    if (error instanceof Error) {
      const execError = error as Error & { stderr?: unknown };
      const stderr =
        typeof execError.stderr === "string" ? execError.stderr : "";

      throw new GitError(error.message, stderr);
    }

    throw new GitError("git failed");
  }
}

export async function ensureOwnerFlowLocalExclude(
  repoPath: string,
): Promise<string> {
  const excludePathRaw = (
    await runGit(
      ["-C", repoPath, "rev-parse", "--git-path", "info/exclude"],
      repoPath,
    )
  ).stdout.trim();
  if (!excludePathRaw) {
    throw new GitError("Git did not provide a local exclude path");
  }

  const excludePath = resolve(repoPath, excludePathRaw);
  let contents = "";
  try {
    contents = await readFile(excludePath, "utf8");
  } catch (error) {
    if (!(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT"
    )) {
      throw error;
    }
  }

  const entryPattern = /(?:^|\r?\n)\/\.ownerflow\/(?:\r?\n|$)/;
  if (entryPattern.test(contents)) {
    return excludePath;
  }

  const newline = contents.includes("\r\n") ? "\r\n" : "\n";
  const separator =
    contents.length === 0 || contents.endsWith("\n") || contents.endsWith("\r")
      ? ""
      : newline;
  const nextContents =
    contents + separator + OWNERFLOW_LOCAL_EXCLUDE_ENTRY + newline;

  await mkdir(dirname(excludePath), { recursive: true });
  await writeFile(excludePath, nextContents, "utf8");
  return excludePath;
}

export async function addManagedWorktree(
  repoPath: string,
  branch: string,
  worktreePath: string,
  baseCommit?: string,
): Promise<void> {
  const args = baseCommit
    ? [
        "-C",
        repoPath,
        "worktree",
        "add",
        "-b",
        branch,
        worktreePath,
        baseCommit,
      ]
    : [
        "-C",
        repoPath,
        "worktree",
        "add",
        "--orphan",
        "-b",
        branch,
        worktreePath,
      ];

  await execFileAsync("git", args, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
}

async function readOptionalGitValue(
  args: Array<string>,
  cwd: string,
): Promise<string | null> {
  try {
    const value = (await runGit(args, cwd)).stdout.trim();
    return value || null;
  } catch (error) {
    if (error instanceof GitError) {
      return null;
    }

    throw error;
  }
}

function normalizeGitPath(base: string, value: string): string {
  return value ? resolve(base, value) : base;
}

function unquoteGitPath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function gitStatusEntryPaths(entry: string): string[] {
  const value = entry.length >= 3 ? entry.slice(3) : entry;
  const renameParts = value.split(" -> ");
  return renameParts.map(unquoteGitPath).filter(Boolean);
}

function gitStatusPaths(entries: string[]): string[] {
  return Array.from(
    new Set(entries.flatMap((entry) => gitStatusEntryPaths(entry))),
  );
}

function isFlowMemoryPath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
  return normalized === "FlowMemory" || normalized.startsWith("FlowMemory/");
}

function boundedPaths(paths: string[]): string[] | undefined {
  const unique = Array.from(new Set(paths)).filter(Boolean);
  return unique.length > 0 ? unique.slice(0, MAX_SYNC_PATHS) : undefined;
}

function result(
  status: OwnerSyncResult["status"],
  message: string,
  values: Omit<OwnerSyncResult, "status" | "operation" | "message"> = {},
): OwnerSyncResult {
  return {
    status,
    operation: "sync_owner_to_source",
    message,
    ...values,
  };
}

export function formatGitError(
  error: unknown,
  fallback = "Git operation failed",
): string {
  if (!(error instanceof GitError)) {
    return fallback;
  }

  const detail = error.stderr.trim().toLowerCase();
  if (
    detail.includes("not a git repository") ||
    detail.includes("does not exist") ||
    detail.includes("no such file")
  ) {
    return "Git checkout is unavailable";
  }
  if (
    detail.includes("not possible to fast-forward") ||
    detail.includes("cannot fast-forward") ||
    detail.includes("would be overwritten")
  ) {
    return "Git fast-forward could not be completed";
  }
  if (detail.includes("cannot lock ref") || detail.includes("index.lock")) {
    return "Git repository is busy";
  }
  return fallback;
}

async function isAncestor(
  ancestor: string,
  descendant: string,
  cwd: string,
): Promise<boolean> {
  try {
    await runGit(["merge-base", "--is-ancestor", ancestor, descendant], cwd);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.stderr.trim() === "") {
      return false;
    }
    throw error;
  }
}

async function changedPathsBetween(
  before: string | null,
  after: string | null,
  cwd: string,
): Promise<string[] | undefined> {
  if (!before || !after || before === after) {
    return undefined;
  }
  const names = await runGit(["diff", "--name-only", before, after], cwd);
  return boundedPaths(
    names.stdout
      .split("\n")
      .map((path) => path.trim())
      .filter(Boolean),
  );
}

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

export async function readGitCheckoutStatus(
  checkoutPath: string,
): Promise<GitCheckoutStatus> {
  const path = resolve(checkoutPath.trim());

  try {
    const inspection = await inspectRepository(path);
    return {
      path,
      availability: "available",
      branch: inspection.currentBranch,
      currentHead: inspection.currentHead,
      shortHead: inspection.shortHead,
      clean: inspection.clean,
      changedPaths: inspection.dirtyPaths,
    };
  } catch (error) {
    return {
      path,
      availability: isMissingPathError(error) ? "missing" : "unavailable",
      branch: null,
      currentHead: null,
      shortHead: null,
      clean: null,
      changedPaths: [],
    };
  }
}

export async function inspectRepository(
  repoPath: string,
): Promise<RepositoryInspectionResponse> {
  const absoluteInput = resolve(repoPath.trim());

  await access(absoluteInput);
  const inputStat = await stat(absoluteInput);

  if (!inputStat.isDirectory()) {
    throw new GitError("Repository path is not a directory");
  }

  const topLevel = (
    await runGit(
      ["-C", absoluteInput, "rev-parse", "--show-toplevel"],
      absoluteInput,
    )
  ).stdout.trim();
  const canonicalRoot = resolve(topLevel);
  const isBare =
    (
      await runGit(
        ["-C", canonicalRoot, "rev-parse", "--is-bare-repository"],
        canonicalRoot,
      )
    ).stdout.trim() === "true";

  if (isBare) {
    throw new GitError("Bare repositories are not supported");
  }

  const commonDirRaw = (
    await runGit(
      ["-C", canonicalRoot, "rev-parse", "--git-common-dir"],
      canonicalRoot,
    )
  ).stdout.trim();
  const currentHead = await readOptionalGitValue(
    ["-C", canonicalRoot, "rev-parse", "HEAD"],
    canonicalRoot,
  );
  const shortHead = await readOptionalGitValue(
    ["-C", canonicalRoot, "rev-parse", "--short", "HEAD"],
    canonicalRoot,
  );
  const currentBranch = await readOptionalGitValue(
    ["-C", canonicalRoot, "symbolic-ref", "--quiet", "--short", "HEAD"],
    canonicalRoot,
  );
  const status = await runGit(
    ["-C", canonicalRoot, "status", "--porcelain=v1", "--untracked-files=all"],
    canonicalRoot,
  );

  const dirtyPaths = status.stdout
    .split("\n")
    .filter((line) => line.trim().length > 0);

  return {
    repoPath: absoluteInput,
    canonicalRoot,
    commonDir: normalizeGitPath(canonicalRoot, commonDirRaw),
    currentBranch,
    currentHead,
    shortHead,
    clean: dirtyPaths.length === 0,
    dirtyPaths,
    isBare,
    alreadyTrusted: false,
    trustKeyPath: 'projects."' + canonicalRoot + '".trust_level',
  };
}

export async function inspectManagedWorktree(
  repoRoot: string,
  gitCommonDir: string,
  worktreePath: string,
): Promise<RepositoryInspectionResponse> {
  const expectedRoot = resolve(repoRoot);
  const expectedCommonDir = resolve(gitCommonDir);
  const inspection = await inspectRepository(worktreePath);

  if (resolve(inspection.canonicalRoot) === expectedRoot) {
    throw new GitError("Managed worktree path points to the source checkout");
  }
  if (resolve(inspection.canonicalRoot) !== resolve(worktreePath)) {
    throw new GitError("Managed worktree path is not its own checkout");
  }
  if (resolve(inspection.commonDir) !== expectedCommonDir) {
    throw new GitError("Managed worktree belongs to a different repository");
  }

  return inspection;
}

export interface OwnerSyncGitOptions {
  repoRoot: string;
  gitCommonDir: string;
  ownerWorktreePath: string;
  ownerBranch: string;
}

type OwnerSyncSharedFields = Pick<
  OwnerSyncResult,
  "sourceBranch" | "ownerBranch" | "sourceHeadBefore" | "ownerHead"
>;

type OwnerSyncStep<T> =
  { ok: true; value: T } | { ok: false; result: OwnerSyncResult };

interface OwnerSyncCheckouts {
  source: RepositoryInspectionResponse;
  owner: RepositoryInspectionResponse;
  sharedFields: OwnerSyncSharedFields;
}

interface OwnerSyncSourceState extends OwnerSyncCheckouts {
  sourceHeadBefore: string;
  sourceDirtyPaths: string[];
  memoryCommit?: string;
}

async function inspectOwnerSyncCheckouts(
  options: OwnerSyncGitOptions,
): Promise<OwnerSyncStep<OwnerSyncCheckouts>> {
  const ownerBranch = options.ownerBranch;
  let source: RepositoryInspectionResponse;

  try {
    source = await inspectRepository(options.repoRoot);
  } catch (error) {
    return {
      ok: false,
      result: result(
        "blocked",
        formatGitError(error, "Source checkout is unavailable"),
        { ownerBranch },
      ),
    };
  }

  if (
    resolve(source.canonicalRoot) !== resolve(options.repoRoot) ||
    resolve(source.commonDir) !== resolve(options.gitCommonDir)
  ) {
    return {
      ok: false,
      result: result(
        "blocked",
        "Source checkout no longer belongs to the imported repository",
        { ownerBranch },
      ),
    };
  }

  if (!source.currentBranch) {
    return {
      ok: false,
      result: result(
        "blocked",
        "Source checkout is detached; check out its imported branch before syncing",
        {
          ownerBranch,
          sourceHeadBefore: source.currentHead,
        },
      ),
    };
  }

  if (!source.currentHead) {
    return {
      ok: false,
      result: result(
        "blocked",
        "Source checkout has no commit; create the initial source commit before syncing",
        {
          sourceBranch: source.currentBranch ?? undefined,
          ownerBranch,
          sourceHeadBefore: null,
        },
      ),
    };
  }

  let owner: RepositoryInspectionResponse;
  try {
    owner = await inspectManagedWorktree(
      options.repoRoot,
      options.gitCommonDir,
      options.ownerWorktreePath,
    );
  } catch (error) {
    return {
      ok: false,
      result: result(
        "blocked",
        formatGitError(error, "Owner worktree is unavailable"),
        {
          sourceBranch: source.currentBranch,
          ownerBranch,
          sourceHeadBefore: source.currentHead,
        },
      ),
    };
  }

  const sharedFields = {
    sourceBranch: source.currentBranch,
    ownerBranch,
    sourceHeadBefore: source.currentHead,
    ownerHead: owner.currentHead,
  };

  if (!owner.currentBranch) {
    return {
      ok: false,
      result: result("blocked", "Owner worktree is detached", sharedFields),
    };
  }
  if (owner.currentBranch !== ownerBranch) {
    return {
      ok: false,
      result: result(
        "blocked",
        "Owner worktree is not on its recorded branch",
        {
          ...sharedFields,
          ownerBranch: owner.currentBranch,
        },
      ),
    };
  }
  if (!owner.clean) {
    return {
      ok: false,
      result: result(
        "blocked",
        "Commit the Owner worktree changes before syncing",
        {
          ...sharedFields,
          changedPaths: boundedPaths(gitStatusPaths(owner.dirtyPaths)),
        },
      ),
    };
  }
  if (!owner.currentHead) {
    return {
      ok: false,
      result: result(
        "blocked",
        "Owner branch has no commit; commit the audited work before syncing",
        sharedFields,
      ),
    };
  }

  try {
    const recordedOwnerHead = (
      await runGit(
        ["rev-parse", "--verify", "refs/heads/" + ownerBranch],
        options.repoRoot,
      )
    ).stdout.trim();
    if (recordedOwnerHead !== owner.currentHead) {
      return {
        ok: false,
        result: result(
          "blocked",
          "Owner branch does not point to the Owner worktree HEAD",
          sharedFields,
        ),
      };
    }
    await runGit(
      ["check-ref-format", "--branch", ownerBranch],
      options.repoRoot,
    );
  } catch (error) {
    return {
      ok: false,
      result: result(
        "blocked",
        formatGitError(error, "Owner branch is not usable"),
        sharedFields,
      ),
    };
  }

  return { ok: true, value: { source, owner, sharedFields } };
}

async function commitSourceMemoryChanges(
  options: OwnerSyncGitOptions,
  checkouts: OwnerSyncCheckouts,
): Promise<OwnerSyncStep<OwnerSyncSourceState>> {
  let { source } = checkouts;
  const { owner, sharedFields } = checkouts;
  const sourceHeadBefore = source.currentHead;
  if (!sourceHeadBefore) {
    return {
      ok: false,
      result: result("blocked", "Source checkout has no commit", sharedFields),
    };
  }
  const sourceDirtyPaths = gitStatusPaths(source.dirtyPaths);
  const outsideMemoryPaths = sourceDirtyPaths.filter(
    (path) => !isFlowMemoryPath(path),
  );
  if (outsideMemoryPaths.length > 0) {
    return {
      ok: false,
      result: result(
        "blocked",
        "Source checkout has changes outside FlowMemory/",
        {
          ...sharedFields,
          changedPaths: boundedPaths(sourceDirtyPaths),
        },
      ),
    };
  }

  let memoryCommit: string | undefined;
  if (sourceDirtyPaths.length > 0) {
    try {
      await runGit(["add", "--", "FlowMemory"], options.repoRoot);
      await runGit(
        ["commit", "-m", OWNERFLOW_MEMORY_COMMIT_MESSAGE],
        options.repoRoot,
      );
      memoryCommit = (
        await runGit(["rev-parse", "HEAD"], options.repoRoot)
      ).stdout.trim();
      source = await inspectRepository(options.repoRoot);
    } catch (error) {
      return {
        ok: false,
        result: result("failed", formatGitError(error), {
          ...sharedFields,
          sourceHeadAfter: await readOptionalGitValue(
            ["rev-parse", "HEAD"],
            options.repoRoot,
          ),
          ...(memoryCommit ? { memoryCommit } : {}),
          changedPaths: boundedPaths(sourceDirtyPaths),
        }),
      };
    }
  }

  const sourceHeadAfterMemory = source.currentHead;
  if (!source.currentBranch || !sourceHeadAfterMemory) {
    return {
      ok: false,
      result: result(
        "blocked",
        "Source checkout no longer has a usable branch and commit",
        {
          sourceBranch: source.currentBranch ?? undefined,
          ownerBranch: options.ownerBranch,
          sourceHeadBefore,
          sourceHeadAfter: sourceHeadAfterMemory,
          ownerHead: owner.currentHead,
          ...(memoryCommit
            ? {
                memoryCommit,
                changedPaths: boundedPaths(sourceDirtyPaths),
              }
            : {}),
        },
      ),
    };
  }

  return {
    ok: true,
    value: {
      ...checkouts,
      source,
      sourceHeadBefore,
      sourceDirtyPaths,
      ...(memoryCommit ? { memoryCommit } : {}),
    },
  };
}

async function fastForwardOwnerBranch(
  options: OwnerSyncGitOptions,
  state: OwnerSyncSourceState,
): Promise<OwnerSyncResult> {
  const {
    source,
    owner,
    sharedFields,
    sourceHeadBefore,
    sourceDirtyPaths,
    memoryCommit,
  } = state;
  const ownerBranch = options.ownerBranch;
  const sourceHeadAfterMemory = source.currentHead;
  if (!sourceHeadAfterMemory) {
    return result("blocked", "Source checkout has no commit", sharedFields);
  }

  let sourceIsAncestor: boolean;
  try {
    sourceIsAncestor = await isAncestor(
      sourceHeadAfterMemory,
      owner.currentHead!,
      options.repoRoot,
    );
  } catch (error) {
    return result("failed", formatGitError(error), {
      ...sharedFields,
      sourceHeadBefore,
      sourceHeadAfter: sourceHeadAfterMemory,
      ...(memoryCommit ? { memoryCommit } : {}),
    });
  }
  if (!sourceIsAncestor) {
    return result(
      "conflict",
      "Owner branch is behind or diverged from the source; merge the current source branch into the Owner worktree, resolve conflicts there, commit, and retry",
      {
        sourceBranch: source.currentBranch ?? undefined,
        ownerBranch,
        sourceHeadBefore,
        sourceHeadAfter: sourceHeadAfterMemory,
        ownerHead: owner.currentHead,
        ...(memoryCommit
          ? {
              memoryCommit,
              changedPaths: boundedPaths(sourceDirtyPaths),
            }
          : {}),
      },
    );
  }

  if (sourceHeadAfterMemory === owner.currentHead) {
    return result(
      "succeeded",
      "Owner branch is already synchronized with the source",
      {
        sourceBranch: source.currentBranch ?? undefined,
        ownerBranch,
        sourceHeadBefore,
        sourceHeadAfter: sourceHeadAfterMemory,
        ownerHead: owner.currentHead,
        ...(memoryCommit ? { memoryCommit } : {}),
      },
    );
  }

  try {
    await runGit(["merge", "--ff-only", ownerBranch], options.repoRoot);
  } catch (error) {
    const status =
      error instanceof GitError &&
      /fast-forward|diverg|would be overwritten/i.test(
        error.stderr + " " + error.message,
      )
        ? ("conflict" as const)
        : ("failed" as const);
    return result(status, formatGitError(error, "Source fast-forward failed"), {
      sourceBranch: source.currentBranch ?? undefined,
      ownerBranch,
      sourceHeadBefore,
      sourceHeadAfter: sourceHeadAfterMemory,
      ownerHead: owner.currentHead,
      ...(memoryCommit ? { memoryCommit } : {}),
    });
  }

  try {
    const finalSource = await inspectRepository(options.repoRoot);
    const finalOwner = await inspectManagedWorktree(
      options.repoRoot,
      options.gitCommonDir,
      options.ownerWorktreePath,
    );
    return result(
      "succeeded",
      "Owner changes synchronized to the source branch",
      {
        sourceBranch:
          finalSource.currentBranch ?? source.currentBranch ?? undefined,
        ownerBranch,
        sourceHeadBefore,
        sourceHeadAfter: finalSource.currentHead,
        ownerHead: finalOwner.currentHead,
        ...(memoryCommit ? { memoryCommit } : {}),
        changedPaths: await changedPathsBetween(
          sourceHeadBefore,
          finalSource.currentHead,
          options.repoRoot,
        ),
      },
    );
  } catch (error) {
    return result(
      "failed",
      formatGitError(error, "Git status refresh failed"),
      {
        sourceBranch: source.currentBranch ?? undefined,
        ownerBranch,
        sourceHeadBefore,
        sourceHeadAfter: await readOptionalGitValue(
          ["rev-parse", "HEAD"],
          options.repoRoot,
        ),
        ownerHead: owner.currentHead,
        ...(memoryCommit ? { memoryCommit } : {}),
      },
    );
  }
}

export async function syncOwnerToSource(
  options: OwnerSyncGitOptions,
): Promise<OwnerSyncResult> {
  const checkouts = await inspectOwnerSyncCheckouts(options);
  if (!checkouts.ok) {
    return checkouts.result;
  }
  const sourceState = await commitSourceMemoryChanges(options, checkouts.value);
  if (!sourceState.ok) {
    return sourceState.result;
  }
  return fastForwardOwnerBranch(options, sourceState.value);
}

export async function removeManagedWorktree(
  repoRoot: string,
  gitCommonDir: string,
  worktreePath: string,
  force: boolean,
): Promise<void> {
  const inspection = await inspectManagedWorktree(
    repoRoot,
    gitCommonDir,
    worktreePath,
  );
  if (!force && !inspection.clean) {
    throw new GitError("Cannot remove a dirty managed worktree without force");
  }

  const repositoryRoot = resolve(repoRoot);
  await runGit(
    [
      "-C",
      repositoryRoot,
      "worktree",
      "remove",
      ...(force ? ["--force"] : []),
      worktreePath,
    ],
    repositoryRoot,
  );
}
