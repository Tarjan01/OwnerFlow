export type AppearancePreference = "system" | "light" | "dark";
export type ResolvedAppearance = Exclude<AppearancePreference, "system">;

export const APPEARANCE_STORAGE_KEY = "ownerflow.appearance";

export const LIGHT_THEME_COLORS = {
  "--page-background": "#f3f5f7",
  "--surface": "#ffffff",
  "--surface-muted": "#f7f8fa",
  "--surface-strong": "#eef1f4",
  "--surface-warning": "#fff8db",
  "--surface-alert-warning": "#fdf1f0",
  "--surface-alert-error": "#fbe9e8",
  "--border": "#d7dce2",
  "--border-strong": "#c3cad2",
  "--border-alert-warning": "#e9b6b2",
  "--border-alert-error": "#efb8b4",
  "--text": "#15202b",
  "--text-muted": "#5a6674",
  "--accent": "#1d5fd0",
  "--accent-soft": "#e8f0ff",
  "--success": "#137a44",
  "--warning": "#9a6700",
  "--danger": "#b42318",
  "--status-idle": "#7c8796",
  "--demo-banner-border": "#ecd38b",
  "--demo-banner-text": "#674500",
  "--shadow": "rgb(17 24 39 / 14%)",
  "--shadow-soft": "rgb(17 24 39 / 12%)",
  "--badge-demo-background": "#fff5d6",
  "--badge-demo-border": "#efce78",
  "--badge-demo-text": "#6f4a00",
  "--badge-preview-border": "#b8cdf7",
  "--badge-preview-text": "#17448b",
  "--badge-live-background": "#e8f5ef",
  "--badge-live-border": "#b8dcc9",
  "--badge-live-text": "#0f6a39",
  "--badge-working-background": "#e7f6ed",
  "--badge-working-border": "#acd9bb",
  "--badge-working-text": "#176b3a",
  "--badge-queued-background": "#fff4e5",
  "--badge-queued-border": "#efc680",
  "--badge-queued-text": "#8a5200",
  "--badge-sent-background": "#eaf7ef",
  "--badge-sent-border": "#b9dcc6",
  "--badge-sent-text": "#0f6a39",
  "--badge-failed-background": "#fbe9e8",
  "--badge-failed-border": "#efb8b4",
  "--badge-failed-text": "#a1322a",
  "--primary-button-border": "#275ec4",
  "--primary-button-text": "#ffffff",
  "--tree-selected-text": "#0f3878",
  "--typography-medium-text": "#000000",
  "--working-indicator": "#cf5b35",
  "--message-user-background": "#edf3ff",
  "--message-user-border": "#bfd2fb",
  "--message-agent-current-background": "#f7faf8",
  "--message-agent-other-background": "#fff8ec",
  "--surface-overlay": "rgb(255 255 255 / 94%)",
  "--surface-diff-added": "rgb(226.68 239.04 232.56)",
  "--surface-diff-deleted": "rgb(246.75 230.8 229.59)",
  "--dialog-backdrop": "rgb(17 24 39 / 44%)",
  "--terminal-background": "#101318",
  "--terminal-foreground": "#e6e9ef",
  "--terminal-exit": "#aeb7c4",
  "--terminal-control-border": "#2c333d",
  "--terminal-key-border": "#414b58",
  "--terminal-key-background": "#202630",
} as const;

export function parseAppearancePreference(
  value: string | null,
): AppearancePreference {
  return value === "light" || value === "dark" || value === "system"
    ? value
    : "system";
}

export function readAppearancePreference(
  storage: Pick<Storage, "getItem"> = window.localStorage,
): AppearancePreference {
  return parseAppearancePreference(storage.getItem(APPEARANCE_STORAGE_KEY));
}

export function writeAppearancePreference(
  preference: AppearancePreference,
  storage: Pick<Storage, "setItem"> = window.localStorage,
): void {
  storage.setItem(APPEARANCE_STORAGE_KEY, preference);
}

export function resolveAppearance(
  preference: AppearancePreference,
  systemPrefersDark: boolean,
): ResolvedAppearance {
  return preference === "system"
    ? systemPrefersDark
      ? "dark"
      : "light"
    : preference;
}

interface ParsedColor {
  red: number;
  green: number;
  blue: number;
  alpha: number;
}

