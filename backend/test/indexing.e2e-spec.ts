/**
 * The indexing pipeline against a REAL PostgreSQL + pgvector, with the
 * embedding model replaced by a deterministic fake. This checks what unit
 * tests cannot: the SQL, the transaction and the idempotency of repeated runs.
 *
 * Requires the database from docker-compose.yml to be running. The tests use
 * their own database (`scifact_test`) and never touch the indexed corpus.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { IndexingService } from '../src/indexing/indexing.service.js';
import type { RetrievalService } from '../src/retrieval/retrieval.service.js';

const TEST_DATABASE = 'scifact_test';
const DIMENSIONS = 768;

interface CorpusLine {
  doc_id: number;
  title: string;
  abstract: string[];
  structured?: boolean;
}

/** Stands in for the model: same text -> same vector, and every call is recorded. */
class FakeEmbeddings {
  model = 'fake-model';
  calls: string[][] = [];
  /** Make the n-th call fail, as if the model went down mid-run. */
  failOnCall?: number;

  embedDocuments(texts: string[]): Promise<number[][]> {
    this.calls.push(texts);
    if (this.calls.length === this.failOnCall) {
      return Promise.reject(new Error('model is down'));
    }
    return Promise.resolve(texts.map(vectorFor));
  }

  /** A query gets the same vector as a document with identical text. */
  embedQuery(text: string): Promise<number[]> {
    return Promise.resolve(vectorFor(text));
  }

  get embeddedTexts() {
    return this.calls.flat();
  }

  reset() {
    this.model = 'fake-model';
    this.calls = [];
    this.failOnCall = undefined;
  }
}

function vectorFor(text: string): number[] {
  const digest = createHash('sha256').update(text).digest();
  return Array.from(
    { length: DIMENSIONS },
    (_, i) => digest[i % digest.length] / 255,
  );
}

const line = (id: number, text = `Finding of paper ${id}.`): CorpusLine => ({
  doc_id: id,
  title: `Paper ${id}`,
  abstract: [`Background of paper ${id}.`, text],
});

