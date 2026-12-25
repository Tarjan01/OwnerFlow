import { realpath } from "node:fs/promises";
import { spawn } from "node:child_process";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  MACOS_SANDBOX_AVAILABLE,
  MACOS_SANDBOX_EXECUTABLE,
  macOSSandboxArgs,
} from "./macosSandbox";

export const EXEC_COMMAND_TOOL = {
  type: "function",
  name: "exec_command",
  description: "Run a shell command inside the caller's workspace sandbox.",
  strict: false,
  parameters: {
    type: "object",
    properties: {
      cmd: { type: "string", description: "Shell command to execute." },
      workdir: {
        type: "string",
        description: "Working directory inside the caller's sandbox roots.",
      },
    },
    required: ["cmd"],
    additionalProperties: false,
  },
} as const;

const MAX_OUTPUT_BYTES = 16 * 1024;
const COMMAND_TIMEOUT_MS = 30_000;
const SAFE_COMMAND_PATH =
  "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

export interface CommandSandboxRoot {
  path: string;
  access: "read-only" | "read-write";
}

export interface ExecCommandContext {
  cwd: string;
  roots: readonly CommandSandboxRoot[];
  replaceAliases?: (command: string) => string;
  /** Coordinator-internal test seam; production calls use the fixed 30 second limit. */
  timeoutMs?: number;
}

export interface ExecCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

export class ExecCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExecCommandError";
  }
}

function isWithin(root: string, candidate: string): boolean {
  const fromRoot = relative(root, candidate);
  return (
    fromRoot === "" ||
    (fromRoot !== ".." &&
      !fromRoot.startsWith(".." + sep) &&
      !isAbsolute(fromRoot))
  );
}

export async function resolveConfinedMemoryRoot(
  canonicalProjectRoot: string,
  memoryRootPath: string,
): Promise<string> {
  const [canonicalRoot, canonicalMemoryRoot] = await Promise.all([
    realpath(canonicalProjectRoot),
    realpath(memoryRootPath),
  ]);
  if (!isWithin(canonicalRoot, canonicalMemoryRoot)) {
    throw new ExecCommandError(
      "Project Memory root escapes the canonical project repository root",
    );
  }
  return canonicalMemoryRoot;
}

async function resolvedSandbox(input: ExecCommandContext, workdir?: string) {
  if (input.roots.length === 0) {
    throw new ExecCommandError("Command sandbox has no permitted roots");
  }
  const roots = await Promise.all(
    input.roots.map(async (root) => ({
      path: await realpath(resolve(root.path)),
      access: root.access,
    })),
  );
  const cwd = await realpath(resolve(input.cwd, workdir ?? input.cwd));
  if (!roots.some((root) => isWithin(root.path, cwd))) {
    throw new ExecCommandError(
      "Command workdir is outside caller sandbox roots",
    );
  }
  const merged = new Map<string, CommandSandboxRoot["access"]>();
  for (const root of roots) {
    merged.set(
      root.path,
      merged.get(root.path) === "read-write" || root.access === "read-write"
        ? "read-write"
        : "read-only",
    );
  }
  return {
    roots: [...merged].map(([path, access]) => ({ path, access })),
    cwd,
  };
}

function boundedAppend(
  current: Buffer[],
  byteCount: number,
  chunk: Buffer,
): { byteCount: number; truncated: boolean } {
  const remaining = Math.max(0, MAX_OUTPUT_BYTES - byteCount);
  if (remaining === 0) return { byteCount, truncated: chunk.length > 0 };
  const piece = chunk.subarray(0, remaining);
  current.push(piece);
  return {
    byteCount: byteCount + piece.length,
    truncated: piece.length !== chunk.length,
  };
}

