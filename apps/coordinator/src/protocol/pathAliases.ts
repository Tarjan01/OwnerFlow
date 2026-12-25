import { isAbsolute, relative, resolve, sep } from "node:path";

export interface ProtocolPathAliases {
  ownerRoot: string;
  memoryRoot: string;
  artifactReferences: ReadonlyMap<string, string>;
  worktrees: ReadonlyMap<string, string>;
}

const TOKEN_END = String.raw`(?=\s|["'\x60|;&()<>]|$)`;

function isWithin(root: string, candidate: string): boolean {
  const path = relative(resolve(root), resolve(candidate));
  return (
    path === "" ||
    (path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path))
  );
}

function replaceRootReference(
  command: string,
  prefix: string,
  root: string,
): string {
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    escapedPrefix + "([^\\s\\\"'`|;&()<>]*)" + TOKEN_END,
    "g",
  );
  return command.replace(pattern, (_reference, suffix: string) => {
    const relativePath = suffix.replace(/^\/+/, "");
    const candidate = resolve(root, relativePath);
    if (!isWithin(root, candidate)) {
      throw new Error("Path alias escaped its caller root");
    }
    return candidate;
  });
}

export function replaceProtocolPathAliases(
  command: string,
  aliases: ProtocolPathAliases,
): string {
  let replaced = replaceRootReference(command, "owner://", aliases.ownerRoot);
  replaced = replaceRootReference(replaced, "memory://", aliases.memoryRoot);
  const artifactPattern = new RegExp(
    String.raw`artifact://([^\s"'\x60|;&()<>]*)${TOKEN_END}`,
    "g",
  );
  replaced = replaced.replace(artifactPattern, (reference) => {
    const target = aliases.artifactReferences.get(
      reference.slice("artifact://".length),
    );
    if (!target)
      throw new Error("Artifact path alias is not available to this caller");
    return target;
  });
  const worktreePattern = new RegExp(
    String.raw`(?<![\w])@([a-fA-F0-9]{8})/([^\s"'\x60|;&()<>]*)${TOKEN_END}`,
    "g",
  );
  return replaced.replace(
    worktreePattern,
    (_reference, id: string, suffix: string) => {
      const root = aliases.worktrees.get(id.toLowerCase());
      if (!root)
        throw new Error("Worktree path alias is not available to this caller");
      const target = resolve(root, suffix.replace(/^\/+/, ""));
      if (!isWithin(root, target))
        throw new Error("Worktree path alias escaped its caller root");
      return target;
    },
  );
}
