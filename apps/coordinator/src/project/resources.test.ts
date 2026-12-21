import { mkdtemp, mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PROJECT_RESOURCE_CONFIRMATION_THRESHOLD_BYTES } from "@ownerflow/shared";
import {
  listProjectResources,
  ProjectResourceError,
  readProjectResource,
} from "./resources";

let root: string;
let outside: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ownerflow-project-resources-"));
  outside = await mkdtemp(
    join(tmpdir(), "ownerflow-project-resources-outside-"),
  );
});

afterEach(async () => {
  await Promise.all([
    rm(root, { recursive: true, force: true }),
    rm(outside, { recursive: true, force: true }),
  ]);
});

describe("project resource listing", () => {
  test("returns immediate metadata, lists other dot entries, and hides .git", async () => {
    await mkdir(join(root, "nested"));
    await mkdir(join(root, ".hidden-dir"));
    await mkdir(join(root, ".git"));
    await mkdir(join(root, "nested", "deeper"));
    await writeFile(join(root, "notes.md"), "# Notes\n");
    await writeFile(join(root, ".hidden-file"), "private");
    await writeFile(join(root, "nested", "child.png"), Buffer.from([1, 2, 3]));
    await writeFile(join(root, "nested", "deeper", "leaf.md"), "leaf");
    await writeFile(join(root, ".git", "config"), "hidden");

    const listing = await listProjectResources(root);

    expect(listing.path).toBe("");
    expect(listing.entries.map(({ name }) => name)).toEqual([
      ".hidden-dir",
      ".hidden-file",
      "nested",
      "notes.md",
    ]);
    expect(listing.entries.find(({ name }) => name === "nested")).toEqual({
      kind: "directory",
      name: "nested",
      path: "nested",
    });
    expect(listing.entries.find(({ name }) => name === "notes.md")).toEqual({
      kind: "file",
      name: "notes.md",
      path: "notes.md",
      sizeBytes: Buffer.byteLength("# Notes\n"),
      modifiedAt: (await stat(join(root, "notes.md"))).mtime.toISOString(),
    });

    const nested = await listProjectResources(root, "nested");
    expect(nested.entries.map(({ name }) => name)).toEqual([
      "child.png",
      "deeper",
    ]);
    expect(nested.entries.find(({ name }) => name === "deeper")).toMatchObject({
      kind: "directory",
      path: "nested/deeper",
    });
  });

  test("lists regular files using metadata only", async () => {
    const files = ["document.pdf", "image.png", "notes.txt", "readme.MD"];
    await Promise.all(
      files.map((name) => writeFile(join(root, name), "entry")),
    );
    const listing = await listProjectResources(root);
    expect(listing.entries).toHaveLength(files.length);
    expect(listing.entries).toEqual(
      await Promise.all(
        files.map(async (name) => ({
          kind: "file",
          name,
          path: name,
          sizeBytes: 5,
          modifiedAt: (await stat(join(root, name))).mtime.toISOString(),
        })),
      ),
    );
  });

  test("does not list symlink or non-regular entries", async () => {
    await writeFile(join(outside, "external.md"), "outside");
    await symlink(join(outside, "external.md"), join(root, "external.md"));
    await symlink(outside, join(root, "linked-directory"));

    const listing = await listProjectResources(root);
    expect(listing.entries).toEqual([]);
  });

  test.each([
    "../outside.md",
    "/etc/passwd",
    "nested/../outside.md",
    "nested/D:/outside.md",
    "nested/C:relative.md",
    ".git/config",
  ])("rejects unsafe listing paths: %s", async (path) => {
    await expect(listProjectResources(root, path)).rejects.toMatchObject({
      name: "ProjectResourceError",
      code: "invalid-path",
    } satisfies Partial<ProjectResourceError>);
  });
});

