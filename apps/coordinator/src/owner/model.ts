import type {
  Agent,
  Project,
  PersistedOwnerV1,
  UpdateOwnerModelRequest,
  UpdateOwnerModelResponse,
} from "@ownerflow/shared";
import {
  formatAppServerErrorInfo,
  getAppServerErrorInfo,
} from "../app-server/client";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type { ProjectOperationHandle } from "../project/lifecycle";
import type { DeferredPromise } from "../support/deferred";
import { sameUpdateOwnerModelRequest } from "../support/identity";

interface PendingOwnerModelChangeRecord {
  ownerId: string;
  request: UpdateOwnerModelRequest;
  promise: Promise<UpdateOwnerModelResponse>;
}

interface OwnerModelSnapshot {
  project: Project;
  owner: Agent;
}

interface PersistedOwnerModelSnapshot {
  projectId: string;
  owner: Pick<PersistedOwnerV1, "model" | "effort" | "modelChangeId">;
}

export interface OwnerModelControllerHost {
  getOwnerSnapshot(ownerId: string): OwnerModelSnapshot | undefined;
  getPersistedOwner(ownerId: string): PersistedOwnerModelSnapshot | undefined;
  resolveOwnerEffort(owner: Agent): string | undefined;
  resolveUpdatedOwnerSettings(
    owner: Agent,
    model: string,
    effort: string | undefined,
  ): { model: string; effort: string };

  assertProjectLifecycleAllowsMutation(projectId: string): void;
  hasPendingCompaction(ownerId: string): boolean;
  hasPendingAction(ownerId: string): boolean;
  assertOwnerMutationAvailable(ownerId: string): void;

  createDeferredPromise<T>(): DeferredPromise<T>;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(operation: ProjectOperationHandle): void;
  persistOwnerModelUpdate(input: {
    projectId: string;
    ownerId: string;
    model: string;
    effort: string;
    modelChangeId: string;
  }): Promise<void>;
  publishOwnerModelUpdate(input: {
    projectId: string;
    ownerId: string;
    model: string;
    effort: string;
  }): OwnerModelSnapshot;
  log(record: CoordinatorLogRecord): Promise<void>;
}

function pendingKey(ownerId: string, modelChangeId: string): string {
  return ownerId + ":" + modelChangeId;
}

export class OwnerModelController {
  private readonly pendingChangesById = new Map<
    string,
    PendingOwnerModelChangeRecord
  >();

  constructor(private readonly host: OwnerModelControllerHost) {}

  hasPending(ownerId: string): boolean {
    return Array.from(this.pendingChangesById.values()).some(
      (entry) => entry.ownerId === ownerId,
    );
  }

  async updateOwnerModel(
    ownerId: string,
    request: UpdateOwnerModelRequest,
    context: { requestId?: string } = {},
  ): Promise<UpdateOwnerModelResponse> {
    const snapshot = this.host.getOwnerSnapshot(ownerId);
    if (!snapshot) {
      throw new Error("Owner not found");
    }
    const { project, owner } = snapshot;
    const persisted = this.host.getPersistedOwner(ownerId);
    if (!persisted) {
      throw new Error("Persisted Owner missing");
    }

    const currentEffort = this.host.resolveOwnerEffort(owner);
    const requestForComparison =
      currentEffort && !request.effort
        ? { ...request, effort: currentEffort }
        : request;

    if (persisted.owner.modelChangeId === request.clientSetOwnerModelId) {
      const persistedModel = owner.model ?? persisted.owner.model ?? "";
      const persistedEffort = currentEffort ?? persisted.owner.effort;
      if (
        persistedModel !== requestForComparison.model ||
        persistedEffort !== requestForComparison.effort
      ) {
        throw new Error(
          "clientSetOwnerModelId conflicts with an existing model change",
        );
      }

      return {
        accepted: true,
        project,
        owner,
        clientSetOwnerModelId: request.clientSetOwnerModelId,
        model: persistedModel,
        effort: persistedEffort ?? "",
      };
    }

    const key = pendingKey(ownerId, request.clientSetOwnerModelId);
    const pending = this.pendingChangesById.get(key);
    if (pending) {
      if (!sameUpdateOwnerModelRequest(pending.request, requestForComparison)) {
        throw new Error(
          "clientSetOwnerModelId conflicts with an in-flight model change",
        );
      }
      return pending.promise;
    }

    this.host.assertProjectLifecycleAllowsMutation(project.id);

    if (this.hasPending(ownerId)) {
      throw new Error("Owner model change is already in progress");
    }

    if (this.host.hasPendingCompaction(ownerId)) {
      throw new Error(
        "Wait for context compaction to finish before changing the model",
      );
    }

    if (this.host.hasPendingAction(ownerId)) {
      throw new Error(
        "Resolve the pending Action Required before changing the model",
      );
    }

    this.host.assertOwnerMutationAvailable(ownerId);

    if (
      (owner.status !== "Idle" && owner.status !== "Interrupted") ||
      owner.activeTurnId
    ) {
      throw new Error(
        "Model changes require an Idle or Interrupted Owner with no active turn",
      );
    }

    const selectedSettings = this.host.resolveUpdatedOwnerSettings(
      owner,
      request.model,
      request.effort,
    );
    request = {
      ...request,
      ...selectedSettings,
    };
    const selectedEffort = selectedSettings.effort;

    if (owner.model === request.model && currentEffort === selectedEffort) {
      return {
        accepted: true,
        project,
        owner,
        clientSetOwnerModelId: request.clientSetOwnerModelId,
        model: request.model,
        effort: selectedEffort,
      };
    }

    const deferred =
      this.host.createDeferredPromise<UpdateOwnerModelResponse>();
    this.pendingChangesById.set(key, {
      ownerId,
      request,
      promise: deferred.promise,
    });
    const projectOperation = this.host.beginProjectOperation(project.id);

    void (async (): Promise<void> => {
      this.host.assertProjectLifecycleAllowsMutation(project.id);
      await this.host.persistOwnerModelUpdate({
        projectId: persisted.projectId,
        ownerId,
        model: request.model,
        effort: selectedEffort,
        modelChangeId: request.clientSetOwnerModelId,
      });

      const nextSnapshot = this.host.publishOwnerModelUpdate({
        projectId: project.id,
        ownerId,
        model: request.model,
        effort: selectedEffort,
      });
      deferred.resolve({
        accepted: true,
        project: nextSnapshot.project,
        owner: nextSnapshot.owner,
        clientSetOwnerModelId: request.clientSetOwnerModelId,
        model: request.model,
        effort: selectedEffort,
      });
    })()
      .catch(async (error) => {
        const safeError = getAppServerErrorInfo(
          error,
          "Unexpected app-server failure",
        );
        const visibleMessage = formatAppServerErrorInfo(safeError);
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "owner.model.update.failed",
          requestId: context.requestId,
          projectId: project.id,
          ownerId,
          category: safeError.category,
          upstreamStatus: safeError.upstreamStatus,
          detail: visibleMessage,
        });
        deferred.reject(new Error(visibleMessage));
      })
      .finally(() => {
        this.pendingChangesById.delete(key);
        this.host.finishProjectOperation(projectOperation);
      });

    return deferred.promise;
  }
}
