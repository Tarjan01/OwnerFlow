import { describe, expect, test } from "vitest";
import { projectResourcePathFromImageSource } from "./projectImageReference";

describe("project image references", () => {
  const repoPath = "/workspace/game";

  test.each([
    ["assets/gameplay.png", "assets/gameplay.png"],
    ["./assets/gameplay.png", "assets/gameplay.png"],
    ["/workspace/game/assets/gameplay.png", "assets/gameplay.png"],
    ["file:///workspace/game/assets/gameplay.png", "assets/gameplay.png"],
    ["assets/game%20play.png", "assets/game play.png"],
  ])("resolves project-local image source %s", (source, path) => {
    expect(projectResourcePathFromImageSource(source, repoPath)).toBe(path);
  });

  test.each([
    "https://example.com/image.png",
    "file:///tmp/image.png",
    "../outside.png",
    "/workspace/other/image.png",
    "//example.com/image.png",
    "assets/%2e%2e/outside.png",
  ])("rejects image source outside the repository %s", (source) => {
    expect(projectResourcePathFromImageSource(source, repoPath)).toBeNull();
  });
});
