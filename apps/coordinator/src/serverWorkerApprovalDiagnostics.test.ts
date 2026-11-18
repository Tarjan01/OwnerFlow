import type {
  DiagnosticsRecord,
  WorkerApprovalRenderDiagnostic,
} from "@ownerflow/shared";
import { expect, test } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { CoordinatorLogger } from "./diagnostics/logger";
import { createCoordinatorServer } from "./server";

async function startServer(records: DiagnosticsRecord[]) {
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
  return createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => {},
    logger: new CoordinatorLogger({
      writeLine: async (_path, line) => {
        records.push(JSON.parse(line) as DiagnosticsRecord);
      },
    }),
  });
}

test("records bounded Worker approval render diagnostics", async () => {
  const records: DiagnosticsRecord[] = [];
  const server = await startServer(records);
  const diagnostic: WorkerApprovalRenderDiagnostic = {
    projectId: "project-1",
    agentId: "worker-1",
    conversationId: "conversation-1",
    activeTurnId: "turn-1",
    agentStatus: "Action required",
    actionId: "0",
    actionStatus: "pending",
    overlay: true,
    visible: true,
    acceptButtonCount: 1,
  };

  try {
    const response = await fetch(
      server.url + "/api/diagnostics/worker-approval-render",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(diagnostic),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: true });
    const uiRecords = records.filter(
      (record) => record.event === "ui.worker-approval-render",
    );
    expect(uiRecords).toHaveLength(1);
    expect(uiRecords[0]).toMatchObject({
      severity: "info",
      component: "server",
      event: "ui.worker-approval-render",
      projectId: "project-1",
      ownerId: "worker-1",
      turnId: "turn-1",
      itemId: "0",
      category: "ui",
      detail:
        "conversation=conversation-1 agentStatus=Action required actionStatus=pending overlay=true visible=true acceptButtons=1",
    });
    expect(JSON.stringify(uiRecords)).not.toContain("command");
  } finally {
    await server.close();
  }
});

test("rejects malformed Worker approval render diagnostics", async () => {
  const records: DiagnosticsRecord[] = [];
  const server = await startServer(records);

  try {
    const response = await fetch(
      server.url + "/api/diagnostics/worker-approval-render",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: "project-1" }),
      },
    );

    expect(response.status).toBe(400);
    expect(
      records.filter((record) => record.event === "ui.worker-approval-render"),
    ).toHaveLength(0);
  } finally {
    await server.close();
  }
});
