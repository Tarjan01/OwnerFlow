import { afterEach, describe, expect, test, vi } from "vitest";
import { homedir } from "node:os";
import {
  TerminalSessionManager,
  TerminalSessionNotFoundError,
} from "./sessionManager";
import type { TerminalServerMessage } from "./protocol";

class FakePty {
  readonly write = vi.fn();
  readonly resize = vi.fn();
  readonly kill = vi.fn();
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<
    (event: { exitCode: number; signal?: number }) => void
  >();

  onData(listener: (data: string) => void) {
    this.dataListeners.add(listener);
    return { dispose: () => this.dataListeners.delete(listener) };
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void) {
    this.exitListeners.add(listener);
    return { dispose: () => this.exitListeners.delete(listener) };
  }

  emitData(data: string): void {
    for (const listener of this.dataListeners) listener(data);
  }

  emitExit(event: { exitCode: number; signal?: number }): void {
    for (const listener of this.exitListeners) listener(event);
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("TerminalSessionManager", () => {
  test("starts the configured shell at the system user's home directory", () => {
    vi.stubEnv("SHELL", "/bin/zsh");
    const pty = new FakePty();
    const spawn = vi.fn(() => pty);
    const manager = new TerminalSessionManager(spawn);

    const sessionId = manager.createSession();

    expect(sessionId).toEqual(expect.any(String));
    expect(spawn).toHaveBeenCalledWith(
      "/bin/zsh",
      [],
      expect.objectContaining({
        cwd: homedir(),
        name: "xterm-256color",
        cols: 80,
        rows: 24,
      }),
    );
  });

  test("reports a missing SHELL clearly", () => {
    vi.stubEnv("SHELL", "");
    const spawn = vi.fn(() => new FakePty());
    expect(() => new TerminalSessionManager(spawn).createSession()).toThrow(
      "Cannot start terminal: process.env.SHELL is not set",
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  test("routes input and resize, drops detached output, and resumes live output on reattach", () => {
    vi.stubEnv("SHELL", "/bin/sh");
    const pty = new FakePty();
    const manager = new TerminalSessionManager(() => pty);
    const sessionId = manager.createSession();
    const firstListener = vi.fn<(message: TerminalServerMessage) => void>();
    const detach = manager.attach(sessionId, firstListener);

    manager.handleClientMessage(sessionId, { type: "input", data: "pwd\r" });
    manager.handleClientMessage(sessionId, {
      type: "resize",
      cols: 120,
      rows: 40,
    });
    pty.emitData("/home/alice\r\n");
    detach();
    pty.emitData("dropped while detached");

    const reconnectedListener =
      vi.fn<(message: TerminalServerMessage) => void>();
    manager.attach(sessionId, reconnectedListener);
    pty.emitData("next output");

    expect(pty.write).toHaveBeenCalledWith("pwd\r");
    expect(pty.resize).toHaveBeenCalledWith(120, 40);
    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(firstListener).toHaveBeenCalledWith({
      type: "output",
      data: "/home/alice\r\n",
    });
    expect(reconnectedListener).toHaveBeenCalledTimes(1);
    expect(reconnectedListener).toHaveBeenCalledWith({
      type: "output",
      data: "next output",
    });
  });

  test("replays a natural exit after detach until the session is explicitly closed", () => {
    vi.stubEnv("SHELL", "/bin/sh");
    const pty = new FakePty();
    const manager = new TerminalSessionManager(() => pty);
    const sessionId = manager.createSession();
    const detach = manager.attach(sessionId, vi.fn());
    detach();
    pty.emitExit({ exitCode: 3, signal: 15 });

    const reconnectedListener =
      vi.fn<(message: TerminalServerMessage) => void>();
    manager.attach(sessionId, reconnectedListener);

    expect(reconnectedListener).toHaveBeenCalledWith({
      type: "exit",
      exitCode: 3,
      signal: 15,
    });
    manager.handleClientMessage(sessionId, { type: "input", data: "ignored" });
    expect(pty.write).not.toHaveBeenCalled();

    manager.handleClientMessage(sessionId, { type: "close" });
    expect(pty.kill).not.toHaveBeenCalled();
    expect(() => manager.attach(sessionId, vi.fn())).toThrow(
      TerminalSessionNotFoundError,
    );
  });

  test("explicit close and Coordinator dispose kill active PTYs", () => {
    vi.stubEnv("SHELL", "/bin/sh");
    const ptys = [new FakePty(), new FakePty()];
    const spawn = vi.fn(() => ptys.shift()!);
    const manager = new TerminalSessionManager(spawn);
    const firstSessionId = manager.createSession();
    manager.createSession();

    manager.handleClientMessage(firstSessionId, { type: "close" });
    expect(ptys).toHaveLength(0);
    const firstPty = spawn.mock.results[0]!.value;
    const secondPty = spawn.mock.results[1]!.value;
    expect(firstPty.kill).toHaveBeenCalledTimes(1);
    expect(secondPty.kill).not.toHaveBeenCalled();

    manager.dispose();
    expect(secondPty.kill).toHaveBeenCalledTimes(1);
  });

  test.skipIf(!process.env.SHELL)(
    "runs and observes a real shell through the PTY before cleanup",
    async () => {
      const manager = new TerminalSessionManager();
      const sessionId = manager.createSession();
      const marker = "terminal-ready-" + process.pid;
      let exitCommandSent = false;
      let detach: () => void = () => undefined;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const exitMessage = new Promise<TerminalServerMessage>(
        (resolve, reject) => {
          timeout = setTimeout(
            () =>
              reject(new Error("Timed out waiting for the PTY shell to exit")),
            5000,
          );
          detach = manager.attach(sessionId, (message) => {
            if (
              message.type === "output" &&
              !exitCommandSent &&
              message.data.includes(marker)
            ) {
              exitCommandSent = true;
              manager.handleClientMessage(sessionId, {
                type: "input",
                data: "exit\r",
              });
            }
            if (message.type === "exit") resolve(message);
          });
        },
      );

      try {
        manager.handleClientMessage(sessionId, {
          type: "input",
          data: `printf '${marker}\\n'\r`,
        });
        const result = await exitMessage;
        expect(result).toMatchObject({ type: "exit", exitCode: 0 });
      } finally {
        if (timeout) clearTimeout(timeout);
        detach();
        manager.dispose();
      }
    },
  );
});
