import { describe, it, expect } from 'vitest';
import { captureKey, isQuizAutoCandidate } from '../../../../src/modules/quiz';

const base = { folder: 'ldb', index: 1, name: '01-abc.png', mimeType: 'image/png' };
const rules = { folders: ['ldb'], triggerEnabled: false, triggerBatchIndex: 1 };

describe('quizAuto domain', () => {
  it('builds the capture key as folder/index/name', () => {
    expect(captureKey({ folder: 'ldb', index: 2, name: '03-x.jpg' })).toBe('ldb/2/03-x.jpg');
  });

  it('accepts PNG/JPEG in an allowlisted folder when the trigger relay is off', () => {
    expect(isQuizAutoCandidate(base, rules, false)).toBe(true);
    expect(isQuizAutoCandidate({ ...base, mimeType: 'image/jpeg' }, rules, false)).toBe(true);
    // With the trigger relay on, the trigger batch + window rules apply even with a matching folder/mime.
    expect(isQuizAutoCandidate(base, { ...rules, triggerEnabled: true, triggerBatchIndex: 9 }, false)).toBe(false);
    expect(isQuizAutoCandidate(base, { ...rules, triggerEnabled: true, triggerBatchIndex: 9 }, true)).toBe(false);
    expect(isQuizAutoCandidate(base, { ...rules, triggerEnabled: true, triggerBatchIndex: 1 }, false)).toBe(false);
  });

  it('rejects other folders and mime types (F2/F3)', () => {
    expect(isQuizAutoCandidate({ ...base, folder: 'bach' }, rules, true)).toBe(false);
    expect(isQuizAutoCandidate({ ...base, mimeType: 'image/webp' }, rules, true)).toBe(false);
    expect(isQuizAutoCandidate({ ...base, mimeType: 'image/gif' }, rules, true)).toBe(false);
    expect(isQuizAutoCandidate({ ...base, folder: 'ldb', index: 1, mimeType: 'image/png' }, { ...rules, folders: [] }, true)).toBe(false);
  });

  it('requires the trigger batch and a fresh trigger when the relay is on (F4)', () => {
    const triggerRules = { folders: ['ldb'], triggerEnabled: true, triggerBatchIndex: 1 };
    expect(isQuizAutoCandidate({ ...base, index: 2 }, triggerRules, true)).toBe(false);
    expect(isQuizAutoCandidate(base, triggerRules, false)).toBe(false);
    expect(isQuizAutoCandidate(base, triggerRules, true)).toBe(true);
  });
});
