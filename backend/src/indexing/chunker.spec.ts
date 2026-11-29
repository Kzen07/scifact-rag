import { chunkDocument } from './chunker.js';
import { estimateTokens } from './tokens.js';

describe('chunkDocument', () => {
  it('keeps a document that fits the limit as one chunk', () => {
    const chunks = chunkDocument('Title', ['First.', 'Second.'], 100);

    expect(chunks).toEqual([
      {
        index: 0,
        content: 'Title\nFirst. Second.',
        tokenCount: estimateTokens('Title\nFirst. Second.'),
      },
    ]);
  });

  it('splits an over-long document on sentence boundaries', () => {
    const sentences = Array.from(
      { length: 20 },
      (_, i) => `Sentence number ${i} of the abstract.`,
    );

    const chunks = chunkDocument('Title', sentences, 60);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((c) => c.index)).toEqual(chunks.map((_, i) => i));
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(60);
      expect(chunk.content.startsWith('Title\n')).toBe(true);
      // no sentence is cut in half
      expect(chunk.content.endsWith('of the abstract.')).toBe(true);
    }
  });

  it('splits a document just over the limit into similar halves, not a full chunk and a leftover', () => {
    const sentences = Array.from(
      { length: 12 },
      (_, i) => `Sentence number ${i} of the abstract.`,
    );
    const limit = estimateTokens(`Title\n${sentences.join(' ')}`) - 1;

    const chunks = chunkDocument('Title', sentences, limit);

    expect(chunks).toHaveLength(2);
    const [first, second] = chunks.map((c) => c.tokenCount);
    expect(Math.min(first, second) / Math.max(first, second)).toBeGreaterThan(
      0.7,
    );
  });

  it('loses no text and repeats none when splitting', () => {
    const sentences = Array.from({ length: 30 }, (_, i) => `Fact ${i}.`);

    const chunks = chunkDocument('T', sentences, 20);

    const rebuilt = chunks.map((c) => c.content.slice('T\n'.length)).join(' ');
    expect(rebuilt).toBe(sentences.join(' '));
  });

  it('cuts a single sentence that is longer than the whole budget', () => {
    const chunks = chunkDocument('T', ['x'.repeat(1000)], 50);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(50);
    }
    expect(chunks.map((c) => c.content.slice(2)).join('')).toBe(
      'x'.repeat(1000),
    );
  });

  it('refuses a title that cannot fit at all', () => {
    expect(() => chunkDocument('t'.repeat(500), ['a', 'b'], 10)).toThrow(
      /title alone exceeds/,
    );
  });
});
