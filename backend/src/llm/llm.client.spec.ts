import type { ConfigService } from '@nestjs/config';
import { envSchema, type Env } from '../config/env.js';
import { LlmClient } from './llm.client.js';

function createClient(overrides: Record<string, string> = {}) {
  const env = envSchema.parse({
    DATABASE_URL: 'postgres://u:p@localhost:5433/db',
    LLM_RETRY_BASE_MS: '0',
    ...overrides,
  });
  const config = {
    get: (key: keyof Env) => env[key],
  } as unknown as ConfigService<Env, true>;
  return new LlmClient(config);
}

const completion = (content: string, finishReason = 'stop') =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: finishReason }],
      usage: { prompt_tokens: 120, completion_tokens: 30 },
    }),
  );

function sentBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, any> {
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, any>;
}

describe('LlmClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends a deterministic chat request and returns the answer with token usage', async () => {
    fetchMock.mockResolvedValueOnce(completion('Hello.'));

    const result = await createClient().chat([{ role: 'user', content: 'Hi' }]);

    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost:11434/v1/chat/completions',
    );
    expect(sentBody(fetchMock)).toMatchObject({
      model: 'llama3.2:3b',
      temperature: 0,
      max_tokens: 500,
      messages: [{ role: 'user', content: 'Hi' }],
    });
    expect(sentBody(fetchMock)).not.toHaveProperty('response_format');
    expect(result).toEqual({
      content: 'Hello.',
      promptTokens: 120,
      completionTokens: 30,
      finishReason: 'stop',
    });
  });

  it('asks for schema-constrained JSON when a schema is given', async () => {
    fetchMock.mockResolvedValueOnce(completion('{"ok":true}'));
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } } };

    await createClient().chat([{ role: 'user', content: 'Hi' }], {
      jsonSchema: { name: 'answer', schema },
    });

    expect(sentBody(fetchMock).response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'answer', schema, strict: true },
    });
  });

  it('reports a truncated answer through finishReason', async () => {
    fetchMock.mockResolvedValueOnce(completion('{"cut', 'length'));

    const result = await createClient().chat([{ role: 'user', content: 'Hi' }]);

    expect(result.finishReason).toBe('length');
  });

  it('fails with a clear message when the provider is down', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(
      createClient().chat([{ role: 'user', content: 'Hi' }]),
    ).rejects.toThrow(/LLM provider is not reachable at .*Is Ollama running\?/);
    expect(fetchMock).toHaveBeenCalledTimes(2); // LLM_MAX_ATTEMPTS default
  });

  it('rejects an empty answer', async () => {
    fetchMock.mockResolvedValueOnce(completion(''));

    await expect(
      createClient().chat([{ role: 'user', content: 'Hi' }]),
    ).rejects.toThrow(/empty answer/);
  });
});
