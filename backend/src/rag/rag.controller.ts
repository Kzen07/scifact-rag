import {
  Body,
  Controller,
  HttpCode,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { ProviderError } from '../providers/openai-compatible.js';
import { RagService, type ClaimCheck } from './rag.service.js';

export const checkClaimSchema = z.object({
  claim: z.string().trim().min(10).max(1000),
});
export type CheckClaim = z.infer<typeof checkClaimSchema>;

@Controller('api')
export class RagController {
  constructor(private readonly rag: RagService) {}

  /** Checks one claim against the indexed abstracts. */
  @Post('check')
  @HttpCode(200) // a check creates nothing
  async check(
    @Body({ schema: checkClaimSchema }) body: CheckClaim,
  ): Promise<ClaimCheck> {
    try {
      return await this.rag.check(body.claim);
    } catch (error) {
      // A model that is down or misbehaving is not the caller's fault and not
      // a bug in this service: say so instead of answering 500.
      if (error instanceof ProviderError) {
        throw new ServiceUnavailableException(error.message);
      }
      throw error;
    }
  }
}
