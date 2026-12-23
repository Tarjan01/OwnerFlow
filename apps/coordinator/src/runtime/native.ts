import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import type { AppServerHandlers } from "../app-server/client";
import type { AppServerTransport } from "../coordinator";
import { getOwnerFlowDataDir } from "../storage/persistence";
import { getRecord, getString, type JsonRecord } from "../support/json";
import { NativeTools, workspaceRead } from "./tools";
import { ResponsesProvider } from "./provider";

interface Turn {
  id: string;
  status: "inProgress" | "completed" | "failed" | "interrupted";
  items: JsonRecord[];
  error?: { message: string };
  usage: JsonRecord[];
  model: string;
  effort: string;
}
interface Session {
  id: string;
  cwd: string;
  developerInstructions: string;
  turns: Turn[];
}
interface Live {
  session: Session;
  tools: NativeTools;
  active?: AbortController;
}

function userMessage(input: unknown) {
  if (
    !Array.isArray(input) ||
    !input.length ||
    input.some((part) => part.type !== "text" || typeof part.text !== "string")
  )
    throw new Error("Native supports text input only");
  return {
    id: randomUUID(),
    type: "userMessage",
    content: input.map((part) => ({ type: "text", text: String(part.text) })),
  };
}
function history(session: Session) {
  const input: JsonRecord[] = [];
  let length = 0;
  for (const turn of session.turns.slice(-32).reverse()) {
    const messages: JsonRecord[] = [];
    for (const item of turn.items) {
      if (item.type === "userMessage" && Array.isArray(item.content))
        messages.push({
          role: "user",
          content: item.content.map((part) => part.text).join("\n"),
        });
      if (item.type === "agentMessage" && item.text)
        messages.push({ role: "assistant", content: item.text });
    }
    length += JSON.stringify(messages).length;
    if (length > 64000 && input.length) break;
    input.unshift(...messages);
  }
  return input;
}

