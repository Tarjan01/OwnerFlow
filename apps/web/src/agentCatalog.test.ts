import {
  getPresetById,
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
    ]);
    expect(workerPresetCatalog.map((preset) => preset.name)).toEqual([
      "Implementation Worker",
      "Research Worker",
      "Experiment Worker",
      "Review Worker",
    ]);
    expect(workerPresetCatalog.map((preset) => preset.id)).toEqual([
      "Implementation Worker",
      "Research Worker",
      "Experiment Worker",
      "Review Worker",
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
});
