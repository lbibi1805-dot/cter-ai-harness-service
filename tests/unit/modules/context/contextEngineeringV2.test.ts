import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import { AIProvider, ModelCatalog, type PromptContent } from '../../../../src/modules/ai';
import { AnswerMode, type Answerer } from '../../../../src/modules/agent/domain';
import { ChatService } from '../../../../src/modules/chat';
import {
  ContextMode,
  DEFAULT_CONTEXT_SETTINGS,
  LedgerTrigger,
  createContextModule,
  parseLedger,
  type AuxCall,
  type AuxModel,
  type ContextManifest,
  type ContextModule,
  type ContextSettings,
} from '../../../../src/modules/context';
import { ConversationService, NeonConversationStore, type ConversationStore } from '../../../../src/modules/conversation-store';
import { ValidationError } from '../../../../src/shared/errors';
import { FakeObjectStorage } from '../../../support/countingAdapters';
import { PgliteSqlClient } from '../../../support/pgliteSqlClient';
import { buildTestAiConfig } from '../../../support/configFixture';

/**
 * Planning 22/11 context v2 end to end on PGlite (no Neon): Fact Ledger job → state block of the next prompt,
 * reply mode, manifest + offline replay, compaction that keeps the change of mind. The aux model is a fake that
 * returns scripted ledger ops — never a real model.
 */
class ScriptedAux implements AuxModel {
  readonly name = 'fake/aux';
  calls: AuxCall[] = [];
  /** Replies of the ledger job, in order (NOOP when empty). */
  ledgerReplies: string[] = [];
  summary = '🎯 Mục tiêu: ERD\n✅ Quyết định: Dùng PostgreSQL (T1)\n❓ Câu hỏi mở: —\n🔗 Artifact refs: (none)';
  async complete(call: AuxCall): Promise<string> {
    this.calls.push(call);
    if (call.system.includes('FACT LEDGER')) return this.ledgerReplies.shift() ?? '{"ops":[{"op":"NOOP"}]}';
    if (call.system.includes('compact')) return this.summary;
    return 'rewritten query';
  }
  ledgerCalls(): AuxCall[] {
    return this.calls.filter((c) => c.system.includes('FACT LEDGER'));
  }
}

const ADD_PG = '{"ops":[{"op":"ADD","key":"database","statement":"Dùng PostgreSQL","kind":"decision","source":"user","turn":1}]}';
const TO_MONGO = (turn: number) => `{"ops":[{"op":"SUPERSEDE","targetId":"F1","statement":"Dùng MongoDB, KHÔNG dùng PostgreSQL","source":"user","turn":${turn}}]}`;

function makeChat(store: ConversationStore, settings: ContextSettings = DEFAULT_CONTEXT_SETTINGS) {
  const conversations = new ConversationService(store, new FakeObjectStorage());
  const aux = new ScriptedAux();
  const context: ContextModule = createContextModule(
    { settings, aux: { provider: AIProvider.GEMINI, model: 'aux' }, timeouts: { imageNoteMs: 1000, imageNoteSyncMs: 1000, rewriteMs: 1000, compactMs: 1000 }, systemPrompt: 'STATIC SYSTEM' },
    { invocation: null as never, store, conversations, isProviderConfigured: () => true, auxModel: aux },
  );
  const seen: PromptContent[] = [];
  const answers: Answerer = {
    answer: async (req) => {
      seen.push(req.content);
      return { text: `answer ${seen.length}`, model: req.model, attempts: 1, contexts: [], mode: AnswerMode.SINGLE_SHOT };
    },
  };
  const chat = new ChatService(answers, new ModelCatalog(buildTestAiConfig()), { enabled: true, agentEnabled: false, isProviderConfigured: () => true, turns: context.turns });
  const ask = async (question: string, conversationId?: string, reply?: { contextMode?: ContextMode; replyToMessageId?: string }) => {
    const result = await chat.ask({
      provider: AIProvider.GEMINI, mode: AnswerMode.SINGLE_SHOT, content: { textContent: question, imageBuffers: [], history: [] }, includeTrace: false, stream: false,
      ...(conversationId ? { conversationId } : {}), ...(reply ?? {}),
    });
    await context.turns.idle();
    return result;
  };
  return { ask, seen, aux, context };
}

