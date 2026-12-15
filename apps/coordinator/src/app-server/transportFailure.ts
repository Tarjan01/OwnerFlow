import type { Agent, Project, TimelineItem, Worker } from "@ownerflow/shared";
import { upsertTimelineItem } from "../messaging/conversation";
import type { MessageDispatchTarget } from "../messaging/dispatch";

interface WorkerTransportFailureNotice {
  projectId: string;
  ownerId: string;
  workerId: string;
  messageId: string;
}

export interface TransportFailureProjection {
  projects: Project[];
  affectedProjectIds: string[];
  pausedTargets: MessageDispatchTarget[];
  workerNotices: WorkerTransportFailureNotice[];
}

function isActiveAgentForTransportFailure(agent: Agent): boolean {
  return Boolean(
    agent.activeTurnId ||
    agent.status === "Active" ||
    agent.status === "Running" ||
    agent.status === "Action required" ||
    agent.status === "Interrupting",
  );
}

export function createTransportFailureActivity(
  agentId: string,
  message: string,
): TimelineItem {
  return {
    kind: "activity",
    id: "ownerflow-app-server-failure-" + agentId,
    activityType: "error",
    title: "App Server failure",
    body: message,
  };
}

export function projectTransportFailure(input: {
  projects: readonly Project[];
  message: string;
  pendingSendClientIdsByOwnerId: ReadonlyMap<string, string>;
  createNoticeId: () => string;
}): TransportFailureProjection {
  const workerNotices: WorkerTransportFailureNotice[] = [];
  const affectedProjectIds: string[] = [];
  const pausedTargets: MessageDispatchTarget[] = [];
  const projects = input.projects.map((project) => {
    const activeAgents = project.agents.filter(
      isActiveAgentForTransportFailure,
    );
    if (activeAgents.length === 0) return project;

    const agents = project.agents.map((agent) =>
      isActiveAgentForTransportFailure(agent)
        ? {
            ...agent,
            status: "Error" as const,
            activeTurnId: undefined,
            activeTurnStartedAt: undefined,
            runtimeError: input.message,
          }
        : agent,
    );
    const conversations = project.conversations.map((conversation) => {
      const agent = activeAgents.find(
        (entry) => entry.conversationId === conversation.id,
      );
      return agent
        ? upsertTimelineItem(
            conversation,
            createTransportFailureActivity(agent.id, input.message),
          )
        : conversation;
    });
    const workers = project.workers?.map((worker: Worker) => {
      const agent = activeAgents.find((entry) => entry.id === worker.id);
      if (!agent || agent.kind !== "worker") return worker;
      const pendingMessageId = input.pendingSendClientIdsByOwnerId.get(
        worker.id,
      );
      if (!pendingMessageId) {
        workerNotices.push({
          projectId: project.id,
          ownerId: worker.ownerId,
          workerId: worker.id,
          messageId:
            "worker-error:" +
            worker.id +
            ":" +
            (agent.activeTurnId ?? input.createNoticeId()),
        });
      }
      return { ...worker, status: "Error" as const };
    });

    affectedProjectIds.push(project.id);
    for (const agent of activeAgents) {
      pausedTargets.push({
        kind: "agent",
        projectId: project.id,
        agentId: agent.id,
      });
    }
    return { ...project, agents, conversations, workers };
  });

  return { projects, affectedProjectIds, pausedTargets, workerNotices };
}
