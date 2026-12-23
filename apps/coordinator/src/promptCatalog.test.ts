import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { getPromptCatalog, readPrompt } from "./promptCatalog";
import { promptRoot, writePrompt } from "./promptCatalog";
import { readWorkerPresetSeeds } from "./worker/presetSeeds";

let dataDir: string | undefined;
let previousDataDir: string | undefined;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ownerflow-prompt-catalog-"));
  previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataDir;
});

afterEach(async () => {
  if (previousDataDir === undefined) {
    delete process.env.OWNERFLOW_DATA_DIR;
  } else {
    process.env.OWNERFLOW_DATA_DIR = previousDataDir;
  }
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
  dataDir = undefined;
  previousDataDir = undefined;
});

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
    expect(ids).toContain("mcp-tool:document");
    expect(ids).toContain("mcp-tool:document_create");
    expect(ids).toContain("mcp-tool:todo");
    expect(ids).toContain("mcp-tool:worker_preset_list");
    expect(ids).not.toContain("mcp-tool:worker_preset_read");
    expect(ids).not.toContain("mcp-tool:memory_read");
    expect(catalog.ownerPresets).toHaveLength(4);
    expect(catalog.ownerPresets[3]?.prompt).toContain("competing hypotheses");
    expect(catalog.workerPresets).toHaveLength(5);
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

  test("stores edits in app data without changing the shipped prompt", async () => {
    const promptId = "owner-profile:frontend-owner";
    const shippedText = (
      await readFile(promptRoot("profiles/owners/frontend-owner.md"), "utf8")
    ).trim();
    const nextText = shippedText + "\nLocal Owner guidance.";

    const updated = writePrompt(promptId, shippedText, nextText);

    expect(updated.text).toBe(nextText);
    expect(readPrompt(promptId)).toBe(nextText);
    expect(
      (
        await readFile(promptRoot("profiles/owners/frontend-owner.md"), "utf8")
      ).trim(),
    ).toBe(shippedText);
    await expect(
      readFile(join(dataDir!, "prompt.json"), "utf8"),
    ).resolves.toContain(promptId);
  });

  test("ignores saved overrides for retired document tool prompts", async () => {
    if (!dataDir) {
      throw new Error("test app data directory is unavailable");
    }
    await writeFile(
      join(dataDir, "prompt.json"),
      JSON.stringify({
        version: 1,
        prompts: { "mcp-tool:memory_read": "Retired read prompt" },
      }),
      "utf8",
    );

    expect(readPrompt("mcp-tool:document")).not.toBe("Retired read prompt");
    expect(
      getPromptCatalog([]).entries.some(
        (entry) => entry.id === "mcp-tool:memory_read",
      ),
    ).toBe(false);
  });
});
