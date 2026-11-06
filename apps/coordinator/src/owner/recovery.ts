import type { PersistedDeveloperContextV1 } from "@ownerflow/shared";
import { renderOwnerDeveloperInstruction } from "../promptRegistry";
import { getRecord, type JsonRecord } from "../support/json";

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
}

export interface OwnerRecoveryAppServerLease {
  resumeThread(input: {
    threadId: string;
    cwd: string;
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

  dispatchNextQueuedMessage(projectId: string, ownerId: string): void;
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

    const appServer = await this.host.acquireAppServer();
    if (!this.host.isProjectLoaded(projectId)) {
      return;
    }

    let threadResumeSucceeded = false;
    try {
      const mcpBinding = this.host.createOwnerMcpBinding(projectId, owner.id);
      this.host.discardOwnerBindings(projectId, owner.id);
      const developerInstructions =
        owner.developerContext?.developerInstructions ??
        renderOwnerDeveloperInstruction({
          ownerName: owner.name,
          resolvedProfilePrompt: owner.prompt,
        });
      const response = await appServer.resumeThread({
        threadId: owner.threadId,
        cwd: owner.worktreePath,
        developerInstructions,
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

      const developerContext = owner.developerContext
        ? undefined
        : {
            developerInstructions,
            provenance: "legacy-resume" as const,
          };
      if (
        developerContext !== undefined ||
        this.host.hasPersistedOwnerRecoveryError(projectId, owner.id)
      ) {
        await this.host.persistRecoveredOwner({
          projectId,
          ownerId: owner.id,
          ...(developerContext === undefined ? {} : { developerContext }),
        });
      }
      this.host.publishRecoveredOwner({
        projectId,
        ownerId: owner.id,
        branch: owner.branch,
        worktreePath: owner.worktreePath,
        threadId: owner.threadId,
      });
      this.host.dispatchNextQueuedMessage(projectId, owner.id);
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
}
