import { MAX_PROTOCOL_COMPACTION_TOKEN_LIMIT } from "./compactionBudget";

/** Validate an optional per-agent soft limit without changing budget clamping. */
export function validateProtocolCompactionTokenLimit(
  value: unknown,
  field = "modelAutoCompactTokenLimit",
): number | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_PROTOCOL_COMPACTION_TOKEN_LIMIT
  ) {
    throw new Error(
      `${field} must be an integer from 1 to ${MAX_PROTOCOL_COMPACTION_TOKEN_LIMIT}`,
    );
  }
  return value;
}

export function isValidProtocolCompactionTokenLimit(value: unknown): boolean {
  try {
    validateProtocolCompactionTokenLimit(value);
    return true;
  } catch {
    return false;
  }
}
