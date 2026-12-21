export type TerminalSessionId = string;

export type TerminalClientMessage =
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "close" };

export type TerminalServerMessage =
  | { type: "output"; data: string }
  | { type: "exit"; exitCode: number; signal?: number };

export interface CreateTerminalResponse {
  sessionId: TerminalSessionId;
}
