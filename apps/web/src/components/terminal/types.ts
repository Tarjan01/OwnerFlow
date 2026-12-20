export type TerminalClientMessage =
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "close" };

export type TerminalServerMessage =
  | { type: "output"; data: string }
  | { type: "exit"; exitCode: number; signal?: number };

export interface TerminalSurfaceTransport {
  /** Stable Coordinator session ID used by the integration layer to reconnect. */
  readonly sessionId: string;
  /** A close frame is explicit; the surface does not send it on unmount. */
  send(message: TerminalClientMessage): void;
  /** Unsubscribing detaches this surface without closing its PTY session. */
  subscribe(listener: (message: TerminalServerMessage) => void): () => void;
}
