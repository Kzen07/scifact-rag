import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { HealthIndicatorService } from '@nestjs/terminus';
import { sql } from 'drizzle-orm';
import type { Database } from '../database/database.js';

const EXTENSION_MISSING =
  'pgvector extension is not installed: run "npm run db:migrate"';

/** Up only when PostgreSQL answers AND the pgvector extension is installed. */
@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly indicators: HealthIndicatorService,
    @InjectDrizzle() private readonly db: Database,
  ) {}

  isHealthy(key: string) {
    return (
      this.indicators
        .check(key)
        .attempt(async () => {
          const result = await this.db.execute<{ extversion: string }>(
            sql`select extversion from pg_extension where extname = 'vector'`,
          );
          const pgvector = result.rows[0]?.extversion;
          if (!pgvector) throw new Error(EXTENSION_MISSING);
          return pgvector;
        })
        .withSuccessData((pgvector) => ({ pgvector }))
        // The driver's error text contains the SQL: keep it out of the response.
        .withFailureData((error) => ({
          message:
            error instanceof Error && error.message === EXTENSION_MISSING
              ? EXTENSION_MISSING
              : 'PostgreSQL is not reachable',
        }))
        .withTimeout('2s')
    );
  }
}
