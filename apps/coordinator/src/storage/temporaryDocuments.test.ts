import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { TemporaryDocumentStore } from "./temporaryDocuments";

let dataRoot: string | undefined;

afterEach(async () => {
  if (dataRoot) {
    await rm(dataRoot, { recursive: true, force: true });
    dataRoot = undefined;
  }
});

test("isolates Owner and Worker directories and removes their matching scopes", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-temporary-documents-"));
  const store = new TemporaryDocumentStore(dataRoot);
  const ownerDirectory = await store.prepareOwnerDirectory(
    "project-a",
    "owner-a",
  );
  const workerDirectory = await store.prepareWorkerDirectory(
    "project-a",
    "owner-a",
    "worker-a",
  );
  const otherWorkerDirectory = await store.prepareWorkerDirectory(
    "project-a",
    "owner-a",
    "worker-b",
  );
  const artifactPath = join(
    store.ownerRoot("project-a", "owner-a"),
    "artifacts",
    "staging",
    "worker-a",
    "draft.md",
  );
  await mkdir(join(artifactPath, ".."), { recursive: true });
  await writeFile(artifactPath, "artifact draft", "utf8");
  expect(ownerDirectory).toBe(
    join(
      dataRoot,
      "projects",
      "project-a",
      "temporary-documents",
      "owners",
      "owner-a",
      "owner",
    ),
  );
  expect(workerDirectory).toBe(
    join(
      dataRoot,
      "projects",
      "project-a",
      "temporary-documents",
      "owners",
      "owner-a",
      "workers",
      "worker-a",
    ),
  );
  const ownerFile = join(ownerDirectory, "checkpoint.md");
  const workerFile = join(workerDirectory, "checkpoint.md");
  await writeFile(ownerFile, "owner checkpoint", "utf8");
  await writeFile(workerFile, "worker checkpoint", "utf8");

  await store.removeWorkerDirectory("project-a", "owner-a", "worker-a");

  await expect(access(workerFile)).rejects.toThrow();
  await expect(access(ownerFile)).resolves.toBeUndefined();
  await expect(access(otherWorkerDirectory)).resolves.toBeUndefined();

  await store.removeOwnerRoot("project-a", "owner-a");

  await expect(access(ownerDirectory)).rejects.toThrow();
  await expect(access(otherWorkerDirectory)).rejects.toThrow();
  await expect(access(artifactPath)).rejects.toThrow();
});

test("rejects path separators in identity segments", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-temporary-documents-"));
  const store = new TemporaryDocumentStore(dataRoot);

  await expect(
    store.prepareWorkerDirectory("project-a", "owner-a", "../worker-b"),
  ).rejects.toThrow("Worker ID is not a safe path segment");
});
