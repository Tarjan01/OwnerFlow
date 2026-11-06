import type { Agent, InterruptOwnerResponse } from "@ownerflow/shared";
import {
  formatAppServerErrorInfo,
  getAppServerErrorInfo,
} from "../app-server/client";
import type { CoordinatorLogRecord } from "../diagnostics/logger";

interface AgentInterruptTarget {
  projectId: string;
  threadId?: string;
  activeTurnId?: string;
  status: Agent["status"];
}

export interface AgentInterruptAppServerLease {
  interruptTurn(input: { threadId: string; turnId: string }): Promise<void>;
}

export interface AgentInterruptControllerHost {
  acquireAppServer(): Promise<AgentInterruptAppServerLease>;
  getTarget(agentId: string): AgentInterruptTarget | undefined;
  markInterrupting(agentId: string): void;
  refreshProjectGitStatus(projectId: string): Promise<void>;
  restoreInterruptedStatus(
    agentId: string,
    previousStatus: Agent["status"],
  ): boolean;
  projectInterruptFailure(agentId: string, message: string): void;
  log(record: CoordinatorLogRecord): Promise<void>;
}

export class AgentInterruptController {
  constructor(private readonly host: AgentInterruptControllerHost) {}

  async interruptAgent(
    agentId: string,
    context: { requestId?: string } = {},
  ): Promise<InterruptOwnerResponse> {
    const appServer = await this.host.acquireAppServer();
    const target = this.host.getTarget(agentId);
    if (!target) {
      throw new Error("Owner not found");
    }
    if (!target.threadId || !target.activeTurnId) {
      return { accepted: false, error: "Owner is not running a turn" };
    }

    const previousStatus = target.status;
    const turnId = target.activeTurnId;
    this.host.markInterrupting(agentId);
    try {
      await appServer.interruptTurn({ threadId: target.threadId, turnId });
      await this.host.refreshProjectGitStatus(target.projectId);
    } catch (error) {
      const safeError = getAppServerErrorInfo(
        error,
        "Unexpected app-server failure",
      );
      const visibleMessage = formatAppServerErrorInfo(safeError);
      if (!this.host.restoreInterruptedStatus(agentId, previousStatus)) {
        this.host.projectInterruptFailure(agentId, visibleMessage);
      }
      await this.host.log({
        severity: "error",
        component: "runtime",
        event: "owner.interrupt.failed",
        requestId: context.requestId,
        projectId: target.projectId,
        ownerId: agentId,
        threadId: target.threadId,
        turnId,
        category: safeError.category,
        upstreamStatus: safeError.upstreamStatus,
        detail: visibleMessage,
      });
      throw new Error(visibleMessage);
    }

    return { accepted: true, turnId };
  }
}
