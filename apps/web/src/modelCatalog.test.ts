import { describe, expect, test } from "vitest";
import type { ModelCatalogState } from "./domain";
import {
  getDefaultModel,
  getModelSelectOptions,
  resolveModelSelection,
} from "./modelCatalog";

function createCatalog(): ModelCatalogState {
  return {
    status: "ready",
    models: [
      {
        id: "hidden-default",
        model: "gpt-hidden",
        displayName: "Hidden Model",
        description: "Internal model",
        hidden: true,
        isDefault: true,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [],
      },
      {
        id: "visible-model",
        model: "gpt-visible",
        displayName: "Visible Model",
        description: "User model",
        hidden: false,
        isDefault: false,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [],
      },
    ],
  };
}

describe("model catalog presentation", () => {
  test("chooses a visible model when the provider marks a hidden model as default", () => {
    expect(getDefaultModel(createCatalog())?.model).toBe("gpt-visible");
  });

  test("does not expose hidden models in the selection options", () => {
    expect(getModelSelectOptions(createCatalog(), undefined)).toEqual([
      { value: "", label: "No model", disabled: true },
      { value: "gpt-visible", label: "Visible Model" },
    ]);
  });

  test("does not replace an Owner with no saved model by the catalog default", () => {
    expect(resolveModelSelection(createCatalog(), undefined)).toEqual({
      value: "",
      label: "No model",
      available: false,
    });
  });

  test("keeps a hidden persisted model visible only as a disabled current value", () => {
    expect(resolveModelSelection(createCatalog(), "gpt-hidden")).toEqual({
      value: "gpt-hidden",
      label: "Hidden Model (Hidden)",
      available: false,
    });
    expect(getModelSelectOptions(createCatalog(), "gpt-hidden")).toEqual([
      {
        value: "gpt-hidden",
        label: "Hidden Model (Hidden)",
        disabled: true,
      },
      { value: "gpt-visible", label: "Visible Model" },
    ]);
  });
});
