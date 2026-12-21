import type {
  TerminalClientMessage,
  TerminalServerMessage,
  TerminalSessionId,
} from "@ownerflow/shared";

export type {
  TerminalClientMessage,
  TerminalServerMessage,
} from "@ownerflow/shared";

export type TerminalTransportStatus =
  "connecting" | "connected" | "exited" | "unavailable";

export interface TerminalSurfaceTransport {
  /** Stable Coordinator session ID used by the integration layer to reconnect. */
  readonly sessionId: TerminalSessionId;
  readonly status: TerminalTransportStatus;
  /** A close frame is explicit; the surface does not send it on unmount. */
  send(message: TerminalClientMessage): void;
  /** Unsubscribing detaches this surface without closing its PTY session. */
  subscribe(listener: (message: TerminalServerMessage) => void): () => void;
  subscribeStatus(
    listener: (status: TerminalTransportStatus) => void,
  ): () => void;
  /** Explicitly terminates the session and closes this transport. */
  closeSession(): boolean;
  /** Detaches this client without terminating the session. */
  dispose(): void;
}
