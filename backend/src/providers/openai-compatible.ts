import { Logger } from '@nestjs/common';

/**
 * A failed request to a model provider. `retryable` separates "try again"
 * (network error, timeout, 429, 5xx) from "retrying cannot help" (unknown
 * model, bad request, an answer of the wrong shape).
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ProviderError';
  }
}

export interface ProviderOptions {
  /** Used in messages: "Embedding provider", "LLM provider". */
  label: string;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  maxAttempts: number;
  retryBaseMs: number;
  /** Added to "not reachable" messages. Default: "Is Ollama running?" */
  hint?: string;
}

const logger = new Logger('ModelProvider');

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * POSTs JSON to an OpenAI-compatible API (Ollama, OpenAI, DIAL, OpenRouter)
 * and returns the parsed answer. Transient failures are retried with
 * exponential backoff and jitter; the API key never appears in an error.
 */
export async function postJson<T>(
  provider: ProviderOptions,
  path: string,
  body: unknown,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request<T>(provider, path, body);
    } catch (error) {
      const retryable = error instanceof ProviderError && error.retryable;
      if (!retryable || attempt >= provider.maxAttempts) throw error;

      const delay =
        provider.retryBaseMs * 2 ** (attempt - 1) +
        Math.random() * provider.retryBaseMs;
      logger.warn(
        `Attempt ${attempt} of ${provider.maxAttempts} failed: ${error.message} Retrying in ${Math.round(delay)} ms`,
      );
      await sleep(delay);
    }
  }
}

async function request<T>(
  provider: ProviderOptions,
  path: string,
  body: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(provider.baseUrl + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(provider.timeoutMs),
    });
  } catch (cause) {
    const reason =
      cause instanceof Error && cause.name === 'TimeoutError'
        ? `no answer within ${provider.timeoutMs} ms`
        : 'connection failed';
    throw new ProviderError(
      `${provider.label} is not reachable at ${provider.baseUrl} (${reason}). ${provider.hint ?? 'Is Ollama running?'}`,
      true,
      { cause },
    );
  }

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new ProviderError(
      `${provider.label} answered ${response.status}: ${detail}`,
      response.status === 429 || response.status >= 500,
    );
  }

  return (await response.json()) as T;
}
