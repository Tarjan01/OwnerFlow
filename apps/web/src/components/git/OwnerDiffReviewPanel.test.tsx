import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import * as coordinator from "../../coordinator";
import type {
  Agent,
  OwnerCheckoutChangesResponse,
  OwnerDiffPreviewResponse,
  Project,
} from "../../domain";
import { OwnerDiffReviewPanel } from "./OwnerDiffReviewPanel";

vi.mock("../../coordinator", () => ({
  fetchOwnerCheckoutChanges: vi.fn(),
  fetchOwnerDiffPreview: vi.fn(),
  mergeOwnerToDefaultBranch: vi.fn(),
}));

const fetchOwnerDiffPreviewMock = vi.mocked(coordinator.fetchOwnerDiffPreview);
const fetchOwnerCheckoutChangesMock = vi.mocked(
  coordinator.fetchOwnerCheckoutChanges,
);
const mergeOwnerToDefaultBranchMock = vi.mocked(
  coordinator.mergeOwnerToDefaultBranch,
);

function makeProject(): Project {
  return {
    id: "project-a",
    name: "Project A",
    repoPath: "/repo",
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    ownerRequests: [],
    defaultBranch: "main",
    gitStatus: {
      path: "/repo",
      availability: "available",
      branch: "main",
      currentHead: "target-head",
      shortHead: "target",
      clean: true,
      changedPaths: [],
    },
  };
}

function makeOwner(): Agent {
  return {
    id: "owner-a",
    kind: "owner",
    name: "Owner A",
    prompt: "",
    status: "Idle",
    origin: "live",
    conversationId: "conversation-a",
    branch: "owner/a",
    worktreeStatus: {
      path: "/repo/.ownerflow/owner-a",
      availability: "available",
      branch: "owner/a",
      currentHead: "owner-head",
      shortHead: "owner",
      clean: true,
      changedPaths: [],
    },
  };
}

function makePreview(
  overrides: Partial<OwnerDiffPreviewResponse> = {},
): OwnerDiffPreviewResponse {
  return {
    targetBranch: "main",
    targetHead: "target-head",
    ownerHead: "owner-head",
    sourceClean: true,
    ownerClean: true,
    targetInOwnerHistory: true,
    mergeReady: true,
    reviewId: "review-a",
    diff: [
      "=== Committed: target target-head -> Owner owner-head ===",
      "diff --git a/src/app.ts b/src/app.ts",
      "index 123..456 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -4 +4 @@",
      "-before",
      "+after",
    ].join("\n"),
    ...overrides,
  };
}

function makeCheckoutChanges(
  overrides: Partial<OwnerCheckoutChangesResponse> = {},
): OwnerCheckoutChangesResponse {
  return {
    baselineHead: "created-head",
    currentHead: "current-head",
    diff: [
      "diff --git a/src/app.ts b/src/app.ts",
      "index 123..456 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -4 +4 @@",
      "-before",
      "+after",
    ].join("\n"),
    ...overrides,
  };
}

function makeSourceOwner(): Agent {
  return {
    ...makeOwner(),
    worktreeOrigin: "source",
    worktreePath: "/repo",
  };
}

const target = { projectId: "project-a", ownerId: "owner-a", requestId: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  fetchOwnerDiffPreviewMock.mockResolvedValue(makePreview());
  mergeOwnerToDefaultBranchMock.mockResolvedValue({
    targetBranch: "main",
    targetHead: "owner-head",
    ownerHead: "owner-head",
    merged: true,
  });
});

test("renders a file hunk and merges exactly the currently displayed review", async () => {
  const refresh = vi.fn();
  render(
    <OwnerDiffReviewPanel
      target={target}
      project={makeProject()}
      agent={makeOwner()}
      onProjectRefresh={refresh}
    />,
  );

  expect(
    await screen.findByText(
      "Review ready: both checkouts are clean and the target is in Owner history.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Project A · Owner A")).toBeInTheDocument();
  const fileList = await screen.findByRole("complementary", {
    name: "Changed files",
  });
  await fireEvent.click(
    within(fileList).getByRole("button", { name: /src\/app\.ts/ }),
  );
  expect(screen.getByText("@@ -4 +4 @@")).toBeInTheDocument();
  expect(screen.getByText("before")).toBeInTheDocument();
  expect(screen.getByText("after")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Merge into main" }));
  await waitFor(() =>
    expect(mergeOwnerToDefaultBranchMock).toHaveBeenCalledWith(
      "project-a",
      "owner-a",
      {
        reviewId: "review-a",
        targetBranch: "main",
        reviewedTargetHead: "target-head",
        reviewedOwnerHead: "owner-head",
      },
    ),
  );
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Owner changes merged into main",
  );
  expect(refresh).toHaveBeenCalledOnce();
});

