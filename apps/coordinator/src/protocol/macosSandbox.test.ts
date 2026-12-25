import { expect, test } from "vitest";
import { MACOS_SANDBOX_EXECUTABLE, macOSSandboxArgs } from "./macosSandbox";

function profileFor(
  roots: Array<{ path: string; access: "read-only" | "read-write" }>,
) {
  const args = macOSSandboxArgs(roots, "printf ok");
  return {
    args,
    profile: args[args.indexOf("-p") + 1]!,
  };
}

test("macOS sandbox profile uses parameter values for caller paths", () => {
  const path = '/tmp/caller ) (allow file-read* (subpath "/Users")';
  const { args, profile } = profileFor([{ path, access: "read-only" }]);

  expect(MACOS_SANDBOX_EXECUTABLE).toBe("/usr/bin/sandbox-exec");
  expect(args).toContain(`ROOT_0=${path}`);
  expect(profile).not.toContain(path);
  expect(profile).toContain('(subpath (param "ROOT_0"))');
  expect(profile).toContain("(deny default)");
  expect(profile).toContain("(deny network*)");
  expect(profile).not.toMatch(/\(allow network/);
  expect(profile).not.toContain('(subpath "/Users")');
  expect(profile).not.toContain('(subpath "/private/etc")');
  expect(args.slice(-3)).toEqual(["/bin/bash", "-lc", "printf ok"]);
});

test("macOS sandbox denies a read-only child under a writable root", () => {
  const { profile } = profileFor([
    { path: "/caller/worktree", access: "read-write" },
    { path: "/caller/worktree/readonly", access: "read-only" },
  ]);

  expect(profile).toContain('(allow file-write* (subpath (param "ROOT_0")))');
  expect(profile).toContain('(deny file-write* (subpath (param "ROOT_1")))');
});

test("macOS sandbox allows a writable child under a read-only root only", () => {
  const { profile } = profileFor([
    { path: "/caller/worktree", access: "read-only" },
    { path: "/caller/worktree/writable", access: "read-write" },
  ]);

  expect(profile).toContain('(allow file-write* (subpath (param "ROOT_1")))');
  expect(profile).toContain(
    '(deny file-write* (require-all (subpath (param "ROOT_0")) (require-not (subpath (param "ROOT_1")))))',
  );
});

test("macOS sandbox keeps caller root ancestor metadata exact", () => {
  const path = "/Users/alice/worktree";
  const { args, profile } = profileFor([{ path, access: "read-only" }]);

  expect(args).toContain("PARENT_0=/Users/alice");
  expect(args).toContain("PARENT_1=/Users");
  expect(args).toContain("PARENT_2=/");
  expect(profile).toContain(
    '(allow file-read-metadata (literal (param "PARENT_0")) (literal (param "PARENT_1")) (literal (param "PARENT_2")))',
  );
  expect(profile).not.toContain('(subpath "/Users")');
});
