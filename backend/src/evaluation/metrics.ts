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
