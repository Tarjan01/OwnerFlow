import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const coordinatorPort = Number(
  process.env.OWNERFLOW_COORDINATOR_PORT ?? "8787",
);

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    fs: {
      allow: [repoRoot],
    },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:" + coordinatorPort,
        ws: true,
        configure(proxy) {
          proxy.on("proxyRes", (upstream, request, response) => {
            if (request.url?.split("?")[0] === "/api/events") {
              // Signal an upstream SSE abort to EventSource so it reconnects.
              upstream.once("aborted", () => response.destroy());
            }
          });
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.ts",
  },
});
