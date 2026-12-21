import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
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

describe("MessageCard message timestamps", () => {
  const timestamp = new Date(2026, 11, 15, 21, 6).toISOString();

  test.each([
    { authorKind: "user" as const, authorLabel: "User" },
    { authorKind: "owner" as const, authorLabel: "Owner" },
    { authorKind: "worker" as const, authorLabel: "Worker Alice" },
  ])(
    "renders a local 24-hour time for a sent $authorKind message",
    (author) => {
      const { container } = render(
        <MessageCard
          message={{
            ...sentUserMessage(),
            authorKind: author.authorKind,
            authorLabel: author.authorLabel,
            timestamp,
          }}
        />,
      );

      const time = container.querySelector(".message__timestamp");
      expect(time?.tagName).toBe("TIME");
      expect(time).toHaveTextContent("21:06");
      expect(time).toHaveAttribute("dateTime", timestamp);
    },
  );

  test.each([
    "sample",
    "not-sent",
    "sending",
    "queued",
    "uncertain",
    "failed",
  ] as const)("does not show a sent time for %s messages", (deliveryStatus) => {
    const { container } = render(
      <MessageCard
        message={{
          ...sentUserMessage(),
          timestamp,
          deliveryStatus,
        }}
      />,
    );

    expect(container.querySelector(".message__timestamp")).toBeNull();
  });

  test.each([
    {
      label: "system messages",
      message: { ...sentUserMessage(), authorKind: "system" as const },
      presentation: "timeline" as const,
    },
    {
      label: "lifecycle events",
      message: {
        ...sentUserMessage(),
        kind: "event" as const,
        authorKind: "owner" as const,
      },
      presentation: "timeline" as const,
    },
    {
      label: "queued presentation",
      message: sentUserMessage(),
      presentation: "queue" as const,
    },
    {
      label: "messages without trusted timestamps",
      message: sentUserMessage(),
      presentation: "timeline" as const,
    },
  ])("omits times for $label", ({ message, presentation }) => {
    const { container } = render(
      <MessageCard
        message={{ ...message, timestamp: undefined }}
        presentation={presentation}
      />,
    );

    expect(container.querySelector(".message__timestamp")).toBeNull();
  });
});

