import type { TimelineItem } from "@ownerflow/shared";
import { getArray, getString, type JsonRecord } from "../support/json";
import { normalizeTurnItems } from "./protocol";

export function normalizeSnapshotItems(input: {
  turn: JsonRecord | undefined;
  agentName: string;
  now: () => Date;
  pendingCompaction: boolean;
  isRejectedCompactionItem: (itemId: string) => boolean;
  attributeMessage: (item: TimelineItem) => TimelineItem;
}): TimelineItem[] {
  const turnId = getString(input.turn?.id);
  return normalizeTurnItems(
    getArray(input.turn?.items),
    input.agentName,
    input.now,
  )
    .map((item) =>
      input.attributeMessage(
        item.kind === "message" && turnId ? { ...item, turnId } : item,
      ),
    )
    .filter((item) => {
      if (item.kind !== "activity" || item.activityType !== "compaction") {
        return true;
      }
      return (
        !input.isRejectedCompactionItem(item.id) && !input.pendingCompaction
      );
    });
}
