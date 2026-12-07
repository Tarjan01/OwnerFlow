import { WORKER_PRESET_INHERIT_OWNER } from "@ownerflow/shared";
import type {
  Agent,
  ModelCatalogModel,
  ModelCatalogState,
  WorkerPresetFields,
} from "@ownerflow/shared";

function requireCatalogModel(
  catalog: ModelCatalogState | undefined,
  model: string,
): ModelCatalogModel {
  if (!catalog || catalog.status === "loading") {
    throw new Error("Model catalog is still loading");
  }
  if (catalog.status === "error") {
    throw new Error(catalog.error ?? "Model catalog is not available");
  }
  if (catalog.status === "empty") {
    throw new Error("No models are available");
  }
  const match = catalog.models.find((entry) => entry.model === model);
  if (!match) throw new Error("Selected model is not available");
  return match;
}

function requireCatalogEffort(
  catalog: ModelCatalogState | undefined,
  model: string,
  effort: string | undefined,
  currentEffort?: string,
): string {
  const modelEntry = requireCatalogModel(catalog, model);
  const selectedEffort = effort ?? currentEffort;
  if (!selectedEffort) {
    throw new Error("Reasoning effort is required for the selected model");
  }
  if (
    !modelEntry.supportedReasoningEfforts.some(
      (option) => option.reasoningEffort === selectedEffort,
    )
  ) {
    throw new Error(
      "Selected reasoning effort is not available for the selected model",
    );
  }
  return selectedEffort;
}

export function resolveOwnerEffort(
  catalog: ModelCatalogState | undefined,
  owner: Agent,
): string | undefined {
  if (owner.effort) return owner.effort;
  if (!owner.model || catalog?.status !== "ready") return undefined;
  return catalog.models.find((model) => model.model === owner.model)
    ?.defaultReasoningEffort;
}

export function resolveWorkerCreationSettings(
  catalog: ModelCatalogState | undefined,
  owner: Agent,
  modelChoice: string,
  effortChoice: string,
): { model: string; effort: string } {
  const requestedModel = modelChoice.trim();
  const model =
    requestedModel === WORKER_PRESET_INHERIT_OWNER
      ? owner.model
      : requestedModel;
  if (!model)
    throw new Error("Owner model is required for inherited Worker settings");
  const requestedEffort = effortChoice.trim();
  const effort =
    requestedEffort === WORKER_PRESET_INHERIT_OWNER
      ? resolveOwnerEffort(catalog, owner)
      : requestedEffort;
  return { model, effort: requireCatalogEffort(catalog, model, effort) };
}

export function assertWorkerPresetSettings(
  catalog: ModelCatalogState | undefined,
  fields: WorkerPresetFields,
): void {
  const modelChoice = fields.model.trim();
  const effortChoice = fields.effort.trim();
  if (modelChoice !== WORKER_PRESET_INHERIT_OWNER) {
    requireCatalogModel(catalog, modelChoice);
    if (effortChoice !== WORKER_PRESET_INHERIT_OWNER) {
      requireCatalogEffort(catalog, modelChoice, effortChoice);
    }
    return;
  }
  if (effortChoice === WORKER_PRESET_INHERIT_OWNER) return;
  if (!catalog || catalog.status === "loading") {
    throw new Error("Model catalog is still loading");
  }
  if (catalog.status === "error") {
    throw new Error(catalog.error ?? "Model catalog is not available");
  }
  if (
    !catalog.models.some((model) =>
      model.supportedReasoningEfforts.some(
        (entry) => entry.reasoningEffort === effortChoice,
      ),
    )
  )
    throw new Error("Selected reasoning effort is not available");
}

export function resolveCreateOwnerSettings(
  catalog: ModelCatalogState | undefined,
  model: string,
  effort: string | undefined,
): { model: string; effort: string } {
  const modelEntry = requireCatalogModel(catalog, model);
  return {
    model,
    effort: requireCatalogEffort(
      catalog,
      model,
      effort,
      modelEntry.defaultReasoningEffort,
    ),
  };
}

export function resolveUpdatedOwnerSettings(
  catalog: ModelCatalogState | undefined,
  owner: Agent,
  model: string,
  effort: string | undefined,
): { model: string; effort: string } {
  const modelEntry = requireCatalogModel(catalog, model);
  const currentEffort = effort ?? resolveOwnerEffort(catalog, owner);
  const selectedEffort = modelEntry.supportedReasoningEfforts.find(
    (option) => option.reasoningEffort === currentEffort,
  );
  const fallbackEffort = modelEntry.supportedReasoningEfforts[0];
  const resolvedEffort = selectedEffort ?? fallbackEffort;
  if (!resolvedEffort) {
    throw new Error("Reasoning effort is required for the selected model");
  }

  return {
    model,
    effort: resolvedEffort.reasoningEffort,
  };
}

export function sameModelCatalog(
  left: ModelCatalogState | undefined,
  right: ModelCatalogState | undefined,
): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  if (
    left.status !== right.status ||
    left.error !== right.error ||
    left.nextCursor !== right.nextCursor ||
    left.models.length !== right.models.length
  )
    return false;
  return left.models.every((entry, index) => {
    const candidate = right.models[index];
    return (
      candidate?.id === entry.id &&
      candidate.model === entry.model &&
      candidate.displayName === entry.displayName &&
      candidate.description === entry.description &&
      candidate.hidden === entry.hidden &&
      candidate.isDefault === entry.isDefault &&
      candidate.defaultReasoningEffort === entry.defaultReasoningEffort &&
      candidate.supportedReasoningEfforts.length ===
        entry.supportedReasoningEfforts.length &&
      candidate.supportedReasoningEfforts.every(
        (option, optionIndex) =>
          option.reasoningEffort ===
            entry.supportedReasoningEfforts[optionIndex]?.reasoningEffort &&
          option.description ===
            entry.supportedReasoningEfforts[optionIndex]?.description,
      )
    );
  });
}
