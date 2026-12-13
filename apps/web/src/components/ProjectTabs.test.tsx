import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { Project, TemporarySession } from "../domain";
import { ProjectTabs } from "./ProjectTabs";

function project(id: string, name = id): Project {
  return {
    id,
    name,
    repoPath: "/repo/" + id,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    ownerRequests: [],
  };
}

function temporarySession(id: string, title = id): TemporarySession {
  return { id, title, open: true } as TemporarySession;
}

function props(
  overrides: Partial<React.ComponentProps<typeof ProjectTabs>> = {},
) {
  return {
    projects: [
      project("project-a", "Project A"),
      project("project-b", "Project B"),
    ],
    temporarySessions: [temporarySession("session-a", "Scratch A")],
    activeTabId: "project-a",
    diffReviewOpen: true,
    onSelectDiffReview: vi.fn(),
    onCloseDiffReview: vi.fn(),
    onSelectProject: vi.fn(),
    onCloseProject: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenRepository: vi.fn(),
    onSelectTemporarySession: vi.fn(),
    onCloseTemporarySession: vi.fn(),
    ...overrides,
  };
}

function getTabList() {
  return screen.getByRole("tablist", { name: "Workspace" });
}

function getOrderedKeys(tabList: HTMLElement) {
  return Array.from(tabList.children).map(
    (element) => (element as HTMLElement).dataset.workspaceTabKey,
  );
}

function firePointerEvent(
  target: Element,
  type: "pointerdown" | "pointermove" | "pointerup",
  init: MouseEventInit & {
    pointerId?: number;
    pointerType?: string;
    timeStamp?: number;
  },
) {
  const { pointerId = 0, pointerType = "mouse", timeStamp = 0 } = init;
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  Object.defineProperty(event, "timeStamp", { value: timeStamp });
  fireEvent(target, event);
}

afterEach(() => {
  vi.restoreAllMocks();
});

test("pointer drag reorders temporary, Diff Review, and System Settings tabs", () => {
  const userProps = props();
  render(<ProjectTabs {...userProps} />);
  const tabList = getTabList();
  expect(within(tabList).getByRole("tab", { name: "Project A" })).toBeVisible();
  expect(within(tabList).getByRole("tab", { name: /Scratch A/ })).toBeVisible();
  expect(
    within(tabList).getByRole("tab", { name: "Diff Review" }),
  ).toBeVisible();
  expect(
    within(tabList).getByRole("tab", { name: "System Settings" }),
  ).toBeVisible();
  const settingsShell = tabList.querySelector<HTMLElement>(
    '[data-workspace-tab-key="system-settings"]',
  );
  if (!settingsShell) throw new Error("System Settings tab is missing");

  const elementFromPoint = vi.fn(() => settingsShell);
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: elementFromPoint,
  });
  vi.spyOn(settingsShell, "getBoundingClientRect").mockReturnValue({
    x: 100,
    y: 0,
    left: 100,
    right: 200,
    top: 0,
    bottom: 46,
    width: 100,
    height: 46,
    toJSON: () => ({}),
  });

  const dragContent = within(
    tabList.querySelector<HTMLElement>(
      '[data-workspace-tab-key="temporary:session-a"]',
    )!,
  ).getByText("Scratch A");
  firePointerEvent(dragContent, "pointerdown", {
    button: 0,
    clientX: 10,
    clientY: 20,
    pointerId: 7,
    pointerType: "mouse",
    timeStamp: 100,
  });
  expect(userProps.onSelectTemporarySession).toHaveBeenCalledOnce();
  firePointerEvent(dragContent, "pointermove", {
    clientX: 20,
    clientY: 20,
    pointerId: 7,
    pointerType: "mouse",
    timeStamp: 110,
  });
  expect(settingsShell).toHaveAttribute("data-drop-position", "before");
  firePointerEvent(dragContent, "pointerup", {
    clientX: 20,
    clientY: 20,
    pointerId: 7,
    pointerType: "mouse",
    timeStamp: 120,
  });

  expect(getOrderedKeys(tabList)).toEqual([
    "project:project-a",
    "project:project-b",
    "diff-review",
    "temporary:session-a",
    "system-settings",
  ]);
  expect(elementFromPoint).toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent(
    "Scratch A moved to position 4 of 5.",
  );
});

test("quick horizontal touch swipe scrolls tabs without reordering", () => {
  const userProps = props();
  render(<ProjectTabs {...userProps} />);
  const tabList = getTabList();
  const sourceShell = tabList.querySelector<HTMLElement>(
    '[data-workspace-tab-key="temporary:session-a"]',
  );
  if (!sourceShell) throw new Error("Temporary tab is missing");
  const dragContent = within(sourceShell).getByText("Scratch A");
  tabList.scrollLeft = 100;

  firePointerEvent(dragContent, "pointerdown", {
    button: 0,
    clientX: 100,
    clientY: 20,
    pointerId: 8,
    pointerType: "touch",
    timeStamp: 100,
  });
  expect(userProps.onSelectTemporarySession).toHaveBeenCalledOnce();
  firePointerEvent(dragContent, "pointermove", {
    clientX: 70,
    clientY: 20,
    pointerId: 8,
    pointerType: "touch",
    timeStamp: 150,
  });
  expect(tabList.scrollLeft).toBe(130);
  expect(sourceShell).not.toHaveAttribute("data-dragging", "true");
  firePointerEvent(dragContent, "pointerup", {
    clientX: 70,
    clientY: 20,
    pointerId: 8,
    pointerType: "touch",
    timeStamp: 160,
  });

  expect(getOrderedKeys(tabList)).toEqual([
    "project:project-a",
    "project:project-b",
    "temporary:session-a",
    "diff-review",
    "system-settings",
  ]);
});

