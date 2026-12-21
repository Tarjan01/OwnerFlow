import { randomUUID } from "node:crypto";
import {
  lstat,
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import {
  MEMORY_READ_MAX_LINES,
  type MemoryDocument,
  type MemoryNode,
  type ProjectMemoryDocumentResponse,
} from "@ownerflow/shared";
import {
  NativeDocumentToolError,
  runNativeDocumentPipeline,
  runNativeDocumentTool,
  type NativePipelineStage,
} from "../document/native";
import {
  deleteTextLines,
  replaceTextLine,
  replaceTextMarkerRange,
  sliceTextLines,
} from "../support/textLines";

const FLOW_MEMORY_DIRECTORY = "FlowMemory";

export function projectMemoryDocumentPath(path: string): string {
  return path.startsWith("memory://")
    ? FLOW_MEMORY_DIRECTORY + "/" + path.slice("memory://".length)
    : path;
}
const ROOT_AGENTS_FILE = "AGENTS.md";
const UNAVAILABLE_MESSAGE = "Document is unavailable";

export type MemoryOperation =
  "list" | "read" | "create" | "update" | "replace_line" | "delete" | "commit";

type MemoryOperationStatus =
  "succeeded" | "conflict" | "rejected" | "failed" | "awaiting_approval";

interface MemoryListEntry {
  path: string;
  title: string;
  available: boolean;
}

export interface MemoryOperationResult {
  status: MemoryOperationStatus;
  operation: MemoryOperation;
  path?: string;
  message?: string;
  commitHash?: string;
  markdown?: string;
  startLine?: number;
  lineCount?: number;
  totalLines?: number;
  totalBytes?: number;
  nextStartLine?: number;
  truncated?: boolean;
  currentMarkdown?: string;
  lineNumber?: number;
  currentLine?: string;
  deletedLineCount?: number;
  output?: string;
  stderr?: string;
  exitCode?: number;
  stageIndex?: number;
  documents?: Array<MemoryListEntry>;
}

export interface MemoryReadOptions {
  startLine?: unknown;
  lineCount?: unknown;
  full?: unknown;
}

export interface MemoryDocumentSource {
  id: string;
  relativePath: string;
  absolutePath: string;
  title: string;
  available: boolean;
}

export interface ProjectMemoryDiscovery {
  nodes: MemoryNode[];
  documents: Map<string, MemoryDocumentSource>;
}

export class MemoryDocumentUnavailableError extends Error {
  constructor() {
    super(UNAVAILABLE_MESSAGE);
    this.name = "MemoryDocumentUnavailableError";
  }
}

function documentId(relativePath: string): string {
  return (
    "memory-document-" + Buffer.from(relativePath, "utf8").toString("base64url")
  );
}

function folderId(relativePath: string): string {
  return (
    "memory-folder-" + Buffer.from(relativePath, "utf8").toString("base64url")
  );
}

function isMarkdownFile(name: string): boolean {
  const extension = extname(name).toLowerCase();
  return extension === ".md" || extension === ".markdown";
}

function isPathInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (path !== ".." && !path.startsWith(".." + sep));
}

function normalizeRelativePath(path: string): string {
  return path.split(sep).join("/");
}

function titleFromMarkdown(relativePath: string, markdown: string): string {
  const heading = markdown
    .split(/\r?\n/)
    .map((line) => line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)?.[1]?.trim())
    .find((value): value is string => Boolean(value));

  return heading || basename(relativePath, extname(relativePath));
}

function documentNode(
  source: MemoryDocumentSource,
  origin: MemoryDocument["origin"],
  available: boolean,
): MemoryDocument {
  return {
    id: source.id,
    type: "document",
    name: basename(source.relativePath),
    title: source.title,
    path: source.relativePath,
    loadState: available ? "unloaded" : "unavailable",
    ...(available ? {} : { error: UNAVAILABLE_MESSAGE }),
    origin,
  };
}

