import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Verdict } from '../rag/rag.verdict.js';

/** A SciFact claim reduced to what evaluation needs. */
export interface EvalClaim {
  id: number;
  claim: string;
  /** Original ids of the abstracts that prove or disprove the claim. */
  goldDocIds: string[];
  /** What a correct system should answer. */
  goldVerdict: Verdict;
}

interface RawClaim {
  id: number;
  claim: string;
  evidence: Record<string, { sentences: number[]; label: string }[]>;
}

const EVAL_DIR = resolve(import.meta.dirname, '../../../data/eval');

/**
 * Reads the labelled claims of a split. These files are evaluation data: they
 * are read here and nowhere else, and are never indexed.
 */
export async function readClaims(split: 'train' | 'dev'): Promise<EvalClaim[]> {
  const text = await readFile(
    resolve(EVAL_DIR, `claims_${split}.jsonl`),
    'utf8',
  );

  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as RawClaim)
    .map((raw) => {
      const labels = new Set(
        Object.values(raw.evidence).flatMap((sets) => sets.map((s) => s.label)),
      );
      return {
        id: raw.id,
        claim: raw.claim,
        goldDocIds: Object.keys(raw.evidence),
        goldVerdict:
          labels.size === 0
            ? 'NOT_ENOUGH_INFO'
            : labels.has('SUPPORT')
              ? 'SUPPORT'
              : 'CONTRADICT',
      } satisfies EvalClaim;
    });
}
