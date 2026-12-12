import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Message } from "../../../domain";
import { MessageCard } from "./MessageCard";

function sentUserMessage(): Message {
  return {
    id: "message-1",
    authorKind: "user",
    authorLabel: "User",
    kind: "message",
    body: "Original question",
    createdAt: "2026-11-20T00:00:00.000Z",
    deliveryStatus: "sent",
    clientUserMessageId: "client-message-1",
    turnId: "turn-1",
    itemId: "provider-item-1",
  };
}

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);

afterEach(() => {
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});

function mockClipboard(writeText: Clipboard["writeText"]) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
}

test.each(["owner", "worker"] as const)(
  "copies exact Markdown from %s timeline messages",
  async (authorKind) => {
    const user = userEvent.setup();
    const body = " \n# Summary\n\n- **exact**\n";
    const message = { ...sentUserMessage(), authorKind, body };
    const writeText = vi
      .fn<Clipboard["writeText"]>()
      .mockResolvedValue(undefined);
    mockClipboard(writeText);

    render(<MessageCard message={message} />);

    await user.click(screen.getByRole("button", { name: "Copy Markdown" }));

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(body);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Markdown copied to clipboard.",
    );
  },
);

test.each([
  {
    label: "user messages",
    message: sentUserMessage(),
    presentation: "timeline" as const,
  },
  {
    label: "system messages",
    message: { ...sentUserMessage(), authorKind: "system" as const },
    presentation: "timeline" as const,
  },
  {
    label: "lifecycle events",
    message: {
      ...sentUserMessage(),
      authorKind: "owner" as const,
      kind: "event" as const,
    },
    presentation: "timeline" as const,
  },
  {
    label: "queued presentation",
    message: { ...sentUserMessage(), authorKind: "worker" as const },
    presentation: "queue" as const,
  },
])("omits Copy Markdown for $label", ({ message, presentation }) => {
  render(<MessageCard message={message} presentation={presentation} />);

  expect(
    screen.queryByRole("button", { name: "Copy Markdown" }),
  ).not.toBeInTheDocument();
});

test("explains when the Clipboard API is unavailable", async () => {
  const user = userEvent.setup();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: undefined,
  });

  render(
    <MessageCard message={{ ...sentUserMessage(), authorKind: "owner" }} />,
  );

  await user.click(screen.getByRole("button", { name: "Copy Markdown" }));

  expect(screen.getByRole("alert")).toHaveTextContent(
    "Clipboard API is unavailable in this browser or page context.",
  );
});

test("explains NotAllowedError without displaying the browser exception text", async () => {
  const user = userEvent.setup();
  const browserError = new DOMException(
    "A detailed browser-specific permission message that should stay hidden.",
    "NotAllowedError",
  );
  const writeText = vi
    .fn<Clipboard["writeText"]>()
    .mockRejectedValue(browserError);
  mockClipboard(writeText);

  render(
    <MessageCard message={{ ...sentUserMessage(), authorKind: "owner" }} />,
  );

  await user.click(screen.getByRole("button", { name: "Copy Markdown" }));

  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent(
    "Browser denied clipboard access. Check page permissions.",
  );
  expect(alert).not.toHaveTextContent(browserError.message);
});

test("shows concise feedback for other Clipboard API failures", async () => {
  const user = userEvent.setup();
  const browserError = new Error("A long browser-specific error message.");
  const writeText = vi
    .fn<Clipboard["writeText"]>()
    .mockRejectedValue(browserError);
  mockClipboard(writeText);

  render(
    <MessageCard message={{ ...sentUserMessage(), authorKind: "owner" }} />,
  );

  await user.click(screen.getByRole("button", { name: "Copy Markdown" }));

  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("Clipboard copy failed. Try again.");
  expect(alert).not.toHaveTextContent(browserError.message);
  expect(alert.textContent).toHaveLength(
    "Clipboard copy failed. Try again.".length,
  );
});

