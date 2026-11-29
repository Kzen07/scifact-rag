/**
 * Command-line entry point of the indexing pipeline.
 *
 *   npm run corpus:index                 index data/corpus/corpus.jsonl
 *   npm run corpus:index -- --dry-run    show what would be done
 *   npm run corpus:index -- --help       all options
 *
 * It starts the same Nest modules as the HTTP app, without the HTTP server.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppConfigModule } from '../config/config.module.js';
import { EmbeddingsError } from '../embeddings/embeddings.client.js';
import { IndexingModule } from '../indexing/indexing.module.js';
import { IndexingService } from '../indexing/indexing.service.js';

const DEFAULT_CORPUS = resolve(
  import.meta.dirname,
  '../../../data/corpus/corpus.jsonl',
);

const HELP = `Index the corpus into PostgreSQL + pgvector.

Options:
  --file <path>   corpus file (default: data/corpus/corpus.jsonl)
  --limit <n>     index only the first n documents
  --force         re-embed documents even if they look unchanged
  --prune         delete documents that are no longer in the file
  --dry-run       report what would be done, change nothing
  --help          show this text
`;

@Module({ imports: [AppConfigModule, IndexingModule] })
class IndexCorpusModule {}

const { values } = parseArgs({
  options: {
    file: { type: 'string' },
    limit: { type: 'string' },
    force: { type: 'boolean', default: false },
    prune: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const limit = values.limit === undefined ? undefined : Number(values.limit);
if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
  console.error('--limit must be a positive integer');
  process.exit(1);
}

const app = await NestFactory.createApplicationContext(IndexCorpusModule, {
  logger: ['warn', 'error'],
});

let lastDecile = 0;

try {
  const file = resolve(values.file ?? DEFAULT_CORPUS);
  console.log(`Indexing ${file}`);

  const report = await app.get(IndexingService).run({
    file,
    limit,
    force: values.force,
    prune: values.prune,
    dryRun: values['dry-run'],
    onProgress: (done, total) => {
      // one line each time another 10% is finished
      const decile = Math.floor((done / total) * 10);
      if (decile > lastDecile) {
        lastDecile = decile;
        console.log(`  ${done}/${total} documents`);
      }
    },
  });

  console.log(JSON.stringify(report, null, 2));
  if (report.orphaned > 0 && report.deleted === 0) {
    console.log(
      `${report.orphaned} document(s) are in the database but not in the file. Run with --prune to delete them.`,
    );
  }
} catch (error) {
  console.error(
    `\nIndexing failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  if (error instanceof EmbeddingsError) {
    console.error(
      'Batches written before the failure are saved. Run the command again to continue from there.',
    );
  }
  process.exitCode = 1;
} finally {
  await app.close();
}
