import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TerminalSurface } from "./TerminalSurface";
import type {
  TerminalServerMessage,
  TerminalSurfaceTransport,
  TerminalTransportStatus,
} from "./types";
import { invertHslLightness } from "../../appearance";

interface MockTerminal {
  cols: number;
  rows: number;
  options: { theme?: Record<string, unknown> };
  writes: string[];
  disposed: boolean;
  inputDisposed: boolean;
}

const xtermMocks = vi.hoisted(() => ({
  terminal: undefined as MockTerminal | undefined,
  inputListener: undefined as ((data: string) => void) | undefined,
  fitCalls: 0,
  resizeCallback: undefined as (() => void) | undefined,
  resizeObserverDisconnected: false,
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: { theme?: Record<string, unknown> };
    writes: string[] = [];
    disposed = false;
    inputDisposed = false;

    constructor(options: { theme?: Record<string, unknown> }) {
      this.options = options;
      xtermMocks.terminal = this;
    }

    loadAddon(): void {}

    open(container: HTMLElement): void {
      container.dataset.xtermOpen = "true";
    }

    onData(listener: (data: string) => void) {
      xtermMocks.inputListener = listener;
      return {
        dispose: () => {
          this.inputDisposed = true;
        },
      };
    }

    write(data: string): void {
      this.writes.push(data);
    }

    dispose(): void {
      this.disposed = true;
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit(): void {
      xtermMocks.fitCalls += 1;
    }
  },
}));

function createTransport() {
  const listeners = new Set<(message: TerminalServerMessage) => void>();
  const statusListeners = new Set<(status: TerminalTransportStatus) => void>();
  const send = vi.fn();
  const unsubscribe = vi.fn();
  const closeSession = vi.fn(() => true);
  const dispose = vi.fn();
  let status: TerminalTransportStatus = "connecting";
  const transport: TerminalSurfaceTransport = {
    sessionId: "terminal-session-a",
    get status() {
      return status;
    },
    send,
    closeSession,
    dispose,
    subscribe: vi.fn((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        unsubscribe();
      };
    }),
    subscribeStatus: vi.fn((listener) => {
      statusListeners.add(listener);
      listener(status);
      return () => statusListeners.delete(listener);
    }),
  };

  return {
    transport,
    send,
    unsubscribe,
    closeSession,
    dispose,
    setStatus(nextStatus: TerminalTransportStatus) {
      status = nextStatus;
      for (const listener of statusListeners) listener(status);
    },
    emit(message: TerminalServerMessage) {
      for (const listener of listeners) listener(message);
    },
  };
}

beforeEach(() => {
  xtermMocks.terminal = undefined;
  xtermMocks.inputListener = undefined;
  xtermMocks.fitCalls = 0;
  xtermMocks.resizeCallback = undefined;
  xtermMocks.resizeObserverDisconnected = false;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        xtermMocks.resizeCallback = callback;
      }

      observe(): void {}

      disconnect(): void {
        xtermMocks.resizeObserverDisconnected = true;
      }
    },
  );
});

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  vi.unstubAllGlobals();
});

