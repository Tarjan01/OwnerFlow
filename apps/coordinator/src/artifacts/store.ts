import type {
  ArtifactArchiveMetadata,
  ArtifactDocumentContent,
  ArtifactDocumentMetadata,
} from "@ownerflow/shared";
import {
  WORKER_ARTIFACT_MAX_BYTES,
  workerNameReference,
} from "@ownerflow/shared";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import {
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
  unlink,
} from "node:fs/promises";

export interface ArtifactWorkerScope {
  ownerRoot: string;
  ownerId: string;
  workerId: string;
  workerName: string;
}

export interface ArtifactArchiveScope {
  ownerRoot: string;
  ownerId: string;
  workerName: string;
}

export interface ArtifactListEntry {
  metadata: ArtifactDocumentMetadata | ArtifactArchiveMetadata;
  missing: boolean;
}

export interface ArtifactStorePaths {
  root: string;
  stagingRoot: string;
  submittedRoot: string;
  archiveRoot: string;
  workerStagingRoot: string;
  workerSubmittedRoot: string;
  workerArchiveRoot: string;
}

export interface ArtifactSubmitOptions {
  existingArtifacts?: readonly ArtifactDocumentMetadata[];
  existingArchives?: readonly ArtifactArchiveMetadata[];
  submittedTurnId?: string;
  persistMetadata?: (metadata: ArtifactDocumentMetadata) => Promise<void>;
}

export class ArtifactReferenceCollisionError extends Error {
  constructor() {
    super("Artifact reference collides with an archived document");
    this.name = "ArtifactReferenceCollisionError";
  }
}

export class ArtifactReferenceAmbiguityError extends Error {
  constructor() {
    super("Artifact reference is ambiguous");
    this.name = "ArtifactReferenceAmbiguityError";
  }
}

export interface ArtifactArchiveOptions {
  persistMetadata?: (metadata: ArtifactArchiveMetadata[]) => Promise<void>;
  existingMetadata?: readonly ArtifactArchiveMetadata[];
}

export interface ArtifactArchiveResult {
  metadata: ArtifactArchiveMetadata[];
  archiveAt: string;
}

function isFileSystemError(
  error: unknown,
  code: string,
): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

function assertSafeSegment(value: string, label: string): void {
  if (
    value.length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\")
  ) {
    throw new Error(`${label} is invalid`);
  }
}

function assertPathWithin(
  root: string,
  candidate: string,
  label: string,
): void {
  const relativePath = relative(resolve(root), resolve(candidate));
  if (
    relativePath === ".." ||
    relativePath.startsWith(".." + sep) ||
    isAbsolute(relativePath)
  ) {
    throw new Error(`${label} escaped its allowed directory`);
  }
}

function documentNameForFile(fileName: string): string {
  if (!fileName.endsWith(".md")) {
    throw new Error("Artifact draft must be a Markdown file");
  }
  const documentName = fileName.slice(0, -3);
  if (
    documentName.length === 0 ||
    documentName === "." ||
    documentName === ".." ||
    documentName !== documentName.trim() ||
    documentName.includes("/") ||
    documentName.includes("\\")
  ) {
    throw new Error("Artifact document name is invalid");
  }
  return documentName;
}

function archiveTimestamp(date: Date): string {
  const year = String(date.getUTCFullYear()).slice(-2);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  const seconds = String(date.getUTCSeconds()).padStart(2, "0");
  return year + month + day + hours + minutes + seconds;
}

export function archiveFileName(
  documentName: string,
  archivedAt: string,
): string {
  return `${documentName}_${archiveTimestamp(new Date(archivedAt))}.md`;
}

function archiveReference(
  workerName: string,
  documentName: string,
  archivedAt: string,
): string {
  return workerNameReference(
    workerName,
    `${documentName}_${archiveTimestamp(new Date(archivedAt))}`,
  );
}

