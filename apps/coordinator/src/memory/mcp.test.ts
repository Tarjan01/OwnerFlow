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
    startLine: 1,
    lineCount: 1,
    totalLines: 1,
    truncated: false,
  });
  await expect(
    operations.read("FlowMemory/nested/note.md"),
  ).resolves.toMatchObject({
    status: "succeeded",
    markdown: "# Note\nold\n",
  });
});

test("bounds default reads and returns metadata for progressive line ranges", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(root, async () => {});
  const markdown =
    Array.from({ length: 205 }, (_, index) => "行 " + (index + 1)).join("\n") +
    "\n";
  await writeFile(join(root, "FlowMemory", "long.md"), markdown);

  const preview = await operations.read("FlowMemory/long.md");
  expect(preview).toMatchObject({
    status: "succeeded",
    markdown:
      Array.from({ length: 100 }, (_, index) => "行 " + (index + 1)).join(
        "\n",
      ) + "\n",
    startLine: 1,
    lineCount: 100,
    totalLines: 205,
    totalBytes: Buffer.byteLength(markdown, "utf8"),
    nextStartLine: 101,
    truncated: true,
  });
  expect(preview.markdown).not.toBe(markdown);

  await expect(
    operations.read("FlowMemory/long.md", { startLine: 101, lineCount: 100 }),
  ).resolves.toMatchObject({
    markdown:
      Array.from({ length: 100 }, (_, index) => "行 " + (index + 101)).join(
        "\n",
      ) + "\n",
    startLine: 101,
    lineCount: 100,
    totalLines: 205,
    totalBytes: Buffer.byteLength(markdown, "utf8"),
    nextStartLine: 201,
    truncated: true,
  });
  await expect(
    operations.read("FlowMemory/long.md", { startLine: 201, lineCount: 100 }),
  ).resolves.toMatchObject({
    markdown: "行 201\n行 202\n行 203\n行 204\n行 205\n",
    startLine: 201,
    lineCount: 5,
    totalLines: 205,
    truncated: true,
  });

  await expect(
    operations.read("FlowMemory/long.md", { full: true }),
  ).resolves.toMatchObject({
    markdown,
    startLine: 1,
    lineCount: 205,
    totalLines: 205,
    totalBytes: Buffer.byteLength(markdown, "utf8"),
    truncated: false,
  });
});

test("validates line ranges and keeps memory updates exact-content guarded", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(root, async () => {});
  const markdown =
    Array.from({ length: 101 }, (_, index) => "line " + (index + 1)).join(
      "\n",
    ) + "\n";
  const path = "FlowMemory/long.md";
  await writeFile(join(root, path), markdown);

  for (const options of [
    { full: true, startLine: 1, lineCount: 1 },
    { startLine: 1 },
    { lineCount: 1 },
    { startLine: 0, lineCount: 1 },
    { startLine: 1, lineCount: 101 },
    { startLine: 102, lineCount: 1 },
    { full: "yes" },
  ]) {
    await expect(operations.read(path, options)).resolves.toMatchObject({
      status: "failed",
      operation: "read",
    });
  }

  const preview = await operations.read(path);
  await expect(
    operations.update(path, preview.markdown, "# Replacement\n"),
  ).resolves.toMatchObject({ status: "conflict", currentMarkdown: markdown });
  await expect(
    operations.update(path, markdown, "# Replacement\n"),
  ).resolves.toMatchObject({ status: "succeeded" });
});

test("modifies marker ranges and deletes bounded line ranges", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(root, async () => {});
  const path = "FlowMemory/nested/note.md";
  await writeFile(
    join(root, path),
    "top\nleft START selected\nmiddle\nend SUFFIX right\nbottom\n",
  );

  await expect(
    operations.modifyDocument(
      path,
      2,
      "START",
      4,
      "SUFFIX",
      "changed\ninserted",
    ),
  ).resolves.toMatchObject({ status: "succeeded", operation: "update" });
  await expect(readFile(join(root, path), "utf8")).resolves.toBe(
    "top\nleft changed\ninserted right\nbottom\n",
  );

  await expect(
    operations.deleteDocumentLines(path, 3, 20),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "delete",
    startLine: 3,
    deletedLineCount: 2,
  });
  await expect(readFile(join(root, path), "utf8")).resolves.toBe(
    "top\nleft changed\n",
  );
  await expect(
    operations.deleteDocumentLines(path, 9, 1),
  ).resolves.toMatchObject({
    status: "failed",
  });
});

