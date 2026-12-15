import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test } from "vitest";
import { renderSingleMessageInput } from "./render";
import {
  buildMessageAppServerInput,
  MAX_MESSAGE_IMAGE_BYTES,
  MessageAttachmentStore,
  MessageImageStoreError,
  shiftMessageImageReferences,
} from "./attachments";

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const imageReference = {
  id: "image-a",
  placeholder: "[Image #1]",
  start: 0,
  end: "[Image #1]".length,
};
let root: string | undefined;

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true });
    root = undefined;
  }
});

test("stages, promotes, and reads supported images by conversation and safe ID", async () => {
  root = await mkdtemp(join(tmpdir(), "ownerflow-message-images-"));
  const store = new MessageAttachmentStore(root);
  const saved = await store.saveDraft("conversation-a", "image-a", png);

  expect(saved).toEqual({
    id: "image-a",
    mediaType: "image/png",
    byteSize: png.byteLength,
  });
  const draft = await store.readDraft("conversation-a", "image-a");
  expect(draft.bytes).toEqual(png);
  expect(store.idFromAppServerPath(draft.path)).toBeUndefined();
  await expect(
    store.resolveHistory("conversation-a", "image-a"),
  ).rejects.toMatchObject({ code: "not-found" });

  const image = await store.promote("conversation-a", "image-a");
  expect(image.path).toContain("message-images");
  expect(store.idFromAppServerPath(image.path)).toBe("image-a");
  expect((await store.readHistory("conversation-a", "image-a")).bytes).toEqual(
    png,
  );
  expect((await store.readDraft("conversation-a", "image-a")).bytes).toEqual(
    png,
  );
  await store.promote("conversation-a", "image-a");
  await store.removeDraft("conversation-a", "image-a");
  await expect(
    store.resolveDraft("conversation-a", "image-a"),
  ).rejects.toMatchObject({
    code: "not-found",
  });
  await expect(
    store.saveDraft("conversation-a", "image-a", png),
  ).resolves.toEqual(saved);
  await expect(
    store.resolveDraft("conversation-a", "image-a"),
  ).rejects.toMatchObject({
    code: "not-found",
  });
  expect(store.idFromAppServerPath(draft.path)).toBeUndefined();
  await expect(
    store.saveDraft(
      "conversation-a",
      "image-a",
      Buffer.concat([png, Buffer.from([1])]),
    ),
  ).rejects.toThrow("Message image ID already contains different data");

  const restartedStore = new MessageAttachmentStore(root);
  expect(
    (await restartedStore.read("conversation-a", "image-a")).bytes,
  ).toEqual(png);
  await expect(
    store.resolveHistory("conversation-b", "image-a"),
  ).rejects.toMatchObject({
    code: "not-found",
  });
  await expect(
    store.saveDraft("conversation-a", "../image", png),
  ).rejects.toMatchObject({
    code: "invalid",
  });
});

test("startup cleanup removes drafts and preserves history images", async () => {
  root = await mkdtemp(join(tmpdir(), "ownerflow-message-images-"));
  const store = new MessageAttachmentStore(root);
  await store.saveDraft("conversation-a", "draft-image", png);
  await store.saveDraft("conversation-a", "history-image", png);
  await store.promote("conversation-a", "history-image");

  await store.cleanupDrafts();

  await expect(
    store.resolveDraft("conversation-a", "draft-image"),
  ).rejects.toMatchObject({
    code: "not-found",
  });
  expect(
    (await store.readHistory("conversation-a", "history-image")).bytes,
  ).toEqual(png);
});

test("rejects unsupported and over-limit image bytes", async () => {
  root = await mkdtemp(join(tmpdir(), "ownerflow-message-images-"));
  const store = new MessageAttachmentStore(root);

  await expect(
    store.saveDraft("conversation-a", "unsupported", Buffer.from("no")),
  ).rejects.toMatchObject({
    code: "unsupported",
  });
  await expect(
    store.saveDraft(
      "conversation-a",
      "too-large",
      Buffer.alloc(MAX_MESSAGE_IMAGE_BYTES + 1),
    ),
  ).rejects.toMatchObject({ code: "too-large" });
});

test("builds text and localImage inputs with byte ranges shifted for sender prefixes", async () => {
  const body = "café [Image #1] after";
  const start = body.indexOf("[Image #1]");
  const reference = {
    id: "image-a",
    placeholder: "[Image #1]",
    start,
    end: start + "[Image #1]".length,
  };
  const renderedBody = renderSingleMessageInput(body, {
    kind: "owner",
    name: "Ada",
  });
  const shifted = shiftMessageImageReferences(body, renderedBody, [reference]);
  const imagePath = "/ownerflow-data/message-images/conversation-hash/image-a";
  const input = await buildMessageAppServerInput({
    body: renderedBody,
    inlineImages: shifted,
    resolveImage: async (id) => ({
      id,
      path: imagePath,
      mediaType: "image/png",
      byteSize: png.byteLength,
    }),
  });

  expect(input).toEqual([
    {
      type: "text",
      text: renderedBody.slice(0, reference.end + "Owner Ada: ".length),
      text_elements: [
        {
          byteRange: {
            start: Buffer.byteLength(renderedBody.slice(0, shifted![0]!.start)),
            end: Buffer.byteLength(renderedBody.slice(0, shifted![0]!.end)),
          },
          placeholder: reference.placeholder,
        },
      ],
    },
    { type: "localImage", path: imagePath },
    { type: "text", text: " after", text_elements: [] },
  ]);
});

test("enforces the total message limit across image references", async () => {
  const body = "[Image #1][Image #2]";
  const refs = [
    { id: "image-a", placeholder: "[Image #1]", start: 0, end: 10 },
    { id: "image-b", placeholder: "[Image #2]", start: 10, end: 20 },
  ];
  await expect(
    buildMessageAppServerInput({
      body,
      inlineImages: refs,
      resolveImage: async (id) => ({
        id,
        path: "/ownerflow-data/message-images/conversation-hash/" + id,
        mediaType: "image/png",
        byteSize: MAX_MESSAGE_IMAGE_BYTES / 2 + 1,
      }),
    }),
  ).rejects.toMatchObject({
    code: "too-large",
  } satisfies Partial<MessageImageStoreError>);
});

test("rejects image refs that do not match body markers", async () => {
  await expect(
    buildMessageAppServerInput({
      body: "No image marker",
      inlineImages: [{ ...imageReference, start: 0, end: 10 }],
      resolveImage: async (id) => ({
        id,
        path: "/ownerflow-data/message-images/conversation-hash/" + id,
        mediaType: "image/png",
        byteSize: png.byteLength,
      }),
    }),
  ).rejects.toMatchObject({ code: "invalid" });
});