test("scopes xterm hardcoded surfaces and scrollbar shadow to terminal theme vars", () => {
  const xtermCss = readFileSync(
    "node_modules/@xterm/xterm/css/xterm.css",
    "utf8",
  );
  const terminalCss = readFileSync(
    "src/components/terminal/TerminalSurface.css",
    "utf8",
  );

  expect(xtermCss).toMatch(
    /\.xterm \.composition-view\s*\{[^}]*background:\s*#000;[^}]*color:\s*#FFF;/s,
  );
  expect(terminalCss).toMatch(
    /\.terminal-surface \.xterm \.composition-view\s*\{[^}]*background:\s*var\(--terminal-background\);[^}]*color:\s*var\(--terminal-foreground\);/s,
  );
  expect(xtermCss).toMatch(
    /\.xterm \.xterm-viewport\s*\{[^}]*background-color:\s*#000;/s,
  );
  expect(terminalCss).toMatch(
    /\.terminal-surface__viewport \.xterm \.xterm-viewport\s*\{[^}]*background-color:\s*var\(--terminal-background\);/s,
  );
  expect(xtermCss).toMatch(/var\(--vscode-scrollbar-shadow,\s*#000\)/);
  expect(terminalCss).toMatch(
    /\.terminal-surface \.xterm\s*\{[^}]*--vscode-scrollbar-shadow:\s*var\(--terminal-foreground\);/s,
  );
});

test("opens xterm, sends input and resize, and renders output and exit", () => {
  const { transport, send, emit } = createTransport();
  const { container } = render(<TerminalSurface transport={transport} />);
  const terminal = xtermMocks.terminal!;

  expect(
    container.querySelector('[data-xterm-open="true"]'),
  ).toBeInTheDocument();
  expect(xtermMocks.terminal?.options.theme).toMatchObject({
    background: "#101318",
    foreground: "#e6e9ef",
    black: "#2e3436",
  });
  expect(send).toHaveBeenCalledWith({
    type: "resize",
    cols: 80,
    rows: 24,
  });

  xtermMocks.inputListener?.("pwd\r");
  expect(send).toHaveBeenCalledWith({ type: "input", data: "pwd\r" });

  act(() => {
    emit({ type: "output", data: "/home/alice\r\n" });
    emit({ type: "exit", exitCode: 0 });
  });
  expect(terminal.writes).toEqual(["/home/alice\r\n"]);
  expect(screen.getByRole("status")).toHaveTextContent(
    "Process exited with code 0",
  );

  xtermMocks.resizeCallback?.();
  expect(xtermMocks.fitCalls).toBe(2);
});

test("shows an attached session as unavailable when its Coordinator session is stale", () => {
  const { transport, setStatus } = createTransport();
  render(<TerminalSurface transport={transport} />);

  act(() => setStatus("unavailable"));

  expect(screen.getByRole("status")).toHaveTextContent(
    "Terminal session unavailable",
  );
});

test("mobile arrow and Ctrl shortcuts send terminal input bytes", () => {
  const { transport, send } = createTransport();
  render(<TerminalSurface transport={transport} />);

  for (const [label, data] of [
    ["Arrow Up", "\u001b[A"],
    ["Arrow Down", "\u001b[B"],
    ["Arrow Left", "\u001b[D"],
    ["Arrow Right", "\u001b[C"],
    ["Ctrl+C", "\u0003"],
    ["Ctrl+S", "\u0013"],
    ["Ctrl+X", "\u0018"],
    ["Ctrl+Z", "\u001a"],
  ]) {
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(send).toHaveBeenCalledWith({ type: "input", data });
  }
});

test("unmount detaches the transport and disposes xterm without closing the session", () => {
  const { transport, send, unsubscribe } = createTransport();
  const { unmount } = render(<TerminalSurface transport={transport} />);
  const terminal = xtermMocks.terminal!;

  unmount();

  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(xtermMocks.resizeObserverDisconnected).toBe(true);
  expect(terminal.inputDisposed).toBe(true);
  expect(terminal.disposed).toBe(true);
  expect(send).not.toHaveBeenCalledWith({ type: "close" });
});

test("updates the xterm palette and renders transformed truecolor SGR copies", async () => {
  document.documentElement.dataset.theme = "dark";
  const { transport, emit } = createTransport();
  render(<TerminalSurface transport={transport} />);
  const terminal = xtermMocks.terminal!;
  const originalData =
    "\u001b[38;2;51;102;153mforeground\u001b[48;2;0;0;0mbackground";
  const message: TerminalServerMessage = {
    type: "output",
    data: originalData,
  };

  expect(terminal.options.theme?.background).toBe(
    invertHslLightness("#101318"),
  );
  expect(terminal.options.theme?.black).toBe(invertHslLightness("#2e3436"));

  act(() => emit(message));
  expect(terminal.writes).toEqual([
    "\u001b[38;2;102;153;204mforeground\u001b[48;2;255;255;255mbackground",
  ]);
  expect(message.data).toBe(originalData);

  await act(async () => {
    document.documentElement.dataset.theme = "light";
    await Promise.resolve();
  });
  expect(terminal.options.theme?.background).toBe("#101318");
});
