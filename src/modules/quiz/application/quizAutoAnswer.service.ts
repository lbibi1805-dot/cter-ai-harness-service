import {
  ConflictError,
  NotFoundError,
  ServiceDisabledError,
  TimeoutError,
  UpstreamError,
  ValidationError,
  errorMessage,
} from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { captureKey, isQuizAutoCandidate } from '../domain/quizAuto';
import { QuizOutcome } from './enums/quizAnswer.enums';
import { QuizAutoErrorCode, QuizAutoStatus } from './enums/quizAuto.enums';
import type {
  QuizAutoCaptureRef,
  QuizAutoConfig,
  QuizAutoError,
  QuizAutoHydrateResult,
  QuizAutoJob,
  QuizAutoListQuery,
  QuizAutoListResult,
  QuizAutoRecord,
  QuizAutoStoredImage,
  QuizTriggerWindowPort,
} from './interfaces/quizAuto.interface';
import type { QuizAnswerResult, QuizTrace } from './interfaces/quizAnswer.interface';
import type { QuizAutoQueue } from './quizAutoQueue.service';
import type { QuizAutoResultStore } from './quizAutoResultStore.service';

/** The slice of `QuizAnswerService` the worker calls (tests pass a fake). */
export interface QuizAutoAnswerPort {
  answer(
    request: { images: []; captures: { folder: string; index: number; name: string }[] },
    options: { trace: true; admin: true },
  ): Promise<QuizAnswerResult>;
}

export interface QuizAutoAnswerDeps {
  quiz: QuizAutoAnswerPort;
  store: QuizAutoResultStore;
  queue: QuizAutoQueue;
  /** Null when the capture trigger relay is off: F4 (batch + window) is skipped. */
  triggerWindow: QuizTriggerWindowPort | null;
  now?: () => number;
}

class AutoJobTimeoutError extends Error {}

const ERROR_MESSAGE: Record<QuizAutoErrorCode, string> = {
  [QuizAutoErrorCode.QUEUE_FULL]: 'Queue full; the photo was dropped to accept a newer one',
  [QuizAutoErrorCode.INTERRUPTED]: 'Server restarted before the job finished',
  [QuizAutoErrorCode.IMAGE_NOT_FOUND]: 'The capture photo is missing from storage',
  [QuizAutoErrorCode.QUIZ_DISABLED]: 'Quiz is disabled or its AI key is missing',
  [QuizAutoErrorCode.INVALID_IMAGE]: 'The capture photo is not a valid image',
  [QuizAutoErrorCode.UPSTREAM_ERROR]: 'The quiz model or vault returned an error',
  [QuizAutoErrorCode.TIMEOUT]: 'The quiz job timed out',
  [QuizAutoErrorCode.INTERNAL_ERROR]: 'Unexpected error while answering',
};

function errorFor(code: QuizAutoErrorCode): QuizAutoError {
  return { code, message: ERROR_MESSAGE[code] };
}

function mapError(err: unknown): QuizAutoError {
  if (err instanceof AutoJobTimeoutError || err instanceof TimeoutError) return errorFor(QuizAutoErrorCode.TIMEOUT);
  if (err instanceof ServiceDisabledError) return errorFor(QuizAutoErrorCode.QUIZ_DISABLED);
  if (err instanceof NotFoundError) return errorFor(QuizAutoErrorCode.IMAGE_NOT_FOUND);
  if (err instanceof ValidationError) return errorFor(QuizAutoErrorCode.INVALID_IMAGE);
  if (err instanceof UpstreamError) return errorFor(QuizAutoErrorCode.UPSTREAM_ERROR);
  return errorFor(QuizAutoErrorCode.INTERNAL_ERROR);
}

/**
 * Auto-answer orchestrator (planning-30122026 02 §3–§5): the capture sink feeds `onImageStored`,
 * which only filters (O(1)) + creates a `queued` record + enqueues + kicks the single serial worker.
 * The worker calls the existing `QuizAnswerService.answer({ images: [], captures: [ref] }, { trace: true, admin: true })`
 * and maps its result or error into `QuizAutoResultStore` (RAM ring + write-through R2 `quiz-auto/`).
 */
