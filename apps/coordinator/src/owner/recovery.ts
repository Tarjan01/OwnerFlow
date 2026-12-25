import type {
  PersistedDeveloperContextV1,
  PersistedAgentRuntimeKindV1,
} from "@ownerflow/shared";
import type { ProtocolSessionRefV1 } from "@ownerflow/agent-protocol";
import {
  getArray,
  getRecord,
  getString,
  type JsonRecord,
} from "../support/json";
import { EMPTY_BASE_INSTRUCTIONS } from "../app-server/protocol";

export interface OwnerRecoveryOwner {
  id: string;
  recoveryError?: string;
  developerContext?: PersistedDeveloperContextV1;
  name: string;
  prompt: string;
  branch: string;
  worktreePath: string;
  threadId: string;
  model?: string;
  runtimeKind?: PersistedAgentRuntimeKindV1;
  protocolRef?: ProtocolSessionRefV1;
}

export interface OwnerRecoveryAppServerLease {
  resumeThread(input: {
    threadId: string;
    cwd: string;
    baseInstructions: string;
    developerInstructions: string;
    model?: string;
    config?: JsonRecord;
  }): Promise<unknown>;
  isCurrent(): boolean;
}

interface OwnerRecoveryMcpBindingLease {
  config: JsonRecord;
  register(threadId: string): void;
}

export interface OwnerRecoveryOptions {
  throwOnFailure?: boolean;
  clearRuntimeRecovery?: boolean;
  forceRecovery?: boolean;
}

export interface OwnerRecoveryControllerHost {
  isProjectLoaded(projectId: string): boolean;
  isShuttingDown(): boolean;
  isAppServerFailed(): boolean;
  acquireAppServer(): Promise<OwnerRecoveryAppServerLease>;
  resumeProtocolSession(ref: ProtocolSessionRefV1, model: string): void;
  isProtocolSessionCurrent(ref: ProtocolSessionRefV1): boolean;

  createOwnerMcpBinding(
    projectId: string,
    ownerId: string,
  ): OwnerRecoveryMcpBindingLease | undefined;
  discardOwnerBindings(projectId: string, ownerId: string): void;

  applyOwnerThreadSnapshot(
    projectId: string,
    ownerId: string,
    thread: JsonRecord,
  ): void;
  hasPersistedOwnerRecoveryError(projectId: string, ownerId: string): boolean;
  persistRecoveredOwner(input: {
    projectId: string;
    ownerId: string;
    developerContext?: PersistedDeveloperContextV1;
  }): Promise<void>;
  publishRecoveredOwner(input: {
    projectId: string;
    ownerId: string;
    branch: string;
    worktreePath: string;
    threadId: string;
  }): void;
  persistOwnerRecoveryFailure(
    projectId: string,
    ownerId: string,
    message: string,
  ): Promise<void>;
  publishOwnerRecoveryFailure(
    projectId: string,
    ownerId: string,
    message: string,
  ): void;

  dispatchNextQueuedMessage(
    projectId: string,
    ownerId: string,
    options: {
      recoveredPauseSource?: "recovered-interrupted" | "turn-failure";
      isCurrent: () => boolean;
    },
  ): void;
  clearRuntimeRecoveryIfFailed(): void;
  formatAppServerError(error: unknown): string;
}

export class OwnerRecoveryController {
  constructor(private readonly host: OwnerRecoveryControllerHost) {}

