import { randomUUID } from "node:crypto";
import { link, lstat, rename, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  NativeDocumentToolError,
  runNativeDocumentPipeline,
  runNativeDocumentTool,
} from "../document/native";
import {
  type DocumentExecutionInput,
  type DocumentOperationResult,
} from "../document/types";
import {
  ensureProjectResourceDirectory,
  listProjectResources,
  ProjectResourceError,
  readLocalTextResource,
  resolveProjectResourcePath,
} from "../project/resources";
import {
  deleteTextLines,
  replaceTextMarkerRange,
  replaceTextLine,
  sliceTextLines,
  textLineRanges,
} from "../support/textLines";
import { TemporaryDocumentStore } from "./temporaryDocuments";

export const OWNER_FILE_OPERATIONS = [
  "owner_file_read",
  "owner_file_write",
  "owner_file_search",
  "owner_file_replace_line",
] as const;

export type OwnerFileOperation = (typeof OWNER_FILE_OPERATIONS)[number];

export interface OwnerFileExecutionRequest {
  operation: OwnerFileOperation;
  projectId: string;
  ownerId: string;
  body: Record<string, unknown>;
}

export interface OwnerFileMatch {
  path: string;
  lineNumber: number;
  snippet: string;
}

export interface OwnerFileOperationResult {
  status: "succeeded" | "conflict" | "failed";
  operation: OwnerFileOperation;
  path?: string;
  message?: string;
  content?: string;
  startLine?: number;
  lineCount?: number;
  totalLines?: number;
  totalBytes?: number;
  nextStartLine?: number;
  truncated?: boolean;
  lineNumber?: number;
  currentLine?: string;
  matches?: OwnerFileMatch[];
}

const OWNER_URI_PREFIX = "owner://";
const RESERVED_OWNER_FILE = "todo.json";

function normalizedOwnerPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith(OWNER_URI_PREFIX)) {
    throw new Error("Owner file path must use the owner:// prefix");
  }
  const relativePath = value.slice(OWNER_URI_PREFIX.length);
  if (!relativePath) {
    throw new Error("Owner file path must name a file");
  }
  if (relativePath === RESERVED_OWNER_FILE) {
    throw new Error("owner://todo.json is reserved for Owner To-do data");
  }
  return relativePath;
}

function ownerUri(relativePath: string): string {
  return OWNER_URI_PREFIX + relativePath;
}

