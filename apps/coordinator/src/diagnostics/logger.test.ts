import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CoordinatorLogger, readCoordinatorDiagnostics } from "./logger";

describe("coordinator logger", () => {
  const tempPaths: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempPaths
        .splice(0)
        .map((path) => rm(path, { recursive: true, force: true })),
    );
  });

  test("writes valid ordered JSONL under concurrent log calls", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "ownerflow-logger-"));
    tempPaths.push(tempDir);
    const path = join(tempDir, "coordinator.jsonl");
    const logger = new CoordinatorLogger({
      now: (() => {
        let index = 0;
        return () => new Date(Date.UTC(2026, 7, 18, 0, 0, index++));
      })(),
      path,
    });

    await Promise.all([
      logger.log({
        severity: "info",
        component: "runtime",
        event: "first",
      }),
      logger.log({
        severity: "warn",
        component: "server",
        event: "second",
      }),
      logger.log({
        severity: "error",
        component: "app-server",
        event: "third",
      }),
    ]);

    const lines = (await readFile(path, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines.map((line) => JSON.parse(line).event)).toEqual([
      "first",
      "second",
      "third",
    ]);
  });

  test("flush waits for queued writes", async () => {
    let releaseWrite!: () => void;
    let markWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const logger = new CoordinatorLogger({
      writeLine: async () => {
        markWriteStarted();
        await writeGate;
      },
    });

    const write = logger.log({
      severity: "info",
      component: "runtime",
      event: "flush.wait",
    });
    await writeStarted;

    let flushed = false;
    const flush = logger.flush().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);

    releaseWrite();
    await expect(write).resolves.toBeUndefined();
    await expect(flush).resolves.toBeUndefined();
    expect(flushed).toBe(true);
  });

  test("reports a deterministic write failure after attempting the write", async () => {
    const onWriteError = vi.fn();
    const logger = new CoordinatorLogger({
      onWriteError,
      writeLine: async () => {
        throw new Error("disk full");
      },
    });

    await expect(
      logger.log({
        severity: "error",
        component: "logger",
        event: "write.failure",
      }),
    ).rejects.toThrow("disk full");
    expect(onWriteError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "disk full",
      }),
    );
  });

  test("reads a bounded newest-first tail and omits raw traces", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "ownerflow-diagnostics-"));
    tempPaths.push(tempDir);
    const path = join(tempDir, "coordinator.jsonl");
    await writeFile(
      path,
      [
        JSON.stringify({
          timestamp: "2026-08-18T00:00:00.000Z",
          severity: "info",
          component: "runtime",
          event: "old",
          ownerId: "owner-1",
        }),
        JSON.stringify({
          timestamp: "2026-08-18T00:00:01.000Z",
          severity: "warn",
          component: "runtime",
          event: "protocol.trace",
          ownerId: "owner-1",
        }),
        "not-json",
        JSON.stringify({
          timestamp: "2026-08-18T00:00:02.000Z",
          severity: "error",
          component: "server",
          event: "new",
          ownerId: "owner-1",
        }),
      ].join("\n") + "\n",
    );
    const result = await readCoordinatorDiagnostics(
      { limit: 1, ownerId: "owner-1" },
      { path, tailWindowBytes: 4096 },
    );
    expect(result.records.map((record) => record.event)).toEqual(["new"]);
    expect(result.skippedRecordCount).toBe(1);
    expect(result.omittedRawTraceCount).toBe(1);
  });

  test("retains explicit Project Memory commit diagnostics", async () => {
    const tempDir = await mkdtemp(
      join(tmpdir(), "ownerflow-memory-commit-log-"),
    );
    tempPaths.push(tempDir);
    const path = join(tempDir, "coordinator.jsonl");
    await writeFile(
      path,
      JSON.stringify({
        timestamp: "2026-08-18T00:00:00.000Z",
        severity: "info",
        component: "runtime",
        event: "mcp.memory.operation",
        operation: "commit",
        actorKind: "owner",
        actorId: "owner-1",
        outcome: "succeeded",
      }) + "\n",
    );

    const result = await readCoordinatorDiagnostics(
      {},
      { path, tailWindowBytes: 4096 },
    );

    expect(result.records).toMatchObject([
      { operation: "commit", actorKind: "owner", outcome: "succeeded" },
    ]);
    expect(result.skippedRecordCount).toBe(0);
  });

  test("treats a missing diagnostics file as an empty result", async () => {
    const result = await readCoordinatorDiagnostics(
      {},
      { path: join(tmpdir(), "ownerflow-diagnostics-missing", "log.jsonl") },
    );
    expect(result.records).toEqual([]);
    expect(result.scannedByteCount).toBe(0);
  });

  test("reports filesystem read failures", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "ownerflow-diagnostics-dir-"));
    tempPaths.push(tempDir);
    await expect(
      readCoordinatorDiagnostics({}, { path: tempDir }),
    ).rejects.toThrow("Coordinator diagnostics could not be read");
  });

  test("discards a partial first line when the tail starts mid-record", async () => {
    const tempDir = await mkdtemp(
      join(tmpdir(), "ownerflow-diagnostics-tail-"),
    );
    tempPaths.push(tempDir);
    const path = join(tempDir, "coordinator.jsonl");
    await writeFile(
      path,
      [
        JSON.stringify({
          timestamp: "2026-08-18T00:00:00.000Z",
          severity: "info",
          component: "runtime",
          event: "old",
          message: "x".repeat(200),
        }),
        JSON.stringify({
          timestamp: "2026-08-18T00:00:01.000Z",
          severity: "info",
          component: "runtime",
          event: "new",
        }),
      ].join("\n") + "\n",
    );
    const result = await readCoordinatorDiagnostics(
      {},
      { path, tailWindowBytes: 180 },
    );
    expect(result.records.map((record) => record.event)).toEqual(["new"]);
    expect(result.skippedRecordCount).toBe(0);
  });

  test("applies all identity filters together", async () => {
    const tempDir = await mkdtemp(
      join(tmpdir(), "ownerflow-diagnostics-filter-"),
    );
    tempPaths.push(tempDir);
    const path = join(tempDir, "coordinator.jsonl");
    const base = {
      timestamp: "2026-08-18T00:00:00.000Z",
      severity: "info" as const,
      component: "runtime" as const,
      projectId: "project-a",
      ownerId: "owner-a",
      sessionId: "session-a",
      threadId: "thread-a",
    };
    await writeFile(
      path,
      [
        JSON.stringify({ ...base, event: "match" }),
        JSON.stringify({
          ...base,
          event: "wrong-thread",
          threadId: "thread-b",
        }),
      ].join("\n") + "\n",
    );
    const result = await readCoordinatorDiagnostics(
      {
        projectId: "project-a",
        ownerId: "owner-a",
        sessionId: "session-a",
        threadId: "thread-a",
      },
      { path },
    );
    expect(result.records.map((record) => record.event)).toEqual(["match"]);
  });
});
