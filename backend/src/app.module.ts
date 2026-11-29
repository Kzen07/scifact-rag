import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ENV_FILE, envSchema } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';

/** Composes infrastructure and feature modules; holds no logic of its own. */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [ENV_FILE],
      validationSchema: envSchema,
    }),
    DatabaseModule,
    HealthModule,
  ],
})
export class AppModule {}
