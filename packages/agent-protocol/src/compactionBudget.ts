export interface CompactionBudgetInput {
  /** Total tokens from the most recent valid provider usage for this context. */
  contextTokens: number;
  /** Estimated tokens added after that usage sample, excluding already sampled output. */
  postSampleAdditionalTokens: number;
  modelContextWindowTokens: number;
  reservedTokens: number;
  softThresholdTokens?: number;
}

export const DEFAULT_PROTOCOL_COMPACTION_TOKEN_LIMIT = 272_000;
export const MAX_PROTOCOL_COMPACTION_TOKEN_LIMIT = 1_000_000;

export function shouldCompactBeforeNextRequest(
  input: CompactionBudgetInput,
): boolean {
  const triggerAtTokens = Math.min(
    input.softThresholdTokens ?? DEFAULT_PROTOCOL_COMPACTION_TOKEN_LIMIT,
    MAX_PROTOCOL_COMPACTION_TOKEN_LIMIT,
    input.modelContextWindowTokens - input.reservedTokens,
  );

  return (
    input.contextTokens + input.postSampleAdditionalTokens >= triggerAtTokens
  );
}
