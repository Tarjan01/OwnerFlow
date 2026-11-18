import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { ProjectResourceFileEntry } from "../../domain";
import { ProjectResourcePreview } from "./ProjectResourcePreview";

const resource: ProjectResourceFileEntry = {
  kind: "file",
  name: "diagram.png",
  path: "assets/diagram.png",
  sizeBytes: 3,
};

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(
  URL,
  "createObjectURL",
);
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(
  URL,
  "revokeObjectURL",
);

afterEach(() => {
  vi.restoreAllMocks();
  if (originalCreateObjectURL) {
    Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
  } else {
    Reflect.deleteProperty(URL, "createObjectURL");
  }
  if (originalRevokeObjectURL) {
    Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
  } else {
    Reflect.deleteProperty(URL, "revokeObjectURL");
  }
});

test("uses one object URL for image preview and download, then revokes it on close", () => {
  const createObjectURL = vi.fn(() => "blob:project-resource");
  const revokeObjectURL = vi.fn();
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: revokeObjectURL,
  });
  const onClose = vi.fn();
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

  function ClosablePreview() {
    const [open, setOpen] = useState(true);
    return open ? (
      <ProjectResourcePreview
        resource={resource}
        blob={blob}
        loading={false}
        onConfirmLoad={vi.fn()}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        onRetry={vi.fn()}
        viewportMode="desktop"
      />
    ) : null;
  }
  render(<ClosablePreview />);

  const panel = screen.getByRole("dialog", { name: "Project file preview" });
  expect(
    within(panel).getByRole("img", { name: "diagram.png" }),
  ).toHaveAttribute("src", "blob:project-resource");
  expect(
    within(panel).getByRole("link", { name: "Download image" }),
  ).toHaveAttribute("href", "blob:project-resource");
  expect(createObjectURL).toHaveBeenCalledWith(blob);
  fireEvent.click(
    within(panel).getByRole("button", { name: "Close Project file preview" }),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:project-resource");
});

test("shows exact confirmation size and sends it when accepted", () => {
  const onConfirmLoad = vi.fn();
  render(
    <ProjectResourcePreview
      resource={{ ...resource, name: "large.md", path: "large.md" }}
      loading={false}
      confirmation={{
        confirmationRequired: true,
        path: "large.md",
        sizeBytes: 1_000_001,
      }}
      onConfirmLoad={onConfirmLoad}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  expect(screen.getByRole("alertdialog")).toHaveTextContent(
    "This file is 1000001 bytes",
  );
  fireEvent.click(screen.getByRole("button", { name: "Load 1000001 bytes" }));
  expect(onConfirmLoad).toHaveBeenCalledWith(1_000_001);
});

test("renders text/plain bytes verbatim in a preformatted element", async () => {
  const text = '{"ok": true}\nLine two <b>stays text</b>';
  render(
    <ProjectResourcePreview
      resource={{ ...resource, name: "notes.png", path: "notes.png" }}
      blob={new Blob([text], { type: "text/plain" })}
      loading={false}
      onConfirmLoad={vi.fn()}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  await waitFor(() => {
    expect(screen.getByRole("dialog").querySelector("pre")?.textContent).toBe(
      text,
    );
  });
  expect(screen.getByRole("dialog").querySelector("pre b")).toBeNull();
});

test("shows FileReader errors instead of remaining in the loading state", async () => {
  vi.spyOn(FileReader.prototype, "readAsText").mockImplementation(function (
    this: FileReader,
  ) {
    this.dispatchEvent(new Event("error"));
  });
  render(
    <ProjectResourcePreview
      resource={{ ...resource, name: "notes.txt", path: "notes.txt" }}
      blob={new Blob(["plain text"], { type: "text/plain" })}
      loading={false}
      onConfirmLoad={vi.fn()}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "File contents are unavailable.",
  );
  expect(screen.queryByText("Loading file...")).not.toBeInTheDocument();
});

test("renders Markdown tables through the shared GFM renderer", async () => {
  const markdown = "| Name | Value |\n| --- | --- |\n| answer | 42 |";
  render(
    <ProjectResourcePreview
      resource={{ ...resource, name: "table.md", path: "table.md" }}
      blob={new Blob([markdown], { type: "text/markdown" })}
      loading={false}
      onConfirmLoad={vi.fn()}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  const table = await screen.findByRole("table");
  expect(
    within(table).getByRole("columnheader", { name: "Name" }),
  ).toBeInTheDocument();
  expect(within(table).getByRole("cell", { name: "42" })).toBeInTheDocument();
});
