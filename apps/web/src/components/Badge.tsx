export type BadgeTone =
  | "demo"
  | "live"
  | "preview"
  | "sample"
  | "status"
  | "working"
  | "queued"
  | "sent"
  | "failed";

interface BadgeProps {
  label: string;
  tone: BadgeTone;
}

export function Badge({ label, tone }: BadgeProps) {
  return (
    <span className="badge" data-tone={tone}>
      {label}
    </span>
  );
}
