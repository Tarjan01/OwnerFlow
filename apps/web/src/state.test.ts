import { getPresetById } from "./agentCatalog";
import type { AppState, DeliveryStatus, OwnerRequest, Project } from "./domain";
import { appReducer, createInitialState } from "./state";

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
