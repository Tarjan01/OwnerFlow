import { render, screen, within } from "@testing-library/react";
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
      body: `[Comparison](<${path}>) · [Web image](https://example.com/map.png) · [Report](/report.md)`,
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
      "/report.md",
    );
  },
);
