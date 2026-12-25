import { afterEach, expect, test } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EXEC_COMMAND_TOOL,
  executeExecCommand,
  resolveConfinedMemoryRoot,
} from "./execCommand";
import { MACOS_SANDBOX_AVAILABLE } from "./macosSandbox";

const commandSandboxUnavailable =
  process.platform !== "linux" && !MACOS_SANDBOX_AVAILABLE;

let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

test("exec_command serializes the optional workdir schema with strict disabled", () => {
  expect(EXEC_COMMAND_TOOL).toEqual({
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
  });
  expect(EXEC_COMMAND_TOOL.parameters.required).not.toContain("workdir");
});

test.skipIf(commandSandboxUnavailable)(
  "exec_command runs within its caller root and returns exit status",
  async () => {
    root = await mkdtemp(join(tmpdir(), "ownerflow-protocol-exec-"));
    const result = await executeExecCommand(
      JSON.stringify({ cmd: "printf 'ok'; exit 3" }),
      { cwd: root, roots: [{ path: root, access: "read-write" }] },
    );
    expect(result).toMatchObject({
      stdout: "ok",
      exitCode: 3,
      timedOut: false,
    });
  },
);

test.skipIf(commandSandboxUnavailable)(
  "exec_command rejects an out-of-sandbox workdir",
  async () => {
    root = await mkdtemp(join(tmpdir(), "ownerflow-protocol-exec-"));
    await expect(
      executeExecCommand(
        { cmd: "pwd", workdir: "/etc" },
        { cwd: root, roots: [{ path: root, access: "read-only" }] },
      ),
    ).rejects.toThrow("outside caller sandbox roots");
  },
);

test.skipIf(commandSandboxUnavailable)(
  "exec_command applies Coordinator aliases to workdir before sandbox checks",
  async () => {
    root = await mkdtemp(join(tmpdir(), "ownerflow-protocol-exec-"));
    const nested = join(root, "nested");
    await mkdir(nested);
    const result = await executeExecCommand(
      { cmd: "pwd", workdir: "owner://nested" },
      {
        cwd: root,
        roots: [{ path: root, access: "read-only" }],
        replaceAliases: (value) => value.replace("owner://", root + "/"),
      },
    );
    expect(result.stdout.trim()).toBe(nested);
  },
);

test.skipIf(commandSandboxUnavailable)(
  "exec_command caps output and terminates timed-out commands",
  async () => {
    root = await mkdtemp(join(tmpdir(), "ownerflow-protocol-exec-"));
    const bounded = await executeExecCommand(
      { cmd: "printf '%017000d' 0; printf '%017000d' 0 >&2" },
      { cwd: root, roots: [{ path: root, access: "read-write" }] },
    );
    expect(Buffer.byteLength(bounded.stdout)).toBe(16 * 1024);
    expect(Buffer.byteLength(bounded.stderr)).toBe(16 * 1024);
    expect(bounded.stdoutTruncated).toBe(true);
    expect(bounded.stderrTruncated).toBe(true);

    const timeout = await executeExecCommand(
      { cmd: "sleep 5" },
      {
        cwd: root,
        roots: [{ path: root, access: "read-write" }],
        timeoutMs: 40,
      },
    );
    expect(timeout.timedOut).toBe(true);
    expect(timeout.exitCode).not.toBe(0);
  },
);

test.skipIf(commandSandboxUnavailable)(
  "exec_command does not export Coordinator credentials into the shell",
  async () => {
    root = await mkdtemp(join(tmpdir(), "ownerflow-protocol-exec-"));
    const previousSecret = process.env.OWNERFLOW_TEST_SECRET;
    process.env.OWNERFLOW_TEST_SECRET = "coordinator-secret";
    try {
      await executeExecCommand(
        {
          cmd: "printf '%s' \"${OWNERFLOW_TEST_SECRET:-missing}\" > result.txt",
        },
        { cwd: root, roots: [{ path: root, access: "read-write" }] },
      );
    } finally {
      if (previousSecret === undefined)
        delete process.env.OWNERFLOW_TEST_SECRET;
      else process.env.OWNERFLOW_TEST_SECRET = previousSecret;
    }
    expect(await readFile(join(root, "result.txt"), "utf8")).toBe("missing");
  },
);

test.skipIf(commandSandboxUnavailable)(
  "rejects Project Memory symlinks to roots outside the canonical repository",
  async () => {
    root = await mkdtemp(join(tmpdir(), "ownerflow-protocol-memory-"));
    const repository = join(root, "repository");
    const outside = join(root, "outside");
    const memoryLink = join(repository, "FlowMemory");
    await mkdir(repository);
    await mkdir(outside);
    await symlink(outside, memoryLink);

    await expect(
      resolveConfinedMemoryRoot(repository, memoryLink),
    ).rejects.toThrow("escapes the canonical project repository root");
  },
);

