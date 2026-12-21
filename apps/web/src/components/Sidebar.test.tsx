import { readFileSync } from "node:fs";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import type {
  Agent,
  ArtifactArchiveMetadata,
  ArtifactDocumentMetadata,
  MemoryDocument,
  Project,
} from "../domain";
import * as coordinator from "../coordinator";
import { applyAppearanceTheme } from "../appearance";
import { Sidebar } from "./Sidebar";

let injectedLayoutStyles: HTMLStyleElement | undefined;

afterEach(() => {
  injectedLayoutStyles?.remove();
  injectedLayoutStyles = undefined;
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("data-theme");
  vi.restoreAllMocks();
});

function installLayoutStyles() {
  const style = document.createElement("style");
  style.textContent = readFileSync("src/index.css", "utf8");
  document.head.append(style);
  injectedLayoutStyles = style;
  applyAppearanceTheme(document.documentElement, "light");
}

function makeAgent(
  kind: Agent["kind"],
  id: string,
  name: string,
  status: Agent["status"],
  parentOwnerId?: string,
): Agent {
  return {
    id,
    kind,
    name,
    prompt: "Agent prompt",
    status,
    origin: "fixture",
    conversationId: `conversation-${id}`,
    ...(kind === "worker"
      ? {
          presetId: "Implementation Worker",
          ...(parentOwnerId ? { parentOwnerId } : {}),
        }
      : {}),
  };
}

function projectWithAgents(agents: Agent[]): Project {
  return {
    id: "sidebar-agent-status",
    name: "Sidebar agent status",
    repoPath: "/workspace/sidebar-agent-status",
    origin: "fixture",
    badge: "Demo",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents,
    ownerRequests: [],
  };
}

function makeArchive(
  ownerId: string,
  workerName: string,
  documentName: string,
  byteSize: number,
  archivedAt: string,
): ArtifactArchiveMetadata {
  return {
    ownerId,
    workerName,
    documentName,
    archiveReference: `${workerName}/${documentName}`,
    sourceFileName: documentName,
    byteSize,
    submittedAt: "2026-12-14T10:00:00.000Z",
    archivedAt,
  };
}

function renderAgentList(agents: Agent[]) {
  render(
    <Sidebar
      project={projectWithAgents(agents)}
      onToggleFolder={() => undefined}
      onSelectDocument={() => undefined}
      onSelectConversation={() => undefined}
      onOpenAddOwner={() => undefined}
      onSelectArtifact={() => undefined}
    />,
  );

  return screen.getByLabelText("Agents");
}

