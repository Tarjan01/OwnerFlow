/**
 * The single parser for the Protocol model capability configuration.  The
 * Protocol requests only need the two budget values. The native model catalog
 * validates the optional selection metadata when it builds the model list.
 */
export interface ProtocolModelCapability {
  contextWindowTokens: number;
  outputReserveTokens: number;
  supportedReasoningEfforts?: unknown;
  defaultReasoningEffort?: unknown;
}

export type ProtocolModelCapabilityMap = Readonly<
  Record<string, ProtocolModelCapability>
>;

export class ProtocolModelCapabilitiesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolModelCapabilitiesError";
  }
}

function requireBudget(
  value: unknown,
  model: string,
  field: "contextWindowTokens" | "outputReserveTokens",
): number {
  const minimum = field === "contextWindowTokens" ? 1 : 0;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum
  ) {
    throw new ProtocolModelCapabilitiesError(
      `Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES[${model}].${field} must be a ${field === "contextWindowTokens" ? "positive" : "non-negative"} safe integer`,
    );
  }
  return value;
}

export function parseProtocolModelCapabilities(
  raw: string | undefined,
  selectedModel?: string,
): ProtocolModelCapabilityMap {
  if (!raw?.trim()) {
    throw new ProtocolModelCapabilitiesError(
      "Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES is required",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new ProtocolModelCapabilitiesError(
      "Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES is invalid JSON",
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ProtocolModelCapabilitiesError(
      "Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES must be a JSON object",
    );
  }

  const result: Record<string, ProtocolModelCapability> = Object.create(null);
  if (selectedModel !== undefined && !Object.hasOwn(parsed, selectedModel)) {
    throw new ProtocolModelCapabilitiesError(
      `Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES has no entry for selected model ${selectedModel}`,
    );
  }
  const entries = Object.entries(parsed).filter(
    ([model]) => selectedModel === undefined || model === selectedModel,
  );
  for (const [model, rawEntry] of entries) {
    if (
      typeof rawEntry !== "object" ||
      rawEntry === null ||
      Array.isArray(rawEntry)
    ) {
      throw new ProtocolModelCapabilitiesError(
        `Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES[${model}] must be an object`,
      );
    }
    const entry = rawEntry as Record<string, unknown>;
    const contextWindowTokens = requireBudget(
      entry.contextWindowTokens,
      model,
      "contextWindowTokens",
    );
    const outputReserveTokens = requireBudget(
      entry.outputReserveTokens,
      model,
      "outputReserveTokens",
    );
    if (outputReserveTokens >= contextWindowTokens) {
      throw new ProtocolModelCapabilitiesError(
        `Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES[${model}].contextWindowTokens must exceed outputReserveTokens`,
      );
    }
    result[model] = {
      contextWindowTokens,
      outputReserveTokens,
      supportedReasoningEfforts: entry.supportedReasoningEfforts,
      defaultReasoningEffort: entry.defaultReasoningEffort,
    };
  }
  return result;
}

export function resolveProtocolModelCapabilities(
  raw: string | undefined,
  model: string,
): ProtocolModelCapability {
  const table = parseProtocolModelCapabilities(raw, model);
  const capability = Object.hasOwn(table, model) ? table[model] : undefined;
  if (!capability) {
    throw new ProtocolModelCapabilitiesError(
      `Protocol configuration error: OWNERFLOW_MODEL_CAPABILITIES has no entry for selected model ${model}`,
    );
  }
  return capability;
}
