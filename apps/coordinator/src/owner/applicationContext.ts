import type { Project, WorkerPreset } from "@ownerflow/shared";
import { renderOwnerDeveloperInstruction } from "../promptRegistry";

export const OWNERFLOW_WORKER_CONTEXT_KEY = "ownerflow-worker-context";
export const OWNERFLOW_TEMPORARY_DOCUMENT_CONTEXT_KEY =
  "ownerflow-temporary-documents";
export const MAX_OWNER_APPLICATION_CONTEXT_CHARACTERS = 12_000;
export const MAX_OWNER_CONTEXT_VALUE_BYTES = 4_000;

export function segmentOwnerContext(value: string, cycle: number): string[] {
  const prefix = (segment: number): string =>
    `OwnerFlow context cycle=${cycle}; segment=${segment}\n`;
  const values: string[] = [];
  let current = prefix(1);
  let bytes = Buffer.byteLength(current, "utf8");
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes + characterBytes > MAX_OWNER_CONTEXT_VALUE_BYTES) {
      values.push(current);
      current = prefix(values.length + 1);
      bytes = Buffer.byteLength(current, "utf8");
    }
    current += character;
    bytes += characterBytes;
  }
  values.push(current);
  return values;
}

export function ownerContextEntries(
  values: string[],
): Record<string, { kind: "application"; value: string }> {
  const width = String(values.length).length;
  return Object.fromEntries(
    values.map((value, index) => [
      `${OWNERFLOW_WORKER_CONTEXT_KEY}-${String(index + 1).padStart(width, "0")}`,
      { kind: "application" as const, value },
    ]),
  );
}

export function ownerTemporaryDocumentsContextEntry(
  path: string,
  cycle: number,
): Record<string, { kind: "application"; value: string }> {
  return {
    [`${OWNERFLOW_TEMPORARY_DOCUMENT_CONTEXT_KEY}-cycle-${cycle}`]: {
      kind: "application",
      value: [
        `Temporary document directory: ${path}`,
        "Use this directory for temporary notes and checkpoints. It is outside the project worktree, is not committed or merged, and is removed when this Owner is deleted.",
      ].join("\n"),
    },
  };
}

export function buildOwnerCycleContext(input: {
  project: Project;
  ownerId: string;
  workerPresets: WorkerPreset[];
  cycle: number;
  temporaryDocumentsPath?: string;
}): string[] {
  const owner = input.project.agents.find(
    (agent) => agent.id === input.ownerId && agent.kind === "owner",
  );
  if (!owner) {
    throw new Error("Owner application context target is unavailable");
  }
  const workflow = renderOwnerDeveloperInstruction({
    ownerName: owner.name,
    resolvedProfilePrompt: owner.prompt,
  });
  return segmentOwnerContext(
    workflow + "\n\n" + buildOwnerApplicationContext(input),
    input.cycle,
  );
}

const MAX_PRESET_DESCRIPTIONS = 32;
const MAX_PROJECT_MEMORY_RECORDS = 24;
const MAX_WORKER_TASK_CHARACTERS = 240;
// Reserve room for live Worker and Memory summaries inside the 12,000-character value.
const MAX_PRESET_CONTEXT_CHARACTERS = 8_000;

function compactText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function clipUnicodeText(value: string, maximum: number): string {
  const characters = Array.from(value);
  if (characters.length <= maximum) {
    return value;
  }
  if (maximum < 1) {
    return "";
  }
  return characters.slice(0, maximum - 1).join("") + "…";
}

function compareNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function memoryDocuments(project: Project): Array<{
  path: string;
  title: string;
  loadState: string;
}> {
  const documents: Array<{ path: string; title: string; loadState: string }> =
    [];
  const visit = (nodes: Project["memory"]): void => {
    for (const node of nodes) {
      if (node.type === "folder") {
        visit(node.children);
      } else {
        documents.push({
          path: node.path ?? node.name,
          title: node.title,
          loadState: node.loadState ?? "unloaded",
        });
      }
      if (documents.length === MAX_PROJECT_MEMORY_RECORDS) {
        return;
      }
    }
  };
  visit(project.memory);
  return documents;
}

