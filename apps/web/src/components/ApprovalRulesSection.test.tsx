import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  ApprovalRulesSnapshot,
  AutomaticCommandApprovalSettings,
  GlobalApprovalRule,
} from "../domain";
import { ApprovalRulesSection } from "./ApprovalRulesSection";

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2030-01-02T03:04:04.000Z") });
});

afterEach(() => {
  vi.useRealTimers();
});

test("shows Off at timed expiry without saving or discarding rule edits", async () => {
  const rule: GlobalApprovalRule = {
    id: "safe-command",
    kind: "command",
    pattern: "^git status$",
    decision: "accept",
    reason: "Existing rule",
  };
  const snapshot: ApprovalRulesSnapshot = {
    status: "available",
    rules: [rule],
  };
  const automaticCommandApproval: AutomaticCommandApprovalSettings = {
    mode: "timed",
    expiresAt: "2030-01-02T03:04:05.000Z",
  };
  const onSave = vi.fn(async (rules: GlobalApprovalRule[]) => ({
    status: "available" as const,
    rules,
  }));
  const onUpdateAutomaticCommandApproval = vi.fn(async () => ({
    mode: "off" as const,
  }));

  render(
    <ApprovalRulesSection
      snapshot={snapshot}
      automaticCommandApproval={automaticCommandApproval}
      onSave={onSave}
      onUpdateAutomaticCommandApproval={onUpdateAutomaticCommandApproval}
    />,
  );

  const section = screen.getByRole("region", { name: "Global Approval Rules" });
  fireEvent.click(
    within(section).getByRole("heading", { name: "Global Approval Rules" }),
  );
  const mode = within(section).getByLabelText("Automatic command approvals");
  const pattern = within(section).getByDisplayValue("^git status$");
  expect(mode).toHaveValue("timed");
  fireEvent.change(pattern, { target: { value: "^git status --short$" } });

  act(() => {
    vi.advanceTimersByTime(1000);
  });

  expect(mode).toHaveValue("off");
  expect(pattern).toHaveValue("^git status --short$");
  expect(within(section).queryByText(/Expires at/)).not.toBeInTheDocument();
  expect(onSave).not.toHaveBeenCalled();
  expect(onUpdateAutomaticCommandApproval).not.toHaveBeenCalled();
});
