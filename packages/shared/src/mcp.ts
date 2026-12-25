import { MAX_PROTOCOL_COMPACTION_TOKEN_LIMIT } from "@ownerflow/agent-protocol";

export const MEMORY_TOOL_NAMES = ["memory_list", "memory_commit"] as const;

export type MemoryToolName = (typeof MEMORY_TOOL_NAMES)[number];

export const WORKER_MEMORY_TOOL_NAMES = ["memory_list"] as const;

export type WorkerMemoryToolName = (typeof WORKER_MEMORY_TOOL_NAMES)[number];

export const WORKER_TOOL_NAMES = [
  "create_worker",
  "worker_list",
  "worker_preset_list",
  "worker_read",
  "worker_send",
  "worker_interrupt",
  "worker_close",
] as const;

export type WorkerToolName = (typeof WORKER_TOOL_NAMES)[number];

export const WORKER_TO_OWNER_TOOL_NAMES = ["worker_notify_owner"] as const;

export type WorkerToOwnerToolName = (typeof WORKER_TO_OWNER_TOOL_NAMES)[number];

export const OWNER_TOOL_NAMES = [
  "artifact_list",
  "document",
  "document_create",
  "todo",
  "message_queue",
] as const;

export type OwnerToolName = (typeof OWNER_TOOL_NAMES)[number];

export const OWNER_MCP_TOOL_NAMES = [
  ...MEMORY_TOOL_NAMES,
  ...WORKER_TOOL_NAMES,
  ...OWNER_TOOL_NAMES,
] as const;

export type OwnerMcpToolName = (typeof OWNER_MCP_TOOL_NAMES)[number];

export const WORKER_MCP_TOOL_NAMES = [
  ...WORKER_MEMORY_TOOL_NAMES,
  "document",
  ...WORKER_TO_OWNER_TOOL_NAMES,
  "artifact_submit",
] as const;

export type WorkerMcpToolName = (typeof WORKER_MCP_TOOL_NAMES)[number];

export type McpToolName =
  OwnerMcpToolName | WorkerMcpToolName | WorkerToOwnerToolName;

/** Built-in Owner metadata shared by the runtime and client catalogs. */
export const OWNER_PRESET_CATALOG = [
  {
    id: "frontend-owner",
    name: "Frontend Owner",
  },
  {
    id: "backend-owner",
    name: "Backend Owner",
  },
  {
    id: "ai-owner",
    name: "AI Owner",
  },
] as const;

export type OwnerPresetId = (typeof OWNER_PRESET_CATALOG)[number]["id"];

export interface MemoryToolStringProperty {
  type: "string" | "boolean" | "number" | "array";
  title?: string;
  description?: string;
  enum?: Array<string>;
  enumTitles?: Array<string>;
  default?: string | number | boolean;
  maximum?: number;
  minimum?: number;
  multipleOf?: number;
  minItems?: number;
  items?:
    | { type: "string" }
    | {
        type: "object";
        properties: Record<string, MemoryToolStringProperty>;
        required?: Array<string>;
        additionalProperties: false;
      };
}

export interface MemoryToolInputSchema {
  type: "object";
  properties: Record<string, MemoryToolStringProperty>;
  required?: Array<string>;
  additionalProperties: false;
}

export interface McpToolInputSchema {
  type: "object";
  properties: Record<string, MemoryToolStringProperty>;
  required?: Array<string>;
  additionalProperties: false;
}

const stringProperty = (): MemoryToolStringProperty => ({ type: "string" });
const booleanProperty = (): MemoryToolStringProperty => ({ type: "boolean" });
const numberProperty = (
  constraints: Pick<
    MemoryToolStringProperty,
    "maximum" | "minimum" | "multipleOf"
  > = {},
): MemoryToolStringProperty => ({ type: "number", ...constraints });

const positiveIntegerProperty = (): MemoryToolStringProperty =>
  numberProperty({ minimum: 1, multipleOf: 1 });
const stringArrayProperty = (): MemoryToolStringProperty => ({
  type: "array",
  items: { type: "string" },
});

export const WORKER_PRESET_INHERIT_OWNER = "inherit-owner" as const;

export const MEMORY_READ_MAX_LINES = 100;

export const MEMORY_TOOL_SCHEMAS: Record<
  MemoryToolName,
  MemoryToolInputSchema
> = {
  memory_list: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  memory_commit: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
};

