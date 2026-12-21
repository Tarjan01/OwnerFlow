import { describe, expect, test } from "vitest";
import { formatDisplayPath, ownerWorktreePath } from "./displayPath";

describe("display paths", () => {
  test("prefers the associated Owner worktree, including its root", () => {
    const context = {
      worktreePath: "/home/user/OwnerFlow/worktrees/owner-a",
      homeDirectory: "/home/user",
    };
    expect(formatDisplayPath(context.worktreePath, context)).toBe("@a/");
    expect(
      formatDisplayPath(
        context.worktreePath + "/apps/web/src/App.tsx",
        context,
      ),
    ).toBe("@a/apps/web/src/App.tsx");
    expect(
      formatDisplayPath(
        "/home/user/OwnerFlow/worktrees/owner-ab/file.ts",
        context,
      ),
    ).toBe("~/OwnerFlow/worktrees/owner-ab/file.ts");
  });

  test("formats home paths and its root with segment-boundary matching", () => {
    expect(
      formatDisplayPath("/home/user", { homeDirectory: "/home/user" }),
    ).toBe("~");
    expect(
      formatDisplayPath("/home/user/docs/guide.md", {
        homeDirectory: "/home/user",
      }),
    ).toBe("~/docs/guide.md");
    expect(
      formatDisplayPath("/home/user2/docs/guide.md", {
        homeDirectory: "/home/user",
      }),
    ).toBe("/home/user2/docs/guide.md");
  });

  test("supports Windows drive paths and normalizes separators for aliases", () => {
    expect(
      formatDisplayPath("c:\\Users\\Owner\\repo\\src\\main.ts", {
        worktreePath: "C:/Users/Owner/repo",
        homeDirectory: "C:/Users/Owner",
      }),
    ).toBe("@repo/src/main.ts");
    expect(
      formatDisplayPath("D:/repo/main.ts", {
        worktreePath: "C:/Users/Owner/repo",
        homeDirectory: "C:/Users/Owner",
      }),
    ).toBe("D:/repo/main.ts");
  });

  test("keeps POSIX backslashes within a path segment and leaves UNC paths alone", () => {
    expect(
      formatDisplayPath("/home/user/repo/file\\name.ts", {
        homeDirectory: "/home/user",
      }),
    ).toBe("~/repo/file\\name.ts");
    expect(
      formatDisplayPath("\\\\server\\share\\repo\\file.ts", {
        homeDirectory: "\\\\server\\share",
      }),
    ).toBe("\\\\server\\share\\repo\\file.ts");
  });

  test("binds Worker path formatting to its parent Owner across projects", () => {
    const project = {
      id: "project-a",
      name: "Project A",
      repoPath: "/repo",
      origin: "live" as const,
      badge: "Live" as const,
      selection: { kind: "empty" as const },
      memory: [],
      expandedFolderIds: [],
      conversations: [],
      agents: [
        {
          id: "owner-a",
          kind: "owner" as const,
          name: "Owner A",
          prompt: "",
          status: "Idle" as const,
          origin: "live" as const,
          conversationId: "conversation-owner-a",
          worktreePath: "/work/owner-a",
        },
        {
          id: "owner-b",
          kind: "owner" as const,
          name: "Owner B",
          prompt: "",
          status: "Idle" as const,
          origin: "live" as const,
          conversationId: "conversation-owner-b",
          worktreePath: "/work/owner-b",
        },
        {
          id: "worker-a",
          kind: "worker" as const,
          name: "Worker A",
          prompt: "",
          status: "Idle" as const,
          origin: "live" as const,
          conversationId: "conversation-worker-a",
          parentOwnerId: "owner-a",
        },
      ],
      ownerRequests: [],
    };
    const worker = project.agents[2]!;
    const ownerB = project.agents[1]!;

    expect(ownerWorktreePath(project, worker)).toBe("/work/owner-a");
    expect(ownerWorktreePath(project, ownerB)).toBe("/work/owner-b");
    expect(
      formatDisplayPath("/work/owner-a/src/main.ts", {
        worktreePath: ownerWorktreePath(project, worker),
        homeDirectory: "/home/user",
      }),
    ).toBe("@a/src/main.ts");
    expect(
      formatDisplayPath("/work/owner-b/src/main.ts", {
        worktreePath: ownerWorktreePath(project, worker),
        homeDirectory: "/work",
      }),
    ).toBe("~/owner-b/src/main.ts");
    expect(
      formatDisplayPath("/repo/FlowMemory/guide.md", {
        worktreePath: ownerWorktreePath(project, worker),
        homeDirectory: "/work",
      }),
    ).toBe("/repo/FlowMemory/guide.md");
  });

  test("preserves relative, external, and empty values", () => {
    const context = {
      worktreePath: "/work/owner",
      homeDirectory: "/home/user",
    };
    expect(formatDisplayPath("src/main.ts", context)).toBe("src/main.ts");
    expect(formatDisplayPath("/opt/other/file", context)).toBe(
      "/opt/other/file",
    );
    expect(formatDisplayPath("", context)).toBe("");
    expect(formatDisplayPath(undefined, context)).toBe("");
  });

  test("formats Owner working-directory roots as source or short worktree references", () => {
    expect(
      formatDisplayPath("/workspace/source", {
        repositoryPath: "/workspace/source",
        worktreePath: "/workspace/source",
      }),
    ).toBe("./");
    expect(
      formatDisplayPath("/workspace/worktrees/owner-abc123", {
        repositoryPath: "/workspace/source",
        worktreePath: "/workspace/worktrees/owner-abc123",
        worktreeId: "abc123",
      }),
    ).toBe("@abc123/");
  });
});
