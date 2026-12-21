import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import type { Agent, ModelCatalogState, Project } from "../domain";
import { OwnerSettingsPanel } from "./OwnerSettingsPanel";

vi.mock("../coordinator", () => ({
  fetchOwnerTodos: vi.fn(),
  updateOwnerTodo: vi.fn(),
}));

import { fetchOwnerTodos, updateOwnerTodo } from "../coordinator";

const fetchOwnerTodosMock = vi.mocked(fetchOwnerTodos);
const updateOwnerTodoMock = vi.mocked(updateOwnerTodo);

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
  gitStatus: {
    path: "/repo",
    availability: "available",
    branch: "main",
    currentHead: "head-a",
    shortHead: "head",
    clean: false,
    changedPaths: ["changed.txt"],
  },
  defaultBranch: "main",
};

const agent: Agent = {
  id: "owner-a",
  kind: "owner",
  name: "Owner A",
  prompt: "",
  model: "gpt-5",
  effort: "medium",
  status: "Idle",
  origin: "live",
  conversationId: "conversation-a",
  worktreeOrigin: "source",
  worktreePath: "/repo",
};

const modelCatalog: ModelCatalogState = {
  status: "ready",
  models: [
    {
      id: "gpt-5",
      model: "gpt-5",
      displayName: "GPT-5",
      description: "Model A",
      hidden: false,
      isDefault: true,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [
        { reasoningEffort: "medium", description: "Balanced" },
        { reasoningEffort: "high", description: "Deep" },
      ],
    },
    {
      id: "gpt-5-coding",
      model: "gpt-5-coding",
      displayName: "GPT-5 Coding",
      description: "Model B",
      hidden: false,
      isDefault: false,
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: [
        { reasoningEffort: "high", description: "Deep" },
      ],
    },
  ],
};

const items = [
  {
    id: 1,
    title: "Plan the work",
    status: "pending" as const,
    workers: ["worker-alpha"],
    docs: ["docs/implementation-plan.md"],
  },
  {
    id: 2,
    title: "Completed work",
    status: "completed" as const,
    workers: ["worker-beta"],
    docs: ["docs/completed-work.md"],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  fetchOwnerTodosMock.mockResolvedValue({
    status: "succeeded",
    operation: "todo_list",
    items,
  });
  updateOwnerTodoMock.mockResolvedValue({
    status: "succeeded",
    operation: "todo_update",
    id: 1,
  });
});

