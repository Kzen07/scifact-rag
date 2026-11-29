import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { EmbeddingsClient } from '../embeddings/embeddings.client.js';
import { chunkDocument } from './chunker.js';
import { planIndexing, type IndexingAction } from './indexing.plan.js';
import { IndexingRepository } from './indexing.repository.js';
import { readScifactCorpus, SCIFACT_SOURCE } from './scifact.source.js';
import { estimateTokens } from './tokens.js';

export interface IndexingOptions {
  /** Path to a SciFact `corpus.jsonl`. */
  file: string;
  /** Index only the first N documents of the file. */
  limit?: number;
  /** Re-embed even documents that look unchanged (e.g. after changing a prefix). */
  force?: boolean;
  /** Delete documents that are in the database but no longer in the file. */
  prune?: boolean;
  /** Only report what would be done. */
  dryRun?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface IndexingReport {
  embeddingModel: string;
  documentsInSource: number;
  /** How many documents fall under each action. */
  plan: Record<IndexingAction, number>;
  /** In the database but not in the file. Deleted only with `prune`. */
  orphaned: number;
  deleted: number;
  /** Documents written during this run. */
  documentsWritten: number;
  /** Vectors computed during this run. 0 on a repeated run. */
  chunksEmbedded: number;
  dryRun: boolean;
  durationMs: number;
}

/**
 * The indexing pipeline: read the source, compare it with the database, embed
 * only what changed, write the result.
 */
@Injectable()
export class IndexingService {
  private readonly batchSize: number;
  private readonly maxChunkTokens: number;

  constructor(
    private readonly repository: IndexingRepository,
    private readonly embeddings: EmbeddingsClient,
    config: ConfigService<Env, true>,
  ) {
    this.batchSize = config.get('EMBEDDING_BATCH_SIZE', { infer: true });
    // The task prefix is sent together with the text, so it uses up window too.
    this.maxChunkTokens =
      config.get('EMBEDDING_MAX_INPUT_TOKENS', { infer: true }) -
      estimateTokens(config.get('EMBEDDING_DOCUMENT_PREFIX', { infer: true }));
  }

  async run(options: IndexingOptions): Promise<IndexingReport> {
    const startedAt = performance.now();
    if (options.limit !== undefined && options.prune) {
      throw new Error(
        'limit and prune cannot be combined: every document beyond the limit would be deleted',
      );
    }

    const source = await readScifactCorpus(options.file, options.limit);
    const state = await this.repository.loadState(SCIFACT_SOURCE);
    const plan = planIndexing(source, state, {
      embeddingModel: this.embeddings.model,
      force: options.force,
    });
    // With a limit only part of the file was read, so "missing" means nothing.
    const orphanIds = options.limit === undefined ? plan.orphanIds : [];

    const report: IndexingReport = {
      embeddingModel: this.embeddings.model,
      documentsInSource: source.length,
      plan: { new: 0, changed: 0, reembed: 0, unchanged: 0 },
      orphaned: orphanIds.length,
      deleted: 0,
      documentsWritten: 0,
      chunksEmbedded: 0,
      dryRun: options.dryRun ?? false,
      durationMs: 0,
    };
    for (const item of plan.items) report.plan[item.action]++;

    const pending = plan.items.filter((item) => item.action !== 'unchanged');

    if (!options.dryRun) {
      for (let start = 0; start < pending.length; start += this.batchSize) {
        const batch = pending
          .slice(start, start + this.batchSize)
          .map(({ document, version }) => ({
            document,
            version,
            chunks: chunkDocument(
              document.title,
              document.sentences,
              this.maxChunkTokens,
            ),
          }));

        // The slow and fallible step comes first. If the model is down, this
        // throws before anything about the batch has been written.
        const vectors = await this.embeddings.embedDocuments(
          batch.flatMap((item) => item.chunks.map((chunk) => chunk.content)),
        );

        let next = 0;
        await this.repository.saveBatch(
          batch.map((item) => ({
            ...item,
            chunks: item.chunks.map((chunk) => ({
              ...chunk,
              embedding: vectors[next++],
            })),
          })),
          this.embeddings.model,
        );

        report.documentsWritten += batch.length;
        report.chunksEmbedded += vectors.length;
        options.onProgress?.(report.documentsWritten, pending.length);
      }

      if (options.prune) {
        await this.repository.deleteDocuments(orphanIds);
        report.deleted = orphanIds.length;
      }
    }

    report.durationMs = Math.round(performance.now() - startedAt);
    return report;
  }
}
