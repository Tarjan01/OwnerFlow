import { isAbsoluteLocalPath } from "./projectImageReference";

export interface ProjectDocumentReference {
  path: string;
  lineNumber?: number;
}

export function projectDocumentReference(
  source: string,
): ProjectDocumentReference | null {
  let value = source.trim();
  if (!value) return null;

  let lineNumber: number | undefined;
  const lineFragment = value.match(/#L(\d+)$/i);
  if (lineFragment) {
    lineNumber = Number(lineFragment[1]);
    value = value.slice(0, lineFragment.index);
  }
  if (value.includes("#") || value.includes("?")) return null;

  const isFileUrl = /^file:/i.test(value);
  if (isFileUrl) {
    try {
      const url = new URL(value);
      if (
        url.protocol !== "file:" ||
        (url.hostname !== "" && url.hostname !== "localhost") ||
        url.search
      ) {
        return null;
      }
      value = url.pathname;
    } catch {
      return null;
    }
  }

  if (lineNumber === undefined) {
    const lineSuffix = value.match(/:(\d+)$/);
    if (lineSuffix) {
      lineNumber = Number(lineSuffix[1]);
      value = value.slice(0, lineSuffix.index);
    }
  }
  if (
    lineNumber !== undefined &&
    (!Number.isSafeInteger(lineNumber) || lineNumber < 1)
  ) {
    return null;
  }

  let path: string;
  try {
    path = decodeURIComponent(value).replace(/\\/g, "/");
  } catch {
    return null;
  }
  if (isFileUrl) path = path.replace(/^\/(?=[a-z]:\/)/i, "");
  if (
    !isAbsoluteLocalPath(path) ||
    path.startsWith("//") ||
    path.endsWith("/")
  ) {
    return null;
  }

  return {
    path,
    ...(lineNumber === undefined ? {} : { lineNumber }),
  };
}
