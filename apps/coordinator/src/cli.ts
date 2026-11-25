#!/usr/bin/env node

import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { basename, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);

export const DEFAULT_COORDINATOR_URL = "http://127.0.0.1:8787";
export const SCENARIO_PARENT = "/home/yosame/Desktop/experimental";
export const SCENARIO_PREFIX = "ownerflow-cli-scenario-";

export interface ParsedCliArgs {
  command: string;
  options: Record<string, string | boolean>;
}

export interface CliHttpResponse {
  status: number;
  body: unknown;
  rawBody: string;
}

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface CliOutput {
  write(line: string): void;
}

export interface CliDependencies {
  fetch?: FetchLike;
  output?: CliOutput;
  randomId?: () => string;
}

export interface ScenarioDependencies {
  makeTempDirectory?: (prefix: string) => Promise<string>;
  removePath?: (path: string) => Promise<void>;
  writeFile?: (path: string, contents: string) => Promise<void>;
  runGit?: (args: string[], cwd: string) => Promise<void>;
  sleep?: (milliseconds: number) => Promise<void>;
  request?: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<CliHttpResponse>;
  output?: CliOutput;
}

interface SseEvent {
  event: string;
  data: string;
}

interface SseParserState {
  eventName: string;
  dataLines: string[];
}

const SCENARIO_POLL_INTERVAL_MS = 500;
const SCENARIO_POLL_ATTEMPTS = 120;

const defaultOutput: CliOutput = {
  write: (line) => process.stdout.write(line + "\n"),
};

function optionName(rawName: string): string {
  return rawName.replace(/^--/, "").replaceAll("-", "_");
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const normalizedArgv = argv[0] === "--" ? argv.slice(1) : argv;
  const [rawCommand = "help", ...rest] = normalizedArgv;
  const command = rawCommand.replaceAll("-", "_");
  const options: Record<string, string | boolean> = {};

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token?.startsWith("--")) {
      throw new Error("Unexpected argument: " + token);
    }

    const equalsIndex = token.indexOf("=");
    if (equalsIndex !== -1) {
      const name = optionName(token.slice(0, equalsIndex));
      const value = token.slice(equalsIndex + 1);
      if (!value) {
        throw new Error(
          "Option --" + name.replaceAll("_", "-") + " needs a value",
        );
      }
      options[name] = value;
      continue;
    }

    const name = optionName(token);
    const next = rest[index + 1];
    if (!next || next.startsWith("--")) {
      options[name] = true;
      continue;
    }

    options[name] = next;
    index += 1;
  }

  return { command, options };
}

function requiredOption(
  options: ParsedCliArgs["options"],
  name: string,
): string {
  const value = options[name];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Missing required option --" + name.replaceAll("_", "-"));
  }
  return value;
}

