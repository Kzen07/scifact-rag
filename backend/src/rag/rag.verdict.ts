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

/**
 * The sentence shown to the user, built from the judgments.
 *
 * The model also writes an explanation, but a small model's free text often
 * disagrees with its own per-abstract labels ("no evidence either way" next to
 * a CONTRADICTS label). A sentence assembled here always matches the verdict
 * and the citations.
 */
export function explainVerdict(
  verdict: Verdict,
  judged: JudgedSource[],
): string {
  if (verdict === 'NOT_ENOUGH_INFO') {
    return `No abstract shown to the model supports or contradicts the claim (${judged.length} checked).`;
  }

  /** "Abstract [1]" or "Abstracts [1], [3]". */
  const name = (sources: JudgedSource[]) =>
    (sources.length === 1 ? 'Abstract ' : 'Abstracts ') +
    sources.map((source) => `[${source.ref}]`).join(', ');

  const cited = judged.filter((source) => isCited(source.relation, verdict));
  const verb =
    (verdict === 'SUPPORT' ? 'support' : 'contradict') +
    (cited.length === 1 ? 's' : '');
  const finding = cited[0].finding.trim().replace(/\.$/, '');

  const opposite = judged.filter(
    (source) =>
      source.relation !== 'NOT_ENOUGH_INFO' &&
      !isCited(source.relation, verdict),
  );
  const conflict =
    opposite.length > 0
      ? ` ${name(opposite)} ${opposite.length === 1 ? 'was' : 'were'} judged the other way; the abstract closest to the claim decides.`
      : '';

  return (
    `${name(cited)} ${verb} the claim` +
    (finding && finding.toLowerCase() !== 'none' ? `: ${finding}.` : '.') +
    conflict
  );
}
