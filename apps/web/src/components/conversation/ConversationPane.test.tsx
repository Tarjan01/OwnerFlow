import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { Conversation, TemporarySession } from "../../domain";
import { ConversationPane } from "./ConversationPane";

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

function renderPane(conversation: Conversation) {
  const session = buildSession();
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

    expect(screen.getByText("200 / 100 tokens")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Last reported sample; not real-time or distance to compaction",
      ),
    ).toBeInTheDocument();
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
    expect(screen.getByTitle("Last stale sample: 18 / 100 tokens")).toBeInTheDocument();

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
});
