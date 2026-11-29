import type { SourceDocument } from './scifact.source.js';

/** What the database already knows about one document. */
export interface IndexedState {
  contentHash: string;
  version: number;
  /** The distinct models its chunks were embedded with. Empty = no chunks. */
  embeddingModels: string[];
}

/**
 * - `new`: not in the database yet.
 * - `changed`: the content hash differs, so the text was edited.
 * - `reembed`: same text, but the vectors are missing or come from another model.
 * - `unchanged`: nothing to do, no embedding call is made.
 */
export type IndexingAction = 'new' | 'changed' | 'reembed' | 'unchanged';

export interface PlanItem {
  document: SourceDocument;
  action: IndexingAction;
  /** The version the document will have after this run. */
  version: number;
}

export interface IndexingPlan {
  items: PlanItem[];
  /** In the database but no longer in the source file. */
  orphanIds: string[];
}

/**
 * Compares the source file with the database and decides, per document, what
 * has to happen. Pure: it reads nothing and writes nothing, so every decision
 * rule can be tested without a database or a model.
 */
export function planIndexing(
  sourceDocuments: SourceDocument[],
  state: Map<string, IndexedState>,
  options: { embeddingModel: string; force?: boolean },
): IndexingPlan {
  const items = sourceDocuments.map((document): PlanItem => {
    const existing = state.get(document.id);
    if (!existing) return { document, action: 'new', version: 1 };

    if (existing.contentHash !== document.contentHash) {
      return { document, action: 'changed', version: existing.version + 1 };
    }

    const vectorsAreCurrent =
      existing.embeddingModels.length === 1 &&
      existing.embeddingModels[0] === options.embeddingModel;

    // The text is the same, so the version stays: only the vectors are redone.
    return {
      document,
      action: vectorsAreCurrent && !options.force ? 'unchanged' : 'reembed',
      version: existing.version,
    };
  });

  const sourceIds = new Set(sourceDocuments.map((document) => document.id));
  const orphanIds = [...state.keys()].filter((id) => !sourceIds.has(id));

  return { items, orphanIds };
}
