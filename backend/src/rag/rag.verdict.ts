import type { ContextSource } from './rag.context.js';
import type { Judgment, Relation } from './rag.prompt.js';

/** The answer of the system for a claim, in SciFact's terms. */
export type Verdict = 'SUPPORT' | 'CONTRADICT' | 'NOT_ENOUGH_INFO';

export interface JudgedSource {
  ref: number;
  relation: Relation;
  finding: string;
}

/**
 * Pairs the model's judgments with the sources that were actually shown to it.
 *
 * The model can only refer to a source by its number. A number that was never
 * in the prompt is ignored, a repeated number counts once, and a source the
 * model skipped counts as NOT_ENOUGH_INFO: nothing the model invents can turn
 * into a citation of a paper it was not given.
 */
export function judgeSources(
  sources: ContextSource[],
  judgment: Judgment,
): JudgedSource[] {
  return sources.map(({ ref }) => {
    const stated = judgment.sources.find((item) => item.ref === ref);
    return {
      ref,
      relation: stated?.relation ?? 'NOT_ENOUGH_INFO',
      finding: stated?.finding ?? '',
    };
  });
}

/**
 * The overall verdict follows from the per-source judgments:
 * - no source supports or contradicts the claim -> NOT_ENOUGH_INFO;
 * - only one kind of evidence -> that verdict;
 * - both kinds -> the kind given by the best-ranked source, since `ref` 1 is
 *   the abstract most similar to the claim.
 */
export function deriveVerdict(judged: JudgedSource[]): Verdict {
  const decisive = judged
    .filter((source) => source.relation !== 'NOT_ENOUGH_INFO')
    .sort((a, b) => a.ref - b.ref);
  if (decisive.length === 0) return 'NOT_ENOUGH_INFO';
  return decisive[0].relation === 'SUPPORTS' ? 'SUPPORT' : 'CONTRADICT';
}

/** Whether a source is evidence for the given verdict. */
export function isCited(relation: Relation, verdict: Verdict): boolean {
  return (
    (verdict === 'SUPPORT' && relation === 'SUPPORTS') ||
    (verdict === 'CONTRADICT' && relation === 'CONTRADICTS')
  );
}
