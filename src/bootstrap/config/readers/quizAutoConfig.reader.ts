import { normalizeFolder } from '../../../modules/capture';
import {
  DEFAULT_QUIZ_AUTO_CONFIG,
  QUIZ_AUTO_DEFAULT_FOLDER,
  QUIZ_AUTO_LIMITS,
  type QuizAutoConfig,
} from '../../../modules/quiz';
import { readInt, readOptionalString } from '../../../shared/config/env';
import { ConfigurationError, errorMessage } from '../../../shared/errors';

const MS_PER_MINUTE = 60_000;

function inRange(name: string, value: number, min: number, max: number): number {
  if (value < min || value > max) throw new ConfigurationError(`${name} must be between ${min} and ${max}, got ${value}`);
  return value;
}

/** 1/0 and true/false both accepted (same as the capture reader). */
function readFlag(name: string, fallback: boolean): boolean {
  const raw = readOptionalString(name)?.toLowerCase();
  if (raw === undefined) return fallback;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  throw new ConfigurationError(`${name} must be 1/0 or true/false, got "${raw}"`);
}

/**
 * `QUIZ_AUTO_*` (planning-30122026-ldb-capture-quiz-answer 04 §3): auto-answer capture uploads with the
 * existing quiz pipeline. On by default (Q2); every value is validated at startup so a typo fails fast.
 * No storage env: records/traces go to the app bucket prefix `quiz-auto/`. No secret is read here.
 */
export function readQuizAutoConfig(captureTriggerEnabled: boolean, triggerFolder: string): QuizAutoConfig {
  const enabled = readFlag('QUIZ_AUTO_ENABLED', DEFAULT_QUIZ_AUTO_CONFIG.enabled);
  const defaultFolder = captureTriggerEnabled ? triggerFolder : QUIZ_AUTO_DEFAULT_FOLDER;
  const rawFolders = readOptionalString('QUIZ_AUTO_FOLDERS');
  let folders: string[];
  if (rawFolders === undefined) {
    folders = [defaultFolder];
  } else {
    const parts = rawFolders.split(',').map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0) throw new ConfigurationError('QUIZ_AUTO_FOLDERS must list at least one folder');
    folders = [];
    for (const part of parts) {
      let normalized: string;
      try {
        normalized = normalizeFolder(part);
      } catch (err) {
        throw new ConfigurationError(`QUIZ_AUTO_FOLDERS: ${errorMessage(err)}`);
      }
      if (!folders.includes(normalized)) folders.push(normalized);
    }
  }
  const limits = QUIZ_AUTO_LIMITS;
  return {
    enabled,
    folders,
    triggerWindowMs: inRange(
      'QUIZ_AUTO_TRIGGER_WINDOW_MS',
      readInt('QUIZ_AUTO_TRIGGER_WINDOW_MS', DEFAULT_QUIZ_AUTO_CONFIG.triggerWindowMs),
      limits.triggerWindowMs.min,
      limits.triggerWindowMs.max,
    ),
    maxPending: inRange(
      'QUIZ_AUTO_MAX_PENDING',
      readInt('QUIZ_AUTO_MAX_PENDING', DEFAULT_QUIZ_AUTO_CONFIG.maxPending),
      limits.maxPending.min,
      limits.maxPending.max,
    ),
    historySize: inRange(
      'QUIZ_AUTO_HISTORY_SIZE',
      readInt('QUIZ_AUTO_HISTORY_SIZE', DEFAULT_QUIZ_AUTO_CONFIG.historySize),
      limits.historySize.min,
      limits.historySize.max,
    ),
    ttlMs: inRange(
      'QUIZ_AUTO_TTL_MINUTES',
      readInt('QUIZ_AUTO_TTL_MINUTES', DEFAULT_QUIZ_AUTO_CONFIG.ttlMs / MS_PER_MINUTE),
      limits.ttlMinutes.min,
      limits.ttlMinutes.max,
    ) * MS_PER_MINUTE,
    jobTimeoutMs: inRange(
      'QUIZ_AUTO_JOB_TIMEOUT_MS',
      readInt('QUIZ_AUTO_JOB_TIMEOUT_MS', DEFAULT_QUIZ_AUTO_CONFIG.jobTimeoutMs),
      limits.jobTimeoutMs.min,
      limits.jobTimeoutMs.max,
    ),
  };
}
