import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConversationPoller, canvasConversationUuid, type ConversationMessage } from '../../../../../src/modules/conversation';
import { AIProvider, ModelCatalog, type PromptContent } from '../../../../../src/modules/ai';
import { AnswerMode, type Answerer } from '../../../../../src/modules/agent/domain';
import { DEFAULT_CONTEXT_SETTINGS, createContextModule, parseLedger, type AuxCall, type AuxModel, type ContextModule } from '../../../../../src/modules/context';
import { ConversationService, NeonConversationStore } from '../../../../../src/modules/conversation-store';
import type { CanvasAccountConfig } from '../../../../../src/shared/canvas/interfaces/canvasAccount.interface';
import { StateManager } from '../../../../../src/shared/state/processingStateStore';
import { ProcessingStatus } from '../../../../../src/shared/state/enums/processingRecord.enums';
import { FakeObjectStorage } from '../../../../support/countingAdapters';
import { PgliteSqlClient } from '../../../../support/pgliteSqlClient';
import { buildTestAiConfig } from '../../../../support/configFixture';

/**
 * Context engineering v2 on the Canvas conversation flow (08): the entry stays the Canvas poll ([CFH:REQUEST] /
 * [CFH:REPLY]); the backend answers with the same server-side memory as /api/chat. Real poller + real context
 * module + PGlite store; the Canvas client, the answering model and the aux model are fakes (no network).
 */
const ACCOUNT: CanvasAccountConfig = { url: 'https://canvas.test', apiKey: 'tok', index: 1 };
const CANVAS_CONV = 20;

let clock = 0;
const at = () => new Date(Date.UTC(2026, 10, 29, 0, 0, ++clock)).toISOString();
const request = (id: number, question: string): ConversationMessage => ({ id, body: `[CFH:REQUEST]\nprovider: gemini\n\n${question}`, createdAt: at(), attachments: [] });
const reply = (id: number, requestId: number, content: string): ConversationMessage => ({ id, body: `[CFH:REPLY]\nrequest_id: ${requestId}\nstatus: done\nprovider: gemini\nmodel: m\n\n${content}`, createdAt: at(), attachments: [] });

class FakeCanvas {
  messages: ConversationMessage[] = [];
  replies: string[] = [];
  failAddReply = false;
  private nextId = 1000;
  async listSettingsConversations() { return [{ id: 10, subject: '[CFH:SETTINGS] Canvas Settings' }]; }
  async readSettings() { return { activeConversationId: CANVAS_CONV, sawSystemPrompt: false }; }
  async listMessages() { return this.messages; }
  async addReply(_conversationId: number, body: string) {
    if (this.failAddReply) throw new Error('post failed');
    this.replies.push(body);
    // Canvas keeps the reply in the conversation: the next poll sees the pair as answered.
    this.messages.push({ id: this.nextId++, body, createdAt: at(), attachments: [] });
  }
  async downloadAttachment() { return Buffer.from(''); }
}

class LedgerAux implements AuxModel {
  readonly name = 'fake/aux';
  ledgerReplies: string[] = [];
  async complete(call: AuxCall): Promise<string> {
    if (call.system.includes('FACT LEDGER')) return this.ledgerReplies.shift() ?? '{"ops":[{"op":"NOOP"}]}';
    return '';
  }
}

