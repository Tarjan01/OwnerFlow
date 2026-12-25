import type { ModelCatalogModel, ModelCatalogState } from "@ownerflow/shared";
import type { ProtocolModelCapabilityMap } from "./protocolModelCapabilities";

function catalogError(message: string): ModelCatalogState {
  return {
    status: "error",
    models: [],
    error: `Native model catalog ${message}`,
  };
}

/**
 * Builds the existing selection catalog from an already parsed and
 * budget-validated native capability map. Budget values are deliberately not
 * copied into the model directory; the shared budget parser remains upstream.
 */
export function buildNativeModelCatalog(
  capabilities: ProtocolModelCapabilityMap,
): ModelCatalogState {
  const models: ModelCatalogModel[] = [];
  for (const [model, capability] of Object.entries(capabilities)) {
    if (!model.trim()) return catalogError("contains an empty model ID");
    if (
      !capability ||
      typeof capability !== "object" ||
      Array.isArray(capability)
    ) {
      return catalogError(`entry for model ${model} must be an object`);
    }
    const efforts = capability.supportedReasoningEfforts;
    const defaultEffort = capability.defaultReasoningEffort;
    if (
      !Array.isArray(efforts) ||
      efforts.length === 0 ||
      efforts.some((effort) => typeof effort !== "string" || !effort.trim())
    ) {
      return catalogError(
        `entry for model ${model} requires supportedReasoningEfforts`,
      );
    }
    if (typeof defaultEffort !== "string" || !efforts.includes(defaultEffort)) {
      return catalogError(
        `entry for model ${model} requires a supported defaultReasoningEffort`,
      );
    }

    models.push({
      id: model,
      model,
      displayName: model,
      description: "",
      hidden: false,
      isDefault: false,
      defaultReasoningEffort: defaultEffort,
      supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
        reasoningEffort,
        description: "",
      })),
    });
  }

  return models.length > 0
    ? { status: "ready", models }
    : { status: "empty", models: [] };
}