test("shows the empty diff state", async () => {
  fetchOwnerDiffPreviewMock.mockResolvedValueOnce(makePreview({ diff: "" }));
  render(
    <OwnerDiffReviewPanel
      target={target}
      project={makeProject()}
      agent={makeOwner()}
    />,
  );

  expect(await screen.findByText("No differences.")).toBeInTheDocument();
  expect(
    screen.getByText("No file changes in this review."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Merge into main" })).toBeEnabled();
});

test("shows a blocked response without enabling Merge", async () => {
  fetchOwnerDiffPreviewMock.mockResolvedValueOnce(
    makePreview({
      mergeReady: false,
      reviewId: undefined,
      blockedReason: "Owner worktree has changes",
    }),
  );
  render(
    <OwnerDiffReviewPanel
      target={target}
      project={makeProject()}
      agent={makeOwner()}
    />,
  );

  expect(await screen.findByText("Owner worktree has changes")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Merge into main" }),
  ).toBeDisabled();
});

test("shows binary and metadata-only entries as reviewable metadata", async () => {
  fetchOwnerDiffPreviewMock.mockResolvedValueOnce(
    makePreview({
      diff: [
        "=== Committed: target target-head -> Owner owner-head ===",
        "diff --git a/assets/image.png b/assets/image.png",
        "index 123..456 100644",
        "GIT binary patch",
        "literal 3",
        "abc",
        "diff --git a/scripts/run.sh b/scripts/run.sh",
        "old mode 100644",
        "new mode 100755",
      ].join("\n"),
    }),
  );
  render(
    <OwnerDiffReviewPanel
      target={target}
      project={makeProject()}
      agent={makeOwner()}
    />,
  );

  const fileList = await screen.findByRole("complementary", {
    name: "Changed files",
  });
  fireEvent.click(
    await within(fileList).findByRole("button", { name: /image\.png/ }),
  );
  expect(
    await screen.findByText("Binary change · no line-level preview."),
  ).toBeInTheDocument();
  expect(screen.getByText("Binary file changed")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Merge into main" })).toBeEnabled();

  fireEvent.click(within(fileList).getByRole("button", { name: /run\.sh/ }));
  expect(screen.getByText("old mode 100644")).toBeInTheDocument();
  expect(screen.getByText("new mode 100755")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Merge into main" })).toBeEnabled();
});

test("checkout changes invalidate a ready review", async () => {
  const project = makeProject();
  const owner = makeOwner();
  const { rerender } = render(
    <OwnerDiffReviewPanel target={target} project={project} agent={owner} />,
  );
  await screen.findByText(
    "Review ready: both checkouts are clean and the target is in Owner history.",
  );

  rerender(
    <OwnerDiffReviewPanel
      target={target}
      project={{
        ...project,
        gitStatus: { ...project.gitStatus!, currentHead: "new-target-head" },
      }}
      agent={owner}
    />,
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Checkout state changed",
  );
  expect(
    screen.queryByRole("button", { name: "Merge into main" }),
  ).not.toBeInTheDocument();
  expect(mergeOwnerToDefaultBranchMock).not.toHaveBeenCalled();
});

test("shows a display error and disables Merge for an unrepresentable patch", async () => {
  fetchOwnerDiffPreviewMock.mockResolvedValueOnce(
    makePreview({
      diff: [
        "=== Committed: target target-head -> Owner owner-head ===",
        "diff --git a/src/app.ts b/src/app.ts",
        "--- a/src/app.ts",
        "+++ b/src/app.ts",
        "@@ -1,2 +1,1 @@",
        "-before",
        "+after",
      ].join("\n"),
    }),
  );
  render(
    <OwnerDiffReviewPanel
      target={target}
      project={makeProject()}
      agent={makeOwner()}
    />,
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This Diff could not be displayed",
  );
  expect(
    screen.getByRole("button", { name: "Merge into main" }),
  ).toBeDisabled();
});

test("renders and refreshes source checkout Changes without merge controls", async () => {
  fetchOwnerCheckoutChangesMock
    .mockResolvedValueOnce(makeCheckoutChanges())
    .mockResolvedValueOnce(
      makeCheckoutChanges({
        currentHead: "refreshed-head",
        diff: [
          "diff --git a/src/app.ts b/src/app.ts",
          "index 123..456 100644",
          "--- a/src/app.ts",
          "+++ b/src/app.ts",
          "@@ -4 +4 @@",
          "-before",
          "+refreshed",
        ].join("\n"),
      }),
    );
  const user = userEvent.setup();
  render(
    <OwnerDiffReviewPanel
      target={target}
      project={makeProject()}
      agent={makeSourceOwner()}
    />,
  );

  const changes = await screen.findByRole("main", { name: "Changes" });
  expect(changes).toHaveTextContent("Created at created-head");
  expect(changes).toHaveTextContent("Current current-head");
  expect(changes).toHaveTextContent("including existing checkout changes");
  expect(changes).not.toHaveTextContent("Diff against");
  expect(changes).not.toHaveTextContent("Owner ·");
  expect(
    within(changes).queryByRole("button", { name: /Merge/ }),
  ).not.toBeInTheDocument();
  expect(fetchOwnerCheckoutChangesMock).toHaveBeenCalledWith(
    target.projectId,
    target.ownerId,
  );
  const fileList = within(changes).getByRole("complementary", {
    name: "Changed files",
  });
  await user.click(
    within(fileList).getByRole("button", { name: /src\/app\.ts/ }),
  );
  expect(within(changes).getByText("after")).toBeInTheDocument();

  await user.click(
    within(changes).getByRole("button", { name: "Refresh Changes" }),
  );
  expect(await within(changes).findByText("refreshed")).toBeInTheDocument();
  expect(changes).toHaveTextContent("Current refreshed-head");
  expect(fetchOwnerCheckoutChangesMock).toHaveBeenCalledTimes(2);
});

test("ignores source changes from a previous Owner after a context switch", async () => {
  let resolveFirst!: (response: OwnerCheckoutChangesResponse) => void;
  fetchOwnerCheckoutChangesMock
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    )
    .mockResolvedValueOnce(
      makeCheckoutChanges({
        baselineHead: "owner-b-created",
        currentHead: "owner-b-current",
        diff: "",
      }),
    );
  const project = makeProject();
  const { rerender } = render(
    <OwnerDiffReviewPanel
      key="owner-a"
      target={{ ...target, ownerId: "owner-a", requestId: 1 }}
      project={project}
      agent={{ ...makeSourceOwner(), id: "owner-a", name: "Owner A" }}
    />,
  );
  await waitFor(() =>
    expect(fetchOwnerCheckoutChangesMock).toHaveBeenCalledWith(
      target.projectId,
      "owner-a",
    ),
  );

  rerender(
    <OwnerDiffReviewPanel
      key="owner-b"
      target={{ ...target, ownerId: "owner-b", requestId: 2 }}
      project={project}
      agent={{ ...makeSourceOwner(), id: "owner-b", name: "Owner B" }}
    />,
  );
  const changes = await screen.findByRole("main", { name: "Changes" });
  await waitFor(() =>
    expect(changes).toHaveTextContent("Created at owner-b-created"),
  );
  await act(async () => {
    resolveFirst(makeCheckoutChanges({ baselineHead: "owner-a-created" }));
    await Promise.resolve();
  });
  expect(changes).not.toHaveTextContent("owner-a-created");
  expect(changes).toHaveTextContent("No changes in the project checkout.");
});

test("shows an empty source checkout with its unborn HEAD state", async () => {
  fetchOwnerCheckoutChangesMock.mockResolvedValueOnce(
    makeCheckoutChanges({
      baselineHead: null,
      currentHead: null,
      diff: "",
    }),
  );
  render(
    <OwnerDiffReviewPanel
      target={target}
      project={makeProject()}
      agent={makeSourceOwner()}
    />,
  );

  const changes = await screen.findByRole("main", { name: "Changes" });
  expect(
    await within(changes).findByText("No changes in the project checkout."),
  ).toBeVisible();
  expect(changes).toHaveTextContent("Created at No commits yet");
  expect(changes).toHaveTextContent("Current No commits yet");
  expect(
    within(changes).queryByRole("button", { name: /Merge/ }),
  ).not.toBeInTheDocument();
});

test("surfaces source checkout Git failures", async () => {
  fetchOwnerCheckoutChangesMock.mockRejectedValueOnce(
    new Error("Git patch read failed"),
  );
  render(
    <OwnerDiffReviewPanel
      target={target}
      project={makeProject()}
      agent={makeSourceOwner()}
    />,
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Git patch read failed",
  );
});
