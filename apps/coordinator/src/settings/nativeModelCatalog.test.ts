import type { Agent } from "@ownerflow/shared";
import { describe, expect, test } from "vitest";
import {
  resolveCreateOwnerSettings,
  resolveUpdatedOwnerSettings,
} from "./modelSelection";
import { buildNativeModelCatalog } from "./nativeModelCatalog";
import {
  parseProtocolModelCapabilities,
  resolveProtocolModelCapabilities,
  type ProtocolModelCapabilityMap,
} from "./protocolModelCapabilities";

const capabilities: ProtocolModelCapabilityMap = {
  "native-fixture-a": {
    contextWindowTokens: 96_000,
    outputReserveTokens: 8_000,
    supportedReasoningEfforts: ["low", "high"],
    defaultReasoningEffort: "high",
  },
  "native-fixture-b": {
    contextWindowTokens: 48_000,
    outputReserveTokens: 4_000,
    supportedReasoningEfforts: ["medium"],
    defaultReasoningEffort: "medium",
  },
};

const owner: Agent = {
  id: "owner-1",
  kind: "owner",
  name: "Owner",
  prompt: "",
  model: "native-fixture-a",
  effort: "low",
  status: "Idle",
  origin: "live",
  conversationId: "conversation-1",
};

describe("buildNativeModelCatalog", () => {
  test("uses the configured model ID verbatim when building the catalog and resolving its budget", () => {
    const model = "__proto__";
    const raw = JSON.stringify({ [model]: capabilities["native-fixture-a"] });
    const parsed = parseProtocolModelCapabilities(raw);
    expect(buildNativeModelCatalog(parsed)).toMatchObject({
      status: "ready",
      models: [{ model, defaultReasoningEffort: "high" }],
    });
    expect(resolveProtocolModelCapabilities(raw, model)).toMatchObject({
      contextWindowTokens: 96_000,
      outputReserveTokens: 8_000,
    });
  });

  test("maps synthetic model IDs and efforts to selectable catalog entries", () => {
    const catalog = buildNativeModelCatalog(capabilities);

    expect(catalog).toEqual({
      status: "ready",
      models: [
        {
          id: "native-fixture-a",
          model: "native-fixture-a",
          displayName: "native-fixture-a",
          description: "",
          hidden: false,
          isDefault: false,
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
            { reasoningEffort: "high", description: "" },
          ],
        },
        {
          id: "native-fixture-b",
          model: "native-fixture-b",
          displayName: "native-fixture-b",
          description: "",
          hidden: false,
          isDefault: false,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "medium", description: "" },
          ],
        },
      ],
    });
    expect(catalog.status).toBe("ready");
    if (catalog.status !== "ready") return;
    expect(catalog.models[0]).not.toHaveProperty("contextWindowTokens");
    expect(catalog.models[0]).not.toHaveProperty("outputReserveTokens");
  });

  test("existing owner selection consumes the native catalog unchanged", () => {
    const catalog = buildNativeModelCatalog(capabilities);

    expect(
      resolveCreateOwnerSettings(catalog, "native-fixture-a", undefined),
    ).toEqual({
      model: "native-fixture-a",
      effort: "high",
    });
    expect(
      resolveUpdatedOwnerSettings(catalog, owner, "native-fixture-a", "low"),
    ).toEqual({ model: "native-fixture-a", effort: "low" });
  });

  test("returns a locatable error when a selectable effort list is missing", () => {
    const invalid = {
      "native-fixture": {
        contextWindowTokens: 10_000,
        outputReserveTokens: 1_000,
        defaultReasoningEffort: "high",
      },
    };

    expect(buildNativeModelCatalog(invalid)).toEqual({
      status: "error",
      models: [],
      error:
        "Native model catalog entry for model native-fixture requires supportedReasoningEfforts",
    });
  });

  test("returns a locatable error when the configured default is unsupported", () => {
    const invalid: ProtocolModelCapabilityMap = {
      "native-fixture": {
        contextWindowTokens: 10_000,
        outputReserveTokens: 1_000,
        supportedReasoningEfforts: ["low"],
        defaultReasoningEffort: "high",
      },
    };

    const parsed = parseProtocolModelCapabilities(JSON.stringify(invalid));
    expect(buildNativeModelCatalog(parsed)).toMatchObject({
      status: "error",
      models: [],
      error:
        "Native model catalog entry for model native-fixture requires a supported defaultReasoningEffort",
    });
  });

  test("returns a locatable error when the default effort is missing", () => {
    const invalid = {
      "native-fixture": {
        contextWindowTokens: 10_000,
        outputReserveTokens: 1_000,
        supportedReasoningEfforts: ["low"],
      },
    };

    expect(buildNativeModelCatalog(invalid)).toMatchObject({
      status: "error",
      error:
        "Native model catalog entry for model native-fixture requires a supported defaultReasoningEffort",
    });
  });

  test("returns an empty catalog for an empty capability map", () => {
    expect(buildNativeModelCatalog({})).toEqual({
      status: "empty",
      models: [],
    });
  });
});
