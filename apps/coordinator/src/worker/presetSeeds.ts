import { readFile } from "node:fs/promises";
import { WORKER_PRESET_INHERIT_OWNER } from "@ownerflow/shared";
import type { WorkerPreset, WorkerWorkspaceAccess } from "@ownerflow/shared";
import { promptRoot } from "../promptCatalog";

interface WorkerPresetSeedDefinition {
  seedId: string;
  name: string;
  workspaceAccess: WorkerWorkspaceAccess;
  promptFile: string;
}

const definitions: WorkerPresetSeedDefinition[] = [
  {
    seedId: "implementation-worker",
    name: "Implementation Worker",
    workspaceAccess: "workspace-write",
    promptFile: "implementation-worker.md",
  },
  {
    seedId: "research-worker",
    name: "Research Worker",
    workspaceAccess: "read-only",
    promptFile: "research-worker.md",
  },
  {
    seedId: "experiment-worker",
    name: "Experiment Worker",
    workspaceAccess: "workspace-write",
    promptFile: "experiment-worker.md",
  },
  {
    seedId: "review-worker",
    name: "Review Worker",
    workspaceAccess: "read-only",
    promptFile: "review-worker.md",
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
      model: WORKER_PRESET_INHERIT_OWNER,
      effort: WORKER_PRESET_INHERIT_OWNER,
      prompt: (
        await readFile(
          promptRoot("seeds/workers/" + definition.promptFile),
          "utf8",
        )
      ).trim(),
      workspaceAccess: definition.workspaceAccess,
      origin: "seed" as const,
      seedId: definition.seedId,
      createdAt: now,
      updatedAt: now,
    })),
  );
}