async function safeRealpath(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

async function inspectDocument(
  canonicalRoot: string,
  relativePath: string,
  absolutePath: string,
  documents: Map<string, MemoryDocumentSource>,
): Promise<MemoryDocument | undefined> {
  let fileStat;
  try {
    fileStat = await lstat(absolutePath);
  } catch {
    return undefined;
  }

  if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
    return undefined;
  }

  const canonicalFile = await safeRealpath(absolutePath);
  if (!canonicalFile || !isPathInside(canonicalRoot, canonicalFile)) {
    return undefined;
  }

  const normalizedPath = normalizeRelativePath(relativePath);
  const source: MemoryDocumentSource = {
    id: documentId(normalizedPath),
    relativePath: normalizedPath,
    absolutePath: canonicalFile,
    title: basename(normalizedPath, extname(normalizedPath)),
    available: false,
  };

  try {
    const markdown = await readFile(canonicalFile, "utf8");
    source.title = titleFromMarkdown(normalizedPath, markdown);
    source.available = true;
  } catch {
    source.available = false;
  }

  documents.set(source.id, source);
  return documentNode(source, "live", source.available);
}

async function scanFlowMemoryDirectory(
  canonicalRoot: string,
  directoryPath: string,
  directoryRelativePath: string,
  documents: Map<string, MemoryDocumentSource>,
): Promise<MemoryNode[]> {
  let entries;
  try {
    entries = await readdir(directoryPath, { withFileTypes: true });
  } catch {
    return [];
  }

  entries.sort((left, right) => left.name.localeCompare(right.name));
  const nodes: MemoryNode[] = [];

  for (const entry of entries) {
    const entryPath = join(directoryPath, entry.name);
    const entryRelativePath = normalizeRelativePath(
      join(directoryRelativePath, entry.name),
    );

    if (entry.isSymbolicLink()) {
      continue;
    }

    if (entry.isDirectory()) {
      const canonicalDirectory = await safeRealpath(entryPath);
      if (
        !canonicalDirectory ||
        !isPathInside(canonicalRoot, canonicalDirectory)
      ) {
        continue;
      }

      nodes.push({
        id: folderId(entryRelativePath),
        type: "folder",
        name: entry.name,
        children: await scanFlowMemoryDirectory(
          canonicalRoot,
          canonicalDirectory,
          entryRelativePath,
          documents,
        ),
      });
      continue;
    }

    if (!entry.isFile() || !isMarkdownFile(entry.name)) {
      continue;
    }

    const document = await inspectDocument(
      canonicalRoot,
      entryRelativePath,
      entryPath,
      documents,
    );
    if (document) {
      nodes.push(document);
    }
  }

  return nodes;
}

async function inspectFlowMemoryRoot(
  canonicalRoot: string,
  documents: Map<string, MemoryDocumentSource>,
): Promise<MemoryNode | undefined> {
  const flowMemoryPath = join(canonicalRoot, FLOW_MEMORY_DIRECTORY);
  let directoryStat;
  try {
    directoryStat = await lstat(flowMemoryPath);
  } catch {
    return undefined;
  }

  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    return undefined;
  }

  const canonicalDirectory = await safeRealpath(flowMemoryPath);
  if (!canonicalDirectory || !isPathInside(canonicalRoot, canonicalDirectory)) {
    return undefined;
  }

  return {
    id: folderId(FLOW_MEMORY_DIRECTORY),
    type: "folder",
    name: FLOW_MEMORY_DIRECTORY,
    defaultOpen: true,
    children: await scanFlowMemoryDirectory(
      canonicalRoot,
      canonicalDirectory,
      FLOW_MEMORY_DIRECTORY,
      documents,
    ),
  };
}

export async function discoverProjectMemory(
  repoRoot: string,
): Promise<ProjectMemoryDiscovery> {
  const canonicalRoot = await safeRealpath(resolve(repoRoot));
  if (!canonicalRoot) {
    return { nodes: [], documents: new Map() };
  }

  const documents = new Map<string, MemoryDocumentSource>();
  const nodes: MemoryNode[] = [];
  const agentsDocument = await inspectDocument(
    canonicalRoot,
    ROOT_AGENTS_FILE,
    join(canonicalRoot, ROOT_AGENTS_FILE),
    documents,
  );
  if (agentsDocument) {
    nodes.push(agentsDocument);
  }

  const flowMemory = await inspectFlowMemoryRoot(canonicalRoot, documents);
  if (flowMemory) {
    nodes.push(flowMemory);
  }

  return { nodes, documents };
}

