import type { FormatPath } from "../../../displayPath";

export function FullPathDetails({
  path,
  formatPath,
}: {
  path: string;
  formatPath?: FormatPath;
}) {
  if (!formatPath || formatPath(path) === path) return null;

  return (
    <details>
      <summary>Show full path</summary>
      <code className="timeline-card__meta-value" aria-label={path}>
        {path}
      </code>
    </details>
  );
}
