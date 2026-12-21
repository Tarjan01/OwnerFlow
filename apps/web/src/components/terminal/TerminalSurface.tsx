import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { ResolvedAppearance } from "../../appearance";
import { createTerminalTheme, SgrTrueColorStream } from "./terminalTheme";
import "./TerminalSurface.css";
import type {
  TerminalClientMessage,
  TerminalServerMessage,
  TerminalSurfaceTransport,
} from "./types";

const MOBILE_INPUTS = [
  { label: "Arrow Up", display: "↑", data: "\u001b[A" },
  { label: "Arrow Down", display: "↓", data: "\u001b[B" },
  { label: "Arrow Left", display: "←", data: "\u001b[D" },
  { label: "Arrow Right", display: "→", data: "\u001b[C" },
  { label: "Ctrl+C", display: "Ctrl+C", data: "\u0003" },
  { label: "Ctrl+S", display: "Ctrl+S", data: "\u0013" },
  { label: "Ctrl+X", display: "Ctrl+X", data: "\u0018" },
  { label: "Ctrl+Z", display: "Ctrl+Z", data: "\u001a" },
];

function exitDescription(
  message: Extract<TerminalServerMessage, { type: "exit" }>,
) {
  return message.signal === undefined
    ? "Process exited with code " + message.exitCode
    : "Process exited with code " +
        message.exitCode +
        " (signal " +
        message.signal +
        ")";
}

export interface TerminalSurfaceProps {
  transport: TerminalSurfaceTransport;
}

export function TerminalSurface({ transport }: TerminalSurfaceProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [exitStatus, setExitStatus] = useState<string>();
  const [transportStatus, setTransportStatus] = useState(transport.status);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    setExitStatus(undefined);
    setTransportStatus(transport.status);
    const appearance: { current: ResolvedAppearance } = {
      current:
        document.documentElement.dataset.theme === "dark" ? "dark" : "light",
    };
    const colorStream = new SgrTrueColorStream();
    const terminal = new Terminal({
      cursorBlink: true,
      theme: createTerminalTheme(appearance.current),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(viewport);

    const updateTheme = () => {
      appearance.current =
        document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      terminal.options.theme = createTerminalTheme(appearance.current);
    };
    const themeObserver = new MutationObserver(updateTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    const inputSubscription = terminal.onData((data) => {
      const message: TerminalClientMessage = { type: "input", data };
      transport.send(message);
    });
    const unsubscribe = transport.subscribe((message) => {
      if (message.type === "output") {
        const renderedData = colorStream.push(message.data, appearance.current);
        if (renderedData) terminal.write(renderedData);
      } else {
        const pendingData = colorStream.flush();
        if (pendingData) terminal.write(pendingData);
        setExitStatus(exitDescription(message));
      }
    });
    const unsubscribeStatus = transport.subscribeStatus(setTransportStatus);
    const fitAndResize = () => {
      fitAddon.fit();
      transport.send({
        type: "resize",
        cols: terminal.cols,
        rows: terminal.rows,
      });
    };

    const resizeObserver = new ResizeObserver(fitAndResize);
    resizeObserver.observe(viewport);
    fitAndResize();

    return () => {
      resizeObserver.disconnect();
      themeObserver.disconnect();
      unsubscribe();
      unsubscribeStatus();
      inputSubscription.dispose();
      terminal.dispose();
    };
  }, [transport]);

  function sendMobileInput(data: string): void {
    transport.send({ type: "input", data });
  }

  return (
    <section className="terminal-surface" aria-label="Terminal">
      <div
        className="terminal-surface__viewport"
        aria-label="Terminal screen"
        ref={viewportRef}
      />
      {exitStatus ? (
        <div className="terminal-surface__exit" role="status">
          {exitStatus}
        </div>
      ) : null}
      {transportStatus === "unavailable" ? (
        <div className="terminal-surface__unavailable" role="status">
          Terminal session unavailable
        </div>
      ) : null}
      <div
        className="terminal-surface__mobile-controls"
        role="group"
        aria-label="Terminal keyboard controls"
      >
        {MOBILE_INPUTS.map((key) => (
          <button
            className="terminal-surface__key"
            key={key.label}
            type="button"
            aria-label={key.label}
            onClick={() => sendMobileInput(key.data)}
          >
            {key.display}
          </button>
        ))}
      </div>
    </section>
  );
}
