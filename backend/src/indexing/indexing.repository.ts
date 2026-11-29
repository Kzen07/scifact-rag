import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../database/database.js';
import { chunks, documents } from '../database/schema.js';
import type { Chunk } from './chunker.js';
import type { IndexedState } from './indexing.plan.js';
import type { SourceDocument } from './scifact.source.js';

/** A document together with everything that has to be written for it. */
export interface DocumentToSave {
  document: SourceDocument;
  version: number;
  chunks: (Chunk & { embedding: number[] })[];
}

@Injectable()
export class IndexingRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /** One query for the whole source: id -> hash, version and embedding models. */
  async loadState(source: string): Promise<Map<string, IndexedState>> {
    const rows = await this.db
      .select({
        id: documents.id,
        contentHash: documents.contentHash,
        version: documents.version,
        embeddingModels: sql<
          string[]
        >`coalesce(array_agg(distinct ${chunks.embeddingModel}) filter (where ${chunks.embeddingModel} is not null), '{}')`,
      })
      .from(documents)
      .leftJoin(chunks, eq(chunks.documentId, documents.id))
      .where(eq(documents.source, source))
      .groupBy(documents.id);

    return new Map(rows.map(({ id, ...state }) => [id, state]));
  }

  /**
   * Writes a batch in ONE transaction: upsert the documents, drop their old
   * chunks, insert the new ones.
   *
   * This is what keeps the index consistent. A stored content hash always
   * means "the chunks for exactly this content are in the table": either the
   * whole batch is visible, or none of it is.
   */
  async saveBatch(items: DocumentToSave[], embeddingModel: string) {
    if (items.length === 0) return;
    const now = new Date();

    await this.db.transaction(async (tx) => {
      await tx
        .insert(documents)
        .values(
          items.map(({ document, version }) => ({
            id: document.id,
            source: document.source,
            externalId: document.externalId,
            title: document.title,
            content: document.content,
            contentHash: document.contentHash,
            version,
            metadata: document.metadata,
            indexedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: documents.id,
          set: {
            title: sql`excluded.title`,
            content: sql`excluded.content`,
            contentHash: sql`excluded.content_hash`,
            version: sql`excluded.version`,
            metadata: sql`excluded.metadata`,
            indexedAt: sql`excluded.indexed_at`,
            updatedAt: now,
          },
        });

      await tx.delete(chunks).where(
        inArray(
          chunks.documentId,
          items.map(({ document }) => document.id),
        ),
      );

      await tx.insert(chunks).values(
        items.flatMap(({ document, chunks: documentChunks }) =>
          documentChunks.map((chunk) => ({
            documentId: document.id,
            chunkIndex: chunk.index,
            content: chunk.content,
            tokenCount: chunk.tokenCount,
            embedding: chunk.embedding,
            embeddingModel,
          })),
        ),
      );
    });
  }

  /** Chunks go with their documents through the foreign key's cascade. */
  async deleteDocuments(ids: string[]) {
    if (ids.length === 0) return;
    await this.db.delete(documents).where(inArray(documents.id, ids));
  }
}
