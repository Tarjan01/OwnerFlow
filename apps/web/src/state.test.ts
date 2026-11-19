import { getPresetById } from "./agentCatalog";
import type {
  AppState,
  BrowserState,
  DeliveryStatus,
  OwnerRequest,
  Project,
} from "./domain";
import { appReducer, createInitialState } from "./state";
import { applyCoordinatorEvent } from "@ownerflow/shared";

function getProject(state: AppState, projectId: string): Project {
  const project = state.projects.find((entry) => entry.id === projectId);

  expect(project).toBeDefined();

  return project as Project;
}

function collectDeliveryStatuses(state: AppState): DeliveryStatus[] {
  return state.projects.flatMap((project) =>
    project.conversations.flatMap((conversation) =>
      conversation.messages.map((message) => message.deliveryStatus),
    ),
  );
}

describe("app reducer", () => {
  test("creates an Owner from a built-in preset and stores the resolved prompt", () => {
    const preset = getPresetById("owner", "frontend-owner");

    expect(preset).toBeDefined();

    let state = createInitialState();
    state = appReducer(state, {
      type: "createPreviewProject",
      repoPath: "/demo/repositories/atlas-preview",
      projectName: "Atlas Preview",
    });

    const projectId = state.activeProjectId;
    state = appReducer(state, {
      type: "addOwner",
      projectId,
      presetId: preset?.id,
      name: preset?.name ?? "",
      prompt: preset?.prompt ?? "",
    });

    const project = getProject(state, projectId);

    expect(project.agents).toHaveLength(1);
    expect(project.agents[0]).toMatchObject({
      kind: "owner",
      name: preset?.name,
      prompt: preset?.prompt,
      presetId: preset?.id,
    });
  });

  test("a direct user message supersedes a waiting Worker request and resumes the Worker", () => {
    const state = appReducer(createInitialState(), {
      type: "appendMessage",
      projectId: "project-acme-console",
      conversationId: "conversation-review-worker",
      body: "Resume with the local decision.",
    });
    const project = getProject(state, "project-acme-console");

    expect(
      project.agents.find((agent) => agent.id === "review-worker-agent")
        ?.status,
    ).toBe("Active");
    expect(
      project.ownerRequests.find(
        (request) => request.id === "request-review-worker",
      )?.status,
    ).toBe("superseded");
    expect(
      project.ownerRequests.find(
        (request) => request.id === "request-research-worker",
      )?.status,
    ).toBe("processing");
  });

  test("interrupting a waiting Worker cancels its pending request", () => {
    const state = appReducer(createInitialState(), {
      type: "interruptAgent",
      projectId: "project-acme-console",
      agentId: "review-worker-agent",
    });
    const project = getProject(state, "project-acme-console");

    expect(
      project.agents.find((agent) => agent.id === "review-worker-agent")
        ?.status,
    ).toBe("Interrupted");
    expect(
      project.ownerRequests.find(
        (request) => request.id === "request-review-worker",
      )?.status,
    ).toBe("cancelled");
    expect(
      project.ownerRequests.find(
        (request) => request.id === "request-research-worker",
      )?.status,
    ).toBe("processing");
  });

  test("updates only the current request when a Worker has terminal history", () => {
    const initialState = createInitialState();
    const initialProject = getProject(initialState, "project-acme-console");
    const reviewRequest = initialProject.ownerRequests.find(
      (request) => request.id === "request-review-worker",
    );

    expect(reviewRequest).toBeDefined();

    if (!reviewRequest) {
      return;
    }

    const repeatedRequests: OwnerRequest[] = [
      { ...reviewRequest, id: "request-review-answered", status: "answered" },
      { ...reviewRequest, id: "request-review-cancelled", status: "cancelled" },
      {
        ...reviewRequest,
        id: "request-review-superseded",
        status: "superseded",
      },
      { ...reviewRequest, id: "request-review-current", status: "processing" },
      ...initialProject.ownerRequests.filter(
        (request) => request.workerId !== reviewRequest.workerId,
      ),
    ];
    const repeatedState: AppState = {
      ...initialState,
      projects: initialState.projects.map((project) =>
        project.id === initialProject.id
          ? { ...project, ownerRequests: repeatedRequests }
          : project,
      ),
    };

    const nextState = appReducer(repeatedState, {
      type: "appendMessage",
      projectId: initialProject.id,
      conversationId: "conversation-review-worker",
      body: "Use the current decision.",
    });
    const nextProject = getProject(nextState, initialProject.id);

    expect(
      nextProject.ownerRequests.find(
        (request) => request.id === "request-review-answered",
      )?.status,
    ).toBe("answered");
    expect(
      nextProject.ownerRequests.find(
        (request) => request.id === "request-review-cancelled",
      )?.status,
    ).toBe("cancelled");
    expect(
      nextProject.ownerRequests.find(
        (request) => request.id === "request-review-superseded",
      )?.status,
    ).toBe("superseded");
    expect(
      nextProject.ownerRequests.find(
        (request) => request.id === "request-review-current",
      )?.status,
    ).toBe("superseded");
    expect(
      nextProject.ownerRequests.find(
        (request) => request.id === "request-research-worker",
      )?.status,
    ).toBe("processing");
  });

  test("no fixture or local preview reducer path renders Sent", () => {
    let state = createInitialState();
    state = appReducer(state, {
      type: "appendMessage",
      projectId: "project-acme-console",
      conversationId: "conversation-review-worker",
      body: "Resume with the local decision.",
    });
    state = appReducer(state, {
      type: "interruptAgent",
      projectId: "project-acme-console",
      agentId: "research-worker-agent",
    });

    const statuses = collectDeliveryStatuses(state);

    expect(statuses).toContain("sample");
    expect(statuses).toContain("not-sent");
    expect(statuses).not.toContain("sent");
  });

  test("Owner queue data does not append a Worker transcript to the Owner conversation", () => {
    const initialState = createInitialState();
    const initialProject = getProject(initialState, "project-acme-console");
    const ownerConversation = initialProject.conversations.find(
      (conversation) => conversation.id === "conversation-frontend-owner",
    );
    const workerConversation = initialProject.conversations.find(
      (conversation) => conversation.id === "conversation-review-worker",
    );

    expect(ownerConversation).toBeDefined();
    expect(workerConversation).toBeDefined();

    const workerTranscript = workerConversation?.messages.at(-1)?.body ?? "";

    expect(
      ownerConversation?.messages.map((message) => message.body),
    ).not.toContain(workerTranscript);

    const nextState = appReducer(initialState, {
      type: "appendMessage",
      projectId: "project-acme-console",
      conversationId: "conversation-review-worker",
      body: "Resume with the local decision.",
    });
    const nextProject = getProject(nextState, "project-acme-console");
    const nextOwnerConversation = nextProject.conversations.find(
      (conversation) => conversation.id === "conversation-frontend-owner",
    );

    expect(nextOwnerConversation?.messages).toHaveLength(
      ownerConversation?.messages.length ?? 0,
    );
    expect(
      nextOwnerConversation?.messages.map((message) => message.body),
    ).not.toContain(workerTranscript);
  });
});

