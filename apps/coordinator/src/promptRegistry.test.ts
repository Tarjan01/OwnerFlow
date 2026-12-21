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
    expect(rendered).not.toContain("worker_preset_read");
    expect(rendered).toContain("worker_preset_list");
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

    expect(ownerPrompt).toContain("Network/web search: off");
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

    expect(rendered).toContain("workspace-write");
    expect(rendered).toContain("/tmp/ownerflow/staging/worker-1");
    expect(rendered).toContain("/tmp/ownerflow/temporary/worker-1");
    expect(rendered).toContain("/tmp/ownerflow/cloned_repositories");
    expect(rendered).toContain("bounded implementation task");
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
    expect(temporaryFileSeeds.every((seed) => seed.prompt.trim())).toBe(true);
  });

  test("describes Worker preset discovery and creation separately", () => {
    const descriptions = readMcpToolDescriptions();
    expect(descriptions).not.toHaveProperty("worker_preset_read");
    expect(descriptions).toHaveProperty("worker_preset_list");
    expect(descriptions).toHaveProperty("create_worker");
  });

  test("describes Owner sender roles in Worker details", () => {
    expect(readMcpToolDescriptions()).toHaveProperty("worker_read");
  });

  test("registers unified document and Memory tools", () => {
    const descriptions = readMcpToolDescriptions();
    expect(descriptions).toHaveProperty("document");
    expect(descriptions).toHaveProperty("document_create");
    expect(descriptions).toHaveProperty("memory_commit");
    expect(descriptions).not.toHaveProperty("memory_read");
    expect(descriptions).not.toHaveProperty("owner_file_read");
  });

  test("registers the Owner To-do description", () => {
    expect(readMcpToolDescriptions()).toHaveProperty("todo");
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

    expect(owner).toContain("Backend Owner");
    expect(worker).toContain("Backend Owner");
    for (const prompt of [owner, worker]) {
      expect(prompt).toContain("./");
      expect(prompt).toContain("@<shortId>/");
      expect(prompt).toContain("owner://");
    }
  });

  test("explains how to read an Artifact after Worker close", () => {
    const descriptions = readMcpToolDescriptions();
    expect(descriptions.artifact_list).toContain(
      "artifact_list({ archived: true })",
    );
    expect(descriptions.artifact_list).toContain(
      "artifact://<archiveReference>",
    );
    expect(descriptions.artifact_list).toContain(
      "artifact://<workerName>/<documentName>",
    );
  });
});
