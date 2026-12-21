import type {
  TerminalClientMessage,
  TerminalServerMessage,
  TerminalSessionId,
} from "@ownerflow/shared";
import type {
  TerminalSurfaceTransport,
  TerminalTransportStatus,
} from "./types";

export class WebSocketTerminalTransport implements TerminalSurfaceTransport {
  readonly sessionId: TerminalSessionId;
  private readonly socket: WebSocket;
  private readonly listeners = new Set<
    (message: TerminalServerMessage) => void
  >();
  private readonly statusListeners = new Set<
    (status: TerminalTransportStatus) => void
  >();
  private pendingMessages: TerminalServerMessage[] = [];
  private queuedMessages: TerminalClientMessage[] = [];
  private currentStatus: TerminalTransportStatus = "connecting";
  private disposed = false;
  private closeRequested = false;

  constructor(sessionId: TerminalSessionId) {
    this.sessionId = sessionId;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url =
      protocol +
      "//" +
      window.location.host +
      "/api/terminals/" +
      encodeURIComponent(sessionId);
    this.socket = new WebSocket(url);

    this.socket.addEventListener("open", () => {
      if (this.disposed) return;
      this.setStatus("connected");
      for (const message of this.queuedMessages) {
        this.socket.send(JSON.stringify(message));
      }
      this.queuedMessages = [];
    });
    this.socket.addEventListener("message", (event) => {
      let message: TerminalServerMessage;
      try {
        message = JSON.parse(String(event.data)) as TerminalServerMessage;
      } catch {
        this.socket.close(1008, "Invalid terminal message");
        return;
      }
      if (this.listeners.size === 0) {
        this.pendingMessages.push(message);
      } else {
        for (const listener of this.listeners) listener(message);
      }
      if (message.type === "exit") {
        this.setStatus("exited");
      }
    });
    this.socket.addEventListener("close", () => {
      if (
        this.disposed ||
        this.closeRequested ||
        this.currentStatus === "exited"
      ) {
        return;
      }
      this.setStatus("unavailable");
    });
  }

  get status(): TerminalTransportStatus {
    return this.currentStatus;
  }

  send(message: TerminalClientMessage): void {
    if (message.type === "close") {
      this.closeSession();
      return;
    }
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    } else if (this.socket.readyState === WebSocket.CONNECTING) {
      this.queuedMessages.push(message);
    }
  }

  subscribe(listener: (message: TerminalServerMessage) => void): () => void {
    this.listeners.add(listener);
    for (const message of this.pendingMessages) listener(message);
    this.pendingMessages = [];
    return () => this.listeners.delete(listener);
  }

  subscribeStatus(
    listener: (status: TerminalTransportStatus) => void,
  ): () => void {
    this.statusListeners.add(listener);
    listener(this.currentStatus);
    return () => this.statusListeners.delete(listener);
  }

  closeSession(): boolean {
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    this.closeRequested = true;
    this.socket.send(
      JSON.stringify({ type: "close" } satisfies TerminalClientMessage),
    );
    this.socket.close(1000, "session closed");
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queuedMessages = [];
    this.pendingMessages = [];
    this.listeners.clear();
    this.statusListeners.clear();
    this.socket.close(1000, "client detached");
  }

  private setStatus(status: TerminalTransportStatus): void {
    if (this.currentStatus === status) return;
    this.currentStatus = status;
    for (const listener of this.statusListeners) listener(status);
  }
}