describe("Sidebar agent working status", () => {
  test.each([
    {
      name: "Active Owner",
      accessibleName: "Active Owner Owner · Working",
      metadata: "Owner · Working",
      status: "Active",
      kind: "owner" as const,
    },
    {
      name: "Running Owner",
      accessibleName: "Running Owner Owner · Working",
      metadata: "Owner · Working",
      status: "Running",
      kind: "owner" as const,
    },
    {
      name: "Active Worker",
      accessibleName: "Active Worker · Implementation Worker · Working",
      metadata: "Implementation Worker · Working",
      status: "Active",
      kind: "worker" as const,
    },
    {
      name: "Running Worker",
      accessibleName: "Running Worker · Implementation Worker · Working",
      metadata: "Implementation Worker · Working",
      status: "Running",
      kind: "worker" as const,
    },
  ] as const)(
    "shows $kind $status as Working with shared treatment",
    (item) => {
      const ownerId = `owner-${item.name}`;
      const agent = makeAgent(
        item.kind,
        item.name,
        item.name,
        item.status,
        item.kind === "worker" ? ownerId : undefined,
      );
      const owner = makeAgent("owner", ownerId, ownerId, "Idle");
      const agents = renderAgentList(
        item.kind === "worker" ? [owner, agent] : [agent],
      );
      const row = within(agents).getByRole("button", {
        name: item.accessibleName,
      });

      expect(row.querySelector(".tree-row__meta")).toHaveTextContent(
        item.metadata,
      );
      expect(row.querySelector(".tree-row__meta--working")).toHaveTextContent(
        item.metadata,
      );
      expect(row.querySelector(".status-dot")).toHaveAttribute(
        "data-status",
        item.status,
      );
    },
  );

  test("preserves Worker idle and attention states without working styling", async () => {
    const owner = makeAgent("owner", "owner-1", "Status Owner", "Idle");
    const needsOwner = makeAgent(
      "owner",
      "owner-needs-owner",
      "Needs Owner Owner",
      "Needs Owner",
    );
    const idleWorker = makeAgent(
      "worker",
      "worker-idle",
      "Idle Worker",
      "Idle",
      owner.id,
    );
    const attentionWorker = makeAgent(
      "worker",
      "worker-attention",
      "Attention Worker",
      "Action required",
      owner.id,
    );
    const errorWorker = makeAgent(
      "worker",
      "worker-error",
      "Error Worker",
      "Error",
      owner.id,
    );
    const agents = renderAgentList([
      owner,
      needsOwner,
      idleWorker,
      attentionWorker,
      errorWorker,
    ]);
    const user = userEvent.setup();
    await user.click(
      within(agents).getByRole("button", { name: "Idle Worker (1)" }),
    );

    const needsOwnerRow = within(agents).getByRole("button", {
      name: "Needs Owner Owner Owner · Needs Owner",
    });
    expect(needsOwnerRow.querySelector(".tree-row__meta")).toHaveTextContent(
      "Owner · Needs Owner",
    );
    expect(needsOwnerRow.querySelector(".tree-row__meta--working")).toBeNull();

    const idleRow = within(agents).getByRole("button", {
      name: "Idle Worker · Implementation Worker · Idle",
    });
    expect(idleRow.querySelector(".tree-row__meta")).toHaveTextContent(
      "Implementation Worker · Idle",
    );
    expect(idleRow.querySelector(".tree-row__meta--working")).toBeNull();
    expect(idleRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Idle",
    );

    const attentionRow = within(agents).getByRole("button", {
      name: "Attention Worker · Implementation Worker · Action required",
    });
    expect(attentionRow.querySelector(".tree-row__meta")).toHaveTextContent(
      "Implementation Worker · Action required",
    );
    expect(attentionRow.querySelector(".tree-row__meta--working")).toBeNull();
    expect(attentionRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Needs Owner",
    );

    const errorRow = within(agents).getByRole("button", {
      name: "Error Worker · Implementation Worker · Error",
    });
    expect(errorRow.querySelector(".tree-row__meta")).toHaveTextContent(
      "Implementation Worker · Error",
    );
    expect(errorRow.querySelector(".tree-row__meta--working")).toBeNull();
    expect(errorRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Error",
    );
  });
});

