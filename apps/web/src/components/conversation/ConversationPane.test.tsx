import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { Agent, Conversation, TemporarySession } from "../../domain";
import type { CommandApprovalAction } from "./actions/types";
import { ConversationPane } from "./ConversationPane";

type ConversationPaneProps = Parameters<typeof ConversationPane>[0];

function buildSession(): TemporarySession {
  return {
    id: "session",
    title: "Temporary",
    threadId: "thread",
    scratchPath: "/tmp/session",
    presetKind: "owner",
    presetId: "owner",
    model: "model",
    permissions: { network: false, localRead: true, localWrite: false },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    open: true,
    status: "Idle",
    conversation: {
      id: "conversation",
      kind: "temporary",
      title: "Temporary",
      origin: "live",
      messages: [],
    },
  };
}

function commandApproval(
  status: CommandApprovalAction["status"] = "pending",
): CommandApprovalAction {
  return {
    kind: "action",
    id: "command-approval",
    actionKind: "item/commandExecution/requestApproval",
    title: "Command execution approval",
    status,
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

function renderPane(
  conversation: Conversation,
  overrides: Partial<ConversationPaneProps> = {},
) {
  const session =
    "temporarySession" in overrides
      ? overrides.temporarySession
      : buildSession();
  return render(
    <ConversationPane
      temporarySession={session}
      conversation={conversation}
      showBackButton={false}
      onBack={() => undefined}
      onSendMessage={() => undefined}
      onOpenDeleteOwner={() => undefined}
      onCompactOwner={() => undefined}
      onChangeOwnerModel={() => undefined}
      onInterruptAgent={() => undefined}
      onRespondAction={async () => undefined}
      {...overrides}
    />,
  );
}

describe("ConversationPane token usage meter", () => {
  test("shows the last reported input estimate and clamps only the bar", () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      latestTokenUsage: {
        threadId: "thread",
        turnId: "turn",
        tokenUsage: {
          total: {
            totalTokens: 202,
            inputTokens: 200,
            cachedInputTokens: 1,
            cacheWriteInputTokens: 0,
            outputTokens: 2,
            reasoningOutputTokens: 0,
          },
          last: {
            totalTokens: 202,
            inputTokens: 200,
            cachedInputTokens: 1,
            cacheWriteInputTokens: 0,
            outputTokens: 2,
            reasoningOutputTokens: 0,
          },
          modelContextWindow: 100,
        },
        receiptTime: "2026-01-01T00:00:00.000Z",
        freshness: "fresh",
      },
    };

    renderPane(conversation);

    expect(screen.getByText("200 / 100 tokens (200%)")).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Last reported sample; not real-time or distance to compaction",
      ),
    ).not.toBeInTheDocument();
    const composer = screen
      .getByRole("textbox", { name: "Message" })
      .closest("form");
    expect(composer?.firstElementChild).toHaveClass("composer__token-usage");
    expect(composer?.querySelector("textarea")).toBe(composer?.children[1]);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "100",
    );
  });

  test("shows unknown for stale or null-window samples without a zero value", () => {
    const staleConversation: Conversation = {
      ...buildSession().conversation,
      latestTokenUsage: {
        threadId: "thread",
        turnId: "turn",
        tokenUsage: {
          total: {
            totalTokens: 20,
            inputTokens: 18,
            cachedInputTokens: 1,
            cacheWriteInputTokens: 0,
            outputTokens: 2,
            reasoningOutputTokens: 0,
          },
          last: {
            totalTokens: 20,
            inputTokens: 18,
            cachedInputTokens: 1,
            cacheWriteInputTokens: 0,
            outputTokens: 2,
            reasoningOutputTokens: 0,
          },
          modelContextWindow: 100,
        },
        receiptTime: "2026-01-01T00:00:00.000Z",
        freshness: "stale",
      },
    };

    const { rerender } = renderPane(staleConversation);
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).not.toHaveAttribute(
      "aria-valuenow",
    );
    expect(
      screen.getByTitle("Last stale sample: 18 / 100 tokens"),
    ).toBeInTheDocument();

    const nullWindowConversation: Conversation = {
      ...staleConversation,
      latestTokenUsage: {
        ...staleConversation.latestTokenUsage!,
        freshness: "last-known",
        tokenUsage: {
          ...staleConversation.latestTokenUsage!.tokenUsage,
          modelContextWindow: null,
        },
      },
    };
    rerender(
      <ConversationPane
        temporarySession={buildSession()}
        conversation={nullWindowConversation}
        showBackButton={false}
        onBack={() => undefined}
        onSendMessage={() => undefined}
        onOpenDeleteOwner={() => undefined}
        onCompactOwner={() => undefined}
        onChangeOwnerModel={() => undefined}
        onInterruptAgent={() => undefined}
        onRespondAction={async () => undefined}
      />,
    );
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).not.toHaveAttribute(
      "aria-valuenow",
    );
  });

  test("keeps the composer accessible without a visible Message label", () => {
    renderPane(buildSession().conversation);

    expect(
      screen.getByRole("textbox", { name: "Message" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Message")).not.toBeInTheDocument();
  });
});

describe("ConversationPane dispatch controls", () => {
  test.each(["pending", "responding"] as const)(
    "renders a live %s Worker approval in the dock and blocks sending",
    (status) => {
      const action = commandApproval(status);
      const onSendMessage = vi.fn(() => undefined);
      const conversation: Conversation = {
        ...buildSession().conversation,
        id: "worker-conversation",
        kind: "worker",
        title: "Worker",
        timelineItems: [action],
      };
      const agent: Agent = {
        id: "worker",
        kind: "worker",
        name: "Worker",
        prompt: "",
        status: "Action required",
        origin: "live",
        conversationId: conversation.id,
      };

      renderPane(conversation, {
        temporarySession: undefined,
        agent,
        draftState: {
          draft: "Blocked while approval is pending",
          clientUserMessageId: "blocked-client",
          dispatchMode: "queue",
        },
        onSendMessage,
      });

      const dock = screen.getByRole("region", {
        name: "Pending conversation actions",
      });
      expect(
        within(dock).getByRole("article", { name: action.title }),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
        "Blocked while approval is pending",
      );
      const composer = screen
        .getByRole("textbox", { name: "Message" })
        .closest("form");
      expect(composer).not.toBeNull();
      fireEvent.submit(composer as HTMLFormElement);
      expect(onSendMessage).not.toHaveBeenCalled();
    },
  );

  test("submits active turns with the clicked mode and keyboard Queue", async () => {
    const user = userEvent.setup();
    const session = { ...buildSession(), status: "Running" as const };
    const onSendMessage = vi.fn(() => undefined);

    renderPane(session.conversation, {
      temporarySession: session,
      draftState: {
        draft: "Active message",
        clientUserMessageId: "active-client",
        dispatchMode: "queue",
      },
      onSendMessage,
    });

    expect(
      screen.queryByRole("button", { name: "Send" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Steer" }));
    expect(onSendMessage).toHaveBeenLastCalledWith({
      body: "Active message",
      clientUserMessageId: "active-client",
      dispatchMode: "steer",
    });

    await user.click(screen.getByRole("button", { name: "Queue" }));
    expect(onSendMessage).toHaveBeenLastCalledWith({
      body: "Active message",
      clientUserMessageId: "active-client",
      dispatchMode: "queue",
    });

    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("{Enter}");
    expect(onSendMessage).toHaveBeenLastCalledWith({
      body: "Active message",
      clientUserMessageId: "active-client",
      dispatchMode: "queue",
    });
  });

  test("shows idle Send and uses the queue contract for keyboard submit", async () => {
    const user = userEvent.setup();
    const onSendMessage = vi.fn(() => undefined);

    renderPane(buildSession().conversation, {
      draftState: {
        draft: "Idle message",
        clientUserMessageId: "idle-client",
        dispatchMode: "steer",
      },
      onSendMessage,
    });

    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Queue" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Steer" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("{Enter}");
    expect(onSendMessage).toHaveBeenCalledWith({
      body: "Idle message",
      clientUserMessageId: "idle-client",
      dispatchMode: "queue",
    });
  });

  test("disables active Queue and Steer buttons while context is compacting", () => {
    const session = { ...buildSession(), status: "Running" as const };

    renderPane(session.conversation, {
      temporarySession: session,
      draftState: {
        draft: "Wait for compaction",
        clientUserMessageId: "compact-client",
        dispatchMode: "queue",
      },
      compactPending: true,
    });

    expect(screen.getByRole("button", { name: "Queue" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Steer" })).toBeDisabled();
  });
});