async function assertRegularFile(
  filePath: string,
  label: string,
): Promise<void> {
  const fileStat = await lstat(filePath).catch((error: unknown) => {
    if (isFileSystemError(error, "ENOENT")) {
      throw new Error(`${label} does not exist`);
    }
    throw error;
  });
  if (!fileStat.isFile()) {
    throw new Error(`${label} must be a regular file`);
  }
}

function assertDocumentMetadata(
  metadata: Pick<ArtifactDocumentMetadata, "documentName" | "sourceFileName">,
): void {
  assertSafeSegment(metadata.sourceFileName, "Artifact source file name");
  const expectedDocumentName = documentNameForFile(metadata.sourceFileName);
  if (metadata.documentName !== expectedDocumentName) {
    throw new Error("Artifact document metadata is inconsistent");
  }
}

async function decodeMarkdown(
  filePath: string,
  expectedByteSize?: number,
): Promise<{ markdown: string; byteSize: number }> {
  const bytes = await readFile(filePath);
  if (bytes.byteLength > WORKER_ARTIFACT_MAX_BYTES) {
    throw new Error(
      `Artifact exceeds ${WORKER_ARTIFACT_MAX_BYTES} UTF-8 bytes`,
    );
  }
  if (expectedByteSize !== undefined && bytes.byteLength !== expectedByteSize) {
    throw new Error("Artifact file changed after metadata was recorded");
  }
  let markdown: string;
  try {
    markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Artifact is not valid UTF-8");
  }
  return { markdown, byteSize: bytes.byteLength };
}

function artifactPaths(ownerRoot: string): ArtifactStorePaths {
  const root = resolve(ownerRoot, "artifacts");
  const stagingRoot = join(root, "staging");
  const submittedRoot = join(root, "submitted");
  const archiveRoot = join(root, "archive");
  return {
    root,
    stagingRoot,
    submittedRoot,
    archiveRoot,
    workerStagingRoot: join(stagingRoot, "worker"),
    workerSubmittedRoot: join(submittedRoot, "worker"),
    workerArchiveRoot: archiveRoot,
  };
}

function workerArtifactPaths(scope: ArtifactWorkerScope): ArtifactStorePaths {
  assertSafeSegment(scope.workerId, "Worker ID");
  assertSafeSegment(scope.ownerId, "Owner ID");
  assertSafeSegment(scope.workerName, "Worker name");
  const paths = artifactPaths(scope.ownerRoot);
  return {
    ...paths,
    workerStagingRoot: join(paths.stagingRoot, scope.workerId),
    workerSubmittedRoot: join(paths.submittedRoot, scope.workerId),
    workerArchiveRoot: join(paths.archiveRoot, scope.ownerId, scope.workerName),
  };
}

function workerArchivePaths(scope: ArtifactArchiveScope): ArtifactStorePaths {
  assertSafeSegment(scope.ownerId, "Owner ID");
  assertSafeSegment(scope.workerName, "Worker name");
  const paths = artifactPaths(scope.ownerRoot);
  return {
    ...paths,
    workerArchiveRoot: join(paths.archiveRoot, scope.ownerId, scope.workerName),
  };
}

export class ArtifactStore {
  paths(scope: ArtifactWorkerScope): ArtifactStorePaths {
    return workerArtifactPaths(scope);
  }

  async prepareStaging(scope: ArtifactWorkerScope): Promise<string> {
    const paths = this.paths(scope);
    await mkdir(paths.workerStagingRoot, { recursive: true });
    await assertRegularDirectory(paths.workerStagingRoot, "Worker staging");
    return paths.workerStagingRoot;
  }

