import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { Message, SteerQueuedMessagesTarget } from "../../../domain";
import { QueuedMessagesDrawer } from "./QueuedMessagesDrawer";

function queuedMessage(
  id: string,
  author: "user" | "owner" | "worker" = "user",
  workerId?: string,
): Message {
  return {
    id,
    authorKind: author,
    authorLabel:
      author === "user"
        ? "User"
        : author === "owner"
          ? "Owner Backend"
          : "Worker " + workerId,
    ...(author === "user"
      ? {}
      : {
          source:
            author === "owner"
              ? { kind: "owner" as const, name: "Backend" }
              : {
                  kind: "worker" as const,
                  name: workerId ?? "Unknown",
                  workerId,
                },
        }),
    kind: "message",
    body: "Queued body " + id,
    createdAt: "2026-12-19T00:00:00.000Z",
    deliveryStatus: "queued",
    dispatchMode: "queue",
    clientUserMessageId: id,
  };
}

const target: SteerQueuedMessagesTarget = {
  kind: "worker",
  id: "worker-1",
  projectId: "project-1",
};

test("hides an empty queue and shows a collapsible count for queued messages", async () => {
  const user = userEvent.setup();
  const { rerender } = render(
    <QueuedMessagesDrawer items={[]} conversationId="conversation" />,
  );
  expect(
    screen.queryByRole("region", { name: "Queued messages" }),
  ).not.toBeInTheDocument();

  rerender(
    <QueuedMessagesDrawer
      items={[queuedMessage("one"), queuedMessage("two")]}
      conversationId="conversation"
    />,
  );
  const queue = screen.getByRole("region", { name: "Queued messages" });
  const toggle = within(queue).getByRole("button", {
    name: "Collapse queued messages, 2",
  });
  expect(toggle).toHaveTextContent("Queue (2)");
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(within(queue).getByLabelText("Queued message list")).not.toBeVisible();
});

test("caps the drawer at three visible rows and scrolls the remaining queue", async () => {
  const user = userEvent.setup();
  const items = Array.from({ length: 5 }, (_, index) =>
    queuedMessage("row-" + index),
  );
  const { container } = render(
    <QueuedMessagesDrawer items={items} conversationId="conversation" />,
  );
  const list = screen.getByLabelText("Queued message list");
  expect(list).toHaveAttribute("data-visible-row-limit", "3");
  expect(list).toHaveStyle({
    maxHeight: "calc(3 * var(--queue-row-height) + 12px)",
    overflowY: "auto",
  });
  expect(list.querySelectorAll(".queue-drawer__row")).toHaveLength(5);
  list.scrollTop = 80;
  fireEvent.scroll(list);
  expect(list.scrollTop).toBe(80);
  await user.click(
    screen.getByRole("button", { name: "Collapse queued messages, 5" }),
  );
  expect(container.querySelector(".queue-drawer")).toHaveAttribute(
    "data-expanded",
    "false",
  );
});

test("deletes one queue row and steers only its author within the current target", async () => {
  const user = userEvent.setup();
  const onRemoveQueuedMessage = vi.fn();
  const onSteerQueuedMessages = vi.fn(async () => true);
  render(
    <QueuedMessagesDrawer
      items={[
        queuedMessage("user-a"),
        queuedMessage("worker-a", "worker", "worker-1"),
        queuedMessage("worker-b", "worker", "worker-2"),
        queuedMessage("owner-a", "owner"),
      ]}
      conversationId="conversation"
      target={target}
      onRemoveQueuedMessage={onRemoveQueuedMessage}
      onSteerQueuedMessages={onSteerQueuedMessages}
    />,
  );

  const workerRow = screen
    .getByText("Queued body worker-a")
    .closest(".queue-drawer__row");
  expect(workerRow).not.toBeNull();
  await user.click(
    within(workerRow as HTMLElement).getByRole("button", {
      name: "Steer Worker worker-1 messages",
    }),
  );
  expect(onSteerQueuedMessages).toHaveBeenCalledExactlyOnceWith(target, {
    kind: "worker",
    workerId: "worker-1",
  });

  const userRow = screen
    .getByText("Queued body user-a")
    .closest(".queue-drawer__row");
  await user.click(
    within(userRow as HTMLElement).getByRole("button", { name: "Remove" }),
  );
  await user.click(screen.getByRole("button", { name: "Remove message" }));
  expect(onRemoveQueuedMessage).toHaveBeenCalledExactlyOnceWith("user-a");
  expect(onRemoveQueuedMessage).not.toHaveBeenCalledWith("worker-a");
});

test("keeps user, owner and each worker as separate author selectors", async () => {
  const user = userEvent.setup();
  const onSteerQueuedMessages = vi.fn(async () => true);
  render(
    <QueuedMessagesDrawer
      items={[
        queuedMessage("user", "user"),
        queuedMessage("owner", "owner"),
        queuedMessage("worker-1", "worker", "worker-1"),
        queuedMessage("worker-2", "worker", "worker-2"),
      ]}
      conversationId="conversation"
      target={target}
      onSteerQueuedMessages={onSteerQueuedMessages}
    />,
  );

  for (const [id, selector] of [
    ["user", { kind: "user" }],
    ["owner", { kind: "owner" }],
    ["worker-1", { kind: "worker", workerId: "worker-1" }],
    ["worker-2", { kind: "worker", workerId: "worker-2" }],
  ] as const) {
    const row = screen
      .getByText("Queued body " + id)
      .closest(".queue-drawer__row");
    await user.click(
      within(row as HTMLElement).getByRole("button", {
        name: new RegExp("^Steer "),
      }),
    );
    expect(onSteerQueuedMessages).toHaveBeenLastCalledWith(target, selector);
  }
  expect(onSteerQueuedMessages).toHaveBeenCalledTimes(4);
});
