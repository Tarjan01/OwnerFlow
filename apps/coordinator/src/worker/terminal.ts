import type { Agent, Project, Worker } from "@ownerflow/shared";
import type { CoordinatorLogRecord } from "../diagnostics/logger";
import type { WorkerTerminalErrorSnapshot } from "./controller";
import { clipText, getString, type JsonRecord } from "../support/json";
import {
  parseWorkerResultFromTerminalTurn,
  workerFinalMessageFromTurn,
} from "./state";

const MAX_PROCESSED_WORKER_TERMINAL_TURN_KEYS = 256;

export function workerTurnMessageId(workerId: string, turnId: string): string {
  return "worker-turn:" + workerId + ":" + turnId;
}

const ARTIFACT_LINE = "\nArtifacts: ";
const ARTIFACT_LOOKUP_NOTICE =
  "\nSubmitted Artifacts could not be verified. Use artifact_list to check.";

export function workerReportExtras(
  body: string,
  reply: string,
): string | undefined {
  if (!body.startsWith(reply)) return undefined;
  const extra = body.slice(reply.length);
  return extra === "" ||
    extra.startsWith(ARTIFACT_LINE) ||
    extra === ARTIFACT_LOOKUP_NOTICE
    ? extra
    : undefined;
}

export interface WorkerTerminalControllerHost {
  getWorkerSnapshot(
    projectId: string,
    workerId: string,
  ): { project: Project; owner: Agent; worker: Worker } | undefined;
  getTerminalError(workerId: string): WorkerTerminalErrorSnapshot | undefined;
  clearTerminalError(workerId: string): void;
  applyWorkerTurnSnapshot(
    projectId: string,
    workerId: string,
    turn: JsonRecord,
    recoveryFailed: boolean,
  ): void;
  applyWorkerTerminalPersistenceFailure(
    projectId: string,
    workerId: string,
    turnId: string,
    message: string,
    noticeId?: string,
  ): void;
  clearWorkerTerminalPersistenceFailure(
    projectId: string,
    workerId: string,
    turnId: string,
  ): void;
  getWorkerTurnMessage(
    projectId: string,
    workerId: string,
    turnId: string,
  ): string | undefined;
  enqueueWorkerMessageToOwner(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
    messageId: string;
    body: string;
    workerError?: boolean;
    artifactReferences?: string[];
  }): Promise<void>;
  log(record: CoordinatorLogRecord): Promise<void>;
  resolveTurnWaiter(workerId: string, turnId: string): void;
  listTurnArtifactReferences(
    projectId: string,
    ownerId: string,
    workerId: string,
    turnId: string,
  ): Promise<string[]>;
}

export class WorkerTerminalController {
  private readonly processedTurnKeys = new Map<string, true>();

  constructor(private readonly host: WorkerTerminalControllerHost) {}

  hasProcessedWorkerTerminalTurn(key: string): boolean {
    return this.processedTurnKeys.has(key);
  }

  rememberProcessedWorkerTerminalTurn(key: string): void {
    this.processedTurnKeys.delete(key);
    this.processedTurnKeys.set(key, true);
    while (
      this.processedTurnKeys.size > MAX_PROCESSED_WORKER_TERMINAL_TURN_KEYS
    ) {
      const oldest = this.processedTurnKeys.keys().next().value;
      if (typeof oldest !== "string") break;
      this.processedTurnKeys.delete(oldest);
    }
  }

  forgetProcessedWorkerTerminalTurn(key: string): void {
    this.processedTurnKeys.delete(key);
  }

