import { getOwnerFlowDataDir } from "../storage/persistence";

import { isAbsolute, relative, resolve, sep } from "node:path";

export function sameCanonicalRoot(left: string, right: string): boolean {
  return resolve(left) === resolve(right);
}

export function temporarySessionScratchPath(sessionId: string): string {
  return resolve(
    getOwnerFlowDataDir(),
    "temporary-sessions",
    sessionId,
    "scratch",
  );
}

function isPathWithin(root: string, candidate: string): boolean {
  if (!isAbsolute(candidate)) {
    return false;
  }
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  const relativePath = relative(resolvedRoot, resolvedCandidate);
  return (
    relativePath === "" ||
    (!relativePath.startsWith(".." + sep) &&
      relativePath !== ".." &&
      !isAbsolute(relativePath))
  );
}

export function assertTemporarySessionScratchPath(scratchPath: string): void {
  if (!isPathWithin(getOwnerFlowDataDir(), scratchPath)) {
    throw new Error("Temporary session scratch path escaped OwnerFlow data");
  }
}

export function slugify(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return slug || "owner";
}

export function projectNameKey(value: string): string {
  return value.trim().toLowerCase();
}
