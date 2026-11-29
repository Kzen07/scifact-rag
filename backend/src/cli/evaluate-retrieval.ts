/**
 * Evaluates vector search against SciFact's labels.
 *
 *   npm run eval:retrieval -- --split train   calibrate the similarity threshold
 *   npm run eval:retrieval -- --split dev     independent evaluation
 *
 * For every claim the nearest chunks are fetched and compared with the
 * abstracts the dataset marks as evidence. The result is written to
 * docs/eval/retrieval-<split>.json.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppConfigModule } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { readClaims } from '../evaluation/claims.js';
import {
  mean,
  percentile,
  recallAtK,
  reciprocalRank,
  round,
  uniqueInOrder,
} from '../evaluation/metrics.js';
import { RetrievalModule } from '../retrieval/retrieval.module.js';
import { RetrievalService } from '../retrieval/retrieval.service.js';

const DEPTH = 20;
const CUTOFFS = [1, 3, 5, 10, 20];
const THRESHOLDS = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75];
/** Queries that have nothing to do with the corpus, to see what a threshold filters. */
const OFF_TOPIC = [
  'Who won the 2018 FIFA World Cup?',
  'How do I reset a PostgreSQL password?',
  'What is the best recipe for pizza dough?',
  'The Eiffel Tower is located in Berlin.',
  'Bitcoin will reach one million dollars next year.',
  'How to configure a SIP trunk in Asterisk?',
  'The French Revolution began in 1789.',
  'JavaScript closures capture variables by reference.',
];

@Module({ imports: [AppConfigModule, RetrievalModule] })
class EvaluateRetrievalModule {}

const { values } = parseArgs({
  options: { split: { type: 'string', default: 'dev' } },
});
if (values.split !== 'train' && values.split !== 'dev') {
  console.error('--split must be "train" or "dev"');
  process.exit(1);
}
const split = values.split;

const app = await NestFactory.createApplicationContext(
  EvaluateRetrievalModule,
  {
    logger: ['warn', 'error'],
  },
);

try {
  const retrieval = app.get(RetrievalService);
  const configured = app
    .get<ConfigService<Env, true>>(ConfigService)
    .get('RETRIEVAL_MIN_SIMILARITY', { infer: true });
  const claims = await readClaims(split);
  const startedAt = performance.now();

  const withEvidence: {
    ranked: string[];
    gold: string[];
    /** Similarity of each gold abstract that was retrieved. */
    goldSimilarities: number[];
    top1: number;
  }[] = [];
  const withoutEvidenceTop1: number[] = [];

  for (const [index, claim] of claims.entries()) {
    const hits = await retrieval.search(claim.claim, DEPTH);
    const ranked = uniqueInOrder(hits.map((hit) => hit.docId));

    if (claim.goldDocIds.length === 0) {
      withoutEvidenceTop1.push(hits[0].similarity);
    } else {
      withEvidence.push({
        ranked,
        gold: claim.goldDocIds,
        goldSimilarities: claim.goldDocIds
          .map((id) => hits.find((hit) => hit.docId === id)?.similarity)
          .filter((value) => value !== undefined),
        top1: hits[0].similarity,
      });
    }
    if ((index + 1) % 100 === 0) console.log(`  ${index + 1}/${claims.length}`);
  }

  const offTopic: { query: string; top1Similarity: number }[] = [];
  for (const query of OFF_TOPIC) {
    const [best] = await retrieval.search(query, 1);
    offTopic.push({ query, top1Similarity: round(best.similarity, 3) });
  }

  const goldSimilarities = withEvidence.flatMap((c) => c.goldSimilarities);
  const goldTotal = withEvidence.reduce((sum, c) => sum + c.gold.length, 0);
  const evidenceTop1 = withEvidence.map((c) => c.top1);

  const result = {
    split,
    claims: claims.length,
    claimsWithEvidence: withEvidence.length,
    claimsWithoutEvidence: withoutEvidenceTop1.length,
    searchDepth: DEPTH,
    retrieval: {
      recallAtK: Object.fromEntries(
        CUTOFFS.map((k) => [
          k,
          round(mean(withEvidence.map((c) => recallAtK(c.ranked, c.gold, k)))),
        ]),
      ),
      hitRateAtK: Object.fromEntries(
        CUTOFFS.map((k) => [
          k,
          round(
            mean(
              withEvidence.map((c) =>
                recallAtK(c.ranked, c.gold, k) > 0 ? 1 : 0,
              ),
            ),
          ),
        ]),
      ),
      mrr: round(
        mean(withEvidence.map((c) => reciprocalRank(c.ranked, c.gold))),
      ),
    },
    similarity: {
      goldAbstracts: {
        retrievedWithinDepth: goldSimilarities.length,
        total: goldTotal,
        p01: round(percentile(goldSimilarities, 0.01), 3),
        p05: round(percentile(goldSimilarities, 0.05), 3),
        median: round(percentile(goldSimilarities, 0.5), 3),
      },
      top1WhenEvidenceExists: {
        p05: round(percentile(evidenceTop1, 0.05), 3),
        median: round(percentile(evidenceTop1, 0.5), 3),
      },
      top1WhenNoEvidenceExists: {
        p05: round(percentile(withoutEvidenceTop1, 0.05), 3),
        median: round(percentile(withoutEvidenceTop1, 0.5), 3),
      },
    },
    // What each candidate threshold would keep and what it would filter out.
    thresholds: THRESHOLDS.map((threshold) => ({
      threshold,
      goldAbstractsKept: round(
        goldSimilarities.filter((s) => s >= threshold).length / goldTotal,
      ),
      claimsWithoutEvidenceFiltered: round(
        withoutEvidenceTop1.filter((s) => s < threshold).length /
          withoutEvidenceTop1.length,
      ),
      offTopicQueriesFiltered: `${offTopic.filter((q) => q.top1Similarity < threshold).length}/${offTopic.length}`,
    })),
    configuredThreshold: configured,
    offTopic,
    durationSeconds: round((performance.now() - startedAt) / 1000, 1),
  };

  const outDir = resolve(import.meta.dirname, '../../../docs/eval');
  await mkdir(outDir, { recursive: true });
  const outFile = resolve(outDir, `retrieval-${split}.json`);
  await writeFile(outFile, JSON.stringify(result, null, 2) + '\n');

  console.log(JSON.stringify(result, null, 2));
  console.log(`\nWrote ${outFile}`);
} catch (error) {
  console.error(
    `\nEvaluation failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  await app.close();
}