describe('Indexing pipeline (real database, fake embeddings)', () => {
  let pool: pg.Pool;
  let moduleRef: TestingModule;
  let service: IndexingService;
  let retrieval: RetrievalService;
  let workDir: string;
  const fake = new FakeEmbeddings();

  async function writeCorpus(lines: CorpusLine[]): Promise<string> {
    const file = join(workDir, 'corpus.jsonl');
    await writeFile(
      file,
      lines.map((l) => JSON.stringify({ structured: false, ...l })).join('\n') +
        '\n',
    );
    return file;
  }

  async function rows<T extends pg.QueryResultRow>(sql: string): Promise<T[]> {
    return (await pool.query<T>(sql)).rows;
  }

  const documentRows = () =>
    rows<{ external_id: string; version: number; content_hash: string }>(
      'select external_id, version, content_hash from documents order by external_id::int',
    );

  const chunkRows = () =>
    rows<{
      id: string;
      external_id: string;
      chunk_index: number;
      content: string;
      embedding_model: string;
    }>(
      `select c.id, d.external_id, c.chunk_index, c.content, c.embedding_model
         from chunks c join documents d on d.id = c.document_id
        order by d.external_id::int, c.chunk_index`,
    );

  beforeAll(async () => {
    const envFile = resolve(import.meta.dirname, '../../.env');
    if (existsSync(envFile)) process.loadEnvFile(envFile);

    const mainUrl =
      process.env.DATABASE_URL ??
      'postgres://scifact:scifact_local_dev@localhost:5433/scifact';
    const testUrl = new URL(mainUrl);
    testUrl.pathname = `/${TEST_DATABASE}`;

    // Create the test database once, through the main one.
    const admin = new pg.Client({ connectionString: mainUrl });
    await admin.connect();
    const existing = await admin.query(
      'select 1 from pg_database where datname = $1',
      [TEST_DATABASE],
    );
    if (existing.rowCount === 0) {
      await admin.query(`create database ${TEST_DATABASE}`);
    }
    await admin.end();

    pool = new pg.Pool({ connectionString: testUrl.toString() });
    await migrate(drizzle(pool), {
      migrationsFolder: resolve(import.meta.dirname, '../drizzle'),
    });

    // Must be set before the modules are imported: configuration is read then.
    process.env.DATABASE_URL = testUrl.toString();
    process.env.EMBEDDING_BATCH_SIZE = '2';

    const { AppConfigModule } = await import('../src/config/config.module.js');
    const { IndexingModule } =
      await import('../src/indexing/indexing.module.js');
    const { IndexingService: Service } =
      await import('../src/indexing/indexing.service.js');
    const { EmbeddingsClient } =
      await import('../src/embeddings/embeddings.client.js');
    const { RetrievalModule } =
      await import('../src/retrieval/retrieval.module.js');
    const { RetrievalService: Retrieval } =
      await import('../src/retrieval/retrieval.service.js');

    moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule, IndexingModule, RetrievalModule],
    })
      .overrideProvider(EmbeddingsClient)
      .useValue(fake)
      .compile();
    service = moduleRef.get(Service);
    retrieval = moduleRef.get(Retrieval);

    workDir = await mkdtemp(join(tmpdir(), 'scifact-indexing-'));
  });

  afterAll(async () => {
    await moduleRef?.close();
    await pool?.end();
    if (workDir) await rm(workDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await pool.query('truncate documents cascade');
    fake.reset();
  });

  it('runs against the test database, not the real one', async () => {
    const [{ current_database }] = await rows<{ current_database: string }>(
      'select current_database()',
    );
    expect(current_database).toBe(TEST_DATABASE);
  });

  it('first run: indexes every document and keeps the original ids', async () => {
    const file = await writeCorpus([line(11), line(22), line(33)]);

    const report = await service.run({ file });

    expect(report.plan).toEqual({
      new: 3,
      changed: 0,
      reembed: 0,
      unchanged: 0,
    });
    expect(report.chunksEmbedded).toBe(3);
    expect(await documentRows()).toMatchObject([
      { external_id: '11', version: 1 },
      { external_id: '22', version: 1 },
      { external_id: '33', version: 1 },
    ]);

    const chunks = await chunkRows();
    expect(chunks).toHaveLength(3);
    expect(chunks[0]).toMatchObject({
      external_id: '11',
      chunk_index: 0,
      content: 'Paper 11\nBackground of paper 11. Finding of paper 11.',
      embedding_model: 'fake-model',
    });
    const [{ dims }] = await rows<{ dims: number }>(
      'select distinct vector_dims(embedding) as dims from chunks',
    );
    expect(dims).toBe(DIMENSIONS);
  });

  it('repeated run: makes no embedding call and changes nothing', async () => {
    const file = await writeCorpus([line(1), line(2), line(3)]);
    await service.run({ file });
    const before = await chunkRows();
    fake.reset();

    const report = await service.run({ file });

    expect(report.plan).toEqual({
      new: 0,
      changed: 0,
      reembed: 0,
      unchanged: 3,
    });
    expect(report.chunksEmbedded).toBe(0);
    expect(fake.calls).toHaveLength(0);
    expect(await chunkRows()).toEqual(before); // same rows, same ids
  });

  it('added document: embeds only the new one', async () => {
    await service.run({ file: await writeCorpus([line(1), line(2)]) });
    fake.reset();

    const report = await service.run({
      file: await writeCorpus([line(1), line(2), line(3)]),
    });

    expect(report.plan).toEqual({
      new: 1,
      changed: 0,
      reembed: 0,
      unchanged: 2,
    });
    expect(fake.embeddedTexts).toEqual([
      'Paper 3\nBackground of paper 3. Finding of paper 3.',
    ]);
    expect(await documentRows()).toHaveLength(3);
  });

  it('changed document: replaces its chunk, bumps its version, leaves the rest', async () => {
    await service.run({ file: await writeCorpus([line(1), line(2)]) });
    const before = await chunkRows();
    fake.reset();

    const report = await service.run({
      file: await writeCorpus([line(1), line(2, 'A corrected finding.')]),
    });

    expect(report.plan).toEqual({
      new: 0,
      changed: 1,
      reembed: 0,
      unchanged: 1,
    });
    expect(fake.embeddedTexts).toHaveLength(1);
    expect(await documentRows()).toMatchObject([
      { external_id: '1', version: 1 },
      { external_id: '2', version: 2 },
    ]);

    const after = await chunkRows();
    expect(after).toHaveLength(2); // the old chunk is gone, not duplicated
    expect(after[0]).toEqual(before[0]); // document 1 untouched
    expect(after[1].content).toContain('A corrected finding.');
    expect(after[1].id).not.toBe(before[1].id);
  });

  it('changed embedding model: re-embeds everything, versions stay', async () => {
    const file = await writeCorpus([line(1), line(2)]);
    await service.run({ file });
    fake.reset();
    fake.model = 'another-model';

    const report = await service.run({ file });

    expect(report.plan).toEqual({
      new: 0,
      changed: 0,
      reembed: 2,
      unchanged: 0,
    });
    expect(await documentRows()).toMatchObject([
      { version: 1 },
      { version: 1 },
    ]);
    const models = (await chunkRows()).map((c) => c.embedding_model);
    expect(models).toEqual(['another-model', 'another-model']);
  });

  it('model fails mid-run: finished batches stay, nothing is half-written, a re-run completes', async () => {
    // batch size is 2, so five documents are three batches
    const file = await writeCorpus([1, 2, 3, 4, 5].map((id) => line(id)));
    fake.failOnCall = 2;

    await expect(service.run({ file })).rejects.toThrow('model is down');

    expect((await documentRows()).map((d) => d.external_id)).toEqual([
      '1',
      '2',
    ]);
    const [{ count }] = await rows<{ count: string }>(
      `select count(*) from documents d
        where not exists (select 1 from chunks c where c.document_id = d.id)`,
    );
    expect(count).toBe('0'); // no document without its chunks

    fake.reset();
    const report = await service.run({ file });

    expect(report.plan).toEqual({
      new: 3,
      changed: 0,
      reembed: 0,
      unchanged: 2,
    });
    expect(fake.embeddedTexts).toHaveLength(3);
    expect(await chunkRows()).toHaveLength(5);
  });

  it('removed document: reported by default, deleted with prune', async () => {
    await service.run({ file: await writeCorpus([line(1), line(2), line(3)]) });
    const shorter = await writeCorpus([line(1), line(3)]);

    const reported = await service.run({ file: shorter });
    expect(reported).toMatchObject({ orphaned: 1, deleted: 0 });
    expect(await documentRows()).toHaveLength(3);

    const pruned = await service.run({ file: shorter, prune: true });
    expect(pruned).toMatchObject({ orphaned: 1, deleted: 1 });
    expect((await documentRows()).map((d) => d.external_id)).toEqual([
      '1',
      '3',
    ]);
    expect(await chunkRows()).toHaveLength(2); // chunks left with the document
  });

  it('long document: split into ordered chunks that all belong to it', async () => {
    const long: CorpusLine = {
      doc_id: 7,
      title: 'A very long abstract',
      abstract: Array.from(
        { length: 400 },
        (_, i) => `Sentence ${i} of a very long abstract.`,
      ),
    };

    const report = await service.run({ file: await writeCorpus([long]) });

    const chunks = await chunkRows();
    expect(chunks.length).toBeGreaterThan(1);
    expect(report.chunksEmbedded).toBe(chunks.length);
    expect(chunks.map((c) => c.chunk_index)).toEqual(chunks.map((_, i) => i));
    expect(
      chunks.every((c) => c.content.startsWith('A very long abstract\n')),
    ).toBe(true);
  });

  it('dry run: reports the plan and writes nothing', async () => {
    const report = await service.run({
      file: await writeCorpus([line(1), line(2)]),
      dryRun: true,
    });

    expect(report.plan.new).toBe(2);
    expect(fake.calls).toHaveLength(0);
    expect(await documentRows()).toHaveLength(0);
  });

  it('retrieval: returns the nearest chunks first, with original ids and similarity', async () => {
    await service.run({ file: await writeCorpus([line(1), line(2), line(3)]) });

    // the fake gives identical text an identical vector, so this must be an exact match
    const stored = 'Paper 2\nBackground of paper 2. Finding of paper 2.';
    const hits = await retrieval.search(stored, 2);

    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({
      docId: '2',
      title: 'Paper 2',
      chunkIndex: 0,
      content: stored,
    });
    expect(hits[0].similarity).toBeCloseTo(1, 5);
    expect(hits[0].tokenCount).toBeGreaterThan(0);
    expect(hits[1].similarity).toBeLessThan(hits[0].similarity);
  });

  it('retrieval: ignores chunks embedded with a different model', async () => {
    await service.run({ file: await writeCorpus([line(1), line(2)]) });
    fake.model = 'another-model'; // the stored vectors belong to fake-model

    expect(await retrieval.search('anything at all', 5)).toEqual([]);
  });

  it('refuses limit together with prune', async () => {
    const file = await writeCorpus([line(1), line(2)]);

    await expect(service.run({ file, limit: 1, prune: true })).rejects.toThrow(
      /cannot be combined/,
    );
  });
});
