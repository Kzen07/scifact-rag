import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { EMBEDDING_DIMENSIONS } from '../database/schema.js';

/**
 * A failed embedding request. `retryable` separates "try again" (network
 * error, timeout, 429, 5xx) from "retrying cannot help" (unknown model, bad
 * request, a model with the wrong vector size).
 */
export class EmbeddingsError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'EmbeddingsError';
  }
}

interface EmbeddingsResponse {
  data?: { index: number; embedding: number[] }[];
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Turns text into vectors through an OpenAI-compatible `/embeddings` endpoint
 * (Ollama by default).
 *
 * Callers never add the model's task prefixes themselves: `embedDocuments()`
 * and `embedQuery()` do it, so indexing and search cannot disagree on them.
 */
@Injectable()
export class EmbeddingsClient {
  private readonly logger = new Logger(EmbeddingsClient.name);

  /** Stored with every chunk so vectors of different models are never mixed. */
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly documentPrefix: string;
  private readonly queryPrefix: string;
  private readonly batchSize: number;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;

  constructor(config: ConfigService<Env, true>) {
    this.model = config.get('EMBEDDING_MODEL', { infer: true });
    this.baseUrl = config
      .get('EMBEDDING_BASE_URL', { infer: true })
      .replace(/\/+$/, '');
    this.apiKey = config.get('EMBEDDING_API_KEY', { infer: true });
    this.documentPrefix = config.get('EMBEDDING_DOCUMENT_PREFIX', {
      infer: true,
    });
    this.queryPrefix = config.get('EMBEDDING_QUERY_PREFIX', { infer: true });
    this.batchSize = config.get('EMBEDDING_BATCH_SIZE', { infer: true });
    this.timeoutMs = config.get('EMBEDDING_TIMEOUT_MS', { infer: true });
    this.maxAttempts = config.get('EMBEDDING_MAX_ATTEMPTS', { infer: true });
    this.retryBaseMs = config.get('EMBEDDING_RETRY_BASE_MS', { infer: true });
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
      vectors.push(...(await this.requestWithRetry(batch)));
    }
    return vectors;
  }

  /** Exponential backoff with jitter, only for errors a retry can fix. */
  private async requestWithRetry(batch: string[]): Promise<number[][]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.request(batch);
      } catch (error) {
        const retryable = error instanceof EmbeddingsError && error.retryable;
        if (!retryable || attempt >= this.maxAttempts) throw error;

        const delay =
          this.retryBaseMs * 2 ** (attempt - 1) +
          Math.random() * this.retryBaseMs;
        this.logger.warn(
          `Attempt ${attempt} of ${this.maxAttempts} failed: ${error.message} Retrying in ${Math.round(delay)} ms`,
        );
        await sleep(delay);
      }
    }
  }

  private async request(batch: string[]): Promise<number[][]> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({ model: this.model, input: batch }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      const reason =
        cause instanceof Error && cause.name === 'TimeoutError'
          ? `no answer within ${this.timeoutMs} ms`
          : 'connection failed';
      throw new EmbeddingsError(
        `Embedding provider is not reachable at ${this.baseUrl} (${reason}). Is Ollama running?`,
        true,
        { cause },
      );
    }

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new EmbeddingsError(
        `Embedding provider answered ${response.status}: ${detail}`,
        response.status === 429 || response.status >= 500,
      );
    }

    const body = (await response.json()) as EmbeddingsResponse;
    const data = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
    if (data.length !== batch.length) {
      throw new EmbeddingsError(
        `Embedding provider returned ${data.length} vectors for ${batch.length} inputs`,
        false,
      );
    }

    return data.map(({ embedding }) => {
      if (embedding.length !== EMBEDDING_DIMENSIONS) {
        throw new EmbeddingsError(
          `Model "${this.model}" returned vectors of size ${embedding.length}, but the database column is vector(${EMBEDDING_DIMENSIONS})`,
          false,
        );
      }
      return embedding;
    });
  }
}
