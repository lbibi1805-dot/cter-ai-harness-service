import { describe, it, expect } from 'vitest';
import { buildReplyChain } from '../../../../src/modules/context';
import { MessageKind, MessageRole, type StoredMessage } from '../../../../src/modules/conversation-store';

/** Turn t = user seq 2t-1 (`u{t}`) + assistant seq 2t (`a{t}`); `replies[t]` = the id the user of turn t replied to. */
function convo(turns: number, replies: Record<number, string> = {}): StoredMessage[] {
  return Array.from({ length: turns }, (_, i) => i + 1).flatMap((t) => [
    { id: `u${t}`, seq: 2 * t - 1, role: MessageRole.USER, kind: MessageKind.CHAT, text: `q${t}`, ...(replies[t] ? { replyToMessageId: replies[t] } : {}) },
    { id: `a${t}`, seq: 2 * t, role: MessageRole.ASSISTANT, kind: MessageKind.CHAT, text: `a${t}` },
  ]);
}

const ids = (r: { messages: StoredMessage[] }) => r.messages.map((m) => m.id);

describe('reply chain (03 §3)', () => {
  it('T6 replies to T5 which replied to T1: chain = T1 + T5 (T3 outside), oldest first, both messages per turn', () => {
    const pool = convo(5, { 5: 'a1' });
    const result = buildReplyChain(pool, 'a5', 8);
    expect(ids(result)).toEqual(['u1', 'a1', 'u5', 'a5']);
    expect(result).toMatchObject({ depth: 2, missingId: null, cycle: false });
  });

  it('replying to a user message keeps its answer too', () => {
    expect(ids(buildReplyChain(convo(3), 'u2', 8))).toEqual(['u2', 'a2']);
  });

  it('stops at CONTEXT_REPLY_MAX_DEPTH turns', () => {
    const pool = convo(5, { 2: 'a1', 3: 'a2', 4: 'a3', 5: 'a4' });
    const result = buildReplyChain(pool, 'a5', 2);
    expect(ids(result)).toEqual(['u4', 'a4', 'u5', 'a5']);
    expect(result.depth).toBe(2);
  });

  it('a loop is cut (visited turns), never infinite', () => {
    const pool = convo(2, { 1: 'a2', 2: 'a1' });
    const result = buildReplyChain(pool, 'a2', 8);
    expect(result.cycle).toBe(true);
    expect(ids(result)).toEqual(['u1', 'a1', 'u2', 'a2']);
  });

  it('an ancestor outside the pool is reported as missing (the caller loads it and runs again)', () => {
    const pool = convo(5, { 5: 'a1' }).filter((m) => m.seq > 2);
    const result = buildReplyChain(pool, 'a5', 8);
    expect(result.missingId).toBe('a1');
    expect(ids(result)).toEqual(['u5', 'a5']);
    expect(buildReplyChain([], 'zz', 8)).toMatchObject({ missingId: 'zz', depth: 0, messages: [] });
  });
});
