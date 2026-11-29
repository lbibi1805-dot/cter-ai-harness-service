import { errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { DATASET_LOG_TAG, MS_PER_DAY, type DatasetRepository } from '../domain';

/**
 * DATASET_TTL_DAYS (D4, AC9): deletes `datasets/<id>/` whose manifest is older than the TTL, plus stale
 * sha / conversation index files. Object storage only — never the database. A failed sweep is logged and
 * retried on the next run.
 */
export class DatasetRetentionService {
  constructor(
    private readonly repository: DatasetRepository,
    private readonly ttlDays: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async sweep(): Promise<{ datasets: number; indexes: number }> {
    const cutoff = new Date(this.now().getTime() - this.ttlDays * MS_PER_DAY);
    try {
      const expired = await this.repository.listExpired(cutoff);
      for (const id of expired) await this.repository.delete(id);
      const indexes = await this.repository.listExpiredIndexes(cutoff);
      await this.repository.deleteKeys(indexes);
      if (expired.length || indexes.length) logger.info(`${DATASET_LOG_TAG} retention: deleted ${expired.length} dataset(s), ${indexes.length} index file(s) older than ${this.ttlDays} days`);
      return { datasets: expired.length, indexes: indexes.length };
    } catch (err) {
      logger.warn(`${DATASET_LOG_TAG} retention sweep failed: ${errorMessage(err)}`);
      return { datasets: 0, indexes: 0 };
    }
  }
}
