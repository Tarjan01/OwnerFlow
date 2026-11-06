import type {
  ArtifactArchiveMetadata,
  PersistedQueuedMessageV1,
  PersistedStateV1,
  Project,
} from "@ownerflow/shared";
import { rebuildConversationMessages } from "../messaging/conversation";

export interface WorkerCloseStateInput {
  projectId: string;
  ownerId: string;
  workerId: string;
  workerName: string;
  archivedArtifacts: readonly ArtifactArchiveMetadata[];
}

export function removePersistedWorker(
  state: PersistedStateV1,
  input: WorkerCloseStateInput,
): {
  state: PersistedStateV1;
  rewrittenReports: Map<string, PersistedQueuedMessageV1>;
} {
  const archiveReferences = new Map(
    input.archivedArtifacts
      .filter((artifact) => artifact.ownerId === input.ownerId)
      .map((artifact) => [
        input.workerName + "/" + artifact.documentName,
        artifact.archiveReference,
      ]),
  );
  if (
    (state.queuedMessages ?? []).some(
      (message) =>
        message.targetKind === "agent" &&
        message.projectId === input.projectId &&
        message.targetId === input.workerId,
    )
  )
    throw new Error("Worker still has queued messages");

  const rewrittenReports = new Map<string, PersistedQueuedMessageV1>();
  const queuedMessages = (state.queuedMessages ?? []).map((message) => {
    if (
      message.targetKind !== "agent" ||
      message.projectId !== input.projectId ||
      message.targetId !== input.ownerId ||
      message.sender?.kind !== "worker" ||
      message.sender.workerId !== input.workerId
    )
      return message;
    const references = message.artifactReferences ?? [];
    const archivedReferences = references
      .map((reference) => archiveReferences.get(reference))
      .filter((reference): reference is string => Boolean(reference));
    if (archivedReferences.length === 0) return message;
    const rewritten = {
      ...message,
      body:
        message.body + "\nArchived artifacts: " + archivedReferences.join(", "),
      artifactReferences: references.map(
        (reference) => archiveReferences.get(reference) ?? reference,
      ),
    };
    rewrittenReports.set(message.clientUserMessageId, rewritten);
    return rewritten;
  });
  return {
    state: {
      ...state,
      ...(queuedMessages.length > 0
        ? { queuedMessages }
        : { queuedMessages: undefined }),
      projects: state.projects.map((project) =>
        project.id !== input.projectId
          ? project
          : {
              ...project,
              workers: (project.workers ?? []).filter(
                (entry) => entry.id !== input.workerId,
              ),
            },
      ),
    },
    rewrittenReports,
  };
}

export function projectAfterWorkerClose(
  project: Project,
  input: WorkerCloseStateInput,
  rewrittenReports: ReadonlyMap<string, PersistedQueuedMessageV1>,
): Project {
  const workerConversationId = input.workerId + "-conversation";
  const owner = project.agents.find(
    (agent) => agent.id === input.ownerId && agent.kind === "owner",
  );
  const conversations = project.conversations.map((conversation) => {
    const timelineItems = conversation.timelineItems ?? conversation.messages;
    let changed = false;
    const nextItems = timelineItems.map((item) => {
      if (item.kind !== "message") return item;
      const queuedReport = rewrittenReports.get(
        item.clientUserMessageId ?? item.id,
      );
      if (!queuedReport || queuedReport.body === item.body) return item;
      changed = true;
      return { ...item, body: queuedReport.body };
    });
    return changed
      ? rebuildConversationMessages({
          ...conversation,
          timelineItems: nextItems,
        })
      : conversation;
  });
  return {
    ...project,
    conversations: conversations.filter(
      (conversation) => conversation.id !== workerConversationId,
    ),
    workers: (project.workers ?? []).filter(
      (worker) => worker.id !== input.workerId,
    ),
    agents: project.agents.filter((agent) => agent.id !== input.workerId),
    selection:
      project.selection.kind === "conversation" &&
      project.selection.conversationId === workerConversationId &&
      owner
        ? { ...project.selection, conversationId: owner.conversationId }
        : project.selection,
  };
}
