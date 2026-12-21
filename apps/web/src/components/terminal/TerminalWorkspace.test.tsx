import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { TerminalSurfaceTransport } from "./types";
import { TerminalWorkspace } from "./TerminalWorkspace";

const socketMocks = vi.hoisted(() => ({ sockets: [] as FakeSocket[] }));

class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = FakeSocket.CONNECTING;
  readonly sent: string[] = [];

  constructor(readonly url: string) {
    super();
    socketMocks.sockets.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    this.readyState = FakeSocket.CLOSED;
    this.serverClose(code, reason);
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  serverClose(code: number, reason = ""): void {
    this.readyState = FakeSocket.CLOSED;
    this.dispatchEvent(new CloseEvent("close", { code, reason }));
  }
}

vi.mock("./TerminalSurface", () => ({
  TerminalSurface: ({ transport }: { transport: TerminalSurfaceTransport }) => (
    <div data-testid={"terminal-" + transport.sessionId} />
  ),
}));

afterEach(() => {
  cleanup();
  socketMocks.sockets = [];
  vi.unstubAllGlobals();
});

function setup(activeSessionId: string | null, onUnavailable = vi.fn()) {
  vi.stubGlobal("WebSocket", FakeSocket);
  const onTransportReady = vi.fn();
  const onTransportDisposed = vi.fn();
  const tabs = [
    { sessionId: "session-a", title: "Terminal 1" },
    { sessionId: "session-b", title: "Terminal 2" },
  ];
  const props = {
    tabs,
    activeSessionId,
    onTransportReady,
    onTransportDisposed,
    onUnavailable,
  };
  return {
    ...render(<TerminalWorkspace {...props} />),
    onTransportReady,
    onTransportDisposed,
    onUnavailable,
    tabs,
  };
}

test("keeps terminal surfaces and sockets mounted while switching tabs", async () => {
  const view = setup(null);
  await waitFor(() => expect(view.onTransportReady).toHaveBeenCalledTimes(2));

  expect(screen.getByTestId("terminal-session-a")).toBeInTheDocument();
  expect(screen.getByTestId("terminal-session-b")).toBeInTheDocument();
  expect(socketMocks.sockets).toHaveLength(2);
  socketMocks.sockets.forEach((socket) => socket.open());

  view.rerender(
    <TerminalWorkspace
      tabs={view.tabs}
      activeSessionId="session-b"
      onTransportReady={view.onTransportReady}
      onTransportDisposed={view.onTransportDisposed}
      onUnavailable={view.onUnavailable}
    />,
  );

  expect(socketMocks.sockets).toHaveLength(2);
  expect(socketMocks.sockets.map((socket) => socket.readyState)).toEqual([
    FakeSocket.OPEN,
    FakeSocket.OPEN,
  ]);
  expect(
    screen.getByTestId("terminal-session-a").parentElement,
  ).toHaveAttribute("hidden");
  expect(
    screen.getByTestId("terminal-session-b").parentElement,
  ).not.toHaveAttribute("hidden");
  expect(view.onTransportDisposed).not.toHaveBeenCalled();

  view.unmount();
  expect(socketMocks.sockets.map((socket) => socket.sent)).toEqual([[], []]);
});

test("explicit close sends the terminal close frame", async () => {
  const view = setup("session-a");
  await waitFor(() => expect(view.onTransportReady).toHaveBeenCalledTimes(2));
  socketMocks.sockets[0]?.open();

  const transport = view.onTransportReady.mock.calls[0]?.[1];
  expect(transport?.closeSession()).toBe(true);
  expect(socketMocks.sockets[0]?.sent).toEqual([
    JSON.stringify({ type: "close" }),
  ]);
});

test("reports a stale session as unavailable and leaves it available to close", async () => {
  const onUnavailable = vi.fn();
  const view = setup("session-a", onUnavailable);
  await waitFor(() => expect(view.onTransportReady).toHaveBeenCalledTimes(2));

  socketMocks.sockets[0]?.serverClose(4404, "Terminal session unavailable");

  await waitFor(() => expect(onUnavailable).toHaveBeenCalledWith("session-a"));
  expect(screen.getByTestId("terminal-session-a")).toBeInTheDocument();
});
