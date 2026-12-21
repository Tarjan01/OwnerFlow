import {
  access,
  link,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ArtifactArchiveMetadata,
  ArtifactDocumentMetadata,
} from "@ownerflow/shared";
import {
  archiveFileName,
  ArtifactStore,
  type ArtifactWorkerScope,
} from "./store";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join("/tmp", "ownerflow-artifacts-"));
  temporaryDirectories.push(root);
  return root;
}

function scope(
  root: string,
  workerId = "worker-1",
  workerName = "Alice",
): ArtifactWorkerScope {
  return {
    ownerRoot: root,
    ownerId: "owner-1",
    workerId,
    workerName,
  };
}

async function createStore(): Promise<{
  root: string;
  store: ArtifactStore;
  scope: ArtifactWorkerScope;
}> {
  const root = await createRoot();
  const ownerRoot = join(root, "owners", "owner-1");
  return {
    root,
    store: new ArtifactStore(),
    scope: scope(ownerRoot),
  };
}

async function writeDraft(
  store: ArtifactStore,
  workerScope: ArtifactWorkerScope,
  name: string,
  contents: string | Uint8Array,
): Promise<string> {
  const staging = await store.prepareStaging(workerScope);
  const draftPath = join(staging, name);
  await writeFile(draftPath, contents);
  return draftPath;
}

