import type {
  Agent,
  Conversation,
  Message,
  MemoryDocument,
  MemoryNode,
  OwnerRequest,
  Project,
} from "./domain";

export function findDocument(
  nodes: MemoryNode[],
  documentId: string,
): MemoryDocument | undefined {
  for (const node of nodes) {
    if (node.type === "document" && node.id === documentId) {
      return node;
    }

    if (node.type === "folder") {
      const found = findDocument(node.children, documentId);

      if (found) {
        return found;
      }
    }
  }

  return undefined;
}

function getConversation(
  project: Project,
  conversationId: string,
): Conversation | undefined {
  return project.conversations.find(
    (conversation) => conversation.id === conversationId,
  );
}

export function getAgent(project: Project, agentId: string): Agent | undefined {
  return project.agents.find((agent) => agent.id === agentId);
}

export function getAgentByConversation(
  project: Project,
  conversationId: string,
): Agent | undefined {
  return project.agents.find(
    (agent) => agent.conversationId === conversationId,
  );
}

export function getWorkerAgents(project: Project, ownerId: string): Agent[] {
  return project.agents.filter((agent) => agent.parentOwnerId === ownerId);
}

export interface WorkerAttention {
  label: "Action required" | "Blocked" | "Error" | "Recovery failed";
  level: "warning" | "error";
}

export function getWorkerAttention(
  project: Project,
  agent: Agent,
): WorkerAttention | undefined {
  if (agent.kind !== "worker") {
    return undefined;
  }
  const hasError =
    agent.status === "Error" ||
    agent.status === "Recovery failed" ||
    Boolean(agent.runtimeError);
  if (
    !hasError &&
    (agent.status === "Interrupted" || agent.status === "Running")
  ) {
    return undefined;
  }
  if (agent.status === "Action required") {
    return { label: "Action required", level: "warning" };
  }
  if (agent.status === "Blocked") {
    return { label: "Blocked", level: "error" };
  }
  if (agent.status === "Recovery failed") {
    return { label: "Recovery failed", level: "error" };
  }
  if (!hasError) {
    return undefined;
  }
  const owner = project.agents.find(
    (entry) => entry.id === agent.parentOwnerId,
  );
  const ownerConversation = project.conversations.find(
    (conversation) => conversation.id === owner?.conversationId,
  );
  const ownerItems =
    ownerConversation?.timelineItems ?? ownerConversation?.messages ?? [];
  const errorNotices = ownerItems
    .filter((item): item is Message => item.kind === "message")
    .filter(
      (message) =>
        message.source?.kind === "worker" &&
        message.source.workerId === agent.id &&
        message.source.workerError === true,
    );
  const latestErrorNotice = agent.runtimeErrorNoticeId
    ? errorNotices.find(
        (message) =>
          message.clientUserMessageId === agent.runtimeErrorNoticeId ||
          message.id === agent.runtimeErrorNoticeId,
      )
    : errorNotices.at(-1);
  const ownerFailed =
    owner?.status === "Error" ||
    owner?.status === "Recovery failed" ||
    Boolean(owner?.runtimeError);
  return {
    label: "Error",
    level:
      latestErrorNotice?.deliveryStatus === "sent" && !ownerFailed
        ? "warning"
        : "error",
  };
}

export function getOwnerAgents(project: Project): Agent[] {
  return project.agents.filter((agent) => agent.kind === "owner");
}

export function getOwnerRequestsForOwner(
  project: Project,
  ownerId: string,
): OwnerRequest[] {
  return project.ownerRequests.filter((request) => request.ownerId === ownerId);
}

export function getSelectedDocument(
  project: Project,
): MemoryDocument | undefined {
  return project.selection.kind === "document"
    ? findDocument(project.memory, project.selection.documentId)
    : undefined;
}

export function getSelectedConversation(
  project: Project,
): Conversation | undefined {
  return project.selection.kind === "conversation"
    ? getConversation(project, project.selection.conversationId)
    : undefined;
}