describe("project resource content reads", () => {
  test("reads supported Markdown and image bytes and refuses unsupported content", async () => {
    const markdown = Buffer.from("# Content\n", "utf8");
    const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    await writeFile(join(root, "readme.md"), markdown);
    await writeFile(join(root, "image.png"), image);
    await writeFile(join(root, "notes.txt"), Buffer.from([0, 1, 2, 3]));

    const markdownResult = await readProjectResource(root, {
      path: "readme.md",
    });
    expect(markdownResult).toMatchObject({
      kind: "content",
      metadata: {
        path: "readme.md",
        sizeBytes: markdown.length,
        mediaType: "text/markdown",
        modifiedAt: (await stat(join(root, "readme.md"))).mtime.toISOString(),
      },
    });
    if (markdownResult.kind === "content") {
      expect(markdownResult.bytes.equals(markdown)).toBe(true);
    }

    const imageResult = await readProjectResource(root, { path: "image.png" });
    expect(imageResult).toMatchObject({
      kind: "content",
      metadata: { mediaType: "image/png" },
    });
    if (imageResult.kind === "content") {
      expect(imageResult.bytes.equals(image)).toBe(true);
    }

    await expect(
      readProjectResource(root, { path: "notes.txt" }),
    ).rejects.toMatchObject({ code: "unsupported" });
  });

  test("classifies raster signatures and validates UTF-8 text before MIME selection", async () => {
    const fixtures: Array<[string, Buffer, string, string]> = [
      [
        "image.png",
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        "image/png",
        "image",
      ],
      [
        "image.jpg",
        Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        "image/jpeg",
        "image",
      ],
      ["image.gif", Buffer.from("GIF89a"), "image/gif", "image"],
      [
        "image.webp",
        Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBP"),
        "image/webp",
        "image",
      ],
      ["data.json", Buffer.from('{"ok": true}\n'), "text/plain", "text"],
      ["main.ts", Buffer.from("const answer = 42;\n"), "text/plain", "text"],
      [
        "LICENSE",
        Buffer.from("Permission is hereby granted.\n"),
        "text/plain",
        "text",
      ],
      [
        "notes.png",
        Buffer.from("This is still UTF-8 text.\n"),
        "text/plain",
        "text",
      ],
      ["broken.png", Buffer.from([0, 1, 2, 3]), "", "unsupported"],
      ["broken.txt", Buffer.from([0xff, 0xfe, 0xfd]), "", "unsupported"],
    ];
    await Promise.all(
      fixtures.map(([name, bytes]) => writeFile(join(root, name), bytes)),
    );

    for (const [name, bytes, mediaType, kind] of fixtures) {
      if (kind === "unsupported") {
        await expect(
          readProjectResource(root, { path: name }),
        ).rejects.toMatchObject({
          code: "unsupported",
        });
        continue;
      }
      const result = await readProjectResource(root, { path: name });
      expect(result).toMatchObject({
        kind: "content",
        metadata: { mediaType },
      });
      if (result.kind === "content")
        expect(result.bytes.equals(bytes)).toBe(true);
    }

    await writeFile(
      join(root, "markdown.md"),
      "| Name | Value |\n| --- | --- |\n| answer | 42 |\n",
    );
    expect(
      await readProjectResource(root, { path: "markdown.md" }),
    ).toMatchObject({
      kind: "content",
      metadata: { mediaType: "text/markdown" },
    });
    await writeFile(
      join(root, "binary.md"),
      Buffer.from([0x23, 0x20, 0x00, 0xff]),
    );
    await expect(
      readProjectResource(root, { path: "binary.md" }),
    ).rejects.toMatchObject({ code: "unsupported" });
  });

  test("uses the exact 1,000,000 byte confirmation boundary", async () => {
    const threshold = PROJECT_RESOURCE_CONFIRMATION_THRESHOLD_BYTES;
    expect(threshold).toBe(1_000_000);
    await writeFile(join(root, "at-limit.md"), Buffer.alloc(threshold, 65));
    await writeFile(
      join(root, "over-limit.png"),
      Buffer.alloc(threshold + 1, 66),
    );

    const atLimit = await readProjectResource(root, { path: "at-limit.md" });
    expect(atLimit.kind).toBe("content");
    if (atLimit.kind === "content") {
      expect(atLimit.bytes).toHaveLength(threshold);
    }

    const unconfirmed = await readProjectResource(root, {
      path: "over-limit.png",
    });
    expect(unconfirmed).toEqual({
      kind: "confirmation-required",
      confirmation: {
        confirmationRequired: true,
        path: "over-limit.png",
        sizeBytes: threshold + 1,
        modifiedAt: (
          await stat(join(root, "over-limit.png"))
        ).mtime.toISOString(),
      },
    });

    const mismatched = await readProjectResource(root, {
      path: "over-limit.png",
      confirmedSizeBytes: threshold,
    });
    expect(mismatched).toMatchObject({
      kind: "confirmation-required",
      confirmation: { sizeBytes: threshold + 1 },
    });

    const confirmed = await readProjectResource(root, {
      path: "over-limit.png",
      confirmedSizeBytes: threshold + 1,
    });
    expect(confirmed.kind).toBe("content");
    if (confirmed.kind === "content") {
      expect(confirmed.bytes).toHaveLength(threshold + 1);
      expect(confirmed.metadata.sizeBytes).toBe(threshold + 1);
    }
  });

  test("rechecks the current size before honoring a prior confirmation", async () => {
    const path = join(root, "mutable.md");
    await writeFile(
      path,
      Buffer.alloc(PROJECT_RESOURCE_CONFIRMATION_THRESHOLD_BYTES + 1, 65),
    );
    const first = await readProjectResource(root, { path: "mutable.md" });
    expect(first.kind).toBe("confirmation-required");

    await writeFile(
      path,
      Buffer.alloc(PROJECT_RESOURCE_CONFIRMATION_THRESHOLD_BYTES + 2, 66),
    );
    const changed = await readProjectResource(root, {
      path: "mutable.md",
      confirmedSizeBytes: PROJECT_RESOURCE_CONFIRMATION_THRESHOLD_BYTES + 1,
    });
    expect(changed).toMatchObject({
      kind: "confirmation-required",
      confirmation: {
        sizeBytes: PROJECT_RESOURCE_CONFIRMATION_THRESHOLD_BYTES + 2,
      },
    });
  });

  test("rejects direct traversal, symlink, and non-regular content paths", async () => {
    await mkdir(join(root, "folder"));
    await writeFile(join(outside, "secret.md"), "outside root");
    await symlink(join(outside, "secret.md"), join(root, "linked.md"));
    await symlink(outside, join(root, "linked-directory"));

    await expect(
      readProjectResource(root, { path: "../outside.md" }),
    ).rejects.toMatchObject({ code: "invalid-path" });
    await expect(
      readProjectResource(root, { path: ".git/config" }),
    ).rejects.toMatchObject({ code: "invalid-path" });
    await expect(
      readProjectResource(root, { path: "linked.md" }),
    ).rejects.toMatchObject({ code: "invalid-path" });
    await expect(
      readProjectResource(root, { path: "linked-directory/secret.md" }),
    ).rejects.toMatchObject({ code: "invalid-path" });
    await expect(
      readProjectResource(root, { path: "folder" }),
    ).rejects.toMatchObject({ code: "invalid-path" });
  });
});