describe("ArtifactStore", () => {
  it("stores staging, submitted, and archive under the Owner root", async () => {
    const { store, scope: workerScope } = await createStore();
    const paths = store.paths(workerScope);

    expect(paths.workerStagingRoot).not.toBe(paths.workerSubmittedRoot);
    expect(paths.workerSubmittedRoot).not.toBe(paths.workerArchiveRoot);
    expect(await store.prepareStaging(workerScope)).toBe(
      paths.workerStagingRoot,
    );
    expect(await store.prepareStaging(workerScope)).toBe(
      paths.workerStagingRoot,
    );
    expect(paths.root).toBe(join(workerScope.ownerRoot, "artifacts"));
  });

  it("submits, lists, and reads a document without changing its body", async () => {
    const { store, scope: workerScope } = await createStore();
    const draftPath = await writeDraft(
      store,
      workerScope,
      "report.md",
      "# Result\n\nKeep this exact text.\n",
    );
    const metadata = await store.submit(workerScope, draftPath);

    await expect(access(draftPath)).rejects.toThrow();
    expect(await store.list(workerScope, [metadata])).toEqual([
      { metadata, missing: false },
    ]);
    await expect(
      store.read(workerScope, "Alice/report", [metadata]),
    ).resolves.toMatchObject({
      reference: "Alice/report",
      metadata,
      markdown: "# Result\n\nKeep this exact text.\n",
    });
  });

  it("rejects non-Markdown, oversized, invalid, and outside drafts", async () => {
    const { store, scope: workerScope } = await createStore();
    const nonMarkdown = await writeDraft(store, workerScope, "report.txt", "x");
    await expect(store.submit(workerScope, nonMarkdown)).rejects.toThrow(
      "Markdown",
    );

    const oversized = await writeDraft(
      store,
      workerScope,
      "oversized.md",
      "x".repeat(8193),
    );
    await expect(store.submit(workerScope, oversized)).rejects.toThrow("8192");

    const invalid = await writeDraft(
      store,
      workerScope,
      "invalid.md",
      new Uint8Array([0xc3, 0x28]),
    );
    await expect(store.submit(workerScope, invalid)).rejects.toThrow("UTF-8");

    const outside = join(await createRoot(), "outside.md");
    await writeFile(outside, "outside");
    await expect(store.submit(workerScope, outside)).rejects.toThrow("escaped");

    const outsideDirectory = await createRoot();
    const outsideFile = join(outsideDirectory, "secret.md");
    await writeFile(outsideFile, "secret");
    const staging = await store.prepareStaging(workerScope);
    const symlinkPath = join(staging, "linked.md");
    await symlink(outsideFile, symlinkPath);
    await expect(store.submit(workerScope, symlinkPath)).rejects.toThrow(
      "regular file",
    );
  });

  it("counts UTF-8 bytes and preserves a valid 8192-byte document", async () => {
    const { store, scope: workerScope } = await createStore();
    const valid = await writeDraft(
      store,
      workerScope,
      "中文.md",
      "界".repeat(2730) + "ab",
    );
    const validMetadata = await store.submit(workerScope, valid);
    expect(validMetadata.byteSize).toBe(8192);

    const invalidSize = await writeDraft(
      store,
      workerScope,
      "too-large.md",
      "界".repeat(2731),
    );
    await expect(store.submit(workerScope, invalidSize)).rejects.toThrow(
      "8192",
    );
  });

  it("rejects a same-name submission and retains its draft", async () => {
    const { store, scope: workerScope } = await createStore();
    const first = await writeDraft(store, workerScope, "report.md", "first");
    await store.submit(workerScope, first);
    const second = await writeDraft(store, workerScope, "report.md", "second");

    await expect(store.submit(workerScope, second)).rejects.toThrow(
      "already exists",
    );
    await expect(readFile(second, "utf8")).resolves.toBe("second");
  });

  it("rejects a submission that collides with an Owner archive and retains its draft", async () => {
    const { store, scope: workerScope } = await createStore();
    const archivedAt = "2026-10-27T10:00:01.000Z";
    const archived: ArtifactArchiveMetadata = {
      ownerId: workerScope.ownerId,
      workerName: workerScope.workerName,
      documentName: "report",
      archiveReference: "Alice/report_261027100001",
      sourceFileName: "report.md",
      byteSize: 6,
      submittedAt: "2026-10-27T09:00:00.000Z",
      archivedAt,
    };
    const draft = await writeDraft(
      store,
      workerScope,
      "report_261027100001.md",
      "new copy",
    );

    await expect(
      store.submit(workerScope, draft, { existingArchives: [archived] }),
    ).rejects.toThrow("Artifact reference collides with an archived document");
    await expect(readFile(draft, "utf8")).resolves.toBe("new copy");
    await expect(
      access(
        join(
          store.paths(workerScope).workerSubmittedRoot,
          "report_261027100001.md",
        ),
      ),
    ).rejects.toThrow();
  });

  it("allows the same reference when the matching archive belongs to another Owner", async () => {
    const { store, scope: workerScope } = await createStore();
    const otherOwnerArchive: ArtifactArchiveMetadata = {
      ownerId: "owner-2",
      workerName: workerScope.workerName,
      documentName: "report",
      archiveReference: "Alice/report_261027100001",
      sourceFileName: "report.md",
      byteSize: 6,
      submittedAt: "2026-10-27T09:00:00.000Z",
      archivedAt: "2026-10-27T10:00:01.000Z",
    };
    const draft = await writeDraft(
      store,
      workerScope,
      "report_261027100001.md",
      "new copy",
    );

    await expect(
      store.submit(workerScope, draft, {
        existingArchives: [otherOwnerArchive],
      }),
    ).resolves.toMatchObject({
      ownerId: workerScope.ownerId,
      documentName: "report_261027100001",
    });
  });

  it("rejects document names with leading or trailing whitespace and retains drafts", async () => {
    const { store, scope: workerScope } = await createStore();
    for (const fileName of [" leading.md", "trailing .md"]) {
      const draftPath = await writeDraft(store, workerScope, fileName, "body");

      await expect(store.submit(workerScope, draftPath)).rejects.toThrow(
        "invalid",
      );
      await expect(readFile(draftPath, "utf8")).resolves.toBe("body");
    }
  });

  it("retries metadata publication after the file was already moved", async () => {
    const { store, scope: workerScope } = await createStore();
    const draftPath = await writeDraft(store, workerScope, "report.md", "body");
    let attempts = 0;
    const persistMetadata = async (_metadata: ArtifactDocumentMetadata) => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("state write failed");
      }
    };

    await expect(
      store.submit(workerScope, draftPath, { persistMetadata }),
    ).rejects.toThrow("state write failed");
    const retry = await store.submit(workerScope, draftPath, {
      persistMetadata,
    });

    expect(attempts).toBe(2);
    expect(retry.submittedAt).toBeTruthy();
    await expect(access(draftPath)).rejects.toThrow();
  });

  it("recovers a hard-link move that was interrupted before source cleanup", async () => {
    const { store, scope: workerScope } = await createStore();
    const draftPath = await writeDraft(store, workerScope, "report.md", "body");
    const destinationPath = join(
      store.paths(workerScope).workerSubmittedRoot,
      "report.md",
    );
    await mkdir(store.paths(workerScope).workerSubmittedRoot, {
      recursive: true,
    });
    await link(draftPath, destinationPath);

    const metadata = await store.submit(workerScope, draftPath);

    expect(metadata.documentName).toBe("report");
    await expect(access(draftPath)).rejects.toThrow();
  });

  it("rejects inconsistent metadata and invalid content during archive", async () => {
    const { store, scope: workerScope } = await createStore();
    const draftPath = await writeDraft(store, workerScope, "report.md", "body");
    const document = await store.submit(workerScope, draftPath);
    const submittedPath = join(
      store.paths(workerScope).workerSubmittedRoot,
      document.sourceFileName,
    );
    await writeFile(submittedPath, new Uint8Array([0xc3, 0x28, 0x61, 0x62]));

    await expect(
      store.archive(
        workerScope,
        [{ ...document, documentName: "../escape" }],
        "2026-10-27T10:00:01.000Z",
      ),
    ).rejects.toThrow("inconsistent");
    await expect(
      store.archive(workerScope, [document], "2026-10-27T10:00:01.000Z"),
    ).rejects.toThrow("UTF-8");
    await expect(access(submittedPath)).resolves.toBeUndefined();
  });

  it("archives documents, keeps retry identity, and orders archive metadata newest first", async () => {
    const { store, scope: workerScope } = await createStore();
    const firstDraft = await writeDraft(
      store,
      workerScope,
      "first.md",
      "first",
    );
    const secondDraft = await writeDraft(
      store,
      workerScope,
      "second.md",
      "second",
    );
    const first = await store.submit(workerScope, firstDraft);
    const second = await store.submit(workerScope, secondDraft);
    const firstArchiveAt = "2026-10-27T10:00:01.000Z";
    const secondArchiveAt = "2026-10-27T10:00:02.000Z";
    let archivePersistenceAttempts = 0;
    const firstArchivePersistence = async () => {
      archivePersistenceAttempts += 1;
      if (archivePersistenceAttempts === 1) {
        throw new Error("archive state write failed");
      }
    };
    await expect(
      store.archive(workerScope, [first], firstArchiveAt, {
        persistMetadata: firstArchivePersistence,
      }),
    ).rejects.toThrow("archive state write failed");
    const firstArchive = (
      await store.archive(workerScope, [first], firstArchiveAt, {
        persistMetadata: firstArchivePersistence,
      })
    ).metadata;
    const secondArchive = (
      await store.archive(workerScope, [second], secondArchiveAt)
    ).metadata;
    const listed = await store.listArchived(workerScope, [
      ...firstArchive,
      ...secondArchive,
    ]);

    expect(listed.map((entry) => entry.metadata.documentName)).toEqual([
      "second",
      "first",
    ]);
    await expect(
      store.readArchived(
        {
          ownerRoot: workerScope.ownerRoot,
          ownerId: workerScope.ownerId,
          workerName: workerScope.workerName,
        },
        firstArchive[0].archiveReference,
        firstArchive[0],
      ),
    ).resolves.toMatchObject({ markdown: "first" });
    await expect(
      store.archive(workerScope, [first], firstArchiveAt),
    ).resolves.toEqual({
      archiveAt: firstArchive[0].archivedAt,
      metadata: firstArchive,
    });
  });

  it("makes concurrent archive retries converge on one result", async () => {
    const { store, scope: workerScope } = await createStore();
    const draftPath = await writeDraft(store, workerScope, "report.md", "body");
    const document = await store.submit(workerScope, draftPath);

    const results = await Promise.all([
      store.archive(workerScope, [document], "2026-10-27T10:00:01.000Z"),
      store.archive(workerScope, [document], "2026-10-27T10:00:01.000Z"),
    ]);

    expect(results[0].metadata).toEqual(results[1].metadata);
    await expect(
      store.listArchived(workerScope, results[0].metadata),
    ).resolves.toHaveLength(1);
  });

  it("keeps missing Artifact metadata visible and archives available files on close", async () => {
    const { store, scope: workerScope } = await createStore();
    const missing = await store.submit(
      workerScope,
      await writeDraft(store, workerScope, "missing.md", "missing body"),
    );
    const available = await store.submit(
      workerScope,
      await writeDraft(store, workerScope, "available.md", "available body"),
    );
    const submittedRoot = store.paths(workerScope).workerSubmittedRoot;
    await rm(join(submittedRoot, missing.sourceFileName));

    await expect(
      store.list(workerScope, [available, missing]),
    ).resolves.toEqual([
      { metadata: available, missing: false },
      { metadata: missing, missing: true },
    ]);

    const archiveAt = "2026-12-21T10:00:00.000Z";
    const archives = await store.archive(
      workerScope,
      [missing, available],
      archiveAt,
    );
    expect(archives.metadata.map((entry) => entry.documentName)).toEqual([
      "missing",
      "available",
    ]);
    expect(archives.metadata[0]?.archiveReference).toBe(
      "Alice/missing_261221100000",
    );
    expect(archives.metadata[0]?.sourceFileName).toBe("missing.md");
    await expect(
      access(
        join(
          store.paths(workerScope).workerArchiveRoot,
          archiveFileName("missing", archiveAt),
        ),
      ),
    ).rejects.toThrow();
    await expect(
      readFile(
        join(
          store.paths(workerScope).workerArchiveRoot,
          archiveFileName("available", archiveAt),
        ),
        "utf8",
      ),
    ).resolves.toBe("available body");
    await expect(
      store.listArchived(
        {
          ownerRoot: workerScope.ownerRoot,
          ownerId: workerScope.ownerId,
          workerName: workerScope.workerName,
        },
        archives.metadata,
      ),
    ).resolves.toEqual([
      { metadata: archives.metadata[0], missing: true },
      { metadata: archives.metadata[1], missing: false },
    ]);
    await expect(
      store.archive(workerScope, [missing, available], archiveAt, {
        existingMetadata: archives.metadata,
      }),
    ).resolves.toEqual(archives);
  });

  it("rejects an archive-reference collision without replacing either document", async () => {
    const root = await createRoot();
    const store = new ArtifactStore();
    const ownerRoot = join(root, "owners", "owner-1");
    const firstScope = scope(ownerRoot, "worker-1");
    const secondScope = scope(ownerRoot, "worker-2");
    const first = await store.submit(
      firstScope,
      await writeDraft(store, firstScope, "report.md", "first"),
    );
    const second = await store.submit(
      secondScope,
      await writeDraft(store, secondScope, "report.md", "second"),
    );
    const archiveAt = "2026-10-27T10:00:01.000Z";
    const firstArchive = (await store.archive(firstScope, [first], archiveAt))
      .metadata[0];
    await expect(
      store.archive(secondScope, [second], archiveAt, {
        existingMetadata: firstArchive ? [firstArchive] : [],
      }),
    ).rejects.toThrow("Artifact archive reference collision");

    expect(firstArchive.archivedAt).toBe(archiveAt);
    const secondPaths = store.paths(secondScope);
    await expect(
      access(join(secondPaths.workerSubmittedRoot, second.sourceFileName)),
    ).resolves.toBeUndefined();
    await expect(
      store.readArchived(
        {
          ownerRoot: firstScope.ownerRoot,
          ownerId: firstScope.ownerId,
          workerName: firstScope.workerName,
        },
        firstArchive.archiveReference,
        firstArchive,
      ),
    ).resolves.toMatchObject({ markdown: "first" });
  });

  it("only removes the target Worker's staging directory", async () => {
    const { store, scope: workerScope } = await createStore();
    const otherScope = scope(workerScope.ownerRoot, "worker-2");
    const firstDraft = await writeDraft(store, workerScope, "draft.md", "one");
    const otherDraft = await writeDraft(store, otherScope, "draft.md", "two");

    await store.removeStaging(workerScope);

    await expect(access(firstDraft)).rejects.toThrow();
    await expect(readFile(otherDraft, "utf8")).resolves.toBe("two");
  });
});
