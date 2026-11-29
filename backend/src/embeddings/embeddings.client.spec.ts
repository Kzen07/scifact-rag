import type { ConfigService } from '@nestjs/config';
import { envSchema, type Env } from '../config/env.js';
import { EMBEDDING_DIMENSIONS } from '../database/schema.js';
import { ProviderError } from '../providers/openai-compatible.js';
import { EmbeddingsClient } from './embeddings.client.js';

/** A client configured from the schema defaults plus the given overrides. */
function createClient(overrides: Record<string, string> = {}) {
  const env = envSchema.parse({
    DATABASE_URL: 'postgres://u:p@localhost:5433/db',
    EMBEDDING_RETRY_BASE_MS: '0', // no real waiting in tests
    ...overrides,
  });
  const config = {
    get: (key: keyof Env) => env[key],
  } as unknown as ConfigService<Env, true>;
  return new EmbeddingsClient(config);
}

const vector = (fill: number, size = EMBEDDING_DIMENSIONS) =>
  Array.from({ length: size }, () => fill);

/** An OpenAI-style success response with one vector per input. */
function ok(count: number, size = EMBEDDING_DIMENSIONS) {
  return new Response(
    JSON.stringify({
      data: Array.from({ length: count }, (_, index) => ({
        index,
        embedding: vector(index, size),
      })),
    }),
    { status: 200 },
  );
}

/** The `input` array of the n-th request made through the mocked fetch. */
function sentInputs(fetchMock: ReturnType<typeof vi.fn>, call = 0): string[] {
  const init = fetchMock.mock.calls[call][1] as RequestInit;
  return (JSON.parse(init.body as string) as { input: string[] }).input;
}

describe('EmbeddingsClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds the document prefix when embedding documents', async () => {
    fetchMock.mockResolvedValueOnce(ok(2));

    await createClient().embedDocuments(['first', 'second']);

    expect(sentInputs(fetchMock)).toEqual([
      'search_document: first',
      'search_document: second',
    ]);
  });

  it('adds the query prefix when embedding a query', async () => {
    fetchMock.mockResolvedValueOnce(ok(1));

    const result = await createClient().embedQuery('does it work?');

    expect(sentInputs(fetchMock)).toEqual(['search_query: does it work?']);
    expect(result).toHaveLength(EMBEDDING_DIMENSIONS);
  });

  it('splits inputs into batches and keeps their order', async () => {
    fetchMock
      .mockResolvedValueOnce(ok(2))
      .mockResolvedValueOnce(ok(2))
      .mockResolvedValueOnce(ok(1));
    const client = createClient({
      EMBEDDING_BATCH_SIZE: '2',
      EMBEDDING_DOCUMENT_PREFIX: '',
    });

    const vectors = await client.embedDocuments(['a', 'b', 'c', 'd', 'e']);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sentInputs(fetchMock, 0)).toEqual(['a', 'b']);
    expect(sentInputs(fetchMock, 1)).toEqual(['c', 'd']);
    expect(sentInputs(fetchMock, 2)).toEqual(['e']);
    expect(vectors).toHaveLength(5);
  });

  it('restores the input order when the provider answers out of order', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: vector(1) },
            { index: 0, embedding: vector(0) },
          ],
        }),
      ),
    );

    const vectors = await createClient().embedDocuments(['a', 'b']);

    expect(vectors[0][0]).toBe(0);
    expect(vectors[1][0]).toBe(1);
  });

  it('retries a connection failure and then succeeds', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(ok(1));

    await expect(createClient().embedDocuments(['a'])).resolves.toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after the configured attempts with a clear message', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const client = createClient({ EMBEDDING_MAX_ATTEMPTS: '3' });

    await expect(client.embedDocuments(['a'])).rejects.toThrow(
      /not reachable at http:\/\/localhost:11434\/v1 .*Is Ollama running\?/,
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries a 503 but not a 404', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('overloaded', { status: 503 }))
      .mockResolvedValueOnce(ok(1));
    await createClient().embedDocuments(['a']);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      new Response('{"error":{"message":"model not found"}}', { status: 404 }),
    );
    const failure = createClient().embedDocuments(['a']);
    await expect(failure).rejects.toThrow(/answered 404: .*model not found/);
    await expect(failure).rejects.toMatchObject({ retryable: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects vectors whose size does not match the database column', async () => {
    fetchMock.mockResolvedValueOnce(ok(1, 1536));

    const failure = createClient().embedDocuments(['a']);

    await expect(failure).rejects.toBeInstanceOf(ProviderError);
    await expect(failure).rejects.toThrow(/size 1536.*vector\(768\)/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a response with a different number of vectors than inputs', async () => {
    fetchMock.mockResolvedValueOnce(ok(1));

    await expect(createClient().embedDocuments(['a', 'b'])).rejects.toThrow(
      /returned 1 vectors for 2 inputs/,
    );
  });

  it('never puts the API key into an error message', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const client = createClient({
      EMBEDDING_API_KEY: 'key-that-must-stay-private',
      EMBEDDING_MAX_ATTEMPTS: '1',
    });

    await expect(client.embedDocuments(['a'])).rejects.not.toThrow(
      /key-that-must-stay-private/,
    );
  });
});
