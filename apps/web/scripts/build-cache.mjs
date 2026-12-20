import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export const BUILD_INPUT_DIRECTORIES = [
  "apps/web/src",
  "apps/web/public",
  "packages/shared/src",
  "prompts/profiles/owners",
  "prompts/seeds/workers",
];

export const BUILD_INPUT_FILES = [
  "package.json",
  "apps/web/package.json",
  "apps/web/index.html",
  "apps/web/vite.config.ts",
  "apps/web/tsconfig.json",
  "apps/web/tsconfig.app.json",
  "apps/web/tsconfig.node.json",
  "packages/shared/tsconfig.json",
  "apps/web/scripts/build-cache.mjs",
  "apps/web/scripts/build-if-needed.mjs",
  "packages/shared/package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
];

async function walkFiles(directory, relativeDirectory = "") {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }

  const files = [];
  for (const entry of entries) {
    const relativePath = join(relativeDirectory, entry.name);
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(fullPath, relativePath)));
    } else if (entry.isFile()) {
      files.push(relativePath.split(sep).join("/"));
    }
  }
  return files;
}

async function environmentFiles(rootDirectory) {
  const webRoot = resolve(rootDirectory, "apps/web");
  let entries;
  try {
    entries = await fs.readdir(webRoot, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name === ".env" || entry.name.startsWith(".env.")),
    )
    .map((entry) => `apps/web/${entry.name}`);
}

function buildEnvironment(environment) {
  return Object.fromEntries(
    Object.entries(environment)
      .filter(
        ([name]) =>
          name === "NODE_ENV" ||
          name === "npm_config_user_agent" ||
          name.startsWith("VITE_"),
      )
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

export async function fingerprintInputs({
  rootDirectory,
  directories = BUILD_INPUT_DIRECTORIES,
  files = BUILD_INPUT_FILES,
  environment = process.env,
  nodeVersion = process.version,
  platform = process.platform,
  architecture = process.arch,
}) {
  const inputFiles = new Set(files);
  for (const directory of directories) {
    const found = await walkFiles(resolve(rootDirectory, directory), directory);
    for (const file of found) inputFiles.add(file);
  }
  for (const file of await environmentFiles(rootDirectory))
    inputFiles.add(file);

  const hash = createHash("sha256");
  for (const file of [...inputFiles].sort()) {
    hash.update(file);
    hash.update("\0");
    hash.update(await fs.readFile(resolve(rootDirectory, file)));
    hash.update("\0");
  }
  hash.update(
    JSON.stringify({
      nodeVersion,
      platform,
      architecture,
      environment: buildEnvironment(environment),
    }),
  );
  return hash.digest("hex");
}

export async function outputManifest(outputDirectory) {
  const files = (await walkFiles(outputDirectory)).sort();
  const manifest = [];
  for (const file of files) {
    const contents = await fs.readFile(join(outputDirectory, file));
    manifest.push({
      path: file,
      hash: createHash("sha256").update(contents).digest("hex"),
    });
  }
  return manifest;
}

export async function hasValidBuildCache({
  cacheFile,
  outputDirectory,
  inputFingerprint,
}) {
  let record;
  try {
    record = JSON.parse(await fs.readFile(cacheFile, "utf8"));
  } catch {
    return false;
  }

  if (
    record?.version !== 1 ||
    record.inputFingerprint !== inputFingerprint ||
    !Array.isArray(record.outputs)
  ) {
    return false;
  }

  const currentOutputs = await outputManifest(outputDirectory);
  return (
    currentOutputs.some((file) => file.path === "index.html") &&
    JSON.stringify(currentOutputs) === JSON.stringify(record.outputs)
  );
}

export async function runCachedBuild({
  cacheFile,
  outputDirectory,
  inputFingerprint,
  build,
}) {
  if (
    await hasValidBuildCache({ cacheFile, outputDirectory, inputFingerprint })
  ) {
    return false;
  }

  await fs.rm(cacheFile, { force: true });
  await build();

  const outputs = await outputManifest(outputDirectory);
  if (!outputs.some((file) => file.path === "index.html")) {
    throw new Error("Web build completed without producing dist/index.html");
  }

  await fs.mkdir(dirname(cacheFile), { recursive: true });
  const temporaryCacheFile = `${cacheFile}.${process.pid}.tmp`;
  try {
    await fs.writeFile(
      temporaryCacheFile,
      JSON.stringify({ version: 1, inputFingerprint, outputs }),
    );
    await fs.rename(temporaryCacheFile, cacheFile);
  } catch (error) {
    await fs.rm(temporaryCacheFile, { force: true });
    throw error;
  }
  return true;
}
