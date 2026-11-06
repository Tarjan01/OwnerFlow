import type {
  ActionResponseRequest,
  TimelineActionItem,
} from "../../../domain";

export type RespondAction = (
  actionId: string,
  request: ActionResponseRequest,
) => Promise<void>;

export type CommandApprovalAction = Extract<
  TimelineActionItem,
  { actionKind: "item/commandExecution/requestApproval" }
>;
export type FileChangeApprovalAction = Extract<
  TimelineActionItem,
  { actionKind: "item/fileChange/requestApproval" }
>;
export type PermissionsApprovalAction = Extract<
  TimelineActionItem,
  { actionKind: "item/permissions/requestApproval" }
>;
export type UserInputAction = Extract<
  TimelineActionItem,
  { actionKind: "item/tool/requestUserInput" }
>;
export type McpFormAction = Extract<
  TimelineActionItem,
  { actionKind: "mcpServer/elicitation/request"; mode: "form" }
>;
export type McpUrlAction = Extract<
  TimelineActionItem,
  { actionKind: "mcpServer/elicitation/request"; mode: "url" }
>;
export type McpOpenAIFormAction = Extract<
  TimelineActionItem,
  { actionKind: "mcpServer/elicitation/request"; mode: "openai/form" }
>;
