import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * One `.env` for the whole project lives in the repository root, next to
 * docker-compose.yml. Resolved from this file's location so it works the same
 * from `src/` (tests) and `dist/` (nest start), whatever the working directory.
 */
export const ENV_FILE = resolve(import.meta.dirname, '../../../.env');

/** Validated once at startup: a missing or malformed variable stops the app. */
export const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
});

export type Env = z.infer<typeof envSchema>;
