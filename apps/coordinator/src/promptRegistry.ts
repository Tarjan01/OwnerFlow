import {
  OWNER_MCP_TOOL_NAMES,
  WORKER_MCP_TOOL_NAMES,
  type McpToolName,
} from "@ownerflow/shared";
import { readPrompt } from "./promptCatalog";

function render(template: string, values: Record<string, string>): string {
  return template.replace(/{{(\w+)}}/g, (_, key: string) => {
    if (!(key in values)) {
      throw new Error("Unknown prompt variable: " + key);
    }
    return values[key];
  });
}

export function renderOwnerDeveloperInstruction(values: {
  ownerName: string;
  resolvedProfilePrompt: string;
}): string {
  const systemGuide = readPrompt("owner-system");
  const projectTemplate = readPrompt("owner-project-template");

  const variables = {
    owner_name: values.ownerName.trim(),
    owner_profile: values.resolvedProfilePrompt.trim(),
    resolved_profile_prompt: values.resolvedProfilePrompt.trim(),
  };
  return [systemGuide, projectTemplate]
    .map((template) => render(template, variables).trim())
    .join("\n\n");
}

export function renderTemporarySessionDeveloperInstruction(values: {
  presetKind: "owner" | "worker";
  presetId: string;
  workerProfilePrompt?: string;
  permissionSummary: string;
}): string {
  return resolveTemporarySessionPrompt(values).developerInstructions;
}

export function renderWorkerDeveloperInstruction(values: {
  ownerName: string;
  ownerProfile: string;
  baseCommit: string;
  workspaceAccess: string;
  stagingPath: string;
  researchRepositoriesPath: string;
  profilePrompt: string;
}): string {
  const sharedGuide = readPrompt("worker-system");
  const taskTemplate = readPrompt("worker-task-template");

  return [
    sharedGuide,
    render(taskTemplate, {
      owner_name: values.ownerName.trim(),
      owner_profile: values.ownerProfile.trim(),
      base_commit: values.baseCommit.trim(),
      workspace_access: values.workspaceAccess.trim(),
      artifact_staging_path: values.stagingPath.trim(),
      research_repositories_path: values.researchRepositoriesPath.trim(),
    }).trim(),
    values.profilePrompt.trim(),
  ]
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

export function readMcpToolDescriptions(): Record<McpToolName, string> {
  const names = [
    ...new Set<string>([...OWNER_MCP_TOOL_NAMES, ...WORKER_MCP_TOOL_NAMES]),
  ];
  return Object.fromEntries(
    names.map((name) => [
      name,
      render(readPrompt("mcp-tool:" + name), {}).trim(),
    ]),
  ) as Record<McpToolName, string>;
}

export function resolveTemporarySessionPrompt(values: {
  presetKind: "owner" | "worker";
  presetId: string;
  workerProfilePrompt?: string;
  permissionSummary: string;
}): { resolvedProfilePrompt: string; developerInstructions: string } {
  const resolvedProfilePrompt =
    values.presetKind === "worker"
      ? values.workerProfilePrompt
      : readPrompt("owner-profile:" + values.presetId);
  if (!resolvedProfilePrompt) {
    throw new Error("Worker preset prompt is not available");
  }
  const template = readPrompt("temporary-system");

  const developerInstructions = render(template, {
    resolved_profile_prompt: resolvedProfilePrompt,
    permission_summary: values.permissionSummary.trim(),
  }).trim();
  return { resolvedProfilePrompt, developerInstructions };
}
