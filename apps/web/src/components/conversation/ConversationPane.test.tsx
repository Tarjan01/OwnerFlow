import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import type {
  Agent,
  Conversation,
  ConversationTokenUsageSample,
  Message,
  ModelCatalogState,
  Project,
  TemporarySession,
  Worker,
} from "../../domain";
import type { CommandApprovalAction } from "./actions/types";
import { ConversationPane } from "./ConversationPane";
import { formatDisplayPath } from "../../displayPath";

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

function queuedUserMessage(id: string, body: string): Message {
  return {
    id,
    authorKind: "user",
    authorLabel: "User",
    body,
    kind: "message",
    createdAt: "2026-01-01T00:00:00.000Z",
    deliveryStatus: "queued",
    dispatchMode: "queue",
    clientUserMessageId: id,
  };
}

function paneElement(
  conversation: Conversation,
  overrides: Partial<ConversationPaneProps> = {},
) {
  const session =
    "temporarySession" in overrides
      ? overrides.temporarySession
      : buildSession();
  return (
    <ConversationPane
      temporarySession={session}
      conversation={conversation}
      showBackButton={false}
      onBack={() => undefined}
      onSendMessage={() => undefined}
      onOpenDeleteOwner={() => undefined}
      onCompactAgent={() => undefined}
      onOpenOwnerSettings={() => undefined}
      onInterruptAgent={() => undefined}
      onRespondAction={async () => undefined}
      {...overrides}
    />
  );
}

function renderPane(
  conversation: Conversation,
  overrides: Partial<ConversationPaneProps> = {},
) {
  return render(paneElement(conversation, overrides));
}

function liveOwnerPaneOverrides(
  conversation: Conversation,
  agent: Agent,
): Partial<ConversationPaneProps> {
  const project: Project = {
    id: "project-live",
    name: "Live Project",
    repoPath: "/workspace/live-project",
    origin: "live",
    badge: "Live",
    selection: { kind: "conversation", conversationId: conversation.id },
    memory: [],
    expandedFolderIds: [],
    conversations: [conversation],
    agents: [agent],
    ownerRequests: [],
  };
  return { project, agent, temporarySession: undefined };
}

