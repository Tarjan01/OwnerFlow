export type DocumentMode =
  "read" | "modify" | "delete" | "search" | "grep" | "sed" | "pipeline";

export type DocumentStage = "execute" | "prepare" | "rejected";

export interface DocumentMatch {
  path: string;
  lineNumber: number;
  snippet: string;
}

export interface DocumentOperationResult {
  status:
    "succeeded" | "failed" | "conflict" | "awaiting_approval" | "rejected";
  operation: "document" | "document_create";
  mode?: DocumentMode;
  path?: string;
  message?: string;
  content?: string;
  startLine?: number;
  lineCount?: number;
  totalLines?: number;
  totalBytes?: number;
  nextStartLine?: number;
  truncated?: boolean;
  deletedLineCount?: number;
  output?: string;
  stderr?: string;
  exitCode?: number;
  stageIndex?: number;
  matches?: DocumentMatch[];
}

export interface DocumentExecutionInput {
  projectId: string;
  ownerId: string;
  body: Record<string, unknown>;
  stage?: DocumentStage;
}

export interface DocumentCreateInput {
  projectId: string;
  ownerId: string;
  body: Record<string, unknown>;
}
