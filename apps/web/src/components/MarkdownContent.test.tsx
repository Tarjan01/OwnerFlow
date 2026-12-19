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

test("renders bold ending in Chinese punctuation next to Chinese text", () => {
  const emphasized =
    "每个 AI viewer 实际收到的 token ID 顺序和 side records，必须与该输入对应的审计导出逐项一致。";
  const following =
    "中间件可以处理连接、协议和场景组装，模型或策略不处理通信。";

  render(
    <MarkdownContent>{`同意。 **${emphasized}**${following}`}</MarkdownContent>,
  );

  const bold = screen.getByText(emphasized, { selector: "strong" });
  expect(bold.parentElement?.textContent).toBe(
    `同意。 ${emphasized}${following}`,
  );
});