function isAllowedRelativePath(relativePath: string): boolean {
  return (
    relativePath === ROOT_AGENTS_FILE ||
    relativePath.startsWith(FLOW_MEMORY_DIRECTORY + "/")
  );
}

interface ResolvedMemoryPath {
  canonicalRoot: string;
  relativePath: string;
  absolutePath: string;
  exists: boolean;
}

type MemoryPathMode = "read" | "write";

function invalidPathMessage(relativePath: string): string {
  return (
    "Invalid Project Memory path: " +
    (relativePath || "path must be a repository-relative Markdown path")
  );
}

function normalizeMemoryToolPath(value: unknown, mode: MemoryPathMode): string {
  if (typeof value !== "string" || !value || value !== value.trim()) {
    throw new Error(invalidPathMessage(typeof value === "string" ? value : ""));
  }

  if (
    value.includes("\0") ||
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[A-Za-z]:(?:[\\/]|$)/.test(value)
  ) {
    throw new Error(invalidPathMessage(value));
  }

  const parts = value.split("/");
  if (
    parts.some(
      (part) => !part || part === "." || part === ".." || part === ".git",
    ) ||
    !isMarkdownFile(value) ||
    !isAllowedRelativePath(value) ||
    (mode === "write" && value === ROOT_AGENTS_FILE)
  ) {
    throw new Error(invalidPathMessage(value));
  }

  return parts.join("/");
}

