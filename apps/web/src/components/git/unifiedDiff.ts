export type DiffLayer = "Committed" | "Staged" | "Unstaged" | "Untracked";

export interface UnifiedDiffLine {
  kind: "context" | "addition" | "deletion";
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface UnifiedDiffHunk {
  header: string;
  lines: UnifiedDiffLine[];
}

export interface UnifiedDiffFile {
  id: string;
  layer: DiffLayer;
  path: string;
  oldPath?: string;
  kind: "text" | "binary" | "metadata";
  hunks: UnifiedDiffHunk[];
  metadata: string[];
}

export class UnifiedDiffParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnifiedDiffParseError";
  }
}

interface MutableFile {
  layer: DiffLayer;
  oldPath?: string;
  newPath?: string;
  binary: boolean;
  hunks: UnifiedDiffHunk[];
  metadata: string[];
}

const layerHeading = /^=== (Committed|Staged|Unstaged|Untracked)\b.*===$/;
const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function unquoteGitPath(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) {
    return path;
  }
  const input = path.slice(1, -1);
  const bytes: number[] = [];
  const encode = (value: string) => {
    bytes.push(...new TextEncoder().encode(value));
  };
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]!;
    if (character !== "\\") {
      const codePoint = input.codePointAt(index)!;
      encode(String.fromCodePoint(codePoint));
      if (codePoint > 0xffff) {
        index += 1;
      }
      continue;
    }
    const escaped = input[index + 1];
    if (!escaped) {
      throw new UnifiedDiffParseError("Git diff path escape is incomplete");
    }
    if (/[0-7]/.test(escaped)) {
      const octal = input.slice(index + 1).match(/^[0-7]{1,3}/)?.[0];
      bytes.push(Number.parseInt(octal!, 8));
      index += octal!.length;
      continue;
    }
    const values: Record<string, string> = {
      a: "\u0007",
      b: "\b",
      f: "\f",
      n: "\n",
      r: "\r",
      t: "\t",
      v: "\u000b",
      "\\": "\\",
      '"': '"',
    };
    const decoded = values[escaped];
    if (decoded === undefined) {
      throw new UnifiedDiffParseError("Git diff path escape is unsupported");
    }
    encode(decoded);
    index += 1;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      new Uint8Array(bytes),
    );
  } catch {
    throw new UnifiedDiffParseError("Git diff path is not valid UTF-8");
  }
}

