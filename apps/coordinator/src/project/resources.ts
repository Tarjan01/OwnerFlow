import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, realpath } from "node:fs/promises";
import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import type {
  ProjectResourceConfirmationRequiredResponse,
  ProjectResourceContentMetadata,
  ProjectResourceContentRequest,
  ProjectResourceEntry,
  ProjectResourceFileEntry,
  ProjectResourceListingResponse,
} from "@ownerflow/shared";
import { PROJECT_RESOURCE_CONFIRMATION_THRESHOLD_BYTES } from "@ownerflow/shared";
import { rasterImageMediaType } from "./imageMediaType";

export type ProjectResourceErrorCode =
  "invalid-path" | "unavailable" | "unsupported" | "changed";

export class ProjectResourceError extends Error {
  constructor(
    readonly code: ProjectResourceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProjectResourceError";
  }
}

export type ProjectResourceReadResult =
  | {
      kind: "confirmation-required";
      confirmation: ProjectResourceConfirmationRequiredResponse;
    }
  | {
      kind: "content";
      metadata: ProjectResourceContentMetadata;
      bytes: Buffer;
    };

export interface ResolvedResourcePath {
  canonicalRoot: string;
  absolutePath: string;
  relativePath: string;
  fileStat?: Stats;
}

function isPathInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return (
    path === "" ||
    (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep))
  );
}

function normalizeRelativePath(value: unknown, allowRoot: boolean): string {
  if (typeof value !== "string" || value !== value.trim()) {
    throw new ProjectResourceError(
      "invalid-path",
      "Invalid project resource path",
    );
  }
  if (value === "" && allowRoot) {
    return "";
  }
  if (
    !value ||
    value.includes("\0") ||
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[A-Za-z]:(?:[\\/]|$)/.test(value)
  ) {
    throw new ProjectResourceError(
      "invalid-path",
      "Invalid project resource path",
    );
  }

  const parts = value.split("/");
  if (
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        part === ".git" ||
        /^[A-Za-z]:/.test(part),
    )
  ) {
    throw new ProjectResourceError(
      "invalid-path",
      "Invalid project resource path",
    );
  }
  return parts.join("/");
}

async function canonicalRoot(rootPath: string): Promise<string> {
  try {
    const root = await realpath(resolve(rootPath));
    const stats = await lstat(root);
    if (!stats.isDirectory()) {
      throw new ProjectResourceError(
        "unavailable",
        "Project resource root is unavailable",
      );
    }
    return root;
  } catch (error) {
    if (error instanceof ProjectResourceError) {
      throw error;
    }
    throw new ProjectResourceError(
      "unavailable",
      "Project resource root is unavailable",
    );
  }
}

function validatedText(bytes: Buffer): string | undefined {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }

  for (const character of text) {
    const codePoint = character.codePointAt(0)!;
    if (
      (codePoint < 0x20 &&
        codePoint !== 0x09 &&
        codePoint !== 0x0a &&
        codePoint !== 0x0d) ||
      (codePoint >= 0x7f && codePoint <= 0x9f)
    ) {
      return undefined;
    }
  }
  return text;
}

function contentMediaType(name: string, bytes: Buffer): string {
  return rasterImageMediaType(bytes) ?? textMediaType(name, bytes);
}