function truncateContext(value: string): string {
  const characters = Array.from(value);
  if (characters.length <= MAX_OWNER_APPLICATION_CONTEXT_CHARACTERS) {
    return value;
  }
  const marker = "\n[context truncated]";
  return (
    characters
      .slice(
        0,
        MAX_OWNER_APPLICATION_CONTEXT_CHARACTERS - Array.from(marker).length,
      )
      .join("") + marker
  );
}

export function buildOwnerApplicationContext(input: {
  project: Project;
  ownerId: string;
  workerPresets: WorkerPreset[];
  temporaryDocumentsPath?: string;
}): string {
  const owner = input.project.agents.find(
    (agent) => agent.id === input.ownerId && agent.kind === "owner",
  );
  if (!owner) {
    throw new Error("Owner application context target is unavailable");
  }

  const presetByIdentity = new Map<string, WorkerPreset>();
  for (const preset of input.workerPresets) {
    presetByIdentity.set(preset.name, preset);
    if (preset.seedId) {
      presetByIdentity.set(preset.seedId, preset);
    }
  }
  const describedPresets = input.workerPresets
    .filter((preset) => preset.ownerDescription?.trim())
    .sort((left, right) => compareNames(left.name, right.name))
    .slice(0, MAX_PRESET_DESCRIPTIONS);
  const presetNameLines = describedPresets.map(
    (preset) => `- ${compactText(preset.name)}: `,
  );
  const presetPrefix = [
    "OwnerFlow application context",
    `Project: ${compactText(input.project.name)}`,
    `Owner: ${compactText(owner.name)} [${owner.status}]`,
    "Worker preset descriptions:",
    ...presetNameLines,
  ].join("\n");
  const presetDescriptionBudget = Math.max(
    0,
    MAX_PRESET_CONTEXT_CHARACTERS - Array.from(presetPrefix).length,
  );
  const presetDescriptionLimit =
    describedPresets.length > 0
      ? Math.floor(presetDescriptionBudget / describedPresets.length)
      : 0;
  const workers = (input.project.workers ?? []).filter(
    (worker) => worker.ownerId === owner.id,
  );
  const documents = memoryDocuments(input.project);
  const lines = [
    "OwnerFlow application context",
    `Project: ${compactText(input.project.name)}`,
    `Owner: ${compactText(owner.name)} [${owner.status}]`,
    ...(input.temporaryDocumentsPath
      ? [
          `Temporary document directory: ${input.temporaryDocumentsPath}`,
          "Use this directory for temporary notes and checkpoints. It is outside the project worktree, is not committed or merged, and is removed when this Owner is deleted.",
        ]
      : []),
    "Worker preset descriptions:",
    ...(describedPresets.length > 0
      ? describedPresets.map(
          (preset, index) =>
            `${presetNameLines[index]}${clipUnicodeText(
              compactText(preset.ownerDescription ?? ""),
              presetDescriptionLimit,
            )}`,
        )
      : ["- None available"]),
    "Workers assigned to this Owner:",
    ...(workers.length > 0
      ? workers.map((worker) => {
          const preset = presetByIdentity.get(worker.presetId);
          const presetLabel = preset?.name ?? worker.presetId;
          const task = clipUnicodeText(
            compactText(worker.task),
            MAX_WORKER_TASK_CHARACTERS,
          );
          return `- ${compactText(worker.name)} [${worker.status}] (${compactText(presetLabel)}): ${task}`;
        })
      : ["- None"]),
    "Project Memory metadata:",
    ...(documents.length > 0
      ? documents.map((document) => {
          const path = compactText(document.path);
          const title = compactText(document.title);
          const availability = document.loadState;
          return `- ${path} | ${title} | loadState=${document.loadState} | availability=${availability}`;
        })
      : ["- None available"]),
  ];
  return truncateContext(lines.join("\n"));
}
