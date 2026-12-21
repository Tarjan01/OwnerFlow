import type { ReactNode } from "react";
import { FileText } from "lucide-react";

export function DocumentListItem({
  name,
  meta,
  depth,
  selected = false,
  onSelect,
  ariaLabel,
  title,
  labelClassName = "typography-medium",
}: {
  name: string;
  meta?: ReactNode;
  depth: number;
  selected?: boolean;
  onSelect: () => void;
  ariaLabel?: string;
  title?: string;
  labelClassName?: string;
}) {
  return (
    <div
      className="tree-row"
      style={{ paddingInlineStart: `${12 + depth * 16}px` }}
    >
      <button
        type="button"
        className="tree-row__button"
        data-selected={selected}
        aria-current={selected ? "true" : undefined}
        aria-label={ariaLabel}
        title={title}
        onClick={onSelect}
      >
        <FileText size={16} />
        <span className="tree-row__content">
          <span className={`tree-row__label ${labelClassName}`}>{name}</span>
          {meta !== undefined ? (
            <span className="tree-row__meta typography-small">{meta}</span>
          ) : null}
        </span>
      </button>
    </div>
  );
}
