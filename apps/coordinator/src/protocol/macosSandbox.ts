import { existsSync } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import type { CommandSandboxRoot } from "./execCommand";

export const MACOS_SANDBOX_EXECUTABLE = "/usr/bin/sandbox-exec";
export const MACOS_SANDBOX_AVAILABLE =
  process.platform === "darwin" && existsSync(MACOS_SANDBOX_EXECUTABLE);

const SYSTEM_READ_PATHS = [
  "/System",
  "/usr",
  "/bin",
  "/sbin",
  "/Library/Apple",
  "/private/var/db/timezone",
  "/private/var/db/SystemPolicyConfiguration",
  "/private/var/db/dyld",
  "/dev",
  "/var/empty",
] as const;

function isWithin(root: string, candidate: string): boolean {
  const fromRoot = relative(root, candidate);
  return (
    fromRoot === "" ||
    (fromRoot !== ".." &&
      !fromRoot.startsWith(".." + sep) &&
      !isAbsolute(fromRoot))
  );
}

function subpath(parameter: string): string {
  return `(subpath (param "${parameter}"))`;
}

function rootAncestors(path: string): string[] {
  const ancestors: string[] = [];
  let parent = dirname(path);
  while (parent !== path) {
    ancestors.push(parent);
    path = parent;
    parent = dirname(path);
  }
  return ancestors;
}

export function macOSSandboxArgs(
  roots: readonly CommandSandboxRoot[],
  command: string,
): string[] {
  const rootParameters = roots.map((_, index) => `ROOT_${index}`);
  const ancestorParameters = new Map<string, string>();
  for (const root of roots) {
    for (const ancestor of rootAncestors(root.path)) {
      if (!ancestorParameters.has(ancestor)) {
        ancestorParameters.set(ancestor, `PARENT_${ancestorParameters.size}`);
      }
    }
  }

  const profile = [
    "(version 1)",
    "(deny default)",
    '(import "system.sb")',
    "(deny network*)",
    "(allow mach-lookup sysctl-read process-info*)",
    "(allow process-fork process-exec sysctl-read)",
    `(allow file-read* ${SYSTEM_READ_PATHS.map((path) => `(subpath "${path}")`).join(" ")})`,
    `(allow file-map-executable ${["/System", "/usr", "/bin", "/sbin"].map((path) => `(subpath "${path}")`).join(" ")})`,
    ...(ancestorParameters.size > 0
      ? [
          `(allow file-read-metadata ${[...ancestorParameters.keys()]
            .map(
              (path) => `(literal (param "${ancestorParameters.get(path)}"))`,
            )
            .join(" ")})`,
        ]
      : []),
    ...roots.flatMap((_, index) => [
      `(allow file-read* ${subpath(rootParameters[index]!)})`,
      `(allow file-map-executable ${subpath(rootParameters[index]!)})`,
    ]),
    '(allow file-write* (literal "/dev/null"))',
    ...roots.flatMap((root, index) =>
      root.access === "read-write"
        ? [`(allow file-write* ${subpath(rootParameters[index]!)})`]
        : [],
    ),
    ...roots.flatMap((root, index) => {
      if (root.access !== "read-only") return [];
      const writableDescendants = roots.flatMap((candidate, candidateIndex) =>
        candidate.access === "read-write" &&
        isWithin(root.path, candidate.path) &&
        root.path !== candidate.path
          ? [`(require-not ${subpath(rootParameters[candidateIndex]!)})`]
          : [],
      );
      const condition = [
        subpath(rootParameters[index]!),
        ...writableDescendants,
      ];
      return [
        writableDescendants.length === 0
          ? `(deny file-write* ${condition[0]})`
          : `(deny file-write* (require-all ${condition.join(" ")}))`,
      ];
    }),
  ].join("\n");

  const args: string[] = [];
  roots.forEach((root, index) => {
    args.push("-D", `${rootParameters[index]}=${root.path}`);
  });
  for (const [path, parameter] of ancestorParameters) {
    args.push("-D", `${parameter}=${path}`);
  }
  args.push("-p", profile, "/bin/bash", "-lc", command);
  return args;
}