describe("MessageCard Markdown source", () => {
  test.each(["owner", "worker"] as const)(
    "opens the exact read-only Markdown source for a %s message",
    async (authorKind) => {
      const user = userEvent.setup();
      const body = " \n# Summary\n\n- **exact**\n```ts\nlet value = 1;\n```\n";
      const authorLabel = authorKind === "owner" ? "Owner" : "Worker Alice";
      const message = { ...sentUserMessage(), authorKind, authorLabel, body };

      render(<MessageCard message={message} />);

      expect(screen.getByRole("heading", { name: "Summary" })).toBeVisible();
      const viewMarkdown = screen.getByRole("button", {
        name: "View Markdown",
      });
      expect(viewMarkdown).toHaveClass("text-button", "icon-text-button");
      expect(viewMarkdown.parentElement).toHaveClass("message__queue-actions");
      expect(
        viewMarkdown.querySelector(".icon-text-button__icon svg"),
      ).toBeInTheDocument();
      expect(
        viewMarkdown.querySelector(".icon-text-button__label"),
      ).toHaveTextContent("View Markdown");
      await user.click(viewMarkdown);

      const source = screen.getByRole("textbox", {
        name: authorLabel + " Markdown source",
      });
      expect(source).toHaveValue(body);
      expect(source).toHaveAttribute("readonly");
      expect(source).toHaveAttribute("wrap", "off");
      expect(source).toHaveFocus();
      expect((source as HTMLTextAreaElement).selectionStart).toBe(0);
      expect((source as HTMLTextAreaElement).selectionEnd).toBe(body.length);
      expect(
        screen.getByRole("button", { name: "Show rendered message" }),
      ).toHaveAttribute("aria-expanded", "true");
    },
  );

  test("renders persisted images at their markers and keeps the Markdown source literal", async () => {
    const user = userEvent.setup();
    const body = "Before [Image #1] after";
    const start = body.indexOf("[Image #1]");
    const message: Message = {
      ...sentUserMessage(),
      authorKind: "owner",
      authorLabel: "Owner",
      body,
      inlineImages: [
        {
          id: "stored-image-1",
          placeholder: "[Image #1]",
          start,
          end: start + "[Image #1]".length,
        },
      ],
    };

    render(<MessageCard message={message} conversationId="conversation-1" />);

    expect(screen.getByRole("img", { name: "Image #1" })).toHaveAttribute(
      "src",
      expect.stringContaining(
        "/api/conversations/conversation-1/images/stored-image-1",
      ),
    );
    await user.click(screen.getByRole("button", { name: "View Markdown" }));
    expect(
      screen.getByRole("textbox", { name: "Owner Markdown source" }),
    ).toHaveValue(body);
  });

  test.each(["timeline", "queue"] as const)(
    "renders every persisted image in %s order when refs arrive out of order",
    (presentation) => {
      const body = "First [Image #1], then [Image #2].";
      const firstStart = body.indexOf("[Image #1]");
      const secondStart = body.indexOf("[Image #2]");
      const message: Message = {
        ...sentUserMessage(),
        body,
        inlineImages: [
          {
            id: "stored-image-2",
            placeholder: "[Image #2]",
            start: secondStart,
            end: secondStart + "[Image #2]".length,
          },
          {
            id: "stored-image-1",
            placeholder: "[Image #1]",
            start: firstStart,
            end: firstStart + "[Image #1]".length,
          },
        ],
      };

      render(
        <MessageCard
          message={message}
          conversationId="conversation-1"
          presentation={presentation}
        />,
      );

      const images = screen.getAllByRole("img");
      expect(images).toHaveLength(2);
      expect(images[0]).toHaveAccessibleName("Image #1");
      expect(images[0]).toHaveAttribute(
        "src",
        expect.stringContaining(
          "/api/conversations/conversation-1/images/stored-image-1",
        ),
      );
      expect(images[1]).toHaveAccessibleName("Image #2");
      expect(images[1]).toHaveAttribute(
        "src",
        expect.stringContaining(
          "/api/conversations/conversation-1/images/stored-image-2",
        ),
      );
    },
  );

  test("renders queued images from their persisted attachment IDs", () => {
    const body = "Queued [Image #1]";
    const start = body.indexOf("[Image #1]");
    const message: Message = {
      ...sentUserMessage(),
      body,
      deliveryStatus: "queued",
      requiresRetry: true,
      inlineImages: [
        {
          id: "queued-image-1",
          placeholder: "[Image #1]",
          start,
          end: start + "[Image #1]".length,
        },
      ],
    };

    render(
      <MessageCard
        message={message}
        conversationId="conversation-1"
        presentation="queue"
      />,
    );

    expect(screen.getByRole("img", { name: "Image #1" })).toHaveAttribute(
      "src",
      expect.stringContaining(
        "/api/conversations/conversation-1/images/queued-image-1",
      ),
    );
  });

  test("keeps a selected fragment through a same-message rerender and restores rendered Markdown", async () => {
    const user = userEvent.setup();
    const body =
      "# Summary\n\n- **select this fragment**\n\n[Reference](./guide.md)";
    const message = {
      ...sentUserMessage(),
      authorKind: "owner" as const,
      authorLabel: "Owner",
      body,
    };
    const { rerender } = render(<MessageCard message={message} />);

    await user.click(screen.getByRole("button", { name: "View Markdown" }));
    const source = screen.getByRole("textbox", {
      name: "Owner Markdown source",
    });
    const selectionStart = body.indexOf("select this fragment");
    const selectionEnd = selectionStart + "select this fragment".length;
    (source as HTMLTextAreaElement).setSelectionRange(
      selectionStart,
      selectionEnd,
    );
    fireEvent.click(source);
    expect((source as HTMLTextAreaElement).selectionStart).toBe(selectionStart);
    expect((source as HTMLTextAreaElement).selectionEnd).toBe(selectionEnd);
    source.blur();
    source.focus();
    expect((source as HTMLTextAreaElement).selectionStart).toBe(selectionStart);
    expect((source as HTMLTextAreaElement).selectionEnd).toBe(selectionEnd);

    rerender(
      <MessageCard message={{ ...message, deliveryStatus: "queued" }} />,
    );

    const rerenderedSource = screen.getByRole("textbox", {
      name: "Owner Markdown source",
    });
    expect(rerenderedSource).toBe(source);
    expect(rerenderedSource).toHaveFocus();
    expect((rerenderedSource as HTMLTextAreaElement).selectionStart).toBe(
      selectionStart,
    );
    expect((rerenderedSource as HTMLTextAreaElement).selectionEnd).toBe(
      selectionEnd,
    );

    const showRenderedMessage = screen.getByRole("button", {
      name: "Show rendered message",
    });
    expect(showRenderedMessage).toHaveClass("text-button", "icon-text-button");
    expect(showRenderedMessage.parentElement).toHaveClass(
      "message__queue-actions",
    );
    await user.click(showRenderedMessage);
    expect(
      screen.queryByRole("textbox", { name: "Owner Markdown source" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Summary" })).toBeVisible();
    expect(
      screen.getByText("select this fragment", { selector: "strong" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Reference" })).toHaveAttribute(
      "href",
      "./guide.md",
    );
  });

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
  ])("omits the source toggle for $label", ({ message, presentation }) => {
    render(<MessageCard message={message} presentation={presentation} />);

    expect(
      screen.queryByRole("button", { name: "View Markdown" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Show rendered message" }),
    ).not.toBeInTheDocument();
  });
});

test("keeps the uncertain retry warning consistent in its label, title, and visible text", () => {
  const retryLabel = "Send again (may duplicate)";
  const message = {
    ...sentUserMessage(),
    deliveryStatus: "uncertain" as const,
    dispatchMode: "queue" as const,
    requiresRetry: true,
  };

  render(
    <MessageCard
      message={message}
      presentation="queue"
      onRetryQueuedMessage={() => undefined}
    />,
  );

  const retry = screen.getByRole("button", { name: retryLabel });
  expect(retry).toHaveAttribute("title", retryLabel);
  expect(retry.querySelector(".message__queue-action-label")).toHaveTextContent(
    retryLabel,
  );
  expect(retry).toHaveClass(
    "icon-button",
    "icon-text-button",
    "message__queue-action",
  );
  expect(retry).not.toHaveClass("text-button");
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

    const editButton = screen.getByRole("button", { name: "Edit" });
    expect(editButton).toHaveClass("text-button", "icon-text-button");
    expect(editButton.parentElement).toHaveClass("message__queue-actions");
    await user.click(editButton);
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
