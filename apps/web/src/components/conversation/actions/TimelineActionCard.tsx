import type { TimelineActionItem } from "../../../domain";
import { TimelineCardFrame } from "../TimelineCardFrame";
import { CommandApprovalCard } from "./CommandApprovalCard";
import { FileChangeApprovalCard } from "./FileChangeApprovalCard";
import { PermissionsApprovalCard } from "./PermissionsApprovalCard";
import { UserInputActionCard } from "./UserInputActionCard";
import { McpFormActionCard } from "./McpFormActionCard";
import { McpUrlActionCard } from "./McpUrlActionCard";
import { actionStatusMeta } from "./shared";
import type { McpOpenAIFormAction, RespondAction } from "./types";
import type { FormatPath } from "../../../displayPath";

export function TimelineActionCard({
  action,
  relatedFilePaths,
  onRespondAction,
  formatPath,
}: {
  action: TimelineActionItem;
  relatedFilePaths?: string[];
  onRespondAction: RespondAction;
  formatPath?: FormatPath;
}) {
  if (action.status === "failed") {
    return (
      <TimelineCardFrame
        title={action.title}
        badge={actionStatusMeta(action.status)}
        ariaLabel={action.title}
        className="action-card"
      >
        <div className="timeline-card__content">
          <p className="timeline-card__error">
            {action.error ?? "App Server is not available"}
          </p>
        </div>
      </TimelineCardFrame>
    );
  }

  if (action.actionKind === "item/commandExecution/requestApproval") {
    return (
      <CommandApprovalCard
        action={action}
        onRespondAction={onRespondAction}
        formatPath={formatPath}
      />
    );
  }

  if (action.actionKind === "item/fileChange/requestApproval") {
    return (
      <FileChangeApprovalCard
        action={action}
        filePaths={relatedFilePaths}
        onRespondAction={onRespondAction}
        formatPath={formatPath}
      />
    );
  }

  if (action.actionKind === "item/permissions/requestApproval") {
    return (
      <PermissionsApprovalCard
        action={action}
        onRespondAction={onRespondAction}
        formatPath={formatPath}
      />
    );
  }

  if (action.actionKind === "item/tool/requestUserInput") {
    return (
      <UserInputActionCard action={action} onRespondAction={onRespondAction} />
    );
  }

  if (action.actionKind === "mcpServer/elicitation/request") {
    if (action.mode === "form") {
      return (
        <McpFormActionCard action={action} onRespondAction={onRespondAction} />
      );
    }

    if (action.mode === "url") {
      return (
        <McpUrlActionCard action={action} onRespondAction={onRespondAction} />
      );
    }

    return <UnsupportedMcpActionCard action={action} />;
  }

  return null;
}

function UnsupportedMcpActionCard({ action }: { action: McpOpenAIFormAction }) {
  return (
    <TimelineCardFrame
      title={action.title}
      summary={
        <span className="timeline-card__inline-summary">
          <span>{action.serverName}</span>
          <span>{action.message}</span>
        </span>
      }
      badge={{ label: "Unsupported", tone: "failed" }}
      ariaLabel={action.title}
      className="action-card"
    >
      <div className="timeline-card__content">
        <p className="timeline-card__text">Unsupported MCP elicitation.</p>
      </div>
    </TimelineCardFrame>
  );
}
