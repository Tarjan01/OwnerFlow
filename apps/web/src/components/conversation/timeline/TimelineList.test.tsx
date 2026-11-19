import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { ActivityItem, Message } from "../../../domain";
import type { CommandApprovalAction } from "../actions/types";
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

describe("TimelineList pagination", () => {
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
    { mode: "standalone", approvalOverlay: false },
    { mode: "paired overlay", approvalOverlay: true },
  ])(
    "renders command approval content once in $mode mode",
    ({ approvalOverlay }) => {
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
          approvalOverlay={approvalOverlay}
        />,
      );

      const approval = approvalOverlay
        ? within(screen.getByLabelText("Command approval overlay")).getByRole(
            "article",
            { name: "Command execution approval" },
          )
        : screen.getByRole("article", { name: "Command execution approval" });
      expect(
        within(approval).getAllByText("pnpm test", { exact: true }),
      ).toHaveLength(1);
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

      if (approvalOverlay) {
        expect(
          screen.getAllByRole("article", {
            name: "Command execution approval",
          }),
        ).toHaveLength(1);
        expect(
          screen.getByRole("article", { name: "Ran command" }),
        ).toBeInTheDocument();
      } else {
        expect(
          screen.queryByLabelText("Command approval overlay"),
        ).not.toBeInTheDocument();
      }
    },
  );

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
        onSteerQueuedMessage={() => undefined}
        sendActionsDisabled
      />,
    );

    expect(screen.getByText("old").tagName).toBe("DEL");
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("One | A")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeChecked();
    const code = screen.getByText('const source = "| still code |";');
    expect(code.closest("code")).not.toBeNull();
    expect(
      screen.getByRole("region", { name: "Queued messages" }),
    ).toHaveTextContent("Queued");
    expect(
      screen.getByRole("region", { name: "Queued messages" }),
    ).toHaveTextContent("Waiting to send");
    const failedMessage = screen
      .getByText("Failed delivery")
      .closest("article");
    expect(failedMessage).not.toBeNull();
    expect(
      within(failedMessage as HTMLElement).getByRole("button", {
        name: "Retry",
      }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Steer" })).toBeDisabled();
    expect(
      within(failedMessage as HTMLElement).getByRole("button", {
        name: "Remove",
      }),
    ).toBeEnabled();
  });

  test("limits mounted queue cards while paginating every FIFO entry", async () => {
    const user = userEvent.setup();
    const removeQueuedMessage = vi.fn();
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

    render(
      <TimelineList
        items={queued}
        onRespondAction={async () => {}}
        onRemoveQueuedMessage={removeQueuedMessage}
      />,
    );

    const queue = screen.getByRole("region", { name: "Queued messages" });
    expect(queue).toHaveStyle({ maxHeight: "min(42vh, 360px)" });
    expect(queue.querySelectorAll("article").length).toBe(32);
    expect(
      within(queue).getAllByRole("button", { name: "Remove" }),
    ).toHaveLength(32);
    expect(queue).toHaveTextContent("Queued message 0");
    expect(queue).not.toHaveTextContent("Queued message 96");

    await user.click(
      screen.getByRole("button", { name: "Later queued messages" }),
    );
    expect(queue).toHaveTextContent("Queued message 32");
    expect(queue).not.toHaveTextContent("Queued message 0");

    await user.click(
      screen.getByRole("button", { name: "Later queued messages" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Later queued messages" }),
    );
    expect(queue).toHaveTextContent("Queued message 96");
    expect(queue.querySelectorAll("article").length).toBe(1);
    const removeTail = within(queue).getByRole("button", { name: "Remove" });
    expect(removeTail).toBeInTheDocument();
    await user.click(removeTail);
    expect(removeQueuedMessage).toHaveBeenCalledWith("queued-client-96");
  });
});