function textMediaType(name: string, bytes: Buffer): string {
  if (validatedText(bytes) === undefined) {
    throw new ProjectResourceError(
      "unsupported",
      "File contents are not supported for preview",
    );
  }

  return [".md", ".markdown"].includes(extname(name).toLowerCase())
    ? "text/markdown"
    : "text/plain";
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

async function resolveResourcePath(
  rootPath: string,
  value: unknown,
  allowRoot: boolean,
  finalKind: "directory" | "file",
  allowMissingFinal = false,
): Promise<ResolvedResourcePath> {
  if (allowMissingFinal && finalKind !== "file") {
    throw new ProjectResourceError(
      "invalid-path",
      "Only file resources may be resolved before creation",
    );
  }
  const relativePath = normalizeRelativePath(value, allowRoot);
  const root = await canonicalRoot(rootPath);
  if (!relativePath) {
    return {
      canonicalRoot: root,
      absolutePath: root,
      relativePath,
    };
  }

  const parts = relativePath.split("/");
  let absolutePath = root;
  for (const [index, part] of parts.entries()) {
    absolutePath = resolve(absolutePath, part);
    if (!isPathInside(root, absolutePath)) {
      throw new ProjectResourceError(
        "invalid-path",
        "Project resource path escapes its authorized root",
      );
    }

    const isFinal = index === parts.length - 1;
    let stats: Stats;
    try {
      stats = await lstat(absolutePath);
    } catch (error) {
      if (isMissing(error)) {
        if (isFinal && allowMissingFinal) {
          return {
            canonicalRoot: root,
            absolutePath,
            relativePath,
          };
        }
        throw new ProjectResourceError(
          "unavailable",
          "Project resource is unavailable",
        );
      }
      throw error;
    }
    if (stats.isSymbolicLink()) {
      throw new ProjectResourceError(
        "invalid-path",
        "Project resource symlinks are not allowed",
      );
    }

    if (!isFinal && !stats.isDirectory()) {
      throw new ProjectResourceError(
        "invalid-path",
        "Project resource parent is not a directory",
      );
    }
    if (
      isFinal &&
      !(finalKind === "directory" ? stats.isDirectory() : stats.isFile())
    ) {
      throw new ProjectResourceError(
        "invalid-path",
        finalKind === "directory"
          ? "Project resource is not a directory"
          : "Project resource is not a regular file",
      );
    }

    let canonicalPath: string;
    try {
      canonicalPath = await realpath(absolutePath);
    } catch {
      throw new ProjectResourceError(
        "unavailable",
        "Project resource is unavailable",
      );
    }
    if (!isPathInside(root, canonicalPath)) {
      throw new ProjectResourceError(
        "invalid-path",
        "Project resource path escapes its authorized root",
      );
    }
    absolutePath = canonicalPath;
    if (isFinal) {
      return {
        canonicalRoot: root,
        absolutePath,
        relativePath,
        fileStat: finalKind === "file" ? stats : undefined,
      };
    }
  }

  throw new ProjectResourceError(
    "unavailable",
    "Project resource is unavailable",
  );
}

export async function resolveProjectResourcePath(
  rootPath: string,
  value: unknown,
  allowRoot: boolean,
  finalKind: "directory" | "file",
  allowMissingFinal = false,
): Promise<ResolvedResourcePath> {
  return resolveResourcePath(
    rootPath,
    value,
    allowRoot,
    finalKind,
    allowMissingFinal,
  );
}

export async function ensureProjectResourceDirectory(
  rootPath: string,
  value: unknown,
): Promise<string> {
  const relativePath = normalizeRelativePath(value, true);
  const root = await canonicalRoot(rootPath);
  if (!relativePath) {
    return root;
  }

  let absolutePath = root;
  for (const part of relativePath.split("/")) {
    absolutePath = resolve(absolutePath, part);
    if (!isPathInside(root, absolutePath)) {
      throw new ProjectResourceError(
        "invalid-path",
        "Project resource path escapes its authorized root",
      );
    }

    let stats: Stats;
    try {
      stats = await lstat(absolutePath);
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
      try {
        await mkdir(absolutePath);
      } catch (mkdirError) {
        if (
          typeof mkdirError !== "object" ||
          mkdirError === null ||
          !("code" in mkdirError) ||
          mkdirError.code !== "EEXIST"
        ) {
          throw mkdirError;
        }
      }
      stats = await lstat(absolutePath);
    }

    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new ProjectResourceError(
        "invalid-path",
        "Project resource parent is not a real directory",
      );
    }
    let canonicalPath: string;
    try {
      canonicalPath = await realpath(absolutePath);
    } catch {
      throw new ProjectResourceError(
        "unavailable",
        "Project resource is unavailable",
      );
    }
    if (!isPathInside(root, canonicalPath)) {
      throw new ProjectResourceError(
        "invalid-path",
        "Project resource path escapes its authorized root",
      );
    }
    absolutePath = canonicalPath;
  }

  return absolutePath;
}

export async function listProjectResources(
  rootPath: string,
  directoryPath = "",
): Promise<ProjectResourceListingResponse> {
  const directory = await resolveResourcePath(
    rootPath,
    directoryPath,
    true,
    "directory",
  );
  const dirents = await readdir(directory.absolutePath, {
    withFileTypes: true,
  });
  const entries: ProjectResourceEntry[] = [];

  for (const dirent of dirents) {
    if (dirent.name === ".git") {
      continue;
    }
    const absolutePath = resolve(directory.absolutePath, dirent.name);
    if (!isPathInside(directory.canonicalRoot, absolutePath)) {
      continue;
    }

    let stats: Stats;
    try {
      stats = await lstat(absolutePath);
    } catch (error) {
      if (isMissing(error)) {
        continue;
      }
      throw error;
    }
    if (stats.isSymbolicLink() || (!stats.isDirectory() && !stats.isFile())) {
      continue;
    }

    let canonicalPath: string;
    try {
      canonicalPath = await realpath(absolutePath);
    } catch (error) {
      if (isMissing(error)) {
        continue;
      }
      throw error;
    }
    if (!isPathInside(directory.canonicalRoot, canonicalPath)) {
      continue;
    }

    const path = directory.relativePath
      ? directory.relativePath + "/" + dirent.name
      : dirent.name;
    if (stats.isDirectory()) {
      entries.push({ kind: "directory", name: dirent.name, path });
      continue;
    }

    const entry: ProjectResourceFileEntry = {
      kind: "file",
      name: dirent.name,
      path,
      sizeBytes: stats.size,
      modifiedAt: stats.mtime.toISOString(),
    };
    entries.push(entry);
  }

  entries.sort((left, right) => left.name.localeCompare(right.name));
  return { path: directory.relativePath, entries };
}