function sandboxArgs(
  roots: readonly CommandSandboxRoot[],
  cwd: string,
  command: string,
): string[] {
  const args = [
    "--die-with-parent",
    "--new-session",
    "--unshare-pid",
    "--unshare-uts",
    "--unshare-ipc",
    "--ro-bind",
    "/usr",
    "/usr",
    "--symlink",
    "usr/bin",
    "/bin",
    "--symlink",
    "usr/sbin",
    "/sbin",
    "--symlink",
    "usr/lib",
    "/lib",
    "--symlink",
    "usr/lib64",
    "/lib64",
  ];
  if (
    roots.some((root) => root.path === "/lib" || isWithin(root.path, "/lib"))
  ) {
    // Caller roots never include platform libraries; keep the condition explicit.
    throw new ExecCommandError("Command root overlaps platform runtime paths");
  }
  args.push(
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--dir",
    "/home",
  );
  const sortedRoots = [...roots].sort((left, right) => {
    const depth = (value: string) => value.split(sep).length;
    return depth(left.path) - depth(right.path);
  });
  for (const root of sortedRoots) {
    args.push(
      root.access === "read-write" ? "--bind" : "--ro-bind",
      root.path,
      root.path,
    );
  }
  args.push(
    "--clearenv",
    "--setenv",
    "PATH",
    SAFE_COMMAND_PATH,
    "--setenv",
    "HOME",
    "/tmp",
    "--setenv",
    "LANG",
    "C.UTF-8",
    "--chdir",
    cwd,
    "--",
    "/bin/bash",
    "-lc",
    command,
  );
  return args;
}

export async function executeExecCommand(
  argumentsValue: unknown,
  context: ExecCommandContext,
): Promise<ExecCommandResult> {
  if (process.platform !== "linux" && process.platform !== "darwin") {
    throw new ExecCommandError(
      `exec_command is not implemented on ${process.platform}`,
    );
  }
  if (process.platform === "darwin" && !MACOS_SANDBOX_AVAILABLE) {
    throw new ExecCommandError(
      "macOS command sandbox is unavailable (sandbox-exec is required)",
    );
  }
  let parsedArguments = argumentsValue;
  if (typeof parsedArguments === "string") {
    try {
      parsedArguments = JSON.parse(parsedArguments) as unknown;
    } catch {
      throw new ExecCommandError("exec_command arguments are not valid JSON");
    }
  }
  if (
    typeof parsedArguments !== "object" ||
    parsedArguments === null ||
    Array.isArray(parsedArguments)
  ) {
    throw new ExecCommandError("exec_command arguments must be an object");
  }
  const args = parsedArguments as Record<string, unknown>;
  if (
    Object.keys(args).some((key) => key !== "cmd" && key !== "workdir") ||
    typeof args.cmd !== "string" ||
    !args.cmd.trim() ||
    (args.workdir !== undefined && typeof args.workdir !== "string")
  ) {
    throw new ExecCommandError(
      "exec_command requires cmd and accepts only an optional workdir",
    );
  }
  const workdir =
    typeof args.workdir === "string"
      ? (context.replaceAliases?.(args.workdir) ?? args.workdir)
      : undefined;
  const sandbox = await resolvedSandbox(context, workdir);
  const command = context.replaceAliases?.(args.cmd) ?? args.cmd;
  const isMacOS = process.platform === "darwin";
  const executable = isMacOS ? MACOS_SANDBOX_EXECUTABLE : "bwrap";
  const executableArgs = isMacOS
    ? macOSSandboxArgs(sandbox.roots, command)
    : sandboxArgs(sandbox.roots, sandbox.cwd, command);
  return new Promise<ExecCommandResult>((resolvePromise, reject) => {
    const child = spawn(executable, executableArgs, {
      ...(isMacOS ? { cwd: sandbox.cwd, detached: true } : {}),
      env: isMacOS
        ? {
            PATH: SAFE_COMMAND_PATH,
            HOME: "/var/empty",
            LANG: "en_US.UTF-8",
          }
        : { PATH: SAFE_COMMAND_PATH },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (isMacOS && child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      } else {
        child.kill("SIGKILL");
      }
    }, context.timeoutMs ?? COMMAND_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      const result = boundedAppend(stdout, stdoutBytes, chunk);
      stdoutBytes = result.byteCount;
      stdoutTruncated ||= result.truncated;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const result = boundedAppend(stderr, stderrBytes, chunk);
      stderrBytes = result.byteCount;
      stderrTruncated ||= result.truncated;
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(
        new ExecCommandError(
          error.message.includes("ENOENT")
            ? isMacOS
              ? "macOS command sandbox is unavailable (sandbox-exec is required)"
              : "Linux command sandbox is unavailable (bwrap is required)"
            : isMacOS
              ? "macOS command sandbox could not start"
              : "Linux command sandbox could not start",
        ),
      );
    });
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      resolvePromise({
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        exitCode,
        timedOut,
        stdoutTruncated,
        stderrTruncated,
      });
    });
  });
}

export function execCommandOutput(result: ExecCommandResult): string {
  return JSON.stringify(result);
}