async function assertCanonicalParent(
  canonicalRoot: string,
  parentPath: string,
): Promise<void> {
  let cursor = parentPath;
  if (!isPathInside(canonicalRoot, cursor)) {
    throw new Error(invalidPathMessage(relative(canonicalRoot, parentPath)));
  }

  while (true) {
    let stat;
    try {
      stat = await lstat(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      const next = dirname(cursor);
      if (next === cursor) {
        throw new Error("Project Memory parent is unavailable");
      }
      cursor = next;
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error("Project Memory parent is not a real directory");
    }
    const canonicalParent = await safeRealpath(cursor);
    if (!canonicalParent || !isPathInside(canonicalRoot, canonicalParent)) {
      throw new Error("Project Memory path escapes the source repository");
    }
    return;
  }
}

async function resolveMemoryToolPath(
  repoRoot: string,
  value: unknown,
  mode: MemoryPathMode,
): Promise<ResolvedMemoryPath> {
  const relativePath = normalizeMemoryToolPath(value, mode);
  const canonicalRoot = await safeRealpath(resolve(repoRoot));
  if (!canonicalRoot) {
    throw new Error("Source repository is unavailable");
  }

  const absolutePath = resolve(canonicalRoot, ...relativePath.split("/"));
  if (!isPathInside(canonicalRoot, absolutePath)) {
    throw new Error("Project Memory path escapes the source repository");
  }

  let exists = false;
  try {
    const stat = await lstat(absolutePath);
    exists = true;
    if (stat.isSymbolicLink()) {
      throw new Error("Project Memory symlinks are not allowed");
    }
    if (stat.isDirectory()) {
      throw new Error("Project Memory path points to a directory");
    }
    if (!stat.isFile()) {
      throw new Error("Project Memory path is not a regular file");
    }
    const canonicalFile = await safeRealpath(absolutePath);
    if (!canonicalFile || !isPathInside(canonicalRoot, canonicalFile)) {
      throw new Error("Project Memory path escapes the source repository");
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw error;
    }
  }

  await assertCanonicalParent(canonicalRoot, dirname(absolutePath));
  return { canonicalRoot, relativePath, absolutePath, exists };
}

function flattenMemoryDocuments(nodes: MemoryNode[]): Array<MemoryListEntry> {
  const entries: Array<MemoryListEntry> = [];
  const visit = (node: MemoryNode): void => {
    if (node.type === "folder") {
      node.children.forEach(visit);
      return;
    }
    if (node.path) {
      entries.push({
        path: node.path,
        title: node.title,
        available: node.loadState !== "unavailable",
      });
    }
  };
  nodes.forEach(visit);
  return entries;
}

async function writeMemoryFileAtomically(
  canonicalRoot: string,
  targetPath: string,
  markdown: string,
  renameFile: typeof rename = rename,
): Promise<void> {
  const parentPath = dirname(targetPath);
  await mkdir(parentPath, { recursive: true });
  await assertCanonicalParent(canonicalRoot, parentPath);
  const temporaryPath = join(
    parentPath,
    "." + basename(targetPath) + ".ownerflow-" + randomUUID() + ".tmp",
  );
  try {
    await writeFile(temporaryPath, markdown, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await renameFile(temporaryPath, targetPath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function createMemoryFileAtomically(
  canonicalRoot: string,
  targetPath: string,
  markdown: string,
): Promise<void> {
  const parentPath = dirname(targetPath);
  await mkdir(parentPath, { recursive: true });
  await assertCanonicalParent(canonicalRoot, parentPath);
  const temporaryPath = join(
    parentPath,
    "." + basename(targetPath) + ".ownerflow-" + randomUUID() + ".tmp",
  );
  try {
    await writeFile(temporaryPath, markdown, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await link(temporaryPath, targetPath);
    await unlink(temporaryPath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

function operationResult(
  operation: MemoryOperation,
  status: MemoryOperationStatus,
  message: string,
  path?: string,
  extra: Partial<MemoryOperationResult> = {},
): MemoryOperationResult {
  return {
    status,
    operation,
    ...(path ? { path } : {}),
    message,
    ...extra,
  };
}

function validateMemoryReadOptions(options: MemoryReadOptions = {}): {
  full: boolean;
  startLine?: number;
  lineCount?: number;
} {
  const { startLine, lineCount, full } = options;
  if (full !== undefined && typeof full !== "boolean") {
    throw new Error("full must be a boolean");
  }
  if (full === true && (startLine !== undefined || lineCount !== undefined)) {
    throw new Error("full cannot be combined with startLine or lineCount");
  }
  if ((startLine === undefined) !== (lineCount === undefined)) {
    throw new Error("startLine and lineCount must be provided together");
  }
  if (startLine === undefined && lineCount === undefined) {
    return { full: full === true };
  }
  if (
    typeof startLine !== "number" ||
    !Number.isInteger(startLine) ||
    startLine < 1 ||
    typeof lineCount !== "number" ||
    !Number.isInteger(lineCount) ||
    lineCount < 1
  ) {
    throw new Error("startLine and lineCount must be positive integers");
  }
  if (lineCount > MEMORY_READ_MAX_LINES) {
    throw new Error("lineCount must be at most " + MEMORY_READ_MAX_LINES);
  }
  return { full: false, startLine, lineCount };
}

export class ProjectMemoryOperations {
  private queueTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly repoRoot: string,
    private readonly refresh: () => Promise<void>,
    private readonly renameFile: typeof rename = rename,
  ) {}

  async list(): Promise<MemoryOperationResult> {
    const discovery = await discoverProjectMemory(this.repoRoot);
    return operationResult(
      "list",
      "succeeded",
      "Project Memory documents listed",
      undefined,
      { documents: flattenMemoryDocuments(discovery.nodes) },
    );
  }

  async read(
    path: unknown,
    options?: MemoryReadOptions,
  ): Promise<MemoryOperationResult> {
    let resolved: ResolvedMemoryPath;
    try {
      const readOptions = validateMemoryReadOptions(options);
      resolved = await resolveMemoryToolPath(this.repoRoot, path, "read");
      if (!resolved.exists) {
        return operationResult(
          "read",
          "failed",
          "Project Memory document does not exist",
          resolved.relativePath,
        );
      }
      const markdown = await readFile(resolved.absolutePath, "utf8");
      const startLine = readOptions.full ? 1 : (readOptions.startLine ?? 1);
      const requestedLineCount = readOptions.full
        ? Number.POSITIVE_INFINITY
        : (readOptions.lineCount ?? MEMORY_READ_MAX_LINES);
      const lineSlice = sliceTextLines(markdown, startLine, requestedLineCount);
      return operationResult(
        "read",
        "succeeded",
        "Project Memory document read",
        resolved.relativePath,
        {
          markdown: lineSlice.text,
          startLine: lineSlice.startLine,
          lineCount: lineSlice.lineCount,
          totalLines: lineSlice.totalLines,
          totalBytes: Buffer.byteLength(markdown, "utf8"),
          ...(lineSlice.nextStartLine !== undefined
            ? { nextStartLine: lineSlice.nextStartLine }
            : {}),
          truncated: lineSlice.truncated,
        },
      );
    } catch (error) {
      return operationResult(
        "read",
        "failed",
        error instanceof Error ? error.message : "Project Memory read failed",
        typeof path === "string" ? path : undefined,
      );
    }
  }

  async modifyDocument(
    path: unknown,
    startLine: unknown,
    confirmPrefix: unknown,
    endLine: unknown,
    endSuffix: unknown,
    content: unknown,
  ): Promise<MemoryOperationResult> {
    return this.enqueue(async () => {
      try {
        const resolved = await resolveMemoryToolPath(
          this.repoRoot,
          path,
          "write",
        );
        if (
          !Number.isInteger(startLine) ||
          (startLine as number) < 1 ||
          !Number.isInteger(endLine) ||
          (endLine as number) < 1
        ) {
          throw new Error("startLine and endLine must be positive integers");
        }
        if (typeof confirmPrefix !== "string" || !confirmPrefix) {
          throw new Error("confirmPrefix must be a non-empty string");
        }
        if (typeof endSuffix !== "string" || !endSuffix) {
          throw new Error("endSuffix must be a non-empty string");
        }
        if (typeof content !== "string") {
          throw new Error("content must be a string");
        }
        if (!resolved.exists) {
          return operationResult(
            "update",
            "failed",
            "Project Memory document does not exist",
            resolved.relativePath,
          );
        }
        const current = await readFile(resolved.absolutePath, "utf8");
        const updated = replaceTextMarkerRange(
          current,
          startLine as number,
          confirmPrefix,
          endLine as number,
          endSuffix,
          content,
        );
        await writeMemoryFileAtomically(
          resolved.canonicalRoot,
          resolved.absolutePath,
          updated,
        );
        return await this.afterWrite("update", resolved.relativePath);
      } catch (error) {
        return operationResult(
          "update",
          "failed",
          error instanceof Error ? error.message : "Document modify failed",
          typeof path === "string" ? path : undefined,
        );
      }
    });
  }

  async prepareDeleteByPrefix(
    path: unknown,
    confirmPrefix: unknown,
  ): Promise<MemoryOperationResult> {
    return this.enqueue(async () => {
      try {
        const resolved = await resolveMemoryToolPath(
          this.repoRoot,
          path,
          "write",
        );
        if (typeof confirmPrefix !== "string" || !confirmPrefix) {
          throw new Error("confirmPrefix must be a non-empty string");
        }
        if (Array.from(confirmPrefix).length < 10) {
          throw new Error("confirmPrefix must contain at least 10 characters");
        }
        if (!resolved.exists) {
          return operationResult(
            "delete",
            "failed",
            "Project Memory document does not exist",
            resolved.relativePath,
          );
        }
        const current = await readFile(resolved.absolutePath, "utf8");
        if (!current.startsWith(confirmPrefix)) {
          throw new Error(
            "confirmPrefix does not match the document beginning",
          );
        }
        return operationResult(
          "delete",
          "awaiting_approval",
          "Approve deleting " + resolved.relativePath,
          resolved.relativePath,
        );
      } catch (error) {
        return operationResult(
          "delete",
          "failed",
          error instanceof Error ? error.message : "Document delete failed",
          typeof path === "string" ? path : undefined,
        );
      }
    });
  }

  async deleteByPrefix(
    path: unknown,
    confirmPrefix: unknown,
  ): Promise<MemoryOperationResult> {
    return this.enqueue(async () => {
      try {
        const resolved = await resolveMemoryToolPath(
          this.repoRoot,
          path,
          "write",
        );
        if (typeof confirmPrefix !== "string" || !confirmPrefix) {
          throw new Error("confirmPrefix must be a non-empty string");
        }
        if (Array.from(confirmPrefix).length < 10) {
          throw new Error("confirmPrefix must contain at least 10 characters");
        }
        if (!resolved.exists) {
          return operationResult(
            "delete",
            "failed",
            "Project Memory document does not exist",
            resolved.relativePath,
          );
        }
        const current = await readFile(resolved.absolutePath, "utf8");
        if (!current.startsWith(confirmPrefix)) {
          throw new Error(
            "confirmPrefix does not match the document beginning",
          );
        }
        await unlink(resolved.absolutePath);
        return await this.afterWrite("delete", resolved.relativePath);
      } catch (error) {
        return operationResult(
          "delete",
          "failed",
          error instanceof Error ? error.message : "Document delete failed",
          typeof path === "string" ? path : undefined,
        );
      }
    });
  }

  async deleteDocumentLines(
    path: unknown,
    startLine: unknown,
    lineCount: unknown,
  ): Promise<MemoryOperationResult> {
    return this.enqueue(async () => {
      try {
        const resolved = await resolveMemoryToolPath(
          this.repoRoot,
          path,
          "write",
        );
        if (!Number.isInteger(startLine) || (startLine as number) < 1) {
          throw new Error("startLine must be a positive integer");
        }
        if (!Number.isInteger(lineCount) || (lineCount as number) < 1) {
          throw new Error("lineCount must be a positive integer");
        }
        if (!resolved.exists) {
          return operationResult(
            "delete",
            "failed",
            "Project Memory document does not exist",
            resolved.relativePath,
          );
        }
        const current = await readFile(resolved.absolutePath, "utf8");
        const deleted = deleteTextLines(
          current,
          startLine as number,
          lineCount as number,
        );
        await writeMemoryFileAtomically(
          resolved.canonicalRoot,
          resolved.absolutePath,
          deleted.text,
        );
        const refreshed = await this.afterWrite(
          "delete",
          resolved.relativePath,
        );
        return {
          ...refreshed,
          startLine: deleted.startLine,
          deletedLineCount: deleted.lineCount,
        };
      } catch (error) {
        return operationResult(
          "delete",
          "failed",
          error instanceof Error
            ? error.message
            : "Document line delete failed",
          typeof path === "string" ? path : undefined,
        );
      }
    });
  }

  async executeNativeDocument(input: {
    mode: "grep" | "sed" | "pipeline";
    path: unknown;
    pattern?: unknown;
    script?: unknown;
    inPlace?: unknown;
    stages?: unknown;
  }): Promise<MemoryOperationResult> {
    const writeMode = input.mode === "sed" && input.inPlace === true;
    try {
      const resolved = await resolveMemoryToolPath(
        this.repoRoot,
        input.path,
        writeMode ? "write" : "read",
      );
      if (!resolved.exists) {
        return operationResult(
          writeMode ? "update" : "read",
          "failed",
          "Project Memory document does not exist",
          resolved.relativePath,
        );
      }
      const result =
        input.mode === "pipeline"
          ? await runNativeDocumentPipeline(
              resolved.absolutePath,
              input.stages as NativePipelineStage[],
            )
          : await runNativeDocumentTool({
              mode: input.mode,
              path: resolved.absolutePath,
              ...(typeof input.pattern === "string"
                ? { pattern: input.pattern }
                : {}),
              ...(typeof input.script === "string"
                ? { script: input.script }
                : {}),
              ...(typeof input.inPlace === "boolean"
                ? { inPlace: input.inPlace }
                : {}),
            });
      if (writeMode) {
        const refreshed = await this.afterWrite(
          "update",
          resolved.relativePath,
        );
        return { ...refreshed, output: result.output };
      }
      return {
        status: "succeeded",
        operation: "read",
        path: resolved.relativePath,
        output: result.output,
      };
    } catch (error) {
      return {
        status: "failed",
        operation: writeMode ? "update" : "read",
        ...(typeof input.path === "string" ? { path: input.path } : {}),
        message:
          error instanceof Error
            ? error.message
            : "Native document tool failed",
        ...(error instanceof NativeDocumentToolError && error.stderr
          ? { stderr: error.stderr }
          : {}),
        ...(error instanceof NativeDocumentToolError &&
        error.exitCode !== undefined
          ? { exitCode: error.exitCode }
          : {}),
        ...(error instanceof NativeDocumentToolError &&
        error.stageIndex !== undefined
          ? { stageIndex: error.stageIndex }
          : {}),
      };
    }
  }

  async create(
    path: unknown,
    markdown: unknown,
  ): Promise<MemoryOperationResult> {
    return this.enqueue(async () => {
      let resolved: ResolvedMemoryPath;
      try {
        resolved = await resolveMemoryToolPath(this.repoRoot, path, "write");
        if (typeof markdown !== "string") {
          throw new Error("markdown must be a string");
        }
        if (resolved.exists) {
          return operationResult(
            "create",
            "conflict",
            "Project Memory document already exists",
            resolved.relativePath,
          );
        }
        try {
          await createMemoryFileAtomically(
            resolved.canonicalRoot,
            resolved.absolutePath,
            markdown,
          );
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            return operationResult(
              "create",
              "conflict",
              "Project Memory document already exists",
              resolved.relativePath,
            );
          }
          throw error;
        }
        return await this.afterWrite("create", resolved.relativePath);
      } catch (error) {
        return operationResult(
          "create",
          "failed",
          error instanceof Error
            ? error.message
            : "Project Memory create failed",
          typeof path === "string" ? path : undefined,
        );
      }
    });
  }

  async update(
    path: unknown,
    expectedMarkdown: unknown,
    markdown: unknown,
  ): Promise<MemoryOperationResult> {
    return this.enqueue(async () => {
      let resolved: ResolvedMemoryPath;
      try {
        resolved = await resolveMemoryToolPath(this.repoRoot, path, "write");
        if (
          typeof expectedMarkdown !== "string" ||
          typeof markdown !== "string"
        ) {
          throw new Error("expectedMarkdown and markdown must be strings");
        }
        if (!resolved.exists) {
          return operationResult(
            "update",
            "failed",
            "Project Memory document does not exist",
            resolved.relativePath,
          );
        }
        const currentMarkdown = await readFile(resolved.absolutePath, "utf8");
        if (currentMarkdown !== expectedMarkdown) {
          return operationResult(
            "update",
            "conflict",
            "Project Memory document changed; reread it before updating",
            resolved.relativePath,
            { currentMarkdown },
          );
        }
        await writeMemoryFileAtomically(
          resolved.canonicalRoot,
          resolved.absolutePath,
          markdown,
          this.renameFile,
        );
        return await this.afterWrite("update", resolved.relativePath);
      } catch (error) {
        return operationResult(
          "update",
          "failed",
          error instanceof Error
            ? error.message
            : "Project Memory update failed",
          typeof path === "string" ? path : undefined,
        );
      }
    });
  }

  async replaceLine(
    path: unknown,
    lineNumber: unknown,
    expectedLine: unknown,
    replacementLine: unknown,
  ): Promise<MemoryOperationResult> {
    return this.enqueue(async () => {
      try {
        const resolved = await resolveMemoryToolPath(
          this.repoRoot,
          path,
          "write",
        );
        if (!Number.isInteger(lineNumber) || (lineNumber as number) < 1) {
          throw new Error("lineNumber must be a positive integer");
        }
        if (typeof expectedLine !== "string") {
          throw new Error("expectedLine must be a string");
        }
        if (typeof replacementLine !== "string") {
          throw new Error("replacementLine must be a string");
        }
        if (replacementLine.includes("\n") || replacementLine.includes("\r")) {
          throw new Error("replacementLine must be a single line");
        }
        if (!resolved.exists) {
          return operationResult(
            "replace_line",
            "failed",
            "Project Memory document does not exist",
            resolved.relativePath,
            { lineNumber: lineNumber as number },
          );
        }

        const markdown = await readFile(resolved.absolutePath, "utf8");
        const replacement = replaceTextLine(
          markdown,
          lineNumber as number,
          expectedLine,
          replacementLine,
        );
        if (!replacement) {
          return operationResult(
            "replace_line",
            "failed",
            "lineNumber is beyond the document",
            resolved.relativePath,
            { lineNumber: lineNumber as number },
          );
        }
        if (replacement.updatedText === undefined) {
          return operationResult(
            "replace_line",
            "conflict",
            "Project Memory line changed; reread it before replacing",
            resolved.relativePath,
            {
              lineNumber: lineNumber as number,
              currentLine: replacement.currentLine,
            },
          );
        }

        await writeMemoryFileAtomically(
          resolved.canonicalRoot,
          resolved.absolutePath,
          replacement.updatedText,
          this.renameFile,
        );
        const refreshed = await this.afterWrite(
          "replace_line",
          resolved.relativePath,
        );
        if (refreshed.status !== "succeeded") {
          return { ...refreshed, lineNumber: lineNumber as number };
        }
        return {
          status: "succeeded",
          operation: "replace_line",
          path: resolved.relativePath,
          lineNumber: lineNumber as number,
        };
      } catch (error) {
        return operationResult(
          "replace_line",
          "failed",
          error instanceof Error
            ? error.message
            : "Project Memory line replacement failed",
          typeof path === "string" ? path : undefined,
          typeof lineNumber === "number" ? { lineNumber } : {},
        );
      }
    });
  }

  async prepareDelete(
    path: unknown,
    expectedMarkdown: unknown,
  ): Promise<MemoryOperationResult> {
    return this.enqueue(async () => {
      try {
        const resolved = await resolveMemoryToolPath(
          this.repoRoot,
          path,
          "write",
        );
        if (typeof expectedMarkdown !== "string") {
          throw new Error("expectedMarkdown must be a string");
        }
        if (!resolved.exists) {
          return operationResult(
            "delete",
            "failed",
            "Project Memory document does not exist",
            resolved.relativePath,
          );
        }
        const currentMarkdown = await readFile(resolved.absolutePath, "utf8");
        if (currentMarkdown !== expectedMarkdown) {
          return operationResult(
            "delete",
            "conflict",
            "Project Memory document changed; reread it before deleting",
            resolved.relativePath,
            { currentMarkdown },
          );
        }
        return operationResult(
          "delete",
          "awaiting_approval",
          "Approve deleting only source-root " +
            resolved.relativePath +
            ". No other file will be deleted.",
          resolved.relativePath,
        );
      } catch (error) {
        return operationResult(
          "delete",
          "failed",
          error instanceof Error
            ? error.message
            : "Project Memory delete preparation failed",
          typeof path === "string" ? path : undefined,
        );
      }
    });
  }

  async delete(
    path: unknown,
    expectedMarkdown: unknown,
  ): Promise<MemoryOperationResult> {
    return this.enqueue(async () => {
      try {
        const resolved = await resolveMemoryToolPath(
          this.repoRoot,
          path,
          "write",
        );
        if (typeof expectedMarkdown !== "string") {
          throw new Error("expectedMarkdown must be a string");
        }
        if (!resolved.exists) {
          return operationResult(
            "delete",
            "failed",
            "Project Memory document does not exist",
            resolved.relativePath,
          );
        }
        const currentMarkdown = await readFile(resolved.absolutePath, "utf8");
        if (currentMarkdown !== expectedMarkdown) {
          return operationResult(
            "delete",
            "conflict",
            "Project Memory document changed; reread it before deleting",
            resolved.relativePath,
            { currentMarkdown },
          );
        }
        await unlink(resolved.absolutePath);
        return await this.afterWrite("delete", resolved.relativePath);
      } catch (error) {
        return operationResult(
          "delete",
          "failed",
          error instanceof Error
            ? error.message
            : "Project Memory delete failed",
          typeof path === "string" ? path : undefined,
        );
      }
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queueTail.then(operation, operation);
    this.queueTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async afterWrite(
    operation: Exclude<MemoryOperation, "list" | "read" | "commit">,
    path: string,
  ): Promise<MemoryOperationResult> {
    try {
      await this.refresh();
      return operationResult(
        operation,
        "succeeded",
        "Project Memory " + operation + " succeeded and the tree was refreshed",
        path,
      );
    } catch (error) {
      return operationResult(
        operation,
        "failed",
        "Project Memory " +
          operation +
          " was written, but the Project Memory refresh failed: " +
          (error instanceof Error ? error.message : "unknown refresh error"),
        path,
      );
    }
  }
}

export async function readProjectMemoryDocument(
  repoRoot: string,
  source: MemoryDocumentSource,
): Promise<ProjectMemoryDocumentResponse> {
  if (documentId(source.relativePath) !== source.id) {
    throw new MemoryDocumentUnavailableError();
  }

  try {
    const resolved = await resolveMemoryToolPath(
      repoRoot,
      source.relativePath,
      "read",
    );
    if (!resolved.exists) {
      throw new MemoryDocumentUnavailableError();
    }
    return {
      id: source.id,
      title: source.title,
      markdown: await readFile(resolved.absolutePath, "utf8"),
    };
  } catch {
    throw new MemoryDocumentUnavailableError();
  }
}
