/**
 * Characters per token, chosen so the estimate never undercounts.
 *
 * Measured with `nomic-embed-text` on 96 SciFact abstracts spread evenly over
 * the corpus: 3.43 to 5.94 characters per token, median 4.43 (see
 * docs/measurements.md). The lowest observed value is used on purpose: an
 * overestimate only splits a text slightly early, while an underestimate lets
 * the model silently truncate it.
 */
export const CHARS_PER_TOKEN = 3.4;

/** An upper-bound estimate of the number of tokens in a text. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
