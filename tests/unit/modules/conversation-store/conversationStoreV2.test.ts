import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import {
  ContextMode,
  InMemoryConversationStore,
  MessageKind,
  MessageRole,
  NeonConversationStore,
  type ConversationStore,
  type NewMessage,
} from '../../../../src/modules/conversation-store';
import { PgliteSqlClient } from '../../../support/pgliteSqlClient';

/** Migration 010 (planning 22/11 context v2): reply link, context mode, manifest, Fact Ledger — same contract for both stores. */
function pair(user: string, extra: Partial<NewMessage> = {}, assistantExtra: Partial<NewMessage> = {}): NewMessage[] {
  return [
    { id: randomUUID(), role: MessageRole.USER, kind: MessageKind.CHAT, text: user, ...extra },
    { id: randomUUID(), role: MessageRole.ASSISTANT, kind: MessageKind.CHAT, text: `re ${user}`, ...assistantExtra },
  ];
}

let pg: PgliteSqlClient;
beforeAll(async () => { pg = new PgliteSqlClient(); });
afterAll(async () => { await pg.close(); });

const stores: [string, () => Promise<ConversationStore>][] = [
  ['NeonConversationStore (PGlite)', async () => {
    await pg.db.exec('DROP TABLE IF EXISTS artifacts; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS conversations;');
    return new NeonConversationStore(pg);
  }],
  ['InMemoryConversationStore', async () => new InMemoryConversationStore()],
];

describe.each(stores)('ConversationStore v2 contract: %s', (_name, make) => {
  let store: ConversationStore;
  beforeEach(async () => { store = await make(); }, 60_000);

  it('a new conversation has the default ledger; saveLedger is optimistic on ledger_upto_seq', async () => {
    const id = randomUUID();
    await store.recordTurn({ conversationId: id, title: 'q', messages: pair('q1'), artifacts: [] });
    const snap = (await store.load(id, 50, 40))!;
    expect(snap.ledgerUptoSeq).toBe(0);
    expect([null, { v: 1, facts: [] }]).toContainEqual(snap.ledger);
    const ledger = { v: 1, nextId: 2, facts: [{ id: 'F1', key: 'db', statement: 'PG', kind: 'decision', source: 'user', turn: 1, seq: 1, status: 'active' }], archived: [] };
    expect(await store.saveLedger(id, ledger, 2, 0)).toBe(true);
    expect(await store.saveLedger(id, { v: 1, facts: [] }, 4, 0)).toBe(false);   // another job moved it first
    expect((await store.load(id, 50, 40))!).toMatchObject({ ledger, ledgerUptoSeq: 2 });
    expect(await store.saveLedger(randomUUID(), ledger, 2, 0)).toBe(false);
  });

  it('reply link + context mode + manifest round-trip; a link to another conversation is dropped', async () => {
    const id = randomUUID();
    const other = randomUUID();
    const first = pair('q1');
    await store.recordTurn({ conversationId: id, title: 'q', messages: first, artifacts: [] });
    const foreign = pair('x');
    await store.recordTurn({ conversationId: other, title: 'x', messages: foreign, artifacts: [] });
    const manifest = { v: 1, promptHash: 'abc' };
    await store.recordTurn({ conversationId: id, title: 'q', artifacts: [], messages: pair('q2', { replyToMessageId: first[1].id, contextMode: ContextMode.REPLY }, { contextMode: ContextMode.REPLY, contextManifest: manifest }) });
    await store.recordTurn({ conversationId: id, title: 'q', artifacts: [], messages: pair('q3', { replyToMessageId: foreign[1].id }) });

    const snap = (await store.load(id, 50, 40))!;
    expect(snap.messages.map((m) => m.replyToMessageId ?? null)).toEqual([null, null, first[1].id, null, null, null]);
    const detail = (await store.findActive(id, 50))!;
    expect(detail.messages.map((m) => m.contextMode)).toEqual(['full', 'full', 'reply', 'reply', 'full', 'full']);
    expect(detail.messages[3].contextManifest).toEqual(manifest);
    expect(detail.messages[0].contextManifest).toBeNull();
  });

  it('loadMessagesByIds returns the asked messages with their turn partner, never another conversation\'s', async () => {
    const id = randomUUID();
    const turns = [pair('q1'), pair('q2'), pair('q3')];
    for (const messages of turns) await store.recordTurn({ conversationId: id, title: 'q', messages, artifacts: [] });
    const other = randomUUID();
    const foreign = pair('secret');
    await store.recordTurn({ conversationId: other, title: 's', messages: foreign, artifacts: [] });

    const loaded = await store.loadMessagesByIds(id, [turns[1][1].id, foreign[0].id]);
    expect(loaded.map((m) => [m.seq, m.text])).toEqual([[3, 'q2'], [4, 're q2']]);
    expect(await store.loadMessagesByIds(id, [])).toEqual([]);
    expect(await store.loadMessagesByIds(randomUUID(), [turns[0][0].id])).toEqual([]);
  });
});
