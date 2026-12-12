/**
 * Chooses the NLI thresholds on TRAIN claims, without calling the model again.
 *
 *   npm run eval:tune-nli -- --run ../docs/eval/runs/train-nli-tune-k3.jsonl
 *
 * The run file must come from `eval:rag --engine nli`, which stores the raw
 * scores of every abstract. Each threshold set is replayed through the same
 * code the service uses (judgeByNli + deriveVerdict). To check that the choice
 * is not an accident of this sample, the search is also repeated on each half
 * of the claims and scored on the other half. Dev claims are refused.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { macroF1, round } from '../evaluation/metrics.js';
import {
  deriveVerdict,
  judgeByNli,
  type NliThresholds,
  type Verdict,
} from '../rag/rag.verdict.js';

const VERDICTS: Verdict[] = ['SUPPORT', 'CONTRADICT', 'NOT_ENOUGH_INFO'];
const SUPPORT = [0.2, 0.3, 0.4, 0.5, 0.6];
const CONTRADICT = [0.5, 0.7, 0.9, 0.95, 0.97, 0.98, 0.99, 0.995];
const SIMILARITY = [0.7, 0.72, 0.74, 0.76, 0.78, 0.8, 0.82];

interface Row {
  gold: Verdict;
  error?: string;
  judgments: { ref: number; similarity: number }[];
  nliScores?: { ref: number; entailment: number; contradiction: number }[];
}

const { values } = parseArgs({ options: { run: { type: 'string' } } });
if (!values.run) {
  console.error('--run <file.jsonl> is required');
  process.exit(1);
}
if (values.run.includes('dev-')) {
  console.error('Refusing to tune on dev claims: dev is the independent test.');
  process.exit(1);
}

const rows = (await readFile(values.run, 'utf8'))
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line) as Row)
  // A failed claim says nothing about the thresholds.
  .filter((row) => !row.error);

function score(sample: Row[], t: NliThresholds): number {
  const pairs = sample.map((row) => ({
    gold: row.gold,
    predicted: deriveVerdict(
      (row.nliScores ?? []).map((s) =>
        judgeByNli(
          { ...s, supportSentence: '', contradictSentence: '', sentences: 0 },
          t,
          row.judgments.find((j) => j.ref === s.ref)?.similarity ?? 0,
        ),
      ),
    ),
  }));
  return macroF1(pairs, VERDICTS);
}

function search(sample: Row[]) {
  const grid: (NliThresholds & { macroF1: number })[] = [];
  for (const support of SUPPORT)
    for (const contradict of CONTRADICT)
      for (const minSimilarity of SIMILARITY) {
        const t = { support, contradict, minSimilarity };
        grid.push({ ...t, macroF1: round(score(sample, t), 4) });
      }
  return grid.sort((a, b) => b.macroF1 - a.macroF1);
}

const grid = search(rows);
const untuned = { support: 0.5, contradict: 0.5, minSimilarity: 0.7 };
console.log(`Train claims: ${rows.length}`);
console.log(
  `Untuned 0.5 / 0.5, similarity 0.70: ${round(score(rows, untuned), 4)}`,
);
console.log('Top 8 threshold sets by macro-F1:');
for (const g of grid.slice(0, 8)) console.log(' ', JSON.stringify(g));

const halves = [
  rows.filter((_, i) => i % 2 === 0),
  rows.filter((_, i) => i % 2 === 1),
];
const crossCheck = halves.map((half, k) => {
  const best = search(half)[0];
  const other = halves[1 - k];
  return {
    tunedOnHalf: k,
    best,
    onOtherHalf: round(score(other, best), 4),
    untunedOnOtherHalf: round(score(other, untuned), 4),
  };
});
console.log('Cross-check (tune on one half, score on the other):');
for (const c of crossCheck) console.log(' ', JSON.stringify(c));

const out = resolve(values.run.replace(/\.jsonl$/, '.tuning.json'));
await writeFile(
  out,
  JSON.stringify(
    {
      rows: rows.length,
      untuned: round(score(rows, untuned), 4),
      top: grid.slice(0, 20),
      crossCheck,
    },
    null,
    2,
  ) + '\n',
);
console.log(`Wrote ${out}`);
