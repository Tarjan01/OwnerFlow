import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { Agent, Project } from "../../domain";
import { DeleteOwnerDialog } from "./DeleteOwnerDialog";

const project: Project = {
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
};

const owner: Agent = {
  id: "owner-a",
  kind: "owner",
  name: "Owner A",
  prompt: "",
  status: "Idle",
  origin: "live",
  conversationId: "conversation-a",
  worktreeOrigin: "source",
  worktreePath: "/repo",
};

test("source Owner deletion keeps the checkout and exposes no removal option", async () => {
  const user = userEvent.setup();
  const onDelete = vi.fn().mockResolvedValue(undefined);
  const onLoadWorktreeStatus = vi.fn();
  render(
    <DeleteOwnerDialog
      open
      project={project}
      owner={owner}
      onClose={() => undefined}
      onDelete={onDelete}
      onLoadWorktreeStatus={onLoadWorktreeStatus}
    />,
  );

  const dialog = screen.getByRole("dialog", { name: "Delete Owner" });
  expect(
    within(dialog).getByText(
      /The project checkout and its changes will be kept\./,
    ),
  ).toBeVisible();
  expect(
    within(dialog).queryByRole("radio", {
      name: "Remove managed worktree, retain branch",
    }),
  ).not.toBeInTheDocument();
  expect(onLoadWorktreeStatus).not.toHaveBeenCalled();

  await user.click(
    within(dialog).getByRole("checkbox", {
      name: /deletes the current Owner/,
    }),
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Delete Owner" }),
  );

  await waitFor(() =>
    expect(onDelete).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeMode: "keep" }),
    ),
  );
});
