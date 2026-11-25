import { describe, expect, test } from "vitest";
import { imageReferencePath } from "./projectImageReference";

describe("conversation image references", () => {
  test.each([
    ["assets/gameplay.png", "assets/gameplay.png"],
    ["./assets/gameplay.png", "assets/gameplay.png"],
    [
      "/workspace/game/assets/gameplay.png",
      "/workspace/game/assets/gameplay.png",
    ],
    ["file:///tmp/game%20play.png", "/tmp/game play.png"],
    ["/tmp/codex/gameplay.png", "/tmp/codex/gameplay.png"],
    ["file:///C:/Users/Images/gameplay.png", "C:/Users/Images/gameplay.png"],
    ["assets/game%20play.png", "assets/game play.png"],
  ])("resolves local image source %s", (source, path) => {
    expect(imageReferencePath(source)).toBe(path);
  });

  test.each([
    "https://example.com/image.png",
    "file://example.com/image.png",
    "../outside.png",
    "//example.com/image.png",
    "assets/%2e%2e/outside.png",
  ])("rejects a non-local or invalid relative image source %s", (source) => {
    expect(imageReferencePath(source)).toBeNull();
  });
});
