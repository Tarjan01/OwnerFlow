import type { Agent, ModelCatalogState } from "@ownerflow/shared";
import { describe, expect, test } from "vitest";
import { resolveUpdatedOwnerSettings } from "./modelSelection";

const owner: Agent = {
  id: "owner-1",
  kind: "owner",
  name: "Owner",
  prompt: "",
  model: "source-model",
  effort: "high",
  status: "Idle",
  origin: "live",
  conversationId: "conversation-1",
};

const catalog: ModelCatalogState = {
  status: "ready",
  models: [
    {
      id: "target-model",
      model: "target-model",
      displayName: "Target Model",
      description: "",
      hidden: false,
      isDefault: false,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [
        { reasoningEffort: "low", description: "Fast" },
        { reasoningEffort: "medium", description: "Balanced" },
        { reasoningEffort: "high", description: "Deep" },
      ],
    },
  ],
};

describe("resolveUpdatedOwnerSettings", () => {
  test("selects the first supported effort when the current effort is unavailable", () => {
    expect(
      resolveUpdatedOwnerSettings(catalog, owner, "target-model", "extreme"),
    ).toEqual({ model: "target-model", effort: "low" });
  });

  test("preserves the current effort when the target model supports it", () => {
    expect(
      resolveUpdatedOwnerSettings(catalog, owner, "target-model", "high"),
    ).toEqual({ model: "target-model", effort: "high" });
  });
});
