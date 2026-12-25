import { expect, test } from "vitest";
import { join } from "node:path";
import { replaceProtocolPathAliases } from "./pathAliases";

test("replaces confirmed aliases only and leaves ./ unchanged", () => {
  const aliases = {
    ownerRoot: "/private/owner",
    memoryRoot: "/repo/FlowMemory",
    artifactReferences: new Map([["Research/report", "/artifacts/report.md"]]),
    worktrees: new Map([["a1b2c3d4", "/worktree/owner-a1b2c3d4"]]),
  };
  expect(
    replaceProtocolPathAliases(
      "cat owner://draft.md && cat memory://note.md && cat artifact://Research/report && cat @a1b2c3d4/src/index.ts && cat ./relative.ts",
      aliases,
    ),
  ).toBe(
    "cat " +
      join("/private/owner", "draft.md") +
      " && cat " +
      join("/repo/FlowMemory", "note.md") +
      " && cat /artifacts/report.md && cat " +
      join("/worktree/owner-a1b2c3d4", "src/index.ts") +
      " && cat ./relative.ts",
  );
});

test("rejects traversal and unknown artifact aliases", () => {
  const aliases = {
    ownerRoot: "/private/owner",
    memoryRoot: "/repo/FlowMemory",
    artifactReferences: new Map<string, string>(),
    worktrees: new Map<string, string>(),
  };
  expect(() =>
    replaceProtocolPathAliases("cat owner://../secret", aliases),
  ).toThrow("escaped its caller root");
  expect(() =>
    replaceProtocolPathAliases("cat artifact://Other/private", aliases),
  ).toThrow("not available to this caller");
});
