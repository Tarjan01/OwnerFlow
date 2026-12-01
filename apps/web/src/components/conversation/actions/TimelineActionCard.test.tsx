import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { TimelineActionItem } from "../../../domain";
import { TimelineActionCard } from "./TimelineActionCard";

const formatPath = (path: string) =>
  path.startsWith("/work/owner-a")
    ? "@/" + path.slice("/work/owner-a/".length)
    : path;

test("command approval shows abbreviated cwd and expands to its full path", async () => {
  const user = userEvent.setup();
  const cwd = "/work/owner-a/subproject";
  const action: TimelineActionItem = {
    kind: "action",
    id: "command-approval-1",
    actionKind: "item/commandExecution/requestApproval",
    status: "pending",
    title: "Command approval",
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "item-1",
    startedAtMs: 1,
    command: "pnpm test --cwd /work/owner-a/subproject",
    cwd,
  };

  render(
    <TimelineActionCard
      action={action}
      onRespondAction={vi.fn(async () => {})}
      formatPath={formatPath}
    />,
  );

  expect(screen.getByText("@/subproject")).toBeInTheDocument();
  expect(
    screen.getByText("pnpm test --cwd /work/owner-a/subproject"),
  ).toBeInTheDocument();
  await user.click(screen.getByText("Show full path"));
  expect(screen.getByText(cwd)).toBeInTheDocument();
});

test("file approval shows abbreviated grant root with touch and keyboard details", async () => {
  const user = userEvent.setup();
  const grantRoot = "/work/owner-a/src";
  const action: TimelineActionItem = {
    kind: "action",
    id: "file-approval-1",
    actionKind: "item/fileChange/requestApproval",
    status: "pending",
    title: "File approval",
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "item-2",
    startedAtMs: 2,
    grantRoot,
  };

  render(
    <TimelineActionCard
      action={action}
      onRespondAction={vi.fn(async () => {})}
      formatPath={formatPath}
    />,
  );

  expect(screen.getAllByText("@/src")).toHaveLength(2);
  await user.click(screen.getByText("Show full path"));
  expect(screen.getByText(grantRoot)).toBeInTheDocument();
});