let pg: PgliteSqlClient;
let store: NeonConversationStore;
beforeAll(async () => { pg = new PgliteSqlClient(); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => {
  await pg.db.exec('DROP TABLE IF EXISTS artifacts; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS conversations;');
  store = new NeonConversationStore(pg);
}, 60_000); // PGlite boots its WASM on the first query

describe('Fact Ledger in the chat flow (04)', () => {
  it('T1 "dùng PostgreSQL" → T2 "không, dùng MongoDB" → T3 prompt states MongoDB as current and PostgreSQL as replaced', async () => {
    const c = makeChat(store);
    c.aux.ledgerReplies = [ADD_PG, TO_MONGO(2)];
    const id = (await c.ask('Hệ thống dùng PostgreSQL')).conversation!.conversationId;
    await c.ask('À không, bỏ PostgreSQL, dùng MongoDB', id);
    await c.ask('Vẽ ERD cho tôi', id);

    const tail = c.seen[2].jitContext!;
    expect(tail).toContain('### Hiện hành\n- [F2] (T2) database · decision: Dùng MongoDB, KHÔNG dùng PostgreSQL');
    expect(tail).toContain('- [F1] (T1) database: Dùng PostgreSQL → thay bởi F2 ở T2');
    expect(tail).toContain('[T3] = câu hỏi hiện tại');
    expect(c.seen[2].textContent).toBe('Vẽ ERD cho tôi');                      // the question itself is never rewritten
    // The ledger job saw the turn labels and the active facts.
    expect(c.aux.ledgerCalls()[1].text).toContain('- [F1] (T1) database · decision: Dùng PostgreSQL');
    expect(c.aux.ledgerCalls()[1].text).toContain('[T2] user: À không, bỏ PostgreSQL, dùng MongoDB');
    const snap = (await store.load(id, 50, 40))!;
    expect(snap.ledgerUptoSeq).toBe(6);
    expect(parseLedger(snap.ledger).facts.map((f) => [f.id, f.status])).toEqual([['F1', 'superseded'], ['F2', 'active']]);
  });

  it('a failed / junk aux reply never fails the answer and the turns are read again next time', async () => {
    const c = makeChat(store);
    c.aux.ledgerReplies = ['not json at all', ADD_PG];
    const id = (await c.ask('Hệ thống dùng PostgreSQL')).conversation!.conversationId;
    expect((await store.load(id, 50, 40))!.ledgerUptoSeq).toBe(2);           // junk = no ops, the turn is read
    const r = await c.ask('thêm', id);
    expect(r.answer.text).toBe('answer 2');
    expect(c.aux.ledgerCalls()[1].text).not.toContain('[T1]');               // only the unread turn is sent
  });

  it('CONTEXT_LEDGER_TRIGGER=cue: no aux call without a change cue; pending turns are sent together once one appears', async () => {
    const c = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, ledger: { ...DEFAULT_CONTEXT_SETTINGS.ledger, trigger: LedgerTrigger.CUE } });
    const id = (await c.ask('mutex là gì')).conversation!.conversationId;
    expect(c.aux.ledgerCalls()).toHaveLength(0);
    await c.ask('Hệ thống dùng PostgreSQL', id);
    expect(c.aux.ledgerCalls()).toHaveLength(1);
    expect(c.aux.ledgerCalls()[0].text).toContain('[T1] user: mutex là gì');
    expect(c.aux.ledgerCalls()[0].text).toContain('[T2] user: Hệ thống dùng PostgreSQL');
  });

  it('CONTEXT_LEDGER_ENABLED=false: no job, no state facts', async () => {
    const c = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, ledger: { ...DEFAULT_CONTEXT_SETTINGS.ledger, enabled: false } });
    c.aux.ledgerReplies = [ADD_PG];
    const id = (await c.ask('Hệ thống dùng PostgreSQL')).conversation!.conversationId;
    await c.ask('tiếp', id);
    expect(c.aux.ledgerCalls()).toHaveLength(0);
    expect(c.seen[1].jitContext).not.toContain('CONVERSATION STATE');
  });

  it('compaction gets the ledger as authoritative and a summary that still states the old choice gets the 🔄 change appended', async () => {
    const c = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, compactMaxTurns: 3, keepRecentTurns: 1 });
    c.aux.ledgerReplies = [ADD_PG, TO_MONGO(2)];
    const id = (await c.ask('Hệ thống dùng PostgreSQL')).conversation!.conversationId;
    await c.ask('không, dùng MongoDB', id);
    await c.ask('câu 3', id);
    await c.ask('câu 4', id);
    const compact = c.aux.calls.find((call) => call.system.includes('compact'))!;
    expect(compact.text).toContain('LEDGER (authoritative):\n- [F2] (T2) database · decision: Dùng MongoDB, KHÔNG dùng PostgreSQL');
    expect(compact.text).toContain('[T1] user: Hệ thống dùng PostgreSQL');
    const summary = (await store.load(id, 50, 40))!.summary!;
    expect(summary).toContain('🔄 Đã thay đổi (bổ sung từ ledger)\n- (T1→T2) Dùng PostgreSQL → Dùng MongoDB, KHÔNG dùng PostgreSQL');
  });
});