  async handleWorkerTurnCompleted(
    projectId: string,
    workerId: string,
    thread: JsonRecord,
    turnId: string | undefined,
  ): Promise<void> {
    const snapshot = this.host.getWorkerSnapshot(projectId, workerId);
    if (
      !snapshot ||
      snapshot.owner.kind !== "worker" ||
      !turnId ||
      snapshot.owner.activeTurnId !== turnId
    ) {
      return;
    }

    const key = projectId + ":" + workerId + ":" + turnId;
    if (this.processedTurnKeys.has(key)) {
      this.host.resolveTurnWaiter(workerId, turnId);
      return;
    }
    this.rememberProcessedWorkerTerminalTurn(key);

    let terminalReportWriteFailed = false;
    try {
      const pendingError = this.host.getTerminalError(workerId);
      const result =
        getString(thread.status) === "failed" && pendingError?.turnId === turnId
          ? { status: "error" as const, summary: pendingError.message }
          : parseWorkerResultFromTerminalTurn(thread);
      this.host.applyWorkerTurnSnapshot(projectId, workerId, thread, false);
      if (
        result.status === "completed" &&
        !workerFinalMessageFromTurn(thread)
      ) {
        result.summary =
          this.host.getWorkerTurnMessage(projectId, workerId, turnId)?.trim() ||
          result.summary;
      }

      try {
        await this.enqueueTerminalReport(
          projectId,
          snapshot.worker,
          turnId,
          result,
        );
      } catch (error) {
        terminalReportWriteFailed = true;
        throw error;
      }
      if (result.status === "completed" && pendingError?.turnId === turnId) {
        this.host.clearTerminalError(workerId);
      }
      this.host.clearWorkerTerminalPersistenceFailure(
        projectId,
        workerId,
        turnId,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Worker report could not be saved";
      if (terminalReportWriteFailed) {
        const noticeId =
          "worker-terminal-report-error:" + workerId + ":" + turnId;
        this.host.applyWorkerTerminalPersistenceFailure(
          projectId,
          workerId,
          turnId,
          message,
          noticeId,
        );
        await this.logTerminalReportFailure(
          projectId,
          snapshot.worker.ownerId,
          message,
        );
        await this.enqueueTerminalReportErrorNotice(
          projectId,
          snapshot.worker.ownerId,
          workerId,
          noticeId,
        );
        return;
      }
      this.host.applyWorkerTerminalPersistenceFailure(
        projectId,
        workerId,
        turnId,
        message,
      );
      this.forgetProcessedWorkerTerminalTurn(key);
      throw error;
    } finally {
      this.host.resolveTurnWaiter(workerId, turnId);
    }
  }

  private async enqueueTerminalReportErrorNotice(
    projectId: string,
    ownerId: string,
    workerId: string,
    messageId: string,
  ): Promise<void> {
    try {
      await this.host.enqueueWorkerMessageToOwner({
        projectId,
        ownerId,
        workerId,
        messageId,
        body: "Worker finished, but OwnerFlow could not deliver the final message. Inspect the Worker conversation and submitted Artifacts.",
        workerError: true,
      });
    } catch (noticeError) {
      try {
        await this.host.log({
          severity: "error",
          component: "runtime",
          event: "worker.terminal-report.error-notice.persist.failed",
          projectId,
          ownerId,
          detail: clipText(
            noticeError instanceof Error
              ? noticeError.message
              : "Worker error notice could not be queued",
          ),
        });
      } catch {
        // Preserve the terminal report failure when diagnostic logging fails.
      }
    }
  }

  private async logTerminalReportFailure(
    projectId: string,
    ownerId: string,
    message: string,
  ): Promise<void> {
    try {
      await this.host.log({
        severity: "error",
        component: "runtime",
        event: "worker.terminal-report.persist.failed",
        projectId,
        ownerId,
        detail: clipText(message),
      });
    } catch {
      // Preserve Worker completion after its failure has been projected.
    }
  }

  private async enqueueTerminalReport(
    projectId: string,
    worker: Worker,
    turnId: string,
    result: { status: string; summary: string },
  ): Promise<void> {
    let artifactReferences: string[] = [];
    let artifactLookupFailed = false;
    try {
      artifactReferences = await this.host.listTurnArtifactReferences(
        projectId,
        worker.ownerId,
        worker.id,
        turnId,
      );
    } catch {
      artifactLookupFailed = true;
    }
    const artifactLine = artifactReferences.length
      ? ARTIFACT_LINE + artifactReferences.join(", ")
      : "";
    const artifactLookupNotice = artifactLookupFailed
      ? ARTIFACT_LOOKUP_NOTICE
      : "";
    const message = {
      projectId,
      ownerId: worker.ownerId,
      workerId: worker.id,
      messageId: workerTurnMessageId(worker.id, turnId),
      body: result.summary + artifactLine + artifactLookupNotice,
      ...(artifactReferences.length ? { artifactReferences } : {}),
      ...(result.status === "error" ? { workerError: true } : {}),
    };
    try {
      await this.host.enqueueWorkerMessageToOwner(message);
    } catch {
      await this.host.enqueueWorkerMessageToOwner(message);
    }
  }
}
