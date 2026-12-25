import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

import {
  PROTOCOL_CONTRACT_VERSION,
  type ProtocolEventV1,
  type ProtocolSessionRefV1,
} from "./index";

describe("agent protocol contract boundary", () => {
  test("is versioned and has a provider-neutral session ref", () => {
    const ref: ProtocolSessionRefV1 = {
      version: PROTOCOL_CONTRACT_VERSION,
      runtimeId: "runtime-opaque",
      sessionId: "session-opaque",
      provider: "openai-responses",
      continuationId: "response-opaque",
      cache: { key: "stable-prefix", retention: "24h" },
      providerState: { extension: { retained: true } },
    };
    expect(ref.version).toBe(1);
    expect(ref.runtimeId).toBe("runtime-opaque");
    expect(ref.providerState).toEqual({ extension: { retained: true } });
  });

  test("does not import Coordinator or App Server modules/request names", async () => {
    const [contract, adapter, index] = await Promise.all(
      ["contract.ts", "openaiResponses.ts", "index.ts"].map((file) =>
        readFile(new URL(`./${file}`, import.meta.url), "utf8"),
      ),
    );
    const source = `${contract}\n${adapter}\n${index}`;
    expect(source).not.toMatch(
      /apps\/coordinator|app-server|AppServer|thread\/(?:start|resume)|turn\/(?:start|steer|interrupt)/,
    );
  });

  test("normalized events expose text, reasoning, tool, terminal and usage kinds", () => {
    const kinds: ProtocolEventV1["type"][] = [
      "text",
      "reasoning",
      "tool_call",
      "usage",
      "turn_terminal",
      "error",
      "provider_event",
    ];
    expect(kinds).toContain("text");
    expect(kinds).toContain("reasoning");
    expect(kinds).toContain("tool_call");
    expect(kinds).toContain("turn_terminal");
  });
});
