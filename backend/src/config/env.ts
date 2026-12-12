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

  // Retrieval
  /** How many nearest chunks are fetched as candidates for the prompt. */
  RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(10),
  /**
   * Chunks below this cosine similarity are not shown to the LLM.
   * Calibrated on the train claims: see docs/measurements.md, stage 4.
   */
  RETRIEVAL_MIN_SIMILARITY: z.coerce.number().min(-1).max(1).default(0.7),

  // LLM: any OpenAI-compatible chat API. The defaults target a local Ollama.
  LLM_BASE_URL: z.url().default('http://localhost:11434/v1'),
  LLM_API_KEY: z.string().default('ollama'),
  LLM_MODEL: z.string().min(1).default('llama3.2:3b'),
  /** The model's context window as served by the provider (tokens). */
  LLM_CONTEXT_WINDOW: z.coerce.number().int().positive().default(4096),
  /** Reserved for the answer; the rest of the window is the prompt's budget. */
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(500),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(180_000),
  LLM_MAX_ATTEMPTS: z.coerce.number().int().positive().default(2),
  LLM_RETRY_BASE_MS: z.coerce.number().int().nonnegative().default(1000),

  // RAG
  /**
   * Upper limit of abstracts in one prompt, even if the token budget allows more.
   * Kept small on purpose: every extra abstract is another chance for a small
   * model to see support that is not there.
   */
  RAG_MAX_SOURCES: z.coerce.number().int().positive().default(3),

  // Verdict
  /**
   * Who decides what each abstract says about the claim:
   * - `llm`: the chat model judges all abstracts in one prompt (Module 3);
   * - `nli`: a natural-language-inference model scores every sentence of every
   *   abstract against the claim (Module 4, see docs/IMPROVEMENT-REPORT.md).
   */
  VERDICT_ENGINE: z.enum(['llm', 'nli']).default('llm'),
  /** The NLI verifier service (verifier/server.py). */
  VERIFIER_BASE_URL: z.url().default('http://localhost:8001'),
  VERIFIER_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  /**
   * An abstract counts as evidence only when its best sentence is at least
   * this sure. Tuned on train claims (docs/IMPROVEMENT-REPORT.md).
   */
  VERIFIER_SUPPORT_THRESHOLD: z.coerce.number().min(0).max(1).default(0.3),
  VERIFIER_CONTRADICT_THRESHOLD: z.coerce.number().min(0).max(1).default(0.97),
  /** Abstracts less similar than this are never evidence (NLI engine). */
  VERIFIER_MIN_SIMILARITY: z.coerce.number().min(-1).max(1).default(0.78),
});

export type Env = z.infer<typeof envSchema>;
