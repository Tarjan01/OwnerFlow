import {
  EMPTY_BASE_INSTRUCTIONS,
  parseStartedThreadResponse,
} from "../app-server/protocol";
import type { ProtocolSessionRefV1 } from "@ownerflow/agent-protocol";
import { protocolLogicalThreadId } from "../protocol/runtime";
import type { JsonRecord } from "../support/json";
import type {
  WorkerCreationTransportLease,
  WorkerMcpBindingHandle,
  WorkerRecoveryTransportLease,
} from "./controller";

interface WorkerThreadTransport {
  request<T = unknown>(method: string, params: unknown): Promise<T>;
}

interface WorkerBindingLease {
  config: JsonRecord;
  handle: WorkerMcpBindingHandle;
}

export interface WorkerTransportHost {
  ensureAppServer(): Promise<WorkerThreadTransport>;
  createBindingLease(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
  }): WorkerBindingLease | undefined;
  isCurrent(transport: WorkerThreadTransport): boolean;
  discardWorkerBindings(projectId: string, workerId: string): void;
  createProtocolSession(model: string): ProtocolSessionRefV1;
  resumeProtocolSession(ref: ProtocolSessionRefV1, model: string): void;
  isProtocolSessionCurrent(ref: ProtocolSessionRefV1): boolean;
  discardProtocolSession(ref: ProtocolSessionRefV1): void;
}

function workerThreadConfig(input: {
  bindingConfig?: JsonRecord;
  modelContextWindow?: number;
  modelAutoCompactTokenLimit?: number;
}): JsonRecord | undefined {
  if (
    !input.bindingConfig &&
    input.modelContextWindow === undefined &&
    input.modelAutoCompactTokenLimit === undefined
  ) {
    return undefined;
  }

  const config: JsonRecord = { ...(input.bindingConfig ?? {}) };
  if (input.modelContextWindow !== undefined) {
    config.model_context_window = input.modelContextWindow;
  }
  if (input.modelAutoCompactTokenLimit !== undefined) {
    config.model_auto_compact_token_limit = input.modelAutoCompactTokenLimit;
  }
  return config;
}

export async function createWorkerCreationTransport(
  host: WorkerTransportHost,
  projectId: string,
  ownerId: string,
  workerId: string,
  runtimeKind: "app-server" | "protocol" = "app-server",
): Promise<WorkerCreationTransportLease> {
  if (runtimeKind === "app-server") {
    const appServer = await host.ensureAppServer();
    const bindingLease = host.createBindingLease({
      projectId,
      ownerId,
      workerId,
    });
    return {
      runtimeKind: "app-server",
      isCurrent: () => host.isCurrent(appServer),
      prepareMcpBinding: () => bindingLease?.handle,
      startThread: async (input) => {
        const config = workerThreadConfig({
          bindingConfig: bindingLease?.config,
          modelContextWindow: input.modelContextWindow,
          modelAutoCompactTokenLimit: input.modelAutoCompactTokenLimit,
        });
        const response = await appServer.request("thread/start", {
          cwd: input.cwd,
          developerInstructions: input.developerInstructions,
          model: input.model,
          sandbox: input.sandbox,
          runtimeWorkspaceRoots: input.runtimeWorkspaceRoots,
          ...(config ? { config } : {}),
        });
        return parseStartedThreadResponse(response);
      },
      unsubscribeThread: (threadId) =>
        appServer
          .request("thread/unsubscribe", { threadId })
          .then(() => undefined),
    };
  }
  let startedRef: ProtocolSessionRefV1 | undefined;
  return {
    runtimeKind: "protocol",
    isCurrent: () => true,
    prepareMcpBinding: () => undefined,
    startThread: async (input) => {
      const protocolRef = host.createProtocolSession(input.model);
      startedRef = protocolRef;
      const threadId = protocolLogicalThreadId(protocolRef);
      return {
        threadId,
        thread: { id: threadId, turns: [] },
        runtimeKind: "protocol",
        protocolRef,
      };
    },
    unsubscribeThread: async () => {
      if (startedRef) host.discardProtocolSession(startedRef);
    },
  };
}

export async function createWorkerRecoveryTransport(
  host: WorkerTransportHost,
  projectId: string,
  ownerId: string,
  workerId: string,
  runtime: {
    runtimeKind?: "app-server" | "protocol";
    protocolRef?: ProtocolSessionRefV1;
    model?: string;
  } = {},
): Promise<WorkerRecoveryTransportLease> {
  if (runtime.runtimeKind === "protocol") {
    if (!runtime.protocolRef || !runtime.model) {
      throw new Error(
        "Protocol Worker recovery is missing its persisted session ref",
      );
    }
    host.resumeProtocolSession(runtime.protocolRef, runtime.model);
    return {
      runtimeKind: "protocol",
      isCurrent: () => host.isProtocolSessionCurrent(runtime.protocolRef!),
      discardExistingMcpBinding: () => {},
      prepareMcpBinding: () => undefined,
      resumeThread: async () => ({
        threadId: protocolLogicalThreadId(runtime.protocolRef!),
        thread: {
          id: protocolLogicalThreadId(runtime.protocolRef!),
          turns: [],
        },
        runtimeKind: "protocol",
        protocolRef: runtime.protocolRef,
      }),
    };
  }
  const appServer = await host.ensureAppServer();
  const bindingLease = host.createBindingLease({
    projectId,
    ownerId,
    workerId,
  });

  return {
    runtimeKind: "app-server",
    isCurrent: () => host.isCurrent(appServer),
    discardExistingMcpBinding: () =>
      host.discardWorkerBindings(projectId, workerId),
    prepareMcpBinding: () => bindingLease?.handle,
    resumeThread: async (input) => {
      const config = workerThreadConfig({
        bindingConfig: bindingLease?.config,
        modelContextWindow: input.modelContextWindow,
        modelAutoCompactTokenLimit: input.modelAutoCompactTokenLimit,
      });
      const response = await appServer.request("thread/resume", {
        threadId: input.threadId,
        cwd: input.cwd,
        baseInstructions: EMPTY_BASE_INSTRUCTIONS,
        developerInstructions: input.developerInstructions,
        model: input.model,
        sandbox: input.sandbox,
        runtimeWorkspaceRoots: input.runtimeWorkspaceRoots,
        ...(config ? { config } : {}),
      });
      return parseStartedThreadResponse(response, "thread/resume");
    },
  };
}
