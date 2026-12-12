/**
 * Evaluates the whole RAG pipeline (retrieval + LLM) against SciFact's labels.
 *
 *   npm run eval:rag -- --split dev --per-class 40 --engine llm --max-sources 3
 *
 * The LLM is slow on a small GPU, so a stratified sample is used: the same
 * number of claims for each expected verdict, picked at an even stride through
 * the split so the choice is deterministic. Every result is appended to a
 * JSONL file as soon as it is ready; `--resume` continues an interrupted run.
 *
 * `--engine` and `--max-sources` set the operational condition; the same
 * sample is used for every condition, so runs can be compared claim by claim
 * (see compare-runs.ts).
 *
 * Output: docs/eval/runs/<split>-<tag>.jsonl and <split>-<tag>.summary.json
 */
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppConfigModule } from '../config/config.module.js';
import { readClaims, type EvalClaim } from '../evaluation/claims.js';
import {
  bootstrapInterval,
  classScores,
  macroF1,
  mean,
  percentile,
  round,
} from '../evaluation/metrics.js';
import { RagModule } from '../rag/rag.module.js';
import { RagService, type VerdictEngine } from '../rag/rag.service.js';
import type { Verdict } from '../rag/rag.verdict.js';

const VERDICTS: Verdict[] = ['SUPPORT', 'CONTRADICT', 'NOT_ENOUGH_INFO'];

interface Row {
  id: number;
  claim: string;
  gold: Verdict;
  predicted: Verdict | null;
  goldDocIds: string[];
  contextDocIds: string[];
  citedDocIds: string[];
  /** What the model said about each abstract it was shown. */
  judgments: {
    ref: number;
    docId: string;
    similarity: number;
    relation: string;
    finding: string;
  }[];
  /** NLI engine only: raw scores, so thresholds can be re-tuned offline. */
  nliScores?: { ref: number; entailment: number; contradiction: number }[];
  engine: VerdictEngine;
  llmCalled: boolean;
  promptTokens: number;
  completionTokens: number;
  truncated: boolean;
  ms: number;
  error?: string;
}

@Module({ imports: [AppConfigModule, RagModule] })
class EvaluateRagModule {}

const { values } = parseArgs({
  options: {
    split: { type: 'string', default: 'dev' },
    'per-class': { type: 'string', default: '20' },
    resume: { type: 'boolean', default: false },
    // A pause between claims keeps a laptop GPU from running flat out.
    'pause-ms': { type: 'string', default: '0' },
    engine: { type: 'string' },
    'max-sources': { type: 'string' },
    tag: { type: 'string' },
  },
});
if (values.engine && values.engine !== 'llm' && values.engine !== 'nli') {
  console.error('--engine must be "llm" or "nli"');
  process.exit(1);
}
if (values.split !== 'train' && values.split !== 'dev') {
  console.error('--split must be "train" or "dev"');
  process.exit(1);
}
const split = values.split;
const perClass = Number(values['per-class']);
const pauseMs = Number(values['pause-ms']);
const engineOverride = values.engine as VerdictEngine | undefined;
const maxSourcesOverride = values['max-sources']
  ? Number(values['max-sources'])
  : undefined;
const tag =
  values.tag ??
  `${engineOverride ?? 'env'}-k${maxSourcesOverride ?? 'env'}-n${perClass}`;

/** `count` items spread evenly over the list. */
function evenly<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items;
  return Array.from(
    { length: count },
    (_, i) => items[Math.floor((i * items.length) / count)],
  );
}

function summarize(rows: Row[]) {
  const done = rows.filter((row) => row.predicted !== null);
  const withEvidence = done.filter((row) => row.goldDocIds.length > 0);
  const goldInContext = withEvidence.filter((row) =>
    row.goldDocIds.some((id) => row.contextDocIds.includes(id)),
  );
  // Claims where the system gave a decisive verdict and a ground truth exists.
  const decisive = withEvidence.filter((row) => row.citedDocIds.length > 0);

  const perVerdict = Object.fromEntries(
    VERDICTS.map((verdict) => {
      const gold = done.filter((row) => row.gold === verdict);
      const predicted = done.filter((row) => row.predicted === verdict);
      const correct = gold.filter((row) => row.predicted === verdict).length;
      return [
        verdict,
        {
          claims: gold.length,
          recall: round(gold.length ? correct / gold.length : 0, 3),
          precision: round(
            predicted.length ? correct / predicted.length : 0,
            3,
          ),
        },
      ];
    }),
  );

  const pairs = done.map((row) => ({
    gold: row.gold,
    predicted: row.predicted,
  }));
  const f1Interval = bootstrapInterval(pairs, (sample) =>
    macroF1(sample, VERDICTS),
  );
  const accuracyOf = (sample: typeof pairs) =>
    mean(sample.map((p) => (p.predicted === p.gold ? 1 : 0)));
  const accuracyInterval = bootstrapInterval(pairs, accuracyOf);

  return {
    split,
    tag,
    engine: done[0]?.engine ?? null,
    claims: rows.length,
    errors: rows.length - done.length,
    // The target metric: every verdict weighs the same, so a system that
    // never says CONTRADICT cannot score well by being right about the rest.
    macroF1: round(macroF1(pairs, VERDICTS), 3),
    macroF1Ci95: [round(f1Interval.low, 3), round(f1Interval.high, 3)],
    f1PerVerdict: Object.fromEntries(
      VERDICTS.map((v) => [v, round(classScores(pairs, v).f1, 3)]),
    ),
    accuracy: round(accuracyOf(pairs), 3),
    accuracyCi95: [
      round(accuracyInterval.low, 3),
      round(accuracyInterval.high, 3),
    ],
    perVerdict,
    // rows: expected verdict, columns: predicted verdict
    confusion: Object.fromEntries(
      VERDICTS.map((gold) => [
        gold,
        Object.fromEntries(
          VERDICTS.map((predicted) => [
            predicted,
            done.filter((r) => r.gold === gold && r.predicted === predicted)
              .length,
          ]),
        ),
      ]),
    ),
    retrieval: {
      claimsWithEvidence: withEvidence.length,
      goldAbstractInPrompt: round(
        withEvidence.length ? goldInContext.length / withEvidence.length : 0,
        3,
      ),
    },
    citations: {
      decisiveAnswersOnClaimsWithEvidence: decisive.length,
      // share of cited papers that the dataset also marks as evidence
      precision: round(
        mean(
          decisive.map(
            (row) =>
              row.citedDocIds.filter((id) => row.goldDocIds.includes(id))
                .length / row.citedDocIds.length,
          ),
        ),
        3,
      ),
      atLeastOneCorrect: round(
        mean(
          decisive.map((row) =>
            row.citedDocIds.some((id) => row.goldDocIds.includes(id)) ? 1 : 0,
          ),
        ),
        3,
      ),
    },
    llm: {
      calls: done.filter((row) => row.llmCalled).length,
      skippedByThreshold: done.filter((row) => !row.llmCalled).length,
      truncatedAnswers: done.filter((row) => row.truncated).length,
      maxPromptTokens: Math.max(0, ...done.map((row) => row.promptTokens)),
      medianPromptTokens: percentile(
        done.filter((row) => row.llmCalled).map((row) => row.promptTokens),
        0.5,
      ),
    },
    latencySeconds: {
      median: round(
        percentile(
          done.map((row) => row.ms),
          0.5,
        ) / 1000,
        1,
      ),
      p95: round(
        percentile(
          done.map((row) => row.ms),
          0.95,
        ) / 1000,
        1,
      ),
    },
  };
}

