import { ConfigModule } from '@nestjs/config';
import { ENV_FILE, envSchema } from './env.js';

/**
 * The single configuration setup, shared by the HTTP app and the CLI so both
 * read and validate the environment in exactly the same way.
 */
export const AppConfigModule = ConfigModule.forRoot({
  isGlobal: true,
  envFilePath: [ENV_FILE],
  validationSchema: envSchema,
});