describe('two context modes (03)', () => {
  it('no contextMode = full (as before); reply to T1 = only T1 in history, the ledger still there; links stored', async () => {
    const c = makeChat(store);
    c.aux.ledgerReplies = [ADD_PG];
    const t1 = await c.ask('Hệ thống dùng PostgreSQL');
    const id = t1.conversation!.conversationId;
    expect(t1.conversation!.userMessageId).toMatch(/^[0-9a-f-]{36}$/);
    await c.ask('OAuth là gì', id);
    expect(c.seen[1].history).toHaveLength(2);

    const t3 = await c.ask('vẽ ERD', id, { contextMode: ContextMode.REPLY, replyToMessageId: t1.conversation!.messageId });
    expect(c.seen[2].history!.map((t) => t.text)).toEqual(['[T1] Hệ thống dùng PostgreSQL', '[T1] answer 1']);
    expect(c.seen[2].jitContext).toContain('[F1] (T1) database');
    expect(c.seen[2].jitContext).toContain('[T3] = câu hỏi hiện tại');

    const detail = (await store.findActive(id, 50))!;
    const user3 = detail.messages.find((m) => m.id === t3.conversation!.userMessageId)!;
    expect(user3).toMatchObject({ replyToMessageId: t1.conversation!.messageId, contextMode: 'reply' });
    expect(detail.messages[0].contextMode).toBe('full');

    // T4 replies to T3: the chain follows T3's own link back to T1, T2 stays out.
    await c.ask('thêm bảng user', id, { contextMode: ContextMode.REPLY, replyToMessageId: t3.conversation!.messageId });
    expect(c.seen[3].history!.map((t) => t.text)).toEqual(['[T1] Hệ thống dùng PostgreSQL', '[T1] answer 1', '[T3] vẽ ERD', '[T3] answer 3']);
  });

  it('replyToMessageId of another conversation ⇒ ValidationError (400), nothing of it leaks', async () => {
    const c = makeChat(store);
    const other = await c.ask('bí mật của hội thoại khác');
    const mine = (await c.ask('xin chào')).conversation!.conversationId;
    await expect(c.ask('hỏi', mine, { contextMode: ContextMode.REPLY, replyToMessageId: other.conversation!.messageId })).rejects.toBeInstanceOf(ValidationError);
    await expect(c.ask('hỏi', mine, { contextMode: ContextMode.REPLY, replyToMessageId: randomUUID() })).rejects.toThrow('not a message of this conversation');
    expect(c.seen.some((p) => p.history?.some((t) => t.text.includes('bí mật')) && p.textContent === 'hỏi')).toBe(false);
  });

  it('an ancestor older than the snapshot window (already summarized) is loaded by id, verbatim', async () => {
    const c = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, maxLoadMessages: 2 });
    const t1 = await c.ask('chủ đề A gốc');
    const id = t1.conversation!.conversationId;
    for (let i = 2; i <= 4; i++) await c.ask(`chủ đề khác ${i}`, id);
    await c.ask('tiếp A', id, { contextMode: ContextMode.REPLY, replyToMessageId: t1.conversation!.messageId });
    expect(c.seen.at(-1)!.history!.map((t) => t.text)).toEqual(['[T1] chủ đề A gốc', '[T1] answer 1']);
  });

  it('CONTEXT_REPLY_ENABLED=false: a reply is answered like full, the link is still validated and stored', async () => {
    const c = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, reply: { enabled: false, maxDepth: 8 } });
    const t1 = await c.ask('A');
    const id = t1.conversation!.conversationId;
    await c.ask('B', id);
    const t3 = await c.ask('C', id, { contextMode: ContextMode.REPLY, replyToMessageId: t1.conversation!.messageId });
    expect(c.seen[2].history).toHaveLength(4);
    const user3 = (await store.findActive(id, 50))!.messages.find((m) => m.id === t3.conversation!.userMessageId)!;
    expect(user3).toMatchObject({ replyToMessageId: t1.conversation!.messageId, contextMode: 'full' });
  });
});

