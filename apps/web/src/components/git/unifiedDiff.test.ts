import { expect, test } from "vitest";
import { parseUnifiedDiff } from "./unifiedDiff";

test("parses repeated file changes across all Git diff layers", () => {
  const files = parseUnifiedDiff(
    [
      "=== Committed: target base -> Owner head ===",
      "diff --git a/src/app.ts b/src/app.ts",
      "index 123..456 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -4,2 +4,2 @@",
      " old line",
      "-before",
      "+after",
      "=== Staged: Owner HEAD -> index ===",
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1 +1 @@",
      "-staged before",
      "+staged after",
      "=== Unstaged: index -> worktree ===",
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1 +1 @@",
      "-working before",
      "+working after",
      "=== Untracked files ===",
      "diff --git a/new.txt b/new.txt",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1 @@",
      "+new file",
    ].join("\n"),
  );

  expect(files.map((file) => file.layer)).toEqual([
    "Committed",
    "Staged",
    "Unstaged",
    "Untracked",
  ]);
  expect(files.map((file) => file.path)).toEqual([
    "src/app.ts",
    "src/app.ts",
    "src/app.ts",
    "new.txt",
  ]);
  expect(files[0]?.hunks[0]?.lines).toEqual([
    { kind: "context", oldLine: 4, newLine: 4, text: "old line" },
    { kind: "deletion", oldLine: 5, text: "before" },
    { kind: "addition", newLine: 5, text: "after" },
  ]);
});

test("decodes quoted Git paths with spaces and UTF-8 octal escapes", () => {
  const files = parseUnifiedDiff(
    [
      'diff --git "a/notes/\\346\\227\\245 \\355\\225\\234.md" "b/notes/\\346\\227\\245 \\355\\225\\234.md"',
      '--- "a/notes/\\346\\227\\245 \\355\\225\\234.md"',
      '+++ "b/notes/\\346\\227\\245 \\355\\225\\234.md"',
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n"),
  );

  expect(files[0]?.path).toBe("notes/日 한.md");
});

test("represents binary and metadata-only changes without line hunks", () => {
  const files = parseUnifiedDiff(
    [
      "=== Committed: target base -> Owner head ===",
      "diff --git a/assets/image comparison.png b/assets/image comparison.png",
      "index 123..456 100644",
      "GIT binary patch",
      "literal 3",
      "abc",
      "=== Committed: target base -> Owner head ===",
      "diff --git a/scripts/run demo.sh b/scripts/run demo.sh",
      "old mode 100644",
      "new mode 100755",
      "diff --git a/old draft.txt b/new draft.txt",
      "similarity index 100%",
      "rename from old draft.txt",
      "rename to new draft.txt",
    ].join("\n"),
  );

  expect(files).toMatchObject([
    {
      path: "assets/image comparison.png",
      kind: "binary",
      metadata: ["index 123..456 100644", "Binary file changed"],
      hunks: [],
    },
    {
      path: "scripts/run demo.sh",
      kind: "metadata",
      metadata: ["old mode 100644", "new mode 100755"],
      hunks: [],
    },
    {
      path: "new draft.txt",
      oldPath: "old draft.txt",
      kind: "metadata",
      hunks: [],
    },
  ]);
});

test("returns an empty file list for an empty diff", () => {
  expect(parseUnifiedDiff("")).toEqual([]);
});

test("rejects a hunk that cannot be represented", () => {
  expect(() =>
    parseUnifiedDiff(
      [
        "=== Committed: target base -> Owner head ===",
        "diff --git a/file.txt b/file.txt",
        "--- a/file.txt",
        "+++ b/file.txt",
        "@@ -1,2 +1,1 @@",
        "-removed",
        "+added",
      ].join("\n"),
    ),
  ).toThrow("Incomplete unified diff hunk");
});
