import { appendFile, mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DiagnosticsRecord, DiagnosticsResponse } from "@ownerflow/shared";
import { getOwnerFlowDataDir } from "../storage/persistence";

type LogSeverity = "info" | "warn" | "error";
type LogComponent = "server" | "runtime" | "app-server" | "logger";

export type CoordinatorLogRecord = Omit<DiagnosticsRecord, "timestamp"> & {
  severity: LogSeverity;
  component: LogComponent;
};

export interface CoordinatorLoggerOptions {
  now?: () => Date;
  onWriteError?: (error: Error) => void;
  path?: string;
  writeLine?: (path: string, line: string) => Promise<void>;
}

interface PersistedLogRecord extends CoordinatorLogRecord {
  timestamp: string;
}

const DIAGNOSTICS_TAIL_BYTES = 256 * 1024;

export interface DiagnosticsQuery {
  limit?: number;
  projectId?: string;
  ownerId?: string;
  sessionId?: string;
  threadId?: string;
}

export interface DiagnosticsReaderOptions {
  path?: string;
  tailWindowBytes?: number;
}

export class DiagnosticsReadError extends Error {
  constructor() {
    super("Coordinator diagnostics could not be read");
    this.name = "DiagnosticsReadError";
  }
}

function toError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error("Coordinator logger write failed");
}

function getCoordinatorLogPath(): string {
  return join(getOwnerFlowDataDir(), "logs", "coordinator.jsonl");
}

function isDiagnosticsRecord(value: unknown): value is DiagnosticsRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const validOptional =
    [
      "route",
      "operationName",
      "agentId",
      "errorName",
      "errorMessage",
      "errorStack",
    ].every(
      (key) => record[key] === undefined || typeof record[key] === "string",
    ) &&
    (record.operation === undefined ||
      [
        "list",
        "read",
        "create",
        "update",
        "replace_line",
        "delete",
        "commit",
        "sync_owner_to_source",
      ].includes(String(record.operation))) &&
    (record.actorKind === undefined ||
      record.actorKind === "owner" ||
      record.actorKind === "worker") &&
    (record.actorId === undefined || typeof record.actorId === "string") &&
    (record.relativePath === undefined ||
      typeof record.relativePath === "string") &&
    (record.outcome === undefined ||
      [
        "succeeded",
        "blocked",
        "conflict",
        "rejected",
        "failed",
        "awaiting_approval",
      ].includes(String(record.outcome)));
  return (
    validOptional &&
    typeof record.timestamp === "string" &&
    (record.severity === "info" ||
      record.severity === "warn" ||
      record.severity === "error") &&
    (record.component === "server" ||
      record.component === "runtime" ||
      record.component === "app-server" ||
      record.component === "logger") &&
    typeof record.event === "string"
  );
}

function matchesDiagnosticsQuery(
  record: DiagnosticsRecord,
  query: DiagnosticsQuery,
): boolean {
  return (["projectId", "ownerId", "sessionId", "threadId"] as const).every(
    (key) => query[key] === undefined || record[key] === query[key],
  );
}

export async function readCoordinatorDiagnostics(
  query: DiagnosticsQuery = {},
  options: DiagnosticsReaderOptions = {},
): Promise<DiagnosticsResponse> {
  const path = options.path ?? getCoordinatorLogPath();
  const tailWindowBytes = options.tailWindowBytes ?? DIAGNOSTICS_TAIL_BYTES;
  const limit = Math.min(200, Math.max(1, query.limit ?? 100));
  let handle;
  try {
    handle = await open(path, "r");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT"
    ) {
      return {
        records: [],
        skippedRecordCount: 0,
        omittedRawTraceCount: 0,
        scannedByteCount: 0,
        tailWindowBytes,
      };
    }
    throw new DiagnosticsReadError();
  }

  try {
    const stats = await handle.stat();
    const scannedByteCount = Math.min(stats.size, tailWindowBytes);
    const start = Math.max(0, stats.size - scannedByteCount);
    const buffer = Buffer.alloc(scannedByteCount);
    if (scannedByteCount > 0) {
      await handle.read(buffer, 0, scannedByteCount, start);
    }
    let text = buffer.toString("utf8");
    if (start > 0) {
      const previous = Buffer.alloc(1);
      await handle.read(previous, 0, 1, start - 1);
      if (previous[0] !== 0x0a) {
        const firstNewline = text.indexOf("\n");
        text = firstNewline < 0 ? "" : text.slice(firstNewline + 1);
      }
    }
    if (text && !text.endsWith("\n")) {
      const lastNewline = text.lastIndexOf("\n");
      text = lastNewline < 0 ? "" : text.slice(0, lastNewline + 1);
    }

    const parsed: DiagnosticsRecord[] = [];
    let skippedRecordCount = 0;
    let omittedRawTraceCount = 0;
    for (const line of text.split("\n")) {
      if (!line) {
        continue;
      }
      let value: unknown;
      try {
        value = JSON.parse(line) as unknown;
      } catch {
        skippedRecordCount += 1;
        continue;
      }
      if (!isDiagnosticsRecord(value)) {
        skippedRecordCount += 1;
        continue;
      }
      if (value.event === "protocol.trace") {
        omittedRawTraceCount += 1;
        continue;
      }
      if (matchesDiagnosticsQuery(value, query)) {
        parsed.push(value);
      }
    }

    return {
      records: parsed.reverse().slice(0, limit),
      skippedRecordCount,
      omittedRawTraceCount,
      scannedByteCount,
      tailWindowBytes,
    };
  } catch (error) {
    if (error instanceof DiagnosticsReadError) {
      throw error;
    }
    throw new DiagnosticsReadError();
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export class CoordinatorLogger {
  private readonly now: () => Date;
  private readonly onWriteError?: (error: Error) => void;
  private readonly path: string;
  private readonly writeLine: (path: string, line: string) => Promise<void>;
  private writeChain = Promise.resolve();
  private failed = false;

  constructor(options: CoordinatorLoggerOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.onWriteError = options.onWriteError;
    this.path = options.path ?? getCoordinatorLogPath();
    this.writeLine =
      options.writeLine ??
      (async (path, line) => {
        await mkdir(dirname(path), { recursive: true });
        await appendFile(path, line, "utf8");
      });
  }

  getPath(): string {
    return this.path;
  }

  async flush(): Promise<void> {
    while (true) {
      const pending = this.writeChain;
      await pending;
      if (pending === this.writeChain) {
        return;
      }
    }
  }

  log(record: CoordinatorLogRecord): Promise<void> {
    const persisted: PersistedLogRecord = {
      timestamp: this.now().toISOString(),
      ...record,
    };
    const line = JSON.stringify(persisted) + "\n";
    const path = this.path;

    const write = this.writeChain.then(async () => this.writeLine(path, line));
    this.writeChain = write.catch((error) => {
      const loggerError = toError(error);
      if (!this.failed) {
        this.failed = true;
        this.onWriteError?.(loggerError);
      }
    });
    return write;
  }
}