describe("Sidebar artifact disclosures", () => {
  test("shares the compact document row for Project Memory and Files", async () => {
    installLayoutStyles();
    const user = userEvent.setup();
    vi.spyOn(coordinator, "fetchProjectGitBranches").mockResolvedValue({
      branches: [],
      defaultBranch: null,
    });
    vi.spyOn(coordinator, "fetchProjectResourceListing").mockResolvedValue({
      path: "",
      entries: [
        {
          kind: "file",
          name: "resource.bin",
          path: "resource.bin",
          sizeBytes: 1536,
        },
      ],
    });
    const memoryDocument: MemoryDocument = {
      id: "memory-guide",
      type: "document",
      name: "guide.md",
      title: "Guide",
      origin: "live",
    };
    const project = {
      ...projectWithAgents([]),
      origin: "live" as const,
      memory: [memoryDocument],
    };

    render(
      <Sidebar
        project={project}
        onToggleFolder={() => undefined}
        onSelectDocument={() => undefined}
        onSelectConversation={() => undefined}
        onOpenAddOwner={() => undefined}
        onSelectArtifact={() => undefined}
      />,
    );

    const memoryRow = within(screen.getByLabelText("Project memory")).getByRole(
      "button",
      { name: "guide.md" },
    );
    expect(memoryRow.querySelector(".tree-row__label")).toHaveClass(
      "typography-medium",
    );

    await user.click(screen.getByRole("tab", { name: "Files" }));
    const fileRow = await screen.findByRole("button", {
      name: "resource.bin, 1.5 KB",
    });
    expect(fileRow.querySelector(".tree-row__label")).toHaveClass(
      "typography-medium",
    );
    expect(fileRow.querySelector(".tree-row__meta")).toHaveTextContent(
      "1.5 KB",
    );
  });

  test("keeps Worker selection separate from its trailing artifact disclosure", async () => {
    const user = userEvent.setup();
    const owner = makeAgent("owner", "owner-1", "Owner One", "Idle");
    const worker = makeAgent(
      "worker",
      "worker-1",
      "Worker One",
      "Idle",
      owner.id,
    );
    const plainWorker = makeAgent(
      "worker",
      "worker-2",
      "Worker Two",
      "Idle",
      owner.id,
    );
    const artifact: ArtifactDocumentMetadata = {
      ownerId: owner.id,
      workerId: worker.id,
      workerName: worker.name,
      documentName: "guide.md",
      sourceFileName: "guide.md",
      byteSize: 12,
      submittedAt: "2026-12-15T10:00:00.000Z",
    };
    const onSelectConversation = vi.fn();

    render(
      <Sidebar
        project={projectWithAgents([owner, worker, plainWorker])}
        artifacts={[artifact]}
        onToggleFolder={() => undefined}
        onSelectDocument={() => undefined}
        onSelectConversation={onSelectConversation}
        onOpenAddOwner={() => undefined}
        onSelectArtifact={() => undefined}
      />,
    );

    const agents = screen.getByLabelText("Agents");
    await user.click(
      within(agents).getByRole("button", { name: "Idle Workers (2)" }),
    );
    const disclosure = within(agents).getByRole("button", {
      name: "Expand artifacts for Worker One",
    });
    const workerSelection = within(agents).getByRole("button", {
      name: "Worker One · Implementation Worker · Idle",
    });
    const plainWorkerSelection = within(agents).getByRole("button", {
      name: "Worker Two · Implementation Worker · Idle",
    });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(disclosure.parentElement?.lastElementChild).toBe(disclosure);
    expect(workerSelection.parentElement).toHaveStyle({
      paddingInlineStart: "28px",
    });
    expect(plainWorkerSelection.parentElement).toHaveStyle({
      paddingInlineStart: "28px",
    });
    expect(workerSelection.parentElement?.firstElementChild).toBe(
      workerSelection,
    );

    await user.click(workerSelection);
    expect(onSelectConversation).toHaveBeenCalledWith(worker.conversationId);
    expect(disclosure).toHaveAttribute("aria-expanded", "false");

    await user.click(disclosure);
    expect(
      within(agents).getByRole("button", {
        name: "Collapse artifacts for Worker One",
      }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(within(agents).getByText("guide.md")).toBeVisible();
  });

  test("counts archived documents and displays a one-line disclosure", async () => {
    installLayoutStyles();
    const user = userEvent.setup();
    const owner = makeAgent("owner", "owner-1", "Backend Owner", "Idle");
    const archiveTime = "2026-12-15T10:00:00.000Z";
    const archives = [
      makeArchive(owner.id, "Closed Worker", "archive.md", 999, archiveTime),
      makeArchive(owner.id, "Closed Worker", "notes.md", 1536, archiveTime),
      makeArchive(owner.id, "Second Worker", "summary.md", 24, archiveTime),
    ];

    render(
      <Sidebar
        project={projectWithAgents([owner])}
        archivedArtifacts={archives}
        onToggleFolder={() => undefined}
        onSelectDocument={() => undefined}
        onSelectConversation={() => undefined}
        onOpenAddOwner={() => undefined}
        onSelectArtifact={() => undefined}
      />,
    );

    const agents = screen.getByLabelText("Agents");
    const disclosure = within(agents).getByRole("button", {
      name: "Archived docs (3)",
    });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(disclosure).toHaveClass("sidebar-archived-workers");
    expect(
      disclosure.querySelector(".tree-row__content")?.children,
    ).toHaveLength(1);
    expect(within(agents).queryByText("Submitted documents")).toBeNull();
    expect(disclosure.lastElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(within(agents).getByText("Backend Owner")).toHaveClass(
      "typography-large",
    );

    await user.click(disclosure);
    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    const archivedWorker = within(agents).getByText("Closed Worker");
    expect(archivedWorker.closest(".tree-row--folder")).toHaveStyle({
      paddingInlineStart: "44px",
    });
    const documentName = within(agents).getByText("archive.md");
    expect(documentName).toBeVisible();
    expect(documentName).toHaveClass("typography-medium");
    expect(getComputedStyle(documentName).fontSize).toBe(
      getComputedStyle(
        documentName
          .closest(".tree-row__content")!
          .querySelector(".tree-row__meta")!,
      ).fontSize,
    );
    expect(getComputedStyle(documentName).color).toBe(
      "var(--typography-medium-text)",
    );
    expect(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--typography-medium-text",
      ),
    ).toBe("#000000");
    const date = new Date(archiveTime);
    const twoDigits = (value: number) => String(value).padStart(2, "0");
    const localTime = `${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())} ${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
    expect(
      documentName
        .closest(".tree-row__content")!
        .querySelector(".tree-row__meta")?.textContent,
    ).toBe(`999 B · ${localTime}`);
    expect(within(agents).getByText("notes.md")).toHaveClass(
      "typography-medium",
    );
    expect(within(agents).getByText("summary.md")).toHaveClass(
      "typography-medium",
    );
  });

  test("formats artifact sizes with binary units and rounded promotion", async () => {
    const user = userEvent.setup();
    const owner = makeAgent("owner", "owner-1", "Backend Owner", "Idle");
    const worker = makeAgent(
      "worker",
      "worker-1",
      "Worker One",
      "Idle",
      owner.id,
    );
    const artifacts: ArtifactDocumentMetadata[] = [
      ["small.bin", 999],
      ["boundary.bin", 1023],
      ["kilobyte.bin", 1536],
      ["promoted.bin", 1_048_575],
      ["gigabyte.bin", 1_073_741_824],
    ].map(([documentName, byteSize]) => ({
      ownerId: owner.id,
      workerId: worker.id,
      workerName: worker.name,
      documentName: String(documentName),
      sourceFileName: String(documentName),
      byteSize: Number(byteSize),
      submittedAt: "2026-12-15T10:00:00.000Z",
    }));

    render(
      <Sidebar
        project={projectWithAgents([owner, worker])}
        artifacts={artifacts}
        onToggleFolder={() => undefined}
        onSelectDocument={() => undefined}
        onSelectConversation={() => undefined}
        onOpenAddOwner={() => undefined}
        onSelectArtifact={() => undefined}
      />,
    );

    const agents = screen.getByLabelText("Agents");
    await user.click(
      within(agents).getByRole("button", { name: "Idle Worker (1)" }),
    );
    await user.click(
      within(agents).getByRole("button", {
        name: "Expand artifacts for Worker One",
      }),
    );

    for (const [documentName, expectedSize] of [
      ["small.bin", "999 B"],
      ["boundary.bin", "1 KB"],
      ["kilobyte.bin", "1.5 KB"],
      ["promoted.bin", "1 MB"],
      ["gigabyte.bin", "1 GB"],
    ]) {
      const label = within(agents).getByText(documentName);
      expect(
        label.closest(".tree-row__content")?.querySelector(".tree-row__meta"),
      ).toHaveTextContent(expectedSize);
    }
  });

  test("uses the formatted file size in resource labels and titles", async () => {
    const user = userEvent.setup();
    vi.spyOn(coordinator, "fetchProjectGitBranches").mockResolvedValue({
      branches: [],
      defaultBranch: null,
    });
    vi.spyOn(coordinator, "fetchProjectResourceListing").mockResolvedValue({
      path: "",
      entries: [
        {
          kind: "file",
          name: "resource.bin",
          path: "resource.bin",
          sizeBytes: 1536,
        },
      ],
    });

    render(
      <Sidebar
        project={{ ...projectWithAgents([]), origin: "live" }}
        onToggleFolder={() => undefined}
        onSelectDocument={() => undefined}
        onSelectConversation={() => undefined}
        onOpenAddOwner={() => undefined}
        onSelectArtifact={() => undefined}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Files" }));
    const resource = await screen.findByRole("button", {
      name: "resource.bin, 1.5 KB",
    });
    expect(resource).toHaveAttribute("title", "resource.bin · 1.5 KB");
    expect(resource).toHaveTextContent("1.5 KB");
  });
});

describe("Sidebar vertical space", () => {
  test("shares expanded sections equally and reduces collapsed sections to one row", async () => {
    installLayoutStyles();
    vi.spyOn(coordinator, "fetchProjectGitBranches").mockResolvedValue({
      branches: [],
      defaultBranch: null,
    });
    vi.spyOn(coordinator, "fetchProjectResourceListing").mockResolvedValue({
      path: "",
      entries: [],
    });

    const project = {
      ...projectWithAgents([]),
      origin: "live" as const,
    };
    const user = userEvent.setup();
    const renderSidebar = (viewportMode: "desktop" | "mobile") => (
      <div className="workspace" data-viewport-mode={viewportMode}>
        <Sidebar
          project={project}
          onToggleFolder={() => undefined}
          onSelectDocument={() => undefined}
          onSelectConversation={() => undefined}
          onOpenAddOwner={() => undefined}
          onSelectArtifact={() => undefined}
        />
      </div>
    );
    const { container, rerender } = render(renderSidebar("desktop"));
    const sidebar = within(container).getByLabelText("Project navigation");
    const [memorySection, agentsSection, settingsSection] =
      sidebar.querySelectorAll<HTMLElement>(".sidebar-section");
    const expectExpandedFlex = (section: HTMLElement) => {
      const style = getComputedStyle(section);
      expect(style.flexGrow).toBe("1");
      expect(style.flexShrink).toBe("1");
      expect(style.flexBasis).toBe("0px");
    };
    const expectCollapsedRow = (section: HTMLElement) => {
      const style = getComputedStyle(section);
      expect(style.flexGrow).toBe("0");
      expect(style.flexShrink).toBe("0");
      expect(style.flexBasis).toBe("auto");
    };

    expectExpandedFlex(memorySection);
    expectExpandedFlex(agentsSection);
    expectCollapsedRow(settingsSection);

    const resourceTabs = sidebar.querySelector<HTMLElement>(
      ".sidebar-resource-tabs",
    )!;
    const filesTab = within(resourceTabs).getByRole("tab", { name: "Files" });
    await user.click(filesTab);
    await user.click(
      within(sidebar).getByRole("button", { name: "Collapse Project Files" }),
    );
    expect(memorySection).toHaveAttribute("data-collapsed", "true");
    expectCollapsedRow(memorySection);
    expect(
      getComputedStyle(memorySection.querySelector(".section-body")!),
    ).toHaveProperty("display", "none");
    expect(resourceTabs).toHaveAttribute("hidden");
    expect(filesTab).toHaveAttribute("aria-selected", "true");
    await user.click(
      within(sidebar).getByRole("button", { name: "Expand Project Files" }),
    );
    expect(resourceTabs).not.toHaveAttribute("hidden");
    expect(filesTab).toHaveAttribute("aria-selected", "true");
    expectExpandedFlex(memorySection);

    const settingsDetails = within(sidebar)
      .getByText("Project settings")
      .closest("details") as HTMLDetailsElement;
    const settingsBody =
      within(settingsDetails).getByLabelText("Project settings");
    await user.click(within(settingsDetails).getByText("Project settings"));
    expect(settingsDetails).toHaveAttribute("open");
    expectExpandedFlex(settingsSection);
    expect(getComputedStyle(settingsDetails).display).toBe("flex");
    expect(getComputedStyle(settingsBody).flexGrow).toBe("1");
    expect(getComputedStyle(settingsBody).overflow).toBe("auto");

    rerender(renderSidebar("mobile"));
    expectExpandedFlex(memorySection);
    expectExpandedFlex(agentsSection);
    expectExpandedFlex(settingsSection);

    await user.click(
      within(sidebar).getByRole("button", { name: "Collapse Agents" }),
    );
    expectCollapsedRow(agentsSection);
    expect(
      getComputedStyle(agentsSection.querySelector(".section-body")!).display,
    ).toBe("none");

    await user.click(within(settingsDetails).getByText("Project settings"));
    expectCollapsedRow(settingsSection);
  });
});

describe("Sidebar layout sizing", () => {
  test("uses the 320px sidebar budget and keeps the mobile width rule", () => {
    installLayoutStyles();
    const workspace = document.createElement("div");
    workspace.className = "workspace";
    document.body.append(workspace);

    expect(
      getComputedStyle(workspace).getPropertyValue("--workspace-sidebar-width"),
    ).toBe("320px");

    const css = readFileSync("src/index.css", "utf8");
    expect(css).toContain(
      "--workspace-sidebar-width: max(231.578947px, 33.6842105263vw);",
    );
    const mobileRule = css.match(
      /\.workspace\[data-viewport-mode="mobile"\]\s*\{([^}]+)\}/,
    );
    expect(mobileRule?.[1]).toContain("--workspace-sidebar-width: 0px;");

    const appSource = readFileSync("src/App.tsx", "utf8");
    expect(appSource).toMatch(
      /viewportSize\.width - \(hasSidebar \? 320 : 0\) - 280/,
    );
    workspace.remove();
  });
});
