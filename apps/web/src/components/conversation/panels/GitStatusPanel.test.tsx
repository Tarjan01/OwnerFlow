import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import * as coordinator from "../../../coordinator";
import type {
  Agent,
  GitCheckoutStatus,
  OwnerDiffPreviewResponse,
  Project,
} from "../../../domain";
import { GitStatusPanel } from "./GitStatusPanel";

vi.mock("../../../coordinator", () => ({
  fetchOwnerDiffPreview: vi.fn(),
  mergeOwnerToDefaultBranch: vi.fn(),
}));

const fetchOwnerDiffPreviewMock = vi.mocked(coordinator.fetchOwnerDiffPreview);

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

function project(changedPaths: string[]): Project {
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
    gitStatus: gitStatus(changedPaths),
  };
}

function owner(changedPaths: string[]): Agent {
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
      ...gitStatus(changedPaths),
      path: "/repo/owner-a",
      branch: "owner/a",
      currentHead: "owner-head",
      shortHead: "owner",
    },
  };
}

function preview(diff: string): OwnerDiffPreviewResponse {
  return {
    targetBranch: "main",
    targetHead: "target-head",
    ownerHead: "owner-head",
    sourceClean: false,
    ownerClean: false,
    targetInOwnerHistory: true,
    mergeReady: false,
    blockedReason: "Working tree changed",
    diff,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

test("ignores a late diff preview after dirty changed paths update", async () => {
  let resolvePreview!: (value: OwnerDiffPreviewResponse) => void;
  fetchOwnerDiffPreviewMock.mockReturnValue(
    new Promise((resolve) => {
      resolvePreview = resolve;
    }),
  );
  const { rerender } = render(
    <GitStatusPanel
      project={project(["source-before.ts"])}
      agent={owner(["owner-before.ts"])}
    />,
  );

  fireEvent.click(screen.getByText("Git status"));
  fireEvent.click(screen.getByRole("button", { name: "Preview Diff" }));

  await act(async () => {
    rerender(
      <GitStatusPanel
        project={project(["source-after.ts"])}
        agent={owner(["owner-after.ts"])}
      />,
    );
  });
  await act(async () => {
    resolvePreview(preview("STALE-DIFF"));
  });

  expect(screen.queryByText("STALE-DIFF")).not.toBeInTheDocument();
});

test("hides a ready preview when the checkout state changes", async () => {
  fetchOwnerDiffPreviewMock.mockResolvedValue({
    ...preview("REVIEWED-DIFF"),
    sourceClean: true,
    ownerClean: true,
    mergeReady: true,
    blockedReason: undefined,
    reviewId: "review-a",
  });
  const { rerender } = render(
    <GitStatusPanel project={project(["before.ts"])} agent={owner([])} />,
  );

  fireEvent.click(screen.getByText("Git status"));
  fireEvent.click(screen.getByRole("button", { name: "Preview Diff" }));
  expect(
    await screen.findByText(
      "Review ready: both checkouts are clean and the target is in Owner history.",
    ),
  ).toBeInTheDocument();

  rerender(
    <GitStatusPanel project={project(["after.ts"])} agent={owner([])} />,
  );

  expect(screen.queryByText("REVIEWED-DIFF")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Merge into main" }),
  ).not.toBeInTheDocument();
  expect(coordinator.mergeOwnerToDefaultBranch).not.toHaveBeenCalled();
});