test("held touch drag reorders a tab from its surface", () => {
  const userProps = props();
  render(<ProjectTabs {...userProps} />);
  const tabList = getTabList();
  const sourceShell = tabList.querySelector<HTMLElement>(
    '[data-workspace-tab-key="temporary:session-a"]',
  );
  const settingsShell = tabList.querySelector<HTMLElement>(
    '[data-workspace-tab-key="system-settings"]',
  );
  if (!sourceShell || !settingsShell) throw new Error("Workspace tab missing");

  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: vi.fn(() => settingsShell),
  });
  vi.spyOn(settingsShell, "getBoundingClientRect").mockReturnValue({
    x: 100,
    y: 0,
    left: 100,
    right: 200,
    top: 0,
    bottom: 46,
    width: 100,
    height: 46,
    toJSON: () => ({}),
  });

  const dragContent = within(sourceShell).getByText("Scratch A");
  firePointerEvent(dragContent, "pointerdown", {
    button: 0,
    clientX: 10,
    clientY: 20,
    pointerId: 9,
    pointerType: "touch",
    timeStamp: 200,
  });
  expect(userProps.onSelectTemporarySession).toHaveBeenCalledOnce();
  firePointerEvent(dragContent, "pointermove", {
    clientX: 20,
    clientY: 20,
    pointerId: 9,
    pointerType: "touch",
    timeStamp: 550,
  });
  expect(sourceShell).toHaveAttribute("data-dragging", "true");
  firePointerEvent(dragContent, "pointerup", {
    clientX: 20,
    clientY: 20,
    pointerId: 9,
    pointerType: "touch",
    timeStamp: 560,
  });

  expect(getOrderedKeys(tabList)).toEqual([
    "project:project-a",
    "project:project-b",
    "diff-review",
    "temporary:session-a",
    "system-settings",
  ]);
});

test("keyboard reorders any tab and selection and close callbacks remain intact", async () => {
  const user = userEvent.setup();
  const userProps = props();
  render(<ProjectTabs {...userProps} />);
  const tabList = getTabList();
  const settingsTab = within(tabList).getByRole("tab", {
    name: "System Settings",
  });

  expect(settingsTab).toHaveAttribute(
    "aria-keyshortcuts",
    "Alt+ArrowLeft Alt+ArrowRight",
  );
  expect(settingsTab).toHaveAttribute("aria-describedby");
  await user.click(settingsTab);
  expect(userProps.onOpenSettings).toHaveBeenCalledOnce();
  await user.keyboard("{Enter}");
  expect(userProps.onOpenSettings).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(settingsTab, { altKey: true, key: "ArrowLeft" });
  expect(getOrderedKeys(tabList)).toEqual([
    "project:project-a",
    "project:project-b",
    "temporary:session-a",
    "system-settings",
    "diff-review",
  ]);

  await user.click(within(tabList).getByRole("tab", { name: "Project B" }));
  await user.click(
    within(tabList).getByRole("button", { name: "Close Project B" }),
  );
  await user.click(within(tabList).getByRole("tab", { name: /Scratch A/ }));
  await user.click(
    within(tabList).getByRole("button", { name: "Close Scratch A" }),
  );
  await user.click(within(tabList).getByRole("tab", { name: "Diff Review" }));
  await user.click(
    within(tabList).getByRole("button", { name: "Close Diff Review" }),
  );

  expect(userProps.onSelectProject).toHaveBeenCalledWith("project-b");
  expect(userProps.onCloseProject).toHaveBeenCalledWith("project-b");
  expect(userProps.onSelectTemporarySession).toHaveBeenCalledWith("session-a");
  expect(userProps.onCloseTemporarySession).toHaveBeenCalledWith("session-a");
  expect(userProps.onSelectDiffReview).toHaveBeenCalledOnce();
  expect(userProps.onCloseDiffReview).toHaveBeenCalledOnce();
});

test("removes closed tabs and appends newly opened tabs at the end", () => {
  const { rerender } = render(<ProjectTabs {...props()} />);
  const tabList = getTabList();
  const projectB = within(tabList).getByRole("tab", { name: "Project B" });
  fireEvent.keyDown(projectB, { altKey: true, key: "ArrowLeft" });
  expect(getOrderedKeys(tabList)[0]).toBe("project:project-b");

  rerender(
    <ProjectTabs
      {...props({
        projects: [
          project("project-b", "Project B"),
          project("project-c", "Project C"),
        ],
        temporarySessions: [temporarySession("session-b", "Scratch B")],
        diffReviewOpen: false,
      })}
    />,
  );

  expect(getOrderedKeys(tabList)).toEqual([
    "project:project-b",
    "system-settings",
    "project:project-c",
    "temporary:session-b",
  ]);
});
