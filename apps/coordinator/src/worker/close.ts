import type {
  Agent,
  ArtifactArchiveMetadata,
  CloseWorkerRequest,
  CloseWorkerResponse,
  Project,
  Worker,
} from "@ownerflow/shared";
import { AppServerRequestError } from "../app-server/client";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type { ProjectOperationHandle } from "../project/lifecycle";

export interface WorkerCloseTransportLease {
  isCurrent(): boolean;
  deleteThread(threadId: string): Promise<void>;
}

export interface WorkerCloseControllerHost {
  getWorkerSnapshot(
    projectId: string,
    workerId: string,
  ): { project: Project; owner: Agent; worker: Worker } | undefined;
  assertAcceptingRequests(): void;
  assertProjectLifecycleAllowsMutation(projectId: string): void;
  hasPendingActionForWorker(workerId: string): boolean;
  hasPendingCompactionForWorker(workerId: string): boolean;
  hasWorkerOperation(workerId: string): boolean;
  hasQueuedMessagesForWorker(projectId: string, workerId: string): boolean;
  enqueueWorkerCloseOperation<T>(
    workerId: string,
    operation: () => Promise<T> | T,
  ): Promise<T>;
  acquireWorkerCloseTransport(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<WorkerCloseTransportLease>;
  discardWorkerBindings(projectId: string, workerId: string): void;
  archiveWorkerArtifacts(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
    workerName: string;
    archiveAt: string;
  }): Promise<ArtifactArchiveMetadata[]>;
  persistWorkerArchive(
    projectId: string,
    archivedArtifacts: readonly ArtifactArchiveMetadata[],
  ): Promise<void>;
  removeWorkerArtifactStaging(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
  ): Promise<void>;
  removeWorkerTemporaryDocuments(
    projectId: string,
    ownerId: string,
    workerId: string,
  ): Promise<void>;
  commitWorkerClosed(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
    workerName: string;
    archivedArtifacts: readonly ArtifactArchiveMetadata[];
  }): Promise<Project>;
  beginProjectOperation(projectId: string): ProjectOperationHandle;
  finishProjectOperation(operation: ProjectOperationHandle): void;
  log(record: CoordinatorLogRecord): Promise<void>;
  now(): Date;
}

interface WorkerCloseRecord {
  projectId: string;
  workerId: string;
  ownerId: string;
  workerName: string;
  threadId: string;
  archiveAt?: string;
  archivedArtifacts?: ArtifactArchiveMetadata[];
  threadDeleted: boolean;
  bindingsDiscarded: boolean;
  committedProject?: Project;
  stagingRemoved: boolean;
  promise?: Promise<CloseWorkerResponse>;
  response?: CloseWorkerResponse;
}

function isWorkerBusy(worker: Worker, owner: Agent): boolean {
  return Boolean(
    owner.activeTurnId ||
    worker.status === "Active" ||
    worker.status === "Running" ||
    worker.status === "Action required" ||
    worker.status === "Interrupting",
  );
}

function isMissingThreadError(error: unknown): boolean {
  const message =
    error instanceof AppServerRequestError
      ? error.info.message
      : error instanceof Error
        ? error.message
        : "";
  return /(?:thread|conversation).*(?:not found|missing|unknown|does not exist|no such)/i.test(
    message,
  );
}

export class WorkerCloseController {
  private readonly recordsByClientId = new Map<string, WorkerCloseRecord>();

  constructor(private readonly host: WorkerCloseControllerHost) {}

  hasPending(workerId: string): boolean {
    return Array.from(this.recordsByClientId.values()).some(
      (record) => record.workerId === workerId && record.promise !== undefined,
    );
  }

  async closeWorker(
    projectId: string,
    workerId: string,
    request: CloseWorkerRequest,
    context: { requestId?: string } = {},
  ): Promise<CloseWorkerResponse> {
    const clientCloseWorkerId = request.clientCloseWorkerId.trim();
    if (!clientCloseWorkerId) {
      throw new Error("clientCloseWorkerId must be a non-empty string");
    }

    const existing = this.recordsByClientId.get(clientCloseWorkerId);
    if (existing) {
      if (existing.projectId !== projectId || existing.workerId !== workerId) {
        throw new Error(
          "clientCloseWorkerId conflicts with another Worker close",
        );
      }
      if (existing.promise) {
        return existing.promise;
      }
      if (existing.response) {
        return existing.response;
      }
    }

    const snapshot = this.host.getWorkerSnapshot(projectId, workerId);
    if (!snapshot && !existing?.committedProject) {
      throw new Error("Worker not found");
    }
    const record =
      existing ??
      (snapshot
        ? {
            projectId,
            workerId,
            ownerId: snapshot.worker.ownerId,
            workerName: snapshot.worker.name,
            threadId: snapshot.worker.threadId,
            threadDeleted: false,
            bindingsDiscarded: false,
            stagingRemoved: false,
          }
        : undefined);
    if (!record) {
      throw new Error("Worker close record is unavailable");
    }
    if (snapshot && snapshot.worker.name !== record.workerName) {
      throw new Error("Worker identity changed during close retry");
    }

    this.host.assertAcceptingRequests();
    this.host.assertProjectLifecycleAllowsMutation(projectId);
    const operation = this.runClose(record, request, context);
    record.promise = operation;
    this.recordsByClientId.set(clientCloseWorkerId, record);
    try {
      return await operation;
    } finally {
      if (record.promise === operation) {
        record.promise = undefined;
      }
    }
  }

