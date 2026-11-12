import { readFile } from "node:fs/promises";
import type { WorkerPreset, WorkerWorkspaceAccess } from "@ownerflow/shared";
import { promptRoot } from "../promptCatalog";

interface WorkerPresetSeedDefinition {
  seedId: string;
  name: string;
  model: string;
  effort: string;
  ownerDescription: string;
  workspaceAccess: WorkerWorkspaceAccess;
  promptFile: string;
  modelContextWindow?: number;
  modelAutoCompactTokenLimit?: number;
}

const definitions: WorkerPresetSeedDefinition[] = [
  {
    seedId: "implementation-worker",
    name: "Implementation Worker",
    model: "gpt-6-luna",
    effort: "max",
    ownerDescription:
      "Use this worker preset to modify the codebase so that you don't need to output lots of lines of code, perform the tests and read the repetitive outputs.",
    workspaceAccess: "workspace-write",
    promptFile: "implementation-worker.md",
    modelContextWindow: 600000,
    modelAutoCompactTokenLimit: 600000,
  },
  {
    seedId: "research-worker",
    name: "Research Worker",
    model: "gpt-6-astra",
    effort: "xhigh",
    ownerDescription:
      "Use this worker preset to investigate a focused question and report evidence, comparisons, and useful ideas so that you don't need to do the research yourself.",
    workspaceAccess: "read-only",
    promptFile: "research-worker.md",
  },
  {
    seedId: "experiment-worker",
    name: "Experiment Worker",
    model: "gpt-6-luna",
    effort: "max",
    ownerDescription:
      "Use this worker preset to do repetitive experiments so that you don't need to read lots of command outputs.",
    workspaceAccess: "workspace-write",
    promptFile: "experiment-worker.md",
    modelContextWindow: 600000,
    modelAutoCompactTokenLimit: 600000,
  },
  {
    seedId: "review-worker",
    name: "Review Worker",
    model: "gpt-6.1-terra",
    effort: "max",
    ownerDescription:
      "Use this worker preset to review the modifications of the implementation worker. Delegate the task of reviewing code details to save yourself the effort of providing context.",
    workspaceAccess: "read-only",
    promptFile: "review-worker.md",
    modelContextWindow: 360000,
    modelAutoCompactTokenLimit: 320000,
  },
  {
    seedId: "codebase-explorer-worker",
    name: "Codebase Explorer Worker",
    model: "gpt-6-luna",
    effort: "max",
    ownerDescription:
      "Use this worker preset to help you explore the codebase. You don't need to run lots of `rg` and `sed` commands so that your contexts will be saved.",
    workspaceAccess: "read-only",
    promptFile: "codebase-explorer-worker.md",
    modelContextWindow: 600000,
    modelAutoCompactTokenLimit: 550000,
  },
];

export function getWorkerPresetSeedName(seedId: string): string | undefined {
  return definitions.find((definition) => definition.seedId === seedId)?.name;
}

export async function readWorkerPresetSeeds(
  now: string,
): Promise<WorkerPreset[]> {
  return Promise.all(
    definitions.map(async (definition) => ({
      recordId: "seed:" + definition.seedId,
      name: definition.name,
      model: definition.model,
      effort: definition.effort,
      prompt: (
        await readFile(
          promptRoot("seeds/workers/" + definition.promptFile),
          "utf8",
        )
      ).trim(),
      ownerDescription: definition.ownerDescription,
      workspaceAccess: definition.workspaceAccess,
      origin: "seed" as const,
      seedId: definition.seedId,
      createdAt: now,
      updatedAt: now,
      ...(definition.modelContextWindow === undefined
        ? {}
        : { modelContextWindow: definition.modelContextWindow }),
      ...(definition.modelAutoCompactTokenLimit === undefined
        ? {}
        : {
            modelAutoCompactTokenLimit: definition.modelAutoCompactTokenLimit,
          }),
    })),
  );
}
