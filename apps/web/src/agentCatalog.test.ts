import {
  getPresetById,
  getPresetLabel,
  getPromptPresetCatalog,
  ownerPresetCatalog,
  resolveAgentDraft,
  workerPresetCatalog,
} from "./agentCatalog";

describe("agent preset catalog", () => {
  test("contains the shipped Owner and Worker presets", () => {
    expect(ownerPresetCatalog.map((preset) => preset.name)).toEqual([
      "Frontend Owner",
      "Backend Owner",
      "AI Owner",
      "Investigate Owner",
    ]);
    expect(getPresetById("owner", "investigate-owner")?.prompt).toContain(
      "competing hypotheses",
    );
    expect(workerPresetCatalog.map((preset) => preset.name)).toEqual([
      "Implementation Worker",
      "Research Worker",
      "Experiment Worker",
      "Review Worker",
      "Codebase Explorer Worker",
    ]);
    expect(workerPresetCatalog.map((preset) => preset.id)).toEqual([
      "Implementation Worker",
      "Research Worker",
      "Experiment Worker",
      "Review Worker",
      "Codebase Explorer Worker",
    ]);
  });

  test("resolving a custom Owner draft does not mutate the built-in preset", () => {
    const preset = getPresetById("owner", "frontend-owner");

    expect(preset).toBeDefined();

    const originalPrompt = preset?.prompt ?? "";
    const resolved = resolveAgentDraft({
      kind: "owner",
      presetId: "frontend-owner",
      name: "Docs Owner",
      prompt: "Keep the release notes compact and truthful.",
    });

    expect(resolved.presetId).toBeUndefined();
    expect(resolved.prompt).toBe(
      "Keep the release notes compact and truthful.",
    );
    expect(getPresetById("owner", "frontend-owner")?.prompt).toBe(
      originalPrompt,
    );
  });

  test("does not use bundled prompts when the live catalog is unavailable", () => {
    expect(getPromptPresetCatalog("owner", null)).toEqual([]);
    expect(getPresetById("owner", "frontend-owner", null)).toBeUndefined();
  });

  test("uses live preset names and stable fallbacks for Worker labels", () => {
    const liveCatalog = {
      entries: [],
      ownerPresets: [],
      workerPresets: [
        {
          id: "custom-worker-id",
          kind: "worker" as const,
          name: "Release Worker",
          prompt: "Release safely.",
        },
      ],
    };

    expect(getPresetLabel("worker", "custom-worker-id", liveCatalog)).toBe(
      "Release Worker",
    );
    expect(getPresetLabel("worker", "missing-worker", liveCatalog)).toBe(
      "missing-worker",
    );
    expect(getPresetLabel("worker", "custom", liveCatalog)).toBe("Custom");
  });
});