  async submit(
    scope: ArtifactWorkerScope,
    draftPath: string,
    options: ArtifactSubmitOptions = {},
  ): Promise<ArtifactDocumentMetadata> {
    const paths = this.paths(scope);
    await this.prepareStaging(scope);
    if (!isAbsolute(draftPath)) {
      throw new Error("Artifact draft path must be absolute");
    }
    const sourcePath = resolve(draftPath);
    assertPathWithin(paths.workerStagingRoot, sourcePath, "Artifact draft");
    const sourceFileName = basename(sourcePath);
    const documentName = documentNameForFile(sourceFileName);
    const reference = workerNameReference(scope.workerName, documentName);
    if (
      options.existingArchives?.some(
        (archive) =>
          archive.ownerId === scope.ownerId &&
          archive.workerName === scope.workerName &&
          archive.archiveReference === reference,
      )
    ) {
      throw new ArtifactReferenceCollisionError();
    }
    const destinationPath = join(paths.workerSubmittedRoot, sourceFileName);
    assertPathWithin(
      paths.workerSubmittedRoot,
      destinationPath,
      "Artifact destination",
    );
    await mkdir(paths.workerSubmittedRoot, { recursive: true });
    await assertRegularDirectory(
      paths.workerSubmittedRoot,
      "Artifact submitted",
    );

    let filePath = sourcePath;
    if (await exists(destinationPath)) {
      await assertRegularFile(destinationPath, "Artifact submitted file");
      if (await exists(sourcePath)) {
        if (!(await isSameFile(sourcePath, destinationPath))) {
          throw new Error(`Artifact "${documentName}" already exists`);
        }
        await unlink(sourcePath);
      }
      filePath = destinationPath;
    } else {
      await this.assertDraftPath(paths.workerStagingRoot, sourcePath);
      await decodeMarkdown(sourcePath);
      await moveWithoutOverwrite(sourcePath, destinationPath);
      filePath = destinationPath;
    }

    const fileStat = await lstat(filePath);
    const { byteSize } = await decodeMarkdown(filePath);
    const existingArtifact = options.existingArtifacts?.find(
      (entry) => entry.documentName === documentName,
    );
    const submittedTurnId = existingArtifact
      ? existingArtifact.submittedTurnId
      : options.submittedTurnId;
    const metadata: ArtifactDocumentMetadata = {
      ownerId: scope.ownerId,
      workerId: scope.workerId,
      workerName: scope.workerName,
      documentName,
      sourceFileName,
      byteSize,
      submittedAt: fileStat.mtime.toISOString(),
      ...(submittedTurnId === undefined ? {} : { submittedTurnId }),
    };
    await options.persistMetadata?.(metadata);
    return metadata;
  }

  async list(
    scope: ArtifactWorkerScope,
    metadata: readonly ArtifactDocumentMetadata[],
  ): Promise<ArtifactListEntry[]> {
    const workerMetadata = metadata.filter(
      (entry) =>
        entry.ownerId === scope.ownerId &&
        entry.workerName === scope.workerName,
    );
    const paths = this.paths(scope);
    const entries: ArtifactListEntry[] = [];
    for (const entry of workerMetadata) {
      assertDocumentMetadata(entry);
      const missing = !(await exists(
        join(paths.workerSubmittedRoot, entry.sourceFileName),
      ));
      if (!missing) {
        await this.assertSubmittedMetadata(paths, entry);
      }
      entries.push({ metadata: { ...entry }, missing });
    }
    return entries;
  }

  async listArchived(
    scope: ArtifactArchiveScope,
    metadata: readonly ArtifactArchiveMetadata[],
  ): Promise<ArtifactListEntry[]> {
    const workerMetadata = metadata.filter(
      (entry) =>
        entry.ownerId === scope.ownerId &&
        entry.workerName === scope.workerName,
    );
    const paths = workerArchivePaths(scope);
    const entries: ArtifactListEntry[] = [];
    for (const entry of workerMetadata) {
      const filePath = this.archiveFilePath(paths, entry);
      const missing = !(await exists(filePath));
      if (!missing) {
        await this.assertArchiveMetadata(paths, entry);
      }
      entries.push({ metadata: { ...entry }, missing });
    }
    return entries.sort(
      (left, right) =>
        Date.parse((right.metadata as ArtifactArchiveMetadata).archivedAt) -
        Date.parse((left.metadata as ArtifactArchiveMetadata).archivedAt),
    );
  }

