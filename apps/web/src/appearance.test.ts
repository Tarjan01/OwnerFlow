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