describe("ConversationPane Working duration", () => {
  test.each([
    {
      name: "source checkout",
      worktreePath: "/workspace/live-project",
      worktreeId: undefined,
      expected: "./",
    },
    {
      name: "Owner worktree root",
      worktreePath: "/workspace/worktrees/owner-abc123",
      worktreeId: "abc123",
      expected: "@abc123/",
    },
  ])("shows the Owner $name working-directory reference", (item) => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-cwd-conversation",
      kind: "owner",
      origin: "live",
    };
    const agent: Agent = {
      id: "owner-abc123",
      kind: "owner",
      name: "CWD Owner",
      prompt: "Owner prompt",
      status: "Idle",
      origin: "live",
      conversationId: conversation.id,
      worktreePath: item.worktreePath,
    };
    const overrides = liveOwnerPaneOverrides(conversation, agent);
    const repositoryPath = "/workspace/live-project";

    renderPane(conversation, {
      ...overrides,
      worktreePath: item.worktreePath,
      formatPath: (path) =>
        formatDisplayPath(path, {
          repositoryPath,
          worktreePath: item.worktreePath,
          worktreeId: item.worktreeId,
        }),
    });

    expect(
      screen.getByText(`${item.expected} · No model · No effort`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Project: Live Project/)).not.toBeInTheDocument();
  });

  test("shows the Owner directory, model catalog label, and effort in one meta line", () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-model-conversation",
      kind: "owner",
      origin: "live",
    };
    const agent: Agent = {
      id: "owner-abc123",
      kind: "owner",
      name: "CWD Owner",
      prompt: "Owner prompt",
      model: "provider-model-id",
      effort: "high",
      status: "Idle",
      origin: "live",
      conversationId: conversation.id,
    };
    const modelCatalog: ModelCatalogState = {
      status: "ready",
      models: [
        {
          id: "provider-model-id",
          model: "provider-model-id",
          displayName: "Friendly Model Name",
          description: "Owner model",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "high", description: "Detailed" },
          ],
        },
      ],
    };
    const { container } = renderPane(conversation, {
      ...liveOwnerPaneOverrides(conversation, agent),
      modelCatalog,
      formatPath: () => "@abc123/",
    });
    const metadata = container.querySelectorAll<HTMLElement>(
      ".content-header__meta",
    );

    expect(metadata).toHaveLength(1);
    expect(metadata.item(0)).toHaveTextContent(
      "@abc123/ · Friendly Model Name · high",
    );
  });

  test("shows Worker directory, model, effort, and access in one meta line", () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "worker-model-conversation",
      kind: "worker",
      origin: "live",
    };
    const agent: Agent = {
      id: "worker-abc123",
      kind: "worker",
      name: "CWD Worker",
      prompt: "Worker prompt",
      model: "provider-model-id",
      effort: "high",
      status: "Idle",
      origin: "live",
      conversationId: conversation.id,
      parentOwnerId: "owner-abc123",
    };
    const workerRecord: Worker = {
      id: agent.id,
      ownerId: "owner-abc123",
      clientCreateWorkerId: "worker-create",
      name: agent.name,
      task: "Inspect the header",
      prompt: agent.prompt,
      presetId: "implementation-worker",
      model: "provider-model-id",
      effort: agent.effort,
      threadId: "worker-thread",
      workspaceAccess: "read-only",
      status: "Idle",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const modelCatalog: ModelCatalogState = {
      status: "ready",
      models: [
        {
          id: "provider-model-id",
          model: "provider-model-id",
          displayName: "Friendly Model Name",
          description: "Worker model",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "high", description: "Detailed" },
          ],
        },
      ],
    };
    const overrides = liveOwnerPaneOverrides(conversation, agent);
    const project = { ...overrides.project!, workers: [workerRecord] };
    const { container } = renderPane(conversation, {
      ...overrides,
      project,
      modelCatalog,
      worktreePath: "/workspace/worktrees/owner-abc123",
      formatPath: () => "@abc123/",
    });
    const metadata = container.querySelectorAll<HTMLElement>(
      ".content-header__meta",
    );

    expect(metadata).toHaveLength(1);
    expect(metadata.item(0)).toHaveTextContent(
      "@abc123/ · Friendly Model Name · high · read-only",
    );
    expect(screen.queryByText("Workspace: read-only")).not.toBeInTheDocument();
    expect(screen.queryByText(/Project: Live Project/)).not.toBeInTheDocument();
  });

  test("keeps the Worker workspace access fallback in the combined metadata", () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "worker-unconfigured-conversation",
      kind: "worker",
      origin: "live",
    };
    const agent: Agent = {
      id: "worker-abc123",
      kind: "worker",
      name: "CWD Worker",
      prompt: "Worker prompt",
      status: "Idle",
      origin: "live",
      conversationId: conversation.id,
      parentOwnerId: "owner-abc123",
    };
    const overrides = liveOwnerPaneOverrides(conversation, agent);
    const project = { ...overrides.project!, workers: [] };
    const { container } = renderPane(conversation, {
      ...overrides,
      project,
      formatPath: () => "@abc123/",
    });

    expect(container.querySelector(".content-header__meta")).toHaveTextContent(
      "@abc123/ · No model · No effort · workspace-write",
    );
    expect(screen.queryByText(/Project: Live Project/)).not.toBeInTheDocument();
  });

  test("keeps existing no model and no effort labels for an unconfigured Owner", () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-unconfigured-model-conversation",
      kind: "owner",
      origin: "live",
    };
    const agent: Agent = {
      id: "owner-abc123",
      kind: "owner",
      name: "CWD Owner",
      prompt: "Owner prompt",
      status: "Idle",
      origin: "live",
      conversationId: conversation.id,
    };
    const { container } = renderPane(conversation, {
      ...liveOwnerPaneOverrides(conversation, agent),
      formatPath: () => "@abc123/",
    });
    const metadata = container.querySelectorAll<HTMLElement>(
      ".content-header__meta",
    );

    expect(metadata).toHaveLength(1);
    expect(metadata.item(0)).toHaveTextContent(
      "@abc123/ · No model · No effort",
    );
  });

  test("uses the catalog default effort when the Owner has no saved effort", () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-default-effort-conversation",
      kind: "owner",
      origin: "live",
    };
    const agent: Agent = {
      id: "owner-abc123",
      kind: "owner",
      name: "CWD Owner",
      prompt: "Owner prompt",
      model: "provider-model-id",
      status: "Idle",
      origin: "live",
      conversationId: conversation.id,
    };
    const modelCatalog: ModelCatalogState = {
      status: "ready",
      models: [
        {
          id: "provider-model-id",
          model: "provider-model-id",
          displayName: "Friendly Model Name",
          description: "Owner model",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "medium", description: "Balanced" },
          ],
        },
      ],
    };
    const { container } = renderPane(conversation, {
      ...liveOwnerPaneOverrides(conversation, agent),
      modelCatalog,
      formatPath: () => "@abc123/",
    });
    const metadata = container.querySelectorAll<HTMLElement>(
      ".content-header__meta",
    );

    expect(metadata).toHaveLength(1);
    expect(metadata.item(0)).toHaveTextContent(
      "@abc123/ · Friendly Model Name · medium",
    );
  });

  test("does not add Owner model metadata to a group conversation header", () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-group-conversation",
      kind: "group",
      origin: "live",
      participantLabels: ["User", "Owner"],
    };
    const agent: Agent = {
      id: "owner-abc123",
      kind: "owner",
      name: "CWD Owner",
      prompt: "Owner prompt",
      model: "provider-model-id",
      effort: "high",
      status: "Idle",
      origin: "live",
      conversationId: conversation.id,
    };
    const modelCatalog: ModelCatalogState = {
      status: "ready",
      models: [
        {
          id: "provider-model-id",
          model: "provider-model-id",
          displayName: "Friendly Model Name",
          description: "Owner model",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "high", description: "Detailed" },
          ],
        },
      ],
    };
    const { container } = renderPane(conversation, {
      ...liveOwnerPaneOverrides(conversation, agent),
      modelCatalog,
      formatPath: () => "@abc123/",
    });
    const metadata = container.querySelectorAll<HTMLElement>(
      ".content-header__meta",
    );

    expect(metadata).toHaveLength(2);
    expect(metadata.item(0)).toHaveTextContent("@abc123/");
    expect(metadata.item(1)).toHaveTextContent("Participants: User, Owner");
  });

  test("opens Owner settings from the header gear", async () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-conversation",
      kind: "owner",
      origin: "live",
    };
    const agent: Agent = {
      id: "owner-1",
      kind: "owner",
      name: "Owner One",
      prompt: "Owner prompt",
      status: "Idle",
      origin: "live",
      conversationId: conversation.id,
    };
    const onOpenOwnerSettings = vi.fn();
    const user = userEvent.setup();
    renderPane(conversation, {
      ...liveOwnerPaneOverrides(conversation, agent),
      onOpenOwnerSettings,
    });

    expect(
      screen.queryByRole("combobox", { name: "Model" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Owner settings" }));
    expect(onOpenOwnerSettings).toHaveBeenCalledOnce();
  });

  test("ticks from the active turn and retains elapsed time when reopened", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 15, 12, 0));
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-conversation",
      kind: "owner",
      origin: "live",
    };
    const startedAt = new Date(Date.now() - 5 * 60_000 - 30_000).toISOString();
    const agent: Agent = {
      id: "owner-1",
      kind: "owner",
      name: "Owner One",
      prompt: "Owner prompt",
      status: "Running",
      origin: "live",
      conversationId: conversation.id,
      activeTurnId: "turn-1",
      activeTurnStartedAt: startedAt,
    };
    const overrides = liveOwnerPaneOverrides(conversation, agent);
    const view = renderPane(conversation, overrides);

    expect(screen.getByText("Live")).toBeVisible();
    expect(screen.getByText("Working 5m")).toBeVisible();

    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByText("Working 6m")).toBeVisible();

    view.unmount();
    renderPane(conversation, overrides);
    expect(screen.getByText("Working 6m")).toBeVisible();
  });

  test("clears at turn completion and starts a new duration without idle time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 15, 12, 0));
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-conversation",
      kind: "owner",
      origin: "live",
    };
    const agent: Agent = {
      id: "owner-1",
      kind: "owner",
      name: "Owner One",
      prompt: "Owner prompt",
      status: "Running",
      origin: "live",
      conversationId: conversation.id,
      activeTurnId: "turn-1",
      activeTurnStartedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    };
    const overrides = liveOwnerPaneOverrides(conversation, agent);
    const view = renderPane(conversation, overrides);
    expect(screen.getByText("Working 10m")).toBeVisible();

    view.rerender(
      paneElement(
        conversation,
        liveOwnerPaneOverrides(conversation, {
          ...agent,
          status: "Idle",
          activeTurnId: undefined,
          activeTurnStartedAt: undefined,
        }),
      ),
    );
    expect(screen.getByText("Idle")).toBeVisible();
    act(() => vi.advanceTimersByTime(45 * 60_000));

    view.rerender(
      paneElement(
        conversation,
        liveOwnerPaneOverrides(conversation, {
          ...agent,
          status: "Running",
          activeTurnId: "turn-2",
          activeTurnStartedAt: new Date(Date.now()).toISOString(),
        }),
      ),
    );
    expect(screen.getByText("Working 0m")).toBeVisible();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("Working 1m")).toBeVisible();
  });

  test("omits elapsed minutes when the active turn start is unknown", () => {
    const session = { ...buildSession(), status: "Running" as const };
    renderPane(session.conversation, { temporarySession: session });

    expect(screen.getByText("Working")).toBeVisible();
    expect(screen.queryByText(/Working \d+m/)).not.toBeInTheDocument();
  });
});

