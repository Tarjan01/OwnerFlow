import { createCoordinatorServer } from "../server";
import {
  mkdtemp,
  writeFile,
  mkdir,
  readdir,
  readFile,
  rm,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const model = process.env.OWNERFLOW_MODEL;
assert(model && process.env.OWNERFLOW_RUNTIME === "native");
const root = await mkdtemp(join(tmpdir(), "ownerflow-native-"));
const repoPath = join(root, "fixture");
const data = join(root, "data");
process.env.OWNERFLOW_DATA_DIR = data;
await mkdir(repoPath);
const marker = randomUUID().slice(0, 8);
await writeFile(
  join(repoPath, "sample.ts"),
  "export const fixtureCode = '" + marker + "'\n",
);
for (const args of [
  ["init", "-b", "main"],
  ["add", "sample.ts"],
  [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-m",
    "Fixture",
  ],
])
  execFileSync("git", args, { cwd: repoPath, stdio: "ignore" });
async function boot() {
  const server = await createCoordinatorServer({ host: "127.0.0.1", port: 0 });
  await server.runtime.start();
  return server;
}
let server = await boot();
async function api(path: string, body?: object) {
  const response = await fetch(
    server.url + "/api/" + path,
    body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const result = await response.json();
  if (!response.ok)
    throw new Error(path + " " + JSON.stringify(result).slice(0, 400));
  return result;
}
async function waitForReply(threadId: string, count: number) {
  const directory = join(data, "native");
  let previous = "";
  for (let index = 0; index < 200; index++) {
    await delay(1000);
    const files = (await readdir(directory)).filter((file) =>
      file.endsWith(".json"),
    );
    const sessions = await Promise.all(
      files.map(async (file) =>
        JSON.parse(await readFile(join(directory, file), "utf8")),
      ),
    );
    const summary = JSON.stringify(
      sessions.map((session) =>
        session.turns.map(
          (turn: {
            status: string;
            error?: unknown;
            items: Array<{
              text?: string;
              tool?: string;
              status?: string;
              result?: { content: { text: string }[] };
            }>;
          }) => [
            turn.status,
            turn.error,
            ...turn.items.map(
              (item) =>
                item.text?.slice(0, 120) ??
                (item.tool
                  ? item.tool + " " + item.result?.content[0].text.slice(0, 180)
                  : "input"),
            ),
          ],
        ),
      ),
    );
    if (previous !== summary) {
      console.log(summary.slice(-1300));
      previous = summary;
    }
    if (summary.includes('"failed"')) throw new Error("Native turn failed");
    const owner = sessions.find((session) => session.id === threadId);
    if (
      owner.turns.length >= count &&
      owner.turns.at(-1).status === "completed"
    ) {
      assert(owner.turns.at(-1).items.at(-1).text.includes(marker));
      assert.equal(files.length, 2);
      assert(summary.includes("artifact_submit"));
      return;
    }
  }
  throw new Error("Timed out");
}
try {
  const inspection = await api("repositories/inspect", { repoPath });
  const { project } = await api("projects/import", {
    repoPath,
    projectName: "Native fixture",
    canonicalRoot: inspection.canonicalRoot,
    expectedHead: inspection.currentHead,
  });
  const { owner } = await api("projects/" + project.id + "/owners", {
    clientCreateOwnerId: randomUUID(),
    name: "Native Owner",
    model,
    effort: "medium",
    prompt: "Delegate research requests promptly.",
    worktree: { kind: "new" },
  });
  const send = (body: string) =>
    api("owners/" + owner.id + "/messages", {
      body,
      clientUserMessageId: randomUUID(),
    });
  await send(
    "Call create_worker once. Ask it to read sample.ts and submit a Markdown artifact with fixtureCode via artifact_submit, then include that value in its final reply. End this first turn with DISPATCHED. When the automatic Worker report arrives, reply with the exact fixtureCode only.",
  );
  await waitForReply(owner.threadId, 2);
  await server.close();
  server = await boot();
  await send("Repeat the fixtureCode from the earlier report, no tools.");
  await waitForReply(owner.threadId, 3);
  console.log("Native collaboration and restart passed");
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
