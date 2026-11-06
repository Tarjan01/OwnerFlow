import type { Agent, Project } from "@ownerflow/shared";

export interface WorkerTerminalPersistenceFailure {
  projectId: string;
  turnId: string | undefined;
  message: string;
  noticeId?: string;
}

interface WorkerTerminalAttentionHost {
  getProject(projectId: string): Project | undefined;
  updateAgentError(
    projectId: string,
    workerId: string,
    patch: Partial<Pick<Agent, "runtimeError" | "runtimeErrorNoticeId">>,
  ): void;
}

export class WorkerTerminalAttention {
  private readonly failures = new Map<
    string,
    WorkerTerminalPersistenceFailure
  >();

  constructor(private readonly host: WorkerTerminalAttentionHost) {}

  get(workerId: string): WorkerTerminalPersistenceFailure | undefined {
    return this.failures.get(workerId);
  }

  apply(
    projectId: string,
    workerId: string,
    turnId: string | undefined,
    message: string,
    noticeId?: string,
  ): void {
    const project = this.host.getProject(projectId);
    if (!project?.workers?.some((worker) => worker.id === workerId)) {
      return;
    }
    this.failures.set(workerId, {
      projectId,
      turnId,
      message,
      ...(noticeId ? { noticeId } : {}),
    });
    this.host.updateAgentError(projectId, workerId, {
      runtimeError: message,
      runtimeErrorNoticeId: noticeId,
    });
  }

  clear(projectId: string, workerId: string, turnId: string): void {
    const failure = this.failures.get(workerId);
    if (failure?.projectId !== projectId || failure.turnId !== turnId) {
      return;
    }
    this.failures.delete(workerId);
    const agent = this.host
      .getProject(projectId)
      ?.agents.find((entry) => entry.id === workerId);
    const clearRuntimeError = agent?.runtimeError === failure.message;
    const clearNoticeId =
      failure.noticeId !== undefined &&
      agent?.runtimeErrorNoticeId === failure.noticeId;
    if (!clearRuntimeError && !clearNoticeId) return;
    this.host.updateAgentError(projectId, workerId, {
      ...(clearRuntimeError ? { runtimeError: undefined } : {}),
      ...(clearNoticeId ? { runtimeErrorNoticeId: undefined } : {}),
    });
  }

  canClearOnNewTurnContent(
    agent: Agent,
    projectId: string,
    turnId: string,
  ): boolean {
    if (agent.kind !== "worker" || agent.activeTurnId !== turnId) {
      return false;
    }
    const failure = this.failures.get(agent.id);
    if (!failure) {
      return Boolean(agent.runtimeError);
    }
    return (
      failure.projectId === projectId &&
      failure.turnId !== turnId &&
      agent.runtimeError === failure.message
    );
  }

  clearSuperseded(projectId: string, workerId: string, turnId: string): void {
    const failure = this.failures.get(workerId);
    if (failure?.projectId === projectId && failure.turnId !== turnId) {
      this.failures.delete(workerId);
    }
  }

  clearOnNewTurnContent(
    projectId: string,
    workerId: string,
    turnId: string,
  ): void {
    const agent = this.host
      .getProject(projectId)
      ?.agents.find((entry) => entry.id === workerId);
    if (!agent || !this.canClearOnNewTurnContent(agent, projectId, turnId)) {
      return;
    }
    this.clearSuperseded(projectId, workerId, turnId);
    this.host.updateAgentError(projectId, workerId, {
      runtimeError: undefined,
      runtimeErrorNoticeId: undefined,
    });
  }
}
