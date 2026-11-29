import {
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