describe('context manifest + offline replay (P2.5)', () => {
  it('every answer stores a manifest; the replay rebuilds the same prompt (hash match), in both modes', async () => {
    const c = makeChat(store);
    c.aux.ledgerReplies = [ADD_PG, TO_MONGO(2)];
    const t1 = await c.ask('Hệ thống dùng PostgreSQL');
    const id = t1.conversation!.conversationId;
    await c.ask('không, dùng MongoDB', id);
    const t3 = await c.ask('Vẽ ERD', id);
    const t4 = await c.ask('chi tiết bảng', id, { contextMode: ContextMode.REPLY, replyToMessageId: t1.conversation!.messageId });
    await c.ask('thêm', id);                                                   // the ledger and messages move on after T3

    const detail = (await store.findActive(id, 50))!;
    const manifest = detail.messages.find((m) => m.id === t3.conversation!.messageId)!.contextManifest as ContextManifest;
    expect(manifest).toMatchObject({ v: 1, mode: 'full', turn: 3, prefixHash: c.context.promptVersion, ledger: { uptoSeq: 4, activeIds: ['F2'], changedIds: ['F1'] } });
    expect(detail.messages.find((m) => m.id === t3.conversation!.userMessageId)!.contextManifest).toBeNull();

    const replay3 = await c.context.replay.replay(id, t3.conversation!.messageId);
    expect(replay3).toMatchObject({ turn: 3, mode: 'full', match: true });
    expect(replay3.prompt.tail).toContain('[F2] (T2) database');
    const replay4 = await c.context.replay.replay(id, t4.conversation!.messageId);
    expect(replay4).toMatchObject({ mode: 'reply', match: true });
    expect(replay4.prompt.history.map((t) => t.text)).toEqual(['[T1] Hệ thống dùng PostgreSQL', '[T1] answer 1']);
  });

  it('CONTEXT_MANIFEST_ENABLED=false: nothing stored, the replay says why', async () => {
    const c = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, manifestEnabled: false });
    const id = (await c.ask('a')).conversation!.conversationId;
    const t2 = await c.ask('b', id);
    await expect(c.context.replay.replay(id, t2.conversation!.messageId)).rejects.toThrow('no context manifest');
  });
});
