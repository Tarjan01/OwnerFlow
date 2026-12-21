export interface CommandSummary {
  name: string;
  count: number;
}

export interface ParsedCommandSegment {
  text: string;
  name?: string;
}

export interface ParsedCommandSegments {
  segments: ParsedCommandSegment[];
  reliable: boolean;
  segmentationComplete: boolean;
  fallbackName?: string;
}

interface ParsedScript {
  segments: string[];
  reliable: boolean;
  segmentationComplete: boolean;
}

interface CommandScript {
  script: string;
  reliable: boolean;
  segmentationComplete: boolean;
}

const shellWrapperPrefix =
  /^\s*(?:(?:[^\s"'`$;&|<>]+[/\\])?(?:bash|zsh|sh))\s+-(?:lc|c)(?:\s+|$)/;
const shellExecutables = new Set([
  "ash",
  "bash",
  "cmd",
  "csh",
  "dash",
  "elvish",
  "fish",
  "ksh",
  "mksh",
  "nu",
  "powershell",
  "pwsh",
  "rc",
  "sh",
  "tcsh",
  "yash",
  "zsh",
]);
const shellLaunchingCommands = new Set([
  "command",
  "doas",
  "exec",
  "nice",
  "nohup",
  "setsid",
  "sudo",
  "time",
]);

function shellWords(command: string): string[] {
  const words: string[] = [];
  const windowsPath = /^[A-Za-z]:\\/.test(command.trim());
  let word = "";
  let wordStarted = false;
  let quote: "single" | "double" | undefined;

  const pushWord = () => {
    if (wordStarted) words.push(word);
    word = "";
    wordStarted = false;
  };

  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]!;
    const next = command[index + 1];

    if (quote === "single") {
      if (character === "'") quote = undefined;
      else word += character;
      continue;
    }
    if (quote === "double") {
      if (character === '"') {
        quote = undefined;
      } else if (character === "\\" && next !== undefined) {
        if (windowsPath) word += character;
        else if (next === "\n") index += 1;
        else {
          word += next;
          index += 1;
        }
      } else {
        word += character;
      }
      continue;
    }

    if (character === "\\" && next !== undefined) {
      word += windowsPath ? character : next;
      wordStarted = true;
      if (!windowsPath) index += 1;
    } else if (character === "'") {
      quote = "single";
      wordStarted = true;
    } else if (character === '"') {
      quote = "double";
      wordStarted = true;
    } else if (/\s/.test(character)) {
      pushWord();
    } else {
      word += character;
      wordStarted = true;
    }
  }

  pushWord();
  return words;
}

function executableBaseName(executable: string): string {
  return executable.split(/[\\/]/).at(-1) ?? executable;
}

function isShellExecutable(executable: string | undefined): boolean {
  if (!executable) return false;
  return shellExecutables.has(
    executableBaseName(executable)
      .toLowerCase()
      .replace(/\.exe$/, ""),
  );
}

function hasShellLauncherWords(
  words: string[],
  startIndex = 0,
  depth = 0,
): boolean {
  if (depth > 8) return startIndex < words.length;
  let index = startIndex;
  while (/^[A-Za-z_]\w*=/.test(words[index] ?? "")) index += 1;
  const first = words[index];
  if (!first) return false;
  if (shellWrapperPrefix.test(first)) return true;
  if (isShellExecutable(first)) return true;

  const firstName = executableBaseName(first).toLowerCase();
  if (firstName === "env") {
    index += 1;
    while (index < words.length) {
      const option = words[index]!;
      if (
        option === "-S" ||
        option.startsWith("-S") ||
        /^-[A-Za-z]*S/.test(option) ||
        /^--split-string(?:=|$)/.test(option)
      ) {
        return true;
      }
      if (option === "--") {
        index += 1;
        break;
      }
      if (/^[A-Za-z_]\w*=/.test(option)) {
        index += 1;
      } else if (
        option === "-u" ||
        option === "--unset" ||
        option === "-C" ||
        option === "--chdir" ||
        option === "-P" ||
        option === "--argv0"
      ) {
        index += 2;
      } else if (option.startsWith("-")) {
        index += 1;
      } else {
        break;
      }
    }
    return hasShellLauncherWords(words, index, depth + 1);
  }

  if (firstName === "busybox") return isShellExecutable(words[index + 1]);
  if (shellLaunchingCommands.has(firstName)) {
    return (
      words.slice(index + 1, index + 6).some(isShellExecutable) ||
      hasShellLauncherWords(words, index + 1, depth + 1)
    );
  }
  return false;
}

function hasShellLauncher(segment: string): boolean {
  return hasShellLauncherWords(shellWords(segment));
}

function unwrapShellWrapper(command: string): CommandScript {
  const prefix = shellWrapperPrefix.exec(command);
  if (!prefix) {
    return {
      script: command,
      reliable: true,
      segmentationComplete: true,
    };
  }

  const remainder = command.slice(prefix[0].length).trimStart();
  const quote = remainder[0];
  if (quote !== "'" && quote !== '"') {
    return {
      script: remainder,
      reliable: !/\s/.test(remainder),
      segmentationComplete: true,
    };
  }

  let closingQuote = -1;
  for (let index = 1; index < remainder.length; index += 1) {
    const character = remainder[index];
    if (quote === '"' && character === "\\") index += 1;
    else if (character === quote) {
      closingQuote = index;
      break;
    }
  }
  if (closingQuote < 0 || remainder.slice(closingQuote + 1).trim()) {
    return {
      script: "",
      reliable: false,
      segmentationComplete: false,
    };
  }

  const quotedScript = remainder.slice(1, closingQuote);
  if (quote === "'") {
    return {
      script: quotedScript,
      reliable: true,
      segmentationComplete: true,
    };
  }

  let script = "";
  let reliable = true;
  for (let index = 0; index < quotedScript.length; index += 1) {
    const character = quotedScript[index]!;
    if (character === "\\" && index + 1 < quotedScript.length) {
      const next = quotedScript[index + 1]!;
      if (next === "\n") {
        reliable = false;
        index += 1;
        continue;
      }
      if (next === '"' || next === "\\" || next === "$" || next === "`") {
        script += next;
        index += 1;
        continue;
      }
      script += character;
      continue;
    }
    if (character === "$" || character === "`") reliable = false;
    script += character;
  }
  return {
    script,
    reliable,
    segmentationComplete: true,
  };
}

function firstShellWord(command: string): string | undefined {
  return shellWords(command)[0];
}

const unsupportedShellCommands = new Set([
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "for",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "function",
  "select",
  "coproc",
  "eval",
  "!",
]);

function parseScript(script: string, initiallyReliable: boolean): ParsedScript {
  const segments: string[] = [];
  let reliable = initiallyReliable;
  let segmentationComplete = true;
  let segmentStart = 0;
  let quote: "single" | "double" | undefined;
  let escaped = false;
  let comment = false;
  let commentStart = -1;
  let wordBoundary = true;
  let requiresNextCommand = false;

  const pushSegment = (end: number) => {
    const segment = script.slice(segmentStart, end).trim();
    if (segment) segments.push(segment);
  };
  const markIncomplete = (): ParsedScript => ({
    segments,
    reliable: false,
    segmentationComplete: false,
  });

  for (let index = 0; index < script.length; index += 1) {
    const character = script[index]!;
    const next = script[index + 1];

    if (comment) {
      if (character !== "\n" && character !== "\r") continue;
      if (script.slice(segmentStart, commentStart).trim()) pushSegment(index);
      comment = false;
      commentStart = -1;
      if (character === "\r" && next === "\n") index += 1;
      segmentStart = index + 1;
      wordBoundary = true;
      continue;
    }

    if (requiresNextCommand) {
      if (/\s/.test(character)) continue;
      if (character === "#" && wordBoundary) {
        comment = true;
        commentStart = index;
        continue;
      }
      if (";&|<>".includes(character)) reliable = false;
      requiresNextCommand = false;
    }

    if (quote === "single") {
      if (character === "'") quote = undefined;
      continue;
    }
    if (quote === "double") {
      if (character === "\\" && next !== undefined) {
        if (next === "\n") reliable = false;
        index += 1;
        continue;
      }
      if (character === '"') {
        quote = undefined;
        continue;
      }
      if (character === "$" || character === "`") {
        if (character === "`" || next === "(" || next === "{") {
          return markIncomplete();
        }
        reliable = false;
      }
      continue;
    }

    if (escaped) {
      escaped = false;
      wordBoundary = false;
      continue;
    }
    if (character === "\\") {
      if (next === "\n" || next === "\r") reliable = false;
      escaped = true;
      wordBoundary = false;
      continue;
    }
    if (character === "'") {
      quote = "single";
      wordBoundary = false;
      continue;
    }
    if (character === '"') {
      quote = "double";
      wordBoundary = false;
      continue;
    }
    if (character === "#" && wordBoundary) {
      comment = true;
      commentStart = index;
      continue;
    }
    if (character === "\n" || character === "\r") {
      if (script.slice(segmentStart, index).trim()) pushSegment(index);
      if (character === "\r" && next === "\n") index += 1;
      segmentStart = index + 1;
      wordBoundary = true;
      continue;
    }
    if (/\s/.test(character)) {
      wordBoundary = true;
      continue;
    }
    if (
      character === "`" ||
      (character === "$" && (next === "(" || next === "{"))
    ) {
      return markIncomplete();
    }
    if (character === "$" || "*?[]~^{}".includes(character)) {
      reliable = false;
      if (character === "{" || character === "}") return markIncomplete();
    }
    if (character === "(" || character === ")") return markIncomplete();
    if (character === ">" || character === "<") {
      reliable = false;
      if (character === "<" && next === "<") {
        if (script[index + 2] === "<") {
          index += 2;
          wordBoundary = false;
          continue;
        }
        return markIncomplete();
      }
      if (next === "(") return markIncomplete();
      wordBoundary = true;
      continue;
    }

    if (character === "&") {
      if (
        next === ">" ||
        script[index - 1] === ">" ||
        script[index - 1] === "<"
      ) {
        reliable = false;
        wordBoundary = false;
        continue;
      }
      if (!script.slice(segmentStart, index).trim()) {
        reliable = false;
        segmentationComplete = false;
      }
      pushSegment(index);
      if (next === "&") {
        index += 1;
        requiresNextCommand = true;
      } else {
        reliable = false;
      }
      segmentStart = index + 1;
      wordBoundary = true;
      continue;
    }
    if (character === "|") {
      if (!script.slice(segmentStart, index).trim()) {
        reliable = false;
        segmentationComplete = false;
      }
      pushSegment(index);
      if (next === "|") {
        index += 1;
        requiresNextCommand = true;
      } else if (next === "&") {
        reliable = false;
        index += 1;
        requiresNextCommand = true;
      } else {
        requiresNextCommand = true;
      }
      segmentStart = index + 1;
      wordBoundary = true;
      continue;
    }
    if (character === ";") {
      if (next === ";" || next === "&") return markIncomplete();
      if (!script.slice(segmentStart, index).trim()) {
        reliable = false;
        segmentationComplete = false;
      }
      pushSegment(index);
      segmentStart = index + 1;
      wordBoundary = true;
      continue;
    }
    wordBoundary = false;
  }

  if (quote || escaped) return markIncomplete();
  if (comment) {
    if (script.slice(segmentStart, commentStart).trim()) {
      pushSegment(script.length);
    }
  } else {
    pushSegment(script.length);
  }
  if (segments.length === 0) reliable = false;
  if (requiresNextCommand) {
    reliable = false;
    segmentationComplete = false;
  }
  if (
    segments.some((segment) =>
      unsupportedShellCommands.has(firstShellWord(segment) ?? ""),
    )
  ) {
    reliable = false;
    segmentationComplete = false;
  }
  return { segments, reliable, segmentationComplete };
}

function leadingExecutable(command: string): string | undefined {
  const trimmed = command.trim().replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, "");
  const windowsExecutable = /^[A-Za-z]:\\[^\s]*/.exec(trimmed)?.[0];
  if (windowsExecutable) return windowsExecutable;
  const words = shellWords(trimmed);
  let index = 0;
  while (/^[A-Za-z_]\w*=/.test(words[index] ?? "")) index += 1;
  const executable = words[index];
  if (!executable || executable.startsWith("#") || executable.includes("=")) {
    return undefined;
  }
  return executable;
}

