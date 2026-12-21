import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { DocumentListItem } from "./DocumentListItem";
import { FileTypeIcon, formatFileSize } from "./fileDisplay";

test("renders a compact one-line file row with a fixed size-only metadata slot", () => {
  const size = formatFileSize(1_023_898);
  expect(size).toBe("999.9 KB");

  render(
    <DocumentListItem
      name="a-long-file-name-that-will-be-truncated.ts"
      meta={size}
      depth={0}
      onSelect={() => {}}
    />,
  );

  const row = screen.getByRole("button", {
    name: "a-long-file-name-that-will-be-truncated.ts, 999.9 KB",
  });
  expect(row).toHaveClass("document-list-item");
  expect(row.querySelector(".document-list-item__label")).toHaveClass(
    "typography-medium",
  );
  expect(row.querySelector(".document-list-item__meta")).toHaveTextContent(
    "999.9 KB",
  );
  expect(row.querySelector(".document-list-item__meta")).toHaveClass(
    "typography-small",
  );
});

test("uses the shared file-type icon mapping for document and edited-file paths", () => {
  const { container } = render(
    <>
      <DocumentListItem name="src/app.tsx" depth={0} onSelect={() => {}} />
      <FileTypeIcon path="docs/guide.md" />
    </>,
  );

  expect(container.querySelector(".lucide-file-code-2")).toBeInTheDocument();
  expect(container.querySelector(".lucide-file-text")).toBeInTheDocument();
});
