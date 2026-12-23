import { test, expect } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { editFile, shell, shellAvailable } from "./execution";
test("edits verify expected text and reject traversal", async () => {
  const root = await mkdtemp(join(tmpdir(), "edit-"));
  try {
    const args = { path: "code.ts", expected: "", replacement: "old" };
    editFile(root, args);
    expect(() => editFile(root, args)).toThrow();
    expect(() => editFile(root, { ...args, path: "../out" })).toThrow();
    expect(() => editFile(root, { ...args, expected: "stale" })).toThrow();
    editFile(root, { ...args, expected: "old", replacement: "new" });
    expect(await readFile(join(root, args.path), "utf8")).toBe("new");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test.runIf(shellAvailable)(
  "sandbox allows approved writes and denies read-only writes",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "shell-"));
    const signal = new AbortController().signal;
    try {
      expect(
        await shell(
          root,
          "printf hello > test.txt && cat test.txt",
          true,
          signal,
        ),
      ).toContain("hello");
      await expect(
        shell(root, "printf nope > test.txt", false, signal),
      ).rejects.toThrow();
      expect(await readFile(join(root, "test.txt"), "utf8")).toBe("hello");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