describe("ConversationPane token usage meter", () => {
  test("hides an in-progress sample when no completed sample is available", () => {
    const sample: ConversationTokenUsageSample = {
      threadId: "thread",
      turnId: "turn-1",
      tokenUsage: {
        total: {
          totalTokens: 92,
          inputTokens: 90,
          cachedInputTokens: 1,
          cacheWriteInputTokens: 0,
          outputTokens: 2,
          reasoningOutputTokens: 0,
        },
        last: {
          totalTokens: 92,
          inputTokens: 90,
          cachedInputTokens: 1,
          cacheWriteInputTokens: 0,
          outputTokens: 2,
          reasoningOutputTokens: 0,
        },
        modelContextWindow: 100,
      },
      receiptTime: "2026-01-01T00:00:00.000Z",
      freshness: "fresh",
    };
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-conversation",
      kind: "owner",
      origin: "live",
      latestTokenUsage: sample,
    };
    const agent: Agent = {
      id: "owner-1",
      kind: "owner",
      name: "Owner One",
      prompt: "Owner prompt",
      status: "Running",
      origin: "live",
      conversationId: conversation.id,
      activeTurnId: sample.turnId,
    };
    const view = renderPane(
      conversation,
      liveOwnerPaneOverrides(conversation, agent),
    );

    expect(screen.getByText("Unknown")).toBeInTheDocument();

    view.rerender(
      paneElement(
        conversation,
        liveOwnerPaneOverrides(conversation, {
          ...agent,
          status: "Idle",
          activeTurnId: undefined,
        }),
      ),
    );
    expect(screen.getByText("90 / 100 tokens (90%)")).toBeInTheDocument();
  });

  test("keeps the completed-turn estimate while an active turn reports samples", () => {
    const sample = (
      turnId: string,
      inputTokens: number,
    ): ConversationTokenUsageSample => ({
      threadId: "thread",
      turnId,
      tokenUsage: {
        total: {
          totalTokens: inputTokens + 2,
          inputTokens,
          cachedInputTokens: 1,
          cacheWriteInputTokens: 0,
          outputTokens: 2,
          reasoningOutputTokens: 0,
        },
        last: {
          totalTokens: inputTokens + 2,
          inputTokens,
          cachedInputTokens: 1,
          cacheWriteInputTokens: 0,
          outputTokens: 2,
          reasoningOutputTokens: 0,
        },
        modelContextWindow: 100,
      },
      receiptTime: "2026-01-01T00:00:00.000Z",
      freshness: "fresh",
    });
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "owner-conversation",
      kind: "owner",
      origin: "live",
      latestTokenUsage: sample("turn-1", 90),
    };
    const idleAgent: Agent = {
      id: "owner-1",
      kind: "owner",
      name: "Owner One",
      prompt: "Owner prompt",
      status: "Idle",
      origin: "live",
      conversationId: conversation.id,
    };
    const view = renderPane(
      conversation,
      liveOwnerPaneOverrides(conversation, idleAgent),
    );

    expect(screen.getByText("90 / 100 tokens (90%)")).toBeInTheDocument();

    const activeConversation = {
      ...conversation,
      latestTokenUsage: sample("turn-2", 180),
    };
    view.rerender(
      paneElement(
        activeConversation,
        liveOwnerPaneOverrides(activeConversation, {
          ...idleAgent,
          status: "Running",
          activeTurnId: "turn-2",
        }),
      ),
    );
    expect(screen.getByText("90 / 100 tokens (90%)")).toBeInTheDocument();
    expect(
      screen.queryByText("180 / 100 tokens (180%)"),
    ).not.toBeInTheDocument();

    view.rerender(
      paneElement(
        activeConversation,
        liveOwnerPaneOverrides(activeConversation, idleAgent),
      ),
    );
    expect(screen.getByText("180 / 100 tokens (180%)")).toBeInTheDocument();
  });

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
        onCompactAgent={() => undefined}
        onOpenOwnerSettings={() => undefined}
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

