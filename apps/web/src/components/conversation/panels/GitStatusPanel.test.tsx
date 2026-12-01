import { fireEvent, render, screen } from "@testing-library/react";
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
