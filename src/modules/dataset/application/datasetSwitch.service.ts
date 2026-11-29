import { errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { DATASET_LOG_TAG, type DatasetRepository } from '../domain';
import type { DatasetStatus, IngestRecord } from './interfaces/datasetSwitch.interface';

const MB = 1024 * 1024;

function mb(bytes: number): number {
  return Math.round((bytes / MB) * 10) / 10;
}

/**
 * The monitoring on/off switch + RAM report (06 §2.4, user request 30/11: "nếu quá tốn tài nguyên thì làm nút
 * bật/tắt"). Off = `/api/datasets*` answer 503 and chat / Canvas treat table files as plain attachments, exactly like
 * DATASET_ENABLED=false — without a redeploy. Stored in R2 `datasets/_settings.json`, read once at start.
 */
export class DatasetSwitch {
  private activeFlag = true;
  private running = 0;
  private last: IngestRecord | null = null;
  private peakHeap = 0;
  private updatedAt: string | null = null;

  constructor(
    private readonly enabled: boolean,
    private readonly repository: DatasetRepository | null,
    private readonly cacheBytes: () => number = () => 0,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Usable right now: DATASET_ENABLED and the switch on. */
  get active(): boolean {
    return this.enabled && this.activeFlag;
  }

  async load(): Promise<void> {
    if (!this.repository) return;
    try {
      const stored = await this.repository.readSettings();
      if (stored) {
        this.activeFlag = stored.active;
        this.updatedAt = stored.updatedAt;
        if (!stored.active) logger.info(`${DATASET_LOG_TAG} switched off on the monitoring (${stored.updatedAt}) — table files stay attachments until switched on`);
      }
    } catch (err) {
      logger.warn(`${DATASET_LOG_TAG} switch state unreadable (${errorMessage(err)}) — staying on`);
    }
  }

  async set(active: boolean): Promise<DatasetStatus> {
    this.activeFlag = active;
    this.updatedAt = this.now().toISOString();
    if (this.repository) await this.repository.saveSettings({ active, updatedAt: this.updatedAt });
    logger.info(`${DATASET_LOG_TAG} switched ${active ? 'on' : 'off'} from the monitoring`);
    return this.status();
  }

  /** Wraps one ingest: counts it as running and records its duration and the heap peak seen while it ran. */
  async track<T>(fileName: string, work: (sample: () => void) => Promise<T>, rowsOf: (result: T) => number): Promise<T> {
    this.running++;
    const started = Date.now();
    let peak = process.memoryUsage().heapUsed;
    const sample = () => {
      const heap = process.memoryUsage().heapUsed;
      if (heap > peak) peak = heap;
    };
    try {
      const result = await work(sample);
      sample();
      this.last = { fileName, rows: rowsOf(result), ms: Date.now() - started, heapPeakMb: mb(peak), at: this.now().toISOString(), ok: true };
      return result;
    } catch (err) {
      this.last = { fileName, rows: 0, ms: Date.now() - started, heapPeakMb: mb(peak), at: this.now().toISOString(), ok: false, error: errorMessage(err) };
      throw err;
    } finally {
      this.running--;
      if (peak > this.peakHeap) this.peakHeap = peak;
    }
  }

  status(): DatasetStatus {
    const memory = process.memoryUsage();
    return {
      enabled: this.enabled,
      active: this.active,
      switchedAt: this.updatedAt,
      runningIngests: this.running,
      memory: { rssMb: mb(memory.rss), heapUsedMb: mb(memory.heapUsed), heapTotalMb: mb(memory.heapTotal), externalMb: mb(memory.external + memory.arrayBuffers) },
      ingestHeapPeakMb: mb(this.peakHeap),
      cacheMb: mb(this.cacheBytes()),
      lastIngest: this.last,
    };
  }
}
