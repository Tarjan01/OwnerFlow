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
    docs: ["docs/implementation-plan.md", "docs/acceptance.md"],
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
  expect(within(todoSection).getByText("To-do (1)")).toBeInTheDocument();
  await user.click(within(todoSection).getByText("To-do (1)"));
  const todoTitle = screen.getByLabelText("To-do title 1");
  const activeTodo = todoTitle.closest("li")!;
  const todoId = within(activeTodo).getByText("To-do 1");
  const todoStatus = within(activeTodo).getByRole("group", { name: "Status" });
  expect(todoTitle).toHaveClass("text-field");
  expect(todoTitle).toHaveValue("Plan the work");
  expect(
    todoId.compareDocumentPosition(todoTitle) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(within(todoStatus).getAllByRole("button")).toHaveLength(3);
  expect(
    within(todoStatus).getByRole("button", { name: "Pending" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    within(activeTodo).queryByRole("button", { name: "Save To-do 1" }),
  ).not.toBeInTheDocument();
  const workersRow = screen
    .getByText("worker-alpha")
    .closest(".owner-settings-panel__todo-workers") as HTMLDivElement;
  expect(within(workersRow!).getByText("Workers")).toBeInTheDocument();
  expect(within(workersRow!).getByText("worker-alpha")).toBeInTheDocument();
  const docsDetails = within(activeTodo)
    .getByText("Docs (2)")
    .closest("details");
  expect(docsDetails).not.toHaveAttribute("open");
  await user.click(within(docsDetails!).getByText("Docs (2)"));
  expect(within(docsDetails!).getAllByRole("listitem")).toHaveLength(2);
  expect(docsDetails).toHaveTextContent("docs/implementation-plan.md");
  expect(docsDetails).toHaveTextContent("docs/acceptance.md");
  const completedSummary = within(todoSection).getByText("Completed (1)");
  const completedDetails = completedSummary.closest("details");
  expect(completedDetails).not.toHaveAttribute("open");
  await user.click(completedSummary);
  expect(screen.getByLabelText("To-do title 2")).toHaveValue("Completed work");
  const completedTodo = screen.getByLabelText("To-do title 2").closest("li")!;
  const completedWorkers = screen
    .getByText("worker-beta")
    .closest(".owner-settings-panel__todo-workers") as HTMLDivElement;
  expect(within(completedWorkers!).getByText("Workers")).toBeInTheDocument();
  expect(
    within(completedWorkers!).getByText("worker-beta"),
  ).toBeInTheDocument();
  const completedDocs = within(completedTodo)
    .getByText("Docs (1)")
    .closest("details");
  expect(completedDocs).not.toHaveAttribute("open");

  await user.selectOptions(effortSelect, "high");
  expect(onChangeOwnerModel).toHaveBeenCalledWith("gpt-5", "high");
  await user.selectOptions(modelSelect, "gpt-5-coding");
  expect(onChangeOwnerModel).toHaveBeenLastCalledWith("gpt-5-coding", "medium");

  await user.click(
    within(todoStatus).getByRole("button", { name: "In progress" }),
  );
  expect(
    within(activeTodo).getByRole("button", { name: "Save To-do 1" }),
  ).toBeInTheDocument();
  await user.click(within(todoStatus).getByRole("button", { name: "Pending" }));
  expect(
    within(activeTodo).queryByRole("button", { name: "Save To-do 1" }),
  ).not.toBeInTheDocument();

  await user.clear(screen.getByLabelText("To-do title 1"));
  await user.type(screen.getByLabelText("To-do title 1"), "Updated plan");
  await user.click(
    within(todoStatus).getByRole("button", { name: "In progress" }),
  );
  await user.click(
    within(activeTodo).getByRole("button", { name: "Save To-do 1" }),
  );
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
  expect(
    within(activeTodo).queryByRole("button", { name: "Save To-do 1" }),
  ).not.toBeInTheDocument();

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

test("opens supported To-do document references and keeps unsupported refs visible", async () => {
  const user = userEvent.setup();
  const onOpenDocumentReference = vi.fn(() => true);
  fetchOwnerTodosMock.mockResolvedValueOnce({
    status: "succeeded",
    operation: "todo_list",
    items: [
      {
        id: 3,
        title: "Review references",
        status: "pending",
        workers: ["worker-alpha"],
        docs: [
          "/repo/docs/guide.md#L12",
          "owner://private.md",
          "./docs/project-plan.md",
        ],
      },
    ],
  });

  render(
    <OwnerSettingsPanel
      project={project}
      agent={agent}
      modelCatalog={modelCatalog}
      canChangeModel
      onChangeOwnerModel={() => undefined}
      onOpenDocumentReference={onOpenDocumentReference}
    />,
  );

  const todoSection = await screen.findByRole("region", {
    name: "To-do list",
  });
  await user.click(within(todoSection).getByText("To-do (1)"));
  const todo = screen.getByLabelText("To-do title 3").closest("li")!;
  const docs = within(todo).getByText("Docs (3)").closest("details")!;
  expect(docs).not.toHaveAttribute("open");
  await user.click(within(docs).getByText("Docs (3)"));

  expect(within(docs).getAllByRole("listitem")).toHaveLength(3);
  const supportedReference = within(docs).getByRole("button", {
    name: "/repo/docs/guide.md#L12",
  });
  expect(within(docs).getByText("owner://private.md")).toBeInTheDocument();
  expect(within(docs).getByText("./docs/project-plan.md")).toBeInTheDocument();
  expect(
    within(docs).queryByRole("button", { name: "owner://private.md" }),
  ).not.toBeInTheDocument();
  await user.click(supportedReference);
  expect(onOpenDocumentReference).toHaveBeenCalledWith({
    path: "/repo/docs/guide.md",
    lineNumber: 12,
  });
});

test("counts pending and in-progress To-dos and shows zero when all are complete", async () => {
  fetchOwnerTodosMock.mockResolvedValueOnce({
    status: "succeeded",
    operation: "todo_list",
    items: [
      { id: 1, title: "Pending", status: "pending", workers: [], docs: [] },
      {
        id: 2,
        title: "In progress",
        status: "in_progress",
        workers: [],
        docs: [],
      },
      {
        id: 3,
        title: "Completed",
        status: "completed",
        workers: [],
        docs: [],
      },
    ],
  });
  const { unmount } = render(
    <OwnerSettingsPanel
      project={project}
      agent={agent}
      modelCatalog={modelCatalog}
      canChangeModel
      onChangeOwnerModel={() => undefined}
    />,
  );
  const todoSection = await screen.findByRole("region", {
    name: "To-do list",
  });
  expect(within(todoSection).getByText("To-do (2)")).toBeInTheDocument();
  unmount();

  fetchOwnerTodosMock.mockResolvedValueOnce({
    status: "succeeded",
    operation: "todo_list",
    items: [
      { id: 4, title: "Done", status: "completed", workers: [], docs: [] },
    ],
  });
  render(
    <OwnerSettingsPanel
      project={project}
      agent={agent}
      modelCatalog={modelCatalog}
      canChangeModel
      onChangeOwnerModel={() => undefined}
    />,
  );
  const completedOnlySection = await screen.findByRole("region", {
    name: "To-do list",
  });
  expect(
    within(completedOnlySection).getByText("To-do (0)"),
  ).toBeInTheDocument();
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
