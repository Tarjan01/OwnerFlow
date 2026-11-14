import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CoordinatorApiError,
  fetchCoordinatorState,
  repairCoordinatorRecovery,
  openCoordinatorEventStream,
  sendMessage,
} from "./coordinator";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Coordinator HTTP client", () => {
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
      },
      body: "{}",
    });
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

  test("reconnects with backoff and closes the prior stream without duplicate listeners", async () => {
    vi.useFakeTimers();
    type Listener = (event: Event) => void;
    class FakeEventSource {
      static instances: FakeEventSource[] = [];
      readonly listeners = new Map<string, Listener[]>();
      onerror: (() => void) | null = null;
      close = vi.fn();

      constructor() {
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
    const first = FakeEventSource.instances[0]!;
    first.emit("ready", JSON.stringify({ revision: 4 }));
    first.emit("update", JSON.stringify({ revision: 5, type: "noop" }));
    expect(onReady).toHaveBeenCalledWith(4, 1);
    expect(onEvent).toHaveBeenCalledTimes(1);

    first.fail();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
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

    close();
    second.emit("update", JSON.stringify({ revision: 8, type: "noop" }));
    second.fail();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(onEvent).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
