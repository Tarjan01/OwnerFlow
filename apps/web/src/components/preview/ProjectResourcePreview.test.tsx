import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { ProjectResourceFileEntry } from "../../domain";
import { ProjectResourcePreview } from "./ProjectResourcePreview";

const resource: ProjectResourceFileEntry = {
  kind: "file",
  name: "diagram.png",
  path: "assets/diagram.png",
  sizeBytes: 3,
  previewKind: "image",
  mediaType: "image/png",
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
      resource={{ ...resource, name: "large.md", previewKind: "markdown" }}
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
