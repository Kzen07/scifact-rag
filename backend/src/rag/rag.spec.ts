import type { ConfigService } from '@nestjs/config';
import { envSchema, type Env } from '../config/env.js';
import type { ChatCompletion, LlmClient } from '../llm/llm.client.js';
import type {
  RetrievalService,
  RetrievedChunk,
} from '../retrieval/retrieval.service.js';
import { selectContext } from './rag.context.js';
import { contextTokenBudget, type Judgment } from './rag.prompt.js';
import type {
  VerifierClient,
  VerifyResponse,
} from '../verifier/verifier.client.js';
import { RagService } from './rag.service.js';
import {
  deriveVerdict,
  explainVerdict,
  judgeByNli,
  judgeSources,
} from './rag.verdict.js';

const chunk = (
  docId: string,
  similarity: number,
  tokenCount = 400,
): RetrievedChunk => ({
  docId,
  title: `Paper ${docId}`,
  chunkIndex: 0,
  content: `Paper ${docId}\nText of paper ${docId}.`,
  tokenCount,
  similarity,
});

describe('selectContext', () => {
  const options = { minSimilarity: 0.7, tokenBudget: 1000, maxSources: 5 };

  it('drops candidates below the similarity threshold', () => {
    const selection = selectContext(
      [chunk('a', 0.9), chunk('b', 0.69), chunk('c', 0.5)],
      options,
    );

    expect(selection.sources.map((s) => s.docId)).toEqual(['a']);
    expect(selection.belowThreshold).toBe(2);
  });

  it('numbers the selected sources from 1 in rank order', () => {
    const selection = selectContext(
      [chunk('a', 0.9, 100), chunk('b', 0.8, 100)],
      options,
    );

    expect(selection.sources.map((s) => [s.ref, s.docId])).toEqual([
      [1, 'a'],
      [2, 'b'],
    ]);
  });

  it('never exceeds the token budget, and skips a chunk that does not fit to try a shorter one', () => {
    const selection = selectContext(
      [chunk('a', 0.9, 600), chunk('big', 0.85, 600), chunk('small', 0.8, 300)],
      options,
    );

    expect(selection.sources.map((s) => s.docId)).toEqual(['a', 'small']);
    expect(selection.overBudget).toBe(1);
    const used = selection.sources.reduce((sum, s) => sum + s.tokenCount, 0);
    expect(used).toBeLessThanOrEqual(options.tokenBudget);
  });

  it('stops at the maximum number of sources', () => {
    const many = Array.from({ length: 8 }, (_, i) => chunk(`d${i}`, 0.9, 10));

    expect(
      selectContext(many, { ...options, maxSources: 3 }).sources,
    ).toHaveLength(3);
  });
});

describe('contextTokenBudget', () => {
  it('leaves room for the answer, the instructions and the claim', () => {
    const budget = contextTokenBudget({
      contextWindow: 4096,
      maxOutputTokens: 400,
      claim: 'A claim.',
    });

    expect(budget).toBeGreaterThan(2000);
    expect(budget).toBeLessThan(4096 - 400);
    // a longer claim leaves less room for abstracts
    expect(
      contextTokenBudget({
        contextWindow: 4096,
        maxOutputTokens: 400,
        claim: 'A claim.'.repeat(50),
      }),
    ).toBeLessThan(budget);
  });
});

describe('judgeSources and deriveVerdict', () => {
  const sources = selectContext(
    [chunk('a', 0.9, 10), chunk('b', 0.8, 10), chunk('c', 0.75, 10)],
    { minSimilarity: 0.7, tokenBudget: 1000, maxSources: 5 },
  ).sources;

  const judge = (items: Judgment['sources']) =>
    judgeSources(sources, { sources: items, explanation: '' });

  it('ignores a reference to a source that was never in the prompt', () => {
    const judged = judge([{ ref: 9, finding: 'x', relation: 'SUPPORTS' }]);

    expect(judged.map((j) => j.relation)).toEqual([
      'NOT_ENOUGH_INFO',
      'NOT_ENOUGH_INFO',
      'NOT_ENOUGH_INFO',
    ]);
    expect(deriveVerdict(judged)).toBe('NOT_ENOUGH_INFO');
  });

  it('treats a source the model skipped as not enough info', () => {
    const judged = judge([{ ref: 2, finding: 'x', relation: 'CONTRADICTS' }]);

    expect(judged.map((j) => j.relation)).toEqual([
      'NOT_ENOUGH_INFO',
      'CONTRADICTS',
      'NOT_ENOUGH_INFO',
    ]);
    expect(deriveVerdict(judged)).toBe('CONTRADICT');
  });

  it('uses the first judgment when the model repeats a reference', () => {
    const judged = judge([
      { ref: 1, finding: 'x', relation: 'SUPPORTS' },
      { ref: 1, finding: 'y', relation: 'CONTRADICTS' },
    ]);

    expect(judged[0].relation).toBe('SUPPORTS');
  });

  it('lets the best-ranked source decide when the evidence conflicts', () => {
    const judged = judge([
      { ref: 1, finding: 'x', relation: 'NOT_ENOUGH_INFO' },
      { ref: 2, finding: 'y', relation: 'CONTRADICTS' },
      { ref: 3, finding: 'z', relation: 'SUPPORTS' },
    ]);

    expect(deriveVerdict(judged)).toBe('CONTRADICT');
    expect(explainVerdict('CONTRADICT', judged)).toBe(
      'Abstract [2] contradicts the claim: y. Abstract [3] was judged the other way; the abstract closest to the claim decides.',
    );
  });
});

