import { editFile, shell, shellAvailable } from "./execution";
import { constants } from "node:fs";
import { open, realpath, readdir, writeFile } from "node:fs/promises";
import {
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
  basename,
  dirname,
} from "node:path";
import { randomUUID } from "node:crypto";
import {
  McpServerSession,
  allowedMcpToolNamesForKind,
  MCP_SERVER_NAME,
} from "../mcpServer";
import { getRecord, getString, type JsonRecord } from "../support/json";

const safeTools = new Set([
  "worker_list",
  "worker_read",
  "worker_send",
  "create_worker",
  "artifact_list",
  "worker_notify_owner",
  "artifact_submit",
  "worker_preset_list",
  "memory_list",
  "todo",
]);
function schema(name: string, description: string, fields: string[]) {
  return {
    name,
    description,
    type: "function",
    strict: false,
    parameters: {
      type: "object",
      properties: Object.fromEntries(
        fields.map((key) => [key, { type: "string" }]),
      ),
      required: fields,
      additionalProperties: false,
    },
  };
}

export async function workspaceRead(cwd: string, path: string, list = false) {
  const root = await realpath(cwd);
  const target = await realpath(resolve(root, path));
  const child = relative(root, target);
  if (
    isAbsolute(child) ||
    child.split(sep).some((part) => part === ".." || part.startsWith("."))
  )
    throw new Error("Outside readable workspace");
  if (list)
    return (await readdir(target, { withFileTypes: true }))
      .filter((entry) => !entry.name.startsWith(".") && !entry.isSymbolicLink())
      .slice(0, 300)
      .map((entry) => entry.name + (entry.isDirectory() ? "/" : ""))
      .join("\n");
  const file = await open(
    target,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error("Expected regular file");
    const buffer = Buffer.alloc(16384);
    const { bytesRead } = await file.read(buffer);
    const text = buffer.toString("utf8", 0, bytesRead);
    if (text.includes("\0")) throw new Error("Binary file");
    return text + (stat.size > bytesRead ? "\n[truncated]" : "");
  } finally {
    await file.close();
  }
}

export class NativeTools {
  private session?: McpServerSession;
  private staging?: string;
  readonly writable: boolean;
  readonly definitions: JsonRecord[] = [
    schema(
      "read_file",
      "Read a UTF-8 file under the workspace (first 16 KiB).",
      ["path"],
    ),
    schema("list_files", "List one directory, starting at .", ["path"]),
  ];
  constructor(
    private cwd: string,
    params: JsonRecord,
    private models: string[],
  ) {
    const servers = getRecord(getRecord(params.config)?.mcp_servers);
    const env = getRecord(getRecord(servers?.[MCP_SERVER_NAME])?.env);
    this.writable =
      env?.OWNERFLOW_MCP_KIND === "worker"
        ? Array.isArray(params.runtimeWorkspaceRoots) &&
          params.runtimeWorkspaceRoots.includes(cwd)
        : env?.OWNERFLOW_MCP_KIND === "owner"
          ? params.sandbox !== "read-only"
          : params.sandbox === "workspace-write";
    if (shellAvailable)
      this.definitions.push(
        schema(
          "shell",
          "Run /bin/sh in workspace. Offline, 30 seconds. " +
            (this.writable ? "Workspace writes allowed." : "Read only."),
          ["command"],
        ),
      );
    if (this.writable)
      this.definitions.push(
        schema(
          "edit_file",
          "Replace unique exact expected text or create a new file with empty expected. Relative paths.",
          ["path", "expected", "replacement"],
        ),
      );
    if (!env) return;
    const kind = env.OWNERFLOW_MCP_KIND;
    const endpoint = getString(env.OWNERFLOW_MCP_ENDPOINT);
    const token = getString(env.OWNERFLOW_MCP_TOKEN);
    if ((kind !== "owner" && kind !== "worker") || !endpoint || !token)
      throw new Error("Invalid native binding");
    if (kind === "worker" && Array.isArray(params.runtimeWorkspaceRoots))
      this.staging = params.runtimeWorkspaceRoots.find(
        (path) =>
          typeof path === "string" && basename(dirname(path)) === "staging",
      );
    this.session = new McpServerSession({
      kind,
      endpoint,
      token,
      write: () => {},
      allowedToolNames: allowedMcpToolNamesForKind(kind).filter((name) =>
        safeTools.has(name),
      ),
    });
  }
  async prepare() {
    if (!this.session) return;
    const { tools } = (await this.session.handleRequest("tools/list", {})) as {
      tools: { name: string; description: string; inputSchema: JsonRecord }[];
    };
    for (const tool of tools) {
      if (tool.name === "artifact_submit")
        this.definitions.push(
          schema(
            tool.name,
            "Submit a Markdown report up to 8192 bytes. Provide the Markdown directly.",
            ["markdown"],
          ),
        );
      else if (tool.name === "create_worker")
        this.definitions.push(
          schema(
            tool.name,
            "Start a Worker. Set access to read-only or workspace-write. An automatic report will arrive later. Finish your turn after delegation.",
            ["task", "message", "access"],
          ),
        );
      else
        this.definitions.push({
          type: "function",
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
          strict: false,
        });
    }
  }
  async invoke(
    name: string,
    args: JsonRecord,
    id: string,
    signal: AbortSignal,
  ) {
    if (!this.definitions.some((tool) => tool.name === name))
      throw new Error("Tool unavailable");
    if (name === "list_files" || name === "read_file")
      return workspaceRead(this.cwd, String(args.path), name === "list_files");
    if (name === "shell" && typeof args.command === "string")
      return shell(this.cwd, args.command, this.writable, signal);
    if (name === "edit_file" && this.writable) return editFile(this.cwd, args);
    if (!this.session) throw new Error("Missing binding");
    if (name === "create_worker") {
      args = {
        task: args.task,
        message: args.message,
        custom:
          args.access === "workspace-write"
            ? "Native Developer"
            : "Native Research",
        model: this.models.at(-1),
        effort: "medium",
        workspaceAccess:
          this.writable && args.access === "workspace-write"
            ? "workspace-write"
            : "read-only",
        system_prompt:
          "Inspect requested files with read_file and list_files. Use artifact_submit with markdown for requested reports. Return a short finding.",
      };
    }
    if (name === "artifact_submit") {
      if (
        !this.staging ||
        typeof args.markdown !== "string" ||
        Buffer.byteLength(args.markdown) > 8192
      )
        throw new Error("Invalid report or staging directory");
      const path = join(this.staging, "report-" + randomUUID() + ".md");
      await writeFile(path, args.markdown, { flag: "wx", mode: 0o600 });
      args = { path };
    }
    const result = (await this.session.handleRequest(
      "tools/call",
      { name, arguments: args },
      id,
    )) as { content: { text: string }[] };
    return result.content[0].text;
  }
}