export class NativeRuntime implements AppServerTransport {
  private readonly sessions = new Map<string, Live>();
  private readonly jobs = new Set<Promise<void>>();
  private readonly directory = join(getOwnerFlowDataDir(), "native");
  private readonly provider: ResponsesProvider;
  private readonly models: string[];
  private trusted = new Set<string>();
  constructor(
    private handlers: AppServerHandlers,
    env: NodeJS.ProcessEnv,
  ) {
    if (!env.OWNERFLOW_MODEL || !env.OWNERFLOW_BASE_URL)
      throw new Error(
        "Set OWNERFLOW_MODEL and OWNERFLOW_BASE_URL for native mode",
      );
    this.models = [
      ...new Set([
        env.OWNERFLOW_MODEL,
        env.OWNERFLOW_WORKER_MODEL || env.OWNERFLOW_MODEL,
      ]),
    ];
    this.provider = new ResponsesProvider(
      env.OWNERFLOW_BASE_URL,
      env.OWNERFLOW_API_KEY,
    );
  }
  async initialize() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    return {};
  }
  async notify() {}
  async respond() {
    throw new Error("No native approval pending");
  }
  async reject() {
    throw new Error("No native approval pending");
  }
  stop() {
    for (const live of this.sessions.values()) live.active?.abort();
  }
  async waitForExit() {
    await Promise.allSettled(this.jobs);
  }
  private path(id: string) {
    if (!/^native-[a-f0-9-]{36}$/.test(id))
      throw new Error("Not a native session");
    return join(this.directory, id + ".json");
  }
  private save(session: Session) {
    const path = this.path(session.id);
    const temp = path + "." + randomUUID();
    writeFileSync(temp, JSON.stringify(session), { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  }
  private load(id: string): Session {
    const session = JSON.parse(readFileSync(this.path(id), "utf8")) as Session;
    if (session.id !== id) throw new Error("Invalid session");
    const turn = session.turns.at(-1);
    if (turn?.status === "inProgress") {
      turn.status = "interrupted";
      turn.error = {
        message:
          "Coordinator restarted. Check unfinished tool effects before retrying.",
      };
      this.save(session);
    }
    return session;
  }
  async request<T = unknown>(method: string, params: unknown): Promise<T> {
    return (await this.dispatch(method, getRecord(params) ?? {})) as T;
  }
  private async dispatch(method: string, params: JsonRecord) {
    const id = String(params.threadId);
    const live = this.sessions.get(id);
    switch (method) {
      case "account/read":
        return { requiresOpenaiAuth: false };
      case "model/list":
        return {
          data: this.models.map((model, index) => ({
            id: model,
            model,
            displayName: model,
            description: "OwnerFlow Native · read only",
            hidden: false,
            isDefault: index === 0,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: ["low", "medium", "high"].map(
              (reasoningEffort) => ({
                reasoningEffort,
                description: reasoningEffort,
              }),
            ),
          })),
        };
      case "config/value/write": {
        const match = /^projects\."(.+)"\.trust_level$/.exec(
          String(params.keyPath),
        );
        if (!match || params.value !== "trusted")
          throw new Error("Unsupported native setting");
        this.trusted.add(match[1]);
        return {};
      }
      case "config/read":
        return {
          config: {
            model: this.models[0],
            projects: Object.fromEntries(
              [...this.trusted].map((root) => [
                root,
                { trust_level: "trusted" },
              ]),
            ),
          },
          origins: {},
        };
      case "skills/list":
      case "mcpServerStatus/list":
        return { data: [] };
      case "thread/start":
      case "thread/resume":
      case "thread/read": {
        const session: Session =
          method === "thread/start"
            ? {
                id: "native-" + randomUUID(),
                cwd: String(params.cwd),
                developerInstructions:
                  getString(params.developerInstructions) ?? "",
                turns: [],
              }
            : (live?.session ?? this.load(id));
        if (method !== "thread/read" && !live?.active) {
          if (params.cwd && session.cwd !== params.cwd)
            throw new Error("Native workspace changed");
          const tools = new NativeTools(session.cwd, params, this.models);
          await tools.prepare();
          if (method === "thread/start") this.save(session);
          this.sessions.set(session.id, { session, tools });
        }
        return {
          thread: {
            ...session,
            status: { type: live?.active ? "active" : "idle" },
          },
          cwd: session.cwd,
          sandbox:
            params.sandbox === "workspace-write"
              ? { type: "workspaceWrite", writableRoots: [session.cwd] }
              : { type: "readOnly" },
        };
      }
      case "thread/unsubscribe":
      case "thread/delete":
        if (live?.active) throw new Error("Turn still active");
        if (method === "thread/delete") unlinkSync(this.path(id));
        this.sessions.delete(id);
        return {};
    }
    if (!live) throw new Error("Native thread must be resumed");
    const session = live.session;
    const current = session.turns.at(-1);
    if (method === "turn/start") {
      if (live.active) throw new Error("Turn still active");
      const model = getString(params.model) ?? this.models[0];
      if (!this.models.includes(model)) throw new Error("Unknown native model");
      const turn: Turn = {
        id: randomUUID(),
        status: "inProgress",
        items: [userMessage(params.input)],
        model,
        effort: getString(params.effort) ?? "medium",
        usage: [],
      };
      session.turns.push(turn);
      try {
        this.save(session);
      } catch (error) {
        session.turns.pop();
        throw error;
      }
      const controller = new AbortController();
      live.active = controller;
      const job = new Promise<void>((resolve) => setImmediate(resolve))
        .then(() => this.run(live, turn, controller.signal))
        .catch(() =>
          this.handlers.onProtocolError("Native session persistence failed"),
        );
      this.jobs.add(job);
      void job.finally(() => this.jobs.delete(job));
      return { turn: structuredClone(turn) };
    }
    if (!current || !live.active || live.active.signal.aborted)
      throw new Error("No active native turn for " + method);
    if (method === "turn/interrupt" && params.turnId === current.id) {
      live.active.abort();
      return {};
    }
    if (method === "turn/steer" && params.expectedTurnId === current.id) {
      const item = userMessage(params.input);
      current.items.push(item);
      this.save(session);
      this.emit(session, current, "item/completed", { item });
      return { turnId: current.id };
    }
    throw new Error("Unsupported native operation or stale turn: " + method);
  }
  private emit(
    session: Session,
    turn: Turn,
    method: string,
    extra: JsonRecord,
  ) {
    this.handlers.onNotification({
      method,
      params: structuredClone({
        threadId: session.id,
        turnId: turn.id,
        ...extra,
      }),
    });
  }
  private async run(live: Live, turn: Turn, signal: AbortSignal) {
    const { session, tools } = live;
    const emit = (method: string, extra: JsonRecord) =>
      this.emit(session, turn, method, extra);
    try {
      emit("turn/started", { turn });
      emit("item/completed", { item: turn.items[0] });
      const rules = await workspaceRead(session.cwd, "AGENTS.md").catch(
        () => "",
      );
      const instructions = [
        session.developerInstructions,
        rules,
        "OwnerFlow Native read-only mode. Use only provided functions. No shell, workspace edits or external browsing. create_worker accepts task and message only. After successful delegation finish this turn immediately. A report arrives automatically. Do not poll or delegate the report again.",
      ].join("\n\n");
      const input = history(session);
      let consumed = turn.items.length;
      for (let step = 0; step < 16; step++) {
        signal.throwIfAborted();
        const item = { id: randomUUID(), type: "agentMessage", text: "" };
        if (JSON.stringify(input).length > 180000)
          throw new Error("Native context limit reached");
        const result = await this.provider.generate(
          {
            model: turn.model,
            reasoning: { effort: turn.effort },
            instructions,
            input,
            tools: tools.definitions,
          },
          signal,
          (delta) => {
            if (signal.aborted) return;
            if (!item.text) emit("item/started", { item });
            item.text += delta;
            emit("item/agentMessage/delta", { itemId: item.id, delta });
          },
        );
        signal.throwIfAborted();
        if (result.usage) turn.usage.push(result.usage);
        if (result.text) {
          item.text = result.text;
          turn.items.push(item);
          emit("item/completed", { item });
          input.push({ role: "assistant", content: item.text });
        }
        for (const call of result.calls) {
          signal.throwIfAborted();
          const activity: JsonRecord = {
            id: randomUUID(),
            type: "mcpToolCall",
            server: "native",
            tool: call.name,
            arguments: {},
            status: "inProgress",
          };
          turn.items.push(activity);
          this.save(session);
          emit("item/started", { item: activity });
          let output: string;
          try {
            const args = getRecord(JSON.parse(call.arguments));
            if (!args) throw new Error("Invalid arguments");
            output = (await tools.invoke(call.name, args, call.call_id)).slice(
              0,
              18000,
            );
            activity.status = "completed";
          } catch (error) {
            output =
              error instanceof Error ? error.message : "Native tool failed";
            activity.status = "failed";
          }
          activity.result = { content: [{ type: "text", text: output }] };
          emit("item/completed", { item: activity });
          this.save(session);
          input.push(call, {
            type: "function_call_output",
            call_id: call.call_id,
            output,
          });
        }
        signal.throwIfAborted();
        const pending = turn.items
          .slice(consumed)
          .filter((entry) => entry.type === "userMessage");
        for (const entry of pending)
          if (Array.isArray(entry.content))
            input.push({
              role: "user",
              content: entry.content.map((part) => part.text).join("\n"),
            });
        consumed = turn.items.length;
        if (!pending.length && !result.calls.length) {
          turn.status = "completed";
          return;
        }
      }
      throw new Error("Native model step limit reached");
    } catch (error) {
      turn.status = signal.aborted ? "interrupted" : "failed";
      if (!signal.aborted)
        turn.error = {
          message:
            error instanceof Error ? error.message : "Native model failed",
        };
    } finally {
      live.active = undefined;
      try {
        this.save(session);
      } finally {
        emit("turn/completed", { turn });
      }
    }
  }
}
