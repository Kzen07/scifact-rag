import {
  bootstrapInterval,
  classScores,
  macroF1,
  mean,
  percentile,
  recallAtK,
  reciprocalRank,
  uniqueInOrder,
} from './metrics.js';

describe('retrieval metrics', () => {
  it('uniqueInOrder keeps the best-ranked occurrence of a document', () => {
    expect(uniqueInOrder(['a', 'b', 'a', 'c', 'b'])).toEqual(['a', 'b', 'c']);
  });

  it('recallAtK is the share of relevant documents inside the cut-off', () => {
    const ranked = ['x', 'a', 'y', 'b'];

    expect(recallAtK(ranked, ['a', 'b'], 1)).toBe(0);
    expect(recallAtK(ranked, ['a', 'b'], 2)).toBe(0.5);
    expect(recallAtK(ranked, ['a', 'b'], 4)).toBe(1);
    expect(recallAtK(ranked, ['missing'], 4)).toBe(0);
  });

  it('reciprocalRank uses the first relevant document only', () => {
    expect(reciprocalRank(['a', 'b'], ['a'])).toBe(1);
    expect(reciprocalRank(['x', 'y', 'a', 'b'], ['b', 'a'])).toBeCloseTo(1 / 3);
    expect(reciprocalRank(['x', 'y'], ['a'])).toBe(0);
  });

  it('mean and percentile', () => {
    expect(mean([1, 2, 3])).toBe(2);
    expect(mean([])).toBe(0);
    expect(percentile([5, 1, 3, 2, 4], 0)).toBe(1);
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 1)).toBe(5);
  });
});

describe('verdict metrics', () => {
  const pairs = [
    { gold: 'S', predicted: 'S' },
    { gold: 'S', predicted: 'C' },
    { gold: 'C', predicted: 'C' },
    { gold: 'N', predicted: 'S' },
  ];

  it('classScores counts precision, recall and F1 of one class', () => {
    expect(classScores(pairs, 'S')).toEqual({
      precision: 0.5,
      recall: 0.5,
      f1: 0.5,
      support: 2,
    });
    expect(classScores(pairs, 'N').f1).toBe(0);
  });

  it('macroF1 weighs every class the same', () => {
    // S: 0.5, C: precision 0.5 recall 1 -> 2/3, N: 0
    expect(macroF1(pairs, ['S', 'C', 'N'])).toBeCloseTo((0.5 + 2 / 3 + 0) / 3);
  });

  it('bootstrapInterval is reproducible and contains the point estimate', () => {
    const values = Array.from({ length: 100 }, (_, i) => (i % 4 === 0 ? 1 : 0));
    const stat = (sample: number[]) => mean(sample);
    const first = bootstrapInterval(values, stat);
    expect(bootstrapInterval(values, stat)).toEqual(first);
    expect(first.low).toBeLessThan(0.25);
    expect(first.high).toBeGreaterThan(0.25);
  });
});