function isMissingPath(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

async function assertOwnerDirectoryComponents(
  rootPath: string,
  allowMissing: boolean,
): Promise<void> {
  const absoluteRoot = resolve(rootPath);
  if (rootPath !== absoluteRoot) {
    throw new Error("Owner document root does not match its absolute path");
  }

  const components: string[] = [];
  for (let component = absoluteRoot; ; component = dirname(component)) {
    components.push(component);
    const parent = dirname(component);
    if (parent === component) {
      break;
    }
  }

  for (const component of components.reverse()) {
    let stats;
    try {
      stats = await lstat(component);
    } catch (error) {
      if (allowMissing && isMissingPath(error)) {
        return;
      }
      throw error;
    }
    if (stats.isSymbolicLink()) {
      throw new Error("Owner document path symlinks are not allowed");
    }
    if (!stats.isDirectory()) {
      throw new Error("Owner document path is not a directory");
    }
  }
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function failure(
  operation: OwnerFileOperation,
  error: unknown,
  path?: string,
  lineNumber?: number,
): OwnerFileOperationResult {
  return {
    status: "failed",
    operation,
    ...(path ? { path } : {}),
    ...(lineNumber !== undefined ? { lineNumber } : {}),
    message:
      error instanceof Error ? error.message : "Owner file operation failed",
  };
}

export class OwnerFileStore {
  private readonly writeTails = new Map<string, Promise<void>>();

  constructor(
    private readonly documents: TemporaryDocumentStore = new TemporaryDocumentStore(),
  ) {}

  execute(input: OwnerFileExecutionRequest): Promise<OwnerFileOperationResult> {
    switch (input.operation) {
      case "owner_file_read":
        return this.read(input);
      case "owner_file_search":
        return this.search(input);
      case "owner_file_write":
      case "owner_file_replace_line":
        return this.withOwnerWriteLock(input, () =>
          input.operation === "owner_file_write"
            ? this.write(input)
            : this.replaceLine(input),
        );
    }
  }

  async executeDocument(
    input: DocumentExecutionInput,
  ): Promise<DocumentOperationResult> {
    const mode = input.body.mode;
    if (
      mode !== "read" &&
      mode !== "modify" &&
      mode !== "delete" &&
      mode !== "search" &&
      mode !== "grep" &&
      mode !== "sed" &&
      mode !== "pipeline"
    ) {
      return this.documentFailure(mode, undefined, "Unknown document mode");
    }
    if (mode === "search") {
      const result = await this.search({
        operation: "owner_file_search",
        projectId: input.projectId,
        ownerId: input.ownerId,
        body: input.body,
      });
      return {
        ...result,
        operation: "document",
        mode,
        matches: result.matches,
      };
    }

    let path: string | undefined;
    try {
      const relativePath = normalizedOwnerPath(input.body.path);
      path = ownerUri(relativePath);
      if (mode === "read") {
        const result = await this.read({
          operation: "owner_file_read",
          projectId: input.projectId,
          ownerId: input.ownerId,
          body: input.body,
        });
        return { ...result, operation: "document", mode };
      }
      if (mode === "modify") {
        return await this.withOwnerWriteLock(input, async () => {
          const root = await this.prepareOwnerDirectory(input);
          const resolved = await resolveProjectResourcePath(
            root,
            relativePath,
            false,
            "file",
          );
          const current = await this.readTextFile(
            root,
            resolved.absolutePath,
            resolved.fileStat!.size,
          );
          const updated = replaceTextMarkerRange(
            current,
            input.body.startLine as number,
            input.body.confirmPrefix as string,
            input.body.endLine as number,
            input.body.endSuffix as string,
            input.body.content as string,
          );
          await this.writeAtomically(resolved.absolutePath, updated);
          return { status: "succeeded", operation: "document", mode, path };
        });
      }
      if (mode === "delete") {
        if (typeof input.body.confirmPrefix === "string") {
          if (Array.from(input.body.confirmPrefix).length < 10) {
            throw new Error(
              "confirmPrefix must contain at least 10 characters",
            );
          }
          if (input.stage === "rejected") {
            return {
              status: "rejected",
              operation: "document",
              mode,
              path,
              message: "Document deletion was declined or cancelled",
            };
          }
          const deleting = input.stage !== "prepare";
          return await this.withOwnerWriteLock(input, async () => {
            const root = await this.prepareOwnerDirectory(input);
            const resolved = await resolveProjectResourcePath(
              root,
              relativePath,
              false,
              "file",
            );
            const current = await this.readTextFile(
              root,
              resolved.absolutePath,
              resolved.fileStat!.size,
            );
            if (!current.startsWith(input.body.confirmPrefix as string)) {
              throw new Error(
                "confirmPrefix does not match the document beginning",
              );
            }
            if (!deleting) {
              return {
                status: "awaiting_approval",
                operation: "document",
                mode,
                path,
                message: "Approve deleting " + path,
              };
            }
            await unlink(resolved.absolutePath);
            return { status: "succeeded", operation: "document", mode, path };
          });
        }
        return await this.withOwnerWriteLock(input, async () => {
          const root = await this.prepareOwnerDirectory(input);
          const resolved = await resolveProjectResourcePath(
            root,
            relativePath,
            false,
            "file",
          );
          const current = await this.readTextFile(
            root,
            resolved.absolutePath,
            resolved.fileStat!.size,
          );
          const deleted = deleteTextLines(
            current,
            input.body.startLine as number,
            input.body.lineCount as number,
          );
          await this.writeAtomically(resolved.absolutePath, deleted.text);
          return {
            status: "succeeded",
            operation: "document",
            mode,
            path,
            startLine: deleted.startLine,
            deletedLineCount: deleted.lineCount,
          };
        });
      }

      const root = await this.prepareOwnerDirectory(input);
      const resolved = await resolveProjectResourcePath(
        root,
        relativePath,
        false,
        "file",
      );
      const execute = () =>
        mode === "pipeline"
          ? runNativeDocumentPipeline(
              resolved.absolutePath,
              input.body.stages as Array<{
                tool: "sed" | "grep";
                script?: string;
                pattern?: string;
              }>,
            )
          : runNativeDocumentTool({
              mode,
              path: resolved.absolutePath,
              ...(typeof input.body.pattern === "string"
                ? { pattern: input.body.pattern }
                : {}),
              ...(typeof input.body.script === "string"
                ? { script: input.body.script }
                : {}),
              ...(typeof input.body.inPlace === "boolean"
                ? { inPlace: input.body.inPlace }
                : {}),
            });
      const result =
        mode === "sed" && input.body.inPlace === true
          ? await this.withOwnerWriteLock(input, execute)
          : await execute();
      return {
        status: "succeeded",
        operation: "document",
        mode,
        path,
        output: result.output,
      };
    } catch (error) {
      return this.documentFailure(
        mode,
        path,
        error instanceof Error ? error.message : "Document operation failed",
        error instanceof NativeDocumentToolError ? error : undefined,
      );
    }
  }

  async createDocument(
    input: DocumentExecutionInput,
  ): Promise<DocumentOperationResult> {
    let path: string | undefined;
    try {
      const relativePath = normalizedOwnerPath(input.body.path);
      path = ownerUri(relativePath);
      if (typeof input.body.content !== "string") {
        throw new Error("content must be a string");
      }
      return await this.withOwnerWriteLock(input, async () => {
        const root = await this.prepareParentDirectory(input, relativePath);
        const target = await resolveProjectResourcePath(
          root,
          relativePath,
          false,
          "file",
          true,
        );
        if (target.fileStat) {
          return {
            status: "conflict",
            operation: "document_create",
            path,
            message: "Document already exists",
          };
        }
        const temporaryPath = join(
          dirname(target.absolutePath),
          "." +
            basename(target.absolutePath) +
            ".ownerflow-" +
            randomUUID() +
            ".tmp",
        );
        try {
          await writeFile(temporaryPath, input.body.content as string, {
            encoding: "utf8",
            flag: "wx",
            mode: 0o600,
          });
          try {
            await link(temporaryPath, target.absolutePath);
          } catch (error) {
            if (
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              error.code === "EEXIST"
            ) {
              return {
                status: "conflict",
                operation: "document_create",
                path,
                message: "Document already exists",
              };
            }
            throw error;
          }
        } finally {
          await rm(temporaryPath, { force: true });
        }
        return { status: "succeeded", operation: "document_create", path };
      });
    } catch (error) {
      return {
        status: "failed",
        operation: "document_create",
        ...(path ? { path } : {}),
        message:
          error instanceof Error ? error.message : "Document create failed",
      };
    }
  }

  private documentFailure(
    mode: unknown,
    path: string | undefined,
    message: string,
    toolError?: NativeDocumentToolError,
  ): DocumentOperationResult {
    return {
      status: "failed",
      operation: "document",
      ...(typeof mode === "string"
        ? { mode: mode as DocumentOperationResult["mode"] }
        : {}),
      ...(path ? { path } : {}),
      message,
      ...(toolError?.stderr ? { stderr: toolError.stderr } : {}),
      ...(toolError?.exitCode !== undefined
        ? { exitCode: toolError.exitCode }
        : {}),
      ...(toolError?.stageIndex !== undefined
        ? { stageIndex: toolError.stageIndex }
        : {}),
    };
  }

  private async read(
    input: OwnerFileExecutionRequest,
  ): Promise<OwnerFileOperationResult> {
    let path: string | undefined;
    try {
      const relativePath = normalizedOwnerPath(input.body.path);
      path = ownerUri(relativePath);
      const range = this.readRange(input.body);
      const root = await this.prepareOwnerDirectory(input);
      const resolved = await resolveProjectResourcePath(
        root,
        relativePath,
        false,
        "file",
      );
      const content = await this.readTextFile(
        root,
        resolved.absolutePath,
        resolved.fileStat!.size,
      );
      const sliced = sliceTextLines(
        content,
        range.full ? 1 : range.startLine,
        range.full ? Number.POSITIVE_INFINITY : range.lineCount,
      );
      return {
        status: "succeeded",
        operation: input.operation,
        path,
        content: sliced.text,
        startLine: sliced.startLine,
        lineCount: sliced.lineCount,
        totalLines: sliced.totalLines,
        totalBytes: Buffer.byteLength(content, "utf8"),
        ...(sliced.nextStartLine !== undefined
          ? { nextStartLine: sliced.nextStartLine }
          : {}),
        truncated: sliced.truncated,
      };
    } catch (error) {
      return failure(input.operation, error, path);
    }
  }

  private async write(
    input: OwnerFileExecutionRequest,
  ): Promise<OwnerFileOperationResult> {
    let path: string | undefined;
    try {
      const relativePath = normalizedOwnerPath(input.body.path);
      path = ownerUri(relativePath);
      if (typeof input.body.content !== "string") {
        throw new Error("content must be a string");
      }
      const root = await this.prepareParentDirectory(input, relativePath);
      const target = await resolveProjectResourcePath(
        root,
        relativePath,
        false,
        "file",
        true,
      );
      await this.writeAtomically(target.absolutePath, input.body.content);
      return { status: "succeeded", operation: input.operation, path };
    } catch (error) {
      return failure(input.operation, error, path);
    }
  }

  private async replaceLine(
    input: OwnerFileExecutionRequest,
  ): Promise<OwnerFileOperationResult> {
    let path: string | undefined;
    let lineNumber: number | undefined;
    try {
      const relativePath = normalizedOwnerPath(input.body.path);
      path = ownerUri(relativePath);
      lineNumber = input.body.lineNumber as number;
      if (!positiveInteger(input.body.lineNumber)) {
        throw new Error("lineNumber must be a positive integer");
      }
      if (typeof input.body.expectedLine !== "string") {
        throw new Error("expectedLine must be a string");
      }
      if (typeof input.body.replacementLine !== "string") {
        throw new Error("replacementLine must be a string");
      }
      if (
        input.body.replacementLine.includes("\n") ||
        input.body.replacementLine.includes("\r")
      ) {
        throw new Error("replacementLine must be a single line");
      }
      const root = await this.prepareOwnerDirectory(input);
      const resolved = await resolveProjectResourcePath(
        root,
        relativePath,
        false,
        "file",
      );
      const content = await this.readTextFile(
        root,
        resolved.absolutePath,
        resolved.fileStat!.size,
      );
      const replacement = replaceTextLine(
        content,
        lineNumber,
        input.body.expectedLine,
        input.body.replacementLine,
      );
      if (!replacement) {
        throw new Error("lineNumber is beyond the Owner file");
      }
      if (replacement.updatedText === undefined) {
        return {
          status: "conflict",
          operation: input.operation,
          path,
          lineNumber,
          currentLine: replacement.currentLine,
          message: "Owner file line changed; reread it before replacing",
        };
      }
      await this.writeAtomically(
        resolved.absolutePath,
        replacement.updatedText,
      );
      return {
        status: "succeeded",
        operation: input.operation,
        path,
        lineNumber,
      };
    } catch (error) {
      return failure(input.operation, error, path, lineNumber);
    }
  }

  private async search(
    input: OwnerFileExecutionRequest,
  ): Promise<OwnerFileOperationResult> {
    try {
      if (typeof input.body.keyword !== "string") {
        throw new Error("keyword must be a string");
      }
      const root = await this.prepareOwnerDirectory(input);
      const matches: OwnerFileMatch[] = [];
      const visit = async (directoryPath: string): Promise<void> => {
        const listing = await listProjectResources(root, directoryPath);
        for (const entry of listing.entries) {
          if (entry.kind === "directory") {
            await visit(entry.path);
            continue;
          }
          if (entry.path === RESERVED_OWNER_FILE) {
            continue;
          }
          const resolved = await resolveProjectResourcePath(
            root,
            entry.path,
            false,
            "file",
          );
          let content: string;
          try {
            content = await this.readTextFile(
              root,
              resolved.absolutePath,
              resolved.fileStat!.size,
            );
          } catch (error) {
            if (
              error instanceof ProjectResourceError &&
              error.code === "unsupported"
            ) {
              continue;
            }
            throw error;
          }
          for (const [index, line] of textLineRanges(content).entries()) {
            const snippet = content.slice(line.start, line.contentEnd);
            if (snippet.includes(input.body.keyword as string)) {
              matches.push({
                path: ownerUri(entry.path),
                lineNumber: index + 1,
                snippet,
              });
            }
          }
        }
      };
      await visit("");
      matches.sort(
        (left, right) =>
          left.path.localeCompare(right.path) ||
          left.lineNumber - right.lineNumber,
      );
      return {
        status: "succeeded",
        operation: input.operation,
        matches,
      };
    } catch (error) {
      return failure(input.operation, error);
    }
  }

  private readRange(body: Record<string, unknown>): {
    full: boolean;
    startLine: number;
    lineCount: number;
  } {
    const startLine = body.startLine;
    const lineCount = body.lineCount;
    const full = body.full;
    if (full !== undefined && typeof full !== "boolean") {
      throw new Error("full must be a boolean");
    }
    if (full === true && (startLine !== undefined || lineCount !== undefined)) {
      throw new Error("full cannot be combined with startLine or lineCount");
    }
    if (startLine === undefined && lineCount === undefined) {
      return { full: full === true, startLine: 1, lineCount: 100 };
    }
    if (!positiveInteger(startLine) || !positiveInteger(lineCount)) {
      throw new Error(
        "startLine and lineCount must be provided as positive integers",
      );
    }
    if (lineCount > 100) {
      throw new Error("lineCount must be at most 100");
    }
    return { full: false, startLine, lineCount };
  }

  private async prepareOwnerDirectory(
    input: Pick<OwnerFileExecutionRequest, "projectId" | "ownerId">,
  ): Promise<string> {
    const expectedRoot = this.documents.ownerDirectory(
      input.projectId,
      input.ownerId,
    );
    await assertOwnerDirectoryComponents(expectedRoot, true);

    const root = await this.documents.prepareOwnerDirectory(
      input.projectId,
      input.ownerId,
    );
    if (root !== expectedRoot || resolve(root) !== expectedRoot) {
      throw new Error("Owner document root does not match its Owner identity");
    }
    await assertOwnerDirectoryComponents(root, false);
    return root;
  }

  private async prepareParentDirectory(
    input: Pick<OwnerFileExecutionRequest, "projectId" | "ownerId">,
    relativePath: string,
  ): Promise<string> {
    const root = await this.prepareOwnerDirectory(input);
    const parentPath = dirname(relativePath);
    if (parentPath === ".") {
      return root;
    }
    await ensureProjectResourceDirectory(root, parentPath);
    return root;
  }

  private async readTextFile(
    root: string,
    absolutePath: string,
    sizeBytes: number,
  ): Promise<string> {
    const result = await readLocalTextResource(
      { path: absolutePath, confirmedSizeBytes: sizeBytes },
      [root],
    );
    if (result.kind !== "content") {
      throw new Error("Owner file read requires confirmation");
    }
    return result.bytes.toString("utf8");
  }

  private async writeAtomically(
    targetPath: string,
    content: string,
  ): Promise<void> {
    const parentPath = dirname(targetPath);
    const temporaryPath = join(
      parentPath,
      "." + basename(targetPath) + ".ownerflow-" + randomUUID() + ".tmp",
    );
    try {
      await writeFile(temporaryPath, content, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporaryPath, targetPath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }

  private async withOwnerWriteLock<T>(
    input: Pick<OwnerFileExecutionRequest, "projectId" | "ownerId">,
    operation: () => Promise<T>,
  ): Promise<T> {
    const key = JSON.stringify([input.projectId, input.ownerId]);
    const previous = this.writeTails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.writeTails.set(key, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.writeTails.get(key) === current) {
        this.writeTails.delete(key);
      }
    }
  }
}