  async resumeOwner(
    projectId: string,
    owner: OwnerRecoveryOwner,
    options: OwnerRecoveryOptions = {},
  ): Promise<void> {
    const throwOnFailure = options.throwOnFailure ?? false;
    const clearRuntimeRecovery = options.clearRuntimeRecovery ?? true;
    const forceRecovery = options.forceRecovery ?? false;
    if (owner.recoveryError && !forceRecovery) {
      return;
    }

    if (owner.runtimeKind === "protocol") {
      await this.resumeProtocolOwner(projectId, owner, {
        throwOnFailure,
        clearRuntimeRecovery,
      });
      return;
    }

    const appServer = await this.host.acquireAppServer();
    if (!this.host.isProjectLoaded(projectId)) {
      return;
    }

    let threadResumeSucceeded = false;
    try {
      const mcpBinding = this.host.createOwnerMcpBinding(projectId, owner.id);
      this.host.discardOwnerBindings(projectId, owner.id);
      const response = await appServer.resumeThread({
        threadId: owner.threadId,
        cwd: owner.worktreePath,
        baseInstructions: EMPTY_BASE_INSTRUCTIONS,
        developerInstructions: "",
        ...(owner.model ? { model: owner.model } : {}),
        ...(mcpBinding ? { config: mcpBinding.config } : {}),
      });
      const threadRecord = getRecord(getRecord(response)?.thread);
      if (!threadRecord) {
        throw new Error("thread/resume did not return a thread");
      }
      threadResumeSucceeded = true;
      if (this.host.isShuttingDown() || !appServer.isCurrent()) {
        return;
      }
      if (mcpBinding) {
        this.host.discardOwnerBindings(projectId, owner.id);
        mcpBinding.register(owner.threadId);
      }

      if (this.host.isShuttingDown() || !appServer.isCurrent()) {
        return;
      }
      this.host.applyOwnerThreadSnapshot(projectId, owner.id, threadRecord);
      if (this.host.isShuttingDown() || !appServer.isCurrent()) {
        return;
      }

      if (this.host.hasPersistedOwnerRecoveryError(projectId, owner.id)) {
        await this.host.persistRecoveredOwner({
          projectId,
          ownerId: owner.id,
        });
      }
      this.host.publishRecoveredOwner({
        projectId,
        ownerId: owner.id,
        branch: owner.branch,
        worktreePath: owner.worktreePath,
        threadId: owner.threadId,
      });
      const latestTurn = getRecord(getArray(threadRecord.turns)?.at(-1));
      const latestStatus = getString(latestTurn?.status);
      this.host.dispatchNextQueuedMessage(projectId, owner.id, {
        recoveredPauseSource:
          latestStatus === "interrupted"
            ? "recovered-interrupted"
            : latestStatus === "failed"
              ? "turn-failure"
              : undefined,
        isCurrent: () => !this.host.isShuttingDown() && appServer.isCurrent(),
      });
      if (this.host.isShuttingDown() || !appServer.isCurrent()) {
        return;
      }
      if (clearRuntimeRecovery) {
        this.host.clearRuntimeRecoveryIfFailed();
      }
    } catch (error) {
      if (this.host.isShuttingDown()) {
        return;
      }
      if (threadResumeSucceeded) {
        throw error;
      }
      if (this.host.isAppServerFailed() || !appServer.isCurrent()) {
        throw error;
      }
      const visibleMessage = this.host.formatAppServerError(error);
      await this.host.persistOwnerRecoveryFailure(
        projectId,
        owner.id,
        visibleMessage,
      );
      this.host.publishOwnerRecoveryFailure(
        projectId,
        owner.id,
        visibleMessage,
      );
      if (throwOnFailure) {
        throw new Error(visibleMessage);
      }
    }
  }

  private async resumeProtocolOwner(
    projectId: string,
    owner: OwnerRecoveryOwner,
    options: { throwOnFailure: boolean; clearRuntimeRecovery: boolean },
  ): Promise<void> {
    try {
      if (!owner.protocolRef || !owner.model) {
        throw new Error(
          "Protocol Owner recovery is missing its persisted session ref",
        );
      }
      this.host.resumeProtocolSession(owner.protocolRef, owner.model);
      if (this.host.isShuttingDown() || !this.host.isProjectLoaded(projectId)) {
        return;
      }
      if (this.host.hasPersistedOwnerRecoveryError(projectId, owner.id)) {
        await this.host.persistRecoveredOwner({ projectId, ownerId: owner.id });
      }
      this.host.publishRecoveredOwner({
        projectId,
        ownerId: owner.id,
        branch: owner.branch,
        worktreePath: owner.worktreePath,
        threadId: owner.threadId,
      });
      this.host.dispatchNextQueuedMessage(projectId, owner.id, {
        isCurrent: () =>
          !this.host.isShuttingDown() &&
          this.host.isProtocolSessionCurrent(owner.protocolRef!),
      });
      if (options.clearRuntimeRecovery)
        this.host.clearRuntimeRecoveryIfFailed();
    } catch (error) {
      if (this.host.isShuttingDown()) return;
      const message = this.host.formatAppServerError(error);
      await this.host.persistOwnerRecoveryFailure(projectId, owner.id, message);
      this.host.publishOwnerRecoveryFailure(projectId, owner.id, message);
      if (options.throwOnFailure) throw new Error(message);
    }
  }
}
