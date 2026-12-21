import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as coordinator from "../coordinator";
import type {
  Agent,
  ContextSnapshotResponse,
  DiagnosticsResponse,
  Project,
} from "../domain";
import { ContextInspector, DiagnosticsPanel } from "./ContextInspector";

vi.mock("../coordinator", () => ({
  fetchDiagnostics: vi.fn(),
  fetchOwnerTodos: vi.fn(),
  updateOwnerTodo: vi.fn(),
  fetchOwnerContext: vi.fn(),
  fetchOwnerContextHistory: vi.fn(),
  fetchTemporarySessionContext: vi.fn(),
  fetchTemporarySessionContextHistory: vi.fn(),
  fetchWorkerContext: vi.fn(),
  fetchWorkerContextHistory: vi.fn(),
}));

vi.mock("./preview/PanelHost", () => ({
  PanelHost: ({
    ariaLabel,
    children,
  }: {
    ariaLabel: string;
    children: ReactNode;
  }) => (
    <aside role="dialog" aria-label={ariaLabel}>
      {children}
    </aside>
  ),
}));

const fetchOwnerContextMock = vi.mocked(coordinator.fetchOwnerContext);
const fetchOwnerHistoryMock = vi.mocked(coordinator.fetchOwnerContextHistory);
const fetchDiagnosticsMock = vi.mocked(coordinator.fetchDiagnostics);
const fetchOwnerTodosMock = vi.mocked(coordinator.fetchOwnerTodos);
const fetchTemporarySessionContextMock = vi.mocked(
  coordinator.fetchTemporarySessionContext,
);
const fetchWorkerContextMock = vi.mocked(coordinator.fetchWorkerContext);
const fetchWorkerHistoryMock = vi.mocked(coordinator.fetchWorkerContextHistory);

function context(name: string): ContextSnapshotResponse {
  const record = {
    label: "Instruction",
    source: "ownerflow-persisted" as const,
    role: "developer-instruction" as const,
    temporalScope: "historical-exact" as const,
    value: name,
  };
  const section = { status: "available" as const, records: [record] };
  return {
    target: {
      kind: "owner",
      id: name,
      displayName: name,
      threadId: "thread-" + name,
    },
    developerInstructions: section,
    profilePrompt: { status: "empty", records: [] },
    applicationContext: { status: "empty", records: [] },
    runtimeInputs: { status: "empty", records: [] },
    projectMemory: { status: "empty", records: [] },
    skills: { status: "empty", records: [] },
    mcpServers: { status: "empty", records: [] },
    effectiveConfig: { status: "empty", records: [] },
    providerManagedInstructions: { status: "unavailable", records: [] },
  };
}

function diagnostics(event: string): DiagnosticsResponse {
  return {
    records: [
      {
        timestamp: "2026-08-28T00:00:00.000Z",
        severity: "info",
        component: "runtime",
        event,
      },
    ],
    skippedRecordCount: 0,
    omittedRawTraceCount: 0,
    scannedByteCount: 10,
    tailWindowBytes: 256,
  };
}

