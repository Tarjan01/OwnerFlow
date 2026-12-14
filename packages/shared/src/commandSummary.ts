export interface CommandSummary {
  name: string;
  count: number;
}

function commandName(command: string): string | undefined {
  // Count the leading executable of each command, never its arguments.
  const script = command
    .trim()
    .replace(/^(?:\S+\/)?(?:ba|z)?sh\s+-l?c\s+/, "")
    .replace(/^(['"])([\s\S]*)\1$/, "$2")
    .trim();
  const executable = script
    .replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, "")
    .split(/[\s;&|]+/, 1)[0];
  if (!executable || executable.includes("=")) return undefined;
  return executable.split(/[\\/]/).at(-1);
}

export function summarizeCommands(
  commands: Iterable<string>,
): CommandSummary[] {
  const counts = new Map<string, number>();
  for (const command of commands) {
    const name = commandName(command);
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(counts, ([name, count]) => ({ name, count }));
}
