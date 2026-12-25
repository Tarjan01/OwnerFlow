import { formatAppServerError } from "../app-server/client";
import {
  getString,
  getBoolean,
  getArray,
  getRecord,
  clipText,
  type JsonRecord,
} from "../support/json";
import { isUnsupportedAppServerRequestError } from "../app-server/protocol";
import type {
  ModelReasoningEffort,
  ModelCatalogModel,
  ModelCatalogState,
  SystemSettingsAccountSection,
  SystemSettingsConfigRecord,
  SystemSettingsConfigSection,
  SystemSettingsFieldRecord,
  SystemSettingsMcpSection,
  SystemSettingsMcpServerRecord,
  SystemSettingsMcpToolRecord,
  SystemSettingsSnapshot,
  SystemSettingsSkillRecord,
  SystemSettingsSkillsSection,
} from "@ownerflow/shared";

type SettingsRequestMethod =
  | "model/list"
  | "skills/list"
  | "mcpServerStatus/list"
  | "config/read"
  | "account/read";

export interface SettingsServiceHost {
  isAppServerAvailable(): boolean;
  appServerUnavailableMessage(fallback?: string): string;
  loadNativeModelCatalog?(): ModelCatalogState;
  requestAppServer(
    method: SettingsRequestMethod,
    params: unknown,
  ): Promise<unknown>;
}

export interface ContextSectionLoadOptions {
  cwd?: string;
  threadId?: string;
  refresh?: boolean;
}

export interface ContextSectionSnapshot {
  skills: SystemSettingsSkillsSection;
  mcpServers: SystemSettingsMcpSection;
  effectiveConfig: SystemSettingsConfigSection;
}

function formatConfigSourceLabel(source: unknown, version: unknown): string {
  const label = formatConfigLayerSource({ name: source, version });
  return label ?? "unknown";
}