describe("ContextInspector", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("ignores a late context response from a previous target", async () => {
    let resolveA!: (value: ContextSnapshotResponse) => void;
    let resolveB!: (value: ContextSnapshotResponse) => void;
    fetchOwnerContextMock
      .mockReturnValueOnce(new Promise((resolve) => (resolveA = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (resolveB = resolve)));
    const user = userEvent.setup();
    const { rerender } = render(
      <ContextInspector
        target={{ kind: "owner", id: "A", threadId: "thread-A" }}
        onClose={() => undefined}
      />,
    );
    await act(async () => {
      rerender(
        <ContextInspector
          target={{ kind: "owner", id: "B", threadId: "thread-B" }}
          onClose={() => undefined}
        />,
      );
      await Promise.resolve();
    });
    await act(async () => {
      resolveA(context("A"));
      resolveB(context("B"));
      await Promise.resolve();
    });
    const developerSection = await screen.findByRole("button", {
      name: "Developer instruction, Available",
    });
    await user.click(developerSection);
    const instruction = screen.getByRole("button", { name: "Instruction" });
    await user.click(instruction);
    await user.click(
      within(instruction.closest(".inspector-record")!).getByText("Show value"),
    );
    expect(screen.getByText("B")).toBeInTheDocument();
    expect(screen.queryByText("A")).not.toBeInTheDocument();
  });

  test("keeps history loading in Context and clears it on target change", async () => {
    fetchOwnerContextMock.mockResolvedValue(context("A"));
    fetchOwnerHistoryMock.mockResolvedValue({
      threadId: "thread-A",
      status: "available",
      data: { turns: ["A"] },
    });
    const user = userEvent.setup();
    const { rerender } = render(
      <ContextInspector
        target={{ kind: "owner", id: "A", threadId: "thread-A" }}
        onClose={() => undefined}
      />,
    );
    await waitFor(() => expect(fetchOwnerContextMock).toHaveBeenCalled());
    expect(fetchOwnerHistoryMock).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: "Load stored history" }),
    );
    await waitFor(() =>
      expect(screen.getAllByText(/thread-A/).length).toBeGreaterThan(0),
    );
    await act(async () => {
      rerender(
        <ContextInspector
          target={{ kind: "owner", id: "B", threadId: "thread-B" }}
          onClose={() => undefined}
        />,
      );
      await Promise.resolve();
    });
    expect(screen.queryAllByText(/thread-A/)).toHaveLength(0);
    expect(screen.queryAllByText(/turns/)).toHaveLength(0);
  });

  test("shows nine collapsed context categories and independently expands records", async () => {
    const response = context("Owner A");
    response.profilePrompt = {
      status: "available",
      records: [
        {
          label: "Resolved profile prompt",
          source: "ownerflow-persisted",
          role: "profile-prompt",
          temporalScope: "historical-exact",
          value: "Exact profile text",
        },
      ],
    };
    response.runtimeInputs = {
      status: "available",
      records: [
        {
          label: "Artifact staging path",
          source: "ownerflow-runtime",
          role: "runtime-setting",
          temporalScope: "current-effective",
          value: "/data/staging/worker-1",
        },
        {
          label: "Temporary documents path",
          source: "ownerflow-runtime",
          role: "runtime-setting",
          temporalScope: "current-effective",
          value: "/data/temp/worker-1",
          detail: "Removed when this Worker is closed.",
        },
      ],
    };
    response.applicationContext = {
      status: "available",
      records: [
        {
          label: "OwnerFlow application context",
          source: "ownerflow-persisted",
          role: "application-context",
          temporalScope: "historical-exact",
          value:
            "OwnerFlow context cycle=2; segment=1\nProject: Example\nWorker: Researcher [Running]",
          detail:
            "Frozen request values. Accepted means App Server acceptance, not model consumption.",
        },
      ],
    };
    fetchOwnerContextMock.mockResolvedValue(response);
    const user = userEvent.setup();

    const { container } = render(
      <ContextInspector
        target={{ kind: "owner", id: "owner-a", threadId: "thread-a" }}
        onClose={() => undefined}
      />,
    );
    await screen.findByRole("button", {
      name: "Developer instruction, Available",
    });
    const categoryButtons = container.querySelectorAll(
      ".context-inspector__sections > .inspector-section > .inspector-section__heading > .inspector-disclosure__toggle",
    );
    expect(
      container.querySelectorAll(".context-inspector__sections h3"),
    ).toHaveLength(9);
    expect(
      Array.from(categoryButtons, (button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Developer instruction, Available",
      "Profile prompt, Available",
      "OwnerFlow application context, Available",
      "OwnerFlow inputs, Available",
      "Project Memory, Empty",
      "Skills, Empty",
      "MCP servers and tools, Empty",
      "Effective configuration, Empty",
      "Provider-managed instructions, Unavailable",
    ]);
    for (const button of categoryButtons) {
      expect(button).toHaveAttribute("aria-expanded", "false");
      expect(button.querySelector("div")).toBeNull();
    }
    expect(screen.queryByText("/data/temp/worker-1")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Developer instruction, Available",
      }),
    );
    const developerRecord = screen.getByRole("button", { name: "Instruction" });
    await user.click(developerRecord);
    await user.click(
      within(developerRecord.closest(".inspector-record")!).getByText(
        "Show value",
      ),
    );
    expect(screen.getByText("Owner A")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Profile prompt, Available" }),
    );
    const profileRecord = screen.getByRole("button", {
      name: "Resolved profile prompt",
    });
    await user.click(profileRecord);
    await user.click(
      within(profileRecord.closest(".inspector-record")!).getByText(
        "Show value",
      ),
    );
    expect(screen.getByText("Exact profile text")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "OwnerFlow inputs, Available" }),
    );
    const stagingPath = screen.getByRole("button", {
      name: "Artifact staging path",
    });
    const temporaryPath = screen.getByRole("button", {
      name: "Temporary documents path",
    });
    expect(stagingPath).toHaveAttribute("aria-expanded", "false");
    expect(temporaryPath).toHaveAttribute("aria-expanded", "false");
    await user.click(temporaryPath);
    expect(temporaryPath).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("/data/temp/worker-1")).toBeInTheDocument();
    expect(
      screen.queryByText("/data/staging/worker-1"),
    ).not.toBeInTheDocument();
    await user.click(stagingPath);
    expect(stagingPath).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("/data/staging/worker-1")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "OwnerFlow application context, Available",
      }),
    );
    const appContextRecord = screen.getByRole("button", {
      name: "OwnerFlow application context",
    });
    await user.click(appContextRecord);
    expect(
      screen.getByText(
        /Accepted means App Server acceptance, not model consumption/,
      ),
    ).toBeInTheDocument();
    await user.click(
      within(appContextRecord.closest(".inspector-record")!).getByText(
        "Show value",
      ),
    );
    expect(
      screen.getByText(/Worker: Researcher \[Running\]/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/OwnerFlow persisted ·/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/OwnerFlow application context · application-context/),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Provider-managed instructions, Unavailable",
      }),
    );
    expect(
      screen.queryByText("Provider-managed base/system instructions"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Codex App Server does not expose this exact text."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Provider-managed instruction text is unavailable."),
    ).not.toBeInTheDocument();
  });

  test("refreshes context explicitly and replaces the snapshot", async () => {
    fetchOwnerContextMock
      .mockResolvedValueOnce(context("Initial"))
      .mockResolvedValueOnce(context("Refreshed"));
    const user = userEvent.setup();
    render(
      <ContextInspector
        target={{ kind: "owner", id: "owner-a", threadId: "thread-a" }}
        onClose={() => undefined}
      />,
    );
    await waitFor(() => expect(fetchOwnerContextMock).toHaveBeenCalledTimes(1));
    await user.click(
      screen.getByRole("button", { name: "Refresh agent context" }),
    );
    await waitFor(() => expect(fetchOwnerContextMock).toHaveBeenCalledTimes(2));
    expect(fetchOwnerContextMock).toHaveBeenLastCalledWith("owner-a", true);
    await user.click(
      screen.getByRole("button", {
        name: "Developer instruction, Available",
      }),
    );
    const instruction = screen.getByRole("button", { name: "Instruction" });
    await user.click(instruction);
    await user.click(
      within(instruction.closest(".inspector-record")!).getByText("Show value"),
    );
    expect(screen.getByText("Refreshed")).toBeInTheDocument();
  });

  test("retries a failed history load without changing the timeline", async () => {
    fetchOwnerContextMock.mockResolvedValue(context("A"));
    fetchOwnerHistoryMock
      .mockRejectedValueOnce(new Error("history unavailable"))
      .mockResolvedValueOnce({
        threadId: "thread-A",
        status: "available",
        data: { turns: ["exact"] },
      });
    const user = userEvent.setup();
    render(
      <ContextInspector
        target={{ kind: "owner", id: "A", threadId: "thread-A" }}
        onClose={() => undefined}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Load stored history" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "history unavailable",
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(fetchOwnerHistoryMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/Stored history JSON/)).toBeInTheDocument();
    expect(screen.queryByText("exact")).not.toBeInTheDocument();
  });

  test("loads Worker context and history through the Worker endpoints", async () => {
    fetchWorkerContextMock.mockResolvedValue(
      context("Worker A") as ContextSnapshotResponse,
    );
    fetchWorkerHistoryMock.mockResolvedValue({
      threadId: "thread-worker-a",
      status: "available",
      data: { turns: ["worker"] },
    });
    const user = userEvent.setup();
    render(
      <ContextInspector
        target={{
          kind: "worker",
          id: "worker-a",
          projectId: "project-a",
          threadId: "thread-worker-a",
        }}
        onClose={() => undefined}
      />,
    );

    await waitFor(() => expect(fetchWorkerContextMock).toHaveBeenCalled());
    expect(
      screen.getByRole("region", { name: "Project Activity" }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Load stored history" }),
    );

    await waitFor(() => expect(fetchWorkerHistoryMock).toHaveBeenCalled());
    expect(fetchOwnerContextMock).not.toHaveBeenCalled();
    expect(fetchOwnerHistoryMock).not.toHaveBeenCalled();
  });

  test("places Project Activity inside the Owner Inspector and refreshes it", async () => {
    fetchOwnerContextMock.mockResolvedValue(context("Owner A"));
    fetchDiagnosticsMock.mockResolvedValue({
      records: [
        {
          timestamp: "2026-08-28T00:00:00.000Z",
          severity: "info",
          component: "runtime",
          event: "mcp.memory.operation",
          projectId: "project-a",
          ownerId: "owner-a",
          operation: "read",
          actorKind: "owner",
          actorId: "owner-a",
          relativePath: "FlowMemory/note.md",
          outcome: "succeeded",
        },
      ],
      skippedRecordCount: 0,
      omittedRawTraceCount: 0,
      scannedByteCount: 10,
      tailWindowBytes: 256,
    });
    const user = userEvent.setup();
    render(
      <ContextInspector
        target={{
          kind: "owner",
          id: "owner-a",
          projectId: "project-a",
          threadId: "thread-a",
        }}
        onClose={() => undefined}
      />,
    );

    const activity = await screen.findByRole("region", {
      name: "Project Activity",
    });
    expect(screen.getByRole("tab", { name: "Context" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("tab", { name: "Stored history" })).toBeNull();
    await user.click(within(activity).getByText("Project Activity"));
    await waitFor(() =>
      expect(fetchDiagnosticsMock).toHaveBeenCalledWith({
        projectId: "project-a",
        limit: 100,
      }),
    );
    expect(
      within(activity).getByText(/FlowMemory\/note\.md/),
    ).toBeInTheDocument();
    await user.click(
      within(activity).getByRole("button", {
        name: "Refresh Project Activity",
      }),
    );
    await waitFor(() => expect(fetchDiagnosticsMock).toHaveBeenCalledTimes(2));
  });

  test("does not render Project Activity for a temporary session", async () => {
    fetchTemporarySessionContextMock.mockResolvedValue(
      context("Scratch") as ContextSnapshotResponse,
    );
    render(
      <ContextInspector
        target={{
          kind: "temporary-session",
          id: "session-a",
          threadId: "thread-session-a",
        }}
        onClose={() => undefined}
      />,
    );
    await waitFor(() =>
      expect(fetchTemporarySessionContextMock).toHaveBeenCalled(),
    );
    expect(
      screen.queryByRole("region", { name: "Project Activity" }),
    ).toBeNull();
    expect(fetchDiagnosticsMock).not.toHaveBeenCalled();
  });

  test("links Project Memory records to the existing preview callback", async () => {
    const response = context("A");
    response.projectMemory = {
      status: "available",
      records: [
        {
          label: "AGENTS.md",
          source: "source-repository",
          role: "project-instruction",
          temporalScope: "current-effective",
          value: { id: "memory-agents", path: "AGENTS.md" },
        },
      ],
    };
    fetchOwnerContextMock.mockResolvedValue(response);
    const onPreviewMemory = vi.fn();
    const user = userEvent.setup();
    render(
      <ContextInspector
        target={{ kind: "owner", id: "A", threadId: "thread-A" }}
        onClose={() => undefined}
        onPreviewMemory={onPreviewMemory}
      />,
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Project Memory, Available",
      }),
    );
    await user.click(screen.getByRole("button", { name: "AGENTS.md" }));
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(onPreviewMemory).toHaveBeenCalledWith("memory-agents");
  });
});