describe('RagService', () => {
  const env = envSchema.parse({ DATABASE_URL: 'postgres://u:p@h:1/d' });
  const config = {
    get: (key: keyof Env) => env[key],
  } as unknown as ConfigService<Env, true>;

  function createService(candidates: RetrievedChunk[], answer?: Judgment) {
    const chat = vi.fn((): Promise<ChatCompletion> =>
      Promise.resolve({
        content: JSON.stringify(answer),
        promptTokens: 1500,
        completionTokens: 120,
        finishReason: 'stop',
      }),
    );
    const retrieval = {
      search: vi.fn(() => Promise.resolve(candidates)),
    } as unknown as RetrievalService;
    const llm = {
      model: 'test-model',
      contextWindow: 4096,
      maxOutputTokens: 400,
      chat,
    } as unknown as LlmClient;
    const verify = vi.fn(
      (_claim: string, abstracts: { ref: number }[]): Promise<VerifyResponse> =>
        Promise.resolve({
          model: 'test-nli',
          pairs: abstracts.length * 5,
          ms: 10,
          abstracts: abstracts.map(({ ref }) => ({
            ref,
            // [1]: neutral, [2]: clearly contradicts, [3]: supports, but is
            // the least similar abstract
            entailment: ref === 3 ? 0.9 : 0.05,
            contradiction: ref === 2 ? 0.99 : 0.02,
            supportSentence: `support sentence ${ref}`,
            contradictSentence: `contradict sentence ${ref}`,
            sentences: 5,
          })),
        }),
    );
    const verifier = { verify } as unknown as VerifierClient;
    return {
      service: new RagService(retrieval, llm, verifier, config),
      chat,
      verify,
    };
  }

  it('NLI engine: the surest decisive abstract decides and the LLM is not called', async () => {
    const { service, chat, verify } = createService([
      chunk('1', 0.86),
      chunk('2', 0.81),
      chunk('3', 0.74),
    ]);

    const result = await service.check('Drug X increases stroke risk.', {
      engine: 'nli',
    });

    expect(verify).toHaveBeenCalledOnce();
    expect(chat).not.toHaveBeenCalled();
    expect(result.engine).toBe('nli');
    expect(result.verdict).toBe('CONTRADICT');
    // [3] (similarity 0.74) is below the 0.78 gate: never evidence
    expect(result.sources.map((s) => s.relation)).toEqual([
      'NOT_ENOUGH_INFO',
      'CONTRADICTS',
      'NOT_ENOUGH_INFO',
    ]);
    expect(result.sources[1]).toMatchObject({
      cited: true,
      finding: 'contradict sentence 2',
    });
    expect(result.llm).toBeNull();
    expect(result.verifier?.pairs).toBe(15);
  });

  it('NLI engine: maxSources override limits what is verified', async () => {
    const { service, verify } = createService([
      chunk('1', 0.86),
      chunk('2', 0.81),
    ]);

    const result = await service.check('Drug X increases stroke risk.', {
      engine: 'nli',
      maxSources: 1,
    });

    expect(verify.mock.calls[0][1]).toHaveLength(1);
    expect(result.verdict).toBe('NOT_ENOUGH_INFO');
  });

  it('answers NOT_ENOUGH_INFO without calling the LLM when nothing is similar enough', async () => {
    const { service, chat } = createService([
      chunk('a', 0.62),
      chunk('b', 0.55),
    ]);

    const result = await service.check('Who won the 2018 FIFA World Cup?');

    expect(result.verdict).toBe('NOT_ENOUGH_INFO');
    expect(result.sources).toEqual([]);
    expect(result.llm).toBeNull();
    expect(chat).not.toHaveBeenCalled();
  });

  it('links the verdict to the original ids of the cited papers', async () => {
    const { service, chat } = createService(
      [chunk('14717500', 0.86), chunk('999', 0.81), chunk('555', 0.74)],
      {
        sources: [
          { ref: 1, finding: 'states the claim', relation: 'SUPPORTS' },
          { ref: 2, finding: 'none', relation: 'NOT_ENOUGH_INFO' },
          { ref: 3, finding: 'same result', relation: 'SUPPORTS' },
        ],
        explanation: 'Two abstracts report it.',
      },
    );

    const result = await service.check('A claim about genomes.');

    expect(result.verdict).toBe('SUPPORT');
    // built from the judgments, not taken from the model's own sentence
    expect(result.explanation).toBe(
      'Abstracts [1], [3] support the claim: states the claim.',
    );
    expect(result.sources.filter((s) => s.cited).map((s) => s.docId)).toEqual([
      '14717500',
      '555',
    ]);
    // a similar but non-supporting abstract is shown, not cited
    expect(result.sources[1]).toMatchObject({
      docId: '999',
      similarity: 0.81,
      relation: 'NOT_ENOUGH_INFO',
      cited: false,
      title: 'Paper 999',
      text: 'Text of paper 999.',
    });
    expect(result.llm).toMatchObject({
      model: 'test-model',
      promptTokens: 1500,
    });

    const [messages] = chat.mock.calls[0] as unknown as [{ content: string }[]];
    expect(messages[1].content).toContain('CLAIM: A claim about genomes.');
    expect(messages[1].content).toContain('[1] Paper 14717500');
  });

  it('answers NOT_ENOUGH_INFO when relevant abstracts neither support nor contradict', async () => {
    const { service } = createService([chunk('a', 0.88), chunk('b', 0.8)], {
      sources: [
        { ref: 1, finding: 'none', relation: 'NOT_ENOUGH_INFO' },
        { ref: 2, finding: 'none', relation: 'NOT_ENOUGH_INFO' },
      ],
      explanation: 'Related, but no direct evidence.',
    });

    const result = await service.check('A plausible but unproven claim.');

    expect(result.verdict).toBe('NOT_ENOUGH_INFO');
    expect(result.sources).toHaveLength(2);
    expect(result.sources.some((s) => s.cited)).toBe(false);
    expect(result.explanation).toBe(
      'No abstract shown to the model supports or contradicts the claim (2 checked).',
    );
  });

  it('fails with a provider error when the LLM answer is not the expected JSON', async () => {
    const { service } = createService([chunk('a', 0.9)], {
      sources: 'oops',
    } as unknown as Judgment);

    await expect(service.check('Some claim to check.')).rejects.toThrow(
      /not valid JSON of the expected shape/,
    );
  });
});

