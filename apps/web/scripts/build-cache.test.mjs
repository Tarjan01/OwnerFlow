import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fingerprintInputs, runCachedBuild } from "./build-cache.mjs";

let fixtureDirectory;

async function createFixture() {
  fixtureDirectory = await mkdtemp(join(tmpdir(), "ownerflow-web-build-"));
  return fixtureDirectory;
}

async function writeOutput(outputDirectory, assetContents = "asset") {
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(join(outputDirectory, "index.html"), "<html></html>");
  await writeFile(join(outputDirectory, "assets.js"), assetContents);
}

afterEach(async () => {
  if (fixtureDirectory)
    await rm(fixtureDirectory, { recursive: true, force: true });
  fixtureDirectory = undefined;
});

describe("web build cache", () => {
  it("fingerprints content and detects added and deleted files", async () => {
    const rootDirectory = await createFixture();
    await mkdir(join(rootDirectory, "src"), { recursive: true });
    await writeFile(
      join(rootDirectory, "src/main.ts"),
      "export const value = 1;",
    );
    const options = {
      rootDirectory,
      directories: ["src"],
      files: [],
      environment: {},
      nodeVersion: "node-fixture",
      platform: "fixture",
      architecture: "fixture",
    };

    const initial = await fingerprintInputs(options);
    expect(await fingerprintInputs(options)).toBe(initial);

    await writeFile(
      join(rootDirectory, "src/main.ts"),
      "export const value = 2;",
    );
    const changed = await fingerprintInputs(options);
    expect(changed).not.toBe(initial);

    await writeFile(
      join(rootDirectory, "src/extra.ts"),
      "export const extra = true;",
    );
    const added = await fingerprintInputs(options);
    expect(added).not.toBe(changed);

    await rm(join(rootDirectory, "src/extra.ts"));
    expect(await fingerprintInputs(options)).toBe(changed);
  });

  it("reuses only complete output and rebuilds when an artifact is missing", async () => {
    const rootDirectory = await createFixture();
    const outputDirectory = join(rootDirectory, "dist");
    const cacheFile = join(rootDirectory, "cache", "build.json");
    let buildCount = 0;
    const build = async () => {
      buildCount += 1;
      await writeOutput(outputDirectory);
    };

    expect(
      await runCachedBuild({
        cacheFile,
        outputDirectory,
        inputFingerprint: "same-inputs",
        build,
      }),
    ).toBe(true);
    expect(
      await runCachedBuild({
        cacheFile,
        outputDirectory,
        inputFingerprint: "same-inputs",
        build,
      }),
    ).toBe(false);
    expect(buildCount).toBe(1);

    await rm(join(outputDirectory, "assets.js"));
    expect(
      await runCachedBuild({
        cacheFile,
        outputDirectory,
        inputFingerprint: "same-inputs",
        build,
      }),
    ).toBe(true);
    expect(buildCount).toBe(2);
  });

  it("invalidates a previous marker before a failed build", async () => {
    const rootDirectory = await createFixture();
    const outputDirectory = join(rootDirectory, "dist");
    const cacheFile = join(rootDirectory, "cache", "build.json");
    await runCachedBuild({
      cacheFile,
      outputDirectory,
      inputFingerprint: "old-inputs",
      build: () => writeOutput(outputDirectory),
    });

    await expect(
      runCachedBuild({
        cacheFile,
        outputDirectory,
        inputFingerprint: "new-inputs",
        build: async () => {
          throw new Error("fixture build failed");
        },
      }),
    ).rejects.toThrow("fixture build failed");
    await expect(readFile(cacheFile)).rejects.toMatchObject({ code: "ENOENT" });

    let retryCount = 0;
    expect(
      await runCachedBuild({
        cacheFile,
        outputDirectory,
        inputFingerprint: "old-inputs",
        build: async () => {
          retryCount += 1;
          await writeOutput(outputDirectory);
        },
      }),
    ).toBe(true);
    expect(retryCount).toBe(1);
  });
});
