import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { ActivityItem, Message } from "../../../domain";
import type {
  CommandApprovalAction,
  FileChangeApprovalAction,
} from "../actions/types";
import { TimelineList } from "./TimelineList";

function messages(count: number, offset = 0): Message[] {
  return Array.from({ length: count }, (_, index) => ({
    id: "message-" + (offset + index),
    authorKind: "owner",
    authorLabel: "Owner",
    body: "Timeline message " + (offset + index),
    kind: "message",
    createdAt: "2026-11-09T00:00:00.000Z",
    deliveryStatus: "sent",
  }));
}

function commandApproval(): CommandApprovalAction {
  return {
    kind: "action",
    id: "command-approval",
    actionKind: "item/commandExecution/requestApproval",
    title: "Command execution approval",
    status: "pending",
    threadId: "thread",
    turnId: "turn",
    itemId: "command-item",
    startedAtMs: 1,
    command: "pnpm test",
    cwd: "/workspace/project",
    reason: "The command matches a restricted operation",
    availableDecisions: ["accept", "decline"],
  };
}

function fileChangeApproval(
  status: FileChangeApprovalAction["status"] = "pending",
): FileChangeApprovalAction {
  return {
    kind: "action",
    id: "file-change-approval",
    actionKind: "item/fileChange/requestApproval",
    title: "File change approval",
    status,
    threadId: "thread",
    turnId: "turn",
    itemId: "file-change-item",
    startedAtMs: 2,
    reason: "The edit changes a protected file",
  };
}

function commandActivity(
  id: string,
  body: string,
  overrides: Partial<ActivityItem> = {},
): ActivityItem {
  return {
    kind: "activity",
    id,
    activityType: "command",
    title: "Ran command",
    body,
    detail: "Command output for " + id,
    cwd: "/workspace/project",
    exitCode: 0,
    status: "completed",
    ...overrides,
  };
}

