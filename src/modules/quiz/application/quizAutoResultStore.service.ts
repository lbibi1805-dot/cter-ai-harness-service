import { errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { captureKey } from '../domain/quizAuto';
import { QuizAutoErrorCode, QuizAutoStatus } from './enums/quizAuto.enums';
import type {
  QuizAutoCaptureRef,
  QuizAutoHydrateResult,
  QuizAutoListQuery,
  QuizAutoPage,
  QuizAutoRecord,
  QuizAutoRepository,
  QuizAutoStats,
} from './interfaces/quizAuto.interface';
import type { QuizTrace } from './interfaces/quizAnswer.interface';

export interface QuizAutoResultStoreOptions {
  historySize: number;
  ttlMs: number;
  now?: () => number;
}

interface QuizAutoPageSource {
  results: QuizAutoRecord[];
  cursor: number;
  hasMore: boolean;
}

let idSequence = 0;

/**
 * RAM ring of quiz auto-answer records (02 §5) with write-through to R2 (`quiz-auto/`):
 * - `seq` is re-issued on every state change: `max(lastSeq + 1, now)` (option A) so a polling client with
 *   `after=<cursor>` sees updates again and upserts by `id`.
 * - ended records older than `ttlMs` or beyond `historySize` are evicted (oldest ended first, never queued/running);
 *   eviction deletes both the record and its trace from the repository.
 * - RAM is the source for every read; a failed write only logs a warning.
 */
export class QuizAutoResultStore {
  private readonly records = new Map<string, QuizAutoRecord>();
  private readonly traces = new Map<string, QuizTrace>();
  private readonly now: () => number;
  private lastSeq = 0;
  private hydrated = false;

  constructor(
    private readonly repo: QuizAutoRepository,
    private readonly options: QuizAutoResultStoreOptions,
  ) {
    this.now = options.now ?? Date.now;
    if (options.historySize < 1) throw new Error('historySize must be >= 1');
  }

  get size(): number {
    return this.records.size;
  }

  /** New queued record for a capture photo; overwrites the capture key mapping used for retry records. */
  create(capture: QuizAutoCaptureRef): QuizAutoRecord {
    this.sweep();
    const now = this.now();
    const record: QuizAutoRecord = {
      id: this.nextId(now),
      seq: this.nextSeq(now),
      status: QuizAutoStatus.QUEUED,
      capture: { ...capture },
      answers: [],
      skipped: [],
      mode: null,
      error: null,
      imageDeleted: false,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
    };
    this.records.set(record.id, record);
    this.persist(record);
    this.sweep();
    return record;
  }

  /** Applies a patch, re-issues `seq`, persists and returns the new record (null when the id is unknown). */
  update(id: string, patch: (record: QuizAutoRecord) => QuizAutoRecord): QuizAutoRecord | null {
    const current = this.records.get(id);
    if (!current) return null;
    const next: QuizAutoRecord = { ...patch(current), id: current.id, seq: this.nextSeq(this.now()) };
    this.records.set(id, next);
    this.persist(next);
    this.sweep();
    return next;
  }

  get(id: string): QuizAutoRecord | null {
    this.sweep();
    return this.records.get(id) ?? null;
  }

  /** F5 dedupe: any record (any status, including retry records) with this capture key. */
  hasCapture(key: string): boolean {
    for (const record of this.records.values()) {
      if (captureKey(record.capture) === key) return true;
    }
    return false;
  }

  /**
   * Keeps the answers of every record of that photo (Q7) and marks `imageDeleted` (persisted).
   * Returns how many records changed.
   */
  markImageDeleted(folder: string, index: number, name: string): number {
    const key = captureKey({ folder, index, name });
    const ids = [...this.records.values()]
      .filter((record) => !record.imageDeleted && captureKey(record.capture) === key)
      .map((record) => record.id);
    for (const id of ids) this.update(id, (record) => ({ ...record, imageDeleted: true }));
    return ids.length;
  }

  /** Stores a trace in RAM and writes `quiz-auto/traces/{id}.json` in the background. */
  persistTrace(id: string, trace: QuizTrace): void {
    this.traces.set(id, trace);
    void this.repo.putTrace(id, trace).catch((err) => {
      logger.warn(`[quiz-auto] persist failed id=${id} op=putTrace: ${errorMessage(err)}`);
    });
  }

  /** RAM cache first, else one repository GET (`quiz-auto/traces/{id}.json`); cached again when found. */
  async getTrace(id: string): Promise<QuizTrace | null> {
    const cached = this.traces.get(id);
    if (cached) return cached;
    try {
      const trace = await this.repo.getTrace(id);
      if (trace) this.traces.set(id, trace);
      return trace;
    } catch (err) {
      logger.warn(`[quiz-auto] trace read failed id=${id}: ${errorMessage(err)}`);
      return null;
    }
  }

  /** `after` → ascending `seq > after`; without `after` → the newest `limit` records, still ascending. */
  list(query: QuizAutoListQuery): QuizAutoPageSource {
    this.sweep();
    const matching = [...this.records.values()]
      .filter((record) => (query.folder === undefined || record.capture.folder === query.folder)
        && (query.status === undefined || record.status === query.status))
      .sort((a, b) => a.seq - b.seq);
    let results: QuizAutoRecord[];
    let hasMore: boolean;
    if (query.after !== undefined) {
      const remaining = matching.filter((record) => record.seq > query.after!);
      hasMore = remaining.length > query.limit;
      results = remaining.slice(0, query.limit);
    } else {
      hasMore = matching.length > query.limit;
      results = matching.slice(Math.max(0, matching.length - query.limit));
    }
    const cursor = results.length > 0 ? results[results.length - 1].seq : query.after ?? 0;
    return { results, cursor, hasMore };
  }

  stats(enabled: boolean, maxPending: number): QuizAutoStats {
    this.sweep();
    const counts = { queued: 0, running: 0, answered: 0, incomplete: 0, failed: 0 };
    for (const record of this.records.values()) {
      if (record.status === QuizAutoStatus.QUEUED) counts.queued += 1;
      else if (record.status === QuizAutoStatus.RUNNING) counts.running += 1;
      else if (record.status === QuizAutoStatus.ANSWERED) counts.answered += 1;
      else if (record.status === QuizAutoStatus.INCOMPLETE) counts.incomplete += 1;
      else counts.failed += 1;
    }
    return {
      enabled,
      ...counts,
      stored: this.records.size,
      maxPending,
      historySize: this.options.historySize,
    };
  }

  /**
   * Boot reload (Q4): reads every record from the repository, marks stale `queued/running` records
   * `failed/interrupted` (persisted, never auto-retried), applies TTL + ring and keeps `lastSeq = max(seq)`.
   * A repository failure only logs a warning: the server starts with an empty store.
   */
  async hydrate(): Promise<QuizAutoHydrateResult> {
    if (this.hydrated) return { loaded: 0, interrupted: 0, evicted: 0 };
    this.hydrated = true;
    let loaded: QuizAutoRecord[];
    try {
      loaded = await this.repo.listRecords();
    } catch (err) {
      logger.warn(`[quiz-auto] hydrate failed — starting with an empty store: ${errorMessage(err)}`);
      return { loaded: 0, interrupted: 0, evicted: 0 };
    }
    const staleIds: string[] = [];
    let loadedCount = 0;
    for (const record of loaded) {
      if (!record || typeof record.id !== 'string' || typeof record.seq !== 'number') continue;
      if (this.records.has(record.id)) continue;
      this.records.set(record.id, record);
      loadedCount += 1;
      if (record.seq > this.lastSeq) this.lastSeq = record.seq;
      if (record.status === QuizAutoStatus.QUEUED || record.status === QuizAutoStatus.RUNNING) staleIds.push(record.id);
    }
    let interrupted = 0;
    // Only records read from storage: jobs created while the listing was in flight are not stale.
    for (const id of staleIds) {
      const finishedAt = this.now();
      this.update(id, (current) => ({
        ...current,
        status: QuizAutoStatus.FAILED,
        error: { code: QuizAutoErrorCode.INTERRUPTED, message: 'Server restarted before the job finished' },
        finishedAt,
        durationMs: current.startedAt !== null ? Math.max(0, finishedAt - current.startedAt) : null,
      }));
      interrupted += 1;
    }
    const evicted = this.sweep();
    return { loaded: loadedCount, interrupted, evicted };
  }

  /** Drops expired ended records and trims the ring; returns how many were evicted. */
  private sweep(): number {
    const now = this.now();
    let evicted = 0;
    for (const record of [...this.records.values()]) {
      if (record.finishedAt !== null && now - record.finishedAt > this.options.ttlMs) {
        this.evict(record.id);
        evicted += 1;
      }
    }
    while (this.records.size > this.options.historySize) {
      const ended = [...this.records.values()]
        .filter((record) => record.finishedAt !== null)
        .sort((a, b) => (a.finishedAt ?? a.createdAt) - (b.finishedAt ?? b.createdAt) || a.seq - b.seq);
      if (ended.length === 0) break;
      this.evict(ended[0].id);
      evicted += 1;
    }
    return evicted;
  }

  private evict(id: string): void {
    this.records.delete(id);
    this.traces.delete(id);
    void this.repo.delete(id).catch((err) => {
      logger.warn(`[quiz-auto] persist failed id=${id} op=delete: ${errorMessage(err)}`);
    });
  }

  private persist(record: QuizAutoRecord): void {
    void this.repo.putRecord(record).catch((err) => {
      logger.warn(`[quiz-auto] persist failed id=${record.id} op=putRecord: ${errorMessage(err)}`);
    });
  }

  private nextSeq(now: number): number {
    this.lastSeq = Math.max(this.lastSeq + 1, now);
    return this.lastSeq;
  }

  private nextId(now: number): string {
    let id = `qa-${now.toString(36)}-${++idSequence}`;
    while (this.records.has(id)) id = `qa-${now.toString(36)}-${++idSequence}`;
    return id;
  }
}

export type { QuizAutoPage };
