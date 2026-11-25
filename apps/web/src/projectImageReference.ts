export function isAbsoluteLocalPath(path: string): boolean {
  return path.startsWith("/") || /^[a-z]:\//i.test(path);
}

export function imageReferencePath(source: string): string | null {
  let path = source.trim();
  if (!path || path.startsWith("//")) return null;

  if (/^file:/i.test(path)) {
    try {
      const fileUrl = new URL(path);
      if (
        fileUrl.protocol !== "file:" ||
        (fileUrl.hostname !== "" && fileUrl.hostname !== "localhost")
      ) {
        return null;
      }
      path = fileUrl.pathname.replace(/^\/(?=[a-z]:\/)/i, "");
    } catch {
      return null;
    }
  } else if (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) {
    return null;
  }

  const suffixIndex = path.search(/[?#]/);
  if (suffixIndex >= 0) path = path.slice(0, suffixIndex);

  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }

  path = path.replace(/\\/g, "/");
  if (isAbsoluteLocalPath(path)) return path;

  if (path.startsWith("./")) path = path.slice(2);
  const segments = path.split("/");
  if (
    segments.length === 0 ||
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    return null;
  }

  return segments.join("/");
}
