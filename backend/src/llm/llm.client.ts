import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import {
  postJson,
  ProviderError,
  type ProviderOptions,
} from '../providers/openai-compatible.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  /**
   * Forces the answer to be JSON matching this schema. The provider constrains
   * generation itself, so even a small model cannot return malformed JSON or a
   * value outside an enum.
   */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  maxTokens?: number;
}

export interface ChatCompletion {
  content: string;
  promptTokens: number;
  completionTokens: number;
  /** `length` means the answer was cut off by the token limit. */
  finishReason: string;
}

interface ChatResponse {
  choices?: { message?: { content?: string }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * Request-response client for an OpenAI-compatible `/chat/completions`
 * endpoint (Ollama by default; OpenAI, EPAM DIAL or OpenRouter by changing the
 * base URL, key and model).
 */
@Injectable()
export class LlmClient {
  readonly model: string;
  /** Prompt and answer together must fit in this many tokens. */
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  private readonly provider: ProviderOptions;

  constructor(config: ConfigService<Env, true>) {
    this.model = config.get('LLM_MODEL', { infer: true });
    this.contextWindow = config.get('LLM_CONTEXT_WINDOW', { infer: true });
    this.maxOutputTokens = config.get('LLM_MAX_OUTPUT_TOKENS', { infer: true });
    this.provider = {
      label: 'LLM provider',
      baseUrl: config.get('LLM_BASE_URL', { infer: true }).replace(/\/+$/, ''),
      apiKey: config.get('LLM_API_KEY', { infer: true }),
      timeoutMs: config.get('LLM_TIMEOUT_MS', { infer: true }),
      maxAttempts: config.get('LLM_MAX_ATTEMPTS', { infer: true }),
      retryBaseMs: config.get('LLM_RETRY_BASE_MS', { infer: true }),
    };
  }

  async chat(
    messages: ChatMessage[],
    options: ChatOptions = {},
  ): Promise<ChatCompletion> {
    const body = await postJson<ChatResponse>(
      this.provider,
      '/chat/completions',
      {
        model: this.model,
        messages,
        // Fact checking must be repeatable: no sampling.
        temperature: 0,
        max_tokens: options.maxTokens ?? this.maxOutputTokens,
        ...(options.jsonSchema && {
          response_format: {
            type: 'json_schema',
            json_schema: { ...options.jsonSchema, strict: true },
          },
        }),
      },
    );

    const choice = body.choices?.[0];
    const content = choice?.message?.content;
    if (!content) {
      throw new ProviderError('LLM provider returned an empty answer', false);
    }

    return {
      content,
      promptTokens: body.usage?.prompt_tokens ?? 0,
      completionTokens: body.usage?.completion_tokens ?? 0,
      finishReason: choice.finish_reason ?? 'unknown',
    };
  }
}
