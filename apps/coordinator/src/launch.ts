import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { getRecord, getString } from "./support/json";
import { NativeRuntime } from "./runtime/native";

function settings(path: string, defaults: Record<string, string>) {
  if (!existsSync(path))
    writeFileSync(path, JSON.stringify(defaults, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
  try {
    const values = getRecord(JSON.parse(readFileSync(path, "utf8")));
    if (
      values &&
      Object.values(values).every((value) => typeof value === "string")
    )
      return values as Record<string, string>;
  } catch {}
  throw new Error("请检查 JSON 配置 " + path);
}

export function loadConfig(env: NodeJS.ProcessEnv) {
  const root = env.OWNERFLOW_HOME || join(homedir(), ".ownerflow");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const config = settings(join(root, "config"), {
    base_url: "https://api.openai.com/v1",
    model: "gpt-5",
  });
  const auth = settings(join(root, "auth.json"), { OPENAI_API_KEY: "" });
  const base = env.OWNERFLOW_BASE_URL || config.base_url;
  const key =
    env.OWNERFLOW_API_KEY ||
    (base === config.base_url ? auth.OPENAI_API_KEY : "");
  if (!base || !(env.OWNERFLOW_MODEL || config.model))
    throw new Error("请在 " + root + "/config 设置 base_url 和 model");
  if (
    !key &&
    !["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname)
  )
    throw new Error("请在 " + root + "/auth.json 设置 OPENAI_API_KEY");
  return {
    ...env,
    OWNERFLOW_RUNTIME: "native",
    OWNERFLOW_BASE_URL: base,
    OWNERFLOW_API_KEY: key,
    OWNERFLOW_MODEL: env.OWNERFLOW_MODEL || config.model,
    OWNERFLOW_WORKER_MODEL: env.OWNERFLOW_WORKER_MODEL || config.worker_model,
  };
}

async function chat(env: ReturnType<typeof loadConfig>) {
  let streamed = false;
  let failed = false;
  const runtime = new NativeRuntime(
    {
      onNotification(event) {
        const params = getRecord(event.params);
        const item = getRecord(params?.item);
        if (event.method === "item/agentMessage/delta") {
          streamed = true;
          process.stdout.write(String(params?.delta));
        }
        if (
          event.method === "item/completed" &&
          item?.type === "agentMessage"
        ) {
          console.log(streamed ? "" : item.text);
          streamed = false;
        }
        if (event.method === "turn/completed") {
          const turn = getRecord(params?.turn);
          if (turn?.status === "failed") {
            failed = true;
            console.error(
              getString(getRecord(turn.error)?.message) || "模型调用失败",
            );
          }
          if (turn?.status === "interrupted") console.error("\n已中断");
        }
      },
      onRequest(event) {
        const params = getRecord(event.params);
        const id = String(event.id);
        if (!process.stdin.isTTY) {
          void runtime.reject(id);
          return;
        }
        lines.question(
          String(params?.command) + "\n允许本次操作？[y/N] ",
          (answer) => {
            void runtime
              .respond(id, {
                decision: answer.trim() === "y" ? "accept" : "decline",
              })
              .catch(() => {});
          },
        );
      },
      onProtocolError: console.error,
      onExit() {},
    },
    env,
  );
  await runtime.initialize();
  const { thread } = await runtime.request<{ thread: { id: string } }>(
    "thread/start",
    {
      cwd: process.cwd(),
      sandbox: "workspace-write",
      developerInstructions:
        "You are OwnerFlow CLI. Help the user in the current workspace.",
    },
  );
  const lines = createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "> ",
  });
  let busy = false;
  const interrupt = () => {
    if (busy) runtime.stop();
    else lines.close();
  };
  process.on("SIGINT", interrupt);
  lines.on("SIGINT", interrupt);
  if (process.stdin.isTTY) {
    console.log(
      "OwnerFlow · " +
        env.OWNERFLOW_MODEL +
        " · " +
        process.cwd() +
        " · /exit 退出",
    );
    lines.prompt();
  }
  try {
    for await (const raw of lines) {
      const text = raw.trim();
      if (text === "/exit" || text === "/quit") break;
      if (text === "/context") {
        const info = await runtime.request<{
          thread: { snapshots?: unknown[] };
        }>("thread/read", { threadId: thread.id });
        console.log(JSON.stringify(info.thread.snapshots ?? [], null, 2));
      } else if (text) {
        busy = true;
        streamed = false;
        await runtime.request(
          text === "/compact" ? "thread/compact/start" : "turn/start",
          {
            threadId: thread.id,
            input: [{ type: "text", text }],
          },
        );
        await runtime.waitForExit();
        busy = false;
      }
      if (process.stdin.isTTY) lines.prompt();
    }
    if (failed && !process.stdin.isTTY) process.exitCode = 1;
  } finally {
    process.off("SIGINT", interrupt);
    lines.close();
    runtime.stop();
  }
}

export async function launch(
  args: string[],
  web: (url: string) => Promise<{ close(): Promise<void> }>,
) {
  if (
    args.length > 1 ||
    (args.length && !["web", "--web", "--help", "-h"].includes(args[0]))
  )
    throw new Error("用法 ownerflow [web]");
  if (["-h", "--help"].includes(args[0])) {
    console.log(
      "ownerflow       当前目录对话\nownerflow web   启动 Web 与 Coordinator\n~/.ownerflow/config 和 auth.json",
    );
    return;
  }
  process.env.OWNERFLOW_RUNTIME = "native";
  const env = loadConfig(process.env);
  if (!args.length) return chat(env);
  const { createCoordinatorServer } = await import("./server");
  const backend = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    appServerEnv: env,
  });
  try {
    await backend.runtime.start();
    const frontend = await web(backend.url);
    try {
      await new Promise<void>((resolve) => {
        process.once("SIGINT", () => resolve());
        process.once("SIGTERM", () => resolve());
      });
    } finally {
      await frontend.close();
    }
  } finally {
    await backend.close();
  }
}
