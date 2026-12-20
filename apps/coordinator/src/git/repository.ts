import {
  access,
  mkdir,
  readFile,
  readdir,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import type {
  GitCheckoutOperation,
  GitCheckoutStatus,
  MergeOwnerToDefaultBranchResponse,
  OwnerCheckoutChangesResponse,
  OwnerDiffPreviewResponse,
  RepositoryInspectionResponse,
  SyncSourceToOwnerResponse,
} from "@ownerflow/shared";

const execFileAsync = promisify(execFile);

const OWNERFLOW_MEMORY_COMMIT_MESSAGE = "OwnerFlow: update Project Memory";
const OWNERFLOW_LOCAL_EXCLUDE_ENTRY = "/.ownerflow/";
const MAX_DIFF_BYTES = 32 * 1024 * 1024;
const DIFF_LIMIT_MESSAGE = "Owner diff exceeds the 32 MiB preview limit";
const OWNERFLOW_GITLINK_REF_PREFIX = "refs/ownerflow/gitlinks/";
const DIRTY_SUBMODULE_STATUS_COMMAND =
  'status=$(git status --porcelain=v1 --untracked-files=all --ignore-submodules=none); status_exit=$?; if [ "$status_exit" -ne 0 ]; then exit "$status_exit"; fi; if [ -n "$status" ]; then printf "%s\\0" "$displaypath"; fi';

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
  noOptionalLocks = false,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const commandEnv = noOptionalLocks
      ? { ...(env ?? process.env), GIT_OPTIONAL_LOCKS: "0" }
      : env;
    const result = await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer,
      ...(commandEnv ? { env: commandEnv } : {}),
    });

    return {
      stdout: result.stdout as string,
      stderr: result.stderr as string,
      exitCode: 0,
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
        return { stdout, stderr, exitCode: acceptedExitCode };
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

async function readOptionalCommitHead(
  repoPath: string,
): Promise<string | null> {
  const args = ["-C", repoPath, "rev-parse", "--verify", "HEAD^{commit}"];
  try {
    return (await runGit(args, repoPath)).stdout.trim() || null;
  } catch (error) {
    if (!(error instanceof GitError)) {
      throw error;
    }
    const symbolicHead = await readOptionalGitValue(
      ["-C", repoPath, "symbolic-ref", "--quiet", "HEAD"],
      repoPath,
    );
    if (!symbolicHead?.startsWith("refs/heads/")) {
      throw error;
    }
    await runGit(["-C", repoPath, "check-ref-format", symbolicHead], repoPath);
    const branchHead = await runGit(
      ["-C", repoPath, "show-ref", "--verify", "--quiet", symbolicHead],
      repoPath,
      undefined,
      1,
    );
    if (branchHead.exitCode === 1) {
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

async function readGitOperation(
  repoPath: string,
): Promise<GitCheckoutOperation | undefined> {
  const markers: Array<{
    kind: GitCheckoutOperation["kind"];
    path: string;
  }> = [
    { kind: "merge", path: "MERGE_HEAD" },
    { kind: "rebase", path: "rebase-merge" },
    { kind: "rebase", path: "rebase-apply" },
    { kind: "cherry-pick", path: "CHERRY_PICK_HEAD" },
  ];
  for (const marker of markers) {
    const markerPath = resolve(
      repoPath,
      (
        await runGit(
          ["-C", repoPath, "rev-parse", "--git-path", marker.path],
          repoPath,
        )
      ).stdout.trim(),
    );
    if (!(await pathExists(markerPath))) {
      continue;
    }
    const conflictPaths = (
      await runGit(
        ["-C", repoPath, "diff", "--name-only", "--diff-filter=U", "-z"],
        repoPath,
      )
    ).stdout
      .split("\0")
      .filter(Boolean);
    return { kind: marker.kind, conflictPaths };
  }
  return undefined;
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

export interface ProjectMemoryCommitOptions {
  repoRoot: string;
  gitCommonDir: string;
  defaultBranch: string;
}

async function inspectProjectMemoryCommitTarget(
  options: ProjectMemoryCommitOptions,
): Promise<RepositoryInspectionResponse> {
  const source = await inspectRepository(options.repoRoot);
  if (
    resolve(source.canonicalRoot) !== resolve(options.repoRoot) ||
    resolve(source.commonDir) !== resolve(options.gitCommonDir)
  ) {
    throw new GitError(
      "Source checkout no longer belongs to the imported repository",
    );
  }
  if (!source.currentBranch) {
    throw new GitError(
      "Source checkout is detached; restore the project default branch before writing Project Memory",
    );
  }
  if (source.currentBranch !== options.defaultBranch) {
    throw new GitError(
      "Source checkout is not on the project default branch; restore the saved default branch before writing Project Memory",
    );
  }
  return source;
}

export async function assertProjectMemoryWriteTarget(
  options: ProjectMemoryCommitOptions,
): Promise<void> {
  await inspectProjectMemoryCommitTarget(options);
}

export async function commitProjectMemoryChanges(
  options: ProjectMemoryCommitOptions,
): Promise<string | undefined> {
  const source = await inspectProjectMemoryCommitTarget(options);
  if (!source.dirtyPaths.some(isFlowMemoryPath)) {
    return undefined;
  }
  return commitFlowMemoryChanges(options.repoRoot);
}

async function runDiffGit(
  args: string[],
  cwd: string,
  acceptedExitCode?: number,
  maxBuffer = MAX_DIFF_BYTES,
  options: {
    noOptionalLocks?: boolean;
    requirePatchForAcceptedExit?: boolean;
  } = {},
): Promise<string> {
  try {
    const result = await runGit(
      args,
      cwd,
      maxBuffer,
      acceptedExitCode,
      undefined,
      options.noOptionalLocks,
    );
    if (
      options.requirePatchForAcceptedExit &&
      result.exitCode === acceptedExitCode &&
      !result.stdout &&
      result.stderr.trim()
    ) {
      throw new GitError(result.stderr.trim(), result.stderr);
    }
    return result.stdout;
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

interface GitRepositoryLocation {
  gitDir: string;
  worktreePath?: string;
}

interface ModuleCheckoutSnapshot {
  worktreePath: string;
  gitDir: string;
  head: string;
  branchRef: string | null;
}

interface GitlinkState {
  path: string;
  parentRelativePath: string;
  parent: GitRepositoryLocation;
  submodulePath: string;
  moduleName: string;
  url?: string;
  sha: string;
  moduleGitDir: string;
  registered: boolean;
  worktreePath?: string;
  pathExisted: boolean;
  checkout?: ModuleCheckoutSnapshot;
}

interface GitlinkPin {
  gitDir: string;
  ref: string;
  sha: string;
}

interface SubmoduleConfigEntry {
  name: string;
  path?: string;
  url?: string;
}

function gitArgs(location: GitRepositoryLocation, args: string[]): string[] {
  return location.worktreePath
    ? ["-C", location.worktreePath, ...args]
    : gitDirArgs(location.gitDir, args);
}

function gitDirArgs(gitDir: string, args: string[]): string[] {
  return ["--git-dir", gitDir, "--work-tree", gitDir, ...args];
}

function gitCwd(location: GitRepositoryLocation): string {
  return location.worktreePath ?? location.gitDir;
}

async function gitDirForWorktree(worktreePath: string): Promise<string> {
  return (
    await runGit(
      ["-C", worktreePath, "rev-parse", "--absolute-git-dir"],
      worktreePath,
    )
  ).stdout.trim();
}

async function moduleGitDirFor(
  parent: GitRepositoryLocation,
  moduleName: string,
): Promise<string> {
  return (
    await runGit(
      gitArgs(parent, [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "modules/" + moduleName,
      ]),
      gitCwd(parent),
    )
  ).stdout.trim();
}

async function snapshotActualCheckout(
  worktreePath: string | undefined,
): Promise<ModuleCheckoutSnapshot | undefined> {
  if (!worktreePath) {
    return undefined;
  }
  const topLevel = await readOptionalGitValue(
    ["-C", worktreePath, "rev-parse", "--show-toplevel"],
    worktreePath,
  );
  if (!topLevel || resolve(topLevel) !== resolve(worktreePath)) {
    return undefined;
  }
  const [gitDir, head, branchRef] = await Promise.all([
    gitDirForWorktree(worktreePath),
    readOptionalGitValue(
      ["-C", worktreePath, "rev-parse", "HEAD"],
      worktreePath,
    ),
    readOptionalGitValue(
      ["-C", worktreePath, "symbolic-ref", "--quiet", "HEAD"],
      worktreePath,
    ),
  ]);
  if (!head) {
    return undefined;
  }
  return { worktreePath, gitDir, head, branchRef };
}

async function pathExists(path: string | undefined): Promise<boolean> {
  if (!path) {
    return false;
  }
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
}

async function isSubmoduleRegistered(
  parent: GitRepositoryLocation,
  submodulePath: string,
): Promise<boolean> {
  if (!parent.worktreePath) {
    return false;
  }
  const output = await runGit(
    ["submodule", "status", "--", submodulePath],
    parent.worktreePath,
  );
  const line = output.stdout.split(/\r?\n/).find(Boolean);
  return Boolean(line && line[0] !== "-");
}

async function hasCommit(gitDir: string, sha: string): Promise<boolean> {
  return Boolean(
    await readOptionalGitValue(
      gitDirArgs(gitDir, ["rev-parse", "--verify", sha + "^{commit}"]),
      gitDir,
    ),
  );
}

async function submoduleConfigForCommit(
  repository: GitRepositoryLocation,
  commit: string,
): Promise<SubmoduleConfigEntry[]> {
  const blob = await readOptionalGitValue(
    gitArgs(repository, ["rev-parse", commit + ":.gitmodules"]),
    gitCwd(repository),
  );
  if (!blob) {
    return [];
  }
  const output = await runGit(
    gitArgs(repository, [
      "config",
      "--blob",
      blob,
      "--get-regexp",
      "^submodule\\..*\\.(path|url)$",
    ]),
    gitCwd(repository),
  );
  const modules = new Map<string, SubmoduleConfigEntry>();
  for (const line of output.stdout.split(/\r?\n/).filter(Boolean)) {
    const separator = line.search(/\s/);
    if (separator < 0) {
      continue;
    }
    const key = /^submodule\.(.*)\.(path|url)$/.exec(line.slice(0, separator));
    if (!key) {
      continue;
    }
    const entry = modules.get(key[1]!) ?? { name: key[1]! };
    const value = line.slice(separator).trimStart();
    if (key[2] === "path") {
      entry.path = value;
    } else {
      entry.url = value;
    }
    modules.set(entry.name, entry);
  }
  return [...modules.values()];
}

async function collectGitlinks(
  repository: GitRepositoryLocation,
  commit: string,
  prefix = "",
  visited = new Set<string>(),
): Promise<GitlinkState[]> {
  const visitKey = repository.gitDir + "\0" + commit;
  if (visited.has(visitKey)) {
    return [];
  }
  visited.add(visitKey);
  const submodules = await submoduleConfigForCommit(repository, commit);
  const output = await runGit(
    gitArgs(repository, ["ls-tree", "-r", "-z", commit]),
    gitCwd(repository),
    32 * 1024 * 1024,
  );
  const links: GitlinkState[] = [];
  for (const entry of output.stdout.split("\0").filter(Boolean)) {
    const tabIndex = entry.indexOf("\t");
    if (tabIndex < 0) {
      continue;
    }
    const [mode, type, sha] = entry.slice(0, tabIndex).split(" ");
    if (mode !== "160000" || type !== "commit" || !sha) {
      continue;
    }
    const submodulePath = entry.slice(tabIndex + 1);
    const path = prefix ? prefix + "/" + submodulePath : submodulePath;
    const config = submodules.find((module) => module.path === submodulePath);
    if (!config?.name) {
      throw new GitError(
        "No .gitmodules entry found for submodule " + path + " at " + sha,
      );
    }
    const moduleGitDir = await moduleGitDirFor(repository, config.name);
    const checkoutPath = repository.worktreePath
      ? join(repository.worktreePath, submodulePath)
      : undefined;
    const checkout = await snapshotActualCheckout(checkoutPath);
    const moduleLocation: GitRepositoryLocation = {
      gitDir: checkout?.gitDir ?? moduleGitDir,
      ...(checkout ? { worktreePath: checkout.worktreePath } : {}),
    };
    links.push({
      path,
      parentRelativePath: prefix,
      parent: repository,
      submodulePath,
      moduleName: config.name,
      ...(config.url ? { url: config.url } : {}),
      sha,
      moduleGitDir: moduleLocation.gitDir,
      registered: await isSubmoduleRegistered(repository, submodulePath),
      ...(checkoutPath ? { worktreePath: checkoutPath } : {}),
      pathExisted: await pathExists(checkoutPath),
      ...(checkout ? { checkout } : {}),
    });
    if (await hasCommit(moduleLocation.gitDir, sha)) {
      links.push(
        ...(await collectGitlinks(moduleLocation, sha, path, visited)),
      );
    }
  }
  return links;
}

async function gitlinkCheckoutsAreClean(
  links: GitlinkState[],
): Promise<boolean> {
  for (const link of links) {
    if (!link.checkout) {
      continue;
    }
    if (link.checkout.head !== link.sha) {
      return false;
    }
    const inspection = await inspectRepository(
      link.checkout.worktreePath,
      true,
    );
    if (!inspection.clean) {
      return false;
    }
  }
  return true;
}

function gitlinkPinRef(sha: string): string {
  return OWNERFLOW_GITLINK_REF_PREFIX + sha;
}

async function localObjectClosureExists(
  gitDir: string,
  sha: string,
): Promise<boolean> {
  const closure = await runGit(
    gitDirArgs(gitDir, ["rev-list", "--objects", "--no-object-names", sha]),
    gitDir,
    64 * 1024 * 1024,
  );
  const tree = await runGit(
    gitDirArgs(gitDir, ["ls-tree", "-r", "-z", sha]),
    gitDir,
    64 * 1024 * 1024,
  );
  const gitlinkObjects = new Set<string>();
  for (const entry of tree.stdout.split("\0").filter(Boolean)) {
    const tabIndex = entry.indexOf("\t");
    if (tabIndex < 0) {
      continue;
    }
    const [mode, type, objectId] = entry.slice(0, tabIndex).split(" ");
    if (mode === "160000" && type === "commit" && objectId) {
      gitlinkObjects.add(objectId);
    }
  }
  const requiredObjects = new Set(
    closure.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .filter((objectId) => !gitlinkObjects.has(objectId)),
  );
  const objectsDir = (
    await runGit(
      [
        ...gitDirArgs(gitDir, []),
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "objects",
      ],
      gitDir,
    )
  ).stdout.trim();
  const packedObjects = new Set<string>();
  try {
    const packFiles = await readdir(join(objectsDir, "pack"));
    for (const packFile of packFiles.filter((name) => name.endsWith(".idx"))) {
      const index = await runGit(
        ["verify-pack", "-v", join(objectsDir, "pack", packFile)],
        gitDir,
        64 * 1024 * 1024,
      );
      for (const line of index.stdout.split(/\r?\n/)) {
        const objectId = line.trim().split(/\s+/)[0];
        if (objectId && /^[0-9a-f]{40,64}$/.test(objectId)) {
          packedObjects.add(objectId);
        }
      }
    }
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

  for (const objectId of requiredObjects) {
    if (packedObjects.has(objectId)) {
      continue;
    }
    try {
      await access(join(objectsDir, objectId.slice(0, 2), objectId.slice(2)));
    } catch {
      return false;
    }
  }
  return true;
}

async function pinGitlink(
  gitDir: string,
  sha: string,
  createdPins?: GitlinkPin[],
): Promise<void> {
  if (!(await hasCommit(gitDir, sha))) {
    throw new GitError("Submodule commit is unavailable: " + sha);
  }
  const ref = gitlinkPinRef(sha);
  const pendingRef = "refs/ownerflow/pending/" + randomUUID();
  const existing = await readOptionalGitValue(
    gitDirArgs(gitDir, ["rev-parse", "--verify", ref]),
    gitDir,
  );
  if (existing && existing !== sha) {
    throw new GitError("Submodule pin ref is already occupied: " + ref);
  }
  await runGit(gitDirArgs(gitDir, ["update-ref", pendingRef, sha]), gitDir);
  try {
    await runGit(
      gitDirArgs(gitDir, ["repack", "-a", "-d", "--no-local"]),
      gitDir,
      16 * 1024 * 1024,
    );
    if (!(await localObjectClosureExists(gitDir, sha))) {
      throw new GitError(
        "Submodule commit is not self-contained in target storage: " + sha,
      );
    }
    if (!existing) {
      await runGit(gitDirArgs(gitDir, ["update-ref", ref, sha]), gitDir);
      createdPins?.push({ gitDir, ref, sha });
    }
    const pinned = await readOptionalGitValue(
      gitDirArgs(gitDir, ["rev-parse", "--verify", ref + "^{commit}"]),
      gitDir,
    );
    if (pinned !== sha) {
      throw new GitError("Could not retain submodule commit " + sha);
    }
  } finally {
    await runGit(
      gitDirArgs(gitDir, ["update-ref", "-d", pendingRef, sha]),
      gitDir,
    );
  }
}

async function gitDirectoryAvailable(gitDir: string): Promise<boolean> {
  if (!(await pathExists(gitDir))) {
    return false;
  }
  return Boolean(
    await readOptionalGitValue(
      gitDirArgs(gitDir, ["rev-parse", "--git-dir"]),
      gitDir,
    ),
  );
}

async function localConfigValues(
  repository: GitRepositoryLocation,
  key: string,
): Promise<string[]> {
  try {
    const output = await runGit(
      gitArgs(repository, ["config", "--local", "--null", "--get-all", key]),
      gitCwd(repository),
    );
    return output.stdout.split("\0").filter(Boolean);
  } catch (error) {
    if (error instanceof GitError) {
      return [];
    }
    throw error;
  }
}

async function restoreLocalConfigValues(
  repository: GitRepositoryLocation,
  key: string,
  values: string[],
): Promise<void> {
  try {
    await runGit(
      gitArgs(repository, ["config", "--local", "--unset-all", key]),
      gitCwd(repository),
    );
  } catch (error) {
    if (!(error instanceof GitError)) {
      throw error;
    }
  }
  for (const value of values) {
    await runGit(
      gitArgs(repository, ["config", "--local", "--add", key, value]),
      gitCwd(repository),
    );
  }
}

interface LocalConfigEntry {
  key: string;
  value: string;
}

function escapeConfigRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function localSubmoduleConfigEntries(
  repository: GitRepositoryLocation,
  moduleName: string,
): Promise<LocalConfigEntry[]> {
  try {
    const output = await runGit(
      gitArgs(repository, [
        "config",
        "--local",
        "--null",
        "--get-regexp",
        "^submodule\\." + escapeConfigRegex(moduleName) + "\\.",
      ]),
      gitCwd(repository),
    );
    return output.stdout
      .split("\0")
      .filter(Boolean)
      .flatMap((record) => {
        const separator = record.indexOf("\n");
        return separator < 0
          ? []
          : [
              {
                key: record.slice(0, separator),
                value: record.slice(separator + 1),
              },
            ];
      });
  } catch (error) {
    if (error instanceof GitError) {
      return [];
    }
    throw error;
  }
}

async function restoreLocalSubmoduleConfig(
  repository: GitRepositoryLocation,
  moduleName: string,
  saved: LocalConfigEntry[],
): Promise<void> {
  const current = await localSubmoduleConfigEntries(repository, moduleName);
  for (const key of new Set(current.map((entry) => entry.key))) {
    try {
      await runGit(
        gitArgs(repository, ["config", "--local", "--unset-all", key]),
        gitCwd(repository),
      );
    } catch (error) {
      if (!(error instanceof GitError)) {
        throw error;
      }
    }
  }
  for (const entry of saved) {
    await runGit(
      gitArgs(repository, [
        "config",
        "--local",
        "--add",
        entry.key,
        entry.value,
      ]),
      gitCwd(repository),
    );
  }
}

async function removeLocalOwnerOrigin(
  gitDir: string,
  ownerGitDir: string,
): Promise<void> {
  const repository = { gitDir };
  const key = "remote.origin.url";
  const values = await localConfigValues(repository, key);
  const remaining = values.filter((value) => {
    try {
      return resolve(value) !== resolve(ownerGitDir);
    } catch {
      return value !== ownerGitDir;
    }
  });
  if (remaining.length !== values.length) {
    await restoreLocalConfigValues(repository, key, remaining);
  }
}

async function resolvedSubmoduleUrl(
  parent: GitRepositoryLocation,
  url: string,
): Promise<string> {
  if (!url.startsWith("./") && !url.startsWith("../")) {
    return url;
  }
  const remoteUrl = await readOptionalGitValue(
    gitArgs(parent, ["config", "--get", "remote.origin.url"]),
    gitCwd(parent),
  );
  if (!remoteUrl) {
    throw new GitError(
      "Cannot resolve relative .gitmodules URL without a parent remote",
    );
  }
  return (
    await runGit(
      gitArgs(parent, [
        "submodule--helper",
        "resolve-relative-url",
        url,
        remoteUrl,
      ]),
      gitCwd(parent),
    )
  ).stdout.trim();
}

async function runSubmoduleUpdateWithUrl(
  parent: GitRepositoryLocation,
  moduleName: string,
  url: string,
  submodulePath: string,
  noFetch: boolean,
): Promise<void> {
  if (!parent.worktreePath) {
    throw new GitError(
      "Cannot initialize a submodule without its parent checkout",
    );
  }
  const savedConfig = await localSubmoduleConfigEntries(parent, moduleName);
  try {
    await runGit(
      [
        ...gitArgs(parent, []),
        "-c",
        "protocol.file.allow=always",
        "-c",
        "submodule." + moduleName + ".url=" + url,
        "submodule",
        "update",
        "--init",
        "--checkout",
        ...(noFetch ? ["--no-fetch"] : []),
        "--",
        submodulePath,
      ],
      parent.worktreePath,
    );
  } finally {
    await restoreLocalSubmoduleConfig(parent, moduleName, savedConfig);
  }
}

async function fetchFromOwnerGitDir(
  sourceGitDir: string,
  targetGitDir: string,
  sha: string,
): Promise<void> {
  await runGit(
    [
      "-c",
      "protocol.file.allow=always",
      ...gitDirArgs(targetGitDir, []),
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      sourceGitDir,
      sha,
    ],
    targetGitDir,
  );
}

async function fetchFromSubmoduleUrl(
  targetGitDir: string,
  url: string,
  sha: string,
): Promise<void> {
  await runGit(
    [
      "-c",
      "protocol.file.allow=always",
      ...gitDirArgs(targetGitDir, []),
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      url,
      sha,
    ],
    targetGitDir,
  );
}

async function assertModulePathEmptyOrMissing(
  path: string,
  sha: string,
): Promise<void> {
  try {
    const entries = await readdir(path);
    if (entries.length > 0) {
      throw new GitError(
        "Submodule " +
          path +
          " at " +
          sha +
          " has local files and cannot be initialized safely",
      );
    }
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT"
    ) {
      return;
    }
    if (error instanceof GitError) {
      throw error;
    }
    throw error;
  }
}

async function updateGitlinkCheckout(
  link: GitlinkState,
  ownerModuleGitDir?: string,
  createdPins?: GitlinkPin[],
): Promise<GitlinkState> {
  const targetParent = link.parent;
  if (!targetParent.worktreePath) {
    throw new GitError(
      "Submodule " + link.path + " at " + link.sha + " has no parent checkout",
    );
  }
  const checkoutPath = join(targetParent.worktreePath, link.submodulePath);
  const initialCheckout = await snapshotActualCheckout(checkoutPath);
  let moduleGitDir =
    initialCheckout?.gitDir ??
    (await moduleGitDirFor(targetParent, link.moduleName));
  let checkout = initialCheckout;
  const targetModuleGitDirInitiallyAvailable =
    await gitDirectoryAvailable(moduleGitDir);
  const ownerObjectAvailable = Boolean(
    ownerModuleGitDir && (await hasCommit(ownerModuleGitDir, link.sha)),
  );
  const url = link.url
    ? await resolvedSubmoduleUrl(targetParent, link.url)
    : undefined;
  try {
    if (!checkout) {
      await assertModulePathEmptyOrMissing(checkoutPath, link.sha);
    }
    if (!targetModuleGitDirInitiallyAvailable) {
      const initialUrl = ownerObjectAvailable ? ownerModuleGitDir : url;
      if (!initialUrl) {
        throw new GitError("No local or .gitmodules source for this gitlink");
      }
      await runSubmoduleUpdateWithUrl(
        targetParent,
        link.moduleName,
        initialUrl,
        link.submodulePath,
        false,
      );
      checkout = await snapshotActualCheckout(checkoutPath);
      moduleGitDir =
        checkout?.gitDir ??
        (await moduleGitDirFor(targetParent, link.moduleName));
      if (!checkout) {
        throw new GitError("Submodule initialization produced no checkout");
      }
      if (ownerObjectAvailable && ownerModuleGitDir) {
        await removeLocalOwnerOrigin(checkout.gitDir, ownerModuleGitDir);
      }
    } else if (!(await hasCommit(moduleGitDir, link.sha))) {
      if (ownerObjectAvailable && ownerModuleGitDir) {
        await fetchFromOwnerGitDir(ownerModuleGitDir, moduleGitDir, link.sha);
      } else if (url) {
        await fetchFromSubmoduleUrl(moduleGitDir, url, link.sha);
      } else {
        throw new GitError("Required submodule object is unavailable");
      }
    }

    await pinGitlink(moduleGitDir, link.sha, createdPins);
    if (!checkout) {
      const checkoutUrl = ownerObjectAvailable
        ? ownerModuleGitDir
        : (url ?? link.url);
      if (!checkoutUrl) {
        throw new GitError(
          "No .gitmodules URL for target checkout initialization",
        );
      }
      await runSubmoduleUpdateWithUrl(
        targetParent,
        link.moduleName,
        checkoutUrl,
        link.submodulePath,
        true,
      );
      checkout = await snapshotActualCheckout(checkoutPath);
      if (!checkout) {
        throw new GitError("Submodule initialization produced no checkout");
      }
      moduleGitDir = checkout.gitDir;
    }

    await runGit(
      [
        "-C",
        checkoutPath,
        "checkout",
        "--detach",
        "--no-overwrite-ignore",
        link.sha,
      ],
      checkoutPath,
    );
    const checkoutHead = await readOptionalGitValue(
      ["-C", checkoutPath, "rev-parse", "HEAD"],
      checkoutPath,
    );
    if (checkoutHead !== link.sha) {
      throw new GitError("Submodule checkout does not match its gitlink");
    }
    checkout = await snapshotActualCheckout(checkoutPath);
    if (!checkout) {
      throw new GitError(
        "Submodule checkout disappeared during synchronization",
      );
    }
    return {
      ...link,
      parent: targetParent,
      moduleGitDir,
      registered: await isSubmoduleRegistered(targetParent, link.submodulePath),
      worktreePath: checkoutPath,
      pathExisted: true,
      checkout,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Git operation failed";
    const stderr = error instanceof GitError ? error.stderr : "";
    throw new GitError(
      "Submodule " + link.path + " at " + link.sha + ": " + message,
      stderr,
    );
  }
}

async function verifyGitlinkPin(gitDir: string, sha: string): Promise<boolean> {
  if (!(await localObjectClosureExists(gitDir, sha))) {
    return false;
  }
  return (
    (await readOptionalGitValue(
      gitDirArgs(gitDir, [
        "rev-parse",
        "--verify",
        gitlinkPinRef(sha) + "^{commit}",
      ]),
      gitDir,
    )) === sha
  );
}

async function synchronizeOwnerGitlinks(
  repoRoot: string,
  ownerWorktreePath: string,
  ownerHead: string,
  attemptedLinks: GitlinkState[],
  createdPins: GitlinkPin[],
  existingTargetPaths: Set<string>,
): Promise<GitlinkState[]> {
  const ownerRoot: GitRepositoryLocation = {
    gitDir: await gitDirForWorktree(ownerWorktreePath),
    worktreePath: ownerWorktreePath,
  };
  const targetRoot: GitRepositoryLocation = {
    gitDir: await gitDirForWorktree(repoRoot),
    worktreePath: repoRoot,
  };
  const ownerLinks = await collectGitlinks(ownerRoot, ownerHead);
  const ownerLinksByPath = new Map(ownerLinks.map((link) => [link.path, link]));
  const pending = [...ownerLinks].sort(
    (left, right) => left.path.split("/").length - right.path.split("/").length,
  );
  const queuedPaths = new Set(pending.map((link) => link.path));
  const targetParents = new Map<string, GitRepositoryLocation>([
    ["", targetRoot],
  ]);
  const targetLinksByPath = new Map<string, GitlinkState>();

  for (let index = 0; index < pending.length; index += 1) {
    const requested = pending[index]!;
    if (targetLinksByPath.has(requested.path)) {
      continue;
    }
    const targetParent = targetParents.get(requested.parentRelativePath);
    if (!targetParent) {
      throw new GitError(
        "Cannot initialize parent checkout for submodule " +
          requested.path +
          " at " +
          requested.sha,
      );
    }
    const moduleGitDir = await moduleGitDirFor(
      targetParent,
      requested.moduleName,
    );
    const worktreePath = targetParent.worktreePath
      ? join(targetParent.worktreePath, requested.submodulePath)
      : undefined;
    const checkout = await snapshotActualCheckout(worktreePath);
    const targetLink: GitlinkState = {
      ...requested,
      parent: targetParent,
      moduleGitDir: checkout?.gitDir ?? moduleGitDir,
      ...(worktreePath ? { worktreePath } : {}),
      pathExisted: existingTargetPaths.has(requested.path),
      ...(checkout ? { checkout } : {}),
    };
    attemptedLinks.push(targetLink);
    const ownerSource = ownerLinksByPath.get(requested.path)?.moduleGitDir;
    const updated = await updateGitlinkCheckout(
      targetLink,
      ownerSource && (await hasCommit(ownerSource, requested.sha))
        ? ownerSource
        : undefined,
      createdPins,
    );
    targetLinksByPath.set(updated.path, updated);
    targetParents.set(updated.path, {
      gitDir: updated.moduleGitDir,
      ...(updated.checkout
        ? { worktreePath: updated.checkout.worktreePath }
        : {}),
    });

    const descendants = await collectGitlinks(
      {
        gitDir: updated.moduleGitDir,
        worktreePath: updated.checkout?.worktreePath,
      },
      requested.sha,
      requested.path,
    );
    for (const descendant of descendants) {
      if (!queuedPaths.has(descendant.path)) {
        queuedPaths.add(descendant.path);
        pending.push(descendant);
      }
    }
  }

  const targetLinks = await collectGitlinks(targetRoot, ownerHead);
  for (const link of targetLinks) {
    if (!link.checkout || link.checkout.head !== link.sha) {
      throw new GitError(
        "Submodule " +
          link.path +
          " at " +
          link.sha +
          ": checkout does not match its gitlink",
      );
    }
    if (!(await verifyGitlinkPin(link.moduleGitDir, link.sha))) {
      throw new GitError(
        "Submodule " +
          link.path +
          " at " +
          link.sha +
          ": target object closure is not pinned locally",
      );
    }
  }
  return targetLinks;
}

async function assertOwnerGitlinksDurablyAvailable(
  repoRoot: string,
  ownerLinks: GitlinkState[],
): Promise<void> {
  const targetRoot: GitRepositoryLocation = {
    gitDir: await gitDirForWorktree(repoRoot),
    worktreePath: repoRoot,
  };
  const targetParents = new Map<string, GitRepositoryLocation>([
    ["", targetRoot],
  ]);
  for (const link of ownerLinks) {
    const parent = targetParents.get(link.parentRelativePath);
    if (!parent) {
      throw new GitError(
        "Cannot remove Owner worktree: target parent checkout is unavailable for submodule " +
          link.path +
          " at " +
          link.sha,
      );
    }
    const checkoutPath = parent.worktreePath
      ? join(parent.worktreePath, link.submodulePath)
      : undefined;
    const checkout = await snapshotActualCheckout(checkoutPath);
    const targetGitDir =
      checkout?.gitDir ?? (await moduleGitDirFor(parent, link.moduleName));
    if (
      !(await gitDirectoryAvailable(targetGitDir)) ||
      !(await hasCommit(targetGitDir, link.sha))
    ) {
      throw new GitError(
        "Cannot remove Owner worktree: target lacks submodule commit " +
          link.path +
          " at " +
          link.sha,
      );
    }
    try {
      await pinGitlink(targetGitDir, link.sha);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Git pin failed";
      const stderr = error instanceof GitError ? error.stderr : "";
      throw new GitError(
        "Cannot remove Owner worktree: could not retain submodule " +
          link.path +
          " at " +
          link.sha +
          ": " +
          message,
        stderr,
      );
    }
    targetParents.set(link.path, {
      gitDir: targetGitDir,
      ...(checkout ? { worktreePath: checkout.worktreePath } : {}),
    });
  }
}

async function restoreSubmoduleSnapshot(
  repoRoot: string,
  targetBranch: string,
  originalHeadRef: string,
  originalHead: string,
  mergedHead: string,
  originalLinks: GitlinkState[],
  attemptedLinks: GitlinkState[],
  createdPins: GitlinkPin[],
): Promise<void> {
  const currentBranchHead = await localBranchHead(repoRoot, targetBranch);
  if (currentBranchHead !== mergedHead) {
    throw new GitError(
      "Source branch changed during submodule sync; rollback did not overwrite it",
    );
  }

  const activeHeadRef = await readOptionalGitValue(
    ["-C", repoRoot, "symbolic-ref", "--quiet", "HEAD"],
    repoRoot,
  );
  const activeHead = await readOptionalGitValue(
    ["-C", repoRoot, "rev-parse", "HEAD"],
    repoRoot,
  );
  if (activeHeadRef !== originalHeadRef || activeHead !== mergedHead) {
    await runGit(
      ["update-ref", "refs/heads/" + targetBranch, originalHead, mergedHead],
      repoRoot,
    );
    throw new GitError(
      "Source checkout changed externally; target branch ref was restored but index and worktrees were left untouched",
    );
  }
  await runGit(
    ["update-ref", "refs/heads/" + targetBranch, originalHead, mergedHead],
    repoRoot,
  );
  await runGit(["read-tree", "--reset", "-u", originalHead], repoRoot);

  for (const link of [...originalLinks]
    .filter((entry) => entry.checkout)
    .sort(
      (left, right) =>
        left.path.split("/").length - right.path.split("/").length,
    )) {
    const checkout = link.checkout!;
    const currentCheckout = await snapshotActualCheckout(checkout.worktreePath);
    if (!currentCheckout || currentCheckout.gitDir !== checkout.gitDir) {
      throw new GitError(
        "Could not restore existing submodule checkout " +
          link.path +
          " at " +
          link.sha,
      );
    }
    const checkoutArgs = checkout.branchRef
      ? [
          "-C",
          checkout.worktreePath,
          "checkout",
          "--no-overwrite-ignore",
          checkout.branchRef.slice("refs/heads/".length),
        ]
      : [
          "-C",
          checkout.worktreePath,
          "checkout",
          "--detach",
          "--no-overwrite-ignore",
          checkout.head,
        ];
    if (checkout.branchRef) {
      const branchHead = await readOptionalGitValue(
        gitDirArgs(checkout.gitDir, [
          "rev-parse",
          "--verify",
          checkout.branchRef + "^{commit}",
        ]),
        checkout.gitDir,
      );
      if (branchHead !== checkout.head) {
        throw new GitError(
          "Submodule branch changed externally; rollback did not overwrite " +
            link.path +
            " at " +
            link.sha,
        );
      }
    }
    await runGit(checkoutArgs, checkout.worktreePath);
    const restoredHead = await readOptionalGitValue(
      ["-C", checkout.worktreePath, "rev-parse", "HEAD"],
      checkout.worktreePath,
    );
    const restoredBranchRef = await readOptionalGitValue(
      ["-C", checkout.worktreePath, "symbolic-ref", "--quiet", "HEAD"],
      checkout.worktreePath,
    );
    if (
      restoredHead !== checkout.head ||
      restoredBranchRef !== checkout.branchRef
    ) {
      throw new GitError(
        "Could not restore submodule " + link.path + " to " + checkout.head,
      );
    }
  }

  await removeCreatedGitlinkPins(createdPins);

  for (const link of [...attemptedLinks]
    .filter(
      (entry) =>
        !originalLinks.some(
          (original) => original.checkout && original.path === entry.path,
        ),
    )
    .sort(
      (left, right) =>
        right.path.split("/").length - left.path.split("/").length,
    )) {
    if (!link.parent.worktreePath) {
      continue;
    }
    await runGit(
      [
        "-C",
        link.parent.worktreePath,
        "clean",
        "-ffd",
        "--",
        link.submodulePath,
      ],
      link.parent.worktreePath,
    );
    if (link.pathExisted && link.worktreePath) {
      await mkdir(link.worktreePath, { recursive: true });
    } else if (link.worktreePath && (await pathExists(link.worktreePath))) {
      await rmdir(link.worktreePath);
    }
  }
}

async function removeCreatedGitlinkPins(pins: GitlinkPin[]): Promise<void> {
  for (const pin of [...pins].reverse()) {
    await runGit(
      gitDirArgs(pin.gitDir, ["update-ref", "-d", pin.ref, pin.sha]),
      pin.gitDir,
    );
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

async function dirtyInitializedSubmodulePaths(
  repoPath: string,
): Promise<string[]> {
  try {
    const result = await runGit(
      [
        "-C",
        repoPath,
        "submodule",
        "foreach",
        "--recursive",
        "--quiet",
        DIRTY_SUBMODULE_STATUS_COMMAND,
      ],
      repoPath,
    );
    return result.stdout.split("\0").filter(Boolean);
  } catch (error) {
    if (error instanceof GitError && error.stderr.trim()) {
      throw new GitError(error.stderr.trim(), error.stderr);
    }
    throw error;
  }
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
      ...(inspection.operation ? { operation: inspection.operation } : {}),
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

export async function readProjectSourceCheckoutStatus(
  repoRoot: string,
  gitCommonDir: string,
  checkoutPath = repoRoot,
): Promise<GitCheckoutStatus> {
  const path = resolve(checkoutPath.trim());
  try {
    if (path !== resolve(repoRoot)) {
      throw new GitError("Source Owner path is not the imported checkout");
    }
    const inspection = await inspectProjectSource(repoRoot, gitCommonDir);
    return {
      path,
      availability: "available",
      branch: inspection.currentBranch,
      currentHead: inspection.currentHead,
      shortHead: inspection.shortHead,
      clean: inspection.clean,
      changedPaths: inspection.dirtyPaths,
      ...(inspection.operation ? { operation: inspection.operation } : {}),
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
  includeIgnoredSubmoduleChanges = false,
  noOptionalLocks = false,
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
  const currentHead = await readOptionalCommitHead(canonicalRoot);
  const shortHead = currentHead
    ? (
        await runGit(
          [
            "-C",
            canonicalRoot,
            "rev-parse",
            "--verify",
            "--short",
            currentHead + "^{commit}",
          ],
          canonicalRoot,
        )
      ).stdout.trim() || null
    : null;
  const currentBranchRef = await readOptionalGitValue(
    ["-C", canonicalRoot, "symbolic-ref", "--quiet", "HEAD"],
    canonicalRoot,
  );
  const currentBranch = currentBranchRef?.startsWith("refs/heads/")
    ? currentBranchRef.slice("refs/heads/".length)
    : null;
  const nestedSubmoduleDirtyPaths = includeIgnoredSubmoduleChanges
    ? await dirtyInitializedSubmodulePaths(canonicalRoot)
    : [];
  const status = await runGit(
    [
      "-C",
      canonicalRoot,
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      ...(includeIgnoredSubmoduleChanges ? ["--ignore-submodules=none"] : []),
    ],
    canonicalRoot,
    undefined,
    undefined,
    undefined,
    noOptionalLocks,
  );

  const dirtyPaths = [
    ...new Set([
      ...parseGitStatusPaths(status.stdout),
      ...nestedSubmoduleDirtyPaths,
    ]),
  ];
  const operation = await readGitOperation(canonicalRoot);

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
    ...(operation ? { operation } : {}),
  };
}

export async function inspectManagedWorktree(
  repoRoot: string,
  gitCommonDir: string,
  worktreePath: string,
  includeIgnoredSubmoduleChanges = false,
): Promise<RepositoryInspectionResponse> {
  const expectedRoot = resolve(repoRoot);
  const expectedCommonDir = resolve(gitCommonDir);
  const inspection = await inspectRepository(
    worktreePath,
    includeIgnoredSubmoduleChanges,
  );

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

export async function inspectProjectSource(
  repoRoot: string,
  gitCommonDir: string,
): Promise<RepositoryInspectionResponse> {
  const inspection = await inspectRepository(repoRoot, false, true);
  if (
    resolve(inspection.canonicalRoot) !== resolve(repoRoot) ||
    resolve(inspection.commonDir) !== resolve(gitCommonDir)
  ) {
    throw new GitError(
      "Source checkout no longer belongs to the imported repository",
    );
  }
  return inspection;
}

async function assertRepositoryIdentity(
  repoRoot: string,
  gitCommonDir: string,
): Promise<void> {
  await inspectProjectSource(repoRoot, gitCommonDir);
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

export interface GitWorktreeRecord {
  worktreePath: string;
  head: string | null;
  branch: string | null;
  locked: boolean;
  prunable: boolean;
}

export async function listProjectGitWorktrees(
  repoRoot: string,
  gitCommonDir: string,
): Promise<GitWorktreeRecord[]> {
  await assertRepositoryIdentity(repoRoot, gitCommonDir);
  const { stdout } = await runGit(
    ["-C", repoRoot, "worktree", "list", "--porcelain", "-z"],
    repoRoot,
  );
  const worktrees: GitWorktreeRecord[] = [];
  let current: GitWorktreeRecord | undefined;
  const flush = () => {
    if (current) worktrees.push(current);
    current = undefined;
  };

  for (const field of stdout.split("\0")) {
    if (!field) {
      flush();
      continue;
    }
    const separator = field.indexOf(" ");
    const key = separator < 0 ? field : field.slice(0, separator);
    const value = separator < 0 ? "" : field.slice(separator + 1);
    if (key === "worktree") {
      flush();
      current = {
        worktreePath: value,
        head: null,
        branch: null,
        locked: false,
        prunable: false,
      };
      continue;
    }
    if (!current) continue;
    if (key === "HEAD") current.head = value || null;
    if (key === "branch") {
      current.branch = value.startsWith("refs/heads/")
        ? value.slice("refs/heads/".length)
        : value || null;
    }
    if (key === "locked") current.locked = true;
    if (key === "prunable") current.prunable = true;
  }
  flush();
  return worktrees;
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
    inspectRepository(options.repoRoot, true),
    inspectManagedWorktree(
      options.repoRoot,
      options.gitCommonDir,
      options.ownerWorktreePath,
      true,
    ),
    localBranchHead(options.repoRoot, options.targetBranch),
  ]);
  if (!owner.currentHead) {
    throw new GitError("Owner worktree has no commit to preview");
  }

  const [sourceGitlinks, ownerGitlinks] = await Promise.all([
    collectGitlinks(
      {
        gitDir: await gitDirForWorktree(options.repoRoot),
        worktreePath: options.repoRoot,
      },
      targetHead,
    ),
    collectGitlinks(
      {
        gitDir: await gitDirForWorktree(options.ownerWorktreePath),
        worktreePath: options.ownerWorktreePath,
      },
      owner.currentHead,
    ),
  ]);
  const [sourceModulesClean, ownerModulesClean] = await Promise.all([
    gitlinkCheckoutsAreClean(sourceGitlinks),
    gitlinkCheckoutsAreClean(ownerGitlinks),
  ]);

  const ownerRefHead = await localBranchHead(
    options.repoRoot,
    options.ownerBranch,
  );
  const sourceClean =
    source.clean &&
    !source.operation &&
    sourceModulesClean &&
    source.currentBranch === options.targetBranch &&
    source.currentHead === targetHead;
  const ownerClean =
    owner.clean &&
    !owner.operation &&
    ownerModulesClean &&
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
    ? source.operation
      ? "Source checkout has a " + source.operation.kind + " in progress"
      : source.currentBranch !== options.targetBranch
        ? "Source checkout is not on the selected default branch"
        : "Source checkout has changes; commit or clean them, then preview again"
    : !ownerClean
      ? owner.operation
        ? "Owner worktree has a " + owner.operation.kind + " in progress"
        : "Owner worktree has changes or its branch reference moved; commit or clean it, then preview again"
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

export async function readOwnerCheckoutChanges(options: {
  repoRoot: string;
  gitCommonDir: string;
  ownerCheckoutPath: string;
  baselineHead: string | null;
}): Promise<OwnerCheckoutChangesResponse> {
  if (resolve(options.ownerCheckoutPath) !== resolve(options.repoRoot)) {
    throw new GitError("Source Owner path is not the imported checkout");
  }
  const source = await inspectProjectSource(
    options.repoRoot,
    options.gitCommonDir,
  );
  const emptyTree = (
    await runGit(
      ["-C", options.repoRoot, "hash-object", "-t", "tree", "/dev/null"],
      options.repoRoot,
    )
  ).stdout.trim();
  const baselineHead = options.baselineHead;
  const currentHead = source.currentHead;
  const fromHead = baselineHead ?? emptyTree;
  const toHead = currentHead ?? emptyTree;
  const parts: string[] = [];
  let diffBytes = 0;

  const appendPatch = async (
    heading: string,
    args: string[],
    acceptedExitCode?: number,
  ): Promise<boolean> => {
    const headingBytes = Buffer.byteLength(heading, "utf8");
    const patch = await runDiffGit(
      args,
      options.repoRoot,
      acceptedExitCode,
      Math.max(1, MAX_DIFF_BYTES - diffBytes - headingBytes),
      {
        noOptionalLocks: true,
        requirePatchForAcceptedExit: acceptedExitCode === 1,
      },
    );
    if (!patch) return false;
    diffBytes = appendDiffLayer(parts, heading, patch, diffBytes);
    return true;
  };

  await appendPatch(
    "=== Committed: creation " +
      (baselineHead ?? "empty") +
      " -> current " +
      (currentHead ?? "empty") +
      " ===\n",
    ["diff", "--no-ext-diff", "--binary", fromHead, toHead, "--"],
  );

  const currentTree = currentHead ?? emptyTree;
  await appendPatch(
    (parts.length ? "\n" : "") + "=== Staged: current HEAD -> index ===\n",
    ["diff", "--no-ext-diff", "--binary", "--cached", currentTree, "--"],
  );
  await appendPatch(
    (parts.length ? "\n" : "") + "=== Unstaged: index -> checkout ===\n",
    [
      "-c",
      "diff.autoRefreshIndex=false",
      "diff",
      "--no-ext-diff",
      "--binary",
      "--",
    ],
  );

  const untrackedPaths = (
    await runDiffGit(
      ["ls-files", "--others", "--exclude-standard", "-z"],
      options.repoRoot,
      undefined,
      Math.max(1, MAX_DIFF_BYTES - diffBytes),
      { noOptionalLocks: true },
    )
  )
    .split("\0")
    .filter(Boolean);
  let untrackedHeadingAdded = false;
  for (const path of untrackedPaths) {
    const diffPath = path === "-" ? "./-" : path;
    const heading = untrackedHeadingAdded
      ? ""
      : (parts.length ? "\n" : "") + "=== Untracked files ===\n";
    if (
      await appendPatch(
        heading,
        ["diff", "--no-index", "--binary", "--", "/dev/null", diffPath],
        1,
      )
    ) {
      untrackedHeadingAdded = true;
    }
  }

  return {
    baselineHead,
    currentHead,
    diff: parts.join(""),
  };
}

export interface SourceToOwnerGitOptions {
  repoRoot: string;
  gitCommonDir: string;
  ownerWorktreePath: string;
  ownerBranch: string;
  targetBranch: string;
}

export async function mergeSourceToOwner(
  options: SourceToOwnerGitOptions,
): Promise<SyncSourceToOwnerResponse> {
  await assertRepositoryIdentity(options.repoRoot, options.gitCommonDir);
  const [source, owner, sourceHead] = await Promise.all([
    inspectProjectSource(options.repoRoot, options.gitCommonDir),
    inspectManagedWorktree(
      options.repoRoot,
      options.gitCommonDir,
      options.ownerWorktreePath,
      true,
    ),
    localBranchHead(options.repoRoot, options.targetBranch),
  ]);
  if (source.currentBranch !== options.targetBranch) {
    throw new GitError("Source checkout is not on the selected default branch");
  }
  if (source.currentHead !== sourceHead) {
    throw new GitError(
      "Source HEAD changed while preparing the Owner sync; retry the operation",
    );
  }
  if (!source.clean) {
    throw new GitError(
      "Source checkout has changes; commit or clean them before syncing",
    );
  }
  if (source.operation) {
    throw new GitError(
      "Source checkout has a " +
        source.operation.kind +
        " in progress; resolve it before syncing",
    );
  }
  if (!owner.currentHead) {
    throw new GitError("Owner worktree has no commit to sync");
  }
  if (!owner.clean) {
    throw new GitError(
      "Owner worktree has changes; commit or clean them before syncing",
    );
  }
  if (owner.operation) {
    throw new GitError(
      "Owner worktree has a " +
        owner.operation.kind +
        " in progress; resolve it before syncing",
    );
  }
  if (owner.currentBranch !== options.ownerBranch) {
    throw new GitError("Owner worktree is not on its recorded branch");
  }
  const ownerRefHead = await localBranchHead(
    options.repoRoot,
    options.ownerBranch,
  );
  if (ownerRefHead !== owner.currentHead) {
    throw new GitError(
      "Owner branch reference changed; refresh Git status and retry the sync",
    );
  }

  const baseResponse = {
    sourceBranch: options.targetBranch,
    sourceHead,
    ownerBranch: options.ownerBranch,
    ownerHeadBefore: owner.currentHead,
  };
  if (owner.currentHead === sourceHead) {
    return {
      ...baseResponse,
      ownerHead: owner.currentHead,
      outcome: "up-to-date",
      merged: false,
      conflicts: [],
    };
  }

  const sourceIsAncestor = await isAncestor(
    sourceHead,
    owner.currentHead,
    options.ownerWorktreePath,
  );
  if (sourceIsAncestor) {
    return {
      ...baseResponse,
      ownerHead: owner.currentHead,
      outcome: "up-to-date",
      merged: false,
      conflicts: [],
    };
  }

  const ownerIsAncestor = await isAncestor(
    owner.currentHead,
    sourceHead,
    options.ownerWorktreePath,
  );
  const mergeArgs = ownerIsAncestor
    ? ["merge", "--ff-only", "--no-overwrite-ignore", sourceHead]
    : ["merge", "--no-edit", "--no-overwrite-ignore", sourceHead];
  try {
    await runGit(mergeArgs, options.ownerWorktreePath);
  } catch (error) {
    const retainedOwner = await inspectManagedWorktree(
      options.repoRoot,
      options.gitCommonDir,
      options.ownerWorktreePath,
      true,
    );
    if (retainedOwner.operation?.kind === "merge") {
      const conflicts = retainedOwner.operation.conflictPaths;
      if (conflicts.length > 0) {
        return {
          ...baseResponse,
          ownerHead: retainedOwner.currentHead ?? owner.currentHead,
          outcome: "conflict",
          merged: false,
          conflicts,
        };
      }
      const detail =
        error instanceof GitError
          ? error.stderr.trim() || error.message
          : error instanceof Error
            ? error.message
            : "Git merge failed";
      throw new GitError(
        "Source sync merge failed while retaining the Owner merge state: " +
          detail,
        detail,
      );
    }
    if (error instanceof GitError && error.stderr.trim()) {
      throw new GitError(error.stderr.trim(), error.stderr);
    }
    throw error;
  }

  const mergedOwner = await inspectManagedWorktree(
    options.repoRoot,
    options.gitCommonDir,
    options.ownerWorktreePath,
    true,
  );
  if (
    !mergedOwner.clean ||
    mergedOwner.operation ||
    mergedOwner.currentBranch !== options.ownerBranch ||
    !mergedOwner.currentHead
  ) {
    throw new GitError(
      "Owner worktree did not complete the source sync cleanly",
    );
  }
  return {
    ...baseResponse,
    ownerHead: mergedOwner.currentHead,
    outcome: ownerIsAncestor ? "fast-forward" : "merge-commit",
    merged: true,
    conflicts: [],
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
    inspectRepository(options.repoRoot, true),
    inspectManagedWorktree(
      options.repoRoot,
      options.gitCommonDir,
      options.ownerWorktreePath,
      true,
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
  if (source.operation) {
    throw new GitError(
      "Source checkout has a " +
        source.operation.kind +
        " in progress; resolve it before merging",
    );
  }
  if (!owner.clean) {
    throw new GitError(
      "Owner worktree has changes; commit or clean them and preview again",
    );
  }
  if (owner.operation) {
    throw new GitError(
      "Owner worktree has a " +
        owner.operation.kind +
        " in progress; resolve it before merging",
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
  const [originalSubmodules, ownerSubmodules] = await Promise.all([
    collectGitlinks(
      {
        gitDir: await gitDirForWorktree(options.repoRoot),
        worktreePath: options.repoRoot,
      },
      options.reviewedTargetHead,
    ),
    collectGitlinks(
      {
        gitDir: await gitDirForWorktree(options.ownerWorktreePath),
        worktreePath: options.ownerWorktreePath,
      },
      options.reviewedOwnerHead,
    ),
  ]);
  const [sourceModulesClean, ownerModulesClean] = await Promise.all([
    gitlinkCheckoutsAreClean(originalSubmodules),
    gitlinkCheckoutsAreClean(ownerSubmodules),
  ]);
  if (!sourceModulesClean) {
    throw new GitError(
      "Source checkout has changes; commit or clean them and preview again",
    );
  }
  if (!ownerModulesClean) {
    throw new GitError(
      "Owner worktree has changes; commit or clean them and preview again",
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

  const existingTargetPaths = new Set<string>();
  for (const link of ownerSubmodules) {
    if (await pathExists(join(options.repoRoot, link.path))) {
      existingTargetPaths.add(link.path);
    }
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

  const attemptedLinks: GitlinkState[] = [];
  const createdPins: GitlinkPin[] = [];
  try {
    await synchronizeOwnerGitlinks(
      options.repoRoot,
      options.ownerWorktreePath,
      options.reviewedOwnerHead,
      attemptedLinks,
      createdPins,
      existingTargetPaths,
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Git operation failed";
    const stderr = error instanceof GitError ? error.stderr : "";
    let currentTargetHead: string;
    try {
      currentTargetHead = await localBranchHead(
        options.repoRoot,
        options.targetBranch,
      );
    } catch (rollbackCheckError) {
      const rollbackMessage =
        rollbackCheckError instanceof Error
          ? rollbackCheckError.message
          : "Could not inspect source branch for rollback";
      const rollbackStderr =
        rollbackCheckError instanceof GitError ? rollbackCheckError.stderr : "";
      throw new GitError(
        message +
          "; source rollback could not inspect the target branch: " +
          rollbackMessage +
          "; Owner worktree retained; target checkout may require manual recovery",
        [stderr, rollbackStderr].filter(Boolean).join("\n"),
      );
    }
    if (currentTargetHead === options.reviewedOwnerHead) {
      try {
        await restoreSubmoduleSnapshot(
          options.repoRoot,
          options.targetBranch,
          "refs/heads/" + options.targetBranch,
          options.reviewedTargetHead,
          options.reviewedOwnerHead,
          originalSubmodules,
          attemptedLinks,
          createdPins,
        );
      } catch (rollbackError) {
        const rollbackMessage =
          rollbackError instanceof Error
            ? rollbackError.message
            : "Git rollback failed";
        const rollbackStderr =
          rollbackError instanceof GitError ? rollbackError.stderr : "";
        throw new GitError(
          message +
            "; source rollback failed: " +
            rollbackMessage +
            "; Owner worktree retained; target checkout may require manual recovery",
          [stderr, rollbackStderr].filter(Boolean).join("\n"),
        );
      }
    } else if (currentTargetHead !== options.reviewedTargetHead) {
      throw new GitError(
        message +
          "; source branch changed during submodule sync, so rollback did not overwrite it; Owner worktree retained",
        stderr,
      );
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

export async function removeManagedWorktree(
  repoRoot: string,
  gitCommonDir: string,
  worktreePath: string,
  force: boolean,
  forceForInitializedSubmodules = false,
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
  let forceRemoval = force;
  if (forceForInitializedSubmodules) {
    const submoduleStatus = await runGit(
      ["-C", resolve(worktreePath), "submodule", "status", "--recursive"],
      repositoryRoot,
    );
    const hasInitializedSubmodule = submoduleStatus.stdout
      .split(/\r?\n/)
      .some((line) => line.length > 0 && line[0] !== "-");
    let ownerLinks: GitlinkState[] = [];
    if (inspection.currentHead) {
      const ownerPath = resolve(worktreePath);
      ownerLinks = await collectGitlinks(
        { gitDir: await gitDirForWorktree(ownerPath), worktreePath: ownerPath },
        inspection.currentHead,
      );
    }
    const hasActualSubmoduleCheckout = ownerLinks.some((link) => link.checkout);
    if (hasInitializedSubmodule) {
      const removalInspection = await inspectManagedWorktree(
        repoRoot,
        gitCommonDir,
        worktreePath,
        true,
      );
      if (!force && !removalInspection.clean) {
        throw new GitError(
          "Cannot remove a dirty managed worktree without force",
        );
      }
    }
    if (!force && !(await gitlinkCheckoutsAreClean(ownerLinks))) {
      throw new GitError(
        "Cannot remove a dirty managed worktree without force",
      );
    }
    if (inspection.currentHead) {
      await assertOwnerGitlinksDurablyAvailable(repositoryRoot, ownerLinks);
    }
    if (hasInitializedSubmodule || hasActualSubmoduleCheckout) {
      // Git requires force to remove an initialized-submodule worktree.
      forceRemoval = true;
    }
  }

  await runGit(
    [
      "-C",
      repositoryRoot,
      "worktree",
      "remove",
      ...(forceRemoval ? ["--force"] : []),
      worktreePath,
    ],
    repositoryRoot,
  );
}
