import {
  isPendingTimelineAction,
  type TimelineActionItem,
  type TimelineItem,
} from "./domain";

const unavailableApproval = Symbol("unavailableApproval");
type UnavailableApproval = TimelineActionItem & {
  [unavailableApproval]: true;
};

export function isUnavailableApproval(
  item: TimelineItem,
): item is UnavailableApproval {
  return (
    item.kind === "action" &&
    item.status === "failed" &&
    unavailableApproval in item
  );
}

export function missingApprovals(
  previous: readonly TimelineItem[],
  current: readonly TimelineItem[],
): UnavailableApproval[] {
  const unresolved = previous.filter(
    (item): item is TimelineActionItem =>
      item.kind === "action" &&
      (isPendingTimelineAction(item) || isUnavailableApproval(item)),
  );
  if (!unresolved.length) {
    return [];
  }
  const currentIds = new Set(current.map((item) => item.id));
  return unresolved
    .filter((item) => !currentIds.has(item.id))
    .map((item) => ({
      ...item,
      status: "failed",
      error: "Approval request is no longer available.",
      [unavailableApproval]: true,
    }));
}