test.skipIf(commandSandboxUnavailable)(
  "allows internal Project Memory and keeps Worker read-only roots read-only",
  async () => {
    root = await mkdtemp(join(tmpdir(), "ownerflow-protocol-memory-"));
    const repository = join(root, "repository");
    const memory = join(repository, "FlowMemory");
    await mkdir(memory, { recursive: true });
    await writeFile(join(memory, "note.md"), "memory-ok");
    const canonicalMemory = await resolveConfinedMemoryRoot(repository, memory);
    const readable = await executeExecCommand(
      { cmd: "cat FlowMemory/note.md" },
      { cwd: repository, roots: [{ path: repository, access: "read-only" }] },
    );
    expect(readable.stdout).toBe("memory-ok");

    const write = await executeExecCommand(
      { cmd: `printf 'blocked' > '${join(memory, "write.md")}'` },
      {
        cwd: repository,
        roots: [
          { path: repository, access: "read-only" },
          { path: canonicalMemory, access: "read-only" },
        ],
      },
    );
    expect(write.exitCode).not.toBe(0);
    await expect(readFile(join(memory, "write.md"), "utf8")).rejects.toThrow();

    const absoluteRead = await executeExecCommand(
      { cmd: `cat '${join(memory, "note.md")}'` },
      {
        cwd: repository,
        roots: [
          { path: repository, access: "read-only" },
          { path: canonicalMemory, access: "read-only" },
        ],
      },
    );
    expect(absoluteRead.stdout).toBe("memory-ok");
    const outsideRead = await executeExecCommand(
      { cmd: "cat /etc/passwd" },
      {
        cwd: repository,
        roots: [
          { path: repository, access: "read-only" },
          { path: canonicalMemory, access: "read-only" },
        ],
      },
    );
    expect(outsideRead.exitCode).not.toBe(0);
  },
);

test.runIf(MACOS_SANDBOX_AVAILABLE)(
  "macOS sandbox enforces both nested read-only and writable roots",
  async () => {
    root = await mkdtemp(join(tmpdir(), "ownerflow-protocol-exec-macos-"));
    const readOnlyChild = join(root, "readonly");
    const reverseParent = join(root, "reverse");
    const writableChild = join(reverseParent, "writable");
    await mkdir(readOnlyChild);
    await mkdir(writableChild, { recursive: true });

    const parentWritable = await executeExecCommand(
      {
        cmd: "printf 'parent-ok' > parent.txt; printf 'blocked' > readonly/blocked.txt",
      },
      {
        cwd: root,
        roots: [
          { path: root, access: "read-write" },
          { path: readOnlyChild, access: "read-only" },
        ],
      },
    );
    expect(parentWritable.exitCode).toBe(0);
    expect(await readFile(join(root, "parent.txt"), "utf8")).toBe("parent-ok");
    await expect(
      readFile(join(readOnlyChild, "blocked.txt"), "utf8"),
    ).rejects.toThrow();

    const childWritable = await executeExecCommand(
      {
        cmd: "printf 'blocked' > blocked.txt; printf 'child-ok' > writable/allowed.txt",
      },
      {
        cwd: reverseParent,
        roots: [
          { path: reverseParent, access: "read-only" },
          { path: writableChild, access: "read-write" },
        ],
      },
    );
    expect(childWritable.exitCode).toBe(0);
    await expect(
      readFile(join(reverseParent, "blocked.txt"), "utf8"),
    ).rejects.toThrow();
    expect(await readFile(join(writableChild, "allowed.txt"), "utf8")).toBe(
      "child-ok",
    );
  },
);

test.runIf(MACOS_SANDBOX_AVAILABLE)(
  "macOS timeout terminates command descendants",
  async () => {
    root = await mkdtemp(
      join(tmpdir(), "ownerflow-protocol-exec-macos-timeout-"),
    );
    const startedPath = join(root, "started");
    const orphanPath = join(root, "orphan-marker");
    const execution = executeExecCommand(
      {
        cmd: "(sleep 3; printf 'orphan' > orphan-marker) & printf 'ready' > started; sleep 30",
      },
      {
        cwd: root,
        roots: [{ path: root, access: "read-write" }],
        timeoutMs: 2_000,
      },
    );

    const readyDeadline = Date.now() + 1_500;
    while (Date.now() < readyDeadline) {
      try {
        if ((await readFile(startedPath, "utf8")) === "ready") break;
      } catch {
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
      }
    }
    expect(await readFile(startedPath, "utf8")).toBe("ready");

    const result = await execution;
    expect(result.timedOut).toBe(true);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_200));
    await expect(readFile(orphanPath, "utf8")).rejects.toThrow();
  },
);