describe("coordinator timeline reconciliation", () => {
  test("appends text deltas to only the addressed live message", () => {
    const assistantMessage = {
      id: "assistant-message",
      kind: "message" as const,
      authorKind: "owner" as const,
      authorLabel: "Owner",
      body: "Hello",
      createdAt: "2026-01-01T00:00:00.000Z",
      deliveryStatus: "sent" as const,
    };
    const conversation = {
      id: "conversation",
      kind: "owner" as const,
      title: "Owner",
      origin: "live" as const,
      messages: [assistantMessage],
      timelineItems: [assistantMessage],
    };
    let state: BrowserState = {
      revision: 0,
      runtime: { status: "ready", message: "Ready" },
      activeProjectId: "project",
      projects: [
        {
          id: "project",
          name: "Project",
          repoPath: "/project",
          origin: "live",
          badge: "Live",
          selection: { kind: "conversation", conversationId: "conversation" },
          memory: [],
          expandedFolderIds: [],
          conversations: [conversation],
          agents: [],
          ownerRequests: [],
        },
      ],
      temporarySessions: [
        {
          id: "session",
          title: "Temporary",
          threadId: "temporary-thread",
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
            ...conversation,
            id: "temporary-conversation",
            kind: "temporary",
            title: "Temporary",
          },
        },
      ],
    };

    state = applyCoordinatorEvent(state, {
      revision: 1,
      type: "timeline.delta",
      projectId: "project",
      conversationId: "conversation",
      itemId: "assistant-message",
      delta: " world",
    });
    state = applyCoordinatorEvent(state, {
      revision: 2,
      type: "timeline.delta",
      sessionId: "session",
      conversationId: "temporary-conversation",
      itemId: "assistant-message",
      delta: " again",
    });

    expect(state.projects[0]?.conversations[0]?.messages[0]?.body).toBe(
      "Hello world",
    );
    expect(state.temporarySessions?.[0]?.conversation.messages[0]?.body).toBe(
      "Hello again",
    );
  });

  test("keeps queued messages visible at the end as stream events arrive", () => {
    const baseConversation = {
      id: "conversation",
      kind: "owner" as const,
      title: "Owner",
      origin: "live" as const,
      messages: [],
      timelineItems: [
        {
          id: "assistant-1",
          kind: "message" as const,
          authorKind: "owner" as const,
          authorLabel: "Owner",
          body: "Working",
          createdAt: "2026-01-01T00:00:00.000Z",
          deliveryStatus: "sent" as const,
        },
      ],
    };
    const state: BrowserState = {
      revision: 0,
      runtime: { status: "ready" as const, message: "Ready" },
      activeProjectId: "project",
      projects: [
        {
          id: "project",
          name: "Project",
          repoPath: "/project",
          origin: "live" as const,
          badge: "Live" as const,
          selection: {
            kind: "conversation" as const,
            conversationId: "conversation",
          },
          memory: [],
          expandedFolderIds: [],
          conversations: [baseConversation],
          agents: [],
          ownerRequests: [],
        },
      ],
      temporarySessions: [],
    };
    const queued = {
      id: "queued-1",
      kind: "message" as const,
      authorKind: "user" as const,
      authorLabel: "User",
      body: "Queue me",
      createdAt: "2026-01-01T00:00:01.000Z",
      deliveryStatus: "queued" as const,
      clientUserMessageId: "queued-1",
      dispatchMode: "queue" as const,
    };
    const streamed = {
      id: "assistant-2",
      kind: "activity" as const,
      activityType: "reasoning" as const,
      title: "Reasoning",
      body: "More output",
    };
    const withQueued = applyCoordinatorEvent(state, {
      revision: 1,
      type: "timeline.upserted",
      projectId: "project",
      conversationId: "conversation",
      item: queued,
    });
    const withStream = applyCoordinatorEvent(withQueued, {
      revision: 2,
      type: "timeline.upserted",
      projectId: "project",
      conversationId: "conversation",
      item: streamed,
    });
    const items = withStream.projects[0]?.conversations[0]?.timelineItems ?? [];
    expect(items.map((item) => item.id)).toEqual([
      "assistant-1",
      "assistant-2",
      "queued-1",
    ]);
  });
});

