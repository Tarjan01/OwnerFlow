import { afterEach, expect, test, vi } from "vitest";
import {
  APPEARANCE_STORAGE_KEY,
  applyAppearanceTheme,
  invertHslLightness,
  parseAppearancePreference,
  readAppearancePreference,
  resolveAppearance,
  writeAppearancePreference,
} from "./appearance";

afterEach(() => {
  vi.restoreAllMocks();
});

test("defaults invalid or absent browser preferences to System and persists choices", () => {
  expect(parseAppearancePreference(null)).toBe("system");
  expect(parseAppearancePreference("invalid")).toBe("system");
  localStorage.removeItem(APPEARANCE_STORAGE_KEY);
  expect(readAppearancePreference()).toBe("system");

  writeAppearancePreference("dark");
  expect(readAppearancePreference()).toBe("dark");
});

test("resolves System to the operating system appearance", () => {
  expect(resolveAppearance("system", false)).toBe("light");
  expect(resolveAppearance("system", true)).toBe("dark");
  expect(resolveAppearance("light", true)).toBe("light");
  expect(resolveAppearance("dark", false)).toBe("dark");
});

test("inverts HSL lightness while preserving hue, saturation, and alpha", () => {
  expect(invertHslLightness("#000000")).toBe("#ffffff");
  expect(invertHslLightness("#ffffff")).toBe("#000000");
  expect(invertHslLightness("#808080")).toBe("#7f7f7f");
  expect(invertHslLightness("#336699")).toBe("#6699cc");
  expect(invertHslLightness("#808181")).toBe("#7e7f7f");
  expect(invertHslLightness("rgb(17 24 39 / 14%)")).toMatch(
    /^rgba\(\d+, \d+, \d+, 0\.14\)$/,
  );
});

test("applies a resolved theme to the root and its custom colors", () => {
  const root = document.documentElement;
  applyAppearanceTheme(root, "dark");

  expect(root.dataset.theme).toBe("dark");
  expect(root.style.colorScheme).toBe("dark");
  expect(root.style.getPropertyValue("--surface")).toBe("#000000");
  expect(root.style.getPropertyValue("--typography-medium-text")).toBe(
    "#ffffff",
  );

  applyAppearanceTheme(root, "light");
  expect(root.dataset.theme).toBe("light");
  expect(root.style.colorScheme).toBe("light");
  expect(root.style.getPropertyValue("--surface")).toBe("#ffffff");
});

test("uses separated light backgrounds and their generated dark counterparts", () => {
  const root = document.documentElement;

  applyAppearanceTheme(root, "light");
  expect(root.style.getPropertyValue("--page-background")).toBe("#e3e8ed");
  expect(root.style.getPropertyValue("--surface-muted")).toBe("#ebedf2");
  expect(root.style.getPropertyValue("--surface-strong")).toBe("#d5dde4");
  expect(root.style.getPropertyValue("--message-user-background")).toBe(
    "#ccddff",
  );
  expect(
    root.style.getPropertyValue("--message-agent-current-background"),
  ).toBe("#e6efe9");
  expect(root.style.getPropertyValue("--message-agent-other-background")).toBe(
    "#ffe8c2",
  );
  expect(root.style.getPropertyValue("--surface-diff-added")).toBe(
    "rgb(222 237 229)",
  );
  expect(root.style.getPropertyValue("--surface-diff-deleted")).toBe(
    "rgb(243 218 217)",
  );

  applyAppearanceTheme(root, "dark");
  expect(root.style.getPropertyValue("--surface")).toBe("#000000");
  expect(root.style.getPropertyValue("--page-background")).toBe("#12171c");
  expect(root.style.getPropertyValue("--surface-muted")).toBe("#0d0f14");
  expect(root.style.getPropertyValue("--surface-strong")).toBe("#1b232a");
  expect(root.style.getPropertyValue("--message-user-background")).toBe(
    "#001133",
  );
  expect(root.style.getPropertyValue("--surface-diff-added")).toBe("#122119");
  expect(root.style.getPropertyValue("--surface-diff-deleted")).toBe("#260d0c");
});
