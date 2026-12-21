import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { isMobileViewport } from "./App";
import { ContentHeader } from "./components/ContentHeader";
import { Sidebar } from "./components/Sidebar";
import { PanelHost } from "./components/preview/PanelHost";
import type { Project } from "./domain";

describe("layout panel behavior", () => {
  function pointerEvent(
    type: string,
    fields: Record<string, number | string>,
  ): Event {
    const event = new Event(type, { bubbles: true });
    Object.entries(fields).forEach(([key, value]) => {
      Object.defineProperty(event, key, { value });
    });
    return event;
  }

  test.each([
    [390, 844, true],
    [844, 844, false],
    [1200, 800, false],
    [700, 320, false],
  ])("uses aspect ratio for %sx%s", (width, height, mobile) => {
    expect(isMobileViewport(width, height)).toBe(mobile);
  });

  test("uses one shared host with Escape close and a mobile drag handle", () => {
    const onClose = vi.fn();
    render(
      <PanelHost ariaLabel="Test panel" onClose={onClose}>
        <p>Read-only panel content</p>
      </PanelHost>,
    );

    const panel = screen.getByRole("dialog", { name: "Test panel" });
    expect(panel).toHaveClass("panel-host");
    expect(panel.querySelector(".panel-host__drag-handle")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("resizes desktop split and mobile drawer from the shared handle", () => {
    const onDesktopWidthChange = vi.fn();
    const onMobileHeightChange = vi.fn();
    const { rerender } = render(
      <PanelHost
        ariaLabel="Resizable panel"
        onClose={() => undefined}
        viewportMode="desktop"
        desktopWidth={420}
        onDesktopWidthChange={onDesktopWidthChange}
        mobileHeight={640}
        onMobileHeightChange={onMobileHeightChange}
      >
        <p>Panel</p>
      </PanelHost>,
    );

    const handle = screen.getByRole("separator", {
      name: "Resize panel width",
    });
    fireEvent(
      handle,
      pointerEvent("pointerdown", {
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        clientX: 500,
        clientY: 300,
      }),
    );
    fireEvent(
      window,
      pointerEvent("pointermove", {
        pointerId: 1,
        pointerType: "mouse",
        clientX: 380,
        clientY: 300,
      }),
    );
    fireEvent(window, pointerEvent("pointerup", { pointerId: 1 }));
    expect(onDesktopWidthChange).toHaveBeenLastCalledWith(540);

    rerender(
      <PanelHost
        ariaLabel="Resizable panel"
        onClose={() => undefined}
        viewportMode="mobile"
        desktopWidth={420}
        onDesktopWidthChange={onDesktopWidthChange}
        mobileHeight={640}
        onMobileHeightChange={onMobileHeightChange}
      >
        <p>Panel</p>
      </PanelHost>,
    );
    const mobileHandle = screen.getByRole("separator", {
      name: "Resize panel height",
    });
    fireEvent(
      mobileHandle,
      pointerEvent("pointerdown", {
        pointerId: 2,
        pointerType: "touch",
        clientX: 200,
        clientY: 200,
      }),
    );
    fireEvent(
      window,
      pointerEvent("pointermove", {
        pointerId: 2,
        pointerType: "touch",
        clientX: 200,
        clientY: 350,
      }),
    );
    fireEvent(window, pointerEvent("pointerup", { pointerId: 2 }));
    expect(onMobileHeightChange).toHaveBeenLastCalledWith(490);
  });

  test("does not render the preset context badge in ContentHeader", () => {
    render(
      <ContentHeader
        title="Frontend Owner"
        showBackButton={false}
        onBack={() => undefined}
        contextLabel="Frontend Owner preset"
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Frontend Owner" }),
    ).toBeTruthy();
    expect(screen.queryByText("Frontend Owner preset")).not.toBeInTheDocument();
  });

  test("renders directory, model, and effort in one meta element", () => {
    const { container } = render(
      <ContentHeader
        title="Frontend Owner"
        showBackButton={false}
        onBack={() => undefined}
        workingDirectory="@owner/ · GPT-5 · high"
      />,
    );
    const metadata = container.querySelectorAll<HTMLElement>(
      ".content-header__meta",
    );

    expect(metadata).toHaveLength(1);
    expect(metadata.item(0)).toHaveTextContent("@owner/ · GPT-5 · high");
  });

  test("collapses Project Memory and Agents from their section headers", async () => {
    const project = {
      id: "project-layout",
      name: "Layout project",
      repoPath: "/tmp/layout-project",
      origin: "fixture",
      badge: "Demo",
      selection: { kind: "empty" },
      memory: [],
      expandedFolderIds: [],
      conversations: [],
      agents: [],
      ownerRequests: [],
    } as Project;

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

    const user = userEvent.setup();
    expect(screen.getByLabelText("Project memory")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Collapse Project Memory" }),
    );
    expect(
      screen
        .getByRole("button", { name: "Expand Project Memory" })
        .closest(".sidebar-section"),
    ).toHaveAttribute("data-collapsed", "true");
    await user.click(
      screen.getByRole("button", { name: "Expand Project Memory" }),
    );
    expect(screen.getByLabelText("Project memory")).toBeInTheDocument();

    expect(screen.getByLabelText("Agents")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Collapse Agents" }));
    expect(
      screen
        .getByRole("button", { name: "Expand Agents" })
        .closest(".sidebar-section"),
    ).toHaveAttribute("data-collapsed", "true");
  });
});
