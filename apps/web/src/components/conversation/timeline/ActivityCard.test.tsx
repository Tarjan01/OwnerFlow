import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ActivityItem } from "../../../domain";
import { ActivityCard, CommandActivityDisclosure } from "./ActivityCard";

afterEach(() => vi.unstubAllGlobals());

function commandActivity(overrides: Partial<ActivityItem> = {}): ActivityItem {
  return {
    kind: "activity",
    id: "command-1",
    activityType: "command",
    title: "Ran command",
    body: "pnpm test",
    detail: "PASS src/App.test.tsx",
    source: "app-server",
    cwd: "/work/repos/live-repo",
    durationMs: 1200,
    exitCode: 0,
    status: "completed",
    ...overrides,
  };
}

function mcpActivity(
  detail?: string,
  overrides: Partial<ActivityItem> = {},
): ActivityItem {
  return {
    kind: "activity",
    id: "mcp-1",
    activityType: "mcpTool",
    title: "MCP tool",
    body: "worker_preset_list",
    detail,
    ...overrides,
  };
}

function mcpDetailValue(label: string): HTMLElement {
  const labelElement = screen.getByText(label, { exact: true });
  const valueElement = labelElement.parentElement?.querySelector("pre");
  if (!valueElement) {
    throw new Error(`Missing MCP detail value for ${label}`);
  }
  return valueElement;
}

function mcpExpandableControl(): HTMLElement {
  return screen.getByRole("button", {
    name: "MCP tool worker_preset_list",
  });
}

