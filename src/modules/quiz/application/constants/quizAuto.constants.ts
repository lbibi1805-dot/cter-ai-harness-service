import type { QuizAutoConfig } from '../interfaces/quizAuto.interface';

/** QUIZ_AUTO_FOLDERS default when the trigger relay is off (Q1). */
export const QUIZ_AUTO_DEFAULT_FOLDER = 'ldb';

/** Defaults for every QUIZ_AUTO_* setting (04 §3); QUIZ_AUTO_ENABLED is on by default (Q2). */
export const DEFAULT_QUIZ_AUTO_CONFIG: Readonly<QuizAutoConfig> = {
  enabled: true,
  folders: [QUIZ_AUTO_DEFAULT_FOLDER],
  triggerWindowMs: 20_000,
  maxPending: 10,
  historySize: 100,
  ttlMs: 120 * 60_000,
  jobTimeoutMs: 120_000,
};

/** Inclusive bounds checked at startup (04 §3). */
export const QUIZ_AUTO_LIMITS = {
  triggerWindowMs: { min: 0, max: 120_000 },
  maxPending: { min: 1, max: 50 },
  historySize: { min: 10, max: 500 },
  ttlMinutes: { min: 5, max: 1_440 },
  jobTimeoutMs: { min: 10_000, max: 600_000 },
} as const;

/** At boot the server waits at most this long for the R2 hydrate, then serves from RAM and lets it finish. */
export const QUIZ_AUTO_HYDRATE_WAIT_MS = 3_000;

export const QUIZ_AUTO_LIST_DEFAULT_LIMIT = 20;
export const QUIZ_AUTO_LIST_MAX_LIMIT = 100;
