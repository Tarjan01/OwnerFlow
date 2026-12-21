import { describe, expect, test } from "vitest";
import type {
  PersistedOwnerDeletionV1,
  PersistedStateV1,
} from "@ownerflow/shared";
import { persistedStateAfterOwnerDetach } from "./deletionState";

describe("persisted Owner detach", () => {
  test("removes only the detached Owner's Artifact archive metadata", () => {
    const ownerId = "owner-a";
    const projectId = "project-a";
    const ownArchive = {
      ownerId,
      workerName: "Alice",
      documentName: "report",
      archiveReference: "Alice/report_261221100000",
      sourceFileName: "report_261221100000.md",
      byteSize: 5,
      submittedAt: "2026-12-21T10:00:00.000Z",
      archivedAt: "2026-12-21T10:00:00.000Z",
    };
    const otherArchive = { ...ownArchive, ownerId: "owner-b" };
    const state: PersistedStateV1 = {
      version: 1,
      projects: [
        {
          id: projectId,
          name: "Project",
          repoRoot: "/repo",
          gitCommonDir: "/repo/.git",
          importedAt: "2026-12-21T00:00:00.000Z",
          trust: "trusted",
          owners: [
            {
              id: ownerId,
              clientCreateOwnerId: "create-a",
              name: "Owner A",
              prompt: "Prompt",
              branch: "owner/a",
              worktreePath: "/work/a",
              threadId: "thread-a",
            },
            {
              id: "owner-b",
              clientCreateOwnerId: "create-b",
              name: "Owner B",
              prompt: "Prompt",
              branch: "owner/b",
              worktreePath: "/work/b",
              threadId: "thread-b",
            },
          ],
          artifactArchives: [ownArchive, otherArchive],
        },
      ],
    };
    const deletion: PersistedOwnerDeletionV1 = {
      clientDeleteOwnerId: "delete-a",
      projectId,
      ownerId,
      worktreeMode: "keep",
      confirmRemoval: false,
      confirmDiscardChanges: false,
      worktree: {
        worktreePath: "/work/a",
        branch: "owner/a",
        repoRoot: "/repo",
        gitCommonDir: "/repo/.git",
      },
      worktreeRemoved: false,
      status: "completed",
    };

    const result = persistedStateAfterOwnerDetach(state, {
      projectId,
      ownerId,
      ownerWorktreePath: "/work/a",
      retainedWorktree: deletion.worktree,
      deletion,
    });

    expect(result.projects[0]?.artifactArchives).toEqual([otherArchive]);
  });
});
