import { resolve } from "node:path";
import type { Agent } from "@ownerflow/shared";
import type { JsonRecord } from "../support/json";

export function isOwnerTurnBusy(owner: Agent | undefined): boolean {
  return (
    !owner ||
    owner.kind !== "owner" ||
    owner.activeTurnId !== undefined ||
    owner.status === "Active" ||
    owner.status === "Running" ||
    owner.status === "Action required" ||
    owner.status === "Interrupting"
  );
}

export function ownerTurnSandboxPolicy(
  owner: Agent,
  temporaryDocumentsPath?: string,
): JsonRecord | undefined {
  if (owner.kind !== "owner" || !owner.worktreePath) return undefined;
  return {
    type: "workspaceWrite",
    writableRoots: [
      resolve(owner.worktreePath),
      ...(temporaryDocumentsPath ? [resolve(temporaryDocumentsPath)] : []),
    ],
  };
}
