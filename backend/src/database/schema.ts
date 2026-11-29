import {
  bigint,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from 'drizzle-orm/pg-core';

/** Output size of `nomic-embed-text`. Changing the model means a new migration. */
export const EMBEDDING_DIMENSIONS = 768;

/**
 * One row per source document (a SciFact abstract).
 *
 * `id` is a stable identifier built from the source and the document's
 * original id (`scifact:4983`), so re-running the indexer always addresses the
 * same row. `externalId` keeps the original id on its own: evaluation compares
 * retrieved documents against SciFact's labels by that value.
 */
export const documents = pgTable(
  'documents',
  {
    id: text().primaryKey(),
    source: text().notNull(),
    externalId: text('external_id').notNull(),
    title: text().notNull(),
    content: text().notNull(),
    /** SHA-256 of title + content. Unchanged hash = nothing to re-embed. */
    contentHash: text('content_hash').notNull(),
    /** Incremented each time the content changes and the document is re-indexed. */
    version: integer().notNull().default(1),
    metadata: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    indexedAt: timestamp('indexed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('documents_source_external_id_uq').on(t.source, t.externalId),
  ],
);

/**
 * Searchable fragments. A short abstract is exactly one chunk; only abstracts
 * that exceed the embedding model's window are split.
 *
 * There is deliberately no ANN index (HNSW/IVFFlat) on `embedding`: with a few
 * thousand vectors a sequential scan is exact (100% recall) and takes
 * milliseconds.
 */
export const chunks = pgTable(
  'chunks',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    chunkIndex: integer('chunk_index').notNull(),
    content: text().notNull(),
    /** Used to fit retrieved chunks into the LLM's context window. */
    tokenCount: integer('token_count').notNull(),
    embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    /** Vectors from different models are not comparable, so each row says which model made it. */
    embeddingModel: text('embedding_model').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('chunks_document_chunk_uq').on(t.documentId, t.chunkIndex),
  ],
);

export type DocumentRow = typeof documents.$inferSelect;
export type NewDocumentRow = typeof documents.$inferInsert;
export type ChunkRow = typeof chunks.$inferSelect;
export type NewChunkRow = typeof chunks.$inferInsert;
