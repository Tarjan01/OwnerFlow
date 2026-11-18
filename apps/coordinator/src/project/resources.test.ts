import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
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
      previewKind: "markdown",
      mediaType: "text/markdown",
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

  test("classifies only the confirmed Markdown and raster formats for preview", async () => {
    const files = [
      ["readme.MD", "markdown", "text/markdown"],
      ["guide.markdown", "markdown", "text/markdown"],
      ["image.png", "image", "image/png"],
      ["image.jpg", "image", "image/jpeg"],
      ["image.jpeg", "image", "image/jpeg"],
      ["image.gif", "image", "image/gif"],
      ["image.webp", "image", "image/webp"],
      ["notes.txt", "unsupported", undefined],
      ["page.html", "unsupported", undefined],
      ["document.pdf", "unsupported", undefined],
    ] as const;
    await Promise.all(
      files.map(([name]) => writeFile(join(root, name), "entry")),
    );

    const listing = await listProjectResources(root);
    expect(listing.entries).toHaveLength(files.length);
    for (const [name, previewKind, mediaType] of files) {
      const entry = listing.entries.find(
        (candidate) => candidate.name === name,
      );
      expect(entry).toMatchObject({
        kind: "file",
        previewKind,
        ...(mediaType ? { mediaType } : {}),
      });
    }
    expect(
      listing.entries.find(({ name }) => name === "notes.txt"),
    ).not.toHaveProperty("mediaType");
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
    await writeFile(join(root, "notes.txt"), "not previewable");

    const markdownResult = await readProjectResource(root, {
      path: "readme.md",
    });
    expect(markdownResult).toMatchObject({
      kind: "content",
      metadata: {
        path: "readme.md",
        sizeBytes: markdown.length,
        previewKind: "markdown",
        mediaType: "text/markdown",
      },
    });
    if (markdownResult.kind === "content") {
      expect(markdownResult.bytes.equals(markdown)).toBe(true);
    }

    const imageResult = await readProjectResource(root, { path: "image.png" });
    expect(imageResult).toMatchObject({
      kind: "content",
      metadata: { previewKind: "image", mediaType: "image/png" },
    });
    if (imageResult.kind === "content") {
      expect(imageResult.bytes.equals(image)).toBe(true);
    }

    await expect(
      readProjectResource(root, { path: "notes.txt" }),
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