  private async runClose(
    record: WorkerCloseRecord,
    request: CloseWorkerRequest,
    context: { requestId?: string },
  ): Promise<CloseWorkerResponse> {
    if (record.committedProject && !record.stagingRemoved) {
      await this.host.removeWorkerArtifactStaging(
        record.projectId,
        record.ownerId,
        record.workerId,
        record.workerName,
      );
      record.stagingRemoved = true;
      const response = this.createResponse(record, request);
      record.response = response;
      return response;
    }
    if (record.response) {
      return record.response;
    }

    const initialSnapshot = this.host.getWorkerSnapshot(
      record.projectId,
      record.workerId,
    );
    if (!initialSnapshot) {
      throw new Error("Worker is no longer available for close");
    }
    const operation = this.host.beginProjectOperation(record.projectId);
    try {
      this.host.assertProjectLifecycleAllowsMutation(record.projectId);
      this.assertCloseReady(record);
      this.assertTerminal(initialSnapshot);

      return await this.host.enqueueWorkerCloseOperation(record.workerId, () =>
        this.finalizeClose(record, request),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.host.log({
        severity: "error",
        component: "runtime",
        event: "worker.close.failed",
        requestId: context.requestId,
        projectId: record.projectId,
        ownerId: record.ownerId,
        detail: message,
      });
      throw new Error(message);
    } finally {
      this.host.finishProjectOperation(operation);
    }
  }

  private async finalizeClose(
    record: WorkerCloseRecord,
    request: CloseWorkerRequest,
  ): Promise<CloseWorkerResponse> {
    const current = this.host.getWorkerSnapshot(
      record.projectId,
      record.workerId,
    );
    if (!current) {
      throw new Error("Worker disappeared before close");
    }
    this.assertTerminal(current);
    record.archiveAt ??= this.host.now().toISOString();
    record.archivedArtifacts = await this.host.archiveWorkerArtifacts({
      projectId: record.projectId,
      ownerId: record.ownerId,
      workerId: record.workerId,
      workerName: record.workerName,
      archiveAt: record.archiveAt,
    });
    await this.host.persistWorkerArchive(
      record.projectId,
      record.archivedArtifacts,
    );

    if (!record.threadDeleted) {
      const transport = await this.host.acquireWorkerCloseTransport(
        record.projectId,
        record.ownerId,
        record.workerId,
      );
      if (!transport.isCurrent()) {
        throw new Error("App Server transport changed while closing Worker");
      }
      try {
        await transport.deleteThread(record.threadId);
      } catch (error) {
        if (!isMissingThreadError(error)) {
          throw error;
        }
      }
      record.threadDeleted = true;
    }
    if (!record.bindingsDiscarded) {
      this.host.discardWorkerBindings(record.projectId, record.workerId);
      record.bindingsDiscarded = true;
    }

    await this.host.removeWorkerTemporaryDocuments(
      record.projectId,
      record.ownerId,
      record.workerId,
    );

    if (!record.committedProject) {
      record.committedProject = await this.host.commitWorkerClosed({
        projectId: record.projectId,
        ownerId: record.ownerId,
        workerId: record.workerId,
        workerName: record.workerName,
        archivedArtifacts: record.archivedArtifacts ?? [],
      });
    }
    if (!record.stagingRemoved) {
      await this.host.removeWorkerArtifactStaging(
        record.projectId,
        record.ownerId,
        record.workerId,
        record.workerName,
      );
      record.stagingRemoved = true;
    }

    const response = this.createResponse(record, request);
    record.response = response;
    return response;
  }

  private assertCloseReady(record: WorkerCloseRecord): void {
    if (this.host.hasWorkerOperation(record.workerId)) {
      throw new Error("Worker operation is already in progress");
    }
    if (
      this.host.hasQueuedMessagesForWorker(record.projectId, record.workerId)
    ) {
      throw new Error(
        "Send or remove queued messages before closing the Worker",
      );
    }
    if (this.host.hasPendingActionForWorker(record.workerId)) {
      throw new Error("Resolve the pending Action before closing the Worker");
    }
    if (this.host.hasPendingCompactionForWorker(record.workerId)) {
      throw new Error("Wait for context compaction before closing the Worker");
    }
  }

  private assertTerminal(snapshot: { owner: Agent; worker: Worker }): void {
    if (
      snapshot.owner.activeTurnId ||
      isWorkerBusy(snapshot.worker, snapshot.owner)
    ) {
      throw new Error("Worker must reach a terminal state before closing");
    }
    if (this.host.hasPendingActionForWorker(snapshot.worker.id)) {
      throw new Error("Resolve the pending Action before closing the Worker");
    }
    if (this.host.hasPendingCompactionForWorker(snapshot.worker.id)) {
      throw new Error("Wait for context compaction before closing the Worker");
    }
  }

  private createResponse(
    record: WorkerCloseRecord,
    request: CloseWorkerRequest,
  ): CloseWorkerResponse {
    if (!record.committedProject) {
      throw new Error("Worker close commit is incomplete");
    }
    return {
      accepted: true,
      project: record.committedProject,
      workerName: record.workerName,
      clientCloseWorkerId: request.clientCloseWorkerId,
      archivedArtifacts: record.archivedArtifacts ?? [],
    };
  }
}