function optionalString(
  options: ParsedCliArgs["options"],
  name: string,
): string | undefined {
  const value = options[name];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function baseUrl(options: ParsedCliArgs["options"]): string {
  return optionalString(options, "base_url") ?? DEFAULT_COORDINATOR_URL;
}

function jsonBody(body: unknown): string {
  if (typeof body === "string") {
    return body;
  }
  return JSON.stringify(body, null, 2);
}

export function buildRequest(
  parsed: ParsedCliArgs,
  randomId: () => string = () => randomUUID(),
): { method: string; path: string; body?: unknown } {
  switch (parsed.command) {
    case "state":
      return { method: "GET", path: "/api/state" };
    case "inspect":
      return {
        method: "POST",
        path: "/api/repositories/inspect",
        body: { repoPath: requiredOption(parsed.options, "repo") },
      };
    case "import":
      throw new Error("import requires the inspect-then-import flow");
    case "create_owner":
      return {
        method: "POST",
        path:
          "/api/projects/" +
          encodeURIComponent(requiredOption(parsed.options, "project")) +
          "/owners",
        body: {
          clientCreateOwnerId: randomId(),
          model: requiredOption(parsed.options, "model"),
          ...(optionalString(parsed.options, "effort")
            ? { effort: optionalString(parsed.options, "effort") }
            : {}),
          ...(optionalString(parsed.options, "preset")
            ? { presetId: optionalString(parsed.options, "preset") }
            : {}),
          name: requiredOption(parsed.options, "name"),
          prompt: requiredOption(parsed.options, "prompt"),
          worktree: { kind: "new" },
        },
      };
    case "send": {
      const dispatchMode = optionalString(parsed.options, "mode") ?? "queue";
      if (dispatchMode !== "queue" && dispatchMode !== "steer") {
        throw new Error("--mode must be queue or steer");
      }
      const targets = [
        ["owner", optionalString(parsed.options, "owner")],
        ["worker", optionalString(parsed.options, "worker")],
        ["temporary-session", optionalString(parsed.options, "session")],
      ].filter(([, value]) => value !== undefined) as Array<
        ["owner" | "worker" | "temporary-session", string]
      >;
      if (targets.length !== 1) {
        throw new Error(
          "Choose exactly one of --owner, --worker, or --session",
        );
      }
      const [targetKind, targetId] = targets[0];
      const targetPath =
        targetKind === "owner"
          ? "/api/owners/"
          : targetKind === "worker"
            ? "/api/workers/"
            : "/api/temporary-sessions/";
      return {
        method: "POST",
        path: targetPath + encodeURIComponent(targetId) + "/messages",
        body: {
          clientUserMessageId: randomId(),
          body: requiredOption(parsed.options, "message"),
          dispatchMode,
        },
      };
    }
    case "interrupt":
      return {
        method: "POST",
        path:
          "/api/owners/" +
          encodeURIComponent(requiredOption(parsed.options, "owner")) +
          "/interrupt",
      };
    case "compact":
      return {
        method: "POST",
        path:
          "/api/owners/" +
          encodeURIComponent(requiredOption(parsed.options, "owner")) +
          "/compact",
        body: { clientCompactionId: randomId() },
      };
    case "delete": {
      const owner = requiredOption(parsed.options, "owner");
      const remove = parsed.options.remove_worktree === true;
      const keep = parsed.options.keep_worktree === true;
      if (remove === keep) {
        throw new Error(
          "Choose exactly one of --keep-worktree or --remove-worktree",
        );
      }
      if (remove && parsed.options.confirm_remove !== true) {
        throw new Error("--remove-worktree requires explicit --confirm-remove");
      }
      return {
        method: "POST",
        path: "/api/owners/" + encodeURIComponent(owner) + "/delete",
        body: {
          clientDeleteOwnerId: randomId(),
          worktreeMode: remove ? "remove" : "keep",
          ...(remove
            ? { confirmRemoval: true, confirmDiscardChanges: true }
            : {}),
        },
      };
    }
    default:
      throw new Error("Unknown command: " + parsed.command);
  }
}

export async function requestJson(
  base: string,
  method: string,
  path: string,
  body: unknown,
  fetchImpl: FetchLike = fetch,
): Promise<CliHttpResponse> {
  const response = await fetchImpl(new URL(path, base).toString(), {
    method,
    headers:
      body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const rawBody = await response.text();
  let parsedBody: unknown = rawBody;
  if (rawBody.trim()) {
    try {
      parsedBody = JSON.parse(rawBody) as unknown;
    } catch {
      parsedBody = rawBody;
    }
  }
  return { status: response.status, body: parsedBody, rawBody };
}

function printResponse(output: CliOutput, response: CliHttpResponse): number {
  output.write("HTTP " + String(response.status));
  output.write(jsonBody(response.body));
  return response.status >= 200 && response.status < 300 ? 0 : 1;
}

function printUsage(output: CliOutput): void {
  output.write("OwnerFlow CLI");
  output.write(
    "Usage: pnpm --filter @ownerflow/coordinator cli -- <command> [options]",
  );
  output.write("Global: --base-url <url>");
  output.write(
    "Commands: state, inspect, import, create-owner, send, interrupt, compact, delete, watch, scenario",
  );
  output.write(
    "Send requires one of --owner, --worker, or --session; it defaults to --mode queue.",
  );
  output.write("Delete removal requires --remove-worktree --confirm-remove.");
}

async function runImport(
  parsed: ParsedCliArgs,
  output: CliOutput,
  fetchImpl: FetchLike,
): Promise<number> {
  const base = baseUrl(parsed.options);
  const repoPath = requiredOption(parsed.options, "repo");
  const projectName = requiredOption(parsed.options, "name");
  const inspection = await requestJson(
    base,
    "POST",
    "/api/repositories/inspect",
    { repoPath },
    fetchImpl,
  );
  const inspectionStatus = printResponse(output, inspection);
  if (
    inspectionStatus !== 0 ||
    typeof inspection.body !== "object" ||
    inspection.body === null
  ) {
    return inspectionStatus || 1;
  }
  const details = inspection.body as {
    canonicalRoot?: unknown;
    currentHead?: unknown;
  };
  if (
    typeof details.canonicalRoot !== "string" ||
    !(typeof details.currentHead === "string" || details.currentHead === null)
  ) {
    throw new Error(
      "Inspect response did not include canonicalRoot/currentHead",
    );
  }
  const imported = await requestJson(
    base,
    "POST",
    "/api/projects/import",
    {
      repoPath,
      projectName,
      canonicalRoot: details.canonicalRoot,
      expectedHead: details.currentHead,
    },
    fetchImpl,
  );
  return printResponse(output, imported);
}

function parseSseBlock(
  block: string,
  state: SseParserState,
): SseEvent | undefined {
  const lines = block.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("event:")) {
      state.eventName = line.slice(6).trim() || "message";
    } else if (line.startsWith("data:")) {
      state.dataLines.push(line.slice(5).trimStart());
    }
  }
  if (state.dataLines.length === 0) {
    state.eventName = "message";
    return undefined;
  }
  const event: SseEvent = {
    event: state.eventName,
    data: state.dataLines.join("\n"),
  };
  state.eventName = "message";
  state.dataLines = [];
  return event;
}

export async function consumeSse(
  response: Response,
  onEvent: (event: SseEvent) => void,
): Promise<void> {
  if (!response.ok) {
    throw new Error("SSE request failed with HTTP " + String(response.status));
  }
  if (!response.body) {
    throw new Error("SSE response has no body");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parserState: SseParserState = { eventName: "message", dataLines: [] };
  let buffer = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        const event = parseSseBlock(buffer, parserState);
        if (event) {
          onEvent(event);
        }
      }
      return;
    }
    buffer += decoder.decode(chunk.value, { stream: true });
    let separatorIndex = buffer.search(/\r?\n\r?\n/);
    while (separatorIndex !== -1) {
      const separator =
        buffer.slice(separatorIndex).match(/^\r?\n\r?\n/)?.[0] ?? "\n\n";
      const block = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + separator.length);
      const event = parseSseBlock(block, parserState);
      if (event) {
        onEvent(event);
      }
      separatorIndex = buffer.search(/\r?\n\r?\n/);
    }
  }
}

