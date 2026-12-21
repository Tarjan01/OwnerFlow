import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CoordinatorApiError,
  compactWorker,
  conversationMessageImageUrl,
  createOwner,
  fetchConversationTimeline,
  fetchCoordinatorState,
  fetchCoordinatorSettings,
  fetchOwnerTodos,
  updateOwnerTodo,
  fetchOwnerCheckoutChanges,
  fetchProjectTextReferenceContent,
  reportWorkerApprovalRender,
  repairCoordinatorRecovery,
  openCoordinatorEventStream,
  revertOwnerConversation,
  retryQueuedMessage,
  removeQueuedMessage,
  resendAcceptedMessage,
  sendMessage,
  steerQueuedMessages,
  uploadConversationMessageImage,
} from "./coordinator";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Coordinator HTTP client", () => {
  test("scopes author Steer by project and keeps unfiltered Steer All compatible", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      steerQueuedMessages(
        { kind: "worker", id: "worker/1", projectId: "project-a" },
        { kind: "worker", workerId: "worker-2" },
      ),
    ).resolves.toEqual([]);
    await expect(
      steerQueuedMessages({ kind: "temporary-session", id: "session/1" }),
    ).resolves.toEqual([]);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/workers/worker%2F1/messages/steer-queue",
      {
        method: "POST",
        headers: {
          "x-ownerflow-activity-details": "lazy",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          projectId: "project-a",
          author: { kind: "worker", workerId: "worker-2" },
        }),
      },
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/temporary-sessions/session%2F1/messages/steer-queue",
      {
        method: "POST",
        headers: {
          "x-ownerflow-activity-details": "lazy",
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
  });

  test("scopes Owner and Worker queue actions by project and keeps session targets", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    const target = {
      kind: "owner",
      id: "owner/1",
      projectId: "project-a",
    } as const;
    await retryQueuedMessage(target, "retry-message");
    await removeQueuedMessage(target, "remove-message");
    await resendAcceptedMessage(target, "resend-message");
    await retryQueuedMessage(
      { kind: "worker", id: "worker/1", projectId: "project-a" },
      "worker-message",
    );
    await retryQueuedMessage(
      { kind: "temporary-session", id: "session/1" },
      "session-message",
    );

    for (const [index, action] of [
      [0, "retry"],
      [1, "remove"],
      [2, "resend"],
    ] as const) {
      expect(fetchMock).toHaveBeenNthCalledWith(
        index + 1,
        `/api/owners/owner%2F1/messages/${action}-message/${action}`,
        {
          method: "POST",
          headers: {
            "x-ownerflow-activity-details": "lazy",
            "content-type": "application/json",
          },
          body: JSON.stringify({ projectId: "project-a" }),
        },
      );
    }
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/workers/worker%2F1/messages/worker-message/retry",
      {
        method: "POST",
        headers: {
          "x-ownerflow-activity-details": "lazy",
          "content-type": "application/json",
        },
        body: JSON.stringify({ projectId: "project-a" }),
      },
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/temporary-sessions/session%2F1/messages/session-message/retry",
      {
        method: "POST",
        headers: { "x-ownerflow-activity-details": "lazy" },
        body: undefined,
      },
    );
  });

  test("loads and updates Owner To-dos through the owner scoped routes", async () => {
    const listResponse = {
      status: "succeeded" as const,
      operation: "todo_list" as const,
      items: [],
    };
    const updateResponse = {
      status: "succeeded" as const,
      operation: "todo_update" as const,
      id: 7,
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => listResponse })
      .mockResolvedValueOnce({ ok: true, json: async () => updateResponse });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchOwnerTodos("owner/1")).resolves.toEqual(listResponse);
    await expect(
      updateOwnerTodo("owner/1", 7, {
        title: "Updated title",
        status: "in_progress",
      }),
    ).resolves.toEqual(updateResponse);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/owners/owner%2F1/todos",
      { headers: { "x-ownerflow-activity-details": "lazy" } },
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/owners/owner%2F1/todos/7",
      {
        method: "PATCH",
        headers: {
          "x-ownerflow-activity-details": "lazy",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Updated title",
          status: "in_progress",
        }),
      },
    );
  });

  test("scopes Owner To-do requests by project query", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    await fetchOwnerTodos("owner/1", "project/a");
    await updateOwnerTodo(
      "owner/1",
      7,
      { title: "Scoped title", status: "in_progress" },
      "project/a",
    );

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/owners/owner%2F1/todos?projectId=project%2Fa",
      { headers: { "x-ownerflow-activity-details": "lazy" } },
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/owners/owner%2F1/todos/7?projectId=project%2Fa",
      {
        method: "PATCH",
        headers: {
          "x-ownerflow-activity-details": "lazy",
          "content-type": "application/json",
        },
        body: JSON.stringify({ title: "Scoped title", status: "in_progress" }),
      },
    );
  });

  test("posts Worker compaction through the Worker route", async () => {
    const response = {
      accepted: true,
      ownerId: "worker/1",
      threadId: "thread-worker-1",
      clientCompactionId: "compact-worker-1",
    };
    const request = { clientCompactionId: "compact-worker-1" };
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => response });
    vi.stubGlobal("fetch", fetchMock);

    await expect(compactWorker("worker/1", request)).resolves.toEqual(response);
    expect(fetchMock).toHaveBeenCalledWith("/api/workers/worker%2F1/compact", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ownerflow-activity-details": "lazy",
      },
      body: JSON.stringify(request),
    });
  });

  test("uploads a conversation image as raw Blob data to its scoped route", async () => {
    const response = {
      id: "image-1",
      mediaType: "image/png",
      byteSize: 3,
    };
    const blob = new Blob(["png"], { type: "image/png" });
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => response });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      uploadConversationMessageImage("conversation/1", "image/1", blob),
    ).resolves.toEqual(response);
    expect(conversationMessageImageUrl("conversation/1", "image/1")).toBe(
      "/api/conversations/conversation%2F1/images/image%2F1",
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/conversations/conversation%2F1/images/image%2F1",
      {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: blob,
      },
    );
  });

  test("posts direct-checkout Owner creation through the existing endpoint", async () => {
    const request = {
      clientCreateOwnerId: "create-owner-1",
      model: "gpt-5",
      name: "Owner A",
      prompt: "Inspect changes",
      worktree: { kind: "source" as const },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    await expect(createOwner("project/1", request)).resolves.toEqual({});
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/project%2F1/owners", {
      method: "POST",
      headers: {
        "x-ownerflow-activity-details": "lazy",
        "content-type": "application/json",
      },
      body: JSON.stringify(request),
    });
  });

  test("reads project checkout Changes from the source Owner endpoint", async () => {
    const response = {
      baselineHead: "created-head",
      currentHead: "current-head",
      diff: "diff --git a/file.txt b/file.txt",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => response });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchOwnerCheckoutChanges("project/1", "owner/1"),
    ).resolves.toEqual(response);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/project%2F1/git/owners/owner%2F1/changes",
      { headers: { "x-ownerflow-activity-details": "lazy" } },
    );
  });

  test("reads an absolute text reference and forwards size confirmation", async () => {
    const confirmation = {
      confirmationRequired: true as const,
      path: "/tmp/notes for review.md",
      sizeBytes: 1_000_001,
      modifiedAt: "2026-12-22T10:11:12.000Z",
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => "application/json; charset=utf-8" },
      json: async () => confirmation,
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchProjectTextReferenceContent("project-1", {
        path: confirmation.path,
        confirmedSizeBytes: confirmation.sizeBytes,
      }),
    ).resolves.toEqual({ kind: "confirmation-required", confirmation });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/project-1/resources/text?path=%2Ftmp%2Fnotes+for+review.md&confirmedSizeBytes=1000001",
      { headers: { "x-ownerflow-activity-details": "lazy" } },
    );
  });

  test("posts the scoped Owner conversation revert request", async () => {
    const request = {
      conversationId: "conversation-1",
      threadId: "thread-1",
      clientUserMessageId: "message-1",
    };
    const response = {
      accepted: true,
      ...request,
      beforeTurnId: "turn-1",
      restoredInput: "Original input",
      revision: 12,
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => response });
    vi.stubGlobal("fetch", fetchMock);

    await expect(revertOwnerConversation("owner/1", request)).resolves.toEqual(
      response,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/owners/owner%2F1/conversation/revert",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ownerflow-activity-details": "lazy",
        },
        body: JSON.stringify(request),
      },
    );
  });

  test("preserves revert service errors and uncertain outcomes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error: "Conversation revert failed",
          detail: "History changed but refresh failed",
          requestOutcome: "uncertain",
        }),
      }),
    );

    await expect(
      revertOwnerConversation("owner-1", {
        conversationId: "conversation-1",
        threadId: "thread-1",
        clientUserMessageId: "message-1",
      }),
    ).rejects.toMatchObject({
      name: "CoordinatorApiError",
      message: "Conversation revert failed: History changed but refresh failed",
      requestOutcome: "uncertain",
    } satisfies Partial<CoordinatorApiError>);
  });

  test("reports Worker approval visibility without command content", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ accepted: true }) });
    vi.stubGlobal("fetch", fetchMock);
    const diagnostic = {
      projectId: "project-1",
      agentId: "worker-1",
      conversationId: "conversation-1",
      activeTurnId: "turn-1",
      agentStatus: "Action required" as const,
      actionId: "0",
      actionStatus: "pending" as const,
      overlay: true,
      visible: true,
      acceptButtonCount: 1,
    };

    await reportWorkerApprovalRender(diagnostic);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/diagnostics/worker-approval-render",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ownerflow-activity-details": "lazy",
        },
        body: JSON.stringify(diagnostic),
      },
    );
  });

  test("posts an empty request to the recovery endpoint independently of state loading", async () => {
    const result = {
      revision: 2,
      state: { revision: 2, runtime: { status: "ready" } },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => result });
    vi.stubGlobal("fetch", fetchMock);
    await expect(repairCoordinatorRecovery()).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledWith("/api/recovery/repair", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ownerflow-activity-details": "lazy",
        "x-ownerflow-timeline": "paged",
      },
      body: "{}",
    });
  });

  test("revalidates only the Coordinator state request through the browser cache", async () => {
    const result = {
      revision: 7,
      state: { revision: 7, runtime: { status: "ready" } },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => result });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchCoordinatorState()).resolves.toEqual(result);
    await expect(fetchCoordinatorSettings()).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledWith("/api/state", {
      headers: {
        "x-ownerflow-activity-details": "lazy",
        "x-ownerflow-timeline": "paged",
      },
      signal: undefined,
      cache: "no-cache",
    });
    expect(fetchMock).toHaveBeenLastCalledWith("/api/settings", {
      headers: { "x-ownerflow-activity-details": "lazy" },
      signal: undefined,
    });
  });

  test("fetches a conversation page with its scope, anchor, and lazy details", async () => {
    const result = {
      revision: 8,
      page: 0,
      pageCount: 2,
      items: [],
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => result });
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();

    await expect(
      fetchConversationTimeline(
        {
          projectId: "project-1",
          conversationId: "conversation-1",
          page: 1,
          beforeItemId: "message-256",
        },
        controller.signal,
      ),
    ).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/conversation-timeline?conversationId=conversation-1&page=1&projectId=project-1&beforeItemId=message-256",
      {
        headers: { "x-ownerflow-activity-details": "lazy" },
        signal: controller.signal,
        cache: "no-cache",
      },
    );
  });

  test("preserves an API error detail in the rejected request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error: "Coordinator request failed",
          detail: "Provider rejected the request",
        }),
      }),
    );

    await expect(fetchCoordinatorState()).rejects.toThrow(
      "Coordinator request failed: Provider rejected the request",
    );
  });

  test("preserves request outcome metadata in typed API errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error: "Coordinator request failed",
          detail: "Connection closed before response",
          requestOutcome: "uncertain",
        }),
      }),
    );

    await expect(
      sendMessage("owner-1", {
        clientUserMessageId: "uncertain-message",
        body: "May have been sent",
      }),
    ).rejects.toMatchObject({
      name: "CoordinatorApiError",
      message: "Coordinator request failed: Connection closed before response",
      requestOutcome: "uncertain",
    } satisfies Partial<CoordinatorApiError>);
  });

  test("reconnects with backoff and delays disconnect notices during recovery", async () => {
    vi.useFakeTimers();
    type Listener = (event: Event) => void;
    class FakeEventSource {
      static instances: FakeEventSource[] = [];
      static urls: string[] = [];
      readonly listeners = new Map<string, Listener[]>();
      onerror: (() => void) | null = null;
      close = vi.fn();

      constructor(url: string) {
        FakeEventSource.urls.push(url);
        FakeEventSource.instances.push(this);
      }

      addEventListener(name: string, listener: Listener) {
        const listeners = this.listeners.get(name) ?? [];
        listeners.push(listener);
        this.listeners.set(name, listeners);
      }

      emit(name: string, data: string) {
        for (const listener of this.listeners.get(name) ?? []) {
          listener(new MessageEvent(name, { data }));
        }
      }

      fail() {
        this.onerror?.();
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);
    const onReady = vi.fn();
    const onEvent = vi.fn();
    const onError = vi.fn();
    const close = openCoordinatorEventStream({ onReady, onEvent, onError });

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.urls[0]).toBe(
      "/api/events?activityDetails=lazy&timeline=paged",
    );
    const first = FakeEventSource.instances[0]!;
    first.emit("ready", JSON.stringify({ revision: 4 }));
    first.emit("update", JSON.stringify({ revision: 5, type: "noop" }));
    expect(onReady).toHaveBeenCalledWith(4, 1);
    expect(onEvent).toHaveBeenCalledTimes(1);

    first.fail();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeEventSource.instances).toHaveLength(2);
    const second = FakeEventSource.instances[1]!;
    second.emit("ready", JSON.stringify({ revision: 6 }));
    second.emit("update", JSON.stringify({ revision: 7, type: "noop" }));
    expect(onReady).toHaveBeenCalledTimes(2);
    expect(onReady).toHaveBeenLastCalledWith(6, 2);
    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();

    second.fail();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onError).toHaveBeenCalledTimes(1);

    close();
    FakeEventSource.instances[2]?.emit(
      "update",
      JSON.stringify({ revision: 8, type: "noop" }),
    );
    FakeEventSource.instances[2]?.fail();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeEventSource.instances).toHaveLength(3);
    expect(onEvent).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
