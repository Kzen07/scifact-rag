import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { cosineDistance, eq, sql } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.js';
import { chunks, documents } from '../database/schema.js';
import { EmbeddingsClient } from '../embeddings/embeddings.client.js';

export interface RetrievedChunk {
  /** The paper's id in the source dataset (SciFact `doc_id`). */
  docId: string;
  title: string;
  chunkIndex: number;
  /** Title + text, exactly as it was embedded. */
  content: string;
  tokenCount: number;
  /** Cosine similarity to the query, 1 = identical direction. */
  similarity: number;
}

/**
 * Semantic search: embed the query, return the nearest chunks.
 *
 * A high similarity means "about the same topic". It does NOT mean the
 * abstract confirms the claim: an abstract that refutes a claim is just as
 * close to it as one that supports it. Deciding that is the LLM's job.
 */
@Injectable()
export class RetrievalService {
  private readonly topK: number;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly embeddings: EmbeddingsClient,
    config: ConfigService<Env, true>,
  ) {
    this.topK = config.get('RETRIEVAL_TOP_K', { infer: true });
  }

  async search(query: string, limit = this.topK): Promise<RetrievedChunk[]> {
    const vector = await this.embeddings.embedQuery(query);
    const distance = cosineDistance(chunks.embedding, vector);

    // Exact search: no ANN index, every vector is compared (see README).
    return (
      this.db
        .select({
          docId: documents.externalId,
          title: documents.title,
          chunkIndex: chunks.chunkIndex,
          content: chunks.content,
          tokenCount: chunks.tokenCount,
          similarity: sql<number>`1 - (${distance})`.mapWith(Number),
        })
        .from(chunks)
        .innerJoin(documents, eq(documents.id, chunks.documentId))
        // Vectors of another model live in a different space: never compare them.
        .where(eq(chunks.embeddingModel, this.embeddings.model))
        .orderBy(distance)
        .limit(limit)
    );
  }
}
