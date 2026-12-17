import type { Agent, Project } from "./domain";

interface DisplayPathContext {
  repositoryPath?: string;
  worktreePath?: string;
  worktreeId?: string;
  homeDirectory?: string;
}

interface ParsedAbsolutePath {
  root: string;
  windows: boolean;
  segments: string[];
}

function parseAbsolutePath(value: string): ParsedAbsolutePath | null {
  const windowsRoot = value.match(/^([a-z]):[\\/]/i);
  const windows = windowsRoot !== null;
  if (!windows && (!value.startsWith("/") || value.startsWith("//"))) {
    return null;
  }

  const root = windows ? windowsRoot![1]!.toLowerCase() + ":/" : "/";
  const source = windows
    ? value.slice(windowsRoot![0].length).replaceAll("\\", "/")
    : value.slice(1);
  const segments: string[] = [];
  for (const segment of source.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return { root, windows, segments };
}

function relativeWithinRoot(path: string, root: string): string | null {
  const parsedPath = parseAbsolutePath(path);
  const parsedRoot = parseAbsolutePath(root);
  if (
    !parsedPath ||
    !parsedRoot ||
    parsedPath.windows !== parsedRoot.windows ||
    parsedPath.root !== parsedRoot.root ||
    parsedPath.segments.length < parsedRoot.segments.length
  ) {
    return null;
  }

  const pathSegments = parsedPath.windows
    ? parsedPath.segments.map((segment) => segment.toLowerCase())
    : parsedPath.segments;
  const rootSegments = parsedRoot.windows
    ? parsedRoot.segments.map((segment) => segment.toLowerCase())
    : parsedRoot.segments;
  if (
    !rootSegments.every((segment, index) => pathSegments[index] === segment)
  ) {
    return null;
  }

  return parsedPath.segments.slice(parsedRoot.segments.length).join("/");
}

export function formatDisplayPath(
  path: string | undefined,
  context: DisplayPathContext,
): string {
  if (path === undefined || path === "") return path ?? "";
  if (context.repositoryPath !== undefined) {
    const relative = relativeWithinRoot(path, context.repositoryPath);
    if (relative !== null) return relative || "./";
  }
  if (context.worktreePath !== undefined) {
    const relative = relativeWithinRoot(path, context.worktreePath);
    if (relative !== null) {
      const pathId = context.worktreePath
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .at(-1)
        ?.replace(/^owner-/, "");
      return "@" + (context.worktreeId ?? pathId ?? "") + "/" + relative;
    }
  }
  if (context.homeDirectory !== undefined) {
    const relative = relativeWithinRoot(path, context.homeDirectory);
    if (relative !== null) return relative ? "~/" + relative : "~";
  }
  return path;
}

export function ownerWorktreePath(
  project: Project | undefined,
  agent: Agent | undefined,
): string | undefined {
  if (
    !project ||
    !agent ||
    project.origin !== "live" ||
    agent.origin !== "live"
  ) {
    return undefined;
  }
  const owner =
    agent.kind === "owner"
      ? agent
      : project.agents.find(
          (candidate) =>
            candidate.kind === "owner" &&
            candidate.origin === "live" &&
            candidate.id === agent.parentOwnerId,
        );
  return owner?.worktreePath;
}

export function ownerWorktreeDisplayId(
  project: Project | undefined,
  agent: Agent | undefined,
): string | undefined {
  if (
    !project ||
    !agent ||
    project.origin !== "live" ||
    agent.origin !== "live"
  ) {
    return undefined;
  }
  const owner =
    agent.kind === "owner"
      ? agent
      : project.agents.find(
          (candidate) =>
            candidate.kind === "owner" &&
            candidate.origin === "live" &&
            candidate.id === agent.parentOwnerId,
        );
  if (
    !owner?.worktreePath ||
    owner.worktreeOrigin === "source" ||
    relativeWithinRoot(owner.worktreePath, project.repoPath) === ""
  ) {
    return undefined;
  }
  return owner.id.startsWith("owner-") ? owner.id.slice(6) : owner.id;
}

export type FormatPath = (path: string) => string;