  async read(
    scope: ArtifactWorkerScope,
    reference: string,
    submitted: readonly ArtifactDocumentMetadata[],
  ): Promise<ArtifactDocumentContent> {
    const active = submitted.find(
      (entry) =>
        entry.ownerId === scope.ownerId &&
        entry.workerId === scope.workerId &&
        entry.workerName === scope.workerName &&
        reference === workerNameReference(scope.workerName, entry.documentName),
    );
    if (active) {
      const paths = this.paths(scope);
      const filePath = join(paths.workerSubmittedRoot, active.sourceFileName);
      await this.assertSubmittedMetadata(paths, active);
      const content = await decodeMarkdown(filePath, active.byteSize);
      return {
        reference: workerNameReference(scope.workerName, active.documentName),
        metadata: { ...active },
        markdown: content.markdown,
      };
    }

    throw new Error("Artifact reference was not found");
  }

  async readArchived(
    scope: ArtifactArchiveScope,
    reference: string,
    metadata: ArtifactArchiveMetadata,
  ): Promise<ArtifactDocumentContent> {
    if (
      metadata.ownerId !== scope.ownerId ||
      metadata.workerName !== scope.workerName ||
      metadata.archiveReference !== reference
    ) {
      throw new Error("Artifact reference was not found");
    }
    const paths = workerArchivePaths(scope);
    const filePath = join(
      paths.workerArchiveRoot,
      archiveFileName(metadata.documentName, metadata.archivedAt),
    );
    await this.assertArchiveMetadata(paths, metadata);
    const content = await decodeMarkdown(filePath, metadata.byteSize);
    return {
      reference: metadata.archiveReference,
      metadata: { ...metadata },
      markdown: content.markdown,
    };
  }

  async archive(
    scope: ArtifactWorkerScope,
    documents: readonly ArtifactDocumentMetadata[],
    archiveAt: string,
    options: ArtifactArchiveOptions = {},
  ): Promise<ArtifactArchiveResult> {
    const requestedAt = new Date(archiveAt);
    if (!Number.isFinite(requestedAt.getTime())) {
      throw new Error("Artifact archive time is invalid");
    }
    const paths = this.paths(scope);
    await mkdir(paths.workerArchiveRoot, { recursive: true });
    await assertRegularDirectory(paths.workerArchiveRoot, "Artifact archive");
    const archives: ArtifactArchiveMetadata[] = [];
    for (const document of documents) {
      archives.push(
        await this.archiveDocument(
          paths,
          scope,
          document,
          requestedAt,
          options.existingMetadata,
        ),
      );
    }
    await options.persistMetadata?.(archives.map((entry) => ({ ...entry })));
    return {
      metadata: archives,
      archiveAt: archives[0]?.archivedAt ?? archiveAt,
    };
  }

  async removeStaging(scope: ArtifactWorkerScope): Promise<void> {
    const stagingRoot = this.paths(scope).workerStagingRoot;
    try {
      const fileStat = await lstat(stagingRoot);
      if (fileStat.isSymbolicLink()) {
        throw new Error("Worker staging must not be a symbolic link");
      }
      if (!fileStat.isDirectory()) {
        throw new Error("Worker staging must be a directory");
      }
    } catch (error) {
      if (isFileSystemError(error, "ENOENT")) {
        return;
      }
      throw error;
    }
    await rm(stagingRoot, { recursive: true, force: true });
  }