const app = await NestFactory.createApplicationContext(EvaluateRagModule, {
  logger: ['warn', 'error'],
});

try {
  const rag = app.get(RagService);
  const claims = await readClaims(split);
  const sample: EvalClaim[] = VERDICTS.flatMap((verdict) =>
    evenly(
      claims.filter((claim) => claim.goldVerdict === verdict),
      perClass,
    ),
  );

  const outDir = resolve(import.meta.dirname, '../../../docs/eval/runs');
  await mkdir(outDir, { recursive: true });
  const rowsFile = resolve(outDir, `${split}-${tag}.jsonl`);

  const rows: Row[] = [];
  if (values.resume && existsSync(rowsFile)) {
    let failed = 0;
    for (const line of (await readFile(rowsFile, 'utf8')).split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as Row;
      // A claim that failed (model down, timeout) is run again.
      if (row.error) failed++;
      else rows.push(row);
    }
    // Rewrite without the failed rows, so the file keeps one row per claim.
    await writeFile(
      rowsFile,
      rows.map((row) => JSON.stringify(row) + '\n').join(''),
    );
    console.log(
      `Resuming: ${rows.length} claims done, ${failed} failed ones will be retried`,
    );
  } else {
    await rm(rowsFile, { force: true });
  }
  const doneIds = new Set(rows.map((row) => row.id));

  for (const claim of sample) {
    if (doneIds.has(claim.id)) continue;
    const startedAt = performance.now();
    const row: Row = {
      id: claim.id,
      claim: claim.claim,
      gold: claim.goldVerdict,
      predicted: null,
      goldDocIds: claim.goldDocIds,
      contextDocIds: [],
      citedDocIds: [],
      judgments: [],
      engine: engineOverride ?? 'llm',
      llmCalled: false,
      promptTokens: 0,
      completionTokens: 0,
      truncated: false,
      ms: 0,
    };
    try {
      const result = await rag.check(claim.claim, {
        engine: engineOverride,
        maxSources: maxSourcesOverride,
      });
      row.engine = result.engine;
      row.predicted = result.verdict;
      if (result.verifier) row.nliScores = result.verifier.scores;
      row.contextDocIds = [...new Set(result.sources.map((s) => s.docId))];
      row.citedDocIds = [
        ...new Set(result.sources.filter((s) => s.cited).map((s) => s.docId)),
      ];
      row.judgments = result.sources.map((source) => ({
        ref: source.ref,
        docId: source.docId,
        similarity: source.similarity,
        relation: source.relation,
        finding: source.finding,
      }));
      row.llmCalled = result.llm !== null || result.verifier !== null;
      row.promptTokens = result.llm?.promptTokens ?? 0;
      row.completionTokens = result.llm?.completionTokens ?? 0;
      row.truncated = result.llm?.truncated ?? false;
    } catch (error) {
      row.error = error instanceof Error ? error.message : String(error);
    }
    row.ms = Math.round(performance.now() - startedAt);
    rows.push(row);
    await appendFile(rowsFile, JSON.stringify(row) + '\n');
    if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
    console.log(
      `  ${rows.length}/${sample.length}  gold ${row.gold.padEnd(15)} predicted ${(row.predicted ?? 'ERROR').padEnd(15)} ${row.ms} ms`,
    );
  }

  const summary = summarize(rows);
  const summaryFile = resolve(outDir, `${split}-${tag}.summary.json`);
  await writeFile(summaryFile, JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nWrote ${rowsFile}\nWrote ${summaryFile}`);
} catch (error) {
  console.error(
    `\nEvaluation failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  await app.close();
}
