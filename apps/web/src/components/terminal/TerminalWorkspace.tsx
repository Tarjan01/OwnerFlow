import { useEffect, useState } from "react";
import type { TerminalSessionId } from "@ownerflow/shared";
import { TerminalSurface } from "./TerminalSurface";
import type { TerminalTabReference } from "./terminalTabs";
import type { TerminalSurfaceTransport } from "./types";
import { WebSocketTerminalTransport } from "./webSocketTransport";
import "./TerminalWorkspace.css";

interface TerminalWorkspaceProps {
  tabs: TerminalTabReference[];
  activeSessionId: TerminalSessionId | null;
  onTransportReady: (
    sessionId: TerminalSessionId,
    transport: TerminalSurfaceTransport,
  ) => void;
  onTransportDisposed: (sessionId: TerminalSessionId) => void;
  onUnavailable: (sessionId: TerminalSessionId) => void;
}

interface TerminalPaneProps {
  tab: TerminalTabReference;
  active: boolean;
  onTransportReady: TerminalWorkspaceProps["onTransportReady"];
  onTransportDisposed: TerminalWorkspaceProps["onTransportDisposed"];
  onUnavailable: TerminalWorkspaceProps["onUnavailable"];
}

function TerminalPane({
  tab,
  active,
  onTransportReady,
  onTransportDisposed,
  onUnavailable,
}: TerminalPaneProps) {
  const [transport, setTransport] = useState<TerminalSurfaceTransport | null>(
    null,
  );

  useEffect(() => {
    const nextTransport = new WebSocketTerminalTransport(tab.sessionId);
    const unsubscribeStatus = nextTransport.subscribeStatus((status) => {
      if (status === "unavailable") onUnavailable(tab.sessionId);
    });
    onTransportReady(tab.sessionId, nextTransport);
    setTransport(nextTransport);

    return () => {
      unsubscribeStatus();
      nextTransport.dispose();
      onTransportDisposed(tab.sessionId);
    };
  }, [onTransportDisposed, onTransportReady, onUnavailable, tab.sessionId]);

  return (
    <div
      className="terminal-workspace__pane"
      hidden={!active}
      aria-label={tab.title}
    >
      {transport ? <TerminalSurface transport={transport} /> : null}
    </div>
  );
}

export function TerminalWorkspace({
  tabs,
  activeSessionId,
  onTransportReady,
  onTransportDisposed,
  onUnavailable,
}: TerminalWorkspaceProps) {
  return (
    <div className="terminal-workspace" hidden={activeSessionId === null}>
      {tabs.map((tab) => (
        <TerminalPane
          key={tab.sessionId}
          tab={tab}
          active={tab.sessionId === activeSessionId}
          onTransportReady={onTransportReady}
          onTransportDisposed={onTransportDisposed}
          onUnavailable={onUnavailable}
        />
      ))}
    </div>
  );
}
