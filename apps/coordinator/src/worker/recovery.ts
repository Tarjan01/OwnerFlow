import type { Agent, Project } from "@ownerflow/shared";
import { validateProtocolCompactionTokenLimit } from "@ownerflow/agent-protocol";
import { formatAppServerError } from "../app-server/client";
import type {
  ProjectOperationHandle,
  WorkerResumeOptions,
} from "../project/lifecycle";
import { getOwnerFlowResearchRepositoriesDir } from "../storage/persistence";
import { workerPermissionForPreset } from "./permissions";
import {
  appendWorkerTemporaryDocumentsInstruction,
  renderWorkerDeveloperInstruction,
  replaceWorkerArtifactStagingInstruction,
} from "../promptRegistry";
import { getActiveTurnId } from "../app-server/threadContext";
import type { JsonRecord } from "../support/json";
import type {
  WorkerMcpBindingHandle,
  WorkerRecoveryTransportLease,
  WorkerRuntimeUpdate,
} from "./controller";

export interface WorkerRecoveryControllerHost {
  getProject(projectId: string): Project | undefined;
  getOwner(projectId: string, ownerId: string): Agent | undefined;
  prepareWorkerArtifactStaging(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
  ): Promise<string>;
  prepareWorkerTemporaryDocuments(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<string>;
  isShuttingDown(): boolean;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(operation: ProjectOperationHandle): void;
  acquireWorkerRecoveryTransport(
    projectId: string,
    ownerId: string,
    workerId: string,
    runtime: Pick<
      import("@ownerflow/shared").PersistedWorkerV1,
      "runtimeKind" | "protocolRef" | "model"
    >,
  ): Promise<WorkerRecoveryTransportLease>;
  updateWorkerRuntime(
    projectId: string,
    workerId: string,
    values: WorkerRuntimeUpdate,
  ): Promise<boolean>;
  applyWorkerThreadSnapshot(
    projectId: string,
    workerId: string,
    thread: JsonRecord,
    recoveryFailed: boolean,
  ): void;
  interruptWorkerOperation(workerId: string): Promise<void>;
  waitForWorkerTurnTerminal(
    projectId: string,
    workerId: string,
    turnId: string,
  ): Promise<void>;
}

export class WorkerRecoveryController {
  constructor(private readonly host: WorkerRecoveryControllerHost) {}

  async resumeWorker(
    projectId: string,
    worker: import("@ownerflow/shared").PersistedWorkerV1,
    options: WorkerResumeOptions = {},
  ): Promise<void> {
    validateProtocolCompactionTokenLimit(worker.modelAutoCompactTokenLimit);
    const project = this.host.getProject(projectId);
    const owner = this.host.getOwner(projectId, worker.ownerId);
    if (!project || !owner?.worktreePath) return;

    const operation = this.host.beginProjectOperation(projectId);
    let lease: WorkerRecoveryTransportLease | undefined;
    let binding: WorkerMcpBindingHandle | undefined;
    let resumeSucceeded = false;
    try {
      lease = await this.host.acquireWorkerRecoveryTransport(
        projectId,
        worker.ownerId,
        worker.id,
        worker,
      );
      if (this.host.isShuttingDown()) return;
      const runtimeKind = lease.runtimeKind ?? "app-server";
      if (runtimeKind === "app-server") {
        lease.discardExistingMcpBinding();
        binding = lease.prepareMcpBinding();
      }

      const stagingPath = await this.host.prepareWorkerArtifactStaging(
        projectId,
        worker.ownerId,
        worker.id,
        worker.name,
      );
      const temporaryDocumentsPath =
        await this.host.prepareWorkerTemporaryDocuments(
          projectId,
          worker.ownerId,
          worker.id,
        );
      const ownerProfile = [
        "Owner: " + owner.name,
        "Prompt: " + owner.prompt,
      ].join(String.fromCharCode(10));
      const developerInstructions = worker.developerContext
        ? appendWorkerTemporaryDocumentsInstruction(
            replaceWorkerArtifactStagingInstruction(
              worker.developerContext.developerInstructions,
              stagingPath,
            ),
            temporaryDocumentsPath,
          )
        : renderWorkerDeveloperInstruction({
            ownerName: owner.name,
            ownerProfile,
            baseCommit: project.baseCommit ?? "unborn repository",
            workspaceAccess: worker.workspaceAccess,
            stagingPath,
            temporaryDocumentsPath,
            researchRepositoriesPath: getOwnerFlowResearchRepositoriesDir(),
            profilePrompt: worker.prompt,
          });
      const permission = await workerPermissionForPreset({
        workspaceAccess: worker.workspaceAccess,
        ownerWorktreePath: owner.worktreePath,
        stagingPath,
        temporaryDocumentsPath,
        presetId: worker.presetId,
      });
      const response = await lease.resumeThread({
        threadId: worker.threadId,
        cwd: owner.worktreePath,
        developerInstructions,
        model: worker.model,
        sandbox: permission.sandbox,
        runtimeWorkspaceRoots: permission.runtimeWorkspaceRoots,
        ...(worker.modelContextWindow === undefined
          ? {}
          : { modelContextWindow: worker.modelContextWindow }),
        ...(worker.modelAutoCompactTokenLimit === undefined
          ? {}
          : {
              modelAutoCompactTokenLimit: worker.modelAutoCompactTokenLimit,
            }),
      });
      resumeSucceeded = true;

      await this.host.updateWorkerRuntime(projectId, worker.id, {
        threadId: worker.threadId,
        runtimeKind,
        ...(response.protocolRef ? { protocolRef: response.protocolRef } : {}),
        ...(worker.developerContext
          ? {}
          : {
              developerContext: {
                developerInstructions,
                provenance: "legacy-resume",
              },
            }),
      });
      if (this.host.isShuttingDown() || !lease.isCurrent()) {
        binding?.discard();
        return;
      }
      binding?.register(worker.threadId);
      if (runtimeKind === "app-server") {
        this.host.applyWorkerThreadSnapshot(
          projectId,
          worker.id,
          response.thread,
          false,
        );
      } else {
        this.host.applyWorkerThreadSnapshot(
          projectId,
          worker.id,
          { id: worker.threadId, turns: [] },
          false,
        );
        await this.host.updateWorkerRuntime(projectId, worker.id, {
          status: "Idle",
          runtimeError: null,
        });
      }

      const activeTurnId =
        runtimeKind === "app-server"
          ? getActiveTurnId(response.thread)
          : undefined;
      if (activeTurnId && options.coldStart) {
        await this.host.interruptWorkerOperation(worker.id);
        await this.host.waitForWorkerTurnTerminal(
          projectId,
          worker.id,
          activeTurnId,
        );
      }
    } catch (error) {
      binding?.discard();
      if (this.host.isShuttingDown()) return;
      if (resumeSucceeded && !options.coldStart) throw error;
      if (!lease || !lease.isCurrent()) {
        if (options.coldStart) return;
        throw error;
      }
      const visibleMessage = formatAppServerError(error);
      await this.host.updateWorkerRuntime(projectId, worker.id, {
        status: "Recovery failed",
        runtimeError: visibleMessage,
      });
      if (options.throwOnFailure) throw new Error(visibleMessage);
    } finally {
      this.host.finishProjectOperation(operation);
    }
  }
}
