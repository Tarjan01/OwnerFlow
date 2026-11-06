import type { Agent, Conversation, Project } from "@ownerflow/shared";
import { findConversation } from "../project/state";
import {
  getArray,
  getRecord,
  getString,
  type JsonRecord,
} from "../support/json";

export interface ThreadContext {
  project: Project;
  owner: Agent;
  conversation: Conversation;
}

export function getActiveTurnId(thread: JsonRecord): string | undefined {
  const status = getRecord(thread.status);
  if (!status || status.type !== "active") {
    return undefined;
  }

  const turns = getArray(thread.turns) ?? [];
  const activeTurn = turns.at(-1);
  return getString(getRecord(activeTurn)?.id);
}

export function findThreadContextByThreadId(
  projects: readonly Project[],
  threadId: string,
): ThreadContext | undefined {
  for (const project of projects) {
    for (const owner of project.agents) {
      if (owner.threadId !== threadId) continue;
      const conversation = findConversation(project, owner.conversationId);
      if (conversation) return { project, owner, conversation };
    }
  }
  return undefined;
}

export function findThreadContextByTurnId(
  projects: readonly Project[],
  turnId: string,
): ThreadContext | undefined {
  for (const project of projects) {
    for (const owner of project.agents) {
      if (owner.activeTurnId !== turnId) continue;
      const conversation = findConversation(project, owner.conversationId);
      if (conversation) return { project, owner, conversation };
    }
  }
  return undefined;
}

export function findThreadContextByItemId(
  projects: readonly Project[],
  itemId: string,
): ThreadContext | undefined {
  for (const project of projects) {
    for (const owner of project.agents) {
      const conversation = findConversation(project, owner.conversationId);
      if (
        conversation &&
        (conversation.timelineItems ?? []).some((item) => item.id === itemId)
      ) {
        return { project, owner, conversation };
      }
    }
  }
  return undefined;
}

export function findSoleThreadContext(
  projects: readonly Project[],
): ThreadContext | undefined {
  let match: ThreadContext | undefined;
  for (const project of projects) {
    for (const owner of project.agents) {
      const conversation = findConversation(project, owner.conversationId);
      if (!conversation) continue;
      if (match) return undefined;
      match = { project, owner, conversation };
    }
  }
  return match;
}