async function runWatch(
  parsed: ParsedCliArgs,
  output: CliOutput,
  fetchImpl: FetchLike,
): Promise<number> {
  const response = await fetchImpl(
    new URL("/api/events", baseUrl(parsed.options)).toString(),
    {
      headers: { accept: "text/event-stream" },
    },
  );
  await consumeSse(response, (event) => {
    output.write("SSE " + event.event);
    output.write(event.data);
  });
  return 0;
}

export function assertDisposableScenarioPath(path: string): void {
  const absolutePath = resolve(path);
  const relativePath = relative(SCENARIO_PARENT, absolutePath);
  if (
    !relativePath ||
    relativePath.startsWith("..") ||
    relativePath.includes(sep) ||
    !basename(absolutePath).startsWith(SCENARIO_PREFIX)
  ) {
    throw new Error("Scenario path is outside the disposable fixture boundary");
  }
}

async function defaultRunGit(args: string[], cwd: string): Promise<void> {
  await execFileAsync("git", args, { cwd, encoding: "utf8" });
}

function responseBodyRecord(
  response: CliHttpResponse,
): Record<string, unknown> {
  if (typeof response.body !== "object" || response.body === null) {
    throw new Error("Coordinator response was not a JSON object");
  }
  return response.body as Record<string, unknown>;
}

async function waitForScenarioOwner(
  ownerId: string,
  request: NonNullable<ScenarioDependencies["request"]>,
  output: CliOutput,
  sleep: (milliseconds: number) => Promise<void>,
): Promise<void> {
  for (let attempt = 0; attempt < SCENARIO_POLL_ATTEMPTS; attempt += 1) {
    const response = await request("GET", "/api/state");
    if (printResponse(output, response) !== 0) {
      throw new Error("Scenario state polling failed");
    }
    const body = responseBodyRecord(response);
    const state = body.state as Record<string, unknown>;
    const projects = Array.isArray(state.projects) ? state.projects : [];
    const owner = projects
      .filter(
        (project): project is Record<string, unknown> =>
          typeof project === "object" && project !== null,
      )
      .flatMap((project) =>
        Array.isArray(project.agents) ? project.agents : [],
      )
      .find(
        (agent): agent is Record<string, unknown> =>
          typeof agent === "object" && agent !== null && agent.id === ownerId,
      );
    if (!owner) {
      throw new Error("Scenario state did not include the created Owner");
    }
    const activeTurnId = owner.activeTurnId;
    const status = owner.status;
    if (status === "Error") {
      const detail =
        typeof owner.runtimeError === "string" && owner.runtimeError
          ? ": " + owner.runtimeError
          : "";
      throw new Error("Scenario Owner failed" + detail);
    }
    if (
      (typeof activeTurnId !== "string" || !activeTurnId) &&
      status === "Idle"
    ) {
      return;
    }
    if (attempt + 1 < SCENARIO_POLL_ATTEMPTS) {
      await sleep(SCENARIO_POLL_INTERVAL_MS);
    }
  }
  throw new Error("Scenario Owner did not finish within the polling limit");
}