  private async archiveDocument(
    paths: ArtifactStorePaths,
    scope: ArtifactWorkerScope,
    document: ArtifactDocumentMetadata,
    requestedAt: Date,
    existingMetadata: readonly ArtifactArchiveMetadata[] | undefined,
  ): Promise<ArtifactArchiveMetadata> {
    if (
      document.ownerId !== scope.ownerId ||
      document.workerName !== scope.workerName
    ) {
      throw new Error("Artifact metadata is outside the Worker scope");
    }
    assertDocumentMetadata(document);
    const requestedReference = archiveReference(
      scope.workerName,
      document.documentName,
      requestedAt.toISOString(),
    );
    const existing = existingMetadata?.find(
      (entry) =>
        entry.ownerId === scope.ownerId &&
        entry.workerName === scope.workerName &&
        entry.archiveReference === requestedReference,
    );
    if (existing) {
      const sourcePath = join(
        paths.workerSubmittedRoot,
        document.sourceFileName,
      );
      if (
        existing.sourceFileName !== document.sourceFileName ||
        existing.byteSize !== document.byteSize ||
        existing.submittedAt !== document.submittedAt ||
        existing.submittedTurnId !== document.submittedTurnId ||
        (await exists(sourcePath))
      ) {
        throw new Error("Artifact archive reference collision");
      }
      const existingArchivePath = this.archiveFilePath(paths, existing);
      if (await exists(existingArchivePath)) {
        await this.assertArchiveMetadata(paths, existing);
      }
      return { ...existing };
    }

    const archivedAt = requestedAt.toISOString();
    const recovered = await this.recoverExistingArchive(
      paths,
      document,
      scope,
      archivedAt,
    );
    if (recovered) {
      return recovered;
    }

    const sourcePath = join(paths.workerSubmittedRoot, document.sourceFileName);
    const missingArchive = (): ArtifactArchiveMetadata => {
      const { workerId: _workerId, ...archiveDocument } = document;
      return {
        ...archiveDocument,
        archiveReference: archiveReference(
          scope.workerName,
          document.documentName,
          archivedAt,
        ),
        archivedAt,
      };
    };
    if (!(await exists(sourcePath))) {
      return missingArchive();
    }
    await this.assertSubmittedMetadata(paths, document);
    await decodeMarkdown(sourcePath, document.byteSize);
    const fileName = archiveFileName(document.documentName, archivedAt);
    const targetPath = join(paths.workerArchiveRoot, fileName);
    try {
      await moveWithoutOverwrite(
        join(paths.workerSubmittedRoot, document.sourceFileName),
        targetPath,
      );
    } catch (error) {
      if (
        isFileSystemError(error, "EEXIST") ||
        isFileSystemError(error, "ENOENT")
      ) {
        const recovered = await this.recoverExistingArchive(
          paths,
          document,
          scope,
          archivedAt,
        );
        if (recovered) {
          return recovered;
        }
        if (isFileSystemError(error, "ENOENT") && !(await exists(sourcePath))) {
          return missingArchive();
        }
      }
      throw error;
    }
    const { workerId: _workerId, ...archiveDocument } = document;
    return {
      ...archiveDocument,
      archiveReference: archiveReference(
        scope.workerName,
        document.documentName,
        archivedAt,
      ),
      archivedAt,
    };
  }

  private async assertDraftPath(
    stagingRoot: string,
    draftPath: string,
  ): Promise<string> {
    if (!isAbsolute(draftPath)) {
      throw new Error("Artifact draft path must be absolute");
    }
    const resolvedDraftPath = resolve(draftPath);
    assertPathWithin(stagingRoot, resolvedDraftPath, "Artifact draft");
    await assertRegularFile(resolvedDraftPath, "Artifact draft");
    const [realRoot, realDraft] = await Promise.all([
      realpath(stagingRoot),
      realpath(resolvedDraftPath),
    ]);
    assertPathWithin(realRoot, realDraft, "Artifact draft");
    return resolvedDraftPath;
  }

  private async assertSubmittedMetadata(
    paths: ArtifactStorePaths,
    metadata: ArtifactDocumentMetadata,
  ): Promise<void> {
    assertDocumentMetadata(metadata);
    const filePath = join(paths.workerSubmittedRoot, metadata.sourceFileName);
    await assertRegularFile(filePath, "Artifact submitted file");
    const fileStat = await lstat(filePath);
    if (fileStat.size !== metadata.byteSize) {
      throw new Error("Artifact file changed after metadata was recorded");
    }
  }