function normalizeModelCatalog(response: unknown): ModelCatalogState {
  const record = getRecord(response);
  const models = (getArray(record?.data) ?? [])
    ?.map((entry) => {
      const model = getRecord(entry);
      if (!model) {
        return null;
      }

      const id = getString(model.id);
      const modelName = getString(model.model);
      const displayName = getString(model.displayName);
      const description = getString(model.description);
      const hidden = getBoolean(model.hidden);
      const isDefault = getBoolean(model.isDefault);
      const defaultReasoningEffort = getString(model.defaultReasoningEffort);
      const supportedReasoningEfforts = (
        getArray(model.supportedReasoningEfforts) ?? []
      )
        .map((entry): ModelReasoningEffort | null => {
          const option = getRecord(entry);
          const reasoningEffort = getString(option?.reasoningEffort);
          const optionDescription = getString(option?.description);
          return reasoningEffort && optionDescription
            ? { reasoningEffort, description: optionDescription }
            : null;
        })
        .filter((entry): entry is ModelReasoningEffort => entry !== null);
      if (
        !id ||
        !modelName ||
        !displayName ||
        !description ||
        hidden === undefined ||
        isDefault === undefined ||
        !defaultReasoningEffort
      ) {
        return null;
      }

      const item: ModelCatalogModel = {
        id,
        model: modelName,
        displayName,
        description,
        hidden,
        isDefault,
        defaultReasoningEffort,
        supportedReasoningEfforts,
      };
      return item;
    })
    .filter((entry): entry is ModelCatalogModel => entry !== null);
  const nextCursor = getString(record?.nextCursor);

  if (models.length === 0) {
    return {
      status: "empty",
      models: [],
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  return {
    status: "ready",
    models,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

type ConfigSettingSpec = {
  keyPath: Array<string>;
  label: string;
  format: (value: unknown) => string | undefined;
};

function getNestedRecordValue(
  record: JsonRecord | undefined,
  keyPath: Array<string>,
): unknown {
  let current: unknown = record;

  for (const key of keyPath) {
    const next = getRecord(current)?.[key];
    if (next === undefined) {
      return undefined;
    }
    current = next;
  }

  return current;
}

function formatConfigLayerSource(value: unknown): string | undefined {
  const metadata = getRecord(value);
  const source = getRecord(metadata?.name);
  const version = getString(metadata?.version);
  const type = getString(source?.type);

  if (!type) {
    return undefined;
  }

  switch (type) {
    case "packagedDefaults":
      return version ? "packaged defaults " + version : "packaged defaults";
    case "mdm":
      return version ? "mdm " + version : "mdm";
    case "system":
      return version ? "system " + version : "system";
    case "enterpriseManaged":
      return version ? "enterprise managed " + version : "enterprise managed";
    case "user":
      return version ? "user " + version : "user";
    case "project":
      return version ? "project " + version : "project";
    case "sessionFlags":
      return version ? "session flags " + version : "session flags";
    case "legacyManagedConfigTomlFromFile":
      return version ? "managed config " + version : "managed config";
    case "legacyManagedConfigTomlFromMdm":
      return version ? "managed config " + version : "managed config";
    default:
      return version ? type + " " + version : type;
  }
}

function formatBooleanConfigValue(value: unknown): string | undefined {
  return typeof value === "boolean" ? String(value) : undefined;
}

function formatNumberConfigValue(value: unknown): string | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : undefined;
}

function formatStringConfigValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim()
    ? clipText(value.trim(), 120)
    : undefined;
}

function formatApprovalPolicyValue(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }

  const granular = getRecord(getRecord(value)?.granular);
  if (!granular) {
    return undefined;
  }

  const enabledFlags = [
    ["mcp_elicitations", "mcp elicitation"],
    ["request_permissions", "request permissions"],
    ["rules", "rules"],
    ["sandbox_approval", "sandbox approval"],
    ["skill_approval", "skill approval"],
  ]
    .filter(([key]) => getBoolean(granular[key]) === true)
    .map(([, label]) => label);

  return enabledFlags.length > 0
    ? "granular: " + enabledFlags.join(", ")
    : "granular";
}

function formatModelReasoningSummaryValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeMcpSection(response: unknown): SystemSettingsMcpSection {
  const record = getRecord(response);
  const entries = getArray(record?.data);

  if (!entries) {
    throw new Error("Malformed MCP response");
  }

  const items: SystemSettingsMcpServerRecord[] = [];

  for (const entry of entries) {
    const server = getRecord(entry);
    if (!server) {
      continue;
    }

    const name = getString(server.name);
    const authStatus = getString(server.authStatus);
    if (!name || !authStatus) {
      continue;
    }

    const serverInfo = getRecord(server.serverInfo);
    const toolsRecord = getRecord(server.tools) ?? {};
    const tools = Object.values(toolsRecord)
      .map((toolEntry): SystemSettingsMcpToolRecord | null => {
        const tool = getRecord(toolEntry);
        const toolName = getString(tool?.name);
        if (!toolName) {
          return null;
        }
        return {
          name: toolName,
          title: getString(tool?.title) ?? undefined,
          description: getString(tool?.description) ?? undefined,
        };
      })
      .filter((tool): tool is SystemSettingsMcpToolRecord => tool !== null)
      .sort((left, right) => left.name.localeCompare(right.name));

    items.push({
      name,
      title: getString(serverInfo?.title) ?? undefined,
      version: getString(serverInfo?.version) ?? undefined,
      authStatus,
      tools,
    });
  }

  if (items.length > 0) {
    return {
      status: "available",
      items,
    };
  }

  return {
    status: "empty",
    items: [],
    message: "No MCP servers were returned.",
  };
}

function normalizeConfigSection(
  response: unknown,
): SystemSettingsConfigSection {
  const record = getRecord(response);
  const config = getRecord(record?.config);
  const origins = getRecord(record?.origins) ?? {};

  if (!config) {
    throw new Error("Malformed config/read response");
  }

  const specs: Array<ConfigSettingSpec> = [
    {
      keyPath: ["approval_policy"],
      label: "Approval policy",
      format: formatApprovalPolicyValue,
    },
    {
      keyPath: ["approvals_reviewer"],
      label: "Approval reviewer",
      format: formatStringConfigValue,
    },
    {
      keyPath: ["forced_login_method"],
      label: "Forced login method",
      format: formatStringConfigValue,
    },
    { keyPath: ["model"], label: "Model", format: formatStringConfigValue },
    {
      keyPath: ["model_provider"],
      label: "Model provider",
      format: formatStringConfigValue,
    },
    {
      keyPath: ["model_reasoning_effort"],
      label: "Model reasoning effort",
      format: formatStringConfigValue,
    },
    {
      keyPath: ["model_reasoning_summary"],
      label: "Model reasoning summary",
      format: formatModelReasoningSummaryValue,
    },
    {
      keyPath: ["model_verbosity"],
      label: "Model verbosity",
      format: formatStringConfigValue,
    },
    {
      keyPath: ["model_auto_compact_token_limit"],
      label: "Auto compact token limit",
      format: formatNumberConfigValue,
    },
    {
      keyPath: ["model_auto_compact_token_limit_scope"],
      label: "Auto compact scope",
      format: formatStringConfigValue,
    },
    {
      keyPath: ["model_context_window"],
      label: "Context window",
      format: formatNumberConfigValue,
    },
    {
      keyPath: ["sandbox_mode"],
      label: "Sandbox mode",
      format: formatStringConfigValue,
    },
    {
      keyPath: ["service_tier"],
      label: "Service tier",
      format: formatStringConfigValue,
    },
    {
      keyPath: ["analytics", "enabled"],
      label: "Analytics enabled",
      format: formatBooleanConfigValue,
    },
    {
      keyPath: ["sandbox_workspace_write", "network_access"],
      label: "Sandbox network access",
      format: formatBooleanConfigValue,
    },
    {
      keyPath: ["sandbox_workspace_write", "exclude_slash_tmp"],
      label: "Sandbox excludes /tmp",
      format: formatBooleanConfigValue,
    },
    {
      keyPath: ["sandbox_workspace_write", "exclude_tmpdir_env_var"],
      label: "Sandbox excludes TMPDIR",
      format: formatBooleanConfigValue,
    },
    {
      keyPath: ["apps", "_default", "enabled"],
      label: "Apps enabled",
      format: formatBooleanConfigValue,
    },
    {
      keyPath: ["apps", "_default", "default_tools_approval_mode"],
      label: "Default tools approval",
      format: formatStringConfigValue,
    },
    {
      keyPath: ["apps", "_default", "destructive_enabled"],
      label: "Destructive enabled",
      format: formatBooleanConfigValue,
    },
    {
      keyPath: ["apps", "_default", "open_world_enabled"],
      label: "Open world enabled",
      format: formatBooleanConfigValue,
    },
  ];

  const items: SystemSettingsConfigRecord[] = [];
  for (const spec of specs) {
    const value = getNestedRecordValue(config, spec.keyPath);
    const formatted = spec.format(value);
    if (!formatted) {
      continue;
    }

    const origin = getRecord((origins as JsonRecord)[spec.keyPath.join(".")]);
    items.push({
      key: spec.label,
      value: formatted,
      source: formatConfigSourceLabel(origin?.name, origin?.version),
    });
  }

  if (items.length > 0) {
    return {
      status: "available",
      items,
    };
  }

  return {
    status: "empty",
    items: [],
    message: "No approved config values were returned.",
  };
}

function normalizeAccountSection(
  response: unknown,
): SystemSettingsAccountSection {
  const record = getRecord(response);
  const requiresOpenaiAuth = getBoolean(record?.requiresOpenaiAuth);
  const account = getRecord(record?.account);
  const accountType = getString(account?.type);

  if (requiresOpenaiAuth === undefined) {
    throw new Error("Malformed account/read response");
  }

  const ready = !requiresOpenaiAuth || Boolean(account);
  const items: SystemSettingsFieldRecord[] = [
    {
      label: "Readiness",
      value: ready ? "Ready" : "Sign in required",
      source: "account/read",
    },
    {
      label: "OpenAI auth",
      value: requiresOpenaiAuth ? "Required" : "Not required",
      source: "account/read",
    },
    {
      label: "Account type",
      value: accountType ?? "None",
      source: "account/read",
    },
  ];

  return {
    status: ready ? "available" : "empty",
    items,
    ...(ready ? {} : { message: "Sign in with the normal Codex client." }),
  };
}

function normalizeSkillsSection(
  response: unknown,
): SystemSettingsSkillsSection {
  const record = getRecord(response);
  const entries = getArray(record?.data);

  if (!entries) {
    throw new Error("Malformed Skills response");
  }

  const items: SystemSettingsSkillRecord[] = [];
  const sourceErrors: Array<string> = [];

  for (const entry of entries) {
    const entryRecord = getRecord(entry);
    if (!entryRecord) {
      continue;
    }

    const cwd = getString(entryRecord.cwd) ?? "current session";
    const entryErrors = getArray(entryRecord.errors) ?? [];
    for (const errorEntry of entryErrors) {
      const errorRecord = getRecord(errorEntry);
      const message = getString(errorRecord?.message);
      if (message) {
        sourceErrors.push(clipText(message, 120));
      }
    }

    const skills = getArray(entryRecord.skills) ?? [];
    for (const skillEntry of skills) {
      const skill = getRecord(skillEntry);
      const name = getString(skill?.name);
      const path = getString(skill?.path);
      const scope = getString(skill?.scope);
      const enabled = getBoolean(skill?.enabled);
      if (!name || !path || !scope || enabled === undefined) {
        continue;
      }

      items.push({
        name,
        path,
        scope,
        source: cwd,
        enabled,
        description:
          getString(skill?.description) ??
          getString(skill?.shortDescription) ??
          undefined,
      });
    }
  }

  if (items.length > 0) {
    return {
      status: "available",
      items,
      ...(sourceErrors.length > 0
        ? { message: "Some skill sources reported errors." }
        : {}),
    };
  }

  if (sourceErrors.length > 0) {
    return {
      status: "unavailable",
      items: [],
      message: sourceErrors[0] ?? "Skills are unavailable.",
    };
  }

  return {
    status: "empty",
    items: [],
    message: "No skills were returned.",
  };
}
export class SettingsService {
  constructor(private readonly host: SettingsServiceHost) {}

  async loadModelCatalog(): Promise<ModelCatalogState> {
    if (this.host.loadNativeModelCatalog) {
      return this.host.loadNativeModelCatalog();
    }
    const response = await this.host.requestAppServer("model/list", {});
    return normalizeModelCatalog(response);
  }

  private async loadSkillsSection(
    options: { cwd?: string; refresh?: boolean } = {},
  ): Promise<SystemSettingsSkillsSection> {
    if (!this.host.isAppServerAvailable()) {
      return {
        status: "unavailable",
        items: [],
        message: this.host.appServerUnavailableMessage(
          "App Server is not available.",
        ),
      };
    }
    try {
      return normalizeSkillsSection(
        await this.host.requestAppServer("skills/list", {
          ...(options.cwd ? { cwds: [options.cwd] } : {}),
          ...(options.refresh ? { forceReload: true } : {}),
        }),
      );
    } catch (error) {
      return isUnsupportedAppServerRequestError(error)
        ? {
            status: "unavailable",
            items: [],
            message: "Current App Server does not expose skills/list.",
          }
        : { status: "error", items: [], message: formatAppServerError(error) };
    }
  }

  private async loadMcpSection(
    threadId?: string,
  ): Promise<SystemSettingsMcpSection> {
    if (!this.host.isAppServerAvailable()) {
      return {
        status: "unavailable",
        items: [],
        message: this.host.appServerUnavailableMessage(
          "App Server is not available.",
        ),
      };
    }
    try {
      return normalizeMcpSection(
        await this.host.requestAppServer("mcpServerStatus/list", {
          detail: "toolsAndAuthOnly",
          ...(threadId ? { threadId } : {}),
        }),
      );
    } catch (error) {
      return isUnsupportedAppServerRequestError(error)
        ? {
            status: "unavailable",
            items: [],
            message: "Current App Server does not expose mcpServerStatus/list.",
          }
        : { status: "error", items: [], message: formatAppServerError(error) };
    }
  }

  private async loadConfigSection(
    cwd?: string,
  ): Promise<SystemSettingsConfigSection> {
    if (!this.host.isAppServerAvailable()) {
      return {
        status: "unavailable",
        items: [],
        message: this.host.appServerUnavailableMessage(
          "App Server is not available.",
        ),
      };
    }
    try {
      return normalizeConfigSection(
        await this.host.requestAppServer("config/read", {
          includeLayers: true,
          ...(cwd ? { cwd } : {}),
        }),
      );
    } catch (error) {
      return isUnsupportedAppServerRequestError(error)
        ? {
            status: "unavailable",
            items: [],
            message: "Current App Server does not expose config/read.",
          }
        : { status: "error", items: [], message: formatAppServerError(error) };
    }
  }

  async loadContextSections(
    options: ContextSectionLoadOptions = {},
  ): Promise<ContextSectionSnapshot> {
    const [skills, mcpServers, effectiveConfig] = await Promise.all([
      this.loadSkillsSection({ cwd: options.cwd, refresh: options.refresh }),
      this.loadMcpSection(options.threadId),
      this.loadConfigSection(options.cwd),
    ]);
    return { skills, mcpServers, effectiveConfig };
  }

  async getSystemSettings(): Promise<SystemSettingsSnapshot> {
    const unavailable = (message: string): SystemSettingsAccountSection => ({
      status: "unavailable",
      items: [],
      message,
    });
    const errorSection = (message: string): SystemSettingsAccountSection => ({
      status: "error",
      items: [],
      message,
    });
    const loadAccount = async (): Promise<SystemSettingsAccountSection> => {
      if (!this.host.isAppServerAvailable()) {
        return unavailable(
          this.host.appServerUnavailableMessage("App Server is not available."),
        );
      }
      try {
        return normalizeAccountSection(
          await this.host.requestAppServer("account/read", {}),
        );
      } catch (error) {
        return isUnsupportedAppServerRequestError(error)
          ? unavailable("Current App Server does not expose account/read.")
          : errorSection(formatAppServerError(error));
      }
    };
    const [models, account, skills, mcpServers, effectiveConfig] =
      await Promise.all([
        this.loadModelCatalog().catch(
          (error) =>
            ({
              status: "error",
              models: [],
              error: formatAppServerError(error),
            }) as ModelCatalogState,
        ),
        loadAccount(),
        this.loadSkillsSection(),
        this.loadMcpSection(),
        this.loadConfigSection(),
      ]);

    return {
      account,
      models,
      skills,
      mcpServers,
      effectiveConfig,
      automaticCommandApproval: { mode: "off" },
    };
  }
}
