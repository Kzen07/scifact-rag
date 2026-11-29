import type { RetrievedChunk } from '../retrieval/retrieval.service.js';

/** A retrieved chunk that made it into the prompt, with its number there. */
export interface ContextSource extends RetrievedChunk {
  /** 1-based number the LLM sees: `[1]`, `[2]`, ... */
  ref: number;
}

export interface ContextSelection {
  sources: ContextSource[];
  /** Candidates dropped because they are not similar enough to the claim. */
  belowThreshold: number;
  /** Candidates dropped because they did not fit the token budget. */
  overBudget: number;
}

/**
 * Decides which retrieved chunks are shown to the LLM.
 *
 * Candidates arrive best first. One is taken when it is similar enough, there
 * is room for another source, and it fits the remaining token budget. A chunk
 * that does not fit is skipped rather than ending the selection: a shorter one
 * further down may still fit.
 */
export function selectContext(
  candidates: RetrievedChunk[],
  options: { minSimilarity: number; tokenBudget: number; maxSources: number },
): ContextSelection {
  const selection: ContextSelection = {
    sources: [],
    belowThreshold: 0,
    overBudget: 0,
  };
  let remaining = options.tokenBudget;

  for (const candidate of candidates) {
    if (candidate.similarity < options.minSimilarity) {
      selection.belowThreshold++;
      continue;
    }
    // Full: keep going only to count how many candidates miss the threshold.
    if (selection.sources.length >= options.maxSources) continue;
    if (candidate.tokenCount > remaining) {
      selection.overBudget++;
      continue;
    }
    remaining -= candidate.tokenCount;
    selection.sources.push({ ...candidate, ref: selection.sources.length + 1 });
  }

  return selection;
}
