import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILD_INPUT_DIRECTORIES,
  BUILD_INPUT_FILES,
  fingerprintInputs,
  runCachedBuild,
} from "./build-cache.mjs";

const webRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const workspaceRoot = resolve(webRoot, "../..");
const cacheFile = resolve(
  webRoot,
  "node_modules/.cache/ownerflow-start-web.json",
);
const outputDirectory = resolve(webRoot, "dist");

function buildWeb() {
  return new Promise((resolveBuild, rejectBuild) => {
    const child = spawn("pnpm", ["run", "build"], {
      cwd: webRoot,
      stdio: "inherit",
    });
    child.once("error", rejectBuild);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolveBuild();
      } else {
        rejectBuild(
          new Error(`pnpm run build failed (${signal ?? `exit code ${code}`})`),
        );
      }
    });
  });
}

const inputFingerprint = await fingerprintInputs({
  rootDirectory: workspaceRoot,
  directories: BUILD_INPUT_DIRECTORIES,
  files: BUILD_INPUT_FILES,
});
const didBuild = await runCachedBuild({
  cacheFile,
  outputDirectory,
  inputFingerprint,
  build: buildWeb,
});

console.log(
  didBuild
    ? "Web build completed; starting production preview."
    : "Web inputs unchanged; skipping build and starting production preview.",
);
