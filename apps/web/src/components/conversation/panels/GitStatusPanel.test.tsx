import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { Agent, GitCheckoutStatus, Project } from "../../../domain";
import { GitStatusPanel } from "./GitStatusPanel";

function gitStatus(changedPaths: string[]): GitCheckoutStatus {
  return {
    path: "/repo",
    availability: "available",
    branch: "main",
    currentHead: "target-head",
    shortHead: "target",
    clean: false,
    changedPaths,
  };
}

function project(): Project {
  return {
    id: "project-a",
    name: "Project A",
    repoPath: "/repo",
    origin: "session",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    ownerRequests: [],
    defaultBranch: "main",
    gitStatus: gitStatus(["source.ts"]),
  };
}

function owner(): Agent {
  return {
    id: "owner-a",
    kind: "owner",
    name: "Owner A",
    prompt: "",
    status: "Idle",
    origin: "session",
    conversationId: "conversation-a",
    branch: "owner/a",
    worktreeStatus: {
      ...gitStatus(["owner.ts"]),
      path: "/repo/owner-a",
      branch: "owner/a",
      currentHead: "owner-head",
      shortHead: "owner",
    },
  };
}

test("Preview Diff opens the workspace review for the inspected Owner", () => {
  const onOpenDiffReview = vi.fn();
  render(
    <GitStatusPanel
      project={project()}
      agent={owner()}
      onOpenDiffReview={onOpenDiffReview}
    />,
  );

  fireEvent.click(screen.getByText("Git status"));
  expect(screen.getByText("Diff against main").closest("header")).toHaveClass(
    "git-status-panel__action-row",
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview Diff" }));

  expect(onOpenDiffReview).toHaveBeenCalledWith("project-a", "owner-a");
  expect(screen.queryByText("Loading raw Diff...")).not.toBeInTheDocument();
});

test("formats source and Owner worktree paths for the inspected Owner", () => {
  const currentProject = {
    ...project(),
    gitStatus: { ...gitStatus([]), path: "/home/tester/source" },
  };
  const currentOwner = {
    ...owner(),
    worktreePath: "/home/tester/owners/owner-a",
    worktreeStatus: {
      ...gitStatus([]),
      path: "/home/tester/owners/owner-a",
    },
  };
  const formatPath = (path: string) =>
    path.startsWith(currentOwner.worktreePath!)
      ? "@/" + path.slice(currentOwner.worktreePath!.length + 1)
      : path.startsWith("/home/tester")
        ? "~/" + path.slice("/home/tester/".length)
        : path;
  render(
    <GitStatusPanel
      project={currentProject}
      agent={currentOwner}
      formatPath={formatPath}
    />,
  );

  fireEvent.click(screen.getByText("Git status"));
  expect(screen.getByText("~/source")).toBeInTheDocument();
  expect(screen.getByText("@/")).toBeInTheDocument();
  expect(screen.getByLabelText("/home/tester/source")).toBeInTheDocument();
  expect(
    screen.getByLabelText("/home/tester/owners/owner-a"),
  ).toBeInTheDocument();
});

test("shows retained merge conflicts and syncs the source checkout", async () => {
  const onSyncSourceToOwner = vi.fn().mockResolvedValue({
    sourceBranch: "main",
    sourceHead: "source-head",
    ownerBranch: "owner/a",
    ownerHeadBefore: "owner-head",
    ownerHead: "owner-head",
    outcome: "conflict" as const,
    merged: false,
    conflicts: ["src/app.ts"],
  });
  const currentOwner = {
    ...owner(),
    worktreeStatus: {
      ...owner().worktreeStatus!,
      operation: { kind: "merge" as const, conflictPaths: ["src/app.ts"] },
    },
  };
  render(
    <GitStatusPanel
      project={project()}
      agent={currentOwner}
      onSyncSourceToOwner={onSyncSourceToOwner}
    />,
  );

  fireEvent.click(screen.getByText("Git status"));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Merge conflict in progress",
  );
  expect(screen.getByRole("alert")).toHaveTextContent("src/app.ts");
  fireEvent.click(
    screen.getByRole("button", { name: "Sync source into Owner" }),
  );
  await waitFor(() =>
    expect(onSyncSourceToOwner).toHaveBeenCalledWith("project-a", "owner-a"),
  );
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(
    screen.queryByText("Source changes synced into the Owner worktree"),
  ).not.toBeInTheDocument();
});

test("shows success only for a successful source sync outcome", async () => {
  const onSyncSourceToOwner = vi.fn().mockResolvedValue({
    sourceBranch: "main",
    sourceHead: "source-head",
    ownerBranch: "owner/a",
    ownerHeadBefore: "owner-head",
    ownerHead: "source-head",
    outcome: "fast-forward" as const,
    merged: true,
    conflicts: [],
  });
  render(
    <GitStatusPanel
      project={project()}
      agent={owner()}
      onSyncSourceToOwner={onSyncSourceToOwner}
    />,
  );
  fireEvent.click(screen.getByText("Git status"));
  const syncButton = screen.getByRole("button", {
    name: "Sync source into Owner",
  });
  expect(syncButton.closest("header")).toHaveClass(
    "git-status-panel__action-row",
  );
  fireEvent.click(syncButton);
  expect(
    await screen.findByText("Source changes synced into the Owner worktree"),
  ).toBeInTheDocument();
});
