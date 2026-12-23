import { getRecord, getString, type JsonRecord } from "../support/json";

export interface ModelRequest {
  model: string;
  instructions: string;
  input: JsonRecord[];
  tools: JsonRecord[];
  reasoning?: { effort: string };
}

export class ResponsesProvider {
  private readonly url: URL;
  constructor(
    base: string,
    private readonly key: string | undefined,
  ) {
    this.url = new URL(base.replace(/\/+$/, "") + "/responses");
    if (
      this.url.username ||
      this.url.password ||
      this.url.search ||
      this.url.hash ||
      (this.url.protocol !== "https:" &&
        !(
          this.url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(this.url.hostname)
        ))
    )
      throw new Error("Use an HTTPS API base or loopback HTTP");
  }
  async generate(
    request: ModelRequest,
    signal: AbortSignal,
    delta: (text: string) => void,
  ) {
    const response = await fetch(this.url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...(this.key ? { Authorization: "Bearer " + this.key } : {}),
      },
      body: JSON.stringify({ ...request, stream: true, store: false }),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error("Responses API HTTP " + response.status);
    }
    let pending = "";
    const reader = response.body
      .pipeThrough(new TextDecoderStream())
      .getReader();
    try {
      while (true) {
        const chunk = await reader.read();
        pending += chunk.value ?? "";
        const lines = pending.split("\n");
        pending = chunk.done ? "" : lines.pop()!;
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          let event: JsonRecord | undefined;
          try {
            event = getRecord(JSON.parse(data));
          } catch {
            throw new Error("Malformed Responses stream");
          }
          if (event?.type === "response.output_text.delta")
            delta(getString(event.delta) ?? "");
          if (event?.type === "response.completed") {
            const result = getRecord(event.response);
            if (!Array.isArray(result?.output))
              throw new Error("Missing response output");
            const calls = [];
            let text = "";
            for (const item of result.output) {
              if (item.type === "message") {
                for (const part of item.content)
                  text += part.text ?? part.refusal ?? "";
              } else if (item.type === "function_call") {
                if (
                  !item.call_id ||
                  typeof item.name !== "string" ||
                  typeof item.arguments !== "string"
                )
                  throw new Error("Invalid tool call");
                calls.push({
                  type: "function_call",
                  name: String(item.name),
                  arguments: String(item.arguments),
                  call_id: String(item.call_id),
                });
              }
            }
            if (!calls.length && !text) throw new Error("Empty model response");
            return { text, calls, usage: getRecord(result.usage) };
          }
          if (
            ["error", "response.failed", "response.incomplete"].includes(
              String(event?.type),
            )
          )
            throw new Error("Responses API " + event?.type);
        }
        if (chunk.done)
          throw new Error("Responses stream ended before completion");
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
}
