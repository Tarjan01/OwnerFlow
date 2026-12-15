import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, relative, resolve, sep, join } from "node:path";
import {
  MESSAGE_IMAGE_MAX_BYTES,
  type MessageImageAttachmentReference,
} from "@ownerflow/shared";
import { rasterImageMediaType } from "../project/imageMediaType";
import { getOwnerFlowDataDir } from "../storage/persistence";

export const MAX_MESSAGE_IMAGE_BYTES = MESSAGE_IMAGE_MAX_BYTES;

export interface StoredMessageImage {
  id: string;
  path: string;
  mediaType: string;
  byteSize: number;
}

export class MessageImageStoreError extends Error {
  constructor(
    readonly code: "invalid" | "too-large" | "unsupported" | "not-found",
    message: string,
  ) {
    super(message);
  }
}

export class MessageAttachmentStore {
  private readonly historyRoot: string;
  private readonly draftRoot: string;

  constructor(dataRoot = getOwnerFlowDataDir()) {
    this.historyRoot = resolve(dataRoot, "message-images");
    this.draftRoot = resolve(dataRoot, "message-image-drafts");
  }

  async saveDraft(
    conversationId: string,
    id: string,
    bytes: Buffer,
  ): Promise<Omit<StoredMessageImage, "path">> {
    this.assertId(id);
    const mediaType = this.mediaType(bytes);
    const historyPath = join(
      this.conversationDirectory(this.historyRoot, conversationId),
      id,
    );
    try {
      const existingHistory = await readFile(historyPath);
      if (!existingHistory.equals(bytes)) {
        throw new Error("Message image ID already contains different data");
      }
      return { id, mediaType, byteSize: bytes.byteLength };
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    const directory = this.conversationDirectory(
      this.draftRoot,
      conversationId,
    );
    const path = join(directory, id);
    await mkdir(directory, { recursive: true, mode: 0o700 });

    try {
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (!isAlreadyExists(error)) {
        throw error;
      }
      const existing = await readFile(path);
      if (!existing.equals(bytes)) {
        throw new Error("Message image ID already contains different data");
      }
    }

    return { id, mediaType, byteSize: bytes.byteLength };
  }

  async resolve(
    conversationId: string,
    id: string,
  ): Promise<StoredMessageImage> {
    return this.resolveHistory(conversationId, id);
  }

  async resolveHistory(
    conversationId: string,
    id: string,
  ): Promise<StoredMessageImage> {
    return this.resolveFrom(this.historyRoot, conversationId, id);
  }

  async resolveDraft(
    conversationId: string,
    id: string,
  ): Promise<StoredMessageImage> {
    return this.resolveFrom(this.draftRoot, conversationId, id);
  }

  private async resolveFrom(
    root: string,
    conversationId: string,
    id: string,
  ): Promise<StoredMessageImage> {
    this.assertId(id);
    const path = join(this.conversationDirectory(root, conversationId), id);
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if (isNotFound(error)) {
        throw new MessageImageStoreError(
          "not-found",
          "Message image not found",
        );
      }
      throw error;
    }
    return {
      id,
      path,
      mediaType: this.mediaType(bytes),
      byteSize: bytes.byteLength,
    };
  }

  async read(
    conversationId: string,
    id: string,
  ): Promise<StoredMessageImage & { bytes: Buffer }> {
    return this.readHistory(conversationId, id);
  }

  async readHistory(
    conversationId: string,
    id: string,
  ): Promise<StoredMessageImage & { bytes: Buffer }> {
    const image = await this.resolveHistory(conversationId, id);
    return { ...image, bytes: await readFile(image.path) };
  }

  async readDraft(
    conversationId: string,
    id: string,
  ): Promise<StoredMessageImage & { bytes: Buffer }> {
    const image = await this.resolveDraft(conversationId, id);
    return { ...image, bytes: await readFile(image.path) };
  }

  async promote(
    conversationId: string,
    id: string,
  ): Promise<StoredMessageImage> {
    this.assertId(id);
    const draftPath = join(
      this.conversationDirectory(this.draftRoot, conversationId),
      id,
    );
    const historyPath = join(
      this.conversationDirectory(this.historyRoot, conversationId),
      id,
    );
    let draftBytes: Buffer | undefined;
    try {
      draftBytes = await readFile(draftPath);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }

    if (!draftBytes) {
      return this.resolveHistory(conversationId, id);
    }
    const mediaType = this.mediaType(draftBytes);
    await mkdir(this.conversationDirectory(this.historyRoot, conversationId), {
      recursive: true,
      mode: 0o700,
    });
    try {
      await copyFile(draftPath, historyPath, constants.COPYFILE_EXCL);
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      const existing = await readFile(historyPath);
      if (!existing.equals(draftBytes)) {
        throw new Error("Message image ID already contains different data");
      }
    }
    return {
      id,
      path: historyPath,
      mediaType,
      byteSize: draftBytes.byteLength,
    };
  }

  async cleanupDrafts(): Promise<void> {
    await rm(this.draftRoot, { recursive: true, force: true });
  }

