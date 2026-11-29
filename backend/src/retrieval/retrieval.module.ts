import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { EmbeddingsModule } from '../embeddings/embeddings.module.js';
import { RetrievalService } from './retrieval.service.js';

@Module({
  imports: [DatabaseModule, EmbeddingsModule],
  providers: [RetrievalService],
  exports: [RetrievalService],
})
export class RetrievalModule {}
