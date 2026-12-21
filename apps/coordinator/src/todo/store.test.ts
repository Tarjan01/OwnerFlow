import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TemporaryDocumentStore } from "../storage/temporaryDocuments";
import { OwnerTodoStore } from "./store";

const projectId = "project-todo";
const ownerId = "owner-0352b1ee";
const repoRoot = "/repos/project";
const worktreePath = "/data/projects/project-todo/worktrees/owner-0352b1ee";

let dataDir = "";
let documentStore: TemporaryDocumentStore;
let previousDataDir: string | undefined;

function request(
  operation:
    "todo_create" | "todo_list" | "todo_read" | "todo_update" | "todo_delete",
  body: Record<string, unknown>,
) {
  return {
    operation,
    projectId,
    ownerId,
    repoRoot,
    worktreePath,
    body: { operation, stage: "execute", ...body },
  };
}

describe("OwnerTodoStore", () => {
  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "ownerflow-todo-"));
    previousDataDir = process.env.OWNERFLOW_DATA_DIR;
    process.env.OWNERFLOW_DATA_DIR = dataDir;
    documentStore = new TemporaryDocumentStore(dataDir);
  });

  afterEach(async () => {
    if (previousDataDir === undefined) {
      delete process.env.OWNERFLOW_DATA_DIR;
    } else {
      process.env.OWNERFLOW_DATA_DIR = previousDataDir;
    }
    if (dataDir) {
      await rm(dataDir, { recursive: true, force: true });
    }
    dataDir = "";
  });

  test("persists items and keeps IDs monotonic after deletion and restart", async () => {
    const firstStore = new OwnerTodoStore(documentStore);
    await expect(
      firstStore.execute(request("todo_create", { title: "First" })),
    ).resolves.toMatchObject({ status: "succeeded", id: 1 });
    await expect(
      firstStore.execute(request("todo_create", { title: "Second" })),
    ).resolves.toMatchObject({ status: "succeeded", id: 2 });
    await expect(
      firstStore.execute(request("todo_delete", { id: 1 })),
    ).resolves.toMatchObject({ status: "succeeded", id: 1 });

    const restartedStore = new OwnerTodoStore(documentStore);
    await expect(
      restartedStore.execute(request("todo_read", { id: 2 })),
    ).resolves.toMatchObject({
      status: "succeeded",
      item: { id: 2, title: "Second", status: "pending" },
    });
    await expect(
      restartedStore.execute(request("todo_create", { title: "Third" })),
    ).resolves.toMatchObject({ status: "succeeded", id: 3 });

    const todoPath = join(
      documentStore.ownerDirectory(projectId, ownerId),
      "todo.json",
    );
    await expect(JSON.parse(await readFile(todoPath, "utf8"))).toEqual({
      version: 1,
      nextId: 4,
      items: [
        {
          id: 2,
          title: "Second",
          status: "pending",
          workers: [],
          docs: [],
        },
        {
          id: 3,
          title: "Third",
          status: "pending",
          workers: [],
          docs: [],
        },
      ],
    });
  });

  test("uses the supplied create status and defaults omitted status to pending", async () => {
    const store = new OwnerTodoStore(documentStore);
    await expect(
      store.execute(
        request("todo_create", {
          title: "Completed at creation",
          status: "completed",
        }),
      ),
    ).resolves.toMatchObject({ status: "succeeded", id: 1 });
    await expect(
      store.execute(request("todo_create", { title: "Default status" })),
    ).resolves.toMatchObject({ status: "succeeded", id: 2 });
    await expect(
      store.execute(request("todo_read", { id: 1 })),
    ).resolves.toMatchObject({ item: { status: "completed" } });
    await expect(
      store.execute(request("todo_read", { id: 2 })),
    ).resolves.toMatchObject({ item: { status: "pending" } });
    await expect(
      store.execute(
        request("todo_create", {
          title: "Invalid status",
          status: "blocked",
        }),
      ),
    ).resolves.toMatchObject({
      status: "failed",
      message: "todo_create status must be pending, in_progress, or completed",
    });
  });

  test("serializes concurrent creates without reusing IDs", async () => {
    const store = new OwnerTodoStore(documentStore);
    const results = await Promise.all(
      ["One", "Two", "Three", "Four"].map((title) =>
        store.execute(request("todo_create", { title })),
      ),
    );

    expect(results.map((result) => result.id)).toEqual([1, 2, 3, 4]);
  });

  test("isolates Owner lists and follows the existing Owner-root cleanup", async () => {
    const store = new OwnerTodoStore(documentStore);
    await store.execute(request("todo_create", { title: "Private" }));

    const otherOwnerRequest = {
      ...request("todo_create", { title: "Other private list" }),
      ownerId: "owner-other",
    };
    await store.execute(otherOwnerRequest);
    await expect(
      store.execute({ ...request("todo_list", {}), ownerId: "owner-other" }),
    ).resolves.toMatchObject({
      items: [{ id: 1, title: "Other private list" }],
    });

    const todoPath = join(
      documentStore.ownerDirectory(projectId, ownerId),
      "todo.json",
    );
    await documentStore.removeOwnerRoot(projectId, ownerId);
    await expect(readFile(todoPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      store.execute(request("todo_list", {})),
    ).resolves.toMatchObject({
      items: [],
    });
  });

  test("hides completed items by default and includes them on request", async () => {
    const store = new OwnerTodoStore(documentStore);
    await store.execute(request("todo_create", { title: "Done" }));
    await store.execute(request("todo_update", { id: 1, status: "completed" }));
    await store.execute(request("todo_create", { title: "Open" }));

    await expect(
      store.execute(request("todo_list", {})),
    ).resolves.toMatchObject({
      status: "succeeded",
      items: [{ id: 2, title: "Open", status: "pending" }],
    });
    await expect(
      store.execute(request("todo_list", { includeCompleted: true })),
    ).resolves.toMatchObject({
      items: [
        { id: 1, title: "Done", status: "completed" },
        { id: 2, title: "Open", status: "pending" },
      ],
    });
  });

  test("stores worker names and canonical document references without reading files", async () => {
    const store = new OwnerTodoStore(documentStore);
    const ownerDirectory = documentStore.ownerDirectory(projectId, ownerId);
    const absoluteDocs = [
      join(repoRoot, "docs", "spec.md"),
      join(worktreePath, "notes", "review.md"),
      join(ownerDirectory, "private.md"),
      "/repos/project-other/docs/outside.md",
      "./explicit.md",
      "@another-worktree/notes.md",
      "owner://explicit.md",
      "/outside/project.md",
      "external-relative.md",
    ];
    await store.execute(
      request("todo_create", {
        title: "Review",
        workers: ["Review Worker", "Worker closed later"],
        docs: absoluteDocs,
      }),
    );

    await expect(
      store.execute(request("todo_read", { id: 1 })),
    ).resolves.toEqual({
      status: "succeeded",
      operation: "todo_read",
      item: {
        id: 1,
        title: "Review",
        status: "pending",
        workers: ["Review Worker", "Worker closed later"],
        docs: [
          "./docs/spec.md",
          "@0352b1ee/notes/review.md",
          "owner://private.md",
          "/repos/project-other/docs/outside.md",
          "./explicit.md",
          "@another-worktree/notes.md",
          "owner://explicit.md",
          "/outside/project.md",
          "external-relative.md",
        ],
      },
    });
  });

  test("rejects missing and unchanged updates without writing, then persists a real update", async () => {
    const store = new OwnerTodoStore(documentStore);
    await store.execute(
      request("todo_create", {
        title: "Original",
        workers: ["Worker A"],
        docs: ["./old.md"],
      }),
    );
    const writeSpy = vi.spyOn(
      store as unknown as {
        write: (
          filePath: string,
          directory: string,
          state: unknown,
        ) => Promise<void>;
      },
      "write",
    );
    const todoPath = join(
      documentStore.ownerDirectory(projectId, ownerId),
      "todo.json",
    );
    const originalContents = await readFile(todoPath, "utf8");

    await expect(
      store.execute(request("todo_update", { id: 1 })),
    ).resolves.toMatchObject({
      status: "failed",
      message:
        "todo_update requires at least one of title, status, workers, or docs",
    });
    await expect(
      store.execute(
        request("todo_update", {
          id: 1,
          title: "Original",
          status: "pending",
          workers: ["Worker A"],
          docs: ["./old.md"],
        }),
      ),
    ).resolves.toMatchObject({
      status: "failed",
      message:
        "todo_update values are equal to the current item; no changes were written",
    });
    expect(writeSpy).not.toHaveBeenCalled();
    await expect(readFile(todoPath, "utf8")).resolves.toBe(originalContents);

    await expect(
      store.execute(request("todo_update", { id: 1, title: "Updated" })),
    ).resolves.toMatchObject({ status: "succeeded", id: 1 });
    expect(writeSpy).toHaveBeenCalledTimes(1);
    await expect(
      store.execute(request("todo_read", { id: 1 })),
    ).resolves.toMatchObject({ item: { title: "Updated" } });
  });

  test("updates only supplied fields, replaces arrays, and deletes by ID", async () => {
    const store = new OwnerTodoStore(documentStore);
    await store.execute(
      request("todo_create", {
        title: "Original",
        workers: ["Worker A"],
        docs: ["./old.md"],
      }),
    );

    await expect(
      store.execute(
        request("todo_update", {
          id: 1,
          title: "Updated",
          status: "in_progress",
          workers: [],
          docs: [join(repoRoot, "updated.md")],
        }),
      ),
    ).resolves.toEqual({
      status: "succeeded",
      operation: "todo_update",
      id: 1,
    });
    await expect(
      store.execute(request("todo_read", { id: 1 })),
    ).resolves.toMatchObject({
      item: {
        id: 1,
        title: "Updated",
        status: "in_progress",
        workers: [],
        docs: ["./updated.md"],
      },
    });
    await store.execute(request("todo_update", { id: 1, docs: [] }));
    await expect(
      store.execute(request("todo_read", { id: 1 })),
    ).resolves.toMatchObject({
      item: { workers: [], docs: [] },
    });
    await expect(
      store.execute(request("todo_delete", { id: 1 })),
    ).resolves.toEqual({
      status: "succeeded",
      operation: "todo_delete",
      id: 1,
    });
    await expect(
      store.execute(request("todo_read", { id: 1 })),
    ).resolves.toMatchObject({
      status: "failed",
      operation: "todo_read",
    });
  });

  test("uses the source reference when the Owner worktree is the repository", async () => {
    const store = new OwnerTodoStore(documentStore);
    const sourceRequest = {
      ...request("todo_create", {
        title: "Source task",
        docs: [join(repoRoot, "source.md")],
      }),
      worktreePath: repoRoot,
    };

    await store.execute(sourceRequest);
    await expect(
      store.execute(request("todo_read", { id: 1 })),
    ).resolves.toMatchObject({
      item: { docs: ["./source.md"] },
    });
  });
});
