import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MEMORY_TOOL_NAMES,
  OWNER_MCP_TOOL_NAMES,
  OWNER_PRESET_CATALOG,
  WORKER_MCP_TOOL_NAMES,
  type PromptCatalogEntry,
  type PromptCatalogKind,
  type PromptCatalogPreset,
  type PromptCatalogRole,
  type PromptCatalogSnapshot,
  type WorkerPreset,
} from "@ownerflow/shared";
import { getOwnerFlowDataDir } from "./storage/persistence";

export const promptRoot = (relativePath: string): string =>
  fileURLToPath(new URL("../../../prompts/" + relativePath, import.meta.url));

const memoryPromptNames = new Set<string>(MEMORY_TOOL_NAMES);
const workerPromptNames = new Set<string>(WORKER_MCP_TOOL_NAMES);
const promptToolNames = [
  ...new Set<string>([...OWNER_MCP_TOOL_NAMES, ...WORKER_MCP_TOOL_NAMES]),
];

function mcpToolPromptPath(name: string): string {
  const fileName = name.replaceAll("_", "-") + ".md";
  if (memoryPromptNames.has(name)) {
    return "tools/memory/" + fileName;
  }
  if (name === "document" || name === "document_create") {
    return "tools/owner/" + fileName;
  }
  if (workerPromptNames.has(name)) {
    return "tools/worker/" + fileName;
  }
  return "tools/owner/" + fileName;
}

interface PromptDefinition {
  id: string;
  kind: PromptCatalogKind;
  role: PromptCatalogRole;
  label: string;
  relativePath: string;
}

const definitions: PromptDefinition[] = [
  {
    id: "owner-system",
    kind: "owner",
    role: "system",
    label: "Owner system guide",
    relativePath: "system/owner.md",
  },
  {
    id: "owner-project-template",
    kind: "owner",
    role: "template",
    label: "Owner project integration template",
    relativePath: "build/single-owner-owner-developer-instruction.md",
  },
  {
    id: "worker-system",
    kind: "worker",
    role: "system",
    label: "Worker system guide",
    relativePath: "system/worker-prompt.md",
  },
  {
    id: "worker-task-template",
    kind: "worker",
    role: "template",
    label: "Worker task template",
    relativePath: "build/task-agent-template.md",
  },
  {
    id: "temporary-system",
    kind: "temporary",
    role: "system",
    label: "Temporary session system guide",
    relativePath: "build/temporary-session-developer-instruction.md",
  },
  ...OWNER_PRESET_CATALOG.map((preset) => ({
    id: "owner-profile:" + preset.id,
    kind: "owner" as const,
    role: "profile" as const,
    label: preset.name + " profile",
    relativePath: "profiles/owners/" + preset.id + ".md",
  })),
  ...promptToolNames.map((name) => ({
    id: "mcp-tool:" + name,
    kind: "mcp" as const,
    role: "tool" as const,
    label: name,
    relativePath: mcpToolPromptPath(name),
  })),
];

const definitionsById = new Map(definitions.map((entry) => [entry.id, entry]));
const retiredDocumentPromptIds = new Set([
  "mcp-tool:memory_read",
  "mcp-tool:memory_create",
  "mcp-tool:memory_update",
  "mcp-tool:memory_replace_line",
  "mcp-tool:memory_delete",
  "mcp-tool:owner_file_read",
  "mcp-tool:owner_file_write",
  "mcp-tool:owner_file_search",
  "mcp-tool:owner_file_replace_line",
]);

interface PersistedPromptCatalogV1 {
  version: 1;
  prompts: Record<string, string>;
}

function promptCatalogPath(): string {
  return join(getOwnerFlowDataDir(), "prompt.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readPromptOverrides(): Record<string, string> {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(promptCatalogPath(), "utf8")) as unknown;
  } catch (error) {
    if (isRecord(error) && "code" in error && error.code === "ENOENT") {
      return {};
    }
    throw error;
  }

  if (!isRecord(value) || value.version !== 1 || !isRecord(value.prompts)) {
    throw new Error("Prompt catalog is invalid");
  }

  const prompts: Record<string, string> = {};
  for (const [promptId, text] of Object.entries(value.prompts)) {
    if (retiredDocumentPromptIds.has(promptId)) {
      continue;
    }
    if (!definitionsById.has(promptId) || typeof text !== "string") {
      throw new Error("Prompt catalog contains an invalid prompt");
    }
    const normalizedText = text.trim();
    if (!normalizedText) {
      throw new Error("Prompt catalog contains an empty prompt");
    }
    prompts[promptId] = normalizedText;
  }
  return prompts;
}

function writePromptOverrides(prompts: Record<string, string>): void {
  const filePath = promptCatalogPath();
  const temporaryPath = join(
    dirname(filePath),
    ".prompt-" + randomUUID() + ".json",
  );
  mkdirSync(dirname(filePath), { recursive: true });
  const catalog: PersistedPromptCatalogV1 = { version: 1, prompts };
  writeFileSync(temporaryPath, JSON.stringify(catalog, null, 2), "utf8");
  renameSync(temporaryPath, filePath);
}

function readDefinition(
  definition: PromptDefinition,
  overrides: Record<string, string>,
): PromptCatalogEntry {
  return {
    id: definition.id,
    kind: definition.kind,
    role: definition.role,
    label: definition.label,
    path: "prompts/" + definition.relativePath,
    text:
      overrides[definition.id] ??
      readFileSync(promptRoot(definition.relativePath), "utf8").trim(),
  };
}

export class PromptCatalogConflictError extends Error {
  constructor() {
    super("Prompt changed since it was loaded");
    this.name = "PromptCatalogConflictError";
  }
}

export function readPrompt(promptId: string): string {
  const definition = definitionsById.get(promptId);
  if (!definition) {
    throw new Error("Unknown prompt: " + promptId);
  }
  return (
    readPromptOverrides()[promptId] ??
    readFileSync(promptRoot(definition.relativePath), "utf8").trim()
  );
}

export function writePrompt(
  promptId: string,
  expectedText: string,
  text: string,
): PromptCatalogEntry {
  const definition = definitionsById.get(promptId);
  if (!definition) {
    throw new Error("Unknown prompt: " + promptId);
  }

  const currentText = readPrompt(promptId);
  if (currentText !== expectedText.trim()) {
    throw new PromptCatalogConflictError();
  }
  const nextText = text.trim();
  if (!nextText) {
    throw new Error("Prompt text must not be empty");
  }
  const overrides = readPromptOverrides();
  overrides[promptId] = nextText;
  writePromptOverrides(overrides);
  return readDefinition(definition, overrides);
}

export function getPromptCatalog(
  workerPresets: WorkerPreset[],
): PromptCatalogSnapshot {
  const overrides = readPromptOverrides();
  const entries = definitions.map((definition) =>
    readDefinition(definition, overrides),
  );
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return {
    entries,
    ownerPresets: OWNER_PRESET_CATALOG.map((preset) => ({
      ...preset,
      kind: "owner" as const,
      prompt: byId.get("owner-profile:" + preset.id)?.text ?? "",
    })),
    workerPresets: workerPresets.map((preset): PromptCatalogPreset => ({
      id: preset.name,
      kind: "worker" as const,
      name: preset.name,
      prompt: preset.prompt,
      origin: preset.origin,
      workspaceAccess: preset.workspaceAccess,
      model: preset.model,
      effort: preset.effort,
      ...(preset.seedId ? { seedId: preset.seedId } : {}),
    })),
  };
}