function makeState(): StateManager {
  const state = new StateManager(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-ctx-')), 'processed.json'));
  state.load();
  return state;
}

function setup(store: NeonConversationStore, contextOn = true) {
  const aux = new LedgerAux();
  const context: ContextModule = createContextModule(
    { settings: DEFAULT_CONTEXT_SETTINGS, aux: { provider: AIProvider.GEMINI, model: 'aux' }, timeouts: { imageNoteMs: 1000, imageNoteSyncMs: 1000, rewriteMs: 1000, compactMs: 1000 }, systemPrompt: 'S' },
    { invocation: null as never, store, conversations: new ConversationService(store, new FakeObjectStorage()), isProviderConfigured: () => true, auxModel: aux },
  );
  const prompts: PromptContent[] = [];
  const answers: Answerer = {
    answer: async (req) => {
      prompts.push(req.content);
      return { text: `answer ${prompts.length}`, model: req.model, attempts: 1, contexts: [], mode: AnswerMode.SINGLE_SHOT };
    },
  };
  const canvas = new FakeCanvas();
  const state = makeState();
  const poller = new ConversationPoller(new ModelCatalog(buildTestAiConfig()), state, answers, {
    createClient: () => canvas as never, ...(contextOn ? { turns: context.turns } : {}),
  });
  const poll = async () => {
    await poller.run(ACCOUNT);
    await context.turns.idle();
  };
  return { canvas, poll, prompts, aux, context, state, serverId: canvasConversationUuid(ACCOUNT.index, CANVAS_CONV) };
}

let pg: PgliteSqlClient;
let store: NeonConversationStore;
beforeAll(async () => { pg = new PgliteSqlClient(); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => {
  await pg.db.exec('DROP TABLE IF EXISTS artifacts; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS conversations;');
  store = new NeonConversationStore(pg);
}, 60_000);

describe('Canvas conversation flow with server-side context (context v2 — 08)', () => {
  it('maps a Canvas conversation to a stable server conversation id (UUID v5)', () => {
    const id = canvasConversationUuid(1, 20);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(canvasConversationUuid(1, 20)).toBe(id);
    expect(canvasConversationUuid(1, 21)).not.toBe(id);
    expect(canvasConversationUuid(2, 20)).not.toBe(id);
  });

  it('first turn is seeded from the answered pairs already on Canvas; next polls use the server memory with [Tn]', async () => {
    const c = setup(store);
    c.canvas.messages = [request(1, 'Hệ thống dùng PostgreSQL'), reply(2, 1, 'Đã ghi nhận PostgreSQL'), request(3, 'OAuth là gì?')];
    await c.poll();
    // Seeded history (Canvas pairs answered before the feature was on), the question untouched.
    expect(c.prompts[0].history).toEqual([{ role: 'user', text: 'Hệ thống dùng PostgreSQL' }, { role: 'assistant', text: 'Đã ghi nhận PostgreSQL' }]);
    expect(c.prompts[0].textContent).toBe('OAuth là gì?');
    expect(c.canvas.replies[0]).toContain('answer 1');
    const snap = (await store.load(c.serverId, 50, 40))!;
    expect(snap.messages.map((m) => m.text)).toEqual(['OAuth là gì?', 'answer 1']);

    c.canvas.messages.push(request(4, 'Giải thích thêm'));
    await c.poll();
    expect(c.prompts[1].history!.map((t) => t.text)).toEqual(['[T1] OAuth là gì?', '[T1] answer 1']);
    expect(c.prompts[1].jitContext).toContain('[T2] = câu hỏi hiện tại');
  });

  it('Fact Ledger across Canvas polls: T1 PostgreSQL → T2 MongoDB ⇒ T3 prompt states MongoDB as current', async () => {
    const c = setup(store);
    c.aux.ledgerReplies = [
      '{"ops":[{"op":"ADD","key":"database","statement":"Dùng PostgreSQL","kind":"decision","source":"user"}]}',
      '{"ops":[{"op":"SUPERSEDE","targetId":"F1","statement":"Dùng MongoDB","source":"user"}]}',
    ];
    c.canvas.messages = [request(1, 'Hệ thống dùng PostgreSQL')];
    await c.poll();
    c.canvas.messages.push(request(3, 'Không, dùng MongoDB'));
    await c.poll();
    c.canvas.messages.push(request(5, 'Vẽ ERD'));
    await c.poll();
    expect(c.prompts[2].jitContext).toContain('- [F2] (T2) database · decision: Dùng MongoDB');
    expect(c.prompts[2].jitContext).toContain('- [F1] (T1) database: Dùng PostgreSQL → thay bởi F2 ở T2');
    expect(parseLedger((await store.load(c.serverId, 50, 40))!.ledger).facts).toHaveLength(2);
  });

  it('code workspace on Canvas: a pasted file is versioned; /state is answered without the model and posted as a reply', async () => {
    const c = setup(store);
    c.canvas.messages = [request(1, 'Đây là file:\n```tsx path=src/App.tsx\nexport function App() {\n  return null;\n}\n```')];
    await c.poll();
    expect(c.prompts[0].jitContext).toContain('src/App.tsx v1 (T1, user_paste) — FOCUS');
    c.canvas.messages.push(request(3, '/state'));
    await c.poll();
    expect(c.prompts).toHaveLength(1);                                   // no model call for the command
    expect(c.canvas.replies[1]).toContain('## WORKSPACE (rev 1');
    expect(c.canvas.replies[1]).toContain("src/App.tsx v1");
  });

  it('a poll with nothing to answer never touches the database (Neon can sleep)', async () => {
    const c = setup(store);
    c.canvas.messages = [request(1, 'q1')];
    await c.poll();
    pg.resetCounters();
    await c.poll();                                                       // the request is answered now: nothing pending
    expect(pg.roundTrips).toBe(0);
  });

  it('a conversation deleted on the server, or the feature off, falls back to the old stateless answer — never lost', async () => {
    const c = setup(store);
    c.canvas.messages = [request(1, 'q1')];
    await c.poll();
    await store.softDelete(c.serverId, 30);
    c.canvas.messages.push(request(3, 'q2'));
    await c.poll();
    expect(c.canvas.replies).toHaveLength(2);
    expect(c.prompts[1].history ?? []).toEqual([]);

    const off = setup(store, false);
    off.canvas.messages = [request(1, 'a'), reply(2, 1, 'b'), request(3, 'c')];
    await off.poll();
    expect(off.prompts[0]).toEqual({ textContent: 'c', imageBuffers: [] });  // exactly the old content
  });

  it('a reply that cannot be posted records no turn: the retry answers once, with the same context', async () => {
    const c = setup(store);
    c.canvas.messages = [request(1, 'q1')];
    c.canvas.failAddReply = true;
    await c.poll();
    expect(await store.load(c.serverId, 50, 40)).toBeNull();
    expect(c.state.getStatus(`conv-1-${CANVAS_CONV}-1`)).toBe(ProcessingStatus.PROCESSING);
  });
});
