import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { ProjectMemoryOperations } from "./store";

const roots: Array<string> = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ownerflow-memory-mcp-"));
  roots.push(root);
  await mkdir(join(root, "FlowMemory", "nested"), { recursive: true });
  await writeFile(join(root, "AGENTS.md"), "# Guidance\n");
  await writeFile(
    join(root, "FlowMemory", "nested", "note.md"),
    "# Note\nold\n",
  );
  return root;
}

test("lists and reads source Project Memory, including read-only AGENTS.md", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(root, async () => {});

  await expect(operations.list()).resolves.toMatchObject({
    status: "succeeded",
    documents: [
      { path: "AGENTS.md", available: true },
      { path: "FlowMemory/nested/note.md", available: true },
    ],
  });
  await expect(operations.read("AGENTS.md")).resolves.toMatchObject({
    status: "succeeded",
    markdown: "# Guidance\n",
  });
  await expect(
    operations.read("FlowMemory/nested/note.md"),
  ).resolves.toMatchObject({
    status: "succeeded",
    markdown: "# Note\nold\n",
  });
});

test("creates without overwriting and updates only with exact expected text", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(root, async () => {});

  await expect(
    operations.create("FlowMemory/new.md", "# New\n"),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "create",
  });
  await expect(
    operations.create("FlowMemory/new.md", "changed\n"),
  ).resolves.toMatchObject({
    status: "conflict",
  });
  await expect(
    operations.update("FlowMemory/new.md", "wrong\n", "replacement\n"),
  ).resolves.toMatchObject({ status: "conflict", currentMarkdown: "# New\n" });
  await expect(
    operations.update("FlowMemory/new.md", "# New\n", "replacement\n"),
  ).resolves.toMatchObject({ status: "succeeded" });
  await expect(
    readFile(join(root, "FlowMemory", "new.md"), "utf8"),
  ).resolves.toBe("replacement\n");
});

test("delete waits for approval and rechecks stale content", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(root, async () => {});

  await expect(
    operations.prepareDelete("FlowMemory/nested/note.md", "# Note\nold\n"),
  ).resolves.toMatchObject({ status: "awaiting_approval" });
  await writeFile(join(root, "FlowMemory", "nested", "note.md"), "changed\n");
  await expect(
    operations.delete("FlowMemory/nested/note.md", "# Note\nold\n"),
  ).resolves.toMatchObject({
    status: "conflict",
    currentMarkdown: "changed\n",
  });
  await expect(
    readFile(join(root, "FlowMemory", "nested", "note.md"), "utf8"),
  ).resolves.toBe("changed\n");
  await writeFile(
    join(root, "FlowMemory", "nested", "note.md"),
    "# Note\nold\n",
  );
  await expect(
    operations.delete("FlowMemory/nested/note.md", "# Note\nold\n"),
  ).resolves.toMatchObject({ status: "succeeded" });
});

test("rejects unsafe paths and symlink escapes", async () => {
  const root = await createRoot();
  const outside = await mkdtemp(join(tmpdir(), "ownerflow-memory-outside-"));
  roots.push(outside);
  await writeFile(join(outside, "secret.md"), "secret\n");
  await symlink(outside, join(root, "FlowMemory", "escape"));
  await mkdir(join(root, "FlowMemory", "directory.md"));
  const operations = new ProjectMemoryOperations(root, async () => {});

  for (const path of [
    "AGENTS.md",
    "/tmp/notes.md",
    "FlowMemory/../notes.md",
    "FlowMemory\\notes.md",
    "FlowMemory/.git/notes.md",
    "FlowMemory/note.txt",
    "FlowMemory/escape/secret.md",
  ]) {
    await expect(operations.create(path, "body\n")).resolves.toMatchObject({
      status: "failed",
    });
  }
  await expect(operations.read("FlowMemory/missing.md")).resolves.toMatchObject(
    { status: "failed" },
  );
  await expect(
    operations.update("FlowMemory/missing.md", "", "body\n"),
  ).resolves.toMatchObject({ status: "failed" });
  await expect(
    operations.update("AGENTS.md", "# Guidance\n", "changed\n"),
  ).resolves.toMatchObject({ status: "failed" });
  await expect(
    operations.read("FlowMemory/directory.md"),
  ).resolves.toMatchObject({ status: "failed" });
});

test("serializes writes and reports refresh failures without hiding the durable file", async () => {
  const root = await createRoot();
  const refreshes: Array<string> = [];
  const operations = new ProjectMemoryOperations(root, async () => {
    refreshes.push("refresh");
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  const results = await Promise.all([
    operations.create("FlowMemory/first.md", "first\n"),
    operations.create("FlowMemory/second.md", "second\n"),
  ]);
  expect(results.every((result) => result.status === "succeeded")).toBe(true);
  expect(refreshes).toHaveLength(2);

  const failedRefresh = new ProjectMemoryOperations(root, async () => {
    throw new Error("refresh unavailable");
  });
  await expect(
    failedRefresh.create("FlowMemory/third.md", "third\n"),
  ).resolves.toMatchObject({
    status: "failed",
    message: expect.stringContaining("written"),
  });
  await expect(
    readFile(join(root, "FlowMemory", "third.md"), "utf8"),
  ).resolves.toBe("third\n");
});

test("reports an atomic replace failure without changing the original document", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(
    root,
    async () => {},
    async () => {
      throw Object.assign(new Error("rename unavailable"), { code: "EIO" });
    },
  );

  await expect(
    operations.update(
      "FlowMemory/nested/note.md",
      "# Note\nold\n",
      "replacement\n",
    ),
  ).resolves.toMatchObject({
    status: "failed",
    message: "rename unavailable",
  });

  await expect(
    readFile(join(root, "FlowMemory", "nested", "note.md"), "utf8"),
  ).resolves.toBe("# Note\nold\n");
  await expect(readdir(join(root, "FlowMemory", "nested"))).resolves.toEqual([
    "note.md",
  ]);
});
