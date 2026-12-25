import {
  formatAppServerError,
  formatAppServerErrorInfo,
} from "../app-server/client";
import type { Agent, PersistedWorkerV1, Worker } from "@ownerflow/shared";
import { validateProtocolCompactionTokenLimit } from "@ownerflow/agent-protocol";
import {
  clipText,
  getArray,
  getRecord,
  getString,
  type JsonRecord,
} from "../support/json";

export type WorkerRuntimePatchValues = Partial<
  Pick<
    PersistedWorkerV1,
    | "model"
    | "effort"
    | "threadId"
    | "runtimeKind"
    | "protocolRef"
    | "workspaceAccess"
    | "developerContext"
  >
> & {
  status?: Agent["status"];
  runtimeError?: string | null;
};

type PersistedWorkerRuntimePatch = Partial<
  Pick<
    PersistedWorkerV1,
    | "model"
    | "effort"
    | "threadId"
    | "runtimeKind"
    | "protocolRef"
    | "workspaceAccess"
    | "developerContext"
  >
>;

function workerRuntimePatch(
  values: WorkerRuntimePatchValues,
): PersistedWorkerRuntimePatch {
  return {
    ...(values.model === undefined ? {} : { model: values.model }),
    ...(values.effort === undefined ? {} : { effort: values.effort }),
    ...(values.threadId === undefined ? {} : { threadId: values.threadId }),
    ...(values.runtimeKind === undefined
      ? {}
      : { runtimeKind: values.runtimeKind }),
    ...(values.protocolRef === undefined
      ? {}
      : { protocolRef: values.protocolRef }),
    ...(values.workspaceAccess === undefined
      ? {}
      : { workspaceAccess: values.workspaceAccess }),
    ...(values.developerContext === undefined
      ? {}
      : { developerContext: values.developerContext }),
  };
}

export function applyPersistedWorkerRuntimeRecord(
  worker: PersistedWorkerV1,
  values: WorkerRuntimePatchValues,
): PersistedWorkerV1 {
  return { ...worker, ...workerRuntimePatch(values) };
}

export function applyWorkerRuntimeRecord(
  worker: Worker,
  values: WorkerRuntimePatchValues,
): Worker {
  return {
    ...worker,
    ...workerRuntimePatch(values),
    ...(values.status === undefined ? {} : { status: values.status }),
  };
}

export function applyWorkerRuntimeAgent(
  agent: Agent,
  values: WorkerRuntimePatchValues,
): Agent {
  return {
    ...agent,
    ...(values.model === undefined ? {} : { model: values.model }),
    ...(values.effort === undefined ? {} : { effort: values.effort }),
    ...(values.threadId === undefined ? {} : { threadId: values.threadId }),
    ...(values.workspaceAccess === undefined
      ? {}
      : { workspaceAccess: values.workspaceAccess }),
    ...(values.status === undefined ? {} : { status: values.status }),
    ...(values.runtimeError === undefined
      ? {}
      : { runtimeError: values.runtimeError ?? undefined }),
    ...(values.status === "Recovery failed"
      ? { activeTurnId: undefined, activeTurnStartedAt: undefined }
      : {}),
  };
}

export function createWorkerAgent(
  worker: Worker,
  owner:
    | {
        id: string;
        branch?: string;
        worktreePath?: string;
        worktreeOrigin?: Agent["worktreeOrigin"];
      }
    | undefined,
  status: Agent["status"] = "Idle",
): Agent {
  return {
    id: worker.id,
    kind: "worker",
    name: worker.name,
    prompt: worker.prompt,
    presetId: worker.presetId,
    model: worker.model,
    effort: worker.effort,
    ...(worker.modelAutoCompactTokenLimit === undefined
      ? {}
      : { modelAutoCompactTokenLimit: worker.modelAutoCompactTokenLimit }),
    status,
    origin: "live",
    conversationId: worker.id + "-conversation",
    parentOwnerId: owner?.id ?? worker.ownerId,
    task: worker.task,
    workspaceAccess: worker.workspaceAccess,
    branch: owner?.branch,
    worktreePath: owner?.worktreePath,
    threadId: worker.threadId,
    worktreeOrigin: owner?.worktreeOrigin,
  };
}

export function parseWorkerResultFromTerminalTurn(turn: JsonRecord): {
  status: "completed" | "interrupted" | "error";
  summary: string;
} {
  const status = getString(turn.status);
  if (status === "completed") {
    return {
      status,
      summary:
        workerFinalMessageFromTurn(turn) ??
        "Worker completed without an available final message.",
    };
  }
  if (status === "interrupted") {
    return { status, summary: "Worker was interrupted." };
  }
  if (status === "failed") {
    const error = getRecord(turn.error);
    return {
      status: "error",
      summary: error
        ? formatAppServerError(error)
        : formatAppServerErrorInfo({ message: "Worker turn failed" }),
    };
  }
  throw new Error("Worker turn completed without a terminal status");
}

export function workerFinalMessageFromTurn(
  turn: JsonRecord,
): string | undefined {
  const finalAgentMessage = [...(getArray(turn.items) ?? [])]
    .reverse()
    .map(getRecord)
    .find((item) => item?.type === "agentMessage");
  const summary = getString(finalAgentMessage?.text);
  return summary?.trim() ? summary : undefined;
}

export function workerTurnItemsViewError(turn: JsonRecord): string | undefined {
  switch (getString(turn.itemsView)) {
    case undefined:
    case "full":
      return undefined;
    case "notLoaded":
      return "items were not loaded";
    case "summary":
      return "items contain only a summary";
    default:
      return "items have an unsupported view";
  }
}

export function createWorker(persisted: PersistedWorkerV1): Worker {
  validateProtocolCompactionTokenLimit(persisted.modelAutoCompactTokenLimit);
  return {
    id: persisted.id,
    ownerId: persisted.ownerId,
    clientCreateWorkerId: persisted.clientCreateWorkerId,
    name: persisted.name,
    task: persisted.task,
    prompt: persisted.prompt,
    presetId: persisted.presetId,
    model: persisted.model,
    effort: persisted.effort,
    ...(persisted.modelAutoCompactTokenLimit === undefined
      ? {}
      : { modelAutoCompactTokenLimit: persisted.modelAutoCompactTokenLimit }),
    threadId: persisted.threadId,
    workspaceAccess: persisted.workspaceAccess,
    status: "Idle",
    createdAt: persisted.createdAt,
    ...(persisted.artifacts
      ? { artifacts: persisted.artifacts.map((artifact) => ({ ...artifact })) }
      : {}),
    developerContext: persisted.developerContext,
  };
}

export function summarizeWorker(
  worker: Worker,
  textLimit = 240,
): {
  name: string;
  task: string;
  status: string;
  presetId: string;
  model: string;
  effort?: string;
  workspaceAccess: string;
  createdAt: string;
} {
  return {
    name: worker.name,
    task: clipText(worker.task.trim(), textLimit),
    status: worker.status,
    presetId: worker.presetId,
    model: worker.model,
    ...(worker.effort === undefined ? {} : { effort: worker.effort }),
    workspaceAccess: worker.workspaceAccess,
    createdAt: worker.createdAt,
  };
}
