import { expect, test, vi } from "vitest";
import {
  buildRequest,
  parseCliArgs,
  runDisposableScenario,
  type CliHttpResponse,
} from "./cli";

function response(body: unknown): CliHttpResponse {
  return { status: 200, body, rawBody: JSON.stringify(body) };
}

test("create-owner CLI sends the new-worktree choice", () => {
  const request = buildRequest(
    parseCliArgs([
      "create-owner",
      "--project",
      "project-a",
      "--model",
      "gpt-6.1-sol",
      "--name",
      "Backend Owner",
      "--prompt",
      "Owner profile",
    ]),
    () => "create-owner-id",
  );

  expect(request.body).toMatchObject({
    clientCreateOwnerId: "create-owner-id",
    worktree: { kind: "new" },
  });
});

test("disposable scenario creates its Owner with the new-worktree choice", async () => {
  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  const scenarioRoot =
    "/home/yosame/Desktop/experimental/ownerflow-cli-scenario-test";
  const runGit = vi.fn(async () => {});
  const result = await runDisposableScenario("http://coordinator", {
    makeTempDirectory: async () => scenarioRoot,
    removePath: async () => {},
    writeFile: async () => {},
    runGit,
    sleep: async () => {},
    output: { write: () => {} },
    request: async (method, path, body) => {
      requests.push({ method, path, body });
      if (path === "/api/repositories/inspect") {
        return response({ canonicalRoot: scenarioRoot, currentHead: "head-a" });
      }
      if (path === "/api/projects/import") {
        return response({ project: { id: "project-a" } });
      }
      if (path === "/api/state" && requests.length === 3) {
        return response({
          state: {
            runtime: {
              modelCatalog: {
                models: [
                  {
                    model: "gpt-6.1-sol",
                    defaultReasoningEffort: "medium",
                  },
                ],
              },
            },
          },
        });
      }
      if (path.startsWith("/api/projects/project-a/owners")) {
        return response({ owner: { id: "owner-a" } });
      }
      if (path === "/api/state") {
        return response({
          state: {
            projects: [{ agents: [{ id: "owner-a", status: "Idle" }] }],
          },
        });
      }
      return response({});
    },
  });

  expect(result).toBe(0);
  expect(runGit).toHaveBeenCalled();
  expect(
    requests.find(({ path }) => path === "/api/projects/project-a/owners")
      ?.body,
  ).toMatchObject({ worktree: { kind: "new" } });
});
