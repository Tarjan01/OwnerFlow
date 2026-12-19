import { describe, expect, test } from "vitest";
import {
  appendWorkerTemporaryDocumentsInstruction,
  readMcpToolDescriptions,
  renderOwnerDeveloperInstruction,
  renderWorkerDeveloperInstruction,
  renderTemporarySessionDeveloperInstruction,
} from "./promptRegistry";
import { readWorkerPresetSeeds } from "./worker/presetSeeds";

describe("prompt registry", () => {
  test("renders the single-owner developer instruction from the template", () => {
    const rendered = renderOwnerDeveloperInstruction({
      ownerName: "Frontend Owner",
      resolvedProfilePrompt: "Keep the UI concise and truthful.",
    });

    expect(rendered).toContain("Owner: Frontend Owner");
    expect(rendered).not.toContain("Role:");
    expect(rendered).toContain("Keep the UI concise and truthful.");
    expect(rendered).toContain("Enable the Codebase Explorer Worker");
    expect(rendered).toContain("launch the Implementation Worker");
    expect(rendered).toContain("Review Worker");
    expect(rendered).toContain(
      "Close the Worker after the task is accepted, its Artifacts have been inspected, there are no pending messages, and no further follow-up is needed.",
    );
    expect(rendered).toContain("worker_preset_read");
    expect(rendered).toContain("worker_preset_list");
    expect(rendered).toContain("Worker completion and task wrap-up");
    expect(rendered).toContain("one final consolidated summary");
    expect(rendered).toContain("Do not use sleep, polling loops");
    expect(rendered).not.toContain("implementation-worker");
    expect(rendered).not.toContain("ownerflow_worker_updates");
    expect(rendered).not.toContain("toolOutput");
  });

  test("loads the selected Owner and current Worker preset into the temporary template", async () => {
    const workerPreset = (
      await readWorkerPresetSeeds("2026-10-24T10:00:00.000Z")
    ).find((preset) => preset.seedId === "research-worker");
    if (!workerPreset) {
      throw new Error("Research seed was not loaded");
    }
    const ownerPrompt = renderTemporarySessionDeveloperInstruction({
      presetKind: "owner",
      presetId: "frontend-owner",
      permissionSummary: "Network/web search: off; local write: off",
    });
    const workerPrompt = renderTemporarySessionDeveloperInstruction({
      presetKind: "worker",
      presetId: workerPreset.name,
      workerProfilePrompt: workerPreset.prompt,
      permissionSummary: "Network/web search: on; local write: off",
    });

    expect(ownerPrompt).toContain("temporary OwnerFlow conversation");
    expect(ownerPrompt).toContain("user-facing UI behavior");
    expect(ownerPrompt).toContain("Network/web search: off");
    expect(workerPrompt).toContain("temporary OwnerFlow conversation");
    expect(workerPrompt).toContain("provide evidence, comparisons");
    expect(workerPrompt).toContain("Network/web search: on");
    expect(ownerPrompt).not.toContain("worktree is assigned");
  });

  test("renders the Worker guide, template, and preset prompt", () => {
    const rendered = renderWorkerDeveloperInstruction({
      ownerName: "Frontend Owner",
      ownerProfile: "Keep the UI concise and truthful.",
      baseCommit: "abc1234",
      workspaceAccess: "workspace-write",
      stagingPath: "/tmp/ownerflow/staging/worker-1",
      temporaryDocumentsPath: "/tmp/ownerflow/temporary/worker-1",
      researchRepositoriesPath: "/tmp/ownerflow/cloned_repositories",
      profilePrompt: "Focus on the bounded implementation task.",
    });

    expect(rendered).toContain(
      "You are a worker that is assigned to complete a specific task.",
    );
    expect(rendered).not.toContain("Update the status badge labels.");
    expect(rendered).toContain("workspace-write");
    expect(rendered).toContain("/tmp/ownerflow/staging/worker-1");
    expect(rendered).toContain("/tmp/ownerflow/temporary/worker-1");
    expect(rendered).toContain(
      "This task-provided path takes precedence over profile instructions",
    );
    expect(rendered).toContain(
      "temporary notes, checkpoints, scripts, and disposable",
    );
    expect(rendered).toContain("Do not commit or");
    expect(rendered).toMatch(/removed when this Worker is\s+closed/);
    expect(rendered).toContain("/tmp/ownerflow/cloned_repositories");
    expect(rendered).toContain("bounded implementation task");
    expect(rendered).not.toContain("research-worker");
  });

  test("appends Worker temporary document guidance idempotently", () => {
    const historical = "Original Worker instructions";
    const once = appendWorkerTemporaryDocumentsInstruction(
      historical,
      "/data/temp/worker-1",
    );

    expect(once).toContain(historical);
    expect(
      appendWorkerTemporaryDocumentsInstruction(once, "/data/temp/worker-1"),
    ).toBe(once);
    expect(
      appendWorkerTemporaryDocumentsInstruction(once, "/data/temp/worker-2"),
    ).toContain("/data/temp/worker-2");
  });

  test("routes seeded Worker checkpoints and temporary files to the task scratch path", async () => {
    const seeds = await readWorkerPresetSeeds("2026-10-24T10:00:00.000Z");
    const temporaryFileSeeds = seeds.filter((seed) =>
      [
        "experiment-worker",
        "implementation-worker",
        "research-worker",
      ].includes(seed.seedId ?? ""),
    );

    expect(temporaryFileSeeds).toHaveLength(3);
    for (const seed of temporaryFileSeeds) {
      expect(seed.prompt).toContain("/tmp/codex/workers");
    }
  });

  test("describes Worker preset discovery and creation separately", () => {
    const descriptions = readMcpToolDescriptions();
    expect(descriptions.worker_preset_list).toContain("preset");
    expect(descriptions.worker_preset_read).toContain("preset");
    expect(descriptions.create_worker).toContain("custom");
    expect(descriptions.create_worker).toContain("message");
  });

  test("describes explicit Project Memory commit separately from mutations", () => {
    const descriptions = readMcpToolDescriptions();
    expect(descriptions.memory_create).toContain(
      "does not create a Git commit",
    );
    expect(descriptions.memory_update).toContain(
      "does not create a Git commit",
    );
    expect(descriptions.memory_update).toContain(
      "`memory_read` with `full: true`",
    );
    expect(descriptions.memory_delete).toContain("explicit user approval");
    expect(descriptions.memory_delete.replace(/\s+/g, " ")).toContain(
      "does not create a Git commit",
    );
    expect(descriptions.memory_commit.replace(/\s+/g, " ")).toContain(
      "does not push",
    );
  });

  test("uses the confirmed Owner To-do MCP descriptions", () => {
    expect(readMcpToolDescriptions()).toMatchObject({
      todo_create:
        "Create one To-do item for you. Use a concise title with no more than 20 English words or 30 Chinese words. Returns its ID.",
      todo_list:
        "List unfinished To-do items. Set includeCompleted to include completed items.",
      todo_read:
        "Read one To-do item by ID, including Workers and document references.",
      todo_update:
        "Update specified fields by ID. Unspecified fields remain unchanged. workers and docs replace their full lists. Use [] to clear either list. Returns the ID.",
      todo_delete:
        "Delete one To-do item by ID. Linked documents remain intact. Returns the ID.",
    });
  });

  test("registers Persistent To-do guidance and Owner/Worker document references", () => {
    const owner = renderOwnerDeveloperInstruction({
      ownerName: "Backend Owner",
      resolvedProfilePrompt:
        "Keep the implementation within the confirmed scope.",
    });
    const worker = renderWorkerDeveloperInstruction({
      ownerName: "Backend Owner",
      ownerProfile: "Keep the implementation within the confirmed scope.",
      baseCommit: "abc1234",
      workspaceAccess: "workspace-write",
      stagingPath: "/tmp/ownerflow/staging/worker-1",
      temporaryDocumentsPath: "/tmp/ownerflow/temporary/worker-1",
      researchRepositoriesPath: "/tmp/ownerflow/cloned_repositories",
      profilePrompt: "Implement the assigned task.",
    });

    expect(owner).toContain(
      [
        "### Persistent To-do",
        "",
        "Each Owner has a persistent To-do list shared with the user.",
        "",
        "At the start of every new user task, call `todo_list` once before planning. If the runtime explicitly reports context restoration or compaction, call `todo_list` once before continuing. Review unfinished items and follow the user's latest instructions.",
        "",
        "Create To-do items for confirmed work requiring continued tracking, including delegated work, multi-step tasks, and work spanning multiple turns. Reuse existing items when applicable.",
        "",
        "Use `pending` for accepted work, `in_progress` for active work, and `completed` once acceptance criteria are verified. Keep assigned Workers and document references up to date.",
        "",
        "You can link any number of documents to one To-do item.",
        "",
        "Keep titles concise. Store detailed background, plans, and acceptance criteria in linked documents. When confirmed decisions need durable detail, create a concise document under `owner://todo/` and link it to the item.",
      ].join("\n"),
    );
    expect(owner).toContain(
      "To-do document references use `./` for the original repository, `@<shortId>/` for a worktree, and `owner://` for the current Owner's private document directory.",
    );
    expect(worker).toContain(
      "Use `./` for the original repository, `@<shortId>/` for a worktree, and `owner://` for the current Owner's private document directory.",
    );
    expect(worker).toContain("`owner://` is private to the current Owner.");
    expect(worker).toContain(
      "Put files that need to be shared in a shared root.",
    );
  });

  test("explains how to read an Artifact after Worker close", () => {
    const descriptions = readMcpToolDescriptions();
    expect(descriptions.artifact_read).toContain(
      "artifact_list({ archived: true })",
    );
    expect(descriptions.artifact_read).toContain("archiveReference");
  });
});
