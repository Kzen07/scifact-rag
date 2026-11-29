import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { RagModule } from './rag/rag.module.js';

/** Composes infrastructure and feature modules; holds no logic of its own. */
@Module({
  imports: [AppConfigModule, DatabaseModule, HealthModule, RagModule],
})
export class AppModule {}
