import { describe, expect, test } from "vitest";
import { getPromptCatalog, readPrompt } from "./promptCatalog";
import { readWorkerPresetSeeds } from "./worker/presetSeeds";

describe("prompt catalog", () => {
  test("exposes the file-backed prompts and current Worker presets", async () => {
    const catalog = getPromptCatalog(
      await readWorkerPresetSeeds("2026-10-24T10:00:00.000Z"),
    );
    const ids = new Set(catalog.entries.map((entry) => entry.id));

    expect(ids).toContain("owner-system");
    expect(ids).toContain("owner-project-template");
    expect(ids).toContain("worker-system");
    expect(ids).toContain("worker-task-template");
    expect(ids).toContain("temporary-system");
    expect(ids).toContain("mcp-tool:memory_read");
    expect(catalog.ownerPresets).toHaveLength(3);
    expect(catalog.workerPresets).toHaveLength(4);
    expect(catalog.ownerPresets[0]?.prompt).toBe(
      readPrompt("owner-profile:frontend-owner"),
    );
  });

  test("keeps prompt paths inside the shipped prompts directory", async () => {
    const catalog = getPromptCatalog(
      await readWorkerPresetSeeds("2026-10-24T10:00:00.000Z"),
    );

    expect(
      catalog.entries.every((entry) => entry.path.startsWith("prompts/")),
    ).toBe(true);
    expect(
      catalog.entries.some((entry) => entry.text.trim().length === 0),
    ).toBe(false);
  });
});
