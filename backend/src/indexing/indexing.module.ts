import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { EmbeddingsModule } from '../embeddings/embeddings.module.js';
import { IndexingRepository } from './indexing.repository.js';
import { IndexingService } from './indexing.service.js';

@Module({
  imports: [DatabaseModule, EmbeddingsModule],
  providers: [IndexingService, IndexingRepository],
  exports: [IndexingService],
})
export class IndexingModule {}
