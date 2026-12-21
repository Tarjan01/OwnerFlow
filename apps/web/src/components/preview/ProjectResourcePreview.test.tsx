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
import mermaid from "mermaid";
import { ProjectResourcePreview } from "./ProjectResourcePreview";

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg aria-hidden="true"></svg>' })),
  },
}));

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
const originalScrollIntoView = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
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
  if (originalScrollIntoView) {
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollIntoView",
      originalScrollIntoView,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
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
        modifiedAt: new Date(2026, 11, 22, 10, 11, 12).toISOString(),
      }}
      onConfirmLoad={onConfirmLoad}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  expect(screen.getByRole("alertdialog")).toHaveTextContent(
    "This file is 1000001 bytes",
  );
  expect(screen.getByText("976.6 KB · 26-12-22 10:11:12")).toBeInTheDocument();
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

test("shows the Coordinator modification time without showing the resource path", () => {
  const absolutePath = "/work/owner-a/docs/guide.md";
  const modifiedAt = new Date(2026, 11, 22, 10, 11, 12).toISOString();
  render(
    <ProjectResourcePreview
      resource={{ ...resource, name: "guide.md", path: absolutePath }}
      blob={new Blob(["# Guide"], { type: "text/markdown" })}
      modifiedAt={modifiedAt}
      loading={false}
      onConfirmLoad={vi.fn()}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  expect(screen.getByText("7 B · 26-12-22 10:11:12")).toBeInTheDocument();
  expect(screen.queryByText(absolutePath)).not.toBeInTheDocument();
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
  const cells = table.querySelectorAll("th, td");
  expect(cells).toHaveLength(4);
  for (const cell of cells) {
    expect(cell).toHaveStyle({ minWidth: "4em" });
  }
});

test("scrolls a Markdown source line to the nearest preceding block", async () => {
  const scrollIntoView = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
  const markdown = "# Intro\n\nBefore\n\n## Details\n\nAfter";
  render(
    <ProjectResourcePreview
      resource={{ ...resource, name: "notes.md", path: "notes.md" }}
      blob={new Blob([markdown], { type: "text/markdown" })}
      loading={false}
      lineTarget={{ line: 6 }}
      onConfirmLoad={vi.fn()}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  const heading = await screen.findByRole("heading", { name: "Details" });
  await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  expect(scrollIntoView.mock.contexts[0]).toBe(heading);
});

test("highlights and scrolls to a referenced plain-text line on every selection", async () => {
  const scrollIntoView = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
  const source = "line one\nline two\nline three";
  const props = {
    resource: { ...resource, name: "source.ts", path: "source.ts" },
    blob: new Blob([source], { type: "text/plain" }),
    loading: false,
    onConfirmLoad: vi.fn(),
    onClose: vi.fn(),
    onRetry: vi.fn(),
  };
  const { rerender } = render(
    <ProjectResourcePreview {...props} lineTarget={{ line: 2 }} />,
  );

  const highlighted = await screen.findByText("line two", { selector: "mark" });
  expect(highlighted.closest("pre")?.textContent).toBe(source);
  await waitFor(() =>
    expect(scrollIntoView.mock.contexts[0]).toBe(highlighted),
  );
  rerender(<ProjectResourcePreview {...props} lineTarget={{ line: 2 }} />);
  await waitFor(() =>
    expect(scrollIntoView.mock.contexts[1]).toBe(highlighted),
  );
});

test("renders a Mermaid diagram in the preview with strict security", async () => {
  render(
    <ProjectResourcePreview
      resource={{
        ...resource,
        name: "Mermaid diagram",
        path: "Mermaid diagram",
      }}
      loading={false}
      mermaidSource={"flowchart TD\n  A-->B"}
      onConfirmLoad={vi.fn()}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  expect(
    await screen.findByRole("img", { name: "Mermaid diagram" }),
  ).toBeInTheDocument();
  expect(mermaid.initialize).toHaveBeenCalledWith({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
  });
  expect(mermaid.render).toHaveBeenCalledWith(
    expect.any(String),
    "flowchart TD\n  A-->B",
  );
});

test("shows Mermaid render failures inside the preview panel", async () => {
  vi.mocked(mermaid.render).mockRejectedValueOnce(new Error("Invalid diagram"));
  render(
    <ProjectResourcePreview
      resource={{
        ...resource,
        name: "Mermaid diagram",
        path: "Mermaid diagram",
      }}
      loading={false}
      mermaidSource="invalid diagram"
      onConfirmLoad={vi.fn()}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This Mermaid diagram could not be rendered.",
  );
});
