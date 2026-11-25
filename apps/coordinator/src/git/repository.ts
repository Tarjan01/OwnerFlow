import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, resolve } from "node:path";
import type {
  GitCheckoutStatus,
  MergeOwnerToDefaultBranchResponse,
  OwnerDiffPreviewResponse,
  OwnerSyncResult,
  RepositoryInspectionResponse,
} from "@ownerflow/shared";

const execFileAsync = promisify(execFile);

const OWNERFLOW_MEMORY_COMMIT_MESSAGE = "OwnerFlow: update Project Memory";
const OWNERFLOW_LOCAL_EXCLUDE_ENTRY = "/.ownerflow/";
const MAX_SYNC_PATHS = 50;
const MAX_DIFF_BYTES = 32 * 1024 * 1024;
const DIFF_LIMIT_MESSAGE = "Owner diff exceeds the 32 MiB preview limit";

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
  maxBuffer = 1024 * 1024,
  acceptedExitCode?: number,
  env?: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer,
      ...(env ? { env } : {}),
    });

    return {
      stdout: result.stdout as string,
      stderr: result.stderr as string,
    };
  } catch (error) {
    if (error instanceof Error) {
      const execError = error as Error & {
        code?: unknown;
        stderr?: unknown;
        stdout?: unknown;
      };
      const stderr =
        typeof execError.stderr === "string" ? execError.stderr : "";
      const stdout =
        typeof execError.stdout === "string" ? execError.stdout : "";
      if (
        acceptedExitCode !== undefined &&
        execError.code === acceptedExitCode
      ) {
        return { stdout, stderr };
      }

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

function parseGitStatusPaths(status: string): string[] {
  const records = status.split("\0").filter(Boolean);
  const paths: string[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    paths.push(record.slice(3));
    if (record.slice(0, 2).includes("R") || record.slice(0, 2).includes("C")) {
      const sourcePath = records[index + 1];
      if (sourcePath !== undefined) {
        paths.push(sourcePath);
        index += 1;
      }
    }
  }
  return Array.from(new Set(paths.filter(Boolean)));
}

function isFlowMemoryPath(path: string): boolean {
  return path.startsWith("FlowMemory/");
}

function gitStatusPaths(paths: string[]): string[] {
  return Array.from(new Set(paths.filter(Boolean)));
}

async function commitFlowMemoryChanges(repoRoot: string): Promise<string> {
  await runGit(["add", "--all", "--", "FlowMemory"], repoRoot);
  await runGit(
    [
      "commit",
      "--only",
      "-m",
      OWNERFLOW_MEMORY_COMMIT_MESSAGE,
      "--",
      "FlowMemory",
    ],
    repoRoot,
  );
  return (await runGit(["rev-parse", "HEAD"], repoRoot)).stdout.trim();
}

async function runDiffGit(
  args: string[],
  cwd: string,
  acceptedExitCode?: number,
  maxBuffer = MAX_DIFF_BYTES,
): Promise<string> {
  try {
    return (await runGit(args, cwd, maxBuffer, acceptedExitCode)).stdout;
  } catch (error) {
    if (
      error instanceof GitError &&
      /maxBuffer length exceeded/i.test(error.message)
    ) {
      throw new GitError(DIFF_LIMIT_MESSAGE);
    }
    throw error;
  }
}

function appendDiffLayer(
  parts: string[],
  heading: string,
  patch: string,
  currentBytes: number,
): number {
  const nextBytes =
    currentBytes +
    Buffer.byteLength(heading, "utf8") +
    Buffer.byteLength(patch, "utf8");
  if (nextBytes > MAX_DIFF_BYTES) {
    throw new GitError(DIFF_LIMIT_MESSAGE);
  }
  parts.push(heading, patch);
  return nextBytes;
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
  const currentBranchRef = await readOptionalGitValue(
    ["-C", canonicalRoot, "symbolic-ref", "--quiet", "HEAD"],
    canonicalRoot,
  );
  const currentBranch = currentBranchRef?.startsWith("refs/heads/")
    ? currentBranchRef.slice("refs/heads/".length)
    : null;
  const status = await runGit(
    [
      "-C",
      canonicalRoot,
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
    ],
    canonicalRoot,
  );

  const dirtyPaths = parseGitStatusPaths(status.stdout);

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

async function assertRepositoryIdentity(
  repoRoot: string,
  gitCommonDir: string,
): Promise<void> {
  const inspection = await inspectRepository(repoRoot);
  if (
    resolve(inspection.canonicalRoot) !== resolve(repoRoot) ||
    resolve(inspection.commonDir) !== resolve(gitCommonDir)
  ) {
    throw new GitError(
      "Source checkout no longer belongs to the imported repository",
    );
  }
}

async function localBranchHead(
  repoRoot: string,
  branch: string,
): Promise<string> {
  await runGit(["check-ref-format", "refs/heads/" + branch], repoRoot);
  return (
    await runGit(
      ["rev-parse", "--verify", "refs/heads/" + branch + "^{commit}"],
      repoRoot,
    )
  ).stdout.trim();
}

export async function listLocalBranches(
  repoRoot: string,
  gitCommonDir: string,
): Promise<string[]> {
  await assertRepositoryIdentity(repoRoot, gitCommonDir);
  const output = await runGit(
    ["for-each-ref", "--format=%(refname)", "refs/heads"],
    repoRoot,
  );
  return output.stdout
    .split("\n")
    .map((branch) => branch.trim().replace(/^refs\/heads\//, ""))
    .filter(Boolean);
}

export async function switchProjectSourceBranch(options: {
  repoRoot: string;
  gitCommonDir: string;
  previousDefaultBranch: string;
  targetBranch: string;
}): Promise<{ sourceHead: string | null; memoryCommit?: string }> {
  await assertRepositoryIdentity(options.repoRoot, options.gitCommonDir);
  await runGit(
    ["check-ref-format", "refs/heads/" + options.targetBranch],
    options.repoRoot,
  );
  let source = await inspectRepository(options.repoRoot);
  if (!source.currentBranch && !source.clean) {
    throw new GitError(
      "Source checkout is detached and has changes; restore a local branch or clean it before switching",
    );
  }

  const targetIsCurrentBranch = source.currentBranch === options.targetBranch;
  if (
    targetIsCurrentBranch &&
    options.targetBranch === options.previousDefaultBranch &&
    source.clean
  ) {
    return { sourceHead: source.currentHead };
  }

  const targetHead = await readOptionalGitValue(
    [
      "rev-parse",
      "--verify",
      "refs/heads/" + options.targetBranch + "^{commit}",
    ],
    options.repoRoot,
  );
  const cleanUnbornTarget =
    !targetHead &&
    source.currentHead === null &&
    source.clean &&
    source.currentBranch === options.targetBranch &&
    options.targetBranch === options.previousDefaultBranch;
  if (!targetHead && !cleanUnbornTarget) {
    throw new GitError("Selected target is not a committed local branch");
  }

  let memoryCommit: string | undefined;
  if (!source.clean) {
    const sourceDirtyPaths = gitStatusPaths(source.dirtyPaths);
    if (sourceDirtyPaths.some((path) => !isFlowMemoryPath(path))) {
      throw new GitError(
        "Source checkout has changes outside FlowMemory/; commit or clean them before switching branches",
      );
    }
    if (source.currentBranch !== options.previousDefaultBranch) {
      throw new GitError(
        "Source checkout differs from the saved default branch and has FlowMemory changes; restore the saved branch or commit the changes before switching",
      );
    }
    if (sourceDirtyPaths.length > 0) {
      memoryCommit = await commitFlowMemoryChanges(options.repoRoot);
      source = await inspectRepository(options.repoRoot);
    }
  }

  if (targetIsCurrentBranch) {
    return {
      sourceHead: source.currentHead,
      ...(memoryCommit ? { memoryCommit } : {}),
    };
  }

  await runGit(
    [
      "switch",
      "--quiet",
      "--no-guess",
      "--no-overwrite-ignore",
      "--",
      options.targetBranch,
    ],
    options.repoRoot,
  );
  const switched = await inspectRepository(options.repoRoot);
  if (switched.currentBranch !== options.targetBranch) {
    throw new GitError("Source checkout did not switch to the selected branch");
  }
  return {
    sourceHead: switched.currentHead,
    ...(memoryCommit ? { memoryCommit } : {}),
  };
}

export interface OwnerDiffGitOptions {
  repoRoot: string;
  gitCommonDir: string;
  ownerWorktreePath: string;
  ownerBranch: string;
  targetBranch: string;
}

export async function readOwnerDiffPreview(
  options: OwnerDiffGitOptions,
): Promise<OwnerDiffPreviewResponse> {
  await assertRepositoryIdentity(options.repoRoot, options.gitCommonDir);
  const [source, owner, targetHead] = await Promise.all([
    inspectRepository(options.repoRoot),
    inspectManagedWorktree(
      options.repoRoot,
      options.gitCommonDir,
      options.ownerWorktreePath,
    ),
    localBranchHead(options.repoRoot, options.targetBranch),
  ]);
  if (!owner.currentHead) {
    throw new GitError("Owner worktree has no commit to preview");
  }

  const ownerRefHead = await localBranchHead(
    options.repoRoot,
    options.ownerBranch,
  );
  const sourceClean =
    source.clean &&
    source.currentBranch === options.targetBranch &&
    source.currentHead === targetHead;
  const ownerClean =
    owner.clean &&
    owner.currentBranch === options.ownerBranch &&
    ownerRefHead === owner.currentHead;
  const targetInOwnerHistory = await isAncestor(
    targetHead,
    owner.currentHead,
    options.ownerWorktreePath,
  );
  const diffParts: string[] = [];
  let diffBytes = 0;
  const appendCommandLayer = async (
    heading: string,
    args: string[],
    acceptedExitCode?: number,
  ) => {
    const headingBytes = Buffer.byteLength(heading, "utf8");
    if (diffBytes + headingBytes > MAX_DIFF_BYTES) {
      throw new GitError(DIFF_LIMIT_MESSAGE);
    }
    const patch = await runDiffGit(
      args,
      options.ownerWorktreePath,
      acceptedExitCode,
      Math.max(1, MAX_DIFF_BYTES - diffBytes - headingBytes),
    );
    diffBytes = appendDiffLayer(diffParts, heading, patch, diffBytes);
  };
  await appendCommandLayer(
    "=== Committed: target " +
      targetHead +
      " -> Owner " +
      owner.currentHead +
      " ===\n",
    ["diff", "--no-ext-diff", "--binary", targetHead, owner.currentHead, "--"],
  );
  if (!sourceClean || !ownerClean) {
    await appendCommandLayer("\n=== Staged: Owner HEAD -> index ===\n", [
      "diff",
      "--no-ext-diff",
      "--binary",
      "--cached",
      owner.currentHead,
      "--",
    ]);
    await appendCommandLayer("\n=== Unstaged: index -> worktree ===\n", [
      "diff",
      "--no-ext-diff",
      "--binary",
      "--",
    ]);
    const untrackedHeading = "\n=== Untracked files ===\n";
    const untrackedHeadingBytes = Buffer.byteLength(untrackedHeading, "utf8");
    if (diffBytes + untrackedHeadingBytes > MAX_DIFF_BYTES) {
      throw new GitError(DIFF_LIMIT_MESSAGE);
    }
    diffBytes = appendDiffLayer(diffParts, untrackedHeading, "", diffBytes);
    const untrackedOutput = await runDiffGit(
      ["ls-files", "--others", "--exclude-standard", "-z"],
      options.ownerWorktreePath,
      undefined,
      Math.max(1, MAX_DIFF_BYTES - diffBytes),
    );
    for (const path of untrackedOutput.split("\0").filter(Boolean)) {
      await appendCommandLayer(
        "",
        ["diff", "--no-index", "--binary", "--", "/dev/null", path],
        1,
      );
    }
  }
  const diff = diffParts.join("");

  const blockedReason = !sourceClean
    ? source.currentBranch !== options.targetBranch
      ? "Source checkout is not on the selected default branch"
      : "Source checkout has changes; commit or clean them, then preview again"
    : !ownerClean
      ? "Owner worktree has changes or its branch reference moved; commit or clean it, then preview again"
      : !targetInOwnerHistory
        ? "Owner branch is behind or diverged; merge the current target into the Owner worktree, resolve conflicts, commit, and preview again"
        : targetHead === owner.currentHead
          ? "Owner worktree already matches the selected target"
          : undefined;

  return {
    targetBranch: options.targetBranch,
    targetHead,
    ownerHead: owner.currentHead,
    sourceClean: Boolean(sourceClean),
    ownerClean: Boolean(ownerClean),
    targetInOwnerHistory,
    mergeReady: blockedReason === undefined,
    ...(blockedReason ? { blockedReason } : {}),
    diff,
  };
}

export async function mergeOwnerToSource(
  options: OwnerDiffGitOptions & {
    reviewedTargetHead: string;
    reviewedOwnerHead: string;
  },
): Promise<MergeOwnerToDefaultBranchResponse> {
  await assertRepositoryIdentity(options.repoRoot, options.gitCommonDir);
  const [source, owner, targetHead] = await Promise.all([
    inspectRepository(options.repoRoot),
    inspectManagedWorktree(
      options.repoRoot,
      options.gitCommonDir,
      options.ownerWorktreePath,
    ),
    localBranchHead(options.repoRoot, options.targetBranch),
  ]);
  if (targetHead !== options.reviewedTargetHead) {
    throw new GitError(
      "Selected target branch changed since review; preview the diff again",
    );
  }
  if (source.currentBranch !== options.targetBranch) {
    throw new GitError("Source checkout is not on the selected default branch");
  }
  if (source.currentHead !== options.reviewedTargetHead) {
    throw new GitError(
      "Source HEAD changed since review; preview the diff again",
    );
  }
  if (!source.clean) {
    throw new GitError(
      "Source checkout has changes; commit or clean them and preview again",
    );
  }
  if (!owner.clean) {
    throw new GitError(
      "Owner worktree has changes; commit or clean them and preview again",
    );
  }
  if (owner.currentBranch !== options.ownerBranch) {
    throw new GitError("Owner worktree is not on its recorded branch");
  }
  if (!owner.currentHead || owner.currentHead !== options.reviewedOwnerHead) {
    throw new GitError(
      "Owner HEAD changed since review; preview the diff again",
    );
  }
  const ownerRefHead = await localBranchHead(
    options.repoRoot,
    options.ownerBranch,
  );
  if (ownerRefHead !== options.reviewedOwnerHead) {
    throw new GitError(
      "Owner branch reference changed since review; preview the diff again",
    );
  }
  const targetInOwnerHistory = await isAncestor(
    options.reviewedTargetHead,
    options.reviewedOwnerHead,
    options.repoRoot,
  );
  if (!targetInOwnerHistory) {
    throw new GitError(
      "Owner branch is behind or diverged; merge the current target into the Owner worktree, resolve conflicts, commit, and preview again",
    );
  }
  if (options.reviewedTargetHead === options.reviewedOwnerHead) {
    return {
      targetBranch: options.targetBranch,
      targetHead: options.reviewedTargetHead,
      ownerHead: options.reviewedOwnerHead,
      merged: false,
    };
  }

  try {
    await runGit(
      [
        "merge",
        "--ff-only",
        "--no-overwrite-ignore",
        options.reviewedOwnerHead,
      ],
      options.repoRoot,
    );
  } catch (error) {
    if (error instanceof GitError && error.stderr.trim()) {
      throw new GitError(error.stderr.trim(), error.stderr);
    }
    throw error;
  }

  return {
    targetBranch: options.targetBranch,
    targetHead: options.reviewedOwnerHead,
    ownerHead: options.reviewedOwnerHead,
    merged: true,
  };
}

export interface OwnerSyncGitOptions {
  repoRoot: string;
  gitCommonDir: string;
  defaultBranch: string;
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

  if (source.currentBranch !== options.defaultBranch) {
    return {
      ok: false,
      result: result(
        "blocked",
        "Source checkout is not on the project default branch; select or restore the saved default branch before syncing",
        {
          sourceBranch: source.currentBranch,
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
      memoryCommit = await commitFlowMemoryChanges(options.repoRoot);
      source = await inspectRepository(options.repoRoot);
    } catch (error) {
      return {
        ok: false,
        result: result(
          "failed",
          error instanceof GitError ? error.message : formatGitError(error),
          {
            ...sharedFields,
            sourceHeadAfter: await readOptionalGitValue(
              ["rev-parse", "HEAD"],
              options.repoRoot,
            ),
            ...(memoryCommit ? { memoryCommit } : {}),
            changedPaths: boundedPaths(sourceDirtyPaths),
          },
        ),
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
  const { source, owner, sourceHeadBefore, sourceDirtyPaths, memoryCommit } =
    sourceState.value;
  return result(
    "blocked",
    memoryCommit
      ? "FlowMemory was committed to " +
          options.defaultBranch +
          ". Owner code was not merged; use the frontend Git review action."
      : "Owner code was not merged; use the frontend Git review action.",
    {
      sourceBranch: source.currentBranch ?? undefined,
      ownerBranch: options.ownerBranch,
      sourceHeadBefore,
      sourceHeadAfter: source.currentHead,
      ownerHead: owner.currentHead,
      ...(memoryCommit ? { memoryCommit } : {}),
      ...(memoryCommit ? { changedPaths: boundedPaths(sourceDirtyPaths) } : {}),
    },
  );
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
