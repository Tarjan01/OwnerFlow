import { afterEach, describe, expect, test, vi } from "vitest";
import { fetchCoordinatorState } from "./coordinator";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Coordinator HTTP client", () => {
  test("preserves an API error detail in the rejected request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error: "Coordinator request failed",
          detail: "Provider rejected the request",
        }),
      }),
    );

    await expect(fetchCoordinatorState()).rejects.toThrow(
      "Coordinator request failed: Provider rejected the request",
    );
  });
});
