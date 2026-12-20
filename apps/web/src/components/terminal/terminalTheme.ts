import type { ITheme } from "@xterm/xterm";
import {
  invertHslLightness,
  LIGHT_THEME_COLORS,
  type ResolvedAppearance,
} from "../../appearance";

const ANSI_BASE_COLORS = [
  "#2e3436",
  "#cc0000",
  "#4e9a06",
  "#c4a000",
  "#3465a4",
  "#75507b",
  "#06989a",
  "#d3d7cf",
  "#555753",
  "#ef2929",
  "#8ae234",
  "#fce94f",
  "#729fcf",
  "#ad7fa8",
  "#34e2e2",
  "#eeeeec",
];

function createXtermAnsiPalette(): string[] {
  const colors = [...ANSI_BASE_COLORS];
  const levels = [0, 95, 135, 175, 215, 255];
  for (const red of levels) {
    for (const green of levels) {
      for (const blue of levels) {
        colors.push(
          "#" +
            [red, green, blue]
              .map((channel) => channel.toString(16).padStart(2, "0"))
              .join(""),
        );
      }
    }
  }
  for (let index = 0; index < 24; index += 1) {
    const gray = (8 + index * 10).toString(16).padStart(2, "0");
    colors.push("#" + gray + gray + gray);
  }
  return colors;
}

const ANSI_COLOR_NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

const XTERM_ANSI_PALETTE = createXtermAnsiPalette();
const DARK_XTERM_ANSI_PALETTE = XTERM_ANSI_PALETTE.map(invertHslLightness);

export function createTerminalTheme(appearance: ResolvedAppearance): ITheme {
  const ansiPalette =
    appearance === "dark" ? DARK_XTERM_ANSI_PALETTE : XTERM_ANSI_PALETTE;
  const color = (source: string) =>
    appearance === "dark" ? invertHslLightness(source) : source;
  const theme: ITheme = {
    background: color(LIGHT_THEME_COLORS["--terminal-background"]),
    foreground: color(LIGHT_THEME_COLORS["--terminal-foreground"]),
    cursor: color(LIGHT_THEME_COLORS["--terminal-foreground"]),
    cursorAccent: color(LIGHT_THEME_COLORS["--terminal-background"]),
    selectionBackground: color("rgba(255, 255, 255, 0.3)"),
    overviewRulerBorder: color("#ffffff"),
    extendedAnsi: ansiPalette.slice(16),
  };
  ANSI_COLOR_NAMES.forEach((name, index) => {
    theme[name] = ansiPalette[index];
  });
  return theme;
}

function invertedRgb(red: string, green: string, blue: string): string[] {
  const source =
    "#" +
    [red, green, blue]
      .map((value) =>
        Math.max(0, Math.min(255, Number(value)))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("");
  const color = invertHslLightness(source).slice(1);
  return [0, 2, 4].map((index) =>
    Number.parseInt(color.slice(index, index + 2), 16).toString(),
  );
}

function transformSgrTrueColors(sequence: string): string {
  const prefixLength = sequence.startsWith("\u001b[") ? 2 : 1;
  const parameters = sequence.slice(prefixLength, -1);
  const semicolonColors = parameters.replace(
    /(^|;)(38|48);2;(\d+);(\d+);(\d+)(?=;|$)/g,
    (
      _match,
      separator: string,
      code: string,
      red: string,
      green: string,
      blue: string,
    ) => {
      return separator + code + ";2;" + invertedRgb(red, green, blue).join(";");
    },
  );
  const colonColors = semicolonColors.replace(
    /(^|;)(38|48):2:((?:0)?:)?(\d+):(\d+):(\d+)(?=;|$)/g,
    (
      _match,
      separator: string,
      code: string,
      colorSpace: string,
      red: string,
      green: string,
      blue: string,
    ) =>
      separator +
      code +
      ":2:" +
      colorSpace +
      invertedRgb(red, green, blue).join(":"),
  );
  return sequence.slice(0, prefixLength) + colonColors + sequence.slice(-1);
}

function nextCsiStart(value: string, fromIndex: number) {
  const escapeIndex = value.indexOf("\u001b[", fromIndex);
  const c1Index = value.indexOf("\u009b", fromIndex);
  if (escapeIndex === -1) {
    return c1Index === -1 ? null : { index: c1Index, prefixLength: 1 };
  }
  if (c1Index === -1 || escapeIndex < c1Index) {
    return { index: escapeIndex, prefixLength: 2 };
  }
  return { index: c1Index, prefixLength: 1 };
}

export class SgrTrueColorStream {
  private pending = "";

  push(value: string, appearance: ResolvedAppearance): string {
    const input = this.pending + value;
    this.pending = "";
    let output = "";
    let cursor = 0;

    while (cursor < input.length) {
      const start = nextCsiStart(input, cursor);
      if (!start) {
        if (input.endsWith("\u001b")) {
          output += input.slice(cursor, -1);
          this.pending = "\u001b";
        } else {
          output += input.slice(cursor);
        }
        break;
      }

      output += input.slice(cursor, start.index);
      let finalIndex = start.index + start.prefixLength;
      while (finalIndex < input.length) {
        const code = input.charCodeAt(finalIndex);
        if (code >= 0x40 && code <= 0x7e) break;
        finalIndex += 1;
      }
      if (finalIndex >= input.length) {
        this.pending = input.slice(start.index);
        break;
      }

      const sequence = input.slice(start.index, finalIndex + 1);
      output +=
        appearance === "dark" && sequence.endsWith("m")
          ? transformSgrTrueColors(sequence)
          : sequence;
      cursor = finalIndex + 1;
    }

    return output;
  }

  flush(): string {
    const pending = this.pending;
    this.pending = "";
    return pending;
  }
}
