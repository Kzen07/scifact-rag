import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * One `.env` for the whole project lives in the repository root, next to
 * docker-compose.yml. Resolved from this file's location so it works the same
 * from `src/` (tests) and `dist/` (nest start), whatever the working directory.
 */
export const ENV_FILE = resolve(import.meta.dirname, '../../../.env');

/** Validated once at startup: a missing or malformed variable stops the app. */
export const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),

  // Embeddings: any OpenAI-compatible API. The defaults target a local Ollama.
  EMBEDDING_BASE_URL: z.url().default('http://localhost:11434/v1'),
  EMBEDDING_API_KEY: z.string().default('ollama'),
  /** Stored with every chunk; changing it makes the indexer re-embed. */
  EMBEDDING_MODEL: z.string().min(1).default('nomic-embed-text'),
  /** Task prefixes `nomic-embed-text` was trained with. Empty for models without them. */
  EMBEDDING_DOCUMENT_PREFIX: z.string().default('search_document: '),
  EMBEDDING_QUERY_PREFIX: z.string().default('search_query: '),
  /** The model's context window. Longer inputs are silently truncated by Ollama. */
  EMBEDDING_MAX_INPUT_TOKENS: z.coerce.number().int().positive().default(2048),
  EMBEDDING_BATCH_SIZE: z.coerce.number().int().positive().default(32),
  /** Generous on purpose: the first request after a cold start loads the model. */
  EMBEDDING_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  EMBEDDING_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  EMBEDDING_RETRY_BASE_MS: z.coerce.number().int().nonnegative().default(500),
});

export type Env = z.infer<typeof envSchema>;