export const WORKER_TOOL_SCHEMAS: Record<WorkerToolName, McpToolInputSchema> = {
  create_worker: {
    type: "object",
    properties: {
      preset: stringProperty(),
      custom: stringProperty(),
      model: stringProperty(),
      effort: stringProperty(),
      modelContextWindow: positiveIntegerProperty(),
      modelAutoCompactTokenLimit: numberProperty({
        minimum: 1,
        maximum: MAX_PROTOCOL_COMPACTION_TOKEN_LIMIT,
        multipleOf: 1,
      }),
      system_prompt: stringProperty(),
      workspaceAccess: {
        type: "string",
        enum: ["read-only", "workspace-write"],
      },
      task: stringProperty(),
      message: stringProperty(),
    },
    required: ["task", "message"],
    additionalProperties: false,
  },
  worker_list: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  worker_preset_list: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  worker_read: {
    type: "object",
    properties: {
      name: stringProperty(),
      mode: {
        type: "string",
        enum: ["summary", "detail"],
        description:
          'Optional. Omit for a latest-turn summary; use "detail" for recent messages.',
      },
      limit: {
        ...numberProperty(),
        description: "Detail mode only. Defaults to 5 turns and caps at 20.",
      },
      truncate: {
        ...numberProperty(),
        description:
          "Detail mode only. Defaults to 100 Unicode code points for earlier messages.",
      },
    },
    required: ["name"],
    additionalProperties: false,
  },
  worker_send: {
    type: "object",
    properties: {
      name: stringProperty(),
      message: stringProperty(),
      dispatchMode: {
        type: "string",
        enum: ["queue", "steer"],
        description:
          'Optional: omit to steer an active Worker immediately or queue for an idle Worker. Use "queue" to wait in FIFO order; use "steer" only for an active turn.',
      },
    },
    required: ["name", "message"],
    additionalProperties: false,
  },
  worker_interrupt: {
    type: "object",
    properties: {
      name: stringProperty(),
    },
    required: ["name"],
    additionalProperties: false,
  },
  worker_close: {
    type: "object",
    properties: {
      name: stringProperty(),
    },
    required: ["name"],
    additionalProperties: false,
  },
};

export const WORKER_TO_OWNER_TOOL_SCHEMAS: Record<
  WorkerToOwnerToolName,
  McpToolInputSchema
> = {
  worker_notify_owner: {
    type: "object",
    properties: {
      message: stringProperty(),
    },
    required: ["message"],
    additionalProperties: false,
  },
};

export const OWNER_TOOL_SCHEMAS: Record<OwnerToolName, McpToolInputSchema> = {
  artifact_list: {
    type: "object",
    properties: {
      workerName: stringProperty(),
      archived: booleanProperty(),
    },
    additionalProperties: false,
  },
  document: {
    type: "object",
    properties: {
      mode: {
        type: "string",
        enum: ["read", "modify", "delete", "search", "grep", "sed", "pipeline"],
      },
      path: stringProperty(),
      full: {
        ...booleanProperty(),
        default: false,
        description:
          "Read the complete file; cannot be combined with range fields.",
      },
      startLine: {
        ...positiveIntegerProperty(),
        default: 1,
        description: "1-based read or delete line range start.",
      },
      lineCount: {
        ...numberProperty({
          minimum: 1,
          multipleOf: 1,
        }),
        default: MEMORY_READ_MAX_LINES,
        description:
          "Read accepts 1–100 lines; delete removes this many lines, truncated at EOF.",
      },
      lineNumbers: {
        ...booleanProperty(),
        description:
          "Prefix each returned read line with its absolute 1-based line number.",
      },
      confirmPrefix: {
        ...stringProperty(),
        description:
          "Modify marker on startLine; file deletion requires a matching file prefix of at least 10 characters.",
      },
      endLine: {
        ...positiveIntegerProperty(),
        description: "1-based line containing the modify endSuffix marker.",
      },
      endSuffix: stringProperty(),
      content: stringProperty(),
      keyword: stringProperty(),
      pattern: stringProperty(),
      script: stringProperty(),
      inPlace: booleanProperty(),
      stages: {
        type: "array",
        minItems: 2,
        items: {
          type: "object",
          properties: {
            tool: {
              type: "string",
              enum: ["sed", "grep"],
            },
            script: stringProperty(),
            pattern: stringProperty(),
          },
          required: ["tool"],
          additionalProperties: false,
        },
      },
    },
    required: ["mode"],
    additionalProperties: false,
  },
  document_create: {
    type: "object",
    properties: {
      path: stringProperty(),
      content: stringProperty(),
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  todo: {
    type: "object",
    properties: {
      mode: {
        type: "string",
        enum: ["create", "list", "read", "update", "delete"],
      },
      title: stringProperty(),
      workers: stringArrayProperty(),
      docs: stringArrayProperty(),
      includeCompleted: {
        ...booleanProperty(),
        default: false,
      },
      id: numberProperty({ minimum: 1, maximum: 2147483647, multipleOf: 1 }),
      status: {
        type: "string",
        enum: ["pending", "in_progress", "completed"],
        default: "pending",
      },
    },
    required: ["mode"],
    additionalProperties: false,
  },
  message_queue: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["summary", "read"] },
      sender: stringProperty(),
    },
    required: ["mode"],
    additionalProperties: false,
  },
};

export const OWNER_MCP_TOOL_SCHEMAS: Record<
  OwnerMcpToolName,
  McpToolInputSchema
> = {
  ...MEMORY_TOOL_SCHEMAS,
  ...WORKER_TOOL_SCHEMAS,
  ...OWNER_TOOL_SCHEMAS,
};

export const WORKER_MCP_TOOL_SCHEMAS: Record<
  WorkerMcpToolName,
  McpToolInputSchema
> = {
  memory_list: MEMORY_TOOL_SCHEMAS.memory_list,
  document: OWNER_TOOL_SCHEMAS.document,
  ...WORKER_TO_OWNER_TOOL_SCHEMAS,
  artifact_submit: {
    type: "object",
    properties: {
      path: stringProperty(),
    },
    required: ["path"],
    additionalProperties: false,
  },
};

export const MCP_TOOL_SCHEMAS: Record<McpToolName, McpToolInputSchema> = {
  ...OWNER_MCP_TOOL_SCHEMAS,
  ...WORKER_MCP_TOOL_SCHEMAS,
  ...WORKER_TO_OWNER_TOOL_SCHEMAS,
};
