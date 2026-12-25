import { formatAppServerError } from "../app-server/client";
import { isRecord } from "../support/json";
import { isUnsupportedAppServerRequestError } from "../app-server/protocol";
import {
  ownerContextEntries,
  OWNERFLOW_TEMPORARY_DOCUMENT_CONTEXT_KEY,
} from "../owner/applicationContext";
import type {
  ContextHistoryResponse,
  ContextRecord,
  ContextSection,
  ContextSnapshotResponse,
  JsonValue,
  PersistedOwnerV1,
  PersistedProjectV1,
  PersistedTemporarySessionV1,
  PersistedWorkerV1,
  Project,
  SystemSettingsConfigSection,
  SystemSettingsMcpSection,
  SystemSettingsSkillsSection,
} from "@ownerflow/shared";
import type {
  ContextSectionLoadOptions,
  ContextSectionSnapshot,
} from "./service";

export type ContextTargetSnapshot =
  | {
      kind: "owner";
      project: PersistedProjectV1;
      owner: PersistedOwnerV1;
      memory?: Project["memory"];
    }
  | {
      kind: "worker";
      project: PersistedProjectV1;
      owner: PersistedOwnerV1;
      worker: PersistedWorkerV1;
      memory?: Project["memory"];
    }
  | {
      kind: "temporary-session";
      session: PersistedTemporarySessionV1;
    };

export interface ContextServiceHost {
  isAppServerAvailable(): boolean;
  appServerUnavailableMessage(fallback?: string): string;
  getOwnerContextDelivery(clientUserMessageId: string): {
    state: "in-flight" | "accepted" | "uncertain";
    turnId?: string;
  };
  getOwnerContextAdditionalContext(
    clientUserMessageId: string,
  ): Record<string, { kind: "application"; value: string }> | undefined;
  readThread(threadId: string): Promise<unknown>;
  getWorkerArtifactStagingPath(
    projectId: string,
    workerId: string,
  ): string | undefined;
  getWorkerTemporaryDocumentsPath(
    projectId: string,
    workerId: string,
  ): string | undefined;
  loadContextSections(
    options: ContextSectionLoadOptions,
  ): Promise<ContextSectionSnapshot>;
}

export class ContextTargetNotFoundError extends Error {
  constructor() {
    super("Context target not found");
    this.name = "ContextTargetNotFoundError";
  }
}

function contextSection(
  status: ContextSection["status"],
  records: ContextRecord[],
  message?: string,
): ContextSection {
  return { status, records, ...(message ? { message } : {}) };
}

function memoryContextRecords(nodes: Project["memory"]): ContextRecord[] {
  return nodes.flatMap((node): ContextRecord[] => {
    if (node.type === "folder") {
      return memoryContextRecords(node.children);
    }
    return [
      {
        label: node.path ?? node.name,
        source: "source-repository",
        role: "project-instruction",
        temporalScope: "current-effective",
        value: {
          id: node.id,
          path: node.path ?? node.name,
          title: node.title,
          availability: node.loadState ?? "unloaded",
        },
        detail:
          "Current source-repository document; listing does not prove historical provider injection.",
      },
    ];
  });
}

function safeContextError(error: unknown): string {
  return formatAppServerError(error);
}

function asJsonValue(value: unknown): JsonValue {
  if (value === null) {
    return null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      entry === undefined ? null : asJsonValue(entry),
    );
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, asJsonValue(entry)]),
    );
  }
  throw new Error("App Server returned a non-JSON history value");
}