export async function readProjectResource(
  rootPath: string,
  request: ProjectResourceContentRequest,
): Promise<ProjectResourceReadResult> {
  const resolved = await resolveResourcePath(
    rootPath,
    request.path,
    false,
    "file",
  );
  return readPreviewFile(resolved, request.confirmedSizeBytes, (bytes) =>
    contentMediaType(request.path, bytes),
  );
}

export async function readLocalTextResource(
  request: ProjectResourceContentRequest,
  authorizedRoots: string[],
): Promise<ProjectResourceReadResult> {
  if (!isAbsolute(request.path) || request.path.includes("\0")) {
    throw new ProjectResourceError(
      "invalid-path",
      "Expected an absolute file path",
    );
  }

  const absolutePath = resolve(request.path);
  const [root] = authorizedRoots
    .map((rootPath) => resolve(rootPath))
    .filter((rootPath) => isPathInside(rootPath, absolutePath))
    .sort((left, right) => right.length - left.length);
  if (!root) {
    throw new ProjectResourceError(
      "invalid-path",
      "Project resource path is outside authorized roots",
    );
  }

  const resolved = await resolveResourcePath(
    root,
    relative(root, absolutePath),
    false,
    "file",
  );
  return readPreviewFile(
    { ...resolved, relativePath: request.path },
    request.confirmedSizeBytes,
    (bytes) => textMediaType(request.path, bytes),
  );
}

export async function readLocalImage(
  request: ProjectResourceContentRequest,
): Promise<ProjectResourceReadResult> {
  if (!isAbsolute(request.path) || request.path.includes("\0")) {
    throw new ProjectResourceError(
      "invalid-path",
      "Expected an absolute image path",
    );
  }

  let absolutePath: string;
  let fileStat: Stats;
  try {
    absolutePath = await realpath(request.path);
    fileStat = await lstat(absolutePath);
  } catch (error) {
    if (isMissing(error)) {
      throw new ProjectResourceError(
        "unavailable",
        "Image file is unavailable",
      );
    }
    throw error;
  }
  if (!fileStat.isFile()) {
    throw new ProjectResourceError(
      "invalid-path",
      "Image path must point to a regular file",
    );
  }

  return readPreviewFile(
    {
      canonicalRoot: dirname(absolutePath),
      absolutePath,
      relativePath: request.path,
      fileStat,
    },
    request.confirmedSizeBytes,
    (bytes) => {
      const mediaType = rasterImageMediaType(bytes);
      if (!mediaType) {
        throw new ProjectResourceError(
          "unsupported",
          "File is not a supported image",
        );
      }
      return mediaType;
    },
  );
}

async function readPreviewFile(
  resolved: ResolvedResourcePath,
  confirmedSizeBytes: number | undefined,
  mediaTypeForBytes: (bytes: Buffer) => string,
): Promise<ProjectResourceReadResult> {
  const stats = resolved.fileStat!;
  if (
    stats.size > PROJECT_RESOURCE_CONFIRMATION_THRESHOLD_BYTES &&
    confirmedSizeBytes !== stats.size
  ) {
    return {
      kind: "confirmation-required",
      confirmation: {
        confirmationRequired: true,
        path: resolved.relativePath,
        sizeBytes: stats.size,
        modifiedAt: stats.mtime.toISOString(),
      },
    };
  }

  let handle;
  try {
    handle = await open(
      resolved.absolutePath,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
  } catch (error) {
    if (isMissing(error)) {
      throw new ProjectResourceError(
        "unavailable",
        "Project resource is unavailable",
      );
    }
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ELOOP"
    ) {
      throw new ProjectResourceError(
        "invalid-path",
        "Project resource symlinks are not allowed",
      );
    }
    throw error;
  }

  try {
    const openedStats = await handle.stat();
    if (
      !openedStats.isFile() ||
      openedStats.dev !== stats.dev ||
      openedStats.ino !== stats.ino ||
      openedStats.size !== stats.size
    ) {
      throw new ProjectResourceError(
        "changed",
        "Project resource changed while it was being opened",
      );
    }
    let canonicalPath: string;
    try {
      canonicalPath = await realpath(resolved.absolutePath);
    } catch {
      throw new ProjectResourceError(
        "unavailable",
        "Project resource is unavailable",
      );
    }
    if (!isPathInside(resolved.canonicalRoot, canonicalPath)) {
      throw new ProjectResourceError(
        "invalid-path",
        "Project resource path escapes its authorized root",
      );
    }

    const bytes = Buffer.allocUnsafe(stats.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (bytesRead === 0) {
        break;
      }
      offset += bytesRead;
    }
    const currentStats = await handle.stat();
    if (
      offset !== stats.size ||
      currentStats.dev !== stats.dev ||
      currentStats.ino !== stats.ino ||
      currentStats.size !== stats.size
    ) {
      throw new ProjectResourceError(
        "changed",
        "Project resource changed while it was being read",
      );
    }

    const metadata: ProjectResourceContentMetadata = {
      path: resolved.relativePath,
      sizeBytes: stats.size,
      mediaType: mediaTypeForBytes(bytes),
      modifiedAt: stats.mtime.toISOString(),
    };

    return {
      kind: "content",
      metadata,
      bytes,
    };
  } finally {
    await handle.close();
  }
}