describe("ActivityCard expandable activities", () => {
  test("shows input and structured output once when text JSON mirrors it", async () => {
    const user = userEvent.setup();
    const request = { query: "preset", limit: 2 };
    const structuredContent = {
      presets: [{ id: "default", enabled: true }],
      total: 1,
    };
    const mirroredText = JSON.stringify({
      total: 1,
      presets: [{ enabled: true, id: "default" }],
    });
    render(
      <ActivityCard
        activity={mcpActivity(
          JSON.stringify({
            phase: "result",
            request,
            result: {
              content: [{ type: "text", text: mirroredText }],
              structuredContent,
            },
          }),
        )}
      />,
    );

    const control = mcpExpandableControl();
    expect(control).toHaveAttribute("aria-expanded", "false");
    await user.click(control);
    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.queryByRole("button", { name: "Show details" }),
    ).not.toBeInTheDocument();

    expect(mcpDetailValue("Input").textContent).toBe(
      JSON.stringify(request, null, 2),
    );
    expect(mcpDetailValue("Output").textContent).toBe(
      JSON.stringify(structuredContent, null, 2),
    );
    expect(screen.queryByText("MCP content")).not.toBeInTheDocument();
    expect(screen.queryByText(mirroredText)).not.toBeInTheDocument();
  });

  test("keeps distinct MCP text beside structured output", async () => {
    const user = userEvent.setup();
    const structuredContent = { updated: true };
    const contentText = "The preset list was refreshed.";
    render(
      <ActivityCard
        activity={mcpActivity(
          JSON.stringify({
            phase: "result",
            result: {
              content: [{ type: "text", text: contentText }],
              structuredContent,
            },
          }),
        )}
      />,
    );

    await user.click(mcpExpandableControl());

    expect(mcpDetailValue("Output").textContent).toBe(
      JSON.stringify(structuredContent, null, 2),
    );
    expect(mcpDetailValue("MCP content").textContent).toBe(contentText);
  });

  test("preserves recorded string inputs verbatim", async () => {
    const user = userEvent.setup();
    const request = 'query: "preset list"\n';
    render(
      <ActivityCard
        activity={mcpActivity(JSON.stringify({ phase: "request", request }))}
      />,
    );

    await user.click(mcpExpandableControl());

    expect(mcpDetailValue("Input").textContent).toBe(request);
  });

  test("keeps mixed MCP blocks accessible with structured output", async () => {
    const user = userEvent.setup();
    const content = [
      { type: "text", text: "Additional details" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ];
    render(
      <ActivityCard
        activity={mcpActivity(
          JSON.stringify({
            phase: "result",
            result: { content, structuredContent: { ok: true } },
          }),
        )}
      />,
    );

    await user.click(mcpExpandableControl());

    expect(mcpDetailValue("MCP content").textContent).toBe(
      JSON.stringify(content, null, 2),
    );
  });

  test("shows raw text for content-only output and preserves mixed blocks", async () => {
    const user = userEvent.setup();
    const contentOnly = render(
      <ActivityCard
        activity={mcpActivity(
          JSON.stringify({
            phase: "result",
            result: {
              content: [{ type: "text", text: "plain output\nline 2" }],
            },
          }),
        )}
      />,
    );

    await user.click(mcpExpandableControl());

    expect(mcpDetailValue("Output").textContent).toBe("plain output\nline 2");
    contentOnly.unmount();

    const blocks = [
      { type: "text", text: "text output" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ];
    render(
      <ActivityCard
        activity={mcpActivity(
          JSON.stringify({ phase: "result", result: { content: blocks } }),
        )}
      />,
    );
    await user.click(mcpExpandableControl());
    expect(mcpDetailValue("Output").textContent).toBe(
      JSON.stringify(blocks, null, 2),
    );
  });

  test("shows structured-only output, errors, and unrecognized historical detail", async () => {
    const user = userEvent.setup();
    const structuredContent = { result: "ready" };
    const { unmount } = render(
      <ActivityCard
        activity={mcpActivity(
          JSON.stringify({
            phase: "result",
            result: { structuredContent },
            error: "provider error text",
          }),
        )}
      />,
    );

    await user.click(mcpExpandableControl());
    expect(mcpDetailValue("Output").textContent).toBe(
      JSON.stringify(structuredContent, null, 2),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("provider error text");
    unmount();

    render(
      <ActivityCard
        activity={mcpActivity(
          '{"result":{"legacyToolResult":{"status":"ok"}}}',
        )}
      />,
    );
    await user.click(mcpExpandableControl());
    expect(
      screen.getByText('{"result":{"legacyToolResult":{"status":"ok"}}}'),
    ).toBeInTheDocument();
  });

  test("loads MCP input and output lazily only after expansion", async () => {
    const user = userEvent.setup();
    const detail = JSON.stringify({
      phase: "result",
      request: { path: "presets.json" },
      result: { structuredContent: { presets: [] } },
    });
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ detail }),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ActivityCard
        activity={mcpActivity(undefined, {
          detailUrl: "/api/activity-details?itemId=mcp-1",
        })}
      />,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(mcpExpandableControl());
    expect(
      await screen.findByText("Input", { exact: true }),
    ).toBeInTheDocument();
    expect(mcpDetailValue("Input").textContent).toBe(
      JSON.stringify({ path: "presets.json" }, null, 2),
    );
    expect(
      await screen.findByText("Output", { exact: true }),
    ).toBeInTheDocument();
    expect(mcpDetailValue("Output").textContent).toBe(
      JSON.stringify({ presets: [] }, null, 2),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("marks an isError result without rendering output twice", async () => {
    const user = userEvent.setup();
    const structuredContent = { errorCode: "conflict", message: "stale" };
    const mirroredText = JSON.stringify(structuredContent);
    const { container } = render(
      <ActivityCard
        activity={mcpActivity(
          JSON.stringify({
            phase: "result",
            result: {
              isError: true,
              content: [{ type: "text", text: mirroredText }],
              structuredContent,
            },
          }),
        )}
      />,
    );

    await user.click(mcpExpandableControl());

    expect(mcpDetailValue("Error output").textContent).toBe(
      JSON.stringify(structuredContent, null, 2),
    );
    expect(mcpDetailValue("Error output")).toHaveAttribute("role", "alert");
    expect(container.querySelectorAll(".timeline-card__detail")).toHaveLength(
      1,
    );
    expect(screen.queryByText("MCP content")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Error", { exact: true }),
    ).not.toBeInTheDocument();
  });

  test("keeps web-search details on the standard disclosure", async () => {
    const user = userEvent.setup();
    render(
      <ActivityCard
        activity={commandActivity({
          activityType: "webSearch",
          title: "Searched web",
          body: "OwnerFlow MCP dedup",
        })}
      />,
    );

    expect(
      screen.getByRole("article", { name: "Searched web" }),
    ).not.toHaveClass("timeline-card--expandable");
    await user.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByText("PASS src/App.test.tsx")).toBeInTheDocument();
  });

  test("shortens structured cwd and edited paths while retaining full accessible values", async () => {
    const user = userEvent.setup();
    const cwd = "/work/owner-a/subproject";
    const formatPath = (path: string) =>
      path.startsWith("/work/owner-a")
        ? "@/" + path.slice("/work/owner-a/".length)
        : path;
    const command = render(
      <ActivityCard
        activity={commandActivity({ cwd })}
        formatPath={formatPath}
      />,
    );
    const commandBubble = screen.getByRole("button", {
      name: "Ran pnpm test",
    });
    await user.click(commandBubble);
    expect(screen.getByText("@/subproject")).toBeInTheDocument();
    expect(screen.getByLabelText(cwd)).toBeInTheDocument();

    command.unmount();
    const filePath = "/work/owner-a/src/App.tsx";
    render(
      <ActivityCard
        activity={commandActivity({
          title: "Edited files",
          activityType: "fileChange",
          body: filePath,
          paths: [filePath],
        })}
        formatPath={formatPath}
      />,
    );
    const fileBubble = screen.getByRole("button", {
      name: `Edited files ${filePath}`,
    });
    expect(within(fileBubble).getByText("@/src/App.tsx")).toBeInTheDocument();
    expect(
      fileBubble.querySelector(".timeline-activity-bubble__preview"),
    ).toHaveAttribute("title", filePath);
    await user.click(fileBubble);
    const fileItem = screen.getByRole("listitem");
    expect(fileItem).toHaveAttribute("aria-label", filePath);
    expect(fileItem).toHaveAttribute("title", filePath);
  });

  test("loads finalized output only while expanded and keeps it during unrelated updates", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ detail: "完整输出\nline 2" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const activity = commandActivity({
      detail: undefined,
      detailUrl: "/api/activity-details?itemId=command-1",
    });
    const { rerender } = render(<ActivityCard activity={activity} />);
    expect(fetchMock).not.toHaveBeenCalled();
    const bubble = screen.getByRole("button", {
      name: "Ran pnpm test",
    });
    await user.click(bubble);
    expect(await screen.findByText("完整输出 line 2")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      activity.detailUrl,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    rerender(<ActivityCard activity={{ ...activity, durationMs: 1500 }} />);
    expect(screen.getByText("完整输出 line 2")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await user.click(bubble);
    expect(screen.queryByText("完整输出 line 2")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
  });

  test("keeps an open running card current when finalized output becomes lazy", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ detail: "Complete final output" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(
      <ActivityCard
        activity={commandActivity({
          status: "inProgress",
          detail: "Running output",
        })}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Running pnpm test, Running" }),
    );
    expect(screen.getByText("Running output")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    rerender(
      <ActivityCard
        activity={commandActivity({
          detail: undefined,
          detailUrl: "/api/activity-details?itemId=command-1",
        })}
      />,
    );
    expect(
      await screen.findByText("Complete final output"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Ran pnpm test" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  test("shows detail failures and retries without collapsing the card", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("Output unavailable"))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ detail: "Recovered output" }),
      });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ActivityCard
        activity={commandActivity({
          detail: undefined,
          detailUrl: "/api/activity-details?itemId=command-1",
        })}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Ran pnpm test" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Output unavailable",
    );
    await user.click(screen.getByRole("button", { name: "Retry details" }));
    expect(await screen.findByText("Recovered output")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Ran pnpm test" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  test("aborts a pending detail read when the card closes", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ActivityCard
        activity={commandActivity({
          detail: undefined,
          detailUrl: "/api/activity-details?itemId=command-1",
        })}
      />,
    );
    const bubble = screen.getByRole("button", {
      name: "Ran pnpm test",
    });
    await user.click(bubble);
    expect(screen.getByRole("status")).toHaveTextContent("Loading details");
    await user.click(bubble);
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("shows running and finished summaries with their status and chevron", () => {
    const { rerender, container } = render(
      <ActivityCard activity={commandActivity({ status: "inProgress" })} />,
    );

    let control = screen.getByRole("button", {
      name: "Running pnpm test, Running",
    });
    expect(
      screen.getByRole("article", { name: "Running command" }),
    ).toBeInTheDocument();
    expect(control).toHaveAttribute("aria-expanded", "false");
    expect(control.querySelector(".lucide-chevron-down")).not.toBeNull();
    expect(
      control.querySelector(".timeline-activity-bubble__title"),
    ).toHaveTextContent("Running");

    rerender(<ActivityCard activity={commandActivity()} />);
    control = screen.getByRole("button", { name: "Ran pnpm test" });
    expect(
      screen.getByRole("article", { name: "Ran command" }),
    ).toBeInTheDocument();
    expect(control).toHaveAttribute("aria-expanded", "false");
    expect(control.querySelector(".lucide-chevron-down")).not.toBeNull();
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  test("removes only the exact wrapper prefix and preserves all remaining bytes", async () => {
    const user = userEvent.setup();
    const wrapped = "/usr/bin/zsh -lc 'printf \"hello world\"'";
    const { container, rerender } = render(
      <ActivityCard activity={commandActivity({ body: wrapped })} />,
    );

    const wrappedControl = screen.getByRole("button", {
      name: "Ran 'printf \"hello world\"'",
    });
    expect(
      wrappedControl.querySelector(".timeline-activity-bubble__preview"),
    ).toBeInTheDocument();
    expect(
      wrappedControl.querySelector(".timeline-activity-bubble__preview")
        ?.textContent,
    ).toBe("'printf \"hello world\"'");
    await user.click(wrappedControl);
    expect(
      container.querySelector(".timeline-activity-bubble__full-command")
        ?.textContent,
    ).toBe("'printf \"hello world\"'");

    rerender(
      <ActivityCard
        activity={commandActivity({ body: "/bin/zsh -lc 'printf hello'" })}
      />,
    );
    expect(
      screen.getByRole("button", {
        name: "Ran /bin/zsh -lc 'printf hello'",
      }),
    ).toBeInTheDocument();

    rerender(
      <ActivityCard
        activity={commandActivity({ body: "/usr/bin/zsh -lc\tprintf hello" })}
      />,
    );
    expect(
      container.querySelector(".timeline-activity-bubble__preview")
        ?.textContent,
    ).toBe("/usr/bin/zsh -lc\tprintf hello");

    rerender(
      <ActivityCard activity={commandActivity({ body: "/usr/bin/zsh -lc" })} />,
    );
    expect(
      container.querySelector(".timeline-activity-bubble__preview")
        ?.textContent,
    ).toBe("/usr/bin/zsh -lc");
  });

  test("toggles the whole bubble immediately and closes delayed body clicks", () => {
    vi.useFakeTimers();
    const fullCommand =
      "pnpm test --run --reporter=verbose --coverage --project web --watch=false";
    try {
      const { container } = render(
        <ActivityCard activity={commandActivity({ body: fullCommand })} />,
      );
      const control = screen.getByRole("button", {
        name: "Ran " + fullCommand,
      });

      fireEvent.click(
        control.querySelector(
          ".timeline-activity-bubble__title",
        ) as HTMLElement,
        { detail: 1 },
      );
      expect(control).toHaveAttribute("aria-expanded", "true");
      expect(control).toHaveAttribute(
        "aria-describedby",
        control.getAttribute("aria-controls"),
      );
      expect(control.querySelector(".lucide-chevron-up")).not.toBeNull();
      expect(
        container.querySelector(".timeline-activity-bubble__full-command"),
      ).toHaveTextContent(fullCommand);
      expect(control).toHaveTextContent("PASS src/App.test.tsx");
      expect(control).toHaveTextContent("/work/repos/live-repo");
      expect(control).toHaveTextContent("1.2s");
      expect(control).toHaveTextContent("0");
      expect(control).toHaveTextContent("app-server");

      fireEvent.click(screen.getByText("PASS src/App.test.tsx"), { detail: 1 });
      expect(control).toHaveAttribute("aria-expanded", "true");
      act(() => vi.advanceTimersByTime(499));
      expect(control).toHaveAttribute("aria-expanded", "true");
      act(() => vi.advanceTimersByTime(1));
      expect(control).toHaveAttribute("aria-expanded", "false");
      expect(control).not.toHaveAttribute("aria-describedby");

      fireEvent.keyDown(control, { key: "Enter" });
      expect(control).toHaveAttribute("aria-expanded", "true");
      fireEvent.click(screen.getByText("PASS src/App.test.tsx"), { detail: 1 });
      fireEvent.keyDown(control, { key: " " });
      expect(control).toHaveAttribute("aria-expanded", "false");

      fireEvent.keyDown(control, { key: "Enter" });
      fireEvent.click(screen.getByText("PASS src/App.test.tsx"), { detail: 0 });
      expect(control).toHaveAttribute("aria-expanded", "false");
    } finally {
      vi.useRealTimers();
    }
  });

  test("keeps a mouse drag selection mounted beyond the original click timer", () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <ActivityCard activity={commandActivity()} />,
      );
      const control = screen.getByRole("button", {
        name: "Ran pnpm test",
      });
      fireEvent.click(
        control.querySelector(
          ".timeline-activity-bubble__title",
        ) as HTMLElement,
        { detail: 1 },
      );
      const output = screen.getByText("PASS src/App.test.tsx");
      fireEvent.click(output, { detail: 1 });
      act(() => vi.advanceTimersByTime(100));
      fireEvent.pointerDown(output, {
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
      });

      const selectedText = output.firstChild;
      const selection = {
        isCollapsed: false,
        anchorNode: selectedText,
        focusNode: selectedText,
        rangeCount: 0,
      } as Selection;
      const getSelection = vi
        .spyOn(window, "getSelection")
        .mockReturnValue(selection);
      fireEvent.pointerMove(output, {
        pointerId: 1,
        pointerType: "mouse",
        buttons: 1,
      });
      act(() => vi.advanceTimersByTime(700));

      expect(control).toHaveAttribute("aria-expanded", "true");
      expect(output.isConnected).toBe(true);
      expect(window.getSelection()?.isCollapsed).toBe(false);

      fireEvent.pointerUp(output, {
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
      });
      fireEvent.click(output, { detail: 1 });
      act(() => vi.advanceTimersByTime(700));
      expect(control).toHaveAttribute("aria-expanded", "true");
      expect(container.contains(output)).toBe(true);
      getSelection.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not restore a pending collapse after touch pointercancel", () => {
    vi.useFakeTimers();
    try {
      render(<ActivityCard activity={commandActivity()} />);
      const control = screen.getByRole("button", {
        name: "Ran pnpm test",
      });
      fireEvent.click(
        control.querySelector(
          ".timeline-activity-bubble__title",
        ) as HTMLElement,
        { detail: 1 },
      );
      const output = screen.getByText("PASS src/App.test.tsx");
      fireEvent.click(output, { detail: 1 });
      act(() => vi.advanceTimersByTime(100));
      fireEvent.pointerDown(output, {
        pointerId: 2,
        pointerType: "touch",
        button: 0,
      });
      act(() => vi.advanceTimersByTime(700));
      expect(control).toHaveAttribute("aria-expanded", "true");
      expect(output.isConnected).toBe(true);

      fireEvent.pointerCancel(output, {
        pointerId: 2,
        pointerType: "touch",
      });
      act(() => vi.advanceTimersByTime(700));
      expect(control).toHaveAttribute("aria-expanded", "true");

      fireEvent.pointerDown(output, {
        pointerId: 3,
        pointerType: "touch",
        button: 0,
      });
      fireEvent.pointerUp(output, {
        pointerId: 3,
        pointerType: "touch",
        button: 0,
      });
      fireEvent.click(output, { detail: 1 });
      act(() => vi.advanceTimersByTime(499));
      expect(control).toHaveAttribute("aria-expanded", "true");
      act(() => vi.advanceTimersByTime(1));
      expect(control).toHaveAttribute("aria-expanded", "false");
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not handle Space or Enter bubbled from the focused output", () => {
    render(<ActivityCard activity={commandActivity()} />);
    const control = screen.getByRole("button", {
      name: "Ran pnpm test",
    });
    fireEvent.click(
      control.querySelector(".timeline-activity-bubble__title") as HTMLElement,
      { detail: 1 },
    );
    const output = screen.getByText("PASS src/App.test.tsx");
    output.tabIndex = 0;
    output.focus();
    expect(document.activeElement).toBe(output);

    fireEvent.keyDown(output, { key: " " });
    fireEvent.keyDown(output, { key: "Enter" });
    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).toBe(output);

    fireEvent.keyDown(control, { key: " " });
    expect(control).toHaveAttribute("aria-expanded", "false");
  });

  test("cancels a pending body collapse when focus enters output", () => {
    vi.useFakeTimers();
    try {
      render(<ActivityCard activity={commandActivity()} />);
      const control = screen.getByRole("button", {
        name: "Ran pnpm test",
      });
      fireEvent.click(
        control.querySelector(
          ".timeline-activity-bubble__title",
        ) as HTMLElement,
        { detail: 1 },
      );
      const output = screen.getByText("PASS src/App.test.tsx");
      output.tabIndex = 0;

      fireEvent.click(output, { detail: 1 });
      act(() => vi.advanceTimersByTime(100));
      fireEvent.keyDown(control, { key: "Tab" });
      output.focus();
      expect(document.activeElement).toBe(output);

      act(() => vi.advanceTimersByTime(700));
      expect(control).toHaveAttribute("aria-expanded", "true");
      expect(output.isConnected).toBe(true);
      expect(document.activeElement).toBe(output);
    } finally {
      vi.useRealTimers();
    }
  });

  test("keeps output focused if it is active when the collapse timer expires", () => {
    vi.useFakeTimers();
    try {
      render(<ActivityCard activity={commandActivity()} />);
      const control = screen.getByRole("button", {
        name: "Ran pnpm test",
      });
      fireEvent.click(
        control.querySelector(
          ".timeline-activity-bubble__title",
        ) as HTMLElement,
        { detail: 1 },
      );
      const output = screen.getByText("PASS src/App.test.tsx");
      output.tabIndex = 0;
      output.focus();

      fireEvent.click(output, { detail: 1 });
      act(() => vi.advanceTimersByTime(500));

      expect(control).toHaveAttribute("aria-expanded", "true");
      expect(output.isConnected).toBe(true);
      expect(document.activeElement).toBe(output);
    } finally {
      vi.useRealTimers();
    }
  });

  test("clears a pending body toggle when the activity changes", () => {
    vi.useFakeTimers();
    try {
      const { container, rerender } = render(
        <ActivityCard activity={commandActivity()} />,
      );
      let control = screen.getByRole("button", {
        name: "Ran pnpm test",
      });
      fireEvent.click(
        control.querySelector(
          ".timeline-activity-bubble__title",
        ) as HTMLElement,
        { detail: 1 },
      );
      fireEvent.click(screen.getByText("PASS src/App.test.tsx"), { detail: 1 });

      rerender(
        <ActivityCard
          activity={commandActivity({ id: "command-2", body: "pnpm check" })}
        />,
      );
      control = screen.getByRole("button", {
        name: "Ran pnpm check",
      });
      expect(control).toHaveAttribute("aria-expanded", "false");
      act(() => vi.advanceTimersByTime(500));
      expect(control).toHaveAttribute("aria-expanded", "false");
      expect(
        container.querySelectorAll(".timeline-activity-bubble"),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("keeps expanded text mounted through an initiating double click", async () => {
    const user = userEvent.setup();
    const { container } = render(<ActivityCard activity={commandActivity()} />);
    const control = screen.getByRole("button", {
      name: "Ran pnpm test",
    });

    await user.click(
      control.querySelector(".timeline-activity-bubble__title") as HTMLElement,
    );
    const fullCommand = container.querySelector(
      ".timeline-activity-bubble__full-command",
    ) as HTMLElement;
    const output = screen.getByText("PASS src/App.test.tsx");

    await user.dblClick(fullCommand);
    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(fullCommand.isConnected).toBe(true);

    await user.dblClick(output);
    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(output.isConnected).toBe(true);
  });

  test.each(["command", "output"] as const)(
    "preserves a %s selection dragged across the summary boundary",
    (selectedArea) => {
      vi.useFakeTimers();
      try {
        const { container } = render(
          <ActivityCard activity={commandActivity()} />,
        );
        const control = screen.getByRole("button", {
          name: "Ran pnpm test",
        });
        fireEvent.click(
          control.querySelector(
            ".timeline-activity-bubble__title",
          ) as HTMLElement,
          { detail: 1 },
        );

        const selectedElement = container.querySelector(
          selectedArea === "command"
            ? ".timeline-activity-bubble__full-command"
            : ".timeline-card__detail",
        ) as HTMLElement;
        const summaryText = control.querySelector(
          ".timeline-activity-bubble__title",
        )?.firstChild;
        const selection = {
          isCollapsed: false,
          anchorNode: selectedElement.firstChild,
          focusNode: summaryText,
          rangeCount: 0,
        } as Selection;
        const collapsedSelection = {
          isCollapsed: true,
          anchorNode: null,
          focusNode: null,
          rangeCount: 0,
        } as Selection;
        const getSelection = vi
          .spyOn(window, "getSelection")
          .mockReturnValue(selection);

        fireEvent.click(control, { detail: 1 });
        expect(control).toHaveAttribute("aria-expanded", "true");
        expect(selectedElement.isConnected).toBe(true);
        expect(window.getSelection()?.isCollapsed).toBe(false);

        fireEvent.click(control, { detail: 0 });
        expect(control).toHaveAttribute("aria-expanded", "false");

        getSelection.mockReturnValue(collapsedSelection);
        fireEvent.click(
          control.querySelector(
            ".timeline-activity-bubble__title",
          ) as HTMLElement,
          { detail: 1 },
        );
        expect(control).toHaveAttribute("aria-expanded", "true");
        fireEvent.click(screen.getByText("PASS src/App.test.tsx"), {
          detail: 1,
        });
        act(() => vi.advanceTimersByTime(499));
        expect(control).toHaveAttribute("aria-expanded", "true");
        act(() => vi.advanceTimersByTime(1));
        expect(control).toHaveAttribute("aria-expanded", "false");
        getSelection.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test("keeps a selection that appears before the pending collapse expires", () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <ActivityCard activity={commandActivity()} />,
      );
      const control = screen.getByRole("button", {
        name: "Ran pnpm test",
      });
      fireEvent.click(
        control.querySelector(
          ".timeline-activity-bubble__title",
        ) as HTMLElement,
        { detail: 1 },
      );
      const output = screen.getByText("PASS src/App.test.tsx");
      fireEvent.click(output, { detail: 1 });
      act(() => vi.advanceTimersByTime(100));

      const selectedText = output.firstChild;
      const selection = {
        isCollapsed: false,
        anchorNode: selectedText,
        focusNode: selectedText,
        rangeCount: 0,
      } as Selection;
      const getSelection = vi
        .spyOn(window, "getSelection")
        .mockReturnValue(selection);
      act(() => vi.advanceTimersByTime(500));

      expect(control).toHaveAttribute("aria-expanded", "true");
      expect(container.contains(output)).toBe(true);
      getSelection.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not collapse when a text selection is clicked", async () => {
    const user = userEvent.setup();
    const { container } = render(<ActivityCard activity={commandActivity()} />);
    const control = screen.getByRole("button", {
      name: "Ran pnpm test",
    });

    await user.click(control);
    const output = screen.getByText("PASS src/App.test.tsx");
    const selectedText = output.firstChild;
    const selection = {
      isCollapsed: false,
      anchorNode: selectedText,
      focusNode: selectedText,
    } as Selection;
    const getSelection = vi
      .spyOn(window, "getSelection")
      .mockReturnValue(selection);
    fireEvent.click(output, { detail: 1 });
    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelectorAll("button")).toHaveLength(0);
    getSelection.mockRestore();
  });

  test("opens file changes from the summary and shows the paths and diff", async () => {
    const user = userEvent.setup();
    render(
      <ActivityCard
        activity={commandActivity({
          id: "file-change-1",
          title: "Edited files",
          activityType: "fileChange",
          body: "2 files changed",
          paths: ["src/App.tsx", "src/index.css"],
          detail: "@@ patch @@",
        })}
      />,
    );

    const control = screen.getByRole("button", {
      name: "Edited files src/App.tsx, src/index.css",
    });
    expect(control).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("@@ patch @@")).not.toBeInTheDocument();

    await user.click(within(control).getByText("Edited files"));
    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("@@ patch @@")).toBeInTheDocument();
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["src/App.tsx", "src/index.css"]);

    control.focus();
    await user.keyboard("{Enter}");
    expect(control).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("@@ patch @@")).not.toBeInTheDocument();
  });

  test("shows file-type icons and highlights added and deleted diff lines", async () => {
    const user = userEvent.setup();
    const detail =
      "diff --git a/src/App.tsx b/src/App.tsx\n--- a/src/App.tsx\n+++ b/src/App.tsx\n@@ -1 +1 @@\n-old source\n+new source";
    const { container } = render(
      <ActivityCard
        activity={commandActivity({
          id: "file-change-icons",
          title: "Edited files",
          activityType: "fileChange",
          body: "src/App.tsx, scripts/task.py, docs/README.md",
          paths: ["src/App.tsx", "scripts/task.py", "docs/README.md"],
          detail,
        })}
      />,
    );

    const control = screen.getByRole("button", {
      name: "Edited files src/App.tsx, scripts/task.py, docs/README.md",
    });
    const compactPaths = control.querySelectorAll(
      ".timeline-activity-bubble__file-paths .timeline-file-path",
    );
    expect(compactPaths).toHaveLength(3);
    expect(compactPaths[0]?.querySelector("svg")).toHaveClass(
      "lucide-file-code-2",
    );
    expect(compactPaths[1]?.querySelector("svg")).toHaveClass(
      "lucide-file-code-2",
    );
    expect(compactPaths[2]?.querySelector("svg")).toHaveClass(
      "lucide-file-text",
    );

    await user.click(control);
    const expandedPaths = screen.getAllByRole("listitem");
    expect(expandedPaths).toHaveLength(3);
    expect(expandedPaths[0]?.querySelector("svg")).toHaveClass(
      "lucide-file-code-2",
    );
    expect(expandedPaths[1]?.querySelector("svg")).toHaveClass(
      "lucide-file-code-2",
    );
    expect(expandedPaths[2]?.querySelector("svg")).toHaveClass(
      "lucide-file-text",
    );

    const renderedDiff = container.querySelector(
      ".timeline-card__detail--diff",
    );
    expect(renderedDiff).toHaveAttribute("aria-label", detail);
    expect(
      renderedDiff?.querySelector(".timeline-card__diff-line--deletion"),
    ).toHaveTextContent("-old source");
    expect(
      renderedDiff?.querySelector(".timeline-card__diff-line--addition"),
    ).toHaveTextContent("+new source");
    expect(
      renderedDiff?.querySelectorAll(
        ".timeline-card__diff-line--deletion, .timeline-card__diff-line--addition",
      ),
    ).toHaveLength(2);
  });
});

describe("CommandActivityDisclosure", () => {
  test("opens command details with keyboard input", async () => {
    const user = userEvent.setup();
    render(
      <CommandActivityDisclosure
        activity={commandActivity({
          body: "pnpm test",
          detail: "PASS src/App.test.tsx",
          cwd: "/work/project",
          exitCode: 0,
        })}
      />,
    );

    const control = screen.getByRole("button", { name: "pnpm test" });
    expect(control).toHaveAttribute("aria-expanded", "false");
    control.focus();
    await user.keyboard("{Enter}");

    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(
      document.querySelector(".timeline-activity-bubble__full-command"),
    ).toHaveTextContent("pnpm test");
    expect(screen.getByText("PASS src/App.test.tsx")).toBeInTheDocument();
    expect(screen.getByText("/work/project")).toBeInTheDocument();
    expect(
      screen.getByText("0", { selector: ".timeline-card__meta-value" }),
    ).toBeInTheDocument();
  });
});

describe("ActivityCard warning and error content", () => {
  test.each([
    {
      activityType: "warning" as const,
      title: "App Server retrying",
      body: "The transport is reconnecting",
      detail: "Will retry connection",
    },
    {
      activityType: "error" as const,
      title: "App Server failure",
      body: "The transport could not reconnect",
    },
  ])(
    "shows the $activityType body once",
    ({ activityType, title, body, detail }) => {
      render(
        <ActivityCard
          activity={{
            kind: "activity",
            id: "transport-" + activityType,
            activityType,
            title,
            body,
            ...(detail ? { detail } : {}),
          }}
        />,
      );

      expect(screen.getAllByText(body, { exact: true })).toHaveLength(1);
      expect(
        screen
          .getByRole("article", { name: title })
          .querySelector(".timeline-card__summary"),
      ).toBeNull();
      if (detail) {
        expect(screen.getByText(detail)).toBeInTheDocument();
      }
    },
  );
});
