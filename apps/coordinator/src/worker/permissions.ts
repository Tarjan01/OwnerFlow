import { resolve } from "node:path";
import type { WorkerWorkspaceAccess } from "@ownerflow/shared";
import { ensureOwnerFlowResearchRepositoriesDir } from "../storage/persistence";

export interface WorkerPermissionInput {
  workspaceAccess: WorkerWorkspaceAccess;
  ownerWorktreePath: string;
  stagingPath: string;
  temporaryDocumentsPath: string;
  researchRepositoriesPath?: string;
}

export interface WorkerPermissionPolicy {
  sandbox: "read-only";
  runtimeWorkspaceRoots: string[];
  sandboxPolicy: {
    type: "workspaceWrite";
    writableRoots: string[];
  };
}

export function workerPermissionPolicy(
  input: WorkerPermissionInput,
): WorkerPermissionPolicy {
  const stagingPath = resolve(input.stagingPath);
  const writableRoots =
    input.workspaceAccess === "workspace-write"
      ? [resolve(input.ownerWorktreePath), stagingPath]
      : [stagingPath];
  writableRoots.push(resolve(input.temporaryDocumentsPath));
  if (input.researchRepositoriesPath) {
    writableRoots.push(resolve(input.researchRepositoriesPath));
  }

  return {
    sandbox: "read-only",
    runtimeWorkspaceRoots: writableRoots,
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots,
    },
  };
}

export async function workerPermissionForPreset(
  input: Omit<WorkerPermissionInput, "researchRepositoriesPath"> & {
    presetId?: string;
  },
): Promise<WorkerPermissionPolicy> {
  const { presetId, ...policyInput } = input;
  return workerPermissionPolicy({
    ...policyInput,
    ...(presetId === "research-worker"
      ? {
          researchRepositoriesPath:
            await ensureOwnerFlowResearchRepositoriesDir(),
        }
      : {}),
  });
}