test("deletes Project Memory files by a ten-character prefix and rechecks it", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(root, async () => {});
  const path = "FlowMemory/delete.md";
  await writeFile(join(root, path), "first ten and rest\n");

  await expect(
    operations.prepareDeleteByPrefix(path, "short"),
  ).resolves.toMatchObject({
    status: "failed",
  });
  await expect(
    operations.prepareDeleteByPrefix(path, "first ten "),
  ).resolves.toMatchObject({ status: "awaiting_approval" });
  await writeFile(join(root, path), "first ten changed after approval\n");
  await expect(
    operations.deleteByPrefix(path, "first ten "),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "delete",
  });
  await expect(readFile(join(root, path), "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test.skipIf(process.platform === "win32")(
  "runs native grep, sed, in-place sed, and pipelines on Project Memory",
  async () => {
    const root = await createRoot();
    const operations = new ProjectMemoryOperations(root, async () => {});
    const path = "FlowMemory/native.md";
    await writeFile(join(root, path), "one needle\ntwo needle\nother\n");

    await expect(
      operations.executeNativeDocument({
        mode: "grep",
        path,
        pattern: "needle",
      }),
    ).resolves.toMatchObject({
      status: "succeeded",
      output: "one needle\ntwo needle\n",
    });
    await expect(
      operations.executeNativeDocument({
        mode: "pipeline",
        path,
        stages: [
          { tool: "sed", script: "s/needle/mark/g" },
          { tool: "grep", pattern: "mark" },
        ],
      }),
    ).resolves.toMatchObject({
      status: "succeeded",
      output: "one mark\ntwo mark\n",
    });
    await expect(
      operations.executeNativeDocument({
        mode: "sed",
        path,
        script: "s/needle/changed/g",
        inPlace: true,
      }),
    ).resolves.toMatchObject({ status: "succeeded" });
    await expect(readFile(join(root, path), "utf8")).resolves.toBe(
      "one changed\ntwo changed\nother\n",
    );
  },
);

test("replaces exactly one Memory line and preserves its original terminator", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(root, async () => {});
  const path = "FlowMemory/lines.md";
  await writeFile(join(root, path), "first\r\n\r\nlast");

  await expect(operations.replaceLine(path, 2, "", "middle")).resolves.toEqual({
    status: "succeeded",
    operation: "replace_line",
    path,
    lineNumber: 2,
  });
  await expect(readFile(join(root, path), "utf8")).resolves.toBe(
    "first\r\nmiddle\r\nlast",
  );

  await expect(
    operations.replaceLine(path, 1, "first", ""),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "replace_line",
    lineNumber: 1,
  });
  await expect(readFile(join(root, path), "utf8")).resolves.toBe(
    "\r\nmiddle\r\nlast",
  );

  await expect(
    operations.replaceLine(path, 3, "stale", "changed"),
  ).resolves.toMatchObject({
    status: "conflict",
    operation: "replace_line",
    path,
    lineNumber: 3,
    currentLine: "last",
  });
  await expect(
    operations.replaceLine(path, 4, "", "out of range"),
  ).resolves.toMatchObject({ status: "failed", operation: "replace_line" });
  await expect(
    operations.replaceLine(path, 1, "", "two\nlines"),
  ).resolves.toMatchObject({ status: "failed", operation: "replace_line" });
  await expect(readFile(join(root, path), "utf8")).resolves.toBe(
    "\r\nmiddle\r\nlast",
  );

  await writeFile(join(root, path), "only line\n");
  await expect(
    operations.replaceLine(path, 2, "", "virtual line"),
  ).resolves.toMatchObject({ status: "failed", operation: "replace_line" });
});

test("serializes Memory line replacements against the expected current line", async () => {
  const root = await createRoot();
  const operations = new ProjectMemoryOperations(root, async () => {});
  const path = "FlowMemory/lines.md";
  await writeFile(join(root, path), "before\n");

  const results = await Promise.all([
    operations.replaceLine(path, 1, "before", "first"),
    operations.replaceLine(path, 1, "before", "second"),
  ]);

  expect(results.map((result) => result.status).sort()).toEqual([
    "conflict",
    "succeeded",
  ]);
  const replacement = await readFile(join(root, path), "utf8");
  expect(["first\n", "second\n"]).toContain(replacement);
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
