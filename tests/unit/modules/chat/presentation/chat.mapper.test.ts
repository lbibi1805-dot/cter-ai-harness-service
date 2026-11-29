import { describe, it, expect } from 'vitest';
import { randomUUID } from 'crypto';
import { toChatQuestion } from '../../../../../src/modules/chat/presentation/mappers/chat.mapper';
import { ValidationError } from '../../../../../src/shared/errors';

const base = { provider: 'gemini', question: 'vẽ ERD' };

describe('POST /api/chat — contextMode / replyToMessageId (planning 22/11 context v2 — 03 §4.1)', () => {
  it('absent = full: old clients and the extension send nothing new and get the old request', () => {
    const q = toChatQuestion({ ...base, conversationId: randomUUID() });
    expect(q.contextMode).toBeUndefined();
    expect(q.replyToMessageId).toBeUndefined();
  });

  it('reply needs a UUID replyToMessageId and a conversationId', () => {
    const conversationId = randomUUID();
    const target = randomUUID().toUpperCase();
    expect(toChatQuestion({ ...base, conversationId, contextMode: 'REPLY', replyToMessageId: target })).toMatchObject({ contextMode: 'reply', replyToMessageId: target.toLowerCase() });
    expect(toChatQuestion({ ...base, conversationId, contextMode: 'full', replyToMessageId: target })).toMatchObject({ contextMode: 'full' });
    for (const bad of [
      { ...base, conversationId, contextMode: 'reply' },
      { ...base, conversationId, contextMode: 'thread', replyToMessageId: target },
      { ...base, conversationId, contextMode: 'reply', replyToMessageId: 'T5' },
      { ...base, contextMode: 'reply', replyToMessageId: target },
    ]) expect(() => toChatQuestion(bad)).toThrow(ValidationError);
  });
});
