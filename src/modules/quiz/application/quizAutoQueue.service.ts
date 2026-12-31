import type { QuizAutoJob } from './interfaces/quizAuto.interface';

/**
 * Bounded FIFO of waiting jobs (02 §4.2). Only `queued` jobs live here; the running job is outside.
 * When full, the oldest waiting job is dropped and returned so the caller can mark its record
 * `failed/queue_full` (Q3) — the newest photo is always accepted.
 */
export class QuizAutoQueue {
  private readonly items: QuizAutoJob[] = [];

  constructor(private readonly maxPending: number) {}

  get length(): number {
    return this.items.length;
  }

  /** Adds at the tail; returns the evicted oldest job, or null when there was room. */
  enqueue(job: QuizAutoJob): QuizAutoJob | null {
    const evicted = this.items.length >= this.maxPending ? this.items.shift() ?? null : null;
    this.items.push(job);
    return evicted;
  }

  shift(): QuizAutoJob | undefined {
    return this.items.shift();
  }
}
