export interface TextLineRange {
  start: number;
  contentEnd: number;
  end: number;
}

export interface TextLineSlice {
  text: string;
  startLine: number;
  lineCount: number;
  totalLines: number;
  nextStartLine?: number;
  truncated: boolean;
}

export function textLineRanges(value: string): TextLineRange[] {
  if (value.length === 0) {
    return [];
  }

  const ranges: TextLineRange[] = [];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== "\n") {
      continue;
    }
    ranges.push({
      start,
      contentEnd:
        index > start && value[index - 1] === "\r" ? index - 1 : index,
      end: index + 1,
    });
    start = index + 1;
  }
  if (start < value.length) {
    ranges.push({ start, contentEnd: value.length, end: value.length });
  }
  return ranges;
}

export function sliceTextLines(
  value: string,
  startLine: number,
  requestedLineCount: number,
): TextLineSlice {
  const ranges = textLineRanges(value);
  const totalLines = ranges.length;
  if (startLine > totalLines && !(totalLines === 0 && startLine === 1)) {
    throw new Error("startLine is beyond the document");
  }

  const startIndex = startLine - 1;
  const endIndex = Math.min(startIndex + requestedLineCount, totalLines);
  const startOffset = ranges[startIndex]?.start ?? value.length;
  const endOffset = ranges[endIndex - 1]?.end ?? startOffset;
  const lineCount = endIndex - startIndex;
  const truncated = startIndex > 0 || endIndex < totalLines;
  return {
    text: value.slice(startOffset, endOffset),
    startLine,
    lineCount,
    totalLines,
    ...(endIndex < totalLines ? { nextStartLine: startLine + lineCount } : {}),
    truncated,
  };
}

export function replaceTextLine(
  value: string,
  lineNumber: number,
  expectedLine: string,
  replacementLine: string,
): { currentLine: string; updatedText?: string } | undefined {
  const line = textLineRanges(value)[lineNumber - 1];
  if (!line) {
    return undefined;
  }
  const currentLine = value.slice(line.start, line.contentEnd);
  if (currentLine !== expectedLine) {
    return { currentLine };
  }
  return {
    currentLine,
    updatedText:
      value.slice(0, line.start) +
      replacementLine +
      value.slice(line.contentEnd),
  };
}

export function replaceTextMarkerRange(
  value: string,
  startLine: number,
  confirmPrefix: string,
  endLine: number,
  endSuffix: string,
  replacement: string,
): string {
  if (!confirmPrefix || !endSuffix) {
    throw new Error("confirmPrefix and endSuffix must be non-empty");
  }
  if (endLine < startLine) {
    throw new Error("endLine must not precede startLine");
  }
  const lines = textLineRanges(value);
  const startRange = lines[startLine - 1];
  const endRange = lines[endLine - 1];
  if (!startRange) {
    throw new Error("startLine is beyond the document");
  }
  if (!endRange) {
    throw new Error("endLine is beyond the document");
  }

  const startLineText = value.slice(startRange.start, startRange.contentEnd);
  const prefixIndex = startLineText.indexOf(confirmPrefix);
  if (prefixIndex < 0) {
    throw new Error("confirmPrefix was not found on startLine");
  }
  const startOffset = startRange.start + prefixIndex;
  const suffixSearchStart =
    startLine === endLine ? startOffset + confirmPrefix.length : endRange.start;
  const endLineText = value.slice(suffixSearchStart, endRange.contentEnd);
  const suffixIndex = endLineText.indexOf(endSuffix);
  if (suffixIndex < 0) {
    throw new Error("endSuffix was not found on endLine after confirmPrefix");
  }
  const endOffset = suffixSearchStart + suffixIndex + endSuffix.length;
  return value.slice(0, startOffset) + replacement + value.slice(endOffset);
}

export function deleteTextLines(
  value: string,
  startLine: number,
  requestedLineCount: number,
): { text: string; startLine: number; lineCount: number; totalLines: number } {
  const lines = textLineRanges(value);
  if (startLine > lines.length) {
    throw new Error("startLine is beyond the document");
  }
  const startIndex = startLine - 1;
  const endIndex = Math.min(startIndex + requestedLineCount, lines.length);
  const startOffset = lines[startIndex]?.start ?? value.length;
  const endOffset = lines[endIndex - 1]?.end ?? startOffset;
  return {
    text: value.slice(0, startOffset) + value.slice(endOffset),
    startLine,
    lineCount: endIndex - startIndex,
    totalLines: lines.length,
  };
}
