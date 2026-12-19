export const MEMORY_TOOL_NAMES = [
  "memory_list",
  "memory_read",
  "memory_create",
  "memory_update",
  "memory_delete",
  "memory_commit",
] as const;

export type MemoryToolName = (typeof MEMORY_TOOL_NAMES)[number];

export const WORKER_MEMORY_TOOL_NAMES = ["memory_list", "memory_read"] as const;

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
  "worker_preset_read",
  "artifact_list",
  "artifact_read",
  "todo_create",
  "todo_list",
  "todo_read",
  "todo_update",
  "todo_delete",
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
  items?: { type: "string" };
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
  memory_read: {
    type: "object",
    properties: {
      path: stringProperty(),
      startLine: {
        ...positiveIntegerProperty(),
        default: 1,
        description:
          "Optional 1-based range start. Provide with lineCount; the default preview starts at line 1.",
      },
      lineCount: {
        ...numberProperty({
          minimum: 1,
          maximum: MEMORY_READ_MAX_LINES,
          multipleOf: 1,
        }),
        default: MEMORY_READ_MAX_LINES,
        description:
          "Optional range size, from 1 to 100 lines. The default preview returns at most 100 lines.",
      },
      full: {
        ...booleanProperty(),
        default: false,
        description:
          "Read the exact complete document. Cannot be combined with startLine or lineCount.",
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
  memory_create: {
    type: "object",
    properties: {
      path: stringProperty(),
      markdown: stringProperty(),
    },
    required: ["path", "markdown"],
    additionalProperties: false,
  },
  memory_update: {
    type: "object",
    properties: {
      path: stringProperty(),
      expectedMarkdown: stringProperty(),
      markdown: stringProperty(),
    },
    required: ["path", "expectedMarkdown", "markdown"],
    additionalProperties: false,
  },
  memory_delete: {
    type: "object",
    properties: {
      path: stringProperty(),
      expectedMarkdown: stringProperty(),
    },
    required: ["path", "expectedMarkdown"],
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
      modelAutoCompactTokenLimit: positiveIntegerProperty(),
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
  worker_preset_read: {
    type: "object",
    properties: { preset: stringProperty() },
    required: ["preset"],
    additionalProperties: false,
  },
  artifact_list: {
    type: "object",
    properties: {
      workerName: stringProperty(),
      archived: booleanProperty(),
    },
    additionalProperties: false,
  },
  artifact_read: {
    type: "object",
    properties: {
      reference: stringProperty(),
    },
    required: ["reference"],
    additionalProperties: false,
  },
  todo_create: {
    type: "object",
    properties: {
      title: stringProperty(),
      workers: stringArrayProperty(),
      docs: stringArrayProperty(),
    },
    required: ["title"],
    additionalProperties: false,
  },
  todo_list: {
    type: "object",
    properties: {
      includeCompleted: {
        ...booleanProperty(),
        default: false,
      },
    },
    additionalProperties: false,
  },
  todo_read: {
    type: "object",
    properties: {
      id: positiveIntegerProperty(),
    },
    required: ["id"],
    additionalProperties: false,
  },
  todo_update: {
    type: "object",
    properties: {
      id: positiveIntegerProperty(),
      title: stringProperty(),
      status: {
        type: "string",
        enum: ["pending", "in_progress", "completed"],
      },
      workers: stringArrayProperty(),
      docs: stringArrayProperty(),
    },
    required: ["id"],
    additionalProperties: false,
  },
  todo_delete: {
    type: "object",
    properties: {
      id: positiveIntegerProperty(),
    },
    required: ["id"],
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
  memory_read: MEMORY_TOOL_SCHEMAS.memory_read,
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
