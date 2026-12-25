/** Approximate model-visible text at four UTF-8 bytes per token. */
export function estimateProtocolTextTokens(text: string): number {
  return Math.ceil(new TextEncoder().encode(text).byteLength / 4);
}
