import type { PersistedStateV1, PersistedWorkerV1 } from "@ownerflow/shared";
import { renderSingleMessageInput } from "./render";

export function initialMessageConflictState(): PersistedStateV1 {
  const createdAt = "2026-11-12T00:00:00.000Z";
  const clientCreateWorkerId = "mcp:create_worker:owner-a:6";
  const worker: PersistedWorkerV1 = {
    id: "worker-new",
    ownerId: "owner-a",
    clientCreateWorkerId,
    name: "Alice",
    task: "Review",
    message: "Current input",
    prompt: "Review carefully",
    presetId: "review-worker",
    model: "gpt-5",
    threadId: "thread-worker",
    workspaceAccess: "read-only",
    createdAt,
  };
  const member = {
    clientUserMessageId: clientCreateWorkerId + ":message",
    body: worker.message!,
    sender: { kind: "owner" as const, name: "Owner A" },
    dispatchMode: "queue" as const,
    createdAt,
  };
  return {
    version: 1,
    activeProjectId: "project-a",
    projects: [
      {
        id: "project-a",
        name: "Project A",
        repoRoot: "/nonexistent/ownerflow-test",
        gitCommonDir: "/nonexistent/ownerflow-test/.git",
        importedAt: createdAt,
        trust: "trusted",
        owners: [
          {
            id: "owner-a",
            clientCreateOwnerId: "owner-create",
            name: "Owner A",
            prompt: "Work",
            branch: "owner/a",
            worktreePath: "/nonexistent/ownerflow-test/owner",
            threadId: "thread-owner",
          },
        ],
        workers: [worker],
      },
    ],
    userMessageOutcomes: [
      {
        version: 1,
        ...member,
        body: "Historical input",
        targetKind: "agent",
        targetId: "worker-old",
        projectId: "project-a",
        outcome: "accepted",
        turnId: "historical-turn",
        latestAttemptId: "historical-attempt",
      },
    ],
    userMessageAttempts: [
      {
        version: 1,
        wireRequestId: "current-attempt",
        targetKind: "agent",
        targetId: worker.id,
        projectId: "project-a",
        conversationId: worker.id + "-conversation",
        threadId: worker.threadId,
        inputText: renderSingleMessageInput(member.body, member.sender),
        members: [member],
        createdAt,
      },
    ],
    queuedMessages: [
      {
        version: 1,
        ...member,
        targetKind: "agent",
        targetId: worker.id,
        projectId: "project-a",
        conversationId: worker.id + "-conversation",
        threadId: worker.threadId,
        latestAttemptId: "current-attempt",
        acceptedTurnId: "current-turn",
      },
    ],
  };
}
