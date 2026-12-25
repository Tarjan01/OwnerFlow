import { describe, expect, test } from "vitest";
import { validateProtocolCompactionTokenLimit } from "./compactionLimit";

describe("Protocol compaction limit validation", () => {
  test("keeps an absent value absent and accepts the configured range", () => {
    expect(validateProtocolCompactionTokenLimit(undefined)).toBeUndefined();
    expect(validateProtocolCompactionTokenLimit(1)).toBe(1);
    expect(validateProtocolCompactionTokenLimit(1_000_000)).toBe(1_000_000);
  });

  test("rejects values outside the per-agent soft-limit range", () => {
    for (const value of [0, -1, 1.5, 1_000_001, Number.MAX_SAFE_INTEGER]) {
      expect(() => validateProtocolCompactionTokenLimit(value)).toThrow(
        "modelAutoCompactTokenLimit must be an integer from 1 to 1000000",
      );
    }
  });
});
