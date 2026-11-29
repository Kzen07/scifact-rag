import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { EMBEDDING_DIMENSIONS } from '../database/schema.js';
import {
  postJson,
  ProviderError,
  type ProviderOptions,
} from '../providers/openai-compatible.js';

interface EmbeddingsResponse {
  data?: { index: number; embedding: number[] }[];
}

/**
 * Turns text into vectors through an OpenAI-compatible `/embeddings` endpoint
 * (Ollama by default).
 *
 * Callers never add the model's task prefixes themselves: `embedDocuments()`
 * and `embedQuery()` do it, so indexing and search cannot disagree on them.
 */
@Injectable()
export class EmbeddingsClient {
  /** Stored with every chunk so vectors of different models are never mixed. */
  readonly model: string;
  private readonly provider: ProviderOptions;
  private readonly documentPrefix: string;
  private readonly queryPrefix: string;
  private readonly batchSize: number;

  constructor(config: ConfigService<Env, true>) {
    this.model = config.get('EMBEDDING_MODEL', { infer: true });
    this.provider = {
      label: 'Embedding provider',
      baseUrl: config
        .get('EMBEDDING_BASE_URL', { infer: true })
        .replace(/\/+$/, ''),
      apiKey: config.get('EMBEDDING_API_KEY', { infer: true }),
      timeoutMs: config.get('EMBEDDING_TIMEOUT_MS', { infer: true }),
      maxAttempts: config.get('EMBEDDING_MAX_ATTEMPTS', { infer: true }),
      retryBaseMs: config.get('EMBEDDING_RETRY_BASE_MS', { infer: true }),
    };
    this.documentPrefix = config.get('EMBEDDING_DOCUMENT_PREFIX', {
      infer: true,
    });
    this.queryPrefix = config.get('EMBEDDING_QUERY_PREFIX', { infer: true });
    this.batchSize = config.get('EMBEDDING_BATCH_SIZE', { infer: true });
  }

  /** Vectors for texts that will be stored and searched. Order is preserved. */
  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.embed(texts.map((text) => this.documentPrefix + text));
  }

  /** The vector of a user's search query. */
  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.embed([this.queryPrefix + text]);
    return vector;
  }

  private async embed(inputs: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let start = 0; start < inputs.length; start += this.batchSize) {
      const batch = inputs.slice(start, start + this.batchSize);
      vectors.push(...(await this.request(batch)));
    }
    return vectors;
  }

  private async request(batch: string[]): Promise<number[][]> {
    const body = await postJson<EmbeddingsResponse>(
      this.provider,
      '/embeddings',
      { model: this.model, input: batch },
    );

    const data = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
    if (data.length !== batch.length) {
      throw new ProviderError(
        `Embedding provider returned ${data.length} vectors for ${batch.length} inputs`,
        false,
      );
    }

    return data.map(({ embedding }) => {
      if (embedding.length !== EMBEDDING_DIMENSIONS) {
        throw new ProviderError(
          `Model "${this.model}" returned vectors of size ${embedding.length}, but the database column is vector(${EMBEDDING_DIMENSIONS})`,
          false,
        );
      }
      return embedding;
    });
  }
}