describe("MessageCard conversation revert", () => {
  test("requires confirmation and can be cancelled", async () => {
    const user = userEvent.setup();
    const onRevertMessage = vi.fn();

    render(
      <MessageCard
        message={sentUserMessage()}
        onRevertMessage={onRevertMessage}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Edit" }));
    const dialog = screen.getByRole("dialog", {
      name: "Edit conversation message",
    });
    expect(dialog).toHaveTextContent(
      "remove its turn and all later conversation history",
    );
    expect(onRevertMessage).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onRevertMessage).not.toHaveBeenCalled();
  });

  test("calls the scoped owner handler only after confirmation", async () => {
    const user = userEvent.setup();
    const message = sentUserMessage();
    const onRevertMessage = vi.fn(async () => {});

    render(<MessageCard message={message} onRevertMessage={onRevertMessage} />);

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Revert and edit" }));

    expect(onRevertMessage).toHaveBeenCalledTimes(1);
    expect(onRevertMessage).toHaveBeenCalledWith(message);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("shows service errors and allows retrying the confirmed request", async () => {
    const user = userEvent.setup();
    const onRevertMessage = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("Owner thread changed"))
      .mockResolvedValueOnce();

    render(
      <MessageCard
        message={sentUserMessage()}
        onRevertMessage={onRevertMessage}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Revert and edit" }));
    const dialog = screen.getByRole("dialog", {
      name: "Edit conversation message",
    });
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Owner thread changed",
    );

    await user.click(
      within(dialog).getByRole("button", { name: "Revert and edit" }),
    );
    expect(onRevertMessage).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test.each([
    {
      label: "assistant message",
      message: { ...sentUserMessage(), authorKind: "owner" as const },
    },
    {
      label: "unaccepted message",
      message: { ...sentUserMessage(), deliveryStatus: "queued" as const },
    },
    {
      label: "message without provider turn identity",
      message: { ...sentUserMessage(), turnId: undefined },
    },
    {
      label: "message without client identity",
      message: { ...sentUserMessage(), clientUserMessageId: undefined },
    },
    {
      label: "message without provider item identity",
      message: { ...sentUserMessage(), itemId: undefined },
    },
  ])("hides the edit action for $label", ({ message }) => {
    render(<MessageCard message={message} onRevertMessage={vi.fn()} />);

    expect(
      screen.queryByRole("button", { name: "Edit" }),
    ).not.toBeInTheDocument();
  });

  test("hides the edit action for queued presentation", () => {
    render(
      <MessageCard
        message={sentUserMessage()}
        onRevertMessage={vi.fn()}
        presentation="queue"
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Edit" }),
    ).not.toBeInTheDocument();
  });
});

test("opens local Markdown image references through the project preview", async () => {
  const user = userEvent.setup();
  const onOpenImageReference = vi.fn(() => true);
  const message = {
    ...sentUserMessage(),
    authorKind: "owner" as const,
    body: "![Gameplay](assets/gameplay.png)",
  };

  render(
    <MessageCard
      message={message}
      onOpenImageReference={onOpenImageReference}
    />,
  );

  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Open image Gameplay" }));
  expect(onOpenImageReference).toHaveBeenCalledWith("assets/gameplay.png");
});

test("keeps HTTP Markdown images browser-rendered", () => {
  const message = {
    ...sentUserMessage(),
    authorKind: "owner" as const,
    body: "![Remote](https://example.com/gameplay.png)",
  };

  render(<MessageCard message={message} onOpenImageReference={() => true} />);

  expect(screen.getByRole("img", { name: "Remote" })).toHaveAttribute(
    "src",
    "https://example.com/gameplay.png",
  );
});

test.each([
  "/home/user/temporary-documents/terrain comparison.png",
  "file:///tmp/terrain%20comparison.png",
])(
  "opens a local Markdown image link through the project preview: %s",
  async (path) => {
    const user = userEvent.setup();
    const onOpenImageReference = vi.fn(() => true);
    const message = {
      ...sentUserMessage(),
      authorKind: "owner" as const,
      body: `[Comparison](<${path}>) · [Web image](https://example.com/map.png) · [Report](./report.md)`,
    };

    render(
      <MessageCard
        message={message}
        onOpenImageReference={onOpenImageReference}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Comparison" }));
    expect(onOpenImageReference).toHaveBeenCalledWith(
      path.replaceAll(" ", "%20"),
    );
    expect(screen.getByRole("link", { name: "Web image" })).toHaveAttribute(
      "href",
      "https://example.com/map.png",
    );
    expect(screen.getByRole("link", { name: "Report" })).toHaveAttribute(
      "href",
      "./report.md",
    );
  },
);

test("shortens an absolute path label while preserving the href line target and accessible label", async () => {
  const user = userEvent.setup();
  const referencePath = "/work/owner-a/docs/guide.md";
  const onOpenDocumentReference = vi.fn(() => true);
  const message = {
    ...sentUserMessage(),
    authorKind: "owner" as const,
    body: `[${referencePath}](${referencePath}:9)`,
  };

  render(
    <MessageCard
      message={message}
      onOpenDocumentReference={onOpenDocumentReference}
      formatPath={(path) => path.replace("/work/owner-a", "@")}
    />,
  );

  const link = screen.getByRole("button", { name: "@/docs/guide.md" });
  expect(link).toHaveAttribute("title", referencePath);
  await user.click(link);
  expect(onOpenDocumentReference).toHaveBeenCalledWith({
    path: referencePath,
    lineNumber: 9,
  });
});

test("preserves nested formatting in an absolute document link label", () => {
  const referencePath = "/work/owner-a/docs/guide.md";
  const message = {
    ...sentUserMessage(),
    authorKind: "owner" as const,
    body: `[**${referencePath}**](${referencePath}:9)`,
  };

  render(
    <MessageCard
      message={message}
      onOpenDocumentReference={() => true}
      formatPath={(path) => path.replace("/work/owner-a", "@")}
    />,
  );

  expect(screen.getByRole("button", { name: referencePath })).toHaveTextContent(
    referencePath,
  );
});

test("does not shorten a POSIX path label containing a filename backslash", () => {
  const referencePath = "/work/owner-a/docs/guide\\name.md";
  const message = {
    ...sentUserMessage(),
    authorKind: "owner" as const,
    body: `[${referencePath}](<${referencePath}>)`,
  };

  render(
    <MessageCard
      message={message}
      onOpenDocumentReference={() => true}
      formatPath={(path) => path.replace("/work/owner-a", "@")}
    />,
  );

  expect(
    screen.getByRole("button", { name: referencePath }),
  ).toBeInTheDocument();
});

test.each([
  ["/tmp/review/source.ts:8", "/tmp/review/source.ts", 8],
  ["file:///tmp/review/source.md#L5", "/tmp/review/source.md", 5],
  ["C:\\review\\source.md#L7", "C:/review/source.md", 7],
])(
  "opens a local document reference in the project preview",
  async (source, path, lineNumber) => {
    const user = userEvent.setup();
    const onOpenDocumentReference = vi.fn(() => true);
    const message = {
      ...sentUserMessage(),
      authorKind: "owner" as const,
      body: `[Source](<${source}>)`,
    };

    render(
      <MessageCard
        message={message}
        onOpenDocumentReference={onOpenDocumentReference}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Source" }));
    expect(onOpenDocumentReference).toHaveBeenCalledWith({ path, lineNumber });
    expect(
      screen.queryByRole("link", { name: "Source" }),
    ).not.toBeInTheDocument();
  },
);

test("opens Mermaid fences while keeping ordinary fenced code as code", async () => {
  const user = userEvent.setup();
  const onOpenMermaidDiagram = vi.fn(() => true);
  const message = {
    ...sentUserMessage(),
    authorKind: "owner" as const,
    body: "```mermaid\ngraph TD\n  A-->B\n```\n\n```ts\nconst answer = 42;\n```",
  };

  render(
    <MessageCard
      message={message}
      onOpenMermaidDiagram={onOpenMermaidDiagram}
    />,
  );

  await user.click(
    screen.getByRole("button", { name: "Open Mermaid diagram preview" }),
  );
  expect(onOpenMermaidDiagram).toHaveBeenCalledWith("graph TD\n  A-->B");
  expect(
    screen.getByText("const answer = 42;", { selector: "code" }),
  ).toBeInTheDocument();
});

test("keeps ordinary anchors, relative links, and HTTP links as links", () => {
  const message = {
    ...sentUserMessage(),
    authorKind: "owner" as const,
    body: "[Section](#details) · [Relative](./notes.md) · [Website](https://example.com/notes.md)",
  };

  render(
    <MessageCard
      message={message}
      onOpenDocumentReference={() => true}
      onOpenMermaidDiagram={() => true}
    />,
  );

  expect(screen.getByRole("link", { name: "Section" })).toHaveAttribute(
    "href",
    "#details",
  );
  expect(screen.getByRole("link", { name: "Relative" })).toHaveAttribute(
    "href",
    "./notes.md",
  );
  expect(screen.getByRole("link", { name: "Website" })).toHaveAttribute(
    "href",
    "https://example.com/notes.md",
  );
});
