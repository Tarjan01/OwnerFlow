import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, vi, afterEach } from "vitest";
import { NativeRuntime } from "./native";
import { workspaceRead } from "./tools";
import { ResponsesProvider } from "./provider";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
test("read tools confine paths and reject escaping links", async () => {
  const root = await mkdtemp(join(tmpdir(), "native-read-"));
  try {
    const cwd = join(root, "work");
    await mkdir(cwd);
    await writeFile(join(root, "outside"), "external");
    await symlink(join(root, "outside"), join(cwd, "link"));
    await writeFile(join(cwd, "file"), "content");
    expect(await workspaceRead(cwd, "file")).toBe("content");
    for (const path of ["../outside", "link"])
      await expect(workspaceRead(cwd, path)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("abort while streaming and resume interrupted history", async () => {
  const root = await mkdtemp(join(tmpdir(), "native-turn-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", root);
  const onNotification = vi.fn();
  const make = () =>
    new NativeRuntime(
      {
        onNotification,
        onRequest: vi.fn(),
        onExit: vi.fn(),
        onProtocolError: vi.fn(),
      },
      { OWNERFLOW_BASE_URL: "http://localhost:8888", OWNERFLOW_MODEL: "test" },
    );
  const generate = vi
    .spyOn(ResponsesProvider.prototype, "generate")
    .mockImplementation(async (_request, signal, delta) => {
      delta("partial");
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    });
  try {
    const runtime = make();
    await runtime.initialize();
    const { thread } = await runtime.request<{ thread: { id: string } }>(
      "thread/start",
      { cwd: root, sandbox: "read-only" },
    );
    const threadId = thread.id;
    const { turn } = await runtime.request<{ turn: { id: string } }>(
      "turn/start",
      { threadId, input: [{ type: "text", text: "hello" }] },
    );
    await vi.waitFor(() => expect(generate).toHaveBeenCalled());
    await runtime.request("turn/interrupt", { threadId, turnId: turn.id });
    await runtime.waitForExit();
    expect(onNotification.mock.calls.map(([event]) => event.method)).toContain(
      "item/agentMessage/delta",
    );
    expect(
      await make().request("thread/resume", { threadId, cwd: root }),
    ).toMatchObject({ thread: { turns: [{ status: "interrupted" }] } });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
