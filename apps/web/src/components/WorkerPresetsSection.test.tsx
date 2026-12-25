import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { WorkerPresetCatalogSnapshot } from "../domain";
import { WorkerPresetsSection } from "./WorkerPresetsSection";

const snapshot: WorkerPresetCatalogSnapshot = {
  presets: [
    {
      name: "Research Worker",
      model: "inherit-owner",
      effort: "inherit-owner",
      prompt: "Collect evidence for the Owner.",
      ownerDescription: "Researches scoped questions and reports evidence.",
      workspaceAccess: "read-only",
      origin: "seed",
      seedId: "research-worker",
      createdAt: "2026-10-24T10:00:00.000Z",
      updatedAt: "2026-10-24T10:00:00.000Z",
      workers: [
        {
          projectId: "project-a",
          projectName: "Example project",
          workerId: "worker-a",
          workerName: "API Research",
        },
      ],
    },
  ],
  pendingPresets: [],
  seeds: [
    {
      seedId: "research-worker",
      name: "Research Worker",
      present: true,
    },
    {
      seedId: "review-worker",
      name: "Review Worker",
      present: false,
    },
  ],
};

test("edits catalog records and confirms deletion with Worker identities", async () => {
  const user = userEvent.setup();
  const onUpdate = vi.fn(async () => {});
  const onDelete = vi.fn(async () => {});
  render(
    <WorkerPresetsSection
      status="ready"
      snapshot={snapshot}
      error={null}
      onCreate={vi.fn(async () => {})}
      onConfirmDraft={vi.fn(async () => {})}
      onUpdate={onUpdate}
      onDelete={onDelete}
      onReset={vi.fn(async () => {})}
    />,
  );

  const section = screen.getByRole("region", { name: "Worker Presets" });
  expect(section.querySelector("details")).not.toHaveAttribute("open");
  await user.click(
    within(section).getByRole("heading", { name: "Worker Presets" }),
  );

  await user.click(
    screen.getByRole("button", { name: "Edit Research Worker" }),
  );
  const nameInput = screen.getByLabelText("Name");
  await user.clear(nameInput);
  await user.type(nameInput, "Research Specialist");
  await user.click(screen.getByRole("button", { name: "Save preset" }));
  expect(onUpdate).toHaveBeenCalledWith("Research Worker", {
    name: "Research Specialist",
    model: "inherit-owner",
    effort: "inherit-owner",
    prompt: "Collect evidence for the Owner.",
    ownerDescription: "Researches scoped questions and reports evidence.",
    workspaceAccess: "read-only",
    expectedUpdatedAt: "2026-10-24T10:00:00.000Z",
  });

  await user.click(
    screen.getByRole("button", { name: "Delete Research Worker" }),
  );
  const dialog = screen.getByRole("alertdialog", {
    name: "Confirm preset deletion",
  });
  expect(
    within(dialog).getByText("1 existing Worker use this preset."),
  ).toBeTruthy();
  expect(
    within(dialog).getByText(/Example project \/ API Research \(worker-a\)/),
  ).toBeTruthy();
  await user.click(
    within(dialog).getByRole("button", { name: "Delete preset" }),
  );
  expect(onDelete).toHaveBeenCalledWith("Research Worker", {
    expectedUpdatedAt: "2026-10-24T10:00:00.000Z",
  });
});

test("creates presets and restores a deleted seed", async () => {
  const user = userEvent.setup();
  const onCreate = vi.fn(async () => {});
  const onReset = vi.fn(async () => {});
  render(
    <WorkerPresetsSection
      status="ready"
      snapshot={snapshot}
      error={null}
      onCreate={onCreate}
      onConfirmDraft={vi.fn(async () => {})}
      onUpdate={vi.fn(async () => {})}
      onDelete={vi.fn(async () => {})}
      onReset={onReset}
    />,
  );

  const section = screen.getByRole("region", { name: "Worker Presets" });
  expect(section.querySelector("details")).not.toHaveAttribute("open");
  await user.click(
    within(section).getByRole("heading", { name: "Worker Presets" }),
  );

  await user.click(screen.getByRole("button", { name: "Add Worker preset" }));
  await user.type(screen.getByLabelText("Name"), "Focused Worker");
  await user.type(screen.getByLabelText("Prompt"), "Work on the request.");
  await user.type(
    screen.getByLabelText("Owner description"),
    "Builds a scoped change.",
  );
  await user.click(screen.getByRole("button", { name: "Save preset" }));
  expect(onCreate).toHaveBeenCalledWith({
    name: "Focused Worker",
    model: "inherit-owner",
    effort: "inherit-owner",
    prompt: "Work on the request.",
    ownerDescription: "Builds a scoped change.",
    workspaceAccess: "read-only",
  });

  await user.click(screen.getByRole("button", { name: "Restore" }));
  const dialog = screen.getByRole("alertdialog", {
    name: "Confirm preset reset",
  });
  expect(
    within(dialog).getByText("Restore Review Worker to its shipped preset?"),
  ).toBeTruthy();
  await user.click(
    within(dialog).getByRole("button", { name: "Restore preset" }),
  );
  expect(onReset).toHaveBeenCalledWith("review-worker", {});
});

test("edits and clears optional context token settings", async () => {
  const user = userEvent.setup();
  const onUpdate = vi.fn(async () => {});
  const contextSnapshot: WorkerPresetCatalogSnapshot = {
    ...snapshot,
    presets: snapshot.presets.map((preset) => ({
      ...preset,
      modelContextWindow: 64000,
      modelAutoCompactTokenLimit: 56000,
    })),
  };
  render(
    <WorkerPresetsSection
      status="ready"
      snapshot={contextSnapshot}
      error={null}
      onCreate={vi.fn(async () => {})}
      onConfirmDraft={vi.fn(async () => {})}
      onUpdate={onUpdate}
      onDelete={vi.fn(async () => {})}
      onReset={vi.fn(async () => {})}
    />,
  );
  const section = screen.getByRole("region", { name: "Worker Presets" });
  await user.click(
    within(section).getByRole("heading", { name: "Worker Presets" }),
  );
  await user.click(
    screen.getByRole("button", { name: "Edit Research Worker" }),
  );
  expect(screen.getByLabelText("Context window (tokens)")).toHaveValue(64000);
  expect(screen.getByLabelText("Auto compact limit (tokens)")).toHaveValue(
    56000,
  );
  expect(screen.getByLabelText("Auto compact limit (tokens)")).toHaveAttribute(
    "max",
    "1000000",
  );
  await user.clear(screen.getByLabelText("Context window (tokens)"));
  await user.clear(screen.getByLabelText("Auto compact limit (tokens)"));
  await user.click(screen.getByRole("button", { name: "Save preset" }));
  expect(onUpdate).toHaveBeenCalledWith("Research Worker", {
    name: "Research Worker",
    model: "inherit-owner",
    effort: "inherit-owner",
    prompt: "Collect evidence for the Owner.",
    ownerDescription: "Researches scoped questions and reports evidence.",
    workspaceAccess: "read-only",
    expectedUpdatedAt: "2026-10-24T10:00:00.000Z",
  });
});
