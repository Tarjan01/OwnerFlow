import { afterEach, expect, test } from "vitest";
import {
  nextTerminalNumber,
  readTerminalTabs,
  writeTerminalTabs,
} from "./terminalTabs";

afterEach(() => {
  window.localStorage.clear();
});

test("persists only terminal session IDs and titles and restores them after reload", () => {
  const tabs = [
    { sessionId: "session-a", title: "Terminal 1" },
    { sessionId: "session-b", title: "Terminal 2" },
  ];

  writeTerminalTabs(tabs);

  expect(window.localStorage.getItem("ownerflow:terminal-tabs")).toBe(
    JSON.stringify(tabs),
  );
  expect(readTerminalTabs()).toEqual(tabs);
  expect(nextTerminalNumber(readTerminalTabs())).toBe(3);
});

test("ignores malformed stored terminal references", () => {
  window.localStorage.setItem(
    "ownerflow:terminal-tabs",
    JSON.stringify([{ sessionId: 1, title: "Terminal 1" }, "invalid"]),
  );

  expect(readTerminalTabs()).toEqual([]);
});
