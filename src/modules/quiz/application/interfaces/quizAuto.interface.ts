import type { QuizAnswer, SkippedQuestion } from '../../domain';
import type { QuizAnswerMode } from '../enums/quizAnswer.enums';
import type { QuizAutoErrorCode, QuizAutoStatus } from '../enums/quizAuto.enums';
import type { QuizTrace } from './quizAnswer.interface';

/** QUIZ_AUTO_* settings (04 §3), read once at startup by `readQuizAutoConfig`. */
export interface QuizAutoConfig {
  /** QUIZ_AUTO_ENABLED — default true (Q2). */
  enabled: boolean;
  /** QUIZ_AUTO_FOLDERS — normalized allowlist; default the trigger folder (or `ldb`). */
  folders: string[];
  /** QUIZ_AUTO_TRIGGER_WINDOW_MS — 0 disables the window check. */
  triggerWindowMs: number;
  /** QUIZ_AUTO_MAX_PENDING — queued jobs only, the running job is not counted. */
  maxPending: number;
  /** QUIZ_AUTO_HISTORY_SIZE — records kept in RAM and R2. */
  historySize: number;
  /** QUIZ_AUTO_TTL_MINUTES → ms; ended records older than this are dropped. */
  ttlMs: number;
  /** QUIZ_AUTO_JOB_TIMEOUT_MS — outermost safety net around one quiz call. */
  jobTimeoutMs: number;
}

/** Structural view of a capture upload (the capture module's `CaptureStoredImage` satisfies it). */
export interface QuizAutoStoredImage {
  folder: string;
  index: number;
  seq: number;
  name: string;
  mimeType: string;
  bytes: number;
}

/** The capture photo a job works on (persisted with the record). */
export interface QuizAutoCaptureRef {
  folder: string;
  index: number;
  name: string;
  seq: number;
  mimeType: string;
  bytes: number;
}

export interface QuizAutoError {
  code: QuizAutoErrorCode;
  message: string;
}

/** One auto-answer result; stored in RAM and as `quiz-auto/records/{id}.json` (trace lives in `traces/{id}.json`). */
export interface QuizAutoRecord {
  /** `qa-<ms-base36>-<counter>`, unique. */
  id: string;
  /** Re-issued on every state change: `max(lastSeq + 1, Date.now())` (option A, 02 §5). */
  seq: number;
  status: QuizAutoStatus;
  capture: QuizAutoCaptureRef;
  answers: QuizAnswer[];
  skipped: SkippedQuestion[];
  mode: QuizAnswerMode | null;
  error: QuizAutoError | null;
  imageDeleted: boolean;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
}

export interface QuizAutoStats {
  enabled: boolean;
  queued: number;
  running: number;
  answered: number;
  incomplete: number;
  failed: number;
  stored: number;
  maxPending: number;
  historySize: number;
}

export interface QuizAutoListQuery {
  after?: number;
  limit: number;
  folder?: string;
  status?: QuizAutoStatus;
}

export interface QuizAutoPage {
  results: QuizAutoRecord[];
  cursor: number;
  hasMore: boolean;
}

export interface QuizAutoListResult extends QuizAutoPage {
  enabled: boolean;
  stats: QuizAutoStats;
}

/** One queued job: only ids/refs live in the RAM queue; the record itself is in the store. */
export interface QuizAutoJob {
  recordId: string;
  capture: QuizAutoCaptureRef;
}

/** What the auto-answer service needs from the capture trigger relay (CaptureTriggerQueue satisfies it). */
export interface QuizTriggerWindowPort {
  wasTriggeredWithin(ms: number): boolean;
  readonly batchIndex: number;
}

/** Write-through / hydrate port over object storage (`quiz-auto/records`, `quiz-auto/traces`). */
export interface QuizAutoRepository {
  putRecord(record: QuizAutoRecord): Promise<void>;
  putTrace(id: string, trace: QuizTrace): Promise<void>;
  getTrace(id: string): Promise<QuizTrace | null>;
  listRecords(): Promise<QuizAutoRecord[]>;
  /** Deletes record + trace; idempotent. */
  delete(id: string): Promise<void>;
}

export interface QuizAutoHydrateResult {
  loaded: number;
  interrupted: number;
  evicted: number;
}