describe('judgeByNli', () => {
  const t = { support: 0.3, contradict: 0.97, minSimilarity: 0.78 };
  const scores = (entailment: number, contradiction: number) => ({
    ref: 1,
    entailment,
    contradiction,
    supportSentence: 'S',
    contradictSentence: 'C',
    sentences: 4,
  });

  it('supports when entailment passes its threshold', () => {
    expect(judgeByNli(scores(0.4, 0.1), t, 0.85)).toMatchObject({
      relation: 'SUPPORTS',
      finding: 'S',
      score: 0.4,
    });
  });

  it('contradicts only when the contradiction is very sure', () => {
    expect(judgeByNli(scores(0.1, 0.96), t, 0.85).relation).toBe(
      'NOT_ENOUGH_INFO',
    );
    expect(judgeByNli(scores(0.1, 0.98), t, 0.85)).toMatchObject({
      relation: 'CONTRADICTS',
      finding: 'C',
    });
  });

  it('the surer label wins when both pass', () => {
    expect(judgeByNli(scores(0.99, 0.98), t, 0.85).relation).toBe('SUPPORTS');
    expect(judgeByNli(scores(0.5, 0.99), t, 0.85).relation).toBe('CONTRADICTS');
  });

  it('an abstract below the similarity gate is never evidence', () => {
    expect(judgeByNli(scores(0.99, 0), t, 0.77).relation).toBe(
      'NOT_ENOUGH_INFO',
    );
  });
});
