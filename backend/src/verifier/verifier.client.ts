import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import {
  postJson,
  type ProviderOptions,
} from '../providers/openai-compatible.js';

/** What the NLI model found in one abstract. */
export interface AbstractScores {
  ref: number;
  /** Highest "the sentence entails the claim" probability over the sentences. */
  entailment: number;
  /** Highest "the sentence contradicts the claim" probability. */
  contradiction: number;
  /** The sentences that gave those two maxima. */
  supportSentence: string;
  contradictSentence: string;
  sentences: number;
}

export interface VerifyResponse {
  model: string;
  pairs: number;
  ms: number;
  abstracts: AbstractScores[];
}

/**
 * Client of the NLI verifier (verifier/server.py). The verifier only scores;
 * the decision (thresholds, verdict) is made here in TypeScript, so it can be
 * tuned and tested without the model.
 */
@Injectable()
export class VerifierClient {
  private readonly provider: ProviderOptions;

  constructor(config: ConfigService<Env, true>) {
    this.provider = {
      label: 'NLI verifier',
      baseUrl: config.get('VERIFIER_BASE_URL', { infer: true }),
      apiKey: 'none',
      timeoutMs: config.get('VERIFIER_TIMEOUT_MS', { infer: true }),
      maxAttempts: 2,
      retryBaseMs: 500,
      hint: 'Is the verifier running (npm run verifier)?',
    };
  }

  verify(
    claim: string,
    abstracts: { ref: number; title: string; text: string }[],
  ): Promise<VerifyResponse> {
    return postJson<VerifyResponse>(this.provider, '/verify', {
      claim,
      abstracts,
    });
  }
}