  private async assertArchiveMetadata(
    paths: ArtifactStorePaths,
    metadata: ArtifactArchiveMetadata,
  ): Promise<void> {
    const filePath = this.archiveFilePath(paths, metadata);
    await assertRegularFile(filePath, "Archived artifact");
    const fileStat = await lstat(filePath);
    if (fileStat.size !== metadata.byteSize) {
      throw new Error("Archived artifact changed after metadata was recorded");
    }
  }

  private archiveFilePath(
    paths: ArtifactStorePaths,
    metadata: ArtifactArchiveMetadata,
  ): string {
    assertDocumentMetadata(metadata);
    const expectedReference = archiveReference(
      metadata.workerName,
      metadata.documentName,
      metadata.archivedAt,
    );
    if (expectedReference !== metadata.archiveReference) {
      throw new Error("Archived artifact reference is invalid");
    }
    const archivedAt = new Date(metadata.archivedAt);
    if (!Number.isFinite(archivedAt.getTime())) {
      throw new Error("Archived artifact time is invalid");
    }
    return join(
      paths.workerArchiveRoot,
      archiveFileName(metadata.documentName, metadata.archivedAt),
    );
  }

  private async recoverExistingArchive(
    paths: ArtifactStorePaths,
    document: ArtifactDocumentMetadata,
    scope: ArtifactWorkerScope,
    archivedAt: string,
  ): Promise<ArtifactArchiveMetadata | undefined> {
    const filePath = join(
      paths.workerArchiveRoot,
      archiveFileName(document.documentName, archivedAt),
    );
    if (!(await exists(filePath))) {
      return undefined;
    }
    const { byteSize } = await decodeMarkdown(filePath, document.byteSize);
    const sourcePath = join(paths.workerSubmittedRoot, document.sourceFileName);
    if (await exists(sourcePath)) {
      if (!(await isSameFile(sourcePath, filePath))) {
        throw new Error(
          "Artifact has both an active file and an archived file",
        );
      }
      await unlink(sourcePath);
    }
    const { workerId: _workerId, ...archiveDocument } = document;
    return {
      ...archiveDocument,
      byteSize,
      archiveReference: archiveReference(
        scope.workerName,
        document.documentName,
        archivedAt,
      ),
      archivedAt,
    };
  }
}

async function assertRegularDirectory(
  directoryPath: string,
  label: string,
): Promise<void> {
  const directoryStat = await lstat(directoryPath);
  if (!directoryStat.isDirectory()) {
    throw new Error(`${label} must be a directory`);
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) {
      return false;
    }
    throw error;
  }
}

async function isSameFile(
  leftPath: string,
  rightPath: string,
): Promise<boolean> {
  try {
    const [left, right] = await Promise.all([
      lstat(leftPath),
      lstat(rightPath),
    ]);
    return left.dev === right.dev && left.ino === right.ino;
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) {
      return false;
    }
    throw error;
  }
}

async function moveWithoutOverwrite(
  sourcePath: string,
  destinationPath: string,
): Promise<void> {
  await assertRegularFile(sourcePath, "Artifact source");
  await mkdir(dirname(destinationPath), { recursive: true });
  await assertRegularDirectory(
    dirname(destinationPath),
    "Artifact destination",
  );
  try {
    await link(sourcePath, destinationPath);
  } catch (error) {
    if (
      !isFileSystemError(error, "EEXIST") ||
      !(await isSameFile(sourcePath, destinationPath))
    ) {
      throw error;
    }
    await unlink(sourcePath);
    return;
  }
  const destinationStat = await lstat(destinationPath);
  if (!destinationStat.isFile()) {
    await unlink(destinationPath);
    throw new Error("Artifact destination must be a regular file");
  }
  try {
    await unlink(sourcePath);
  } catch (error) {
    if (!isFileSystemError(error, "ENOENT")) {
      throw error;
    }
  }
}
