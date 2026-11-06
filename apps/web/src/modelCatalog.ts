import type {
  ModelCatalogModel,
  ModelCatalogState,
  ModelReasoningEffort,
} from "./domain";

export interface ModelSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface ResolvedModelSelection {
  value: string;
  label: string;
  available: boolean;
}

export interface EffortSelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface ResolvedEffortSelection {
  value: string;
  label: string;
  description: string;
  available: boolean;
}

export function getDefaultModel(
  catalog?: ModelCatalogState,
): ModelCatalogModel | undefined {
  if (!catalog || catalog.status !== "ready") {
    return undefined;
  }

  const visibleModels = catalog.models.filter((entry) => !entry.hidden);
  return visibleModels.find((entry) => entry.isDefault) ?? visibleModels[0];
}

export function findModelByValue(
  catalog: ModelCatalogState | undefined,
  model: string | undefined,
): ModelCatalogModel | undefined {
  if (!catalog || catalog.status !== "ready" || !model) {
    return undefined;
  }

  return catalog.models.find((entry) => entry.model === model);
}

function getModelEfforts(
  catalog: ModelCatalogState | undefined,
  model: string | undefined,
): ModelReasoningEffort[] {
  return findModelByValue(catalog, model)?.supportedReasoningEfforts ?? [];
}

export function getDefaultEffort(
  catalog: ModelCatalogState | undefined,
  model: string | undefined,
): string | undefined {
  return findModelByValue(catalog, model)?.defaultReasoningEffort;
}

export function resolveEffortSelection(
  catalog: ModelCatalogState | undefined,
  model: string | undefined,
  effort: string | undefined,
): ResolvedEffortSelection {
  const modelEntry = findModelByValue(catalog, model);
  if (!modelEntry) {
    return {
      value: effort ?? "",
      label: effort ? effort + " (Unavailable)" : "No effort",
      description: "The saved reasoning effort is unavailable.",
      available: false,
    };
  }

  const selected = modelEntry.supportedReasoningEfforts.find(
    (option) => option.reasoningEffort === effort,
  );
  if (selected && effort) {
    return {
      value: effort,
      label: effort,
      description: selected.description,
      available: true,
    };
  }

  if (effort) {
    return {
      value: effort,
      label: effort + " (Unavailable)",
      description: "The saved reasoning effort is unavailable for this model.",
      available: false,
    };
  }

  const fallback = modelEntry.supportedReasoningEfforts.find(
    (option) => option.reasoningEffort === modelEntry.defaultReasoningEffort,
  );
  if (fallback) {
    return {
      value: fallback.reasoningEffort,
      label: fallback.reasoningEffort,
      description: fallback.description,
      available: true,
    };
  }

  return {
    value: effort ?? "",
    label: effort ? effort + " (Unavailable)" : "No effort",
    description: "The selected model has no available effort option.",
    available: false,
  };
}

export function getEffortSelectOptions(
  catalog: ModelCatalogState | undefined,
  model: string | undefined,
  currentEffort: string | undefined,
): EffortSelectOption[] {
  const selection = resolveEffortSelection(catalog, model, currentEffort);
  const options: EffortSelectOption[] = [];
  if (currentEffort && !selection.available) {
    options.push({
      value: currentEffort,
      label: currentEffort + " (Unavailable)",
      description: selection.description,
      disabled: true,
    });
  }

  options.push(
    ...getModelEfforts(catalog, model).map((option) => ({
      value: option.reasoningEffort,
      label: option.reasoningEffort,
      description: option.description,
    })),
  );
  return options;
}

export function resolveModelSelection(
  catalog: ModelCatalogState | undefined,
  model: string | undefined,
): ResolvedModelSelection {
  const selected = findModelByValue(catalog, model);
  if (selected && model && !selected.hidden) {
    return {
      value: model,
      label: selected.displayName,
      available: true,
    };
  }

  if (model) {
    return {
      value: model,
      label:
        selected?.hidden === true
          ? selected.displayName + " (Hidden)"
          : model + " (Unavailable)",
      available: false,
    };
  }

  return {
    value: "",
    label: "No model",
    available: false,
  };
}

export function getModelSelectOptions(
  catalog: ModelCatalogState | undefined,
  currentModel: string | undefined,
): ModelSelectOption[] {
  const options: ModelSelectOption[] = [];
  const currentSelection = resolveModelSelection(catalog, currentModel);

  if (currentModel && !currentSelection.available && currentSelection.value) {
    options.push({
      value: currentSelection.value,
      label: currentSelection.label,
      disabled: true,
    });
  }

  if (!catalog || catalog.status !== "ready") {
    return options;
  }

  if (!currentModel) {
    options.push({
      value: "",
      label: "No model",
      disabled: true,
    });
  }

  options.push(
    ...catalog.models
      .filter((entry) => !entry.hidden)
      .map((entry) => ({
        value: entry.model,
        label: entry.displayName,
      })),
  );
  return options;
}