describe("ConversationPane inline image composer", () => {
  test("keeps Add Image and Send in one footer at a 320px viewport", () => {
    const previousWidth = window.innerWidth;
    const previousHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 320,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 640,
    });
    onTestFinished(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: previousWidth,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: previousHeight,
      });
    });

    const { container } = renderPane(buildSession().conversation, {
      draftState: {
        draft: "Send this message",
        clientUserMessageId: "image-footer-client",
        dispatchMode: "queue",
      },
    });

    const footer = container.querySelector(".composer__footer");
    const attachmentActions = container.querySelector(
      ".composer__attachment-actions",
    );
    const submitActions = container.querySelector(".composer__actions");
    const addImage = screen.getByRole("button", { name: "Add image" });
    const send = screen.getByRole("button", { name: "Send" });

    expect(footer).not.toBeNull();
    expect(footer?.children).toHaveLength(2);
    expect(attachmentActions?.parentElement).toBe(footer);
    expect(submitActions?.parentElement).toBe(footer);
    expect(attachmentActions).toContainElement(addImage);
    expect(submitActions).toContainElement(send);
  });

  test("inserts a picked image at the caret and sends its literal marker offsets", async () => {
    const user = userEvent.setup();
    const onDraftChange = vi.fn();
    const onSendMessage = vi.fn(() => undefined);
    const file = new File(["png bytes"], "sample.png", { type: "image/png" });
    const body = "beforeafter";
    const { container } = renderPane(buildSession().conversation, {
      draftState: {
        draft: body,
        clientUserMessageId: "image-client",
        dispatchMode: "queue",
      },
      onDraftChange,
      onSendMessage,
    });

    const textarea = screen.getByRole("textbox", { name: "Message" });
    (textarea as HTMLTextAreaElement).setSelectionRange(6, 6);
    const addImageButton = screen.getByRole("button", { name: "Add image" });
    expect(addImageButton).toHaveClass(
      "icon-text-button",
      "command-button",
      "command-button--primary",
    );
    expect(
      addImageButton.querySelector(".icon-text-button__icon svg"),
    ).toBeInTheDocument();
    await user.click(addImageButton);
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });

    expect(textarea).toHaveValue("before[Image #1]after");
    expect(onDraftChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        draft: "before[Image #1]after",
        inlineImageDrafts: [
          expect.objectContaining({ placeholder: "[Image #1]", blob: file }),
        ],
      }),
    );

    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(1));
    expect(onSendMessage).toHaveBeenCalledWith({
      body: "before[Image #1]after",
      clientUserMessageId: expect.any(String),
      dispatchMode: "queue",
      inlineImages: [
        {
          reference: {
            id: expect.any(String),
            placeholder: "[Image #1]",
            start: 6,
            end: 16,
          },
          blob: file,
        },
      ],
    });
  });

  test("sends both images and their body marker offsets from one selection", async () => {
    const user = userEvent.setup();
    const onSendMessage = vi.fn(() => undefined);
    const firstFile = new File(["png bytes"], "first.png", {
      type: "image/png",
    });
    const secondFile = new File(["jpeg bytes"], "second.jpg", {
      type: "image/jpeg",
    });
    const { container } = renderPane(buildSession().conversation, {
      draftState: {
        draft: "beforeafter",
        clientUserMessageId: "multi-image-client",
        dispatchMode: "queue",
      },
      onSendMessage,
    });
    const textarea = screen.getByRole("textbox", { name: "Message" });
    (textarea as HTMLTextAreaElement).setSelectionRange(6, 6);
    await user.click(screen.getByRole("button", { name: "Add image" }));
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [firstFile, secondFile] },
    });

    expect(textarea).toHaveValue("before[Image #1][Image #2]after");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(1));
    expect(onSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "before[Image #1][Image #2]after",
        inlineImages: [
          {
            reference: {
              id: expect.any(String),
              placeholder: "[Image #1]",
              start: 6,
              end: 16,
            },
            blob: firstFile,
          },
          {
            reference: {
              id: expect.any(String),
              placeholder: "[Image #2]",
              start: 16,
              end: 26,
            },
            blob: secondFile,
          },
        ],
      }),
    );
  });

  test.each(["drop", "paste"] as const)(
    "inserts an image from %s at the current selection",
    (method) => {
      const file = new File(["png bytes"], "sample.png", {
        type: "image/png",
      });
      const onDraftChange = vi.fn();
      renderPane(buildSession().conversation, {
        draftState: {
          draft: "xy",
          clientUserMessageId: "image-client",
          dispatchMode: "queue",
        },
        onDraftChange,
      });

      const textarea = screen.getByRole("textbox", { name: "Message" });
      (textarea as HTMLTextAreaElement).setSelectionRange(1, 1);
      if (method === "drop") {
        fireEvent.drop(textarea, { dataTransfer: { files: [file] } });
      } else {
        fireEvent.paste(textarea, {
          clipboardData: {
            items: [{ kind: "file", getAsFile: () => file }],
          },
        });
      }

      expect(textarea).toHaveValue("x[Image #1]y");
      expect(onDraftChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          inlineImageDrafts: [
            expect.objectContaining({ placeholder: "[Image #1]", blob: file }),
          ],
        }),
      );
    },
  );

  test("accepts restored image references without a Blob when adding another image", async () => {
    const user = userEvent.setup();
    const file = new File(["png bytes"], "sample.png", { type: "image/png" });
    const onDraftChange = vi.fn();
    const { container } = renderPane(buildSession().conversation, {
      draftState: {
        draft: "[Image #1]",
        clientUserMessageId: "restored-client",
        dispatchMode: "queue",
        inlineImageDrafts: [{ id: "stored-image", placeholder: "[Image #1]" }],
      },
      onDraftChange,
    });

    const textarea = screen.getByRole("textbox", { name: "Message" });
    const insertion = (textarea as HTMLTextAreaElement).value.length;
    (textarea as HTMLTextAreaElement).setSelectionRange(insertion, insertion);
    await user.click(screen.getByRole("button", { name: "Add image" }));
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });

    expect(textarea).toHaveValue("[Image #1][Image #2]");
    expect(onDraftChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        inlineImageDrafts: [
          { id: "stored-image", placeholder: "[Image #1]" },
          expect.objectContaining({ placeholder: "[Image #2]", blob: file }),
        ],
      }),
    );
  });
});