describe("DiagnosticsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("ignores late data after target filters change", async () => {
    let resolveA!: (value: DiagnosticsResponse) => void;
    let resolveB!: (value: DiagnosticsResponse) => void;
    fetchDiagnosticsMock
      .mockReturnValueOnce(new Promise((resolve) => (resolveA = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (resolveB = resolve)));
    const { rerender } = render(
      <DiagnosticsPanel filters={{ ownerId: "A" }} />,
    );
    rerender(<DiagnosticsPanel filters={{ ownerId: "B" }} />);
    await waitFor(() =>
      expect(fetchDiagnosticsMock).toHaveBeenCalledWith({ ownerId: "B" }),
    );
    await act(async () => {
      resolveA(diagnostics("A-event"));
      resolveB(diagnostics("B-event"));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getAllByText(/B-event/).length).toBeGreaterThan(0),
    );
    expect(screen.queryAllByText(/A-event/)).toHaveLength(0);
  });

  test("shows loading, error, and bounded omission states", async () => {
    let resolve!: (value: DiagnosticsResponse) => void;
    fetchDiagnosticsMock.mockReturnValueOnce(
      new Promise((promiseResolve) => (resolve = promiseResolve)),
    );
    const { rerender } = render(
      <DiagnosticsPanel filters={{ ownerId: "A" }} />,
    );
    expect(screen.getByText("Loading diagnostics...")).toBeInTheDocument();
    await act(async () => {
      resolve({
        records: [],
        skippedRecordCount: 2,
        omittedRawTraceCount: 1,
        scannedByteCount: 64,
        tailWindowBytes: 256,
      });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByText("No diagnostic records.")).toBeInTheDocument(),
    );
    expect(
      screen.getByText(/Skipped malformed records: 2/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Raw trace records omitted: 1/),
    ).toBeInTheDocument();

    fetchDiagnosticsMock.mockRejectedValueOnce(new Error("diagnostics failed"));
    rerender(<DiagnosticsPanel filters={{ ownerId: "B" }} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "diagnostics failed",
    );
  });

  test("applies and clears user filters in the Coordinator request", async () => {
    fetchDiagnosticsMock.mockResolvedValue(diagnostics("filtered-event"));
    const user = userEvent.setup();
    render(<DiagnosticsPanel />);

    const form = await screen.findByRole("form", {
      name: "Diagnostics filters",
    });
    await user.type(within(form).getByLabelText("Owner ID"), "owner-42");
    await user.click(
      within(form).getByRole("button", { name: "Apply filters" }),
    );
    await waitFor(() =>
      expect(fetchDiagnosticsMock).toHaveBeenLastCalledWith({
        ownerId: "owner-42",
      }),
    );
    expect(
      within(form).getByText("Active filters: ownerId=owner-42"),
    ).toBeInTheDocument();

    await user.click(
      within(form).getByRole("button", { name: "Clear filters" }),
    );
    await waitFor(() =>
      expect(fetchDiagnosticsMock).toHaveBeenLastCalledWith({}),
    );
    expect(within(form).getByText("Active filters: None")).toBeInTheDocument();
  });

  test("does not let a stale applied-filter response replace newer data", async () => {
    let resolveOld!: (value: DiagnosticsResponse) => void;
    let resolveNew!: (value: DiagnosticsResponse) => void;
    fetchDiagnosticsMock
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveNew = resolve;
        }),
      );
    const user = userEvent.setup();
    render(<DiagnosticsPanel />);
    const form = await screen.findByRole("form", {
      name: "Diagnostics filters",
    });
    await user.type(within(form).getByLabelText("Owner ID"), "owner-new");
    await user.click(
      within(form).getByRole("button", { name: "Apply filters" }),
    );
    await waitFor(() =>
      expect(fetchDiagnosticsMock).toHaveBeenLastCalledWith({
        ownerId: "owner-new",
      }),
    );

    await act(async () => {
      resolveNew(diagnostics("new-filter-event"));
      await Promise.resolve();
      resolveOld(diagnostics("old-filter-event"));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getAllByText(/new-filter-event/).length).toBeGreaterThan(0),
    );
    expect(screen.queryByText(/old-filter-event/)).not.toBeInTheDocument();
  });

  test("uses the shared collapsed bubble disclosure without changing diagnostic details", async () => {
    const response = diagnostics("context-event");
    response.records[0] = {
      ...response.records[0]!,
      projectId: "project-a",
      ownerId: "owner-a",
    };
    fetchDiagnosticsMock.mockResolvedValue(response);
    const user = userEvent.setup();
    render(<DiagnosticsPanel />);

    const record = await screen.findByRole("button", {
      name: /runtime \/ context-event/,
    });
    expect(record).toHaveClass("inspector-disclosure__toggle");
    expect(record).toHaveClass("timeline-activity-bubble");
    expect(record).toHaveAttribute("aria-expanded", "false");
    expect(record.querySelector("div")).toBeNull();
    expect(screen.queryByText("project-a · owner-a")).not.toBeInTheDocument();

    await user.click(record);
    expect(record).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("project-a · owner-a")).toBeInTheDocument();
    const details = screen.getByText("Details").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    await user.click(screen.getByText("Details"));
    expect(details).toHaveAttribute("open");
    expect(details.querySelector("pre")).toHaveTextContent("context-event");
  });

  test("keeps the moved Git status out of the Agent Inspector", async () => {
    fetchOwnerContextMock.mockResolvedValue(context("Owner A"));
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
        currentHead: "checkout-head",
        shortHead: "checkout",
        clean: false,
        changedPaths: ["shared.txt"],
      },
    };
    const agent: Agent = {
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
    render(
      <ContextInspector
        target={{
          kind: "owner",
          id: agent.id,
          projectId: project.id,
          threadId: "thread-a",
        }}
        project={project}
        agent={agent}
        onClose={() => undefined}
      />,
    );

    await screen.findByRole("tab", { name: "Context" });
    expect(screen.queryByRole("tab", { name: "Git Status" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Changes" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Changes" })).toBeNull();
  });

  test("uses the existing responsive panel shell for Owner settings", async () => {
    const project: Project = {
      id: "project-settings",
      name: "Settings Project",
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
    const agent: Agent = {
      id: "owner-settings",
      kind: "owner",
      name: "Settings Owner",
      prompt: "",
      model: "model-a",
      status: "Idle",
      origin: "live",
      conversationId: "conversation-settings",
    };
    fetchOwnerTodosMock.mockResolvedValue({
      status: "succeeded",
      operation: "todo_list",
      items: [
        {
          id: 1,
          title: "Review task",
          status: "pending",
          workers: [],
          docs: [],
        },
      ],
    });
    render(
      <ContextInspector
        target={{
          kind: "owner",
          id: agent.id,
          projectId: project.id,
          view: "settings",
        }}
        project={project}
        agent={agent}
        onClose={() => undefined}
        onChangeOwnerModel={() => undefined}
      />,
    );

    expect(
      screen.getByRole("dialog", { name: "Owner Settings" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Settings Owner" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Settings Project")).not.toBeInTheDocument();
    expect(await screen.findByLabelText("To-do title 1")).toHaveValue(
      "Review task",
    );
    expect(fetchOwnerTodosMock).toHaveBeenCalledWith(agent.id, project.id);
    expect(fetchOwnerContextMock).not.toHaveBeenCalled();
  });
});
