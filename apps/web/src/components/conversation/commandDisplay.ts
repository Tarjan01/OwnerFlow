const COMMAND_WRAPPER_PREFIX = "/usr/bin/zsh -lc ";

export function displayCommand(command: string | null | undefined): string {
  if (!command || !command.startsWith(COMMAND_WRAPPER_PREFIX)) {
    return command ?? "";
  }

  return command.slice(COMMAND_WRAPPER_PREFIX.length);
}
