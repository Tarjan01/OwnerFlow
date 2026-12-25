import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { WorkerPresetCatalog } from "./presetCatalog";
import { readWorkerPresetSeeds } from "./presetSeeds";

let dataDir: string | undefined;
let previousDataDir: string | undefined;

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

async function createCatalog(): Promise<WorkerPresetCatalog> {
  dataDir = await mkdtemp(join(tmpdir(), "ownerflow-worker-presets-"));
  previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataDir;
  return new WorkerPresetCatalog(() => new Date("2026-10-24T10:00:00.000Z"));
}

describe("WorkerPresetCatalog owner descriptions", () => {
  test("rejects over-limit preset, pending draft, and restored catalog overrides", async () => {
    const catalog = await createCatalog();
    const presetInput = {
      name: "Bounded Worker",
      model: "fixture-model",
      effort: "medium",
      prompt: "Work on the task",
      workspaceAccess: "read-only" as const,
      modelAutoCompactTokenLimit: 1_000_001,
    };
    await expect(catalog.create(presetInput)).rejects.toThrow(
      "modelAutoCompactTokenLimit must be an integer from 1 to 1000000",
    );

    const created = await catalog.create({
      ...presetInput,
      modelAutoCompactTokenLimit: 900_000,
    });
    await expect(
      catalog.update("Bounded Worker", created.updatedAt, presetInput),
    ).rejects.toThrow(
      "modelAutoCompactTokenLimit must be an integer from 1 to 1000000",
    );

    await expect(
      catalog.createPendingDraft({
        id: "over-limit-draft-field",
        fields: { ...presetInput, modelAutoCompactTokenLimit: undefined },
        request: {
          task: "Implement",
          message: "Start",
          modelChoice: "fixture-model",
          effortChoice: "medium",
          systemPrompt: "Worker prompt",
          workspaceAccess: "read-only",
          modelAutoCompactTokenLimit: 1_000_001,
        },
      }),
    ).rejects.toThrow(
      "modelAutoCompactTokenLimit must be an integer from 1 to 1000000",
    );

    await writeFile(
      join(dataDir!, "worker-presets.json"),
      JSON.stringify({
        version: 1,
        presets: [
          {
            recordId: "restored-over-limit",
            name: "Restored Worker",
            model: "fixture-model",
            effort: "medium",
            prompt: "Prompt",
            workspaceAccess: "read-only",
            modelAutoCompactTokenLimit: 1_000_001,
            origin: "custom",
            createdAt: "2026-10-24T10:00:00.000Z",
            updatedAt: "2026-10-24T10:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );
    await expect(catalog.get("Restored Worker")).rejects.toThrow(
      "Worker preset catalog has an invalid modelAutoCompactTokenLimit",
    );
  });

  test("shipped Worker presets have concise owner descriptions", async () => {
    const seeds = await readWorkerPresetSeeds("2026-10-24T10:00:00.000Z");

    expect(seeds).toHaveLength(5);
    expect(seeds.map((preset) => preset.seedId)).toContain(
      "codebase-explorer-worker",
    );
    expect(
      seeds.find((preset) => preset.seedId === "codebase-explorer-worker"),
    ).toMatchObject({
      model: "gpt-6-luna",
      effort: "max",
      workspaceAccess: "read-only",
      modelContextWindow: 600000,
      modelAutoCompactTokenLimit: 550000,
    });
    expect(
      seeds.every(
        (preset) =>
          preset.ownerDescription &&
          Array.from(preset.ownerDescription).length <= 600,
      ),
    ).toBe(true);
  });

  test("loads version-1 records without ownerDescription", async () => {
    const catalog = await createCatalog();
    await writeFile(
      join(dataDir!, "worker-presets.json"),
      JSON.stringify({
        version: 1,
        presets: [
          {
            recordId: "legacy",
            name: "Legacy Worker",
            model: "inherit-owner",
            effort: "inherit-owner",
            prompt: "Private prompt",
            workspaceAccess: "read-only",
            origin: "custom",
            createdAt: "2026-10-24T10:00:00.000Z",
            updatedAt: "2026-10-24T10:00:00.000Z",
          },
        ],
        pendingPresets: [
          {
            id: "legacy-draft",
            name: "Legacy Draft",
            model: "inherit-owner",
            effort: "inherit-owner",
            prompt: "Private draft prompt",
            workspaceAccess: "read-only",
            createdAt: "2026-10-24T10:00:00.000Z",
            updatedAt: "2026-10-24T10:00:00.000Z",
            request: {
              task: "Review the request",
              message: "Start the work",
              modelChoice: "inherit-owner",
              effortChoice: "inherit-owner",
              systemPrompt: "Private draft prompt",
              workspaceAccess: "read-only",
            },
          },
        ],
      }),
      "utf8",
    );

    const loaded = await catalog.get("Legacy Worker");
    expect(loaded?.name).toBe("Legacy Worker");
    expect(loaded?.ownerDescription).toBeUndefined();
    const draft = await catalog.getPendingDraft("legacy-draft");
    expect(draft?.name).toBe("Legacy Draft");
    expect(draft?.ownerDescription).toBeUndefined();
  });

  test("trims and persists ownerDescription and rejects descriptions over 600 Unicode characters", async () => {
    const catalog = await createCatalog();
    const created = await catalog.create({
      name: "Described Worker",
      model: "inherit-owner",
      effort: "inherit-owner",
      prompt: "Private prompt",
      ownerDescription: "  😀 specialist  ",
      workspaceAccess: "read-only",
    });

    expect(created.ownerDescription).toBe("😀 specialist");
    await expect(catalog.get("Described Worker")).resolves.toMatchObject({
      ownerDescription: "😀 specialist",
    });
    const raw = JSON.parse(
      await readFile(join(dataDir!, "worker-presets.json"), "utf8"),
    ) as { presets: Array<{ ownerDescription?: string }> };
    expect(
      raw.presets.find((preset) => preset.ownerDescription === "😀 specialist")
        ?.ownerDescription,
    ).toBe("😀 specialist");

    const updated = await catalog.update(
      "Described Worker",
      created.updatedAt,
      {
        name: "Described Worker",
        model: "inherit-owner",
        effort: "inherit-owner",
        prompt: "Private prompt",
        ownerDescription: "  Implements bounded changes  ",
        workspaceAccess: "read-only",
      },
    );
    expect(updated.ownerDescription).toBe("Implements bounded changes");

    await expect(
      catalog.create({
        name: "Too Long",
        model: "inherit-owner",
        effort: "inherit-owner",
        prompt: "Private prompt",
        ownerDescription: "😀".repeat(601),
        workspaceAccess: "read-only",
      }),
    ).rejects.toThrow("at most 600");
  });

  test("rejects persisted descriptions over 600 Unicode characters", async () => {
    const catalog = await createCatalog();
    await writeFile(
      join(dataDir!, "worker-presets.json"),
      JSON.stringify({
        version: 1,
        presets: [
          {
            recordId: "invalid",
            name: "Invalid Worker",
            model: "inherit-owner",
            effort: "inherit-owner",
            prompt: "Private prompt",
            ownerDescription: "😀".repeat(601),
            workspaceAccess: "read-only",
            origin: "custom",
            createdAt: "2026-10-24T10:00:00.000Z",
            updatedAt: "2026-10-24T10:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );

    await expect(catalog.list()).rejects.toThrow("at most 600");
  });

  test("keeps app-data seed prompts until the preset is explicitly reset", async () => {
    const catalog = await createCatalog();
    const seed = (await readWorkerPresetSeeds("2026-11-08T00:00:00.000Z")).find(
      (entry) => entry.seedId === "research-worker",
    );
    if (!seed?.seedId) throw new Error("Research Worker seed is missing");
    const storedPreset = {
      ...seed,
      prompt:
        "Legacy profile stores temporary notes in /tmp/legacy-worker-notes.",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-02T00:00:00.000Z",
    };
    await writeFile(
      join(dataDir!, "worker-presets.json"),
      JSON.stringify({
        version: 1,
        presets: [storedPreset],
        pendingPresets: [],
      }),
      "utf8",
    );

    await expect(catalog.get(seed.name)).resolves.toMatchObject({
      prompt: storedPreset.prompt,
    });
    const reset = await catalog.reset(seed.seedId, storedPreset.updatedAt);

    expect(reset.prompt).toContain("/tmp/codex/workers");
    expect(reset.prompt).not.toContain("/tmp/legacy-worker-notes");
  });
});
