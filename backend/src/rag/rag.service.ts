import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { LlmClient } from '../llm/llm.client.js';
import { ProviderError } from '../providers/openai-compatible.js';
import { RetrievalService } from '../retrieval/retrieval.service.js';
import { VerifierClient } from '../verifier/verifier.client.js';
import { selectContext, type ContextSource } from './rag.context.js';
import {
  buildUserPrompt,
  contextTokenBudget,
  judgmentJsonSchema,
  judgmentSchema,
  SYSTEM_PROMPT,
  type Relation,
} from './rag.prompt.js';
import {
  deriveVerdict,
  explainVerdict,
  isCited,
  judgeByNli,
  judgeSources,
  type JudgedSource,
  type NliThresholds,
  type Verdict,
} from './rag.verdict.js';

export interface CheckedSource {
  /** Number of the abstract in the prompt. */
  ref: number;
  /** The paper's original id in SciFact. */
  docId: string;
  title: string;
  /** Semantic closeness to the claim. NOT a measure of agreement with it. */
  similarity: number;
  /** What the LLM concluded this abstract says about the claim. */
  relation: Relation;
  finding: string;
  /** True when this abstract is the evidence behind the verdict. */
  cited: boolean;
  text: string;
}

export type VerdictEngine = Env['VERDICT_ENGINE'];

/** Per-call overrides, used by the evaluation to vary the conditions. */
export interface CheckOptions {
  engine?: VerdictEngine;
  maxSources?: number;
}

export interface ClaimCheck {
  claim: string;
  /** Which judge produced the verdict. */
  engine: VerdictEngine;
  verdict: Verdict;
  explanation: string;
  sources: CheckedSource[];
  retrieval: {
    candidates: number;
    belowThreshold: number;
    overBudget: number;
    minSimilarity: number;
    topSimilarity: number | null;
    contextTokenBudget: number;
  };
  /** Null when the LLM was not called because nothing relevant was found. */
  llm: {
    model: string;
    promptTokens: number;
    completionTokens: number;
    truncated: boolean;
  } | null;
  /** Null unless the NLI engine judged the abstracts. */
  verifier: {
    model: string;
    /** Sentence-claim pairs scored. */
    pairs: number;
    scores: { ref: number; entailment: number; contradiction: number }[];
  } | null;
  /** `llm` is the time spent by whichever judge ran. */
  timingsMs: { retrieval: number; llm: number; total: number };
}

const NOTHING_RELEVANT =
  'No abstract in the knowledge base is similar enough to this claim, so it cannot be checked.';

/**
 * The RAG pipeline: retrieve -> filter and pack into the token budget ->
 * ask the LLM about each abstract -> derive the verdict and the citations.
 */
@Injectable()
export class RagService {
  private readonly minSimilarity: number;
  private readonly maxSources: number;
  private readonly engine: VerdictEngine;
  private readonly nliThresholds: NliThresholds;

  constructor(
    private readonly retrieval: RetrievalService,
    private readonly llm: LlmClient,
    private readonly verifier: VerifierClient,
    config: ConfigService<Env, true>,
  ) {
    this.engine = config.get('VERDICT_ENGINE', { infer: true });
    this.nliThresholds = {
      support: config.get('VERIFIER_SUPPORT_THRESHOLD', { infer: true }),
      contradict: config.get('VERIFIER_CONTRADICT_THRESHOLD', { infer: true }),
      minSimilarity: config.get('VERIFIER_MIN_SIMILARITY', { infer: true }),
    };
    this.minSimilarity = config.get('RETRIEVAL_MIN_SIMILARITY', {
      infer: true,
    });
    this.maxSources = config.get('RAG_MAX_SOURCES', { infer: true });
  }

