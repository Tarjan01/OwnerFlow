import { FileTypeIcon } from "./fileDisplay";

export function DocumentListItem({
  name,
  meta,
  depth,
  selected = false,
  onSelect,
  ariaLabel,
  title,
}: {
  name: string;
  meta?: string;
  depth: number;
  selected?: boolean;
  onSelect: () => void;
  ariaLabel?: string;
  title?: string;
}) {
  return (
    <div
      className="tree-row"
      style={{ paddingInlineStart: `${12 + depth * 16}px` }}
    >
      <button
        type="button"
        className="tree-row__button document-list-item"
        data-document-row="true"
        data-selected={selected}
        aria-current={selected ? "true" : undefined}
        aria-label={ariaLabel ?? (meta ? `${name}, ${meta}` : name)}
        title={title ?? name}
        onClick={onSelect}
      >
        <FileTypeIcon path={name} />
        <span className="document-list-item__label typography-medium">
          {name}
        </span>
        <span className="document-list-item__meta typography-small">
          {meta}
        </span>
      </button>
    </div>
  );
}
