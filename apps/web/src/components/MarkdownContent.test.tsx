import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { MarkdownContent } from "./MarkdownContent";

test("renders inline and fenced code and GFM tables in the shared wrapper", () => {
  const markdown = [
    "Inline `const answer = 42`.",
    "",
    "```ts",
    "const answer = 42;",
    "```",
    "",
    "| Name | Value |",
    "| --- | --- |",
    "| answer | 42 |",
  ].join("\n");
  const { container } = render(<MarkdownContent>{markdown}</MarkdownContent>);

  const markdownRoot = container.querySelector(".markdown-content");
  expect(markdownRoot).not.toBeNull();
  expect(markdownRoot?.querySelector("p > code")).toHaveTextContent(
    "const answer = 42",
  );
  expect(markdownRoot?.querySelector("pre > code")).toHaveTextContent(
    "const answer = 42;",
  );

  const table = screen.getByRole("table");
  expect(markdownRoot?.contains(table)).toBe(true);
  expect(
    within(table).getByRole("columnheader", { name: "Name" }),
  ).toBeInTheDocument();
  expect(within(table).getByRole("cell", { name: "42" })).toBeInTheDocument();
});
