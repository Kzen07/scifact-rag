/**
 * Downloads the official SciFact release and lays it out for this project.
 *
 *   data/corpus/corpus.jsonl            the ONLY file the indexer reads
 *   data/eval/claims_{train,dev}.jsonl  labelled claims, used only for evaluation
 *   data/dataset-stats.json             numbers quoted in the documentation
 *
 * Corpus and evaluation labels are kept in separate folders on purpose: the
 * claims contain the expected answers, so they must never be indexed.
 *
 * Run from `backend/`:  npm run dataset:download
 * Safe to re-run: every output is overwritten with identical content.
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { extract } from 'tar';

const SOURCE_URL =
  'https://scifact.s3-us-west-2.amazonaws.com/release/latest/data.tar.gz';

/** `nomic-embed-text` context window as served by Ollama (tokens). */
const EMBEDDING_WINDOW_TOKENS = 2048;
/** Rough English estimate, used only for these statistics. */
const CHARS_PER_TOKEN = 4;

const ROOT = resolve(import.meta.dirname, '../..');
const DATA_DIR = resolve(ROOT, 'data');
const RAW_DIR = resolve(DATA_DIR, 'raw');
const EXTRACT_DIR = resolve(RAW_DIR, 'extracted');
const ARCHIVE = resolve(RAW_DIR, 'data.tar.gz');

interface CorpusDoc {
  doc_id: number;
  title: string;
  /** One string per sentence. */
  abstract: string[];
  structured: boolean;
}

type Label = 'SUPPORT' | 'CONTRADICT';

interface Claim {
  id: number;
  claim: string;
  /** Keyed by doc_id. Empty object = no evidence in the corpus ("not enough info"). */
  evidence: Record<string, { sentences: number[]; label: Label }[]>;
  cited_doc_ids: number[];
}

async function readJsonl<T>(path: string): Promise<T[]> {
  const text = await readFile(path, 'utf8');
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}

function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    min: sorted[0],
    median: at(0.5),
    p95: at(0.95),
    max: sorted[sorted.length - 1],
  };
}

function claimStats(claims: Claim[], corpusIds: Set<number>) {
  let withEvidence = 0;
  let support = 0;
  let contradict = 0;
  const evidenceDocs = new Set<number>();
  const missingFromCorpus = new Set<number>();
  const evidenceDocsPerClaim: number[] = [];

  for (const claim of claims) {
    const entries = Object.entries(claim.evidence);
    if (entries.length > 0) {
      withEvidence++;
      evidenceDocsPerClaim.push(entries.length);
    }
    for (const [docId, sets] of entries) {
      const id = Number(docId);
      evidenceDocs.add(id);
      if (!corpusIds.has(id)) missingFromCorpus.add(id);
      // Every evidence set of one (claim, document) pair carries the same label.
      if (sets[0]?.label === 'SUPPORT') support++;
      if (sets[0]?.label === 'CONTRADICT') contradict++;
    }
  }

  return {
    claims: claims.length,
    withEvidence,
    withoutEvidence: claims.length - withEvidence,
    claimDocumentPairs: { SUPPORT: support, CONTRADICT: contradict },
    distinctEvidenceDocuments: evidenceDocs.size,
    evidenceDocumentsPerClaim: distribution(evidenceDocsPerClaim),
    evidenceDocumentsMissingFromCorpus: missingFromCorpus.size,
  };
}

async function main() {
  await rm(EXTRACT_DIR, { recursive: true, force: true });
  await mkdir(EXTRACT_DIR, { recursive: true });

  console.log(`Downloading ${SOURCE_URL}`);
  const response = await fetch(SOURCE_URL);
  if (!response.ok) {
    throw new Error(
      `Download failed: ${response.status} ${response.statusText}`,
    );
  }
  const archive = Buffer.from(await response.arrayBuffer());
  await writeFile(ARCHIVE, archive);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  console.log(`Saved ${archive.length} bytes, sha256 ${sha256}`);

  // The tarball has a single top-level `data/` folder: strip it.
  await extract({ file: ARCHIVE, cwd: EXTRACT_DIR, strip: 1 });

  const corpusDir = resolve(DATA_DIR, 'corpus');
  const evalDir = resolve(DATA_DIR, 'eval');
  await mkdir(corpusDir, { recursive: true });
  await mkdir(evalDir, { recursive: true });

  await copyFile(
    resolve(EXTRACT_DIR, 'corpus.jsonl'),
    resolve(corpusDir, 'corpus.jsonl'),
  );
  // claims_test.jsonl is not copied: its labels were never released.
  for (const file of ['claims_train.jsonl', 'claims_dev.jsonl']) {
    await copyFile(resolve(EXTRACT_DIR, file), resolve(evalDir, file));
  }

  const corpus = await readJsonl<CorpusDoc>(
    resolve(corpusDir, 'corpus.jsonl'),
  );
  const corpusIds = new Set(corpus.map((doc) => doc.doc_id));
  const chars = corpus.map(
    (doc) => doc.title.length + 1 + doc.abstract.join(' ').length,
  );
  const estimatedTokens = chars.map((n) => Math.ceil(n / CHARS_PER_TOKEN));

  const stats = {
    source: {
      url: SOURCE_URL,
      archiveBytes: archive.length,
      archiveSha256: sha256,
    },
    corpus: {
      documents: corpus.length,
      uniqueDocIds: corpusIds.size,
      structuredAbstracts: corpus.filter((doc) => doc.structured).length,
      emptyAbstracts: corpus.filter((doc) => doc.abstract.length === 0).length,
      sentencesPerAbstract: distribution(
        corpus.map((doc) => doc.abstract.length),
      ),
      charactersPerDocument: distribution(chars),
      estimatedTokensPerDocument: {
        note: `characters / ${CHARS_PER_TOKEN}, an estimate`,
        ...distribution(estimatedTokens),
      },
      documentsOverEmbeddingWindow: {
        windowTokens: EMBEDDING_WINDOW_TOKENS,
        count: estimatedTokens.filter((n) => n > EMBEDDING_WINDOW_TOKENS)
          .length,
      },
    },
    eval: {
      train: claimStats(
        await readJsonl<Claim>(resolve(evalDir, 'claims_train.jsonl')),
        corpusIds,
      ),
      dev: claimStats(
        await readJsonl<Claim>(resolve(evalDir, 'claims_dev.jsonl')),
        corpusIds,
      ),
    },
  };

  const statsFile = resolve(DATA_DIR, 'dataset-stats.json');
  await writeFile(statsFile, JSON.stringify(stats, null, 2) + '\n');
  console.log(JSON.stringify(stats, null, 2));
  console.log(`\nWrote ${statsFile}`);
}

await main();
