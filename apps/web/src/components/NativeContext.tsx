import { useState } from "react";
type Snapshot = {
  created: string;
  turnId: string;
  status: string;
  cwd: string;
  writable: boolean;
  estimatedTokens: number;
  source: { kind: string; [key: string]: unknown };
  usage?: { input_tokens: number; output_tokens: number };
  request: {
    model: string;
    input: { role?: string; type?: string }[];
    tools: { name: string }[];
  };
};
export function NativeContext({ data }: { data: unknown }) {
  const [selection, setSelection] = useState(-1);
  const snapshots = (data as { thread?: { snapshots?: Snapshot[] } } | null)
    ?.thread?.snapshots;
  if (!Array.isArray(snapshots) || !snapshots.length) return null;
  const snapshot = snapshots[selection] ?? snapshots[snapshots.length - 1];
  return (
    <section className="inspector-section">
      <h3>Native context</h3>
      <label>
        Model request{" "}
        <select
          value={selection}
          onChange={(event) => setSelection(Number(event.target.value))}
        >
          <option value={-1}>Latest</option>
          {snapshots.map((entry, index) => (
            <option key={index} value={index}>
              {index + 1} · {entry.source.kind} · {entry.created}
            </option>
          ))}
        </select>
      </label>
      <p>
        {snapshot.request.model} · {snapshot.status} ·{" "}
        {snapshot.writable ? "Workspace write" : "Read only"}
      </p>
      <p>{snapshot.cwd}</p>
      <p>
        Estimated input {snapshot.estimatedTokens} tokens ·{" "}
        {snapshot.usage
          ? "Actual input " +
            snapshot.usage.input_tokens +
            " · output " +
            snapshot.usage.output_tokens
          : "Usage unavailable"}
      </p>
      {Object.entries(snapshot.source).map(([key, value]) => (
        <details key={key}>
          <summary>{key}</summary>
          <pre>
            {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
          </pre>
        </details>
      ))}
      <h4>Input order</h4>
      {snapshot.request.input.map((message, index) => (
        <details key={index}>
          <summary>
            {index + 1} · {message.role ?? message.type}
          </summary>
          <pre>{JSON.stringify(message, null, 2)}</pre>
        </details>
      ))}
      <h4>Available tools</h4>
      {snapshot.request.tools.map((tool) => (
        <details key={tool.name}>
          <summary>{tool.name}</summary>
          <pre>{JSON.stringify(tool, null, 2)}</pre>
        </details>
      ))}
      <details>
        <summary>Request and usage</summary>
        <pre>{JSON.stringify(snapshot, null, 2)}</pre>
      </details>
      <p>Provider-managed instructions unavailable.</p>
    </section>
  );
}
