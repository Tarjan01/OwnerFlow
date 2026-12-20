import { expect, test } from "vitest";
import { invertHslLightness } from "../../appearance";
import { createTerminalTheme, SgrTrueColorStream } from "./terminalTheme";

test("transforms xterm ANSI base and extended palettes in Dark", () => {
  const light = createTerminalTheme("light");
  const dark = createTerminalTheme("dark");

  expect(light.black).toBe("#2e3436");
  expect(dark.black).toBe(invertHslLightness("#2e3436"));
  expect(dark.white).toBe(invertHslLightness("#d3d7cf"));
  expect(light.extendedAnsi).toHaveLength(240);
  expect(dark.extendedAnsi?.[0]).toBe(invertHslLightness("#000000"));
  expect(dark.background).toBe(invertHslLightness("#101318"));
});

test("transforms truecolor SGR in streamed rendering copies only", () => {
  const stream = new SgrTrueColorStream();
  const first = "\u001b[38;2;51;102;";
  const second = "153mtext\u001b[48;2;0;0;0m";

  expect(stream.push(first, "dark")).toBe("");
  expect(stream.push(second, "dark")).toBe(
    "\u001b[38;2;102;153;204mtext\u001b[48;2;255;255;255m",
  );
  expect(stream.flush()).toBe("");

  const lightStream = new SgrTrueColorStream();
  const lightOutput = "\u001b[38;2;51;102;153mtext";
  expect(lightStream.push(lightOutput, "light")).toBe(lightOutput);

  const colonStream = new SgrTrueColorStream();
  expect(
    colonStream.push(
      "\u001b[38:2::51:102:153mtext\u001b[48:2:0:0:0:0m",
      "dark",
    ),
  ).toBe("\u001b[38:2::102:153:204mtext\u001b[48:2:0:255:255:255m");
});