function firstHeredocOperator(script: string): number | undefined {
  let quote: "single" | "double" | undefined;
  let escaped = false;
  for (let index = 0; index < script.length - 1; index += 1) {
    const character = script[index]!;
    const next = script[index + 1];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === "single") {
      if (character === "'") quote = undefined;
      continue;
    }
    if (quote === "double") {
      if (character === "\\") escaped = true;
      else if (character === '"') quote = undefined;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === "'") {
      quote = "single";
      continue;
    }
    if (character === '"') {
      quote = "double";
      continue;
    }
    if (
      character === "<" &&
      next === "<" &&
      script[index - 1] !== "<" &&
      script[index + 2] !== "<"
    ) {
      return index;
    }
  }
  return undefined;
}

function heredocCommand(script: string): ParsedCommandSegment | undefined {
  const operatorIndex = firstHeredocOperator(script);
  if (operatorIndex === undefined) return undefined;
  const beforeOperator = script.slice(0, operatorIndex);
  const delimiters = [
    ["&&", 2],
    ["||", 2],
    [";", 1],
    ["\n", 1],
    ["\r", 1],
  ] as const;
  let commandStart = -1;
  let delimiterLength = 0;
  for (const [delimiter, length] of delimiters) {
    const index = beforeOperator.lastIndexOf(delimiter);
    if (index > commandStart) {
      commandStart = index;
      delimiterLength = length;
    }
  }
  const commandStartOffset =
    commandStart < 0 ? 0 : commandStart + delimiterLength;
  const command = beforeOperator.slice(commandStartOffset).trim();
  const name = leadingExecutable(command);
  if (!name) return undefined;
  return {
    text: script.trim().split(/\r?\n/, 1)[0] ?? command,
    name,
  };
}