describe("TimelineList pagination", () => {
  test("does not show an async choice when there is no active turn identity", () => {
    const message: Message = {
      ...messages(1)[0]!,
      turnId: undefined,
      asyncQuestions: [
        {
          id: "orphan-question",
          title: "Question from an old turn",
          options: ["A"],
        },
      ],
    };

    render(
      <TimelineList
        items={[message]}
        onRespondAction={async () => {}}
        onSubmitAsyncChoice={async () => {}}
      />,
    );

    expect(
      screen.queryByRole("article", { name: "Question from an old turn" }),
    ).not.toBeInTheDocument();
  });

  test("adds an older page when live history crosses the loaded page boundary", () => {
    const initialItems = messages(256);
    const requestPage = vi.fn();
    const page = {
      revision: 1,
      page: 0,
      pageCount: 1,
      items: initialItems,
    };
    const serverPage = {
      page,
      pageIndex: 0,
      itemIds: initialItems.map((item) => item.id),
      loading: false,
    };
    const { rerender } = render(
      <TimelineList
        items={initialItems}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={serverPage}
        onRequestServerPage={requestPage}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Older messages" }),
    ).not.toBeInTheDocument();
    const nextMessage = messages(1, 256)[0]!;
    rerender(
      <TimelineList
        items={[...initialItems, nextMessage]}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={serverPage}
        onRequestServerPage={requestPage}
      />,
    );

    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Older messages" }),
    ).toBeEnabled();
    expect(requestPage).not.toHaveBeenCalled();
    expect(screen.queryByText("Timeline message 0")).not.toBeInTheDocument();
    expect(screen.getByText("Timeline message 256")).toBeInTheDocument();
  }, 10_000);

  test("preserves relative scroll progress when new history arrives away from the bottom", () => {
    const initialItems = messages(1);
    const serverPage = {
      page: {
        revision: 1,
        page: 0,
        pageCount: 1,
        items: initialItems,
      },
      pageIndex: 0,
      itemIds: initialItems.map((item) => item.id),
      loading: false,
    };
    const { rerender } = render(
      <TimelineList
        items={initialItems}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={serverPage}
      />,
    );

    const timeline = screen.getByLabelText("Conversation timeline");
    Object.defineProperties(timeline, {
      scrollHeight: { configurable: true, writable: true, value: 1000 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: { configurable: true, writable: true, value: 300 },
    });
    fireEvent.scroll(timeline);

    Object.defineProperty(timeline, "scrollHeight", {
      configurable: true,
      writable: true,
      value: 1400,
    });
    rerender(
      <TimelineList
        items={[...initialItems, ...messages(1, 1)]}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={serverPage}
      />,
    );

    expect(timeline.scrollTop).toBe(500);
  });

  test("allows server pages beyond the second page", async () => {
    const user = userEvent.setup();
    const firstPageItems = messages(1, 512);
    const requestPage = vi.fn();
    const { rerender } = render(
      <TimelineList
        items={firstPageItems}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={{
          page: {
            revision: 1,
            page: 0,
            pageCount: 3,
            items: firstPageItems,
          },
          pageIndex: 0,
          itemIds: firstPageItems.map((item) => item.id),
          loading: false,
        }}
        onRequestServerPage={requestPage}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(requestPage).toHaveBeenLastCalledWith(1, {
      beforeItemId: "message-512",
    });

    const secondPageItems = messages(1, 256);
    rerender(
      <TimelineList
        items={secondPageItems}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={{
          page: {
            revision: 1,
            page: 1,
            pageCount: 3,
            items: secondPageItems,
          },
          pageIndex: 1,
          itemIds: secondPageItems.map((item) => item.id),
          loading: false,
        }}
        onRequestServerPage={requestPage}
      />,
    );

    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(requestPage).toHaveBeenLastCalledWith(2, {
      beforeItemId: "message-256",
    });
  }, 10_000);

  test("scrolls an older server page to the top", () => {
    const newest = messages(1, 10)[0]!;
    const older = messages(1, 0)[0]!;
    const { rerender } = render(
      <TimelineList
        items={[newest]}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={{
          page: { revision: 1, page: 0, pageCount: 2, items: [newest] },
          pageIndex: 0,
          itemIds: [newest.id],
          loading: false,
        }}
      />,
    );
    const timeline = screen.getByLabelText("Conversation timeline");
    Object.defineProperties(timeline, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: { configurable: true, writable: true, value: 500 },
    });
    fireEvent.scroll(timeline);

    rerender(
      <TimelineList
        items={[older]}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={{
          page: { revision: 1, page: 0, pageCount: 2, items: [older] },
          pageIndex: 1,
          itemIds: [older.id],
          loading: false,
        }}
      />,
    );

    expect(timeline.scrollTop).toBe(0);
  });

  test("uses only page history rows for the newer anchor when a pinned action resolved", async () => {
    const user = userEvent.setup();
    const olderMessage = messages(1)[0]!;
    const resolvedAction: CommandApprovalAction = {
      ...commandApproval(),
      status: "resolved",
    };
    const requestPage = vi.fn();
    render(
      <TimelineList
        items={[olderMessage, resolvedAction]}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={{
          page: {
            revision: 1,
            page: 0,
            pageCount: 2,
            items: [olderMessage],
          },
          pageIndex: 1,
          itemIds: [olderMessage.id],
          pinnedActionIds: [resolvedAction.id],
          loading: false,
        }}
        onRequestServerPage={requestPage}
      />,
    );

    expect(screen.getByText("Resolved")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Newer messages" }));
    expect(requestPage).toHaveBeenCalledWith(0, {
      afterItemId: olderMessage.id,
    });
  });

  test("keeps the same pending action in the dock during first-page loading", () => {
    const message = messages(1)[0]!;
    const action = commandApproval();
    const { rerender } = render(
      <TimelineList
        items={[message, action]}
        onRespondAction={async () => {}}
        actionDockEnabled
        approvalOverlay
        serverPagingEnabled
        serverPage={{ pageIndex: 0, itemIds: [], loading: true }}
      />,
    );

    const dock = screen.getByRole("region", {
      name: "Pending conversation actions",
    });
    expect(
      within(dock).getByRole("article", { name: action.title }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByLabelText("Conversation timeline")).queryByRole(
        "article",
        { name: action.title },
      ),
    ).not.toBeInTheDocument();

    rerender(
      <TimelineList
        items={[message, action]}
        onRespondAction={async () => {}}
        actionDockEnabled
        approvalOverlay
        serverPagingEnabled
        serverPage={{
          page: {
            revision: 1,
            page: 0,
            pageCount: 1,
            items: [message],
          },
          pageIndex: 0,
          itemIds: [message.id],
          pinnedActionIds: [action.id],
          loading: false,
        }}
      />,
    );

    expect(
      within(dock).getAllByRole("article", { name: action.title }),
    ).toHaveLength(1);
    expect(
      within(screen.getByLabelText("Conversation timeline")).queryByRole(
        "article",
        { name: action.title },
      ),
    ).not.toBeInTheDocument();
  });

  test("retries the same failed server page and anchor", async () => {
    const user = userEvent.setup();
    const requestPage = vi.fn();
    render(
      <TimelineList
        items={[]}
        onRespondAction={async () => {}}
        serverPagingEnabled
        serverPage={{
          pageIndex: 1,
          itemIds: [],
          loading: false,
          requestedPage: 2,
          requestedAnchor: { beforeItemId: "oldest-loaded" },
          error: "Conversation page unavailable",
        }}
        onRequestServerPage={requestPage}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Conversation page unavailable",
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(requestPage).toHaveBeenCalledWith(2, {
      beforeItemId: "oldest-loaded",
    });
  });

  test("renders the newest 256 entries first and exposes the older page", async () => {
    const user = userEvent.setup();
    render(
      <TimelineList items={messages(257)} onRespondAction={async () => {}} />,
    );

    expect(screen.getByText("Timeline message 256")).toBeInTheDocument();
    expect(screen.queryByText("Timeline message 0")).not.toBeInTheDocument();
    const timeline = screen.getByLabelText("Conversation timeline");
    const pagination = screen.getByRole("navigation", {
      name: "Conversation pages",
    });
    expect(timeline.firstElementChild).toBe(pagination);
    expect(pagination).not.toHaveAttribute("style");
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(256);

    await user.click(screen.getByRole("button", { name: "Older messages" }));

    expect(screen.getByText("Timeline message 0")).toBeInTheDocument();
    expect(screen.queryByText("Timeline message 256")).not.toBeInTheDocument();
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Newer messages" }),
    ).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Newer messages" }));
    expect(screen.getByText("Timeline message 256")).toBeInTheDocument();
    expect(screen.queryByText("Timeline message 0")).not.toBeInTheDocument();
  });

  test.each([
    { mode: "standalone", actionDockEnabled: false, approvalOverlay: false },
    { mode: "paired overlay", actionDockEnabled: true, approvalOverlay: true },
  ])(
    "renders command approval content once in $mode mode",
    ({ actionDockEnabled, approvalOverlay }) => {
      const action = commandApproval();
      const commandActivity: ActivityItem = {
        kind: "activity",
        id: "command-activity",
        activityType: "command",
        title: "Ran command",
        body: action.command ?? "",
        cwd: action.cwd ?? undefined,
        status: "completed",
      };
      const items = approvalOverlay ? [commandActivity, action] : [action];

      render(
        <TimelineList
          items={items}
          onRespondAction={async () => {}}
          actionDockEnabled={actionDockEnabled}
          approvalOverlay={approvalOverlay}
          formatPath={(path) => (path === action.cwd ? "@/" : path)}
        />,
      );

      const approval = actionDockEnabled
        ? within(
            screen.getByRole("region", {
              name: "Pending conversation actions",
            }),
          ).getByRole("article", { name: "Command execution approval" })
        : screen.getByRole("article", { name: "Command execution approval" });
      expect(
        within(approval).getAllByText("pnpm test", { exact: true }),
      ).toHaveLength(1);
      expect(within(approval).getByText("@/", { exact: true })).toBeVisible();
      expect(
        within(approval).getAllByText("/workspace/project", { exact: true }),
      ).toHaveLength(1);
      expect(
        within(approval).getAllByText(
          "The command matches a restricted operation",
          { exact: true },
        ),
      ).toHaveLength(1);
      expect(within(approval).getByText("Pending")).toBeInTheDocument();
      expect(
        within(approval).getByRole("button", { name: "Accept" }),
      ).toBeEnabled();

      if (actionDockEnabled) {
        expect(
          screen.getAllByRole("article", {
            name: "Command execution approval",
          }),
        ).toHaveLength(1);
        expect(
          screen.getByRole("button", { name: "Ran commands: pnpm*1" }),
        ).toBeInTheDocument();
      } else {
        expect(
          screen.queryByRole("region", {
            name: "Pending conversation actions",
          }),
        ).not.toBeInTheDocument();
      }
    },
  );

  test("uses the Running command parser for approval display", () => {
    const action = {
      ...commandApproval(),
      command: "/usr/bin/zsh -lc 'pnpm test --run'",
    };

    render(
      <TimelineList
        items={[action]}
        onRespondAction={async () => {}}
        actionDockEnabled
      />,
    );

    const dock = screen.getByRole("region", {
      name: "Pending conversation actions",
    });
    const approval = within(dock).getByRole("article", {
      name: action.title,
    });
    expect(
      within(approval).getByText("'pnpm test --run'", { selector: "pre" }),
    ).toBeInTheDocument();
    expect(
      within(approval).queryByText(action.command, { selector: "pre" }),
    ).not.toBeInTheDocument();
  });

  test("moves pending actions out of history and preserves failed/resolved cards", () => {
    const pending = commandApproval();
    const responding = fileChangeApproval("responding");
    const resolved: CommandApprovalAction = {
      ...commandApproval(),
      id: "resolved-command-approval",
      title: "Resolved command approval",
      status: "resolved",
    };
    const failed: CommandApprovalAction = {
      ...commandApproval(),
      id: "failed-command-approval",
      title: "Failed command approval",
      status: "failed",
      error: "Approval service unavailable",
    };

    render(
      <TimelineList
        items={[pending, responding, resolved, failed]}
        onRespondAction={async () => {}}
        actionDockEnabled
        approvalOverlay
      />,
    );

    const dock = screen.getByRole("region", {
      name: "Pending conversation actions",
    });
    const timeline = screen.getByLabelText("Conversation timeline");
    expect(
      within(dock).getAllByRole("article", { name: pending.title }),
    ).toHaveLength(1);
    expect(
      within(dock).getAllByRole("article", { name: responding.title }),
    ).toHaveLength(1);
    expect(
      within(
        within(dock).getByRole("article", { name: pending.title }),
      ).getByRole("button", { name: "Accept" }),
    ).toBeEnabled();
    expect(
      within(
        within(dock).getByRole("article", { name: responding.title }),
      ).getByRole("button", { name: "Accept" }),
    ).toBeDisabled();
    expect(
      within(timeline).queryByRole("article", { name: pending.title }),
    ).not.toBeInTheDocument();
    expect(
      within(timeline).queryByRole("article", { name: responding.title }),
    ).not.toBeInTheDocument();
    expect(
      within(timeline).getByRole("article", { name: resolved.title }),
    ).toHaveTextContent("Resolved");
    expect(
      within(timeline).getByRole("article", { name: failed.title }),
    ).toHaveTextContent("Approval service unavailable");
  });

  test("starts every explicitly selected page at its top", async () => {
    const user = userEvent.setup();
    render(
      <TimelineList items={messages(257)} onRespondAction={async () => {}} />,
    );

    const timeline = screen.getByLabelText("Conversation timeline");
    Object.defineProperties(timeline, {
      scrollHeight: { configurable: true, value: 800 },
      scrollTop: { configurable: true, writable: true, value: 800 },
    });

    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(timeline.scrollTop).toBe(0);

    Object.defineProperty(timeline, "scrollTop", {
      configurable: true,
      writable: true,
      value: 520,
    });
    await user.click(screen.getByRole("button", { name: "Newer messages" }));
    expect(timeline.scrollTop).toBe(0);
  });

  test("keeps each page at or below the rendering limit for long histories", async () => {
    const user = userEvent.setup();
    render(
      <TimelineList items={messages(513)} onRespondAction={async () => {}} />,
    );

    expect(screen.getAllByRole("article")).toHaveLength(256);
    expect(screen.getByText("Timeline message 512")).toBeInTheDocument();
    expect(screen.queryByText("Timeline message 256")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(screen.getAllByRole("article")).toHaveLength(256);
    expect(screen.getByText("Timeline message 256")).toBeInTheDocument();
    expect(screen.queryByText("Timeline message 512")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("Timeline message 0")).toBeInTheDocument();
  });

  test("anchors an older page when a newer timeline item is appended", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TimelineList items={messages(512)} onRespondAction={async () => {}} />,
    );

    await user.click(screen.getByRole("button", { name: "Older messages" }));
    expect(screen.getByText("Timeline message 0")).toBeInTheDocument();
    expect(screen.getByText("Timeline message 255")).toBeInTheDocument();

    rerender(
      <TimelineList
        items={[
          ...messages(512),
          {
            ...messages(1, 512)[0],
            body: "Timeline message 512",
          },
        ]}
        onRespondAction={async () => {}}
      />,
    );

    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    expect(screen.getByText("Timeline message 0")).toBeInTheDocument();
    expect(screen.getByText("Timeline message 255")).toBeInTheDocument();
    expect(screen.queryByText("Timeline message 256")).not.toBeInTheDocument();
  });

  test("does not add pagination controls for histories within one page", () => {
    render(
      <TimelineList items={messages(256)} onRespondAction={async () => {}} />,
    );

    expect(
      screen.queryByRole("navigation", { name: "Conversation pages" }),
    ).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(256);
  });

  test("renders GFM message blocks and keeps queued messages in the fixed queue area", () => {
    render(
      <TimelineList
        items={[
          {
            id: "gfm",
            authorKind: "owner",
            authorLabel: "Owner",
            body: '~~old~~ new\n\n| Name | State |\n| --- | --- |\n| One \\| A | Ready |\n\n- [x] Done\n\n```ts\nconst source = "| still code |";\n```',
            kind: "message",
            createdAt: "2026-11-09T00:00:00.000Z",
            deliveryStatus: "sent",
          },
          {
            id: "queued",
            authorKind: "user",
            authorLabel: "User",
            body: "Waiting to send",
            kind: "message",
            createdAt: "2026-11-09T00:00:00.000Z",
            deliveryStatus: "queued",
            dispatchMode: "queue",
            clientUserMessageId: "queued",
          },
          {
            id: "failed",
            authorKind: "user",
            authorLabel: "User",
            body: "Failed delivery",
            kind: "message",
            createdAt: "2026-11-09T00:00:01.000Z",
            deliveryStatus: "failed",
            dispatchMode: "queue",
            clientUserMessageId: "failed",
            requiresRetry: true,
          },
        ]}
        onRespondAction={async () => {}}
        onRetryQueuedMessage={() => undefined}
        onRemoveQueuedMessage={() => undefined}
        onSteerQueuedMessages={() => undefined}
        sendActionsDisabled
      />,
    );

    expect(screen.getByText("old").tagName).toBe("DEL");
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("One | A")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeChecked();
    const code = screen.getByText('const source = "| still code |";');
    expect(code.closest("code")).not.toBeNull();
    const queue = screen.getByRole("region", { name: "Queued messages" });
    expect(queue).toHaveTextContent("Queued");
    expect(queue).toHaveTextContent("Waiting to send");
    const failedMessage = screen
      .getByText("Failed delivery")
      .closest("article");
    expect(failedMessage).not.toBeNull();
    expect(
      within(failedMessage as HTMLElement).getByRole("button", {
        name: "Retry",
      }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Steer queued messages" }),
    ).toBeDisabled();
    expect(
      within(failedMessage as HTMLElement).getByRole("button", {
        name: "Remove",
      }),
    ).toBeEnabled();
  });

  test("keeps an empty, one-row, or two-row queue compact", () => {
    const queued = Array.from({ length: 2 }, (_, index) => ({
      id: "compact-queued-" + index,
      authorKind: "user" as const,
      authorLabel: "User",
      body: "Compact queued message " + index,
      kind: "message" as const,
      createdAt: "2026-11-09T00:00:00.000Z",
      deliveryStatus: "queued" as const,
      dispatchMode: "queue" as const,
      clientUserMessageId: "compact-queued-client-" + index,
    }));

    const { rerender } = render(
      <TimelineList items={[]} onRespondAction={async () => {}} />,
    );
    expect(
      screen.queryByRole("region", { name: "Queued messages" }),
    ).not.toBeInTheDocument();

    for (const count of [1, 2]) {
      rerender(
        <TimelineList
          items={queued.slice(0, count)}
          onRespondAction={async () => {}}
          onSteerQueuedMessages={() => undefined}
        />,
      );
      const queue = screen.getByRole("region", { name: "Queued messages" });
      expect(
        queue.querySelector(".timeline-list__queue-layout"),
      ).toHaveAttribute("data-inline-controls", String(count === 1));
      expect(queue.querySelectorAll(".message--queue")).toHaveLength(count);
      expect(
        within(queue).getByRole("button", {
          name: "Steer queued messages",
        }),
      ).toBeEnabled();
      expect(
        within(queue).queryByRole("navigation", {
          name: "Queued message pages",
        }),
      ).not.toBeInTheDocument();
    }
  });

  test("shows plain one-line previews with the full body available on hover and to assistive technology", () => {
    const body =
      "**Long title**\n\n[Read this](https://example.com)\n\n- one\n- two";
    const queued = {
      ...messages(1)[0]!,
      authorKind: "user" as const,
      authorLabel: "User",
      body,
      deliveryStatus: "queued" as const,
      dispatchMode: "queue" as const,
      clientUserMessageId: "plain-queue-preview",
    };
    render(
      <TimelineList
        items={[queued]}
        onRespondAction={async () => {}}
        onRetryQueuedMessage={() => undefined}
        onRemoveQueuedMessage={() => undefined}
      />,
    );

    const row = screen.getByRole("article", { name: "User queued message" });
    const preview = row.querySelector(".message__body--queue");
    expect(preview).toHaveTextContent(body.replaceAll(/\s+/g, " "));
    expect(preview).toHaveAttribute("title", body);
    expect(preview).toHaveAttribute("aria-label", body);
    expect(preview?.querySelector("a, strong, ul, p")).toBeNull();
    expect(row.querySelector(".message__queue-actions")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
  });

  test("renders and scrolls the full FIFO queue without per-row Steer controls", async () => {
    const user = userEvent.setup();
    const removeQueuedMessage = vi.fn();
    const steerQueuedMessages = vi.fn();
    const queued = Array.from({ length: 97 }, (_, index) => ({
      id: "queued-" + index,
      authorKind: "user" as const,
      authorLabel: "User",
      body: "Queued message " + index,
      kind: "message" as const,
      createdAt: "2026-11-09T00:00:00.000Z",
      deliveryStatus: "queued" as const,
      dispatchMode: "queue" as const,
      clientUserMessageId: "queued-client-" + index,
    }));

    const { rerender } = render(
      <TimelineList
        items={queued.slice(0, -1)}
        onRespondAction={async () => {}}
        onRemoveQueuedMessage={removeQueuedMessage}
        onSteerQueuedMessages={steerQueuedMessages}
      />,
    );

    const queue = screen.getByRole("region", { name: "Queued messages" });
    const summary = within(queue).getByRole("button", {
      name: "Collapse queued messages, 96",
    });
    expect(queue.querySelector(".timeline-list__queue-layout")).toHaveAttribute(
      "data-inline-controls",
      "false",
    );
    expect(summary).toHaveAttribute("aria-expanded", "true");
    await user.click(summary);
    expect(queue.querySelector(".timeline-list__queue-layout")).toHaveAttribute(
      "data-inline-controls",
      "true",
    );
    expect(summary).toHaveAttribute("aria-expanded", "false");
    expect(within(queue).getByText("96")).toBeVisible();

    rerender(
      <TimelineList
        items={queued}
        onRespondAction={async () => {}}
        onRemoveQueuedMessage={removeQueuedMessage}
        onSteerQueuedMessages={steerQueuedMessages}
      />,
    );
    expect(
      within(queue).getByRole("button", {
        name: "Expand queued messages, 97",
      }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(queue.querySelector(".timeline-list__queue-layout")).toHaveAttribute(
      "data-inline-controls",
      "true",
    );
    expect(within(queue).getByText("97")).toBeVisible();
    await user.click(
      within(queue).getByRole("button", {
        name: "Expand queued messages, 97",
      }),
    );
    expect(queue.querySelector(".timeline-list__queue-layout")).toHaveAttribute(
      "data-inline-controls",
      "false",
    );
    expect(queue.querySelectorAll(".message--queue")).toHaveLength(97);
    expect(queue).toHaveTextContent("Queued message 0");
    expect(queue).toHaveTextContent("Queued message 96");
    expect(
      within(queue).queryByRole("navigation", {
        name: "Queued message pages",
      }),
    ).not.toBeInTheDocument();
    const queueList = within(queue).getByLabelText("Queued message list");
    const queueSteer = within(queue).getByRole("button", {
      name: "Steer queued messages",
    });
    expect(queueList.contains(queueSteer)).toBe(false);
    expect(
      within(queue).getAllByRole("button", {
        name: "Steer queued messages",
      }),
    ).toHaveLength(1);
    expect(within(queue).queryByRole("button", { name: "Steer" })).toBeNull();
    await user.click(queueSteer);
    expect(steerQueuedMessages).toHaveBeenCalledExactlyOnceWith();

    queueList.scrollTop = 300;
    fireEvent.scroll(queueList);
    expect(queueList.scrollTop).toBe(300);
    const lastRow = queue.querySelectorAll(
      ".message--queue",
    )[96] as HTMLElement;
    await user.click(within(lastRow).getByRole("button", { name: "Remove" }));
    expect(removeQueuedMessage).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remove message" }));
    expect(removeQueuedMessage).toHaveBeenCalledWith("queued-client-96");
  });

  test("disables queue Steer while the single batch request is pending", async () => {
    const user = userEvent.setup();
    let finishSteer!: () => void;
    const pendingSteer = new Promise<void>((resolve) => {
      finishSteer = resolve;
    });
    const onSteerQueuedMessages = vi.fn(() => pendingSteer);
    const queued = {
      ...messages(1)[0]!,
      authorKind: "user" as const,
      authorLabel: "User",
      body: "Pending batch",
      deliveryStatus: "queued" as const,
      dispatchMode: "queue" as const,
      clientUserMessageId: "pending-queue-message",
    };
    render(
      <TimelineList
        items={[queued]}
        onRespondAction={async () => {}}
        onSteerQueuedMessages={onSteerQueuedMessages}
      />,
    );
    const button = screen.getByRole("button", {
      name: "Steer queued messages",
    });
    await user.click(button);
    expect(onSteerQueuedMessages).toHaveBeenCalledExactlyOnceWith();
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("Steering");
    await user.click(button);
    expect(onSteerQueuedMessages).toHaveBeenCalledExactlyOnceWith();
    finishSteer();
    await waitFor(() => expect(button).toBeEnabled());
  });
});

describe("TimelineList command groups", () => {
  test("groups only consecutive commands and counts normalized names", () => {
    const message = messages(1)[0]!;
    const event = {
      ...message,
      id: "event-1",
      kind: "event" as const,
      body: "Timeline event 0",
    };
    const mcp: ActivityItem = {
      kind: "activity",
      id: "mcp-1",
      activityType: "mcpTool",
      title: "MCP tool",
      body: "worker_read",
    };
    render(
      <TimelineList
        items={[
          commandActivity("sed-1", "/usr/bin/sed -n '1,2p' file"),
          commandActivity("sed-2", "./tools/sed -n '3,4p' file"),
          commandActivity("rg-1", "rg pattern"),
          mcp,
          commandActivity("grep-1", "grep another-pattern"),
          message,
          commandActivity("cat-1", "cat file"),
          event,
          commandActivity("awk-1", "awk '{print $1}' file"),
          commandApproval(),
          commandActivity("python-1", "python3 script.py"),
        ]}
        onRespondAction={async () => {}}
      />,
    );

    const firstGroup = screen.getByRole("button", {
      name: "Ran commands: sed*2, rg*1",
    });
    expect(firstGroup).toBeInTheDocument();
    expect(
      Array.from(
        firstGroup.querySelectorAll(".timeline-command-group__counts > span"),
        (line) => line.textContent,
      ),
    ).toEqual(["sed*2", "rg pattern"]);
    const singletonCommand = firstGroup.querySelector(
      ".timeline-command-group__count--single-command",
    );
    expect(singletonCommand).toHaveTextContent("rg pattern");
    expect(singletonCommand).toHaveClass(
      "timeline-command-group__count--single-command",
    );
    for (const count of ["grep*1", "cat*1", "awk*1"]) {
      expect(
        screen.getByRole("button", { name: "Ran commands: " + count }),
      ).toBeInTheDocument();
    }
    expect(
      screen.getByRole("button", { name: "Running commands: python3*1" }),
    ).toBeInTheDocument();
    expect(screen.getByText("worker_read")).toBeInTheDocument();
    expect(screen.getByText("Timeline message 0")).toBeInTheDocument();
    expect(screen.getByText("Command execution approval")).toBeInTheDocument();
  });

  test("shows the readable command when it cannot derive a command name", () => {
    render(
      <TimelineList
        items={[commandActivity("environment-command", "MODE=test ")]}
        onRespondAction={async () => {}}
      />,
    );

    const summary = screen.getByRole("button", {
      name: "Running commands: MODE=test",
    });
    expect(summary).toBeInTheDocument();
    expect(
      summary.querySelector(".timeline-command-group__count--command"),
    ).toHaveTextContent("MODE=test");
  });

  test("shows each recovered shell segment in the collapsed summary", () => {
    render(
      <TimelineList
        items={[
          commandActivity(
            "recovered-commands",
            "rg pattern src\nsed -n '1,20p' src/file.ts",
          ),
        ]}
        onRespondAction={async () => {}}
      />,
    );

    const summary = screen.getByRole("button", {
      name: "Running commands: rg*1, sed*1",
    });
    expect(
      Array.from(
        summary.querySelectorAll(
          ".timeline-command-group__count--single-command",
        ),
        (line) => line.textContent,
      ),
    ).toEqual(["rg pattern src", "sed -n '1,20p' src/file.ts"]);
  });

  test("removes wrapper quotes and shows every singleton shell segment", () => {
    const command = `/usr/bin/zsh -lc 'pwd
ls /tmp/codex/v35_1218/
cd UniversalAuctionHouse_CLI && git status --short --branch && git diff --stat && git diff -- auction_house/server/avatars.py ... | head -340'`;
    render(
      <TimelineList
        items={[commandActivity("wrapped-chain", command)]}
        onRespondAction={async () => {}}
      />,
    );

    const summary = screen.getByRole("button", {
      name: "Running commands: pwd*1, ls*1, cd*1, git*3, head*1",
    });
    expect(
      Array.from(
        summary.querySelectorAll(".timeline-command-group__counts > span"),
        (line) => line.textContent,
      ),
    ).toEqual([
      "pwd",
      "ls /tmp/codex/v35_1218/",
      "cd UniversalAuctionHouse_CLI",
      "git*3",
      "head -340",
    ]);
  });

  test("keeps clearly segmented command summaries when a segment redirects output", () => {
    render(
      <TimelineList
        items={[
          commandActivity("redirected-command", "printf out > /tmp/out && pwd"),
        ]}
        onRespondAction={async () => {}}
      />,
    );

    const summary = screen.getByRole("button", {
      name: "Running commands: printf*1, pwd*1",
    });
    expect(
      Array.from(
        summary.querySelectorAll(".timeline-command-group__counts > span"),
        (line) => line.textContent,
      ),
    ).toEqual(["printf out > /tmp/out", "pwd"]);
  });

  test("uses shared classifications and shows one fallback per incomplete activity", () => {
    const command = `/usr/bin/zsh -lc 'pwd && /bin/bash -lc "echo nested"'`;
    const nextCommand = `/usr/bin/zsh -lc 'cd && env nice bash -lc "echo nested"'`;
    render(
      <TimelineList
        items={[
          commandActivity("nested-wrapper", command),
          commandActivity("nested-env-wrapper", nextCommand),
        ]}
        onRespondAction={async () => {}}
      />,
    );

    const summary = screen.getByRole("button", {
      name: /Running commands: pwd\*1, bash\*1, cd\*1, env\*1/,
    });
    expect(
      Array.from(
        summary.querySelectorAll(
          ".timeline-command-group__count--single-command",
        ),
        (line) => line.textContent,
      ),
    ).toEqual(["pwd*1", "bash*1", "cd*1", "env*1"]);
    expect(
      Array.from(
        summary.querySelectorAll(".timeline-command-group__count--command"),
        (line) => line.textContent,
      ),
    ).toEqual([
      "'pwd && /bin/bash -lc \"echo nested\"'",
      "'cd && env nice bash -lc \"echo nested\"'",
    ]);
    expect(summary).not.toHaveTextContent("undefined");
  });

  test("keeps expanded command detail text unchanged for shell wrappers", async () => {
    const user = userEvent.setup();
    render(
      <TimelineList
        items={[
          commandActivity(
            "wrapped-details",
            "/usr/bin/zsh -lc 'pwd && danger'",
          ),
        ]}
        onRespondAction={async () => {}}
      />,
    );

    await user.click(
      screen.getByRole("button", {
        name: "Running commands: pwd*1, danger*1",
      }),
    );
    const command = screen.getByRole("button", {
      name: "'pwd && danger'",
    });
    await user.click(command);

    expect(
      screen.getByText("'pwd && danger'", {
        selector: ".timeline-activity-bubble__full-command",
      }),
    ).toBeInTheDocument();
  });

  test("a trailing group stays Running until a later non-command closes it", () => {
    const command = commandActivity("command-1", "sed -n '1p' file");
    const { rerender } = render(
      <TimelineList items={[command]} onRespondAction={async () => {}} />,
    );

    expect(
      screen.getByRole("button", { name: "Running commands: sed*1" }),
    ).toBeInTheDocument();
    rerender(
      <TimelineList
        items={[command, messages(1)[0]!]}
        onRespondAction={async () => {}}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Ran commands: sed*1" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Running commands: sed*1" }),
    ).not.toBeInTheDocument();
  });

  test("outer and nested command disclosures toggle independently", async () => {
    const user = userEvent.setup();
    render(
      <TimelineList
        items={[
          commandActivity("command-1", "pnpm test", {
            detail: "PASS src/App.test.tsx",
            cwd: "/work/project",
            exitCode: 0,
          }),
        ]}
        onRespondAction={async () => {}}
      />,
    );

    const group = screen.getByRole("button", {
      name: "Running commands: pnpm*1",
    });
    group.focus();
    await user.keyboard("{Enter}");
    const command = screen.getByRole("button", { name: "pnpm test" });
    expect(group).toHaveAttribute("aria-expanded", "true");
    await user.click(command);

    expect(command).toHaveAttribute("aria-expanded", "true");
    expect(group).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("PASS src/App.test.tsx")).toBeInTheDocument();
    expect(screen.getByText("/work/project")).toBeInTheDocument();
    expect(
      screen.getByText("0", { selector: ".timeline-card__meta-value" }),
    ).toBeInTheDocument();

    command.focus();
    await user.keyboard("{Enter}");
    expect(command).toHaveAttribute("aria-expanded", "false");
    expect(group).toHaveAttribute("aria-expanded", "true");
  });

  test("keeps Python heredoc previews to the command summary", () => {
    const heredoc = "python3 - <<'PY'\nprint('large script body')\nPY";
    render(
      <TimelineList
        items={[commandActivity("python-heredoc", heredoc)]}
        onRespondAction={async () => {}}
      />,
    );

    const summary = screen.getByRole("button", {
      name: "Running commands: python3*1, python3 - <<'PY'",
    });
    expect(summary).toHaveTextContent("Running commands");
    expect(summary).toHaveTextContent("python3 - <<'PY'");
    expect(summary).not.toHaveTextContent("large script body");
    expect(
      summary.querySelector(".timeline-activity-bubble__title"),
    ).toHaveTextContent("Running commands");
    expect(
      summary.querySelector(".timeline-command-group__counts"),
    ).toHaveTextContent("python3 - <<'PY'");
    expect(
      summary.querySelector(".timeline-command-group__count--single-command"),
    ).toHaveClass("timeline-command-group__count--single-command");
    expect(
      summary.querySelector(".timeline-command-group__summary")?.children[0],
    ).toBe(summary.querySelector(".timeline-activity-bubble__title"));
    expect(summary.querySelector("svg")).toHaveClass("lucide-chevron-down");
  });
});

describe("TimelineList message roles", () => {
  test.each(["owner", "worker"] as const)(
    "uses the current %s agent role to distinguish other agent messages",
    (currentAgentKind) => {
      const ownerMessage = {
        ...messages(1)[0]!,
        id: "owner-message",
        authorKind: "owner" as const,
        authorLabel: "Owner",
      };
      const workerMessage = {
        ...messages(1)[0]!,
        id: "worker-message",
        authorKind: "worker" as const,
        authorLabel: "Worker Alice",
      };
      const userMessage = {
        ...messages(1)[0]!,
        id: "user-message",
        authorKind: "user" as const,
        authorLabel: "User",
      };
      const { container } = render(
        <TimelineList
          items={[ownerMessage, workerMessage, userMessage]}
          currentAgentKind={currentAgentKind}
          onRespondAction={async () => {}}
        />,
      );

      expect(
        container.querySelector('[aria-label="Owner message"]'),
      ).toHaveAttribute(
        "data-message-role",
        currentAgentKind === "owner" ? "current-agent" : "non-current-agent",
      );
      expect(
        container.querySelector('[aria-label="Worker Alice message"]'),
      ).toHaveAttribute(
        "data-message-role",
        currentAgentKind === "worker" ? "current-agent" : "non-current-agent",
      );
      expect(
        container.querySelector('[aria-label="User message"]'),
      ).toHaveAttribute("data-message-role", "user");
    },
  );
});

describe("TimelineList file change approvals", () => {
  test("shows related paths in the approval dock when the file-change activity arrives", () => {
    const path = "/workspace/project/src/app.ts";
    const approvalAction = fileChangeApproval();
    const fileChange: ActivityItem = {
      kind: "activity",
      id: "file-change-item",
      activityType: "fileChange",
      title: "Edited files",
      body: path,
      paths: [path],
    };

    const { rerender } = render(
      <TimelineList
        items={[approvalAction]}
        onRespondAction={async () => {}}
        actionDockEnabled
        approvalOverlay
        formatPath={(value) =>
          value.startsWith("/workspace/project")
            ? "@/" + value.slice("/workspace/project/".length)
            : value
        }
      />,
    );

    const approvalDock = screen.getByRole("region", {
      name: "Pending conversation actions",
    });
    expect(
      within(approvalDock).queryByText("Files to change"),
    ).not.toBeInTheDocument();

    rerender(
      <TimelineList
        items={[fileChange, approvalAction]}
        onRespondAction={async () => {}}
        actionDockEnabled
        approvalOverlay
        formatPath={(value) =>
          value.startsWith("/workspace/project")
            ? "@/" + value.slice("/workspace/project/".length)
            : value
        }
      />,
    );

    const approval = within(approvalDock).getByRole("article", {
      name: "File change approval",
    });
    expect(within(approval).getByText("Files to change")).toBeVisible();
    expect(within(approval).getByText("@/src/app.ts")).toBeVisible();
  });
});

describe("TimelineList inline images", () => {
  test("passes the conversation ID to persisted message images", () => {
    const body = "Before [Image #1] after";
    const start = body.indexOf("[Image #1]");
    const message: Message = {
      ...messages(1)[0]!,
      body,
      inlineImages: [
        {
          id: "stored-image-1",
          placeholder: "[Image #1]",
          start,
          end: start + "[Image #1]".length,
        },
      ],
    };

    render(
      <TimelineList
        conversationId="conversation-1"
        items={[message]}
        onRespondAction={async () => {}}
      />,
    );

    expect(screen.getByRole("img", { name: "Image #1" })).toHaveAttribute(
      "src",
      expect.stringContaining(
        "/api/conversations/conversation-1/images/stored-image-1",
      ),
    );
  });
});
