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
import { afterEach, beforeEach, expect, test } from "vitest";
import { OwnerFileStore } from "./ownerFiles";
import { TemporaryDocumentStore } from "./temporaryDocuments";

let dataRoot: string;
let outsideRoot: string;
let documents: TemporaryDocumentStore;
let files: OwnerFileStore;

beforeEach(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-owner-files-"));
  outsideRoot = await mkdtemp(join(tmpdir(), "ownerflow-owner-files-outside-"));
  documents = new TemporaryDocumentStore(dataRoot);
  files = new OwnerFileStore(documents);
});

afterEach(async () => {
  await Promise.all([
    rm(dataRoot, { recursive: true, force: true }),
    rm(outsideRoot, { recursive: true, force: true }),
  ]);
});

test("reads owner:// ranges and writes complete files with parent creation", async () => {
  const directory = await documents.prepareOwnerDirectory(
    "project-a",
    "owner-a",
  );
  await mkdir(join(directory, "notes"), { recursive: true });
  await writeFile(join(directory, "notes", "read.md"), "one\ntwo\nthree\n");

  await expect(
    files.execute({
      operation: "owner_file_read",
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://notes/read.md", startLine: 2, lineCount: 1 },
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "owner_file_read",
    path: "owner://notes/read.md",
    content: "two\n",
    startLine: 2,
    lineCount: 1,
    totalLines: 3,
    nextStartLine: 3,
    truncated: true,
  });

  await expect(
    files.execute({
      operation: "owner_file_write",
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://drafts/new/note.md", content: "first\n" },
    }),
  ).resolves.toEqual({
    status: "succeeded",
    operation: "owner_file_write",
    path: "owner://drafts/new/note.md",
  });
  await expect(
    readFile(join(directory, "drafts", "new", "note.md"), "utf8"),
  ).resolves.toBe("first\n");

  await expect(
    files.execute({
      operation: "owner_file_write",
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://drafts/new/note.md", content: "replacement" },
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "owner_file_write",
  });
  await expect(
    readFile(join(directory, "drafts", "new", "note.md"), "utf8"),
  ).resolves.toBe("replacement");
});

test("reads owner:// ranges longer than 100 lines with accurate range metadata", async () => {
  const directory = await documents.prepareOwnerDirectory(
    "project-a",
    "owner-a",
  );
  const lines = Array.from(
    { length: 250 },
    (_, index) => `line ${index + 1}\n`,
  );
  await writeFile(join(directory, "long.md"), lines.join(""));

  await expect(
    files.execute({
      operation: "owner_file_read",
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://long.md" },
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    content: lines.slice(0, 100).join(""),
    startLine: 1,
    lineCount: 100,
    totalLines: 250,
    nextStartLine: 101,
    truncated: true,
  });

  await expect(
    files.execute({
      operation: "owner_file_read",
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://long.md", startLine: 51, lineCount: 100 },
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "owner_file_read",
    path: "owner://long.md",
    content: lines.slice(50, 150).join(""),
    startLine: 51,
    lineCount: 100,
    totalLines: 250,
    nextStartLine: 151,
    truncated: true,
  });
});

test("executes Owner document reads, marker modify, line delete, and create-only", async () => {
  const directory = await documents.prepareOwnerDirectory(
    "project-a",
    "owner-a",
  );
  const path = join(directory, "document.md");
  const original =
    "top\nleft START selected\nmiddle\nend SUFFIX right\nbottom\n";
  await writeFile(path, original);

  await expect(
    files.executeDocument({
      projectId: "project-a",
      ownerId: "owner-a",
      body: { mode: "read", path: "owner://document.md", full: true },
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "document",
    mode: "read",
    content: original,
    startLine: 1,
    lineCount: 5,
    totalLines: 5,
    truncated: false,
  });

  await expect(
    files.executeDocument({
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        mode: "modify",
        path: "owner://document.md",
        startLine: 2,
        confirmPrefix: "START",
        endLine: 4,
        endSuffix: "SUFFIX",
        content: "changed\ninserted",
      },
    }),
  ).resolves.toMatchObject({ status: "succeeded", mode: "modify" });
  await expect(readFile(path, "utf8")).resolves.toBe(
    "top\nleft changed\ninserted right\nbottom\n",
  );

  await expect(
    files.executeDocument({
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        mode: "delete",
        path: "owner://document.md",
        startLine: 3,
        lineCount: 50,
      },
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    mode: "delete",
    startLine: 3,
    deletedLineCount: 2,
  });
  await expect(readFile(path, "utf8")).resolves.toBe("top\nleft changed\n");

  await expect(
    files.createDocument({
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://new.md", content: "created\n" },
    }),
  ).resolves.toMatchObject({
    status: "succeeded",
    operation: "document_create",
  });
  await expect(
    files.createDocument({
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://new.md", content: "overwrite\n" },
    }),
  ).resolves.toMatchObject({ status: "conflict" });
  await expect(readFile(join(directory, "new.md"), "utf8")).resolves.toBe(
    "created\n",
  );
});

test("deletes Owner files by prefix, rechecks after approval, and requires ten characters", async () => {
  const directory = await documents.prepareOwnerDirectory(
    "project-a",
    "owner-a",
  );
  const path = join(directory, "delete.md");
  await writeFile(path, "document-start marker old content\n");

  await expect(
    files.executeDocument({
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        mode: "delete",
        path: "owner://delete.md",
        confirmPrefix: "short",
      },
      stage: "prepare",
    }),
  ).resolves.toMatchObject({ status: "failed" });
  await expect(
    files.executeDocument({
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        mode: "delete",
        path: "owner://delete.md",
        confirmPrefix: "document-start",
      },
      stage: "prepare",
    }),
  ).resolves.toMatchObject({ status: "awaiting_approval" });

  await writeFile(path, "document-start marker changed after approval\n");
  await expect(
    files.executeDocument({
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        mode: "delete",
        path: "owner://delete.md",
        confirmPrefix: "document-start",
      },
      stage: "execute",
    }),
  ).resolves.toMatchObject({ status: "succeeded", mode: "delete" });
  await expect(readFile(path, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test.skipIf(process.platform === "win32")(
  "runs native grep, sed, in-place sed, and ordered pipelines",
  async () => {
    const directory = await documents.prepareOwnerDirectory(
      "project-a",
      "owner-a",
    );
    const path = join(directory, "native.txt");
    await writeFile(path, "one needle\ntwo needle\nother\n");

    await expect(
      files.executeDocument({
        projectId: "project-a",
        ownerId: "owner-a",
        body: {
          mode: "grep",
          path: "owner://native.txt",
          pattern: "needle",
        },
      }),
    ).resolves.toMatchObject({
      status: "succeeded",
      mode: "grep",
      output: "one needle\ntwo needle\n",
    });
    await expect(
      files.executeDocument({
        projectId: "project-a",
        ownerId: "owner-a",
        body: {
          mode: "grep",
          path: "owner://native.txt",
          pattern: "absent",
        },
      }),
    ).resolves.toMatchObject({ status: "succeeded", output: "" });
    await expect(
      files.executeDocument({
        projectId: "project-a",
        ownerId: "owner-a",
        body: {
          mode: "sed",
          path: "owner://native.txt",
          script: "s/needle/match/g",
        },
      }),
    ).resolves.toMatchObject({
      status: "succeeded",
      mode: "sed",
      output: "one match\ntwo match\nother\n",
    });
    await expect(
      files.executeDocument({
        projectId: "project-a",
        ownerId: "owner-a",
        body: {
          mode: "pipeline",
          path: "owner://native.txt",
          stages: [
            { tool: "sed", script: "s/needle/mark/g" },
            { tool: "grep", pattern: "mark" },
          ],
        },
      }),
    ).resolves.toMatchObject({
      status: "succeeded",
      mode: "pipeline",
      output: "one mark\ntwo mark\n",
    });
    await expect(
      files.executeDocument({
        projectId: "project-a",
        ownerId: "owner-a",
        body: {
          mode: "sed",
          path: "owner://native.txt",
          script: "s/needle/changed/g",
          inPlace: true,
        },
      }),
    ).resolves.toMatchObject({ status: "succeeded", mode: "sed" });
    await expect(readFile(path, "utf8")).resolves.toBe(
      "one changed\ntwo changed\nother\n",
    );
    await expect(
      files.executeDocument({
        projectId: "project-a",
        ownerId: "owner-a",
        body: {
          mode: "sed",
          path: "owner://native.txt",
          script: "s/unclosed/",
        },
      }),
    ).resolves.toMatchObject({ status: "failed", mode: "sed", exitCode: 1 });
  },
);

test("searches recursively for case-sensitive literal lines and skips todo state and binary files", async () => {
  const directory = await documents.prepareOwnerDirectory(
    "project-a",
    "owner-a",
  );
  await mkdir(join(directory, "nested"), { recursive: true });
  await writeFile(
    join(directory, "notes.md"),
    "Needle first\nneedle lower\nNeedle last\n",
  );
  await writeFile(
    join(directory, "nested", "note.txt"),
    "before Needle after\n",
  );
  await writeFile(
    join(directory, "todo.json"),
    '{"title":"Needle private state"}\n',
  );
  await writeFile(
    join(directory, "nested", "binary.dat"),
    Buffer.from([0xff, 0xfe]),
  );

  await expect(
    files.executeDocument({
      projectId: "project-a",
      ownerId: "owner-a",
      body: { mode: "search", keyword: "Needle" },
    }),
  ).resolves.toEqual({
    status: "succeeded",
    operation: "document",
    mode: "search",
    matches: [
      {
        path: "owner://nested/note.txt",
        lineNumber: 1,
        snippet: "before Needle after",
      },
      {
        path: "owner://notes.md",
        lineNumber: 1,
        snippet: "Needle first",
      },
      {
        path: "owner://notes.md",
        lineNumber: 3,
        snippet: "Needle last",
      },
    ],
  });
});

test("replaces one expected line, preserves its terminator, and conflicts on stale text", async () => {
  const directory = await documents.prepareOwnerDirectory(
    "project-a",
    "owner-a",
  );
  await mkdir(join(directory, "nested"), { recursive: true });
  const path = join(directory, "nested", "lines.md");
  await writeFile(path, "first\r\n\r\nlast");

  await expect(
    files.execute({
      operation: "owner_file_replace_line",
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        path: "owner://nested/lines.md",
        lineNumber: 2,
        expectedLine: "",
        replacementLine: "middle",
      },
    }),
  ).resolves.toEqual({
    status: "succeeded",
    operation: "owner_file_replace_line",
    path: "owner://nested/lines.md",
    lineNumber: 2,
  });
  await expect(readFile(path, "utf8")).resolves.toBe("first\r\nmiddle\r\nlast");

  await expect(
    files.execute({
      operation: "owner_file_replace_line",
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        path: "owner://nested/lines.md",
        lineNumber: 2,
        expectedLine: "stale",
        replacementLine: "changed",
      },
    }),
  ).resolves.toMatchObject({
    status: "conflict",
    operation: "owner_file_replace_line",
    lineNumber: 2,
    currentLine: "middle",
  });

  await expect(
    files.execute({
      operation: "owner_file_replace_line",
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        path: "owner://nested/lines.md",
        lineNumber: 4,
        expectedLine: "",
        replacementLine: "out of range",
      },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    operation: "owner_file_replace_line",
  });
  await expect(
    files.execute({
      operation: "owner_file_replace_line",
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        path: "owner://nested/lines.md",
        lineNumber: 1,
        expectedLine: "first",
        replacementLine: "two\nlines",
      },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    operation: "owner_file_replace_line",
  });
  await expect(readFile(path, "utf8")).resolves.toBe("first\r\nmiddle\r\nlast");

  await writeFile(path, "only line\n");
  await expect(
    files.execute({
      operation: "owner_file_replace_line",
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        path: "owner://nested/lines.md",
        lineNumber: 2,
        expectedLine: "",
        replacementLine: "virtual line",
      },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    operation: "owner_file_replace_line",
  });
});

test("rejects traversal, symlinks, and all direct access to owner://todo.json", async () => {
  const directory = await documents.prepareOwnerDirectory(
    "project-a",
    "owner-a",
  );
  const outsideFile = join(outsideRoot, "secret.md");
  await writeFile(outsideFile, "secret\n");
  await symlink(outsideFile, join(directory, "linked.md"));
  await writeFile(join(directory, "todo.json"), "private state\n");

  for (const path of [
    "owner://../secret.md",
    "owner://linked.md",
    "owner://todo.json",
  ]) {
    await expect(
      files.execute({
        operation: "owner_file_read",
        projectId: "project-a",
        ownerId: "owner-a",
        body: { path },
      }),
    ).resolves.toMatchObject({
      status: "failed",
      operation: "owner_file_read",
    });
    await expect(
      files.execute({
        operation: "owner_file_write",
        projectId: "project-a",
        ownerId: "owner-a",
        body: { path, content: "replacement\n" },
      }),
    ).resolves.toMatchObject({
      status: "failed",
      operation: "owner_file_write",
    });
  }

  await expect(readFile(outsideFile, "utf8")).resolves.toBe("secret\n");
  await expect(readFile(join(directory, "todo.json"), "utf8")).resolves.toBe(
    "private state\n",
  );
});

test("keeps owner files isolated by project and owner IDs", async () => {
  const ownerA = await documents.prepareOwnerDirectory("project-a", "owner-a");
  const ownerB = await documents.prepareOwnerDirectory("project-b", "owner-b");
  await writeFile(join(ownerB, "private.md"), "owner B\n");

  await expect(
    files.execute({
      operation: "owner_file_read",
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://private.md" },
    }),
  ).resolves.toMatchObject({ status: "failed" });
  await expect(
    readFile(join(ownerA, "private.md"), "utf8"),
  ).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("rejects every owner file operation when the Owner root redirects to another Owner", async () => {
  const ownerA = await documents.prepareOwnerDirectory("project-a", "owner-a");
  const ownerB = await documents.prepareOwnerDirectory("project-a", "owner-b");
  const ownerBFile = join(ownerB, "secret.md");
  const originalBytes = Buffer.from("owner B secret\r\n");
  await writeFile(ownerBFile, originalBytes);

  await rm(ownerA, { recursive: true, force: true });
  await symlink(ownerB, ownerA, "dir");

  const requests = [
    {
      operation: "owner_file_read" as const,
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://secret.md" },
    },
    {
      operation: "owner_file_write" as const,
      projectId: "project-a",
      ownerId: "owner-a",
      body: { path: "owner://secret.md", content: "overwrite B\n" },
    },
    {
      operation: "owner_file_search" as const,
      projectId: "project-a",
      ownerId: "owner-a",
      body: { keyword: "owner B secret" },
    },
    {
      operation: "owner_file_replace_line" as const,
      projectId: "project-a",
      ownerId: "owner-a",
      body: {
        path: "owner://secret.md",
        lineNumber: 1,
        expectedLine: "owner B secret",
        replacementLine: "overwrite B",
      },
    },
  ];

  for (const request of requests) {
    await expect(files.execute(request)).resolves.toMatchObject({
      status: "failed",
      operation: request.operation,
    });
  }

  await expect(readFile(ownerBFile)).resolves.toEqual(originalBytes);
});