export class QuizAutoAnswerService {
  private readonly now: () => number;
  private pumping = false;
  private pumpScheduled = false;

  constructor(
    private readonly config: QuizAutoConfig,
    private readonly deps: QuizAutoAnswerDeps,
  ) {
    this.now = deps.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  /**
   * Capture sink entry point. Synchronous and never waits for the AI: filter → `queued` record →
   * queue (full → oldest queued job becomes `failed/queue_full`) → kick the worker.
   */
  onImageStored(image: QuizAutoStoredImage): void {
    if (!this.config.enabled) return;
    const key = captureKey(image);
    if (!this.isCandidate(image, key)) return;
    const capture: QuizAutoCaptureRef = {
      folder: image.folder,
      index: image.index,
      name: image.name,
      seq: image.seq,
      mimeType: image.mimeType,
      bytes: image.bytes,
    };
    const record = this.deps.store.create(capture);
    this.log(record, 'queued');
    this.enqueue({ recordId: record.id, capture });
  }

  /** Marks every record of the deleted photo `imageDeleted` (answers are kept, Q7). */
  onImageDeleted(folder: string, index: number, name: string): void {
    const changed = this.deps.store.markImageDeleted(folder, index, name);
    if (changed > 0) logger.info(`[quiz-auto] image deleted capture=${captureKey({ folder, index, name })} records=${changed}`);
  }

  /** Creates a new `queued` record for the same capture ref (Q9). 404 unknown id, 409 image deleted, 503 auto off. */
  retry(id: string): QuizAutoRecord {
    if (!this.config.enabled) throw new ServiceDisabledError('Quiz auto-answer is disabled (QUIZ_AUTO_ENABLED=0)');
    const existing = this.deps.store.get(id);
    if (!existing) throw new NotFoundError(`Quiz auto result ${id} not found`);
    if (existing.imageDeleted) throw new ConflictError('The capture photo was deleted; retry is not possible');
    const capture: QuizAutoCaptureRef = { ...existing.capture };
    const record = this.deps.store.create(capture);
    this.log(record, 'queued');
    this.enqueue({ recordId: record.id, capture });
    return record;
  }

  list(query: QuizAutoListQuery): QuizAutoListResult {
    const stats = this.deps.store.stats(this.config.enabled, this.config.maxPending);
    if (!this.config.enabled) {
      return { enabled: false, results: [], cursor: query.after ?? 0, hasMore: false, stats };
    }
    const page = this.deps.store.list(query);
    return { enabled: true, ...page, stats };
  }

  get(id: string): QuizAutoRecord | null {
    return this.deps.store.get(id);
  }

  getTrace(id: string): Promise<QuizTrace | null> {
    return this.deps.store.getTrace(id);
  }

  /** Boot reload from R2 (`quiz-auto/records/`): stale queued/running → failed/interrupted. Never throws. */
  async hydrate(): Promise<QuizAutoHydrateResult> {
    const result = await this.deps.store.hydrate();
    logger.info(`[quiz-auto] hydrate loaded=${result.loaded} interrupted=${result.interrupted} evicted=${result.evicted}`);
    return result;
  }

  /** F2–F5: folder allowlist, PNG/JPEG, trigger batch + window when the relay is on, and dedupe. */
  private isCandidate(image: QuizAutoStoredImage, key: string): boolean {
    const trigger = this.deps.triggerWindow;
    const triggerFresh = trigger ? trigger.wasTriggeredWithin(this.config.triggerWindowMs) : true;
    const rules = {
      folders: this.config.folders,
      triggerEnabled: trigger !== null,
      triggerBatchIndex: trigger?.batchIndex ?? 0,
    };
    if (!isQuizAutoCandidate(image, rules, triggerFresh)) return false;
    return !this.deps.store.hasCapture(key);
  }

  /** Queue + worker kick; a full queue evicts the oldest waiting job (Q3), never the running one. */
  private enqueue(job: QuizAutoJob): void {
    const evicted = this.deps.queue.enqueue(job);
    if (evicted) {
      const finishedAt = this.now();
      const updated = this.deps.store.update(evicted.recordId, (current) => ({
        ...current,
        status: QuizAutoStatus.FAILED,
        error: errorFor(QuizAutoErrorCode.QUEUE_FULL),
        finishedAt,
        durationMs: current.startedAt !== null ? Math.max(0, finishedAt - current.startedAt) : null,
      }));
      if (updated) {
        logger.warn(`[quiz-auto] id=${updated.id} capture=${captureKey(updated.capture)} status=evicted err=${QuizAutoErrorCode.QUEUE_FULL}`);
      }
    }
    this.kick();
  }

  /** Starts the worker on the next microtask so the capture upload path returns with the record still `queued`. */
  private kick(): void {
    if (this.pumping || this.pumpScheduled) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      void this.pump();
    });
  }

  /** Single serial worker: shifts one job at a time until the queue is empty. Never started by a timer. */
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let job = this.deps.queue.shift(); job; job = this.deps.queue.shift()) {
        try {
          await this.runJob(job);
        } catch (err) {
          logger.warn(`[quiz-auto] worker error id=${job.recordId}: ${errorMessage(err)}`);
        }
      }
    } finally {
      this.pumping = false;
      // A job enqueued in the same tick the loop was exiting still gets a worker.
      if (this.deps.queue.length > 0) this.kick();
    }
  }

  private async runJob(job: QuizAutoJob): Promise<void> {
    const startedAt = this.now();
    const running = this.deps.store.update(job.recordId, (record) => ({
      ...record,
      status: QuizAutoStatus.RUNNING,
      startedAt,
      finishedAt: null,
      durationMs: null,
    }));
    if (!running) return;
    this.log(running, 'start');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AutoJobTimeoutError('quiz auto job timed out')), this.config.jobTimeoutMs);
        timer.unref?.();
      });
      const result = await Promise.race([
        this.deps.quiz.answer(
          { images: [], captures: [{ folder: job.capture.folder, index: job.capture.index, name: job.capture.name }] },
          { trace: true, admin: true },
        ),
        timeout,
      ]);
      const finishedAt = this.now();
      const answered = result.outcome === QuizOutcome.ANSWERED;
      const updated = this.deps.store.update(job.recordId, (record) => ({
        ...record,
        status: answered ? QuizAutoStatus.ANSWERED : QuizAutoStatus.INCOMPLETE,
        answers: answered ? result.answers : [],
        skipped: result.skipped,
        mode: result.mode ?? null,
        error: null,
        finishedAt,
        durationMs: record.startedAt !== null ? Math.max(0, finishedAt - record.startedAt) : null,
      }));
      this.deps.store.persistTrace(job.recordId, result.trace);
      if (updated) this.log(updated, answered ? 'answered' : 'incomplete');
    } catch (err) {
      const finishedAt = this.now();
      const error = mapError(err);
      const updated = this.deps.store.update(job.recordId, (record) => ({
        ...record,
        status: QuizAutoStatus.FAILED,
        error,
        finishedAt,
        durationMs: record.startedAt !== null ? Math.max(0, finishedAt - record.startedAt) : null,
      }));
      if (updated) this.log(updated, 'failed', error.code);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** One compact line per milestone: id, capture key, status, timing and counts only (never stem/answers/raw text). */
  private log(record: QuizAutoRecord, phase: string, errCode?: QuizAutoErrorCode): void {
    const parts = [`id=${record.id}`, `capture=${captureKey(record.capture)}`, `status=${phase}`];
    if (record.durationMs !== null) parts.push(`ms=${record.durationMs}`);
    if (record.mode) parts.push(`mode=${record.mode}`);
    parts.push(`answers=${record.answers.length}`, `skipped=${record.skipped.length}`);
    const error = errCode ?? record.error?.code;
    if (error) parts.push(`err=${error}`);
    const line = `[quiz-auto] ${parts.join(' ')}`;
    if (phase === 'failed' || phase === 'evicted') logger.warn(line);
    else logger.info(line);
  }
}