function pathFromHeader(
  value: string,
  prefix: "a/" | "b/",
): string | undefined {
  const path = unquoteGitPath(value.replace(/\t$/, ""));
  if (path === "/dev/null") {
    return undefined;
  }
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function diffHeaderPaths(header: string): {
  oldPath?: string;
  newPath?: string;
} {
  const input = header.slice("diff --git ".length);
  // Git leaves ordinary spaces unquoted in same-path file headers.
  const samePath = /^a\/(.+) b\/\1$/.exec(input)?.[1];
  if (samePath) {
    return { oldPath: samePath, newPath: samePath };
  }
  const readToken = (start: number): { token: string; next: number } => {
    if (input[start] === '"') {
      let end = start + 1;
      while (end < input.length) {
        if (input[end] === "\\") {
          end += 2;
        } else if (input[end] === '"') {
          return { token: input.slice(start, end + 1), next: end + 1 };
        } else {
          end += 1;
        }
      }
      throw new UnifiedDiffParseError("Git diff path header is malformed");
    }
    let end = start;
    while (end < input.length && !/\s/.test(input[end]!)) {
      end += 1;
    }
    return { token: input.slice(start, end), next: end };
  };

  const oldToken = readToken(0);
  const newStart = input.slice(oldToken.next).search(/\S/);
  if (newStart < 0) {
    throw new UnifiedDiffParseError("Git diff path header is incomplete");
  }
  const newToken = readToken(oldToken.next + newStart);
  return {
    oldPath: pathFromHeader(oldToken.token, "a/"),
    newPath: pathFromHeader(newToken.token, "b/"),
  };
}

function parseHunk(
  lines: string[],
  startIndex: number,
  match: RegExpExecArray,
): { hunk: UnifiedDiffHunk; nextIndex: number } {
  let oldLine = Number(match[1]);
  let newLine = Number(match[3]);
  let oldRemaining = Number(match[2] ?? 1);
  let newRemaining = Number(match[4] ?? 1);
  const hunkLines: UnifiedDiffLine[] = [];
  let index = startIndex + 1;

  while (oldRemaining > 0 || newRemaining > 0) {
    const line = lines[index];
    if (
      line === undefined ||
      line.startsWith("@@ ") ||
      line.startsWith("diff --git ")
    ) {
      throw new UnifiedDiffParseError("Incomplete unified diff hunk");
    }
    if (line.startsWith("\\ No newline at end of file")) {
      index += 1;
      continue;
    }
    const marker = line[0];
    const text = line.slice(1);
    if (marker === " ") {
      if (oldRemaining <= 0 || newRemaining <= 0) {
        throw new UnifiedDiffParseError("Unified diff hunk range is invalid");
      }
      hunkLines.push({ kind: "context", oldLine, newLine, text });
      oldLine += 1;
      newLine += 1;
      oldRemaining -= 1;
      newRemaining -= 1;
    } else if (marker === "-") {
      if (oldRemaining <= 0) {
        throw new UnifiedDiffParseError("Unified diff hunk range is invalid");
      }
      hunkLines.push({ kind: "deletion", oldLine, text });
      oldLine += 1;
      oldRemaining -= 1;
    } else if (marker === "+") {
      if (newRemaining <= 0) {
        throw new UnifiedDiffParseError("Unified diff hunk range is invalid");
      }
      hunkLines.push({ kind: "addition", newLine, text });
      newLine += 1;
      newRemaining -= 1;
    } else {
      throw new UnifiedDiffParseError(
        "Unified diff hunk contains an invalid line",
      );
    }
    index += 1;
  }

  return {
    hunk: { header: match[0], lines: hunkLines },
    nextIndex: index,
  };
}

function fileFromBlock(file: MutableFile, index: number): UnifiedDiffFile {
  const path = file.newPath ?? file.oldPath;
  if (!path) {
    throw new UnifiedDiffParseError("Unified diff file path is unavailable");
  }
  return {
    id: `${file.layer}:${path}:${index}`,
    layer: file.layer,
    path,
    ...(file.oldPath && file.oldPath !== path ? { oldPath: file.oldPath } : {}),
    kind: file.binary ? "binary" : file.hunks.length > 0 ? "text" : "metadata",
    hunks: file.hunks,
    metadata: file.metadata,
  };
}

export function parseUnifiedDiff(diff: string): UnifiedDiffFile[] {
  if (!diff.trim()) {
    return [];
  }

  const lines = diff.split(/\r?\n/);
  const files: UnifiedDiffFile[] = [];
  let layer: DiffLayer = "Committed";
  let current: MutableFile | undefined;
  const finishCurrent = () => {
    if (current) {
      files.push(fileFromBlock(current, files.length));
      current = undefined;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const heading = layerHeading.exec(line);
    if (heading) {
      finishCurrent();
      layer = heading[1] as DiffLayer;
      continue;
    }
    if (line === "=== Untracked files ===") {
      finishCurrent();
      layer = "Untracked";
      continue;
    }
    if (line.startsWith("diff --git ")) {
      finishCurrent();
      const paths = diffHeaderPaths(line);
      current = {
        layer,
        ...paths,
        binary: false,
        hunks: [],
        metadata: [],
      };
      continue;
    }
    if (!current) {
      if (line.trim()) {
        throw new UnifiedDiffParseError(
          "Diff contains an unsupported patch section",
        );
      }
      continue;
    }

    if (line.startsWith("--- ")) {
      current.oldPath = pathFromHeader(line.slice(4), "a/");
      continue;
    }
    if (line.startsWith("+++ ")) {
      current.newPath = pathFromHeader(line.slice(4), "b/");
      continue;
    }
    const hunk = hunkHeader.exec(line);
    if (hunk) {
      const parsed = parseHunk(lines, index, hunk);
      current.hunks.push(parsed.hunk);
      index = parsed.nextIndex - 1;
      continue;
    }
    if (line === "GIT binary patch" || line.startsWith("Binary files ")) {
      current.binary = true;
      current.metadata.push("Binary file changed");
      continue;
    }
    const pathChange = /^(?:rename|copy) (from|to) (.+)$/.exec(line);
    if (pathChange) {
      const path = unquoteGitPath(pathChange[2]!);
      if (pathChange[1] === "from") {
        current.oldPath = path;
      } else {
        current.newPath = path;
      }
    }
    if (
      /^(?:old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |index |Subproject commit |Submodule )/.test(
        line,
      )
    ) {
      current.metadata.push(line);
      continue;
    }
    if (line.startsWith("\\ No newline at end of file") || current.binary) {
      continue;
    }
    if (line.trim()) {
      throw new UnifiedDiffParseError(
        "Diff file contains an unsupported patch line",
      );
    }
  }

  finishCurrent();
  return files;
}
