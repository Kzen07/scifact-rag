import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { LlmClient } from '../llm/llm.client.js';
import { ProviderError } from '../providers/openai-compatible.js';
import { RetrievalService } from '../retrieval/retrieval.service.js';
import { selectContext } from './rag.context.js';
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
  judgeSources,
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

export interface ClaimCheck {
  claim: string;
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

  constructor(
    private readonly retrieval: RetrievalService,
    private readonly llm: LlmClient,
    config: ConfigService<Env, true>,
  ) {
    this.minSimilarity = config.get('RETRIEVAL_MIN_SIMILARITY', {
      infer: true,
    });
    this.maxSources = config.get('RAG_MAX_SOURCES', { infer: true });
  }

  async check(claim: string): Promise<ClaimCheck> {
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
      maxSources: this.maxSources,
    });

    const base = {
      claim,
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
        timingsMs: timings(0),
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
      timingsMs: timings(llmMs),
    };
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