describe("ConversationPane dispatch controls", () => {
  test.each(["owner", "worker"] as const)(
    "appends a text draft to the published turn for a %s",
    async (kind) => {
      const user = userEvent.setup();
      const conversation: Conversation = {
        ...buildSession().conversation,
        id: `${kind}-append-conversation`,
        kind,
        origin: "live",
      };
      const agent: Agent = {
        id: `${kind}-append-agent`,
        kind,
        name: kind === "owner" ? "Owner" : "Worker",
        prompt: "",
        status: "Running",
        origin: "live",
        conversationId: conversation.id,
        activeTurnId: "append-turn-1",
        appendableTurnId: "append-turn-1",
      };
      const onSendMessage = vi.fn(async () => "queued" as const);

      renderPane(conversation, {
        ...liveOwnerPaneOverrides(conversation, agent),
        draftState: {
          draft: "Follow up after this response",
          clientUserMessageId: `${kind}-append-client`,
          dispatchMode: "steer",
        },
        liveSendPhase: {
          phase: "requesting",
          clientUserMessageId: `${kind}-first-client`,
          body: "First request still waiting",
        },
        onSendMessage,
      });

      const append = screen.getByRole("button", { name: "Append next" });
      expect(append).toBeEnabled();
      expect(append).toHaveAttribute(
        "title",
        "Send with the next model request, or queue if no request follows.",
      );
      expect(
        screen.getByText(/Append sends text with the next model request/),
      ).toBeInTheDocument();
      await user.click(append);

      await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(1));
      expect(onSendMessage).toHaveBeenCalledWith({
        body: "Follow up after this response",
        clientUserMessageId: `${kind}-append-client`,
        dispatchMode: "queue",
        appendToTurnId: "append-turn-1",
      });
    },
  );

  test("does not expose append without a published turn or in a temporary session", () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "append-availability-conversation",
      kind: "owner",
      origin: "live",
    };
    const agent: Agent = {
      id: "append-availability-agent",
      kind: "owner",
      name: "Owner",
      prompt: "",
      status: "Running",
      origin: "live",
      conversationId: conversation.id,
    };

    const withoutCapability = renderPane(conversation, {
      ...liveOwnerPaneOverrides(conversation, agent),
      draftState: {
        draft: "No capability",
        clientUserMessageId: "no-capability-client",
        dispatchMode: "queue",
      },
    });
    expect(
      screen.queryByRole("button", { name: "Append next" }),
    ).not.toBeInTheDocument();

    withoutCapability.unmount();
    renderPane(conversation, {
      ...liveOwnerPaneOverrides(conversation, agent),
      agent: { ...agent, appendableTurnId: "temporary-must-not-use" },
      temporarySession: buildSession(),
      draftState: {
        draft: "Temporary session draft",
        clientUserMessageId: "temporary-draft-client",
        dispatchMode: "queue",
      },
    });
    expect(
      screen.queryByRole("button", { name: "Append next" }),
    ).not.toBeInTheDocument();
  });

  test("keeps image attachments on regular send and disables text-only append", async () => {
    const user = userEvent.setup();
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "append-images-conversation",
      kind: "owner",
      origin: "live",
    };
    const agent: Agent = {
      id: "append-images-agent",
      kind: "owner",
      name: "Owner",
      prompt: "",
      status: "Running",
      origin: "live",
      conversationId: conversation.id,
      appendableTurnId: "append-images-turn",
    };
    const onSendMessage = vi.fn(() => undefined);
    const file = new File(["png bytes"], "append.png", { type: "image/png" });
    const { container } = renderPane(conversation, {
      ...liveOwnerPaneOverrides(conversation, agent),
      draftState: {
        draft: "Text with image",
        clientUserMessageId: "append-image-client",
        dispatchMode: "queue",
      },
      onSendMessage,
    });

    const composer = screen.getByRole("textbox", { name: "Message" });
    (composer as HTMLTextAreaElement).setSelectionRange(
      (composer as HTMLTextAreaElement).value.length,
      (composer as HTMLTextAreaElement).value.length,
    );
    await user.click(screen.getByRole("button", { name: "Add image" }));
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    const append = screen.getByRole("button", { name: "Append next" });
    expect(append).toBeDisabled();
    await user.click(append);
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(composer).toHaveValue("Text with image[Image #1]");
    expect(screen.getByText("1 image attached")).toBeInTheDocument();
  });

  test("places the queue drawer above the token estimate and message input", () => {
    const conversation: Conversation = {
      ...buildSession().conversation,
      timelineItems: [queuedUserMessage("queue-above-input", "Queued work")],
    };
    const { container } = renderPane(conversation);

    const queue = screen.getByRole("region", { name: "Queued messages" });
    const estimate = container.querySelector(".composer__token-usage");
    const input = screen.getByRole("textbox", { name: "Message" });
    expect(estimate).not.toBeNull();
    expect(
      queue.compareDocumentPosition(estimate!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      estimate!.compareDocumentPosition(input) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("applies Composer send blocking to async-choice Queue, Steer, and Steer All", async () => {
    const activeTurnId = "blocked-async-choice-turn";
    const conversation: Conversation = {
      ...buildSession().conversation,
      id: "blocked-async-choice-conversation",
      kind: "owner",
      origin: "live",
      messages: [
        queuedUserMessage("queued-before-question", "Earlier queued work"),
        {
          id: "blocked-async-choice-message",
          authorKind: "owner",
          authorLabel: "Owner",
          kind: "message",
          body: "Choose the next action",
          createdAt: "2026-01-01T00:00:00.000Z",
          deliveryStatus: "sent",
          turnId: activeTurnId,
          asyncQuestions: [
            {
              id: "blocked-async-choice-question",
              title: "Choose the next action",
              options: ["Continue"],
            },
          ],
        },
      ],
    };
    const agent: Agent = {
      id: "owner-blocked",
      kind: "owner",
      name: "Owner",
      prompt: "",
      status: "Running",
      origin: "live",
      conversationId: conversation.id,
      activeTurnId,
    };
    renderPane(conversation, {
      ...liveOwnerPaneOverrides(conversation, agent),
      onSubmitAsyncChoice: async () => undefined,
      onSteerQueuedMessages: async () => true,
      projectClosePending: true,
    });

    const question = await screen.findByRole("article", {
      name: "Choose the next action",
    });
    expect(
      within(question).getByRole("button", { name: "Queue" }),
    ).toBeDisabled();
    expect(
      within(question).getByRole("button", { name: "Steer" }),
    ).toBeDisabled();
    expect(
      within(question).getByRole("button", { name: "Steer All" }),
    ).toBeDisabled();
  });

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

  test("submits active turns with the clicked mode and bare Enter", async () => {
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
    expect(screen.getByRole("button", { name: "Steer All" })).toBeDisabled();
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
    const previousSendCount = onSendMessage.mock.calls.length;
    await user.keyboard("{Enter}");
    expect(onSendMessage).toHaveBeenCalledTimes(previousSendCount + 1);
    expect(onSendMessage).toHaveBeenLastCalledWith({
      body: "Active message",
      clientUserMessageId: "active-client",
      dispatchMode: "queue",
    });
    const textarea = screen.getByRole("textbox", { name: "Message" });
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(textarea).toHaveValue("Active message\n"));
    expect(onSendMessage).toHaveBeenCalledTimes(previousSendCount + 1);
  });

  test("shows idle Send and uses bare Enter for keyboard submit", async () => {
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
    const previousSendCount = onSendMessage.mock.calls.length;
    const textarea = screen.getByRole("textbox", { name: "Message" });
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(textarea).toHaveValue("Idle message\n"));
    expect(onSendMessage).toHaveBeenCalledTimes(previousSendCount);
  });

  test("inserts Ctrl+Enter at the caret, replaces a selection, and ignores IME Enter", async () => {
    const onSendMessage = vi.fn(() => undefined);
    const onDraftChange = vi.fn();

    renderPane(buildSession().conversation, {
      draftState: {
        draft: "one two",
        clientUserMessageId: "caret-client",
        dispatchMode: "queue",
      },
      onSendMessage,
      onDraftChange,
    });

    const textarea = screen.getByRole("textbox", { name: "Message" });
    (textarea as HTMLTextAreaElement).setSelectionRange(4, 7);
    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(textarea).toHaveValue("one \n"));
    expect(onDraftChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ draft: "one \n" }),
    );
    expect((textarea as HTMLTextAreaElement).selectionStart).toBe(5);
    expect((textarea as HTMLTextAreaElement).selectionEnd).toBe(5);
    expect(onSendMessage).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, {
      key: "Enter",
      keyCode: 229,
      isComposing: true,
    });
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("one \n");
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
    expect(screen.getByRole("button", { name: "Steer All" })).toBeDisabled();
  });

  test("Steer All steers the queue before sending the draft with its image references", async () => {
    const user = userEvent.setup();
    const session = { ...buildSession(), status: "Running" as const };
    const conversation: Conversation = {
      ...session.conversation,
      timelineItems: [
        queuedUserMessage("queued-before-draft", "Earlier message"),
      ],
    };
    const image = new File(["png bytes"], "sample.png", { type: "image/png" });
    const onSteerQueuedMessages = vi.fn(async () => true);
    const onSendMessage = vi.fn(async () => "accepted" as const);
    const onClearDraftIfCurrent = vi.fn();

    renderPane(conversation, {
      temporarySession: session,
      draftState: {
        draft: "Draft [Image #1]",
        clientUserMessageId: "steer-all-draft",
        dispatchMode: "queue",
        inlineImageDrafts: [
          { id: "draft-image", placeholder: "[Image #1]", blob: image },
        ],
      },
      onSteerQueuedMessages,
      onSendMessage,
      onClearDraftIfCurrent,
    });

    await user.click(screen.getByRole("button", { name: "Steer All" }));

    await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(1));
    expect(onSteerQueuedMessages).toHaveBeenCalledExactlyOnceWith({
      kind: "temporary-session",
      id: session.id,
    });
    expect(onSteerQueuedMessages.mock.invocationCallOrder[0]).toBeLessThan(
      onSendMessage.mock.invocationCallOrder[0]!,
    );
    expect(onSendMessage).toHaveBeenCalledWith({
      body: "Draft [Image #1]",
      clientUserMessageId: "steer-all-draft",
      dispatchMode: "steer",
      inlineImages: [
        {
          reference: {
            id: "draft-image",
            placeholder: "[Image #1]",
            start: 6,
            end: 16,
          },
          blob: image,
        },
      ],
    });
    expect(onClearDraftIfCurrent).toHaveBeenCalledWith({
      clientUserMessageId: "steer-all-draft",
      body: "Draft [Image #1]",
    });
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  });

  test("Steer All sends only the queue when the draft is empty", async () => {
    const user = userEvent.setup();
    const session = { ...buildSession(), status: "Running" as const };
    const conversation: Conversation = {
      ...session.conversation,
      timelineItems: [queuedUserMessage("queue-only", "Queue only")],
    };
    const onSteerQueuedMessages = vi.fn(async () => undefined);
    const onSendMessage = vi.fn(async () => "accepted" as const);

    renderPane(conversation, {
      temporarySession: session,
      draftState: {
        draft: "  ",
        clientUserMessageId: "empty-draft",
        dispatchMode: "queue",
      },
      onSteerQueuedMessages,
      onSendMessage,
    });

    expect(screen.getByRole("button", { name: "Steer All" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Steer All" }));

    await waitFor(() =>
      expect(onSteerQueuedMessages).toHaveBeenCalledExactlyOnceWith({
        kind: "temporary-session",
        id: session.id,
      }),
    );
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  test("Steer All retains the draft when queue steering fails", async () => {
    const user = userEvent.setup();
    const session = { ...buildSession(), status: "Running" as const };
    const conversation: Conversation = {
      ...session.conversation,
      timelineItems: [queuedUserMessage("queue-failure", "Queue failure")],
    };
    const onSteerQueuedMessages = vi.fn(async () => false);
    const onSendMessage = vi.fn(async () => "accepted" as const);
    const onClearDraftIfCurrent = vi.fn();

    renderPane(conversation, {
      temporarySession: session,
      draftState: {
        draft: "Keep this draft",
        clientUserMessageId: "retained-steer-all-draft",
        dispatchMode: "queue",
      },
      onSteerQueuedMessages,
      onSendMessage,
      onClearDraftIfCurrent,
    });

    await user.click(screen.getByRole("button", { name: "Steer All" }));

    await waitFor(() =>
      expect(onSteerQueuedMessages).toHaveBeenCalledExactlyOnceWith({
        kind: "temporary-session",
        id: session.id,
      }),
    );
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(onClearDraftIfCurrent).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Keep this draft",
    );
  });

  test("Steer All retains the draft when its normal send fails", async () => {
    const user = userEvent.setup();
    const session = { ...buildSession(), status: "Running" as const };
    const conversation: Conversation = {
      ...session.conversation,
      timelineItems: [queuedUserMessage("queue-before-send-failure", "Queued")],
    };
    const onSteerQueuedMessages = vi.fn(async () => true);
    const onSendMessage = vi
      .fn()
      .mockRejectedValue(new Error("Draft send rejected"));

    renderPane(conversation, {
      temporarySession: session,
      draftState: {
        draft: "Retain after send failure",
        clientUserMessageId: "send-failure-draft",
        dispatchMode: "queue",
      },
      onSteerQueuedMessages,
      onSendMessage,
    });

    await user.click(screen.getByRole("button", { name: "Steer All" }));

    await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Retain after send failure",
    );
  });
});