  async removeDraft(conversationId: string, id: string): Promise<void> {
    this.assertId(id);
    await rm(
      join(this.conversationDirectory(this.draftRoot, conversationId), id),
      { force: true },
    );
  }

  idFromAppServerPath(path: string): string | undefined {
    if (!isAbsolute(path)) {
      return undefined;
    }
    const relativePath = relative(this.historyRoot, resolve(path));
    if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
      return undefined;
    }
    const parts = relativePath.split(sep);
    const id = parts.at(-1);
    if (parts.length !== 2 || !id || !isMessageImageId(id)) {
      return undefined;
    }
    return id;
  }

  private conversationDirectory(root: string, conversationId: string): string {
    const key = createHash("sha256").update(conversationId).digest("hex");
    return join(root, key);
  }

  private assertId(id: string): void {
    if (!isMessageImageId(id)) {
      throw new MessageImageStoreError(
        "invalid",
        "Message image ID is invalid",
      );
    }
  }

  private mediaType(bytes: Buffer): string {
    if (bytes.byteLength === 0) {
      throw new MessageImageStoreError("invalid", "Message image is empty");
    }
    if (bytes.byteLength > MAX_MESSAGE_IMAGE_BYTES) {
      throw new MessageImageStoreError(
        "too-large",
        "Message image exceeds the 24 MiB limit",
      );
    }
    const mediaType = rasterImageMediaType(bytes);
    if (!mediaType) {
      throw new MessageImageStoreError(
        "unsupported",
        "Message image must be PNG, JPEG, GIF, or WebP",
      );
    }
    return mediaType;
  }
}

export async function validateMessageImageReferences(input: {
  body: string;
  inlineImages?: readonly MessageImageAttachmentReference[];
  resolveImage: (id: string) => Promise<StoredMessageImage>;
}): Promise<StoredMessageImage[]> {
  const refs = [...(input.inlineImages ?? [])].sort(
    (left, right) => left.start - right.start,
  );
  const ids = new Set<string>();
  const images: StoredMessageImage[] = [];
  let cursor = 0;
  let totalBytes = 0;

  for (const ref of refs) {
    if (
      !isMessageImageId(ref.id) ||
      ids.has(ref.id) ||
      typeof ref.placeholder !== "string" ||
      !Number.isInteger(ref.start) ||
      !Number.isInteger(ref.end) ||
      ref.start < cursor ||
      ref.end <= ref.start ||
      ref.end > input.body.length ||
      input.body.slice(ref.start, ref.end) !== ref.placeholder
    ) {
      throw new MessageImageStoreError(
        "invalid",
        "Message image reference does not match its text marker",
      );
    }
    ids.add(ref.id);

    const image = await input.resolveImage(ref.id);
    totalBytes += image.byteSize;
    if (totalBytes > MAX_MESSAGE_IMAGE_BYTES) {
      throw new MessageImageStoreError(
        "too-large",
        "Message images exceed the 24 MiB total limit",
      );
    }
    images.push(image);
    cursor = ref.end;
  }

  return images;
}

export async function buildMessageAppServerInput(input: {
  body: string;
  inlineImages?: readonly MessageImageAttachmentReference[];
  resolveImage: (id: string) => Promise<StoredMessageImage>;
}): Promise<Record<string, unknown>[]> {
  const refs = [...(input.inlineImages ?? [])].sort(
    (left, right) => left.start - right.start,
  );
  if (refs.length === 0) {
    return [{ type: "text", text: input.body, text_elements: [] }];
  }

  const images = await validateMessageImageReferences(input);
  const result: Record<string, unknown>[] = [];
  let cursor = 0;
  for (const [index, ref] of refs.entries()) {
    const text = input.body.slice(cursor, ref.end);
    const markerStart = Buffer.byteLength(input.body.slice(cursor, ref.start));
    const markerEnd = Buffer.byteLength(text);
    result.push({
      type: "text",
      text,
      text_elements: [
        {
          byteRange: { start: markerStart, end: markerEnd },
          placeholder: ref.placeholder,
        },
      ],
    });

    const image = images[index];
    if (!image) throw new Error("Message image resolution is incomplete");
    result.push({ type: "localImage", path: image.path });
    cursor = ref.end;
  }

  if (cursor < input.body.length) {
    result.push({
      type: "text",
      text: input.body.slice(cursor),
      text_elements: [],
    });
  }
  return result;
}

export function shiftMessageImageReferences(
  body: string,
  renderedBody: string,
  refs: readonly MessageImageAttachmentReference[] | undefined,
): MessageImageAttachmentReference[] | undefined {
  if (!refs?.length) {
    return undefined;
  }
  const prefixLength = renderedBody.length - body.length;
  if (prefixLength < 0 || !renderedBody.endsWith(body)) {
    throw new Error("Rendered message body does not preserve image markers");
  }
  return refs.map((ref) => ({
    ...ref,
    start: ref.start + prefixLength,
    end: ref.end + prefixLength,
  }));
}

export function messageImageIdFromStoredPath(path: string): string | undefined {
  return new MessageAttachmentStore().idFromAppServerPath(path);
}

function isMessageImageId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "EEXIST"
  );
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
