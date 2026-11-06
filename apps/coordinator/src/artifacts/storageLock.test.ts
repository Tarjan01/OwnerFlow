import { expect, test } from "vitest";
import { ArtifactStorageLock } from "./storageLock";

test("configuration cannot overlap a Worker awakened from the previous configuration", async () => {
  const lock = new ArtifactStorageLock();
  const releaseFirstConfiguration = await lock.acquireConfiguration("project");
  let workerAcquired = false;
  const worker = lock.acquireWorkerCreation("project").then((release) => {
    workerAcquired = true;
    return release;
  });

  releaseFirstConfiguration();
  const releaseSecondConfiguration = await lock.acquireConfiguration("project");
  await Promise.resolve();
  expect(workerAcquired).toBe(false);

  releaseSecondConfiguration();
  const releaseWorker = await worker;
  expect(workerAcquired).toBe(true);
  releaseWorker();
});
