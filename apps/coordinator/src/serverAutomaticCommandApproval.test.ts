import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";

let server: Awaited<ReturnType<typeof createCoordinatorServer>> | undefined;
let dataDir: string;
let previousDataDir: string | undefined;

const transport: AppServerTransport = {
  initialize: async () => ({}),
  request: async <T = unknown>(method: string) =>
    (method === "account/read"
      ? { account: { type: "apiKey" }, requiresOpenaiAuth: true }
      : { data: [] }) as T,
  notify: async () => {},
  respond: async () => {},
  reject: async () => {},
  stop: () => {},
};

async function startServer() {
  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => {},
  });
  return server;
}

async function requestJson(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const response = await fetch(url, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  return { status: response.status, body: await response.json() };
}

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ownerflow-command-approval-http-"));
  previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataDir;
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (previousDataDir === undefined) {
    delete process.env.OWNERFLOW_DATA_DIR;
  } else {
    process.env.OWNERFLOW_DATA_DIR = previousDataDir;
  }
  await rm(dataDir, { recursive: true, force: true });
});

test("settings endpoint updates runtime mode, preserves rules, and restarts Off", async () => {
  const firstServer = await startServer();
  const settingsUrl = firstServer.url + "/api/settings";
  const modeUrl = firstServer.url + "/api/settings/command-approval-mode";
  const rulesUrl = firstServer.url + "/api/settings/approval-rules";

  const initialSettings = await requestJson(settingsUrl, "GET");
  expect(initialSettings).toMatchObject({
    status: 200,
    body: { settings: { automaticCommandApproval: { mode: "off" } } },
  });

  const rules = [
    {
      id: "always-ask-danger",
      kind: "command",
      pattern: "^danger$",
      decision: "manual",
      reason: "Keep this command manual",
    },
  ];
  expect(await requestJson(rulesUrl, "PUT", { rules })).toMatchObject({
    status: 200,
    body: { approvalRules: { rules } },
  });

  const timed = await requestJson(modeUrl, "PUT", {
    mode: "timed",
    hours: 1.5,
  });
  expect(timed.status).toBe(200);
  expect(timed.body.automaticCommandApproval).toMatchObject({ mode: "timed" });
  expect(
    Date.parse(timed.body.automaticCommandApproval.expiresAt),
  ).toBeGreaterThan(Date.now());
  expect(
    await requestJson(modeUrl, "PUT", { mode: "timed", hours: 1e100 }),
  ).toMatchObject({ status: 400 });
  expect(await requestJson(settingsUrl, "GET")).toMatchObject({
    status: 200,
    body: {
      settings: {
        automaticCommandApproval: timed.body.automaticCommandApproval,
      },
    },
  });

  expect(
    await requestJson(modeUrl, "PUT", { mode: "until-disabled" }),
  ).toMatchObject({
    status: 200,
    body: { automaticCommandApproval: { mode: "until-disabled" } },
  });
  expect(await requestJson(modeUrl, "PUT", { mode: "off" })).toMatchObject({
    status: 200,
    body: { automaticCommandApproval: { mode: "off" } },
  });
  expect(
    await requestJson(modeUrl, "PUT", { mode: "timed", hours: 0 }),
  ).toMatchObject({
    status: 400,
  });

  await firstServer.close();
  server = undefined;
  const restartedServer = await startServer();
  const restartedSettings = await requestJson(
    restartedServer.url + "/api/settings",
    "GET",
  );
  expect(restartedSettings).toMatchObject({
    status: 200,
    body: {
      settings: {
        automaticCommandApproval: { mode: "off" },
        approvalRules: { rules },
      },
    },
  });
});