describe("coordinator token usage events", () => {
  test("updates only the addressed conversation and clears it with null", () => {
    const sample = {
      threadId: "owner-thread",
      turnId: "turn-1",
      tokenUsage: {
        total: {
          totalTokens: 20,
          inputTokens: 10,
          cachedInputTokens: 2,
          cacheWriteInputTokens: 1,
          outputTokens: 8,
          reasoningOutputTokens: 1,
        },
        last: {
          totalTokens: 10,
          inputTokens: 6,
          cachedInputTokens: 2,
          cacheWriteInputTokens: 0,
          outputTokens: 3,
          reasoningOutputTokens: 1,
        },
        modelContextWindow: null,
      },
      receiptTime: "2026-01-01T00:00:00.000Z",
      freshness: "fresh" as const,
    };
    const conversation = {
      id: "conversation",
      kind: "owner" as const,
      title: "Owner",
      origin: "live" as const,
      messages: [],
    };
    const otherConversation = {
      ...conversation,
      id: "other-conversation",
    };
    const state: BrowserState = {
      revision: 0,
      runtime: { status: "ready", message: "Ready" },
      activeProjectId: "project",
      projects: [
        {
          id: "project",
          name: "Project",
          repoPath: "/project",
          origin: "live",
          badge: "Live",
          selection: { kind: "conversation", conversationId: conversation.id },
          memory: [],
          expandedFolderIds: [],
          conversations: [conversation, otherConversation],
          agents: [],
          ownerRequests: [],
        },
      ],
      temporarySessions: [],
    };

    const updated = applyCoordinatorEvent(state, {
      revision: 1,
      type: "conversation.tokenUsage.changed",
      projectId: "project",
      conversationId: "conversation",
      latestTokenUsage: sample,
    });
    expect(updated.projects[0]?.conversations[0]?.latestTokenUsage).toEqual(
      sample,
    );
    expect(updated.projects[0]?.conversations[1]?.latestTokenUsage).toBe(
      undefined,
    );

    const cleared = applyCoordinatorEvent(updated, {
      revision: 2,
      type: "conversation.tokenUsage.changed",
      projectId: "project",
      conversationId: "conversation",
      latestTokenUsage: null,
    });
    expect(cleared.projects[0]?.conversations[0]?.latestTokenUsage).toBe(
      undefined,
    );
  });

  test("routes temporary token usage by session and conversation", () => {
    const sample = {
      threadId: "temporary-thread",
      turnId: "turn-1",
      tokenUsage: {
        total: {
          totalTokens: 2,
          inputTokens: 1,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 1,
          reasoningOutputTokens: 0,
        },
        last: {
          totalTokens: 2,
          inputTokens: 1,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 1,
          reasoningOutputTokens: 0,
        },
        modelContextWindow: 100,
      },
      receiptTime: "2026-01-01T00:00:00.000Z",
      freshness: "last-known" as const,
    };
    const state: BrowserState = {
      revision: 0,
      runtime: { status: "ready", message: "Ready" },
      activeProjectId: "",
      projects: [],
      temporarySessions: [
        {
          id: "session",
          title: "Temporary",
          threadId: "temporary-thread",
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
            id: "temporary-conversation",
            kind: "temporary",
            title: "Temporary",
            origin: "live",
            messages: [],
          },
        },
      ],
    };

    const updated = applyCoordinatorEvent(state, {
      revision: 1,
      type: "conversation.tokenUsage.changed",
      sessionId: "session",
      conversationId: "temporary-conversation",
      latestTokenUsage: sample,
    });
    expect(
      updated.temporarySessions?.[0]?.conversation.latestTokenUsage,
    ).toEqual(sample);
  });
});
