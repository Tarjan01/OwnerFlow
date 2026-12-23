import { spawn } from "node:child_process";
import {
  existsSync,
  realpathSync,
  lstatSync,
  writeFileSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join, dirname, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import type { JsonRecord } from "../support/json";

export const shellAvailable =
  process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");

export function editFile(cwd: string, args: JsonRecord) {
  const { path, expected, replacement } = args;
  if (
    typeof path !== "string" ||
    !path ||
    isAbsolute(path) ||
    path.split("/").some((part) => !part || part.startsWith(".")) ||
    typeof expected !== "string" ||
    typeof replacement !== "string"
  )
    throw new Error("Invalid edit");
  const target = join(realpathSync(cwd), path);
  if (realpathSync(dirname(target)) !== dirname(target))
    throw new Error("Invalid parent");
  if (!expected) {
    writeFileSync(target, replacement, { flag: "wx", mode: 0o600 });
    return "Created " + path;
  }
  const stat = lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2000000)
    throw new Error("Expected a small regular file");
  const raw = readFileSync(target);
  const before = raw.toString();
  const index = before.indexOf(expected);
  if (
    !Buffer.from(before).equals(raw) ||
    before.includes("\0") ||
    index < 0 ||
    before.indexOf(expected, index + 1) >= 0
  )
    throw new Error("Expected text must match exactly once");
  const temp = target + "." + randomUUID();
  writeFileSync(
    temp,
    before.slice(0, index) +
      replacement +
      before.slice(index + expected.length),
    { flag: "wx", mode: stat.mode & 0o777 },
  );
  try {
    if (lstatSync(target).ino !== stat.ino || !readFileSync(target).equals(raw))
      throw new Error("File changed during edit");
    renameSync(temp, target);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
  return "Updated " + path;
}

export async function shell(
  cwd: string,
  command: string,
  writable: boolean,
  signal: AbortSignal,
) {
  if (!shellAvailable || !command.trim())
    throw new Error("Sandboxed shell unavailable");
  signal.throwIfAborted();
  const root = realpathSync(cwd);
  if (root === "/") throw new Error("Invalid workspace");
  const profile = [
    "(version 1)",
    "(deny default)",
    '(import "system.sb")',
    "(allow mach-lookup sysctl-read process-info* file-read-metadata)",
    '(allow file-read* (subpath "/private/etc") (subpath "/Library/Apple") (subpath "/private/var/db/timezone") (subpath "/private/var/db/SystemPolicyConfiguration"))',
    "(allow process-fork process-exec file-map-executable sysctl-read file-read-metadata)",
    '(allow file-read* (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/opt/homebrew") (subpath "/dev") (subpath "/private/var/db/dyld") (subpath (param "ROOT")))',
    '(allow file-write* (literal "/dev/null"))',
    writable ? '(allow file-write* (subpath (param "ROOT")))' : "",
    '(deny file-read* file-write* (regex #"/[.](git|ownerflow|codex|ssh|env)([./]|$)"))',
  ].join("\n");
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      "/usr/bin/sandbox-exec",
      ["-D", "ROOT=" + root, "-p", profile, "/bin/sh", "-c", command],
      {
        cwd: root,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: "/usr/bin:/bin:/opt/homebrew/bin",
          LANG: "en_US.UTF-8",
          HOME: "/var/empty",
        },
      },
    );
    let output = "";
    let reason = "";
    function stop() {
      if (child.pid)
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
    }
    function abort() {
      reason = "Interrupted";
      stop();
    }
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => {
      reason = "Timeout";
      stop();
    }, 30000);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (text: string) => {
        output = (output + text).slice(0, 16001);
        if (output.length > 16000) {
          reason = "Output limit";
          stop();
        }
      });
    }
    child.once("error", reject);
    child.once("close", (code, termination) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      stop();
      const message =
        (reason || "Exit " + (code ?? termination)) + "\n" + output;
      if (reason || code !== 0) reject(new Error(message));
      else resolve(message);
    });
  });
}