function legacyCommandName(command: string): string | undefined {
  const script = command
    .trim()
    .replace(/^(?:\S+\/)?(?:ba|z)?sh\s+-l?c\s+/, "")
    .replace(/^(['"])([\s\S]*)\1$/, "$2")
    .trim();
  return leadingExecutable(script);
}

export function parseCommandSegments(command: string): ParsedCommandSegments {
  const wrapper = unwrapShellWrapper(command);
  const heredoc = heredocCommand(wrapper.script);
  if (heredoc) {
    return {
      segments: [heredoc],
      reliable: false,
      segmentationComplete: true,
    };
  }
  const parsed = wrapper.segmentationComplete
    ? parseScript(wrapper.script, wrapper.reliable)
    : {
        segments: [],
        reliable: false,
        segmentationComplete: false,
      };
  const segments = parsed.segments.map((text): ParsedCommandSegment => {
    const name = leadingExecutable(text);
    return name ? { text, name } : { text };
  });
  const hasNestedShell = segments.some(({ text }) => hasShellLauncher(text));
  const reliable = parsed.reliable && !hasNestedShell;
  const segmentationComplete = parsed.segmentationComplete && !hasNestedShell;
  const fallbackName =
    segments.length === 0 && wrapper.segmentationComplete
      ? legacyCommandName(command)
      : undefined;
  return {
    segments,
    reliable,
    segmentationComplete,
    ...(fallbackName ? { fallbackName } : {}),
  };
}

export function summarizeParsedCommands(
  commands: Iterable<ParsedCommandSegments>,
): CommandSummary[] {
  const counts = new Map<string, number>();
  for (const command of commands) {
    if (command.segments.length === 0 && command.fallbackName) {
      counts.set(
        command.fallbackName,
        (counts.get(command.fallbackName) ?? 0) + 1,
      );
    }
    for (const { name } of command.segments) {
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return Array.from(counts, ([name, count]) => ({ name, count }));
}

export function summarizeCommands(
  commands: Iterable<string>,
): CommandSummary[] {
  return summarizeParsedCommands(Array.from(commands, parseCommandSegments));
}
