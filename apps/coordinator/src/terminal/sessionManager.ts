import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import * as nodePty from "node-pty";
import type { IPty, IPtyForkOptions } from "node-pty";
import type {
  TerminalClientMessage,
  TerminalServerMessage,
  TerminalSessionId,
} from "./protocol";

type TerminalPty = Pick<
  IPty,
  "write" | "resize" | "kill" | "onData" | "onExit"
>;
type TerminalPtySpawner = (
  file: string,
  args: string[],
  options: IPtyForkOptions,
) => TerminalPty;

interface TerminalSession {
  pty: TerminalPty;
  listeners: Set<(message: TerminalServerMessage) => void>;
  dataSubscription: { dispose(): void };
  exitSubscription: { dispose(): void };
  exitMessage?: Extract<TerminalServerMessage, { type: "exit" }>;
}

export class TerminalSessionNotFoundError extends Error {
  constructor(sessionId: TerminalSessionId) {
    super("Terminal session not found: " + sessionId);
    this.name = "TerminalSessionNotFoundError";
  }
}

export class TerminalSessionManager {
  private readonly sessions = new Map<TerminalSessionId, TerminalSession>();

  constructor(private readonly spawnPty: TerminalPtySpawner = nodePty.spawn) {}

  /** Starts an in-memory PTY at the Coordinator user's home directory. */
  createSession(): TerminalSessionId {
    const shell = process.env.SHELL;
    if (!shell) {
      throw new Error("Cannot start terminal: process.env.SHELL is not set");
    }

    const terminal = this.spawnPty(shell, [], {
      name: "xterm-256color",
      cwd: homedir(),
      env: process.env,
      cols: 80,
      rows: 24,
    });
    const session: TerminalSession = {
      pty: terminal,
      listeners: new Set(),
      dataSubscription: { dispose: () => undefined },
      exitSubscription: { dispose: () => undefined },
    };
    const sessionId = randomUUID();

    session.dataSubscription = terminal.onData((data) => {
      if (session.exitMessage) return;
      const message: TerminalServerMessage = { type: "output", data };
      for (const listener of session.listeners) listener(message);
    });
    session.exitSubscription = terminal.onExit((event) => {
      session.exitMessage =
        event.signal === undefined
          ? { type: "exit", exitCode: event.exitCode }
          : {
              type: "exit",
              exitCode: event.exitCode,
              signal: event.signal,
            };
      for (const listener of session.listeners) listener(session.exitMessage);
    });

    this.sessions.set(sessionId, session);
    return sessionId;
  }

  /** Subscribes to output; the returned function detaches without closing the PTY. */
  attach(
    sessionId: TerminalSessionId,
    listener: (message: TerminalServerMessage) => void,
  ): () => void {
    const session = this.requireSession(sessionId);
    session.listeners.add(listener);
    if (session.exitMessage) listener(session.exitMessage);
    return () => session.listeners.delete(listener);
  }

  /** Processes input, resize, and explicit close frames from the client. */
  handleClientMessage(
    sessionId: TerminalSessionId,
    message: TerminalClientMessage,
  ): void {
    if (message.type === "close") {
      this.closeSession(sessionId);
      return;
    }

    const session = this.requireSession(sessionId);
    if (session.exitMessage) return;

    if (message.type === "input") {
      session.pty.write(message.data);
      return;
    }

    session.pty.resize(message.cols, message.rows);
  }

  closeSession(sessionId: TerminalSessionId): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    this.sessions.delete(sessionId);
    session.dataSubscription.dispose();
    session.exitSubscription.dispose();
    session.listeners.clear();
    if (!session.exitMessage) session.pty.kill();
  }

  dispose(): void {
    for (const sessionId of this.sessions.keys()) this.closeSession(sessionId);
  }

  private requireSession(sessionId: TerminalSessionId): TerminalSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new TerminalSessionNotFoundError(sessionId);
    return session;
  }
}
