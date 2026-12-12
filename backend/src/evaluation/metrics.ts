/** Removes repeats while keeping the first (best-ranked) occurrence. */
export function uniqueInOrder(ids: string[]): string[] {
  return [...new Set(ids)];
}

/** Share of the relevant documents that appear in the first k results. */
export function recallAtK(ranked: string[], gold: string[], k: number): number {
  const top = new Set(ranked.slice(0, k));
  return gold.filter((id) => top.has(id)).length / gold.length;
}

/** 1 / rank of the first relevant document, 0 if none was retrieved. */
export function reciprocalRank(ranked: string[], gold: string[]): number {
  const index = ranked.findIndex((id) => gold.includes(id));
  return index < 0 ? 0 : 1 / (index + 1);
}

export function mean(values: number[]): number {
  return values.length === 0
    ? 0
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** The value below which the given share of the values lies. */
export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

export const round = (value: number, digits = 4) =>
  Number(value.toFixed(digits));

/** Precision, recall and F1 of one class in a multi-class prediction. */
export function classScores<T>(
  pairs: { gold: T; predicted: T }[],
  label: T,
): { precision: number; recall: number; f1: number; support: number } {
  const tp = pairs.filter(
    (p) => p.gold === label && p.predicted === label,
  ).length;
  const predicted = pairs.filter((p) => p.predicted === label).length;
  const support = pairs.filter((p) => p.gold === label).length;
  const precision = predicted ? tp / predicted : 0;
  const recall = support ? tp / support : 0;
  const f1 =
    precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1, support };
}

/** Unweighted mean of the per-class F1: every verdict counts the same. */
export function macroF1<T>(
  pairs: { gold: T; predicted: T }[],
  labels: T[],
): number {
  return mean(labels.map((label) => classScores(pairs, label).f1));
}

/**
 * Deterministic pseudo-random generator (mulberry32), so a bootstrap gives
 * the same interval on every run and the report can be reproduced.
 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 95% percentile-bootstrap interval of a statistic over a sample: the sample
 * is redrawn with replacement `iterations` times. This is how large the
 * "normal fluctuation" of a metric on a sample of this size is.
 */
export function bootstrapInterval<T>(
  items: T[],
  statistic: (sample: T[]) => number,
  iterations = 2000,
  seed = 42,
): { low: number; high: number } {
  if (items.length === 0) return { low: 0, high: 0 };
  const random = seededRandom(seed);
  const values: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const sample = Array.from(
      { length: items.length },
      () => items[Math.floor(random() * items.length)],
    );
    values.push(statistic(sample));
  }
  values.sort((a, b) => a - b);
  return {
    low: values[Math.floor(0.025 * iterations)],
    high: values[Math.min(iterations - 1, Math.floor(0.975 * iterations))],
  };
}