  async check(claim: string, options: CheckOptions = {}): Promise<ClaimCheck> {
    const engine = options.engine ?? this.engine;
    const startedAt = performance.now();

    const candidates = await this.retrieval.search(claim);
    const retrievedAt = performance.now();

    const tokenBudget = contextTokenBudget({
      contextWindow: this.llm.contextWindow,
      maxOutputTokens: this.llm.maxOutputTokens,
      claim,
    });
    const context = selectContext(candidates, {
      minSimilarity: this.minSimilarity,
      tokenBudget,
      maxSources: options.maxSources ?? this.maxSources,
    });

    const base = {
      claim,
      engine,
      retrieval: {
        candidates: candidates.length,
        belowThreshold: context.belowThreshold,
        overBudget: context.overBudget,
        minSimilarity: this.minSimilarity,
        topSimilarity: candidates[0]
          ? Number(candidates[0].similarity.toFixed(3))
          : null,
        contextTokenBudget: tokenBudget,
      },
    };
    const timings = (llmMs: number) => ({
      retrieval: Math.round(retrievedAt - startedAt),
      llm: Math.round(llmMs),
      total: Math.round(performance.now() - startedAt),
    });

    // Nothing relevant: answer without spending an LLM call, and without
    // giving the model a chance to make something up.
    if (context.sources.length === 0) {
      return {
        ...base,
        verdict: 'NOT_ENOUGH_INFO',
        explanation: NOTHING_RELEVANT,
        sources: [],
        llm: null,
        verifier: null,
        timingsMs: timings(0),
      };
    }

    if (engine === 'nli') {
      const result = await this.verifier.verify(
        claim,
        context.sources.map((source) => ({
          ref: source.ref,
          title: source.title,
          // `content` is "title\ntext"; the verifier needs only the text.
          text: source.content.slice(source.content.indexOf('\n') + 1),
        })),
      );
      const judged: JudgedSource[] = context.sources.map((source) => {
        const scores = result.abstracts.find((a) => a.ref === source.ref);
        return scores
          ? judgeByNli(scores, this.nliThresholds, source.similarity)
          : { ref: source.ref, relation: 'NOT_ENOUGH_INFO', finding: '' };
      });
      const verdict = deriveVerdict(judged);
      return {
        ...base,
        verdict,
        explanation: explainVerdict(verdict, judged),
        sources: this.describe(context.sources, judged, verdict),
        llm: null,
        verifier: {
          model: result.model,
          pairs: result.pairs,
          scores: result.abstracts.map(
            ({ ref, entailment, contradiction }) => ({
              ref,
              entailment,
              contradiction,
            }),
          ),
        },
        timingsMs: timings(performance.now() - retrievedAt),
      };
    }

    const completion = await this.llm.chat(
      [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(claim, context.sources) },
      ],
      { jsonSchema: judgmentJsonSchema(context.sources.length) },
    );
    const llmMs = performance.now() - retrievedAt;

    const judgment = this.parse(completion.content);
    const judged = judgeSources(context.sources, judgment);
    const verdict = deriveVerdict(judged);

    return {
      ...base,
      verdict,
      explanation: explainVerdict(verdict, judged),
      sources: context.sources.map((source, index) => ({
        ref: source.ref,
        docId: source.docId,
        title: source.title,
        similarity: Number(source.similarity.toFixed(3)),
        relation: judged[index].relation,
        finding: judged[index].finding,
        cited: isCited(judged[index].relation, verdict),
        // `content` is "title\ntext": the title is returned separately.
        text: source.content.slice(source.content.indexOf('\n') + 1),
      })),
      llm: {
        model: this.llm.model,
        promptTokens: completion.promptTokens,
        completionTokens: completion.completionTokens,
        truncated: completion.finishReason === 'length',
      },
      verifier: null,
      timingsMs: timings(llmMs),
    };
  }

  private describe(
    sources: ContextSource[],
    judged: JudgedSource[],
    verdict: Verdict,
  ): CheckedSource[] {
    return sources.map((source, index) => ({
      ref: source.ref,
      docId: source.docId,
      title: source.title,
      similarity: Number(source.similarity.toFixed(3)),
      relation: judged[index].relation,
      finding: judged[index].finding,
      cited: isCited(judged[index].relation, verdict),
      // `content` is "title\ntext": the title is returned separately.
      text: source.content.slice(source.content.indexOf('\n') + 1),
    }));
  }

  private parse(content: string) {
    try {
      return judgmentSchema.parse(JSON.parse(content));
    } catch (cause) {
      throw new ProviderError(
        'The LLM returned an answer that is not valid JSON of the expected shape',
        false,
        { cause },
      );
    }
  }
}
