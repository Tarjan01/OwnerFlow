#!/usr/bin/env node
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
const requireCoordinator = createRequire(
  new URL("./apps/coordinator/package.json", import.meta.url),
);
const { register } = await import(
  pathToFileURL(requireCoordinator.resolve("tsx/esm/api")).href
);
register();
async function web(url) {
  const root = fileURLToPath(new URL("./apps/web/", import.meta.url));
  const { createServer } =
    await import("./apps/web/node_modules/vite/dist/node/index.js");
  process.env.OWNERFLOW_COORDINATOR_PORT = new URL(url).port;
  const frontend = await createServer({
    root,
    server: { host: "127.0.0.1", open: true },
  });
  try {
    await frontend.listen();
    frontend.printUrls();
  } catch (error) {
    await frontend.close();
    throw error;
  }
  return frontend;
}
try {
  const { launch } = await import("./apps/coordinator/src/launch.ts");
  await launch(process.argv.slice(2), web);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