export async function runDisposableScenario(
  base: string,
  dependencies: ScenarioDependencies = {},
): Promise<number> {
  const output = dependencies.output ?? defaultOutput;
  const makeTempDirectory =
    dependencies.makeTempDirectory ?? ((prefix) => mkdtemp(prefix));
  const removePath =
    dependencies.removePath ??
    (async (path) => rm(path, { recursive: true, force: true }));
  const write =
    dependencies.writeFile ??
    (async (path, contents) => writeFile(path, contents, "utf8"));
  const runGit = dependencies.runGit ?? defaultRunGit;
  const sleep =
    dependencies.sleep ??
    ((milliseconds) =>
      new Promise<void>((resolvePromise) => {
        setTimeout(resolvePromise, milliseconds);
      }));
  const request =
    dependencies.request ??
    ((method, path, body) => requestJson(base, method, path, body));

  let scenarioRoot: string | undefined;
  let ownerId: string | undefined;
  let clientDeleteOwnerId: string | undefined;
  let ownerDeleted = false;
  let exitCode = 1;
  let primaryError: unknown;
  try {
    const candidateRoot = await makeTempDirectory(
      join(SCENARIO_PARENT, SCENARIO_PREFIX),
    );
    assertDisposableScenarioPath(candidateRoot);
    scenarioRoot = candidateRoot;
    output.write("Disposable OwnerFlow CLI scenario fixture: " + scenarioRoot);
    await runGit(["init", "-b", "main"], scenarioRoot);
    await runGit(["config", "user.name", "OwnerFlow CLI Test"], scenarioRoot);
    await runGit(
      ["config", "user.email", "ownerflow-cli@example.com"],
      scenarioRoot,
    );
    await write(join(scenarioRoot, "README.md"), "# OwnerFlow CLI fixture\n");
    await runGit(["add", "README.md"], scenarioRoot);
    await runGit(["commit", "-m", "CLI fixture"], scenarioRoot);

    const inspected = await request("POST", "/api/repositories/inspect", {
      repoPath: scenarioRoot,
    });
    if (printResponse(output, inspected) === 0) {
      const inspection = responseBodyRecord(inspected);
      const imported = await request("POST", "/api/projects/import", {
        repoPath: scenarioRoot,
        projectName: "OwnerFlow CLI Fixture",
        canonicalRoot: inspection.canonicalRoot,
        expectedHead: inspection.currentHead,
      });
      if (printResponse(output, imported) === 0) {
        const importedBody = responseBodyRecord(imported);
        const project = importedBody.project as Record<string, unknown>;
        const projectId = project.id;
        if (typeof projectId !== "string") {
          throw new Error("Import response did not include a project id");
        }

        const catalogStateResponse = await request("GET", "/api/state");
        if (printResponse(output, catalogStateResponse) === 0) {
          const catalogState = responseBodyRecord(catalogStateResponse);
          const state = catalogState.state as Record<string, unknown>;
          const runtime = state.runtime as Record<string, unknown>;
          const modelCatalog = runtime.modelCatalog as Record<string, unknown>;
          const models = Array.isArray(modelCatalog.models)
            ? modelCatalog.models.filter(
                (model): model is Record<string, unknown> =>
                  typeof model === "object" && model !== null,
              )
            : [];
          const selectedModel = models.find((model) => model.hidden !== true);
          if (typeof selectedModel?.model !== "string") {
            throw new Error("Coordinator model catalog has no usable model");
          }
          const supportedEfforts = Array.isArray(
            selectedModel.supportedReasoningEfforts,
          )
            ? selectedModel.supportedReasoningEfforts.filter(
                (effort): effort is Record<string, unknown> =>
                  typeof effort === "object" && effort !== null,
              )
            : [];
          const defaultEffort =
            typeof selectedModel.defaultReasoningEffort === "string"
              ? selectedModel.defaultReasoningEffort
              : supportedEfforts.find(
                  (effort) => typeof effort.reasoningEffort === "string",
                )?.reasoningEffort;
          if (typeof defaultEffort !== "string") {
            throw new Error(
              "Coordinator model catalog has no usable reasoning effort",
            );
          }

          const created = await request(
            "POST",
            "/api/projects/" + encodeURIComponent(projectId) + "/owners",
            {
              clientCreateOwnerId: "cli-scenario-" + randomUUID(),
              model: selectedModel.model,
              effort: defaultEffort,
              name: "CLI Fixture Owner",
              prompt: "Validate the disposable CLI fixture.",
              worktree: { kind: "new" },
            },
          );
          if (printResponse(output, created) === 0) {
            const createdBody = responseBodyRecord(created);
            const owner = createdBody.owner as Record<string, unknown>;
            ownerId = owner.id as string | undefined;
            if (typeof ownerId !== "string") {
              throw new Error(
                "Create Owner response did not include an owner id",
              );
            }

            const sent = await request(
              "POST",
              "/api/owners/" + encodeURIComponent(ownerId) + "/messages",
              {
                clientUserMessageId: "cli-scenario-message-" + randomUUID(),
                body: "Reply with a short fixture acknowledgement.",
              },
            );
            if (printResponse(output, sent) === 0) {
              await waitForScenarioOwner(ownerId, request, output, sleep);

              clientDeleteOwnerId = "cli-scenario-delete-" + randomUUID();
              const deleted = await request(
                "POST",
                "/api/owners/" + encodeURIComponent(ownerId) + "/delete",
                {
                  clientDeleteOwnerId,
                  worktreeMode: "remove",
                  confirmRemoval: true,
                  confirmDiscardChanges: true,
                },
              );
              if (printResponse(output, deleted) !== 0) {
                throw new Error("Scenario Owner deletion failed");
              }
              ownerDeleted = true;
              exitCode = 0;
            }
          }
        }
      }
    }
  } catch (error) {
    primaryError = error;
  } finally {
    const cleanupErrors: unknown[] = [];
    if (ownerId && !ownerDeleted) {
      try {
        const cleanupDeleteOwnerId =
          clientDeleteOwnerId ??
          (clientDeleteOwnerId = "cli-scenario-delete-" + randomUUID());
        const deleted = await request(
          "POST",
          "/api/owners/" + encodeURIComponent(ownerId) + "/delete",
          {
            clientDeleteOwnerId: cleanupDeleteOwnerId,
            worktreeMode: "remove",
            confirmRemoval: true,
            confirmDiscardChanges: true,
          },
        );
        if (printResponse(output, deleted) !== 0) {
          throw new Error("Scenario Owner cleanup failed");
        }
        ownerDeleted = true;
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (scenarioRoot) {
      try {
        await removePath(scenarioRoot);
        output.write("Removed disposable scenario fixture: " + scenarioRoot);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    for (const error of cleanupErrors) {
      output.write(
        "ERROR " +
          (error instanceof Error ? error.message : "Scenario cleanup failed"),
      );
    }
    if (cleanupErrors.length > 0 && primaryError === undefined) {
      exitCode = 1;
    }
  }
  if (primaryError !== undefined) {
    throw primaryError;
  }
  return exitCode;
}

export async function runCli(
  argv: string[],
  dependencies: CliDependencies = {},
): Promise<number> {
  const output = dependencies.output ?? defaultOutput;
  const fetchImpl = dependencies.fetch ?? fetch;
  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv);
    if (parsed.command === "help" || parsed.options.help === true) {
      printUsage(output);
      return 0;
    }
    if (parsed.command === "scenario") {
      return runDisposableScenario(baseUrl(parsed.options), {
        output,
        request: (method, path, body) =>
          requestJson(baseUrl(parsed.options), method, path, body, fetchImpl),
      });
    }
    if (parsed.command === "watch") {
      return await runWatch(parsed, output, fetchImpl);
    }
    if (parsed.command === "import") {
      return await runImport(parsed, output, fetchImpl);
    }
    const request = buildRequest(parsed, dependencies.randomId ?? randomUUID);
    const response = await requestJson(
      baseUrl(parsed.options),
      request.method,
      request.path,
      request.body,
      fetchImpl,
    );
    return printResponse(output, response);
  } catch (error) {
    output.write(
      "ERROR " +
        (error instanceof Error ? error.message : "CLI command failed"),
    );
    return 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  void runCli(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
