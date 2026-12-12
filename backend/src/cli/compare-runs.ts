/**
 * Compares two evaluation runs on the same claims, claim by claim.
 *
 *   npm run eval:compare -- docs/eval/runs/dev-A.jsonl docs/eval/runs/dev-B.jsonl
 *
 * Prints macro-F1 and accuracy of both, the relative gain, and a 95% paired
 * bootstrap interval of the macro-F1 difference: the same resampled claims are
 * scored for both systems, so the interval shows whether the gain is larger
 * than the fluctuation a sample of this size produces anyway.
 */
import { readFile } from 'node:fs/promises';
import { macroF1, mean, round, seededRandom } from '../evaluation/metrics.js';
import type { Verdict } from '../rag/rag.verdict.js';

const VERDICTS: Verdict[] = ['SUPPORT', 'CONTRADICT', 'NOT_ENOUGH_INFO'];

interface Row {
  id: number;
  gold: Verdict;
  predicted: Verdict | null;
  ms: number;
}

async function load(file: string): Promise<Map<number, Row>> {
  const rows = (await readFile(file, 'utf8'))
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Row)
    .filter((row) => row.predicted !== null);
  return new Map(rows.map((row) => [row.id, row]));
}

const [fileA, fileB] = process.argv.slice(2);
if (!fileA || !fileB) {
  console.error('Usage: compare-runs <baseline.jsonl> <candidate.jsonl>');
  process.exit(1);
}
const a = await load(fileA);
const b = await load(fileB);
const ids = [...a.keys()].filter((id) => b.has(id));

const pairsOf = (run: Map<number, Row>, sample: number[]) =>
  sample.map((id) => ({
    gold: run.get(id)!.gold,
    predicted: run.get(id)!.predicted!,
  }));
const f1 = (run: Map<number, Row>, sample: number[]) =>
  macroF1(pairsOf(run, sample), VERDICTS);
const acc = (run: Map<number, Row>, sample: number[]) =>
  mean(pairsOf(run, sample).map((p) => (p.gold === p.predicted ? 1 : 0)));

const random = seededRandom(7);
const deltas: number[] = [];
for (let i = 0; i < 2000; i++) {
  const sample = ids.map(() => ids[Math.floor(random() * ids.length)]);
  deltas.push(f1(b, sample) - f1(a, sample));
}
deltas.sort((x, y) => x - y);

// McNemar on correctness: claims only one of the two systems got right.
const onlyA = ids.filter(
  (id) =>
    a.get(id)!.predicted === a.get(id)!.gold &&
    b.get(id)!.predicted !== b.get(id)!.gold,
).length;
const onlyB = ids.filter(
  (id) =>
    b.get(id)!.predicted === b.get(id)!.gold &&
    a.get(id)!.predicted !== a.get(id)!.gold,
).length;
const chi2 =
  onlyA + onlyB ? (Math.abs(onlyA - onlyB) - 1) ** 2 / (onlyA + onlyB) : 0;

const f1A = f1(a, ids);
const f1B = f1(b, ids);
const latency = (run: Map<number, Row>) => {
  const ms = ids.map((id) => run.get(id)!.ms).sort((x, y) => x - y);
  return round(ms[Math.floor(ms.length / 2)] / 1000, 2);
};
const result = {
  claims: ids.length,
  baseline: {
    file: fileA,
    macroF1: round(f1A, 3),
    accuracy: round(acc(a, ids), 3),
    medianSeconds: latency(a),
  },
  candidate: {
    file: fileB,
    macroF1: round(f1B, 3),
    accuracy: round(acc(b, ids), 3),
    medianSeconds: latency(b),
  },
  macroF1Delta: round(f1B - f1A, 3),
  macroF1RelativeGain: round((f1B - f1A) / f1A, 3),
  macroF1DeltaCi95: [round(deltas[50], 3), round(deltas[1949], 3)],
  // Lower bound of the gain, relative: the "above fluctuation" check.
  relativeGainLowerBound: round(deltas[50] / f1A, 3),
  relativeGainCi95: [round(deltas[50] / f1A, 3), round(deltas[1949] / f1A, 3)],
  // Share of resamples in which the gain is above zero / at least +30%.
  probabilityBetter: round(
    deltas.filter((d) => d > 0).length / deltas.length,
    3,
  ),
  probabilityGainAtLeast30pct: round(
    deltas.filter((d) => d >= 0.3 * f1A).length / deltas.length,
    3,
  ),
  mcnemar: {
    onlyBaselineCorrect: onlyA,
    onlyCandidateCorrect: onlyB,
    chi2: round(chi2, 2),
    significantAt005: chi2 > 3.841,
  },
};
console.log(JSON.stringify(result, null, 2));
