import { describe, expect, test } from "vitest";
import { estimateProtocolTextTokens } from "./compactionEstimate";

describe("Protocol compaction text estimate", () => {
  test("uses ceil UTF-8 bytes divided by four", () => {
    expect(estimateProtocolTextTokens("")).toBe(0);
    expect(estimateProtocolTextTokens("abcde")).toBe(2);
    expect(estimateProtocolTextTokens("中")).toBe(1);
    expect(estimateProtocolTextTokens("中文")).toBe(2);
  });
});
