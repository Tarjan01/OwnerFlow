import { describe, expect, test } from "vitest";
import { projectDocumentReference } from "./projectDocumentReference";

describe("timeline document references", () => {
  test.each([
    ["/home/user/src/main.ts", { path: "/home/user/src/main.ts" }],
    ["/home/user/notes%3A12", { path: "/home/user/notes:12" }],
    ["/report.md", { path: "/report.md" }],
    ["/home/user/notes.md:12", { path: "/home/user/notes.md", lineNumber: 12 }],
    [
      "file:///tmp/notes%20for%20review.md#L7",
      {
        path: "/tmp/notes for review.md",
        lineNumber: 7,
      },
    ],
    [
      "file:///C:/Users/dev/main.ts:24",
      {
        path: "C:/Users/dev/main.ts",
        lineNumber: 24,
      },
    ],
    [
      "C:\\Users\\dev\\main.ts#L4",
      {
        path: "C:/Users/dev/main.ts",
        lineNumber: 4,
      },
    ],
  ])("parses %s", (source, reference) => {
    expect(projectDocumentReference(source)).toEqual(reference);
  });

  test.each([
    "https://example.com/notes.md",
    "docs/notes.md",
    "../notes.md",
    "/",
    "#details",
    "file://example.com/notes.md",
    "file:///tmp/notes.md#section",
  ])("leaves ordinary links unchanged: %s", (source) => {
    expect(projectDocumentReference(source)).toBeNull();
  });
});
