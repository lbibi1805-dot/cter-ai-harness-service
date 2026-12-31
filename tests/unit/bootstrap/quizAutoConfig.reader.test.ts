import { describe, it, expect, afterEach } from 'vitest';
import { readQuizAutoConfig } from '../../../src/bootstrap/config/readers/quizAutoConfig.reader';
import { publicConfigView } from '../../../src/bootstrap/startup/configurationReport';
import { DEFAULT_QUIZ_AUTO_CONFIG, type QuizAutoConfig } from '../../../src/modules/quiz';
import type { AppConfig } from '../../../src/bootstrap/interfaces/appConfig.interface';

const NAMES = [
  'QUIZ_AUTO_ENABLED',
  'QUIZ_AUTO_FOLDERS',
  'QUIZ_AUTO_TRIGGER_WINDOW_MS',
  'QUIZ_AUTO_MAX_PENDING',
  'QUIZ_AUTO_HISTORY_SIZE',
  'QUIZ_AUTO_TTL_MINUTES',
  'QUIZ_AUTO_JOB_TIMEOUT_MS',
];

function env(values: Record<string, string>) {
  for (const name of NAMES) delete process.env[name];
  Object.assign(process.env, values);
}
afterEach(() => env({}));

describe('readQuizAutoConfig', () => {
  it('defaults: enabled, folder = ldb when the trigger relay is off, and the plan limits', () => {
    env({});
    expect(readQuizAutoConfig(false, 'ldb')).toEqual({
      enabled: true,
      folders: ['ldb'],
      triggerWindowMs: 20_000,
      maxPending: 10,
      historySize: 100,
      ttlMs: 120 * 60_000,
      jobTimeoutMs: 120_000,
    });
    expect(DEFAULT_QUIZ_AUTO_CONFIG).toMatchObject({ enabled: true, folders: ['ldb'], triggerWindowMs: 20_000, maxPending: 10, historySize: 100, jobTimeoutMs: 120_000 });
  });

  it('default folder follows CAPTURE_TRIGGER_FOLDER when the trigger relay is enabled', () => {
    env({});
    expect(readQuizAutoConfig(true, 'bach').folders).toEqual(['bach']);
    env({ QUIZ_AUTO_FOLDERS: 'LDB, Bách , ldb,' });
    expect(readQuizAutoConfig(true, 'bach').folders).toEqual(['ldb', 'bach']);
  });

  it('accepts 1/0 and true/false for QUIZ_AUTO_ENABLED', () => {
    for (const [raw, expected] of [['1', true], ['true', true], ['TRUE', true], ['0', false], ['false', false], ['False', false]] as const) {
      env({ QUIZ_AUTO_ENABLED: raw });
      expect(readQuizAutoConfig(false, 'ldb').enabled, raw).toBe(expected);
    }
  });

  it('reads and converts every limit', () => {
    env({
      QUIZ_AUTO_ENABLED: '0',
      QUIZ_AUTO_FOLDERS: 'ldb',
      QUIZ_AUTO_TRIGGER_WINDOW_MS: '0',
      QUIZ_AUTO_MAX_PENDING: '1',
      QUIZ_AUTO_HISTORY_SIZE: '10',
      QUIZ_AUTO_TTL_MINUTES: '5',
      QUIZ_AUTO_JOB_TIMEOUT_MS: '10000',
    });
    expect(readQuizAutoConfig(false, 'ldb')).toEqual({
      enabled: false,
      folders: ['ldb'],
      triggerWindowMs: 0,
      maxPending: 1,
      historySize: 10,
      ttlMs: 5 * 60_000,
      jobTimeoutMs: 10_000,
    });
    env({
      QUIZ_AUTO_TRIGGER_WINDOW_MS: '120000',
      QUIZ_AUTO_MAX_PENDING: '50',
      QUIZ_AUTO_HISTORY_SIZE: '500',
      QUIZ_AUTO_TTL_MINUTES: '1440',
      QUIZ_AUTO_JOB_TIMEOUT_MS: '600000',
    });
    expect(readQuizAutoConfig(false, 'ldb')).toMatchObject({
      triggerWindowMs: 120_000,
      maxPending: 50,
      historySize: 500,
      ttlMs: 1440 * 60_000,
      jobTimeoutMs: 600_000,
    });
  });

  it.each([
    ['QUIZ_AUTO_ENABLED', 'yes'],
    ['QUIZ_AUTO_FOLDERS', '!!!'],
    ['QUIZ_AUTO_FOLDERS', ' , '],
    ['QUIZ_AUTO_TRIGGER_WINDOW_MS', '-1'],
    ['QUIZ_AUTO_TRIGGER_WINDOW_MS', '120001'],
    ['QUIZ_AUTO_TRIGGER_WINDOW_MS', 'abc'],
    ['QUIZ_AUTO_MAX_PENDING', '0'],
    ['QUIZ_AUTO_MAX_PENDING', '51'],
    ['QUIZ_AUTO_HISTORY_SIZE', '9'],
    ['QUIZ_AUTO_HISTORY_SIZE', '501'],
    ['QUIZ_AUTO_TTL_MINUTES', '4'],
    ['QUIZ_AUTO_TTL_MINUTES', '1441'],
    ['QUIZ_AUTO_JOB_TIMEOUT_MS', '9999'],
    ['QUIZ_AUTO_JOB_TIMEOUT_MS', '600001'],
  ])('invalid %s=%s fails fast with ConfigurationError naming the env var', (name, value) => {
    env({ [name]: value });
    expect(() => readQuizAutoConfig(false, 'ldb')).toThrow(new RegExp(name));
  });

  it('configuration report lists the 7 QUIZ_AUTO_* values (flags and limits only)', () => {
    env({ QUIZ_AUTO_FOLDERS: 'ldb', QUIZ_AUTO_TTL_MINUTES: '90' });
    const quizAuto: QuizAutoConfig = readQuizAutoConfig(false, 'ldb');
    const view = publicConfigView({ quizAuto } as unknown as AppConfig);
    expect(view).toMatchObject({
      QUIZ_AUTO_ENABLED: true,
      QUIZ_AUTO_FOLDERS: 'ldb',
      QUIZ_AUTO_TRIGGER_WINDOW_MS: 20_000,
      QUIZ_AUTO_MAX_PENDING: 10,
      QUIZ_AUTO_HISTORY_SIZE: 100,
      QUIZ_AUTO_TTL_MINUTES: 90,
      QUIZ_AUTO_JOB_TIMEOUT_MS: 120_000,
    });
  });
});
