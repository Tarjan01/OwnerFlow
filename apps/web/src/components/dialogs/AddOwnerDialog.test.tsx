import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { ModelCatalogState, Project } from "../../domain";
import { AddOwnerDialog } from "./AddOwnerDialog";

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
  retainedWorktrees: [],
};

const modelCatalog: ModelCatalogState = {
  status: "ready",
  models: [
    {
      id: "gpt-5",
      model: "gpt-5",
      displayName: "GPT-5",
      description: "",
      hidden: false,
      isDefault: true,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [
        { reasoningEffort: "medium", description: "Balanced" },
      ],
    },
  ],
};

test("source checkout is an explicit Owner creation choice", async () => {
  const user = userEvent.setup();
  const onAddOwner = vi.fn().mockResolvedValue(undefined);
  render(
    <AddOwnerDialog
      open
      liveMode
      project={project}
      modelCatalog={modelCatalog}
      onClose={() => undefined}
      onAddOwner={onAddOwner}
    />,
  );

  const worktree = await screen.findByRole("combobox", { name: "Worktree" });
  expect(worktree).toHaveValue("");
  await user.selectOptions(worktree, "__source_checkout__");
  expect(
    screen.getByText(
      "Owners using this checkout share its files and Git changes.",
    ),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Add Owner" }));

  expect(onAddOwner).toHaveBeenCalledWith(
    expect.objectContaining({
      model: "gpt-5",
      effort: "medium",
      worktree: { kind: "source" },
    }),
  );
});
