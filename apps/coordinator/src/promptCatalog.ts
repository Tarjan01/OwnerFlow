import { readFileSync, writeFileSync } from "node:fs";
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

function readDefinition(definition: PromptDefinition): PromptCatalogEntry {
  return {
    id: definition.id,
    kind: definition.kind,
    role: definition.role,
    label: definition.label,
    path: "prompts/" + definition.relativePath,
    text: readFileSync(promptRoot(definition.relativePath), "utf8").trim(),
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
  return readFileSync(promptRoot(definition.relativePath), "utf8").trim();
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
  writeFileSync(promptRoot(definition.relativePath), nextText + "\n", "utf8");
  return readDefinition(definition);
}

export function getPromptCatalog(
  workerPresets: WorkerPreset[],
): PromptCatalogSnapshot {
  const entries = definitions.map(readDefinition);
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
