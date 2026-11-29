import { resolve } from 'node:path';
import { StandardSchemaValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';

/** The web page lives in `frontend/` at the repository root and has no build step. */
export const FRONTEND_DIR = resolve(import.meta.dirname, '../../frontend');

/**
 * Everything the HTTP application needs besides its modules. Shared by
 * `main.ts` and the tests so that both run the same application.
 */
export function configureApp(app: NestExpressApplication) {
  app.enableShutdownHooks();
  // Validates every parameter that declares a schema, e.g. @Body({ schema }).
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  // Serves the UI at `/`. API routes (`/api`, `/health`, `/ready`) are unaffected.
  app.useStaticAssets(FRONTEND_DIR);
}