test("keeps To-dos collapsible and shows completed items and references on demand", async () => {
  const onChangeOwnerModel = vi.fn();
  const onOpenDiffReview = vi.fn();
  const user = userEvent.setup();
  render(
    <OwnerSettingsPanel
      project={project}
      agent={agent}
      modelCatalog={modelCatalog}
      canChangeModel
      onChangeOwnerModel={onChangeOwnerModel}
      onOpenDiffReview={onOpenDiffReview}
    />,
  );

  const modelSelect = screen.getByRole("combobox", { name: "Model" });
  const effortSelect = screen.getByRole("combobox", { name: "Effort" });
  const todoSection = await screen.findByRole("region", {
    name: "To-do list",
  });
  const gitStatus = screen.getByRole("region", { name: "Changes" });
  expect(modelSelect).toHaveClass("text-field");
  expect(effortSelect).toHaveClass("text-field");
  expect(
    modelSelect.compareDocumentPosition(todoSection) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    todoSection.compareDocumentPosition(gitStatus) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const todoDetails = todoSection.querySelector("details");
  expect(todoDetails).not.toHaveAttribute("open");
  await user.click(within(todoSection).getByText("To-do list"));
  const todoTitle = screen.getByLabelText("To-do title 1");
  const todoStatus = screen.getByLabelText("To-do status 1");
  expect(todoTitle).toHaveClass("text-field");
  expect(todoStatus).toHaveClass("text-field");
  expect(todoTitle).toHaveValue("Plan the work");
  const activeReferences = screen
    .getByText("worker-alpha")
    .closest(".owner-settings-panel__todo-references");
  expect(activeReferences).toHaveTextContent("Workers: worker-alpha");
  expect(activeReferences).toHaveTextContent(
    "Docs: docs/implementation-plan.md",
  );
  const completedSummary = within(todoSection).getByText("Completed (1)");
  const completedDetails = completedSummary.closest("details");
  expect(completedDetails).not.toHaveAttribute("open");
  await user.click(completedSummary);
  expect(screen.getByLabelText("To-do title 2")).toHaveValue("Completed work");
  const completedReferences = screen
    .getByText("worker-beta")
    .closest(".owner-settings-panel__todo-references");
  expect(completedReferences).toHaveTextContent("Workers: worker-beta");
  expect(completedReferences).toHaveTextContent("Docs: docs/completed-work.md");

  await user.selectOptions(effortSelect, "high");
  expect(onChangeOwnerModel).toHaveBeenCalledWith("gpt-5", "high");
  await user.selectOptions(modelSelect, "gpt-5-coding");
  expect(onChangeOwnerModel).toHaveBeenLastCalledWith("gpt-5-coding", "medium");

  await user.clear(screen.getByLabelText("To-do title 1"));
  await user.type(screen.getByLabelText("To-do title 1"), "Updated plan");
  await user.selectOptions(
    screen.getByLabelText("To-do status 1"),
    "in_progress",
  );
  await user.click(screen.getByRole("button", { name: "Save To-do 1" }));
  await waitFor(() =>
    expect(updateOwnerTodoMock).toHaveBeenCalledWith(
      "owner-a",
      1,
      {
        title: "Updated plan",
        status: "in_progress",
      },
      project.id,
    ),
  );
  expect(screen.getByLabelText("To-do title 1")).toHaveValue("Updated plan");

  await user.click(within(gitStatus).getByText("Changes"));
  expect(gitStatus).toHaveTextContent("head-a");
  await user.click(
    within(gitStatus).getByRole("button", { name: "Changed paths (1)" }),
  );
  expect(gitStatus).toHaveTextContent("changed.txt");
  await user.click(
    within(gitStatus).getByRole("button", { name: "View Changes" }),
  );
  expect(onOpenDiffReview).toHaveBeenCalledWith(project.id, agent.id);
  expect(fetchOwnerTodosMock).toHaveBeenCalledWith(agent.id, project.id);
});

test("reloads To-dos when the selected project changes for the same Owner ID", async () => {
  let resolveProjectA!: (
    value: Awaited<ReturnType<typeof fetchOwnerTodos>>,
  ) => void;
  const projectALoad = new Promise<Awaited<ReturnType<typeof fetchOwnerTodos>>>(
    (resolve) => {
      resolveProjectA = resolve;
    },
  );
  fetchOwnerTodosMock.mockReturnValueOnce(projectALoad);
  const { rerender } = render(
    <OwnerSettingsPanel
      key={project.id + ":" + agent.id}
      project={project}
      agent={agent}
      modelCatalog={modelCatalog}
      canChangeModel
      onChangeOwnerModel={() => undefined}
    />,
  );
  expect(fetchOwnerTodosMock).toHaveBeenCalledWith(agent.id, project.id);

  const projectB = { ...project, id: "project-b", name: "Project B" };
  fetchOwnerTodosMock.mockResolvedValueOnce({
    status: "succeeded",
    operation: "todo_list",
    items: [
      {
        id: 1,
        title: "Project B task",
        status: "pending",
        workers: [],
        docs: [],
      },
    ],
  });
  rerender(
    <OwnerSettingsPanel
      key={projectB.id + ":" + agent.id}
      project={projectB}
      agent={agent}
      modelCatalog={modelCatalog}
      canChangeModel
      onChangeOwnerModel={() => undefined}
    />,
  );
  expect(await screen.findByLabelText("To-do title 1")).toHaveValue(
    "Project B task",
  );
  expect(fetchOwnerTodosMock).toHaveBeenLastCalledWith(agent.id, projectB.id);

  await act(async () => {
    resolveProjectA({
      status: "succeeded",
      operation: "todo_list",
      items: [
        {
          id: 1,
          title: "Project A task",
          status: "pending",
          workers: [],
          docs: [],
        },
      ],
    });
  });
  expect(screen.getByLabelText("To-do title 1")).toHaveValue("Project B task");
});
