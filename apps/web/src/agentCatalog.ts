import aiOwnerPrompt from "../../../prompts/profiles/owners/ai-owner.md?raw";
import backendOwnerPrompt from "../../../prompts/profiles/owners/backend-owner.md?raw";
import frontendOwnerPrompt from "../../../prompts/profiles/owners/frontend-owner.md?raw";
import investigateOwnerPrompt from "../../../prompts/profiles/owners/investigate-owner.md?raw";
import codebaseExplorerWorkerPrompt from "../../../prompts/seeds/workers/codebase-explorer-worker.md?raw";
import experimentWorkerPrompt from "../../../prompts/seeds/workers/experiment-worker.md?raw";
import implementationWorkerPrompt from "../../../prompts/seeds/workers/implementation-worker.md?raw";
import researchWorkerPrompt from "../../../prompts/seeds/workers/research-worker.md?raw";
import reviewWorkerPrompt from "../../../prompts/seeds/workers/review-worker.md?raw";
import { OWNER_PRESET_CATALOG } from "@ownerflow/shared";
import type { AgentKind, AgentPreset, PromptCatalogSnapshot } from "./domain";

export type CatalogPreset = AgentPreset;

function definePreset(preset: CatalogPreset): CatalogPreset {
  return preset;
}

const ownerPrompts = {
  "frontend-owner": frontendOwnerPrompt,
  "backend-owner": backendOwnerPrompt,
  "ai-owner": aiOwnerPrompt,
  "investigate-owner": investigateOwnerPrompt,
} as const;

export const ownerPresetCatalog = OWNER_PRESET_CATALOG.map((preset) =>
  definePreset({
    ...preset,
    kind: "owner",
    prompt: ownerPrompts[preset.id].trim(),
    origin: "builtin",
  }),
) as readonly CatalogPreset[];

export const workerPresetCatalog: readonly CatalogPreset[] = [
  {
    id: "Implementation Worker",
    kind: "worker",
    name: "Implementation Worker",
    prompt: implementationWorkerPrompt.trim(),
    workspaceAccess: "workspace-write",
    seedId: "implementation-worker",
    origin: "builtin",
  },
  {
    id: "Research Worker",
    kind: "worker",
    name: "Research Worker",
    prompt: researchWorkerPrompt.trim(),
    workspaceAccess: "read-only",
    seedId: "research-worker",
    origin: "builtin",
  },
  {
    id: "Experiment Worker",
    kind: "worker",
    name: "Experiment Worker",
    prompt: experimentWorkerPrompt.trim(),
    workspaceAccess: "workspace-write",
    seedId: "experiment-worker",
    origin: "builtin",
  },
  {
    id: "Review Worker",
    kind: "worker",
    name: "Review Worker",
    prompt: reviewWorkerPrompt.trim(),
    workspaceAccess: "read-only",
    seedId: "review-worker",
    origin: "builtin",
  },
  {
    id: "Codebase Explorer Worker",
    kind: "worker",
    name: "Codebase Explorer Worker",
    prompt: codebaseExplorerWorkerPrompt.trim(),
    workspaceAccess: "read-only",
    seedId: "codebase-explorer-worker",
    origin: "builtin",
  },
];

export function getPresetCatalog(kind: AgentKind): readonly CatalogPreset[] {
  return kind === "owner" ? ownerPresetCatalog : workerPresetCatalog;
}

export function getPromptPresetCatalog(
  kind: AgentKind,
  snapshot?: PromptCatalogSnapshot | null,
): readonly CatalogPreset[] {
  if (snapshot === undefined) {
    return getPresetCatalog(kind);
  }
  if (snapshot === null) {
    return [];
  }
  return (
    kind === "owner" ? snapshot.ownerPresets : snapshot.workerPresets
  ).map((preset) => ({
    ...preset,
    origin:
      preset.origin === "custom" ? ("user" as const) : ("builtin" as const),
  }));
}

export function getPresetById(
  kind: AgentKind,
  presetId: string,
  snapshot?: PromptCatalogSnapshot | null,
): CatalogPreset | undefined {
  return getPromptPresetCatalog(kind, snapshot).find(
    (preset) => preset.id === presetId || preset.seedId === presetId,
  );
}

export function getPresetLabel(
  kind: AgentKind,
  presetId?: string,
  catalog?: PromptCatalogSnapshot | null,
): string {
  const livePreset = presetId
    ? getPresetById(kind, presetId, catalog)
    : undefined;
  const bundledPreset =
    catalog === null || livePreset || !presetId
      ? undefined
      : getPresetById(kind, presetId);
  return presetId
    ? (livePreset?.name ??
        bundledPreset?.name ??
        (kind === "worker" && presetId !== "custom" ? presetId : "Custom"))
    : "Custom";
}

export interface ResolvedAgentDraft {
  name: string;
  prompt: string;
  presetId?: string;
}

export interface AgentDraftInput {
  kind: AgentKind;
  presetId?: string;
  catalog?: PromptCatalogSnapshot | null;
  name: string;
  prompt: string;
}

export function resolveAgentDraft(input: AgentDraftInput): ResolvedAgentDraft {
  const name = input.name.trim();
  const prompt = input.prompt.trim();
  const preset = input.presetId
    ? getPresetById(input.kind, input.presetId, input.catalog)
    : undefined;

  if (preset && name === preset.name && prompt === preset.prompt) {
    return {
      name: preset.name,
      prompt: preset.prompt,
      presetId: preset.id,
    };
  }

  return { name, prompt };
}
