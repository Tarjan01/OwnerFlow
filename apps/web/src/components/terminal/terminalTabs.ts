import type { TerminalSessionId } from "@ownerflow/shared";

export interface TerminalTabReference {
  sessionId: TerminalSessionId;
  title: string;
}

const TERMINAL_TABS_STORAGE_KEY = "ownerflow:terminal-tabs";

export function readTerminalTabs(storage?: Storage): TerminalTabReference[] {
  try {
    const browserStorage = storage ?? window.localStorage;
    const stored = browserStorage.getItem(TERMINAL_TABS_STORAGE_KEY);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) =>
      typeof entry === "object" &&
      entry !== null &&
      "sessionId" in entry &&
      typeof entry.sessionId === "string" &&
      "title" in entry &&
      typeof entry.title === "string"
        ? [{ sessionId: entry.sessionId, title: entry.title }]
        : [],
    );
  } catch {
    return [];
  }
}

export function writeTerminalTabs(
  tabs: TerminalTabReference[],
  storage?: Storage,
): void {
  const browserStorage = storage ?? window.localStorage;
  browserStorage.setItem(
    TERMINAL_TABS_STORAGE_KEY,
    JSON.stringify(tabs.map(({ sessionId, title }) => ({ sessionId, title }))),
  );
}

export function nextTerminalNumber(tabs: TerminalTabReference[]): number {
  return (
    tabs.reduce((highest, tab) => {
      const match = tab.title.match(/^Terminal (\d+)$/);
      return match ? Math.max(highest, Number(match[1])) : highest;
    }, 0) + 1
  );
}