function parseAlpha(value: string): number {
  return value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value);
}

function parseColor(color: string): ParsedColor {
  const hexMatch = /^#([\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.exec(
    color,
  );
  if (hexMatch) {
    const hex = hexMatch[1];
    const channels =
      hex.length <= 4
        ? Array.from(hex, (channel) => Number.parseInt(channel + channel, 16))
        : [0, 2, 4, 6]
            .slice(0, hex.length / 2)
            .map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
    return {
      red: channels[0],
      green: channels[1],
      blue: channels[2],
      alpha: channels[3] === undefined ? 1 : channels[3] / 255,
    };
  }

  const rgbMatch = /^rgba?\((.*)\)$/i.exec(color);
  if (rgbMatch) {
    const [channelPart, alphaPart] = rgbMatch[1].split("/");
    const values = channelPart
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean);
    if (alphaPart !== undefined) {
      return {
        red: Number(values[0]),
        green: Number(values[1]),
        blue: Number(values[2]),
        alpha: parseAlpha(alphaPart.trim()),
      };
    }
    if (values.length === 4) {
      return {
        red: Number(values[0]),
        green: Number(values[1]),
        blue: Number(values[2]),
        alpha: parseAlpha(values[3]),
      };
    }
    return {
      red: Number(values[0]),
      green: Number(values[1]),
      blue: Number(values[2]),
      alpha: 1,
    };
  }

  throw new Error("Unsupported theme color: " + color);
}

function rgbToHsl({ red, green, blue }: ParsedColor) {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  let hue = 0;
  let saturation = 0;

  if (delta !== 0) {
    saturation = delta / (1 - Math.abs(2 * lightness - 1));
    if (max === r) {
      hue = 60 * (((g - b) / delta) % 6);
    } else if (max === g) {
      hue = 60 * ((b - r) / delta + 2);
    } else {
      hue = 60 * ((r - g) / delta + 4);
    }
    if (hue < 0) hue += 360;
  }

  return { hue, saturation, lightness };
}

function hslToRgb(hue: number, saturation: number, lightness: number) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const hueSector = hue / 60;
  const intermediate = chroma * (1 - Math.abs((hueSector % 2) - 1));
  let red = 0;
  let green = 0;
  let blue = 0;

  if (hueSector < 1) {
    red = chroma;
    green = intermediate;
  } else if (hueSector < 2) {
    red = intermediate;
    green = chroma;
  } else if (hueSector < 3) {
    green = chroma;
    blue = intermediate;
  } else if (hueSector < 4) {
    green = intermediate;
    blue = chroma;
  } else if (hueSector < 5) {
    red = intermediate;
    blue = chroma;
  } else {
    red = chroma;
    blue = intermediate;
  }

  const lightnessOffset = lightness - chroma / 2;
  return [red, green, blue].map((channel) =>
    Math.round((channel + lightnessOffset) * 255),
  ) as [number, number, number];
}

function formatColor(color: ParsedColor): string {
  const channels = [color.red, color.green, color.blue];
  return color.alpha === 1
    ? "#" +
        channels
          .map((channel) => channel.toString(16).padStart(2, "0"))
          .join("")
    : "rgba(" + channels.join(", ") + ", " + color.alpha + ")";
}

export function invertHslLightness(color: string): string {
  const parsed = parseColor(color);
  const { hue, saturation, lightness } = rgbToHsl(parsed);
  const [red, green, blue] = hslToRgb(hue, saturation, 1 - lightness);
  return formatColor({ red, green, blue, alpha: parsed.alpha });
}

const DARK_THEME_COLORS = Object.fromEntries(
  Object.entries(LIGHT_THEME_COLORS).map(([property, color]) => [
    property,
    invertHslLightness(color),
  ]),
) as typeof LIGHT_THEME_COLORS;

export function applyAppearanceTheme(
  root: HTMLElement,
  appearance: ResolvedAppearance,
): void {
  root.dataset.theme = appearance;
  root.style.colorScheme = appearance;
  const colors = appearance === "dark" ? DARK_THEME_COLORS : LIGHT_THEME_COLORS;
  for (const [property, color] of Object.entries(colors)) {
    root.style.setProperty(property, color);
  }
}