export class ContextService {
  constructor(private readonly host: ContextServiceHost) {}
  async assembleContext(
    target: ContextTargetSnapshot,
    refresh: boolean,
  ): Promise<ContextSnapshotResponse> {
    const cwd =
      target.kind === "owner"
        ? target.owner.worktreePath
        : target.kind === "worker"
          ? target.owner.worktreePath
          : target.session.scratchPath;
    const threadId =
      target.kind === "owner"
        ? target.owner.threadId
        : target.kind === "worker"
          ? target.worker.threadId
          : target.session.threadId;
    const temporaryDraft =
      target.kind === "temporary-session" && !target.session.threadId;
    const protocolSession =
      (target.kind === "owner" && target.owner.runtimeKind === "protocol") ||
      (target.kind === "worker" && target.worker.runtimeKind === "protocol");
    let skills: SystemSettingsSkillsSection;
    let mcpServers: SystemSettingsMcpSection;
    let effectiveConfig: SystemSettingsConfigSection;
    if (temporaryDraft || protocolSession) {
      skills = {
        status: "unavailable",
        items: [],
        message: protocolSession
          ? "Skills are unavailable for Protocol sessions in this MVP slice."
          : "Skills are unavailable until the first message starts the session.",
      };
      mcpServers = {
        status: "unavailable",
        items: [],
        message: protocolSession
          ? "External MCP tools are not available for Protocol sessions in this MVP slice."
          : "MCP servers are unavailable until the first message starts the session.",
      };
      effectiveConfig = {
        status: "unavailable",
        items: [],
        message: protocolSession
          ? "Effective provider configuration is unavailable for Protocol sessions in this MVP slice."
          : "Effective provider configuration is unavailable until the first message starts the session.",
      };
    } else {
      ({ skills, mcpServers, effectiveConfig } =
        await this.host.loadContextSections({ cwd, threadId, refresh }));
    }
    const dynamicSection = <T>(
      section: {
        status: ContextSection["status"];
        items: T[];
        message?: string;
      },
      map: (item: T) => ContextRecord,
    ): ContextSection =>
      contextSection(section.status, section.items.map(map), section.message);

    const identity =
      target.kind === "owner"
        ? {
            kind: "owner" as const,
            id: target.owner.id,
            displayName: target.owner.name,
            threadId: target.owner.threadId,
            projectId: target.project.id,
          }
        : target.kind === "worker"
          ? {
              kind: "worker" as const,
              id: target.worker.id,
              displayName: target.worker.name,
              threadId: target.worker.threadId,
              projectId: target.project.id,
            }
          : {
              kind: "temporary-session" as const,
              id: target.session.id,
              displayName: target.session.title,
              ...(target.session.threadId
                ? { threadId: target.session.threadId }
                : {}),
            };

    let developerInstructions: ContextSection;
    let profilePrompt: ContextSection;
    let applicationContext: ContextSection;
    let runtimeInputs: ContextSection;
    let projectMemory: ContextSection;
    if (target.kind === "owner") {
      const lifecycle = target.owner.contextLifecycle;
      const snapshot = lifecycle?.snapshot;
      const attemptedContext = snapshot?.clientUserMessageId
        ? this.host.getOwnerContextAdditionalContext(
            snapshot.clientUserMessageId,
          )
        : undefined;
      const cycleTemporaryDocumentEntries = Object.entries(
        attemptedContext ?? {},
      ).filter(
        ([key]) =>
          key ===
          `${OWNERFLOW_TEMPORARY_DOCUMENT_CONTEXT_KEY}-cycle-${lifecycle?.cycle ?? 0}`,
      );
      applicationContext = snapshot
        ? contextSection("available", [
            {
              label: "OwnerFlow context delivery",
              source: "ownerflow-persisted",
              role: "application-context",
              temporalScope: "historical-exact",
              value: {
                cycle: lifecycle.cycle,
                frozenAt: snapshot.frozenAt,
                ...(snapshot.clientUserMessageId
                  ? {
                      clientUserMessageId: snapshot.clientUserMessageId,
                      ...this.host.getOwnerContextDelivery(
                        snapshot.clientUserMessageId,
                      ),
                    }
                  : { state: "awaiting-dispatch" }),
              },
              detail:
                "Frozen request values. Accepted means App Server acceptance, not model consumption. Unknown delivery is not automatically reassigned.",
            },
            ...Object.entries(ownerContextEntries(snapshot.values)).map(
              ([key, entry]): ContextRecord => ({
                label: key,
                source: "ownerflow-persisted",
                role: "application-context",
                temporalScope: "historical-exact",
                value: entry.value,
              }),
            ),
            ...cycleTemporaryDocumentEntries.map(
              ([key, entry]): ContextRecord => ({
                label: key,
                source: "ownerflow-persisted",
                role: "application-context",
                temporalScope: "historical-exact",
                value: entry.value,
              }),
            ),
          ])
        : contextSection(
            "empty",
            [],
            `Cycle ${lifecycle?.cycle ?? 0} awaits its first message dispatch; no context snapshot has been frozen.`,
          );
      const developer = target.owner.developerContext;
      developerInstructions = developer
        ? contextSection("available", [
            {
              label: "Rendered developer instruction",
              source: "ownerflow-persisted",
              role: "developer-instruction",
              temporalScope: "historical-exact",
              value: developer.developerInstructions,
              detail:
                (developer.provenance === "thread-start"
                  ? "Captured at thread start."
                  : "Captured at OwnerFlow resume; original thread-start instruction unavailable.") +
                (developer.developerInstructions
                  ? " Historical instructions cannot be removed. Warm-loaded legacy threads may retain static configuration until cold resume."
                  : " OwnerFlow workflow is supplied with a context-cycle message, not this empty static request."),
            },
          ])
        : contextSection(
            "unavailable",
            [],
            "Original thread-start developer instruction was not persisted.",
          );
      profilePrompt = contextSection("available", [
        {
          label: "Resolved profile prompt",
          source: "ownerflow-persisted",
          role: "profile-prompt",
          temporalScope: "historical-exact",
          value: target.owner.prompt,
        },
      ]);
      runtimeInputs = contextSection("available", [
        {
          label: "Model",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "current-effective",
          value: target.owner.model ?? "Provider default",
        },
        {
          label: "Reasoning effort",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "current-effective",
          value: target.owner.effort ?? "Provider default",
        },
        {
          label: "Worktree cwd",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "historical-exact",
          value: target.owner.worktreePath,
        },
      ]);
      const memory = target.memory;
      const records = memory ? memoryContextRecords(memory) : [];
      projectMemory = contextSection(
        records.length > 0 ? "available" : "empty",
        records,
        records.length > 0
          ? undefined
          : "No Project Memory metadata is available.",
      );
    } else if (target.kind === "worker") {
      applicationContext = contextSection(
        "empty",
        [],
        "Owner application context does not apply to Worker threads.",
      );
      const developer = target.worker.developerContext;
      developerInstructions = developer
        ? contextSection("available", [
            {
              label: "Rendered developer instruction",
              source: "ownerflow-persisted",
              role: "developer-instruction",
              temporalScope: "historical-exact",
              value: developer.developerInstructions,
              detail:
                developer.provenance === "thread-start"
                  ? "Captured at thread start."
                  : "Captured at Worker resume; original thread-start instruction unavailable.",
            },
          ])
        : contextSection(
            "unavailable",
            [],
            "Original Worker developer instruction was not persisted.",
          );
      profilePrompt = contextSection("available", [
        {
          label: "Resolved profile prompt",
          source: "ownerflow-persisted",
          role: "profile-prompt",
          temporalScope: "historical-exact",
          value: target.worker.prompt,
        },
      ]);
      const stagingPath = this.host.getWorkerArtifactStagingPath(
        target.project.id,
        target.worker.id,
      );
      const stagingRecord: ContextRecord | undefined = stagingPath
        ? {
            label: "Artifact staging path",
            source: "ownerflow-runtime",
            role: "runtime-setting",
            temporalScope: "current-effective",
            value: stagingPath,
            detail:
              "Resolved from the stable Worker identity; legacy Worker instructions may not include this path.",
          }
        : undefined;
      const temporaryDocumentsPath = this.host.getWorkerTemporaryDocumentsPath(
        target.project.id,
        target.worker.id,
      );
      const temporaryDocumentsRecord: ContextRecord | undefined =
        temporaryDocumentsPath
          ? {
              label: "Temporary documents path",
              source: "ownerflow-runtime",
              role: "runtime-setting",
              temporalScope: "current-effective",
              value: temporaryDocumentsPath,
              detail:
                "Resolved from the stable Worker identity; removed when this Worker is closed.",
            }
          : undefined;
      runtimeInputs = contextSection("available", [
        {
          label: "Model",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "current-effective",
          value: target.worker.model,
        },
        {
          label: "Reasoning effort",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "current-effective",
          value: target.worker.effort ?? "Provider default",
        },
        {
          label: "Worktree cwd",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "historical-exact",
          value: target.owner.worktreePath,
        },
        {
          label: "Workspace access",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "historical-exact",
          value: target.worker.workspaceAccess,
        },
        ...(stagingRecord ? [stagingRecord] : []),
        ...(temporaryDocumentsRecord ? [temporaryDocumentsRecord] : []),
      ]);
      const memory = target.memory;
      const records = memory ? memoryContextRecords(memory) : [];
      projectMemory = contextSection(
        records.length > 0 ? "available" : "empty",
        records,
        records.length > 0
          ? undefined
          : "No Project Memory metadata is available.",
      );
    } else {
      applicationContext = contextSection(
        "empty",
        [],
        "Owner application context does not apply to temporary sessions.",
      );
      developerInstructions = contextSection("available", [
        {
          label: "Rendered developer instruction",
          source: "ownerflow-persisted",
          role: "developer-instruction",
          temporalScope: "historical-exact",
          value: target.session.developerInstructions,
          detail: target.session.threadId
            ? "Captured at thread start."
            : "Stored locally; the session has not started.",
        },
      ]);
      profilePrompt = target.session.resolvedProfilePrompt
        ? contextSection("available", [
            {
              label: "Resolved profile prompt",
              source: "ownerflow-persisted",
              role: "profile-prompt",
              temporalScope: "historical-exact",
              value: target.session.resolvedProfilePrompt,
            },
          ])
        : contextSection(
            "unavailable",
            [],
            "This legacy session did not persist its resolved profile prompt.",
          );
      runtimeInputs = contextSection("available", [
        {
          label: "Model",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "current-effective",
          value: target.session.model,
        },
        {
          label: "Reasoning effort",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "current-effective",
          value: target.session.effort ?? "Provider default",
        },
        {
          label: "Scratch cwd",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "historical-exact",
          value: target.session.scratchPath,
        },
        {
          label: "Requested permissions",
          source: "ownerflow-persisted",
          role: "runtime-setting",
          temporalScope: "historical-exact",
          value: asJsonValue(target.session.permissions),
        },
        ...(target.session.effectivePolicy
          ? [
              {
                label: "Effective permission policy",
                source: "ownerflow-persisted" as const,
                role: "runtime-setting" as const,
                temporalScope: "current-effective" as const,
                value: asJsonValue(target.session.effectivePolicy),
              },
            ]
          : []),
      ]);
      projectMemory = contextSection(
        "empty",
        [],
        "Project Memory does not apply to temporary sessions.",
      );
    }

    return {
      target: identity,
      developerInstructions,
      profilePrompt,
      applicationContext,
      runtimeInputs,
      projectMemory,
      skills: dynamicSection(skills, (skill) => ({
        label: skill.name,
        source: "codex-app-server",
        role: "skill",
        temporalScope: "current-effective",
        value: asJsonValue(skill),
      })),
      mcpServers: dynamicSection(mcpServers, (server) => ({
        label: server.name,
        source: "codex-app-server",
        role: "mcp-server",
        temporalScope: "current-effective",
        value: asJsonValue(server),
      })),
      effectiveConfig: dynamicSection(effectiveConfig, (entry) => ({
        label: entry.key,
        source: "codex-app-server",
        role: "effective-config",
        temporalScope: "current-effective",
        value: { value: entry.value, source: entry.source },
      })),
      providerManagedInstructions: contextSection(
        "unavailable",
        [
          {
            label: "Provider-managed base/system instructions",
            source: "provider-managed",
            role: "provider-instruction",
            temporalScope: "unavailable",
            detail: "Codex App Server does not expose this exact text.",
          },
        ],
        "Provider-managed instruction text is unavailable.",
      ),
    };
  }

  async readStoredContextHistory(
    threadId: string,
  ): Promise<ContextHistoryResponse> {
    if (!this.host.isAppServerAvailable()) {
      return {
        threadId,
        status: "unavailable",
        message: this.host.appServerUnavailableMessage(
          "App Server is not available.",
        ),
      };
    }
    try {
      return {
        threadId,
        status: "available",
        data: asJsonValue(await this.host.readThread(threadId)),
      };
    } catch (error) {
      return {
        threadId,
        status: isUnsupportedAppServerRequestError(error)
          ? "unavailable"
          : "error",
        message: safeContextError(error),
      };
    }
  }
}
