import { describe, expect, test } from "vitest";
import { shouldCompactBeforeNextRequest } from "./compactionBudget";

const generousModelCapacity = {
  modelContextWindowTokens: 1_500_000,
  reservedTokens: 1_000,
};

describe("Protocol compaction budget", () => {
  test("uses the default 272,000-token soft threshold inclusively", () => {
    expect(
      shouldCompactBeforeNextRequest({
        ...generousModelCapacity,
        contextTokens: 271_999,
        postSampleAdditionalTokens: 0,
      }),
    ).toBe(false);
    expect(
      shouldCompactBeforeNextRequest({
        ...generousModelCapacity,
        contextTokens: 272_000,
        postSampleAdditionalTokens: 0,
      }),
    ).toBe(true);
  });

  test("uses a configurable threshold up to the absolute 1,000,000-token cap", () => {
    expect(
      shouldCompactBeforeNextRequest({
        ...generousModelCapacity,
        contextTokens: 399_999,
        postSampleAdditionalTokens: 0,
        softThresholdTokens: 400_000,
      }),
    ).toBe(false);
    expect(
      shouldCompactBeforeNextRequest({
        ...generousModelCapacity,
        contextTokens: 400_000,
        postSampleAdditionalTokens: 0,
        softThresholdTokens: 400_000,
      }),
    ).toBe(true);

    expect(
      shouldCompactBeforeNextRequest({
        ...generousModelCapacity,
        contextTokens: 999_999,
        postSampleAdditionalTokens: 0,
        softThresholdTokens: 1_000_000,
      }),
    ).toBe(false);
    expect(
      shouldCompactBeforeNextRequest({
        ...generousModelCapacity,
        contextTokens: 1_000_000,
        postSampleAdditionalTokens: 0,
        softThresholdTokens: 1_000_000,
      }),
    ).toBe(true);
  });

  test("uses the model capacity minus reservation when it is the earlier limit", () => {
    const modelCapacity = {
      modelContextWindowTokens: 100_000,
      reservedTokens: 10_000,
    };

    expect(
      shouldCompactBeforeNextRequest({
        ...modelCapacity,
        contextTokens: 89_999,
        postSampleAdditionalTokens: 0,
      }),
    ).toBe(false);
    expect(
      shouldCompactBeforeNextRequest({
        ...modelCapacity,
        contextTokens: 90_000,
        postSampleAdditionalTokens: 0,
      }),
    ).toBe(true);
  });

  test.each([
    ["new user input", 10],
    ["tool result", 10],
  ])(
    "includes only post-sample %s before the next request",
    (_source, addedTokens) => {
      // The latest totalTokens sample already covers the prior request's output.
      const base = {
        ...generousModelCapacity,
        contextTokens: 271_990,
      };

      expect(
        shouldCompactBeforeNextRequest({
          ...base,
          postSampleAdditionalTokens: addedTokens - 1,
        }),
      ).toBe(false);
      expect(
        shouldCompactBeforeNextRequest({
          ...base,
          postSampleAdditionalTokens: addedTokens,
        }),
      ).toBe(true);
    },
  );
});
