import { afterEach, expect, test, vi } from "vitest";
import {
  fetchProjectResourceContent,
  fetchProjectResourceListing,
} from "./coordinator";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("requests a shallow listing with a URL encoded relative path", async () => {
  const response = {
    ok: true,
    json: async () => ({ path: "docs", entries: [] }),
  };
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);

  await expect(
    fetchProjectResourceListing("project/1", "docs"),
  ).resolves.toEqual({ path: "docs", entries: [] });
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/projects/project%2F1/resources?path=docs",
    {
      headers: { "x-ownerflow-activity-details": "lazy" },
      signal: undefined,
    },
  );
});

test("returns confirmation JSON or the original Blob for content reads", async () => {
  const blob = new Blob(["# Notes\n"], { type: "text/markdown" });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      headers: { get: () => "application/json; charset=utf-8" },
      json: async () => ({
        confirmationRequired: true,
        path: "large.md",
        sizeBytes: 1_000_001,
        modifiedAt: "2026-12-22T10:11:12.000Z",
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      headers: {
        get: (name: string) =>
          name === "last-modified"
            ? "Tue, 22 Dec 2026 10:11:12 GMT"
            : "text/markdown",
      },
      blob: async () => blob,
    });
  vi.stubGlobal("fetch", fetchMock);

  await expect(
    fetchProjectResourceContent("project-1", { path: "large.md" }),
  ).resolves.toEqual({
    kind: "confirmation-required",
    confirmation: {
      confirmationRequired: true,
      path: "large.md",
      sizeBytes: 1_000_001,
      modifiedAt: "2026-12-22T10:11:12.000Z",
    },
  });
  await expect(
    fetchProjectResourceContent("project-1", {
      path: "large.md",
      confirmedSizeBytes: 1_000_001,
    }),
  ).resolves.toEqual({
    kind: "content",
    blob,
    modifiedAt: "2026-12-22T10:11:12.000Z",
  });
  expect(fetchMock).toHaveBeenLastCalledWith(
    "/api/projects/project-1/resources/content?path=large.md&confirmedSizeBytes=1000001",
    { headers: { "x-ownerflow-activity-details": "lazy" } },
  );

  const image = new Blob(["image"], { type: "image/png" });
  fetchMock.mockResolvedValueOnce({
    ok: true,
    headers: { get: () => "image/png" },
    blob: async () => image,
  });
  await expect(
    fetchProjectResourceContent("project-1", { path: "/tmp/details.png" }),
  ).resolves.toEqual({ kind: "content", blob: image });
  expect(fetchMock).toHaveBeenLastCalledWith(
    "/api/projects/project-1/resources/image?path=%2Ftmp%2Fdetails.png",
    { headers: { "x-ownerflow-activity-details": "lazy" } },
  );
});
