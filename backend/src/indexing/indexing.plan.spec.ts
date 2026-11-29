import { planIndexing, type IndexedState } from './indexing.plan.js';
import { contentHash, type SourceDocument } from './scifact.source.js';

const MODEL = 'nomic-embed-text';

function doc(
  externalId: string,
  text = `Text of ${externalId}.`,
): SourceDocument {
  const title = `Title ${externalId}`;
  return {
    id: `scifact:${externalId}`,
    source: 'scifact',
    externalId,
    title,
    sentences: [text],
    content: text,
    contentHash: contentHash(title, [text]),
    metadata: {},
  };
}

function indexed(
  document: SourceDocument,
  overrides: Partial<IndexedState> = {},
): [string, IndexedState] {
  return [
    document.id,
    {
      contentHash: document.contentHash,
      version: 1,
      embeddingModels: [MODEL],
      ...overrides,
    },
  ];
}

const actions = (plan: ReturnType<typeof planIndexing>) =>
  plan.items.map(
    (item) => `${item.document.externalId}:${item.action}:v${item.version}`,
  );

describe('contentHash', () => {
  it('is stable for the same content and changes with the title or the text', () => {
    const base = contentHash('T', ['a', 'b']);

    expect(contentHash('T', ['a', 'b'])).toBe(base);
    expect(contentHash('T2', ['a', 'b'])).not.toBe(base);
    expect(contentHash('T', ['a', 'c'])).not.toBe(base);
    // sentence boundaries are part of the content
    expect(contentHash('T', ['a b'])).not.toBe(base);
  });
});

describe('planIndexing', () => {
  it('marks every document as new on an empty database', () => {
    const plan = planIndexing([doc('1'), doc('2')], new Map(), {
      embeddingModel: MODEL,
    });

    expect(actions(plan)).toEqual(['1:new:v1', '2:new:v1']);
    expect(plan.orphanIds).toEqual([]);
  });

  it('skips documents whose hash and model are unchanged', () => {
    const a = doc('1');
    const plan = planIndexing([a], new Map([indexed(a)]), {
      embeddingModel: MODEL,
    });

    expect(actions(plan)).toEqual(['1:unchanged:v1']);
  });

  it('re-indexes a document whose content changed and bumps its version', () => {
    const old = doc('1', 'Old text.');
    const edited = doc('1', 'New text.');

    const plan = planIndexing(
      [edited],
      new Map([indexed(old, { version: 3 })]),
      {
        embeddingModel: MODEL,
      },
    );

    expect(actions(plan)).toEqual(['1:changed:v4']);
  });

  it('re-embeds without a version bump when the embedding model changed', () => {
    const a = doc('1');
    const plan = planIndexing(
      [a],
      new Map([indexed(a, { embeddingModels: ['old-model'], version: 2 })]),
      { embeddingModel: MODEL },
    );

    expect(actions(plan)).toEqual(['1:reembed:v2']);
  });

  it('re-embeds a document that has no chunks or chunks from mixed models', () => {
    const a = doc('1');
    const b = doc('2');
    const plan = planIndexing(
      [a, b],
      new Map([
        indexed(a, { embeddingModels: [] }),
        indexed(b, { embeddingModels: [MODEL, 'old-model'] }),
      ]),
      { embeddingModel: MODEL },
    );

    expect(actions(plan)).toEqual(['1:reembed:v1', '2:reembed:v1']);
  });

  it('re-embeds everything with force', () => {
    const a = doc('1');
    const plan = planIndexing([a], new Map([indexed(a)]), {
      embeddingModel: MODEL,
      force: true,
    });

    expect(actions(plan)).toEqual(['1:reembed:v1']);
  });

  it('reports documents that are in the database but not in the source', () => {
    const a = doc('1');
    const gone = doc('2');
    const plan = planIndexing([a], new Map([indexed(a), indexed(gone)]), {
      embeddingModel: MODEL,
    });

    expect(plan.orphanIds).toEqual(['scifact:2']);
  });
});
