import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { AIProvider, ModelCatalog, type PromptContent } from '../../../../src/modules/ai';
import { AgentToolName, AnswerMode, ModelTurnKind, type Answerer, type AnswerRequest, type ModelTurn, type ToolCallingModel, type ToolOutput } from '../../../../src/modules/agent/domain';
import { AgentRunner } from '../../../../src/modules/agent/application/agentRunner.service';
import { ChatService } from '../../../../src/modules/chat';
import {
  AttemptResult,
  BugStatus,
  ContextMode,
  DEFAULT_CONTEXT_SETTINGS,
  createContextModule,
  parseLedger,
  parseWorkspace,
  type AuxCall,
  type AuxModel,
  type ContextManifest,
  type ContextModule,
  type ContextSettings,
} from '../../../../src/modules/context';
import { ArtifactKind, ConversationService, NeonConversationStore } from '../../../../src/modules/conversation-store';
import { FakeObjectStorage } from '../../../support/countingAdapters';
import { PgliteSqlClient } from '../../../support/pgliteSqlClient';
import { buildTestAiConfig } from '../../../support/configFixture';

/**
 * Planning 22/11 context v2 — coding round (07): code workspace end to end on PGlite with the REAL AgentRunner driven
 * by a scripted tool-calling model (no network, no real model). Scenarios E1–E9 of 07 §7 plus the workspace commands.
 */
const CART = `import { useCart } from '../hooks/useCart';

export function Cart({ items }: { items: string[] }) {
  const { remove } = useCart();
  return <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul>;
}`;
const fence = (info: string, code: string) => `\`\`\`${info}\n${code}\n\`\`\``;
const PROMPTS: Record<string, string> = {
  'skill.code.guide': '## CODE GUIDE MODE (test)', 'skill.code.debug': '## DEBUG LOOP (test)', 'skill.code.review': '## CODE REVIEW (test)', 'domain.react': '## REACT RULES (test)',
};

class ScriptedAux implements AuxModel {
  readonly name = 'fake/aux';
  ledgerReplies: string[] = [];
  delayMs = 0;
  async complete(call: AuxCall): Promise<string> {
    if (call.system.includes('FACT LEDGER')) {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      return this.ledgerReplies.shift() ?? '{"ops":[{"op":"NOOP"}]}';
    }
    if (call.system.includes('compact')) return '🎯 Mục tiêu: giỏ hàng\n✅ Quyết định: —\n🔗 Artifact refs: —';
    return '';
  }
}

type Script = Array<ModelTurn | ((outputs: ToolOutput[]) => ModelTurn)>;
const call = (name: AgentToolName, args: Record<string, unknown>): ModelTurn => ({ kind: ModelTurnKind.TOOL_CALLS, calls: [{ id: `c-${name}-${Math.random()}`, name, arguments: JSON.stringify(args) }], usage: { inputTokens: 1, outputTokens: 1 } });
const final = (text: string): ModelTurn => ({ kind: ModelTurnKind.FINAL, text, usage: { inputTokens: 1, outputTokens: 1 } });

function makeChat(store: NeonConversationStore, settings: ContextSettings = DEFAULT_CONTEXT_SETTINGS) {
  const aux = new ScriptedAux();
  const context: ContextModule = createContextModule(
    { settings, aux: { provider: AIProvider.OPENAI, model: 'aux' }, timeouts: { imageNoteMs: 1000, imageNoteSyncMs: 1000, rewriteMs: 1000, compactMs: 1000 }, systemPrompt: 'S' },
    { invocation: null as never, store, conversations: new ConversationService(store, new FakeObjectStorage()), isProviderConfigured: () => true, auxModel: aux, codePrompts: (id) => PROMPTS[id] ?? null },
  );
  const requests: AnswerRequest[] = [];
  const toolOutputs: ToolOutput[][] = [];
  let script: Script = [];
  let singleShot: string[] = [];
  const answers: Answerer = {
    answer: async (req) => {
      requests.push(req);
      if (req.mode !== AnswerMode.AGENT) return { text: singleShot.shift() ?? 'ok', model: req.model, attempts: 1, contexts: [], mode: AnswerMode.SINGLE_SHOT };
      const model: ToolCallingModel = {
        model: 'gpt-6-astra',
        startSession: () => ({ next: async (outputs: ToolOutput[]) => { toolOutputs.push(outputs); const t = script.shift()!; return typeof t === 'function' ? t(outputs) : t; } }),
      };
      const run = await new AgentRunner([], { maxToolCalls: 4, minToolCalls: 0, maxDurationMs: 60_000, maxToolResultChars: 20_000, maxCodeToolCalls: 8 })
        .run({ model, systemPrompt: 'S', content: req.content, label: 't', ...(req.extraTools ? { extraTools: req.extraTools } : {}) });
      return { text: run.text, model: run.model, attempts: 1, contexts: [], mode: AnswerMode.AGENT };
    },
  };
  const chat = new ChatService(answers, new ModelCatalog(buildTestAiConfig()), { enabled: true, agentEnabled: true, isProviderConfigured: () => true, turns: context.turns });
  let conversationId: string | undefined;
  const ask = async (question: string, opts: { agent?: Script; answer?: string; reply?: string; wait?: boolean } = {}) => {
    if (opts.agent) script = [...opts.agent];
    if (opts.answer !== undefined) singleShot = [opts.answer];
    const r = await chat.ask({
      provider: AIProvider.OPENAI, mode: opts.agent ? AnswerMode.AGENT : AnswerMode.SINGLE_SHOT,
      content: { textContent: question, imageBuffers: [], history: [] }, includeTrace: false, stream: false,
      ...(conversationId ? { conversationId } : {}),
      ...(opts.reply ? { contextMode: ContextMode.REPLY, replyToMessageId: opts.reply } : {}),
    });
    if (opts.wait !== false) await context.turns.idle();
    conversationId = r.conversation!.conversationId;
    return r;
  };
  const prompt = (): PromptContent => requests.at(-1)!.content;
  const workspace = async () => {
    const snap = (await store.load(conversationId!, 80, 40))!;
    return { ws: parseWorkspace(snap.workspace), rev: snap.workspaceRev, snap };
  };
  const fileVersions = async (path: string) => (await store.findActive(conversationId!, 500))!.artifacts
    .filter((a) => a.kind === ArtifactKind.CODE_FILE && (a.dataJson as { path: string }).path === path)
    .map((a) => ({ version: a.version, code: (a.dataJson as { code: string }).code, origin: (a.dataJson as { origin: string }).origin }));
  return { ask, prompt, requests, toolOutputs, workspace, fileVersions, aux, context, id: () => conversationId! };
}

let pg: PgliteSqlClient;
let store: NeonConversationStore;
beforeAll(async () => { pg = new PgliteSqlClient(); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => {
  await pg.db.exec('DROP TABLE IF EXISTS artifacts; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS conversations;');
  store = new NeonConversationStore(pg);
}, 60_000);

describe('code workspace flow (07) — E1–E9 on PGlite with the real AgentRunner', () => {
  it('E1 + I3: paste v1 → agent patches v1 (read_file, propose_patch) → the next question sees v2 and patches on v2', async () => {
    const c = makeChat(store);
    const t1 = await c.ask(`Đây là Cart.tsx:\n${fence('tsx path=src/components/Cart.tsx', CART)}`, { answer: 'Đã nhận file.' });
    expect(t1.conversation).toMatchObject({ workspaceRev: 1, codeFiles: [{ path: 'src/components/Cart.tsx', version: 1 }], hintLevel: 3 });
    // A coding turn: code skills + React rules + WORKSPACE in the tail, the question untouched, the code tools offered.
    expect(c.prompt().jitContext).toContain('## CODE GUIDE MODE (test)');
    expect(c.prompt().jitContext).toContain('## REACT RULES (test)');
    expect(c.prompt().jitContext).toContain('- src/components/Cart.tsx v1 (T1, user_paste) — FOCUS');

    const t2 = await c.ask('thêm className="cart" cho <ul>', {
      agent: [
        call(AgentToolName.READ_FILE, { path: 'Cart.tsx' }),
        call(AgentToolName.PROPOSE_PATCH, { path: 'src/components/Cart.tsx', baseVersion: 1, search: '<ul>', replace: '<ul className="cart">' }),
        final('Đã thêm className. Chạy `npm run dev`, <ul> phải có class "cart".'),
      ],
    });
    expect(c.requests.at(-1)!.extraTools!.map((t) => t.name)).toEqual(expect.arrayContaining([AgentToolName.READ_FILE, AgentToolName.PROPOSE_PATCH, AgentToolName.UPDATE_PLAN]));
    expect(c.toolOutputs[1][0].output).toContain('src/components/Cart.tsx v1');
    expect(c.toolOutputs[2][0].output).toContain('staged patch on src/components/Cart.tsx v1');
    expect(t2.conversation).toMatchObject({ workspaceRev: 2, codeFiles: [{ path: 'src/components/Cart.tsx', version: 2 }] });

    await c.ask('thêm nút xoá', {
      agent: [
        call(AgentToolName.PROPOSE_PATCH, { path: 'src/components/Cart.tsx', baseVersion: 1, search: '</ul>', replace: '</ul><button/>' }),
        (outputs) => { expect(outputs[0].output).toContain('stale-base: current version of src/components/Cart.tsx is v2'); return call(AgentToolName.PROPOSE_PATCH, { path: 'src/components/Cart.tsx', baseVersion: 2, search: '</ul>', replace: '</ul>\n  <button>Xoá</button>' }); },
        final('Đã thêm nút xoá.'),
      ],
    });
    // the prompt of this turn already had v2 (committed with the previous turn, before `done`)
    expect(c.prompt().jitContext).toContain('src/components/Cart.tsx v2 (T2, assistant_patch)');
    const versions = await c.fileVersions('src/components/Cart.tsx');
    expect(versions.map((v) => [v.version, v.origin])).toEqual([[1, 'user_paste'], [2, 'assistant_patch'], [3, 'assistant_patch']]);
    expect(versions[2].code).toContain('<ul className="cart">');
    expect(versions[2].code).toContain('<button>Xoá</button>');
  });

  it('single-shot path: the answer\'s SEARCH/REPLACE block on base=v1 is committed; a stale or ambiguous block is refused (E9)', async () => {
    const c = makeChat(store);
    await c.ask(fence('tsx path=src/Cart.tsx', CART), { answer: 'ok' });
    const good = fence('tsx path=src/Cart.tsx base=v1', '<<<<<<< SEARCH\n<ul>\n=======\n<ul className="x">\n>>>>>>> REPLACE');
    const t2 = await c.ask('sửa Cart.tsx', { answer: `Sửa:\n${good}` });
    expect(t2.conversation!.codeFiles).toEqual([{ path: 'src/Cart.tsx', version: 2 }]);
    const ambiguous = fence('tsx path=src/Cart.tsx base=v2', '<<<<<<< SEARCH\ni\n=======\nx\n>>>>>>> REPLACE');
    const stale = fence('tsx path=src/Cart.tsx base=v1', 'export const Cart = 1;');
    const t3 = await c.ask('sửa tiếp Cart.tsx', { answer: `${ambiguous}\n${stale}` });
    expect(t3.conversation!.codeFiles).toBeUndefined();
    const manifest = (await store.findActive(c.id(), 50))!.messages.at(-1)!.contextManifest as ContextManifest;
    expect(manifest.workspace!.rejected).toEqual([
      expect.stringContaining('many-matches'),
      'src/Cart.tsx: stale-base (base v1 ≠ current v2)',
    ]);
    expect((await c.fileVersions('src/Cart.tsx')).map((v) => v.version)).toEqual([1, 2]);
  });

  it('E3 + I6: attempts ❌ are kept and shown; the debug skill is added; after CODE_DEBUG_MAX_FAILED the journal says to stop guessing; "chạy được rồi" fixes it', async () => {
    const c = makeChat(store);
    await c.ask(fence('tsx path=src/App.tsx', 'export function App() {\n  return null;\n}'), { answer: 'ok' });
    const error = 'Uncaught Error: Invalid hook call.\n    at App (src/App.tsx:2:3)';
    const attemptTurn = (n: number): Script => [
      call(AgentToolName.RECORD_ATTEMPT, { bugId: 'B1', hypothesis: `giả thuyết ${n}`, change: `cách ${n}` }),
      final(`Thử cách ${n}.`),
    ];
    await c.ask(`Lỗi:\n\`\`\`\n${error}\n\`\`\``, { agent: attemptTurn(1) });
    expect(c.prompt().jitContext).toContain('## DEBUG LOOP (test)');
    expect(c.prompt().jitContext).toContain('[B1] OPEN (T2) "Invalid hook call" · src/App.tsx:2');
    for (const n of [2, 3]) await c.ask(`vẫn lỗi:\n\`\`\`\n${error}\n\`\`\``, { agent: attemptTurn(n) });
    await c.ask(`vẫn lỗi:\n\`\`\`\n${error}\n\`\`\``, { answer: 'Cần thêm thông tin.' });
    const tail = c.prompt().jitContext!;
    for (const n of [1, 2, 3]) expect(tail).toContain(`❌ cách ${n} — vì: giả thuyết ${n}`);
    expect(tail).toContain('[B1] đã ❌ 3 lần: đừng đoán thêm');
    await c.ask('thử lại cách 4', { agent: attemptTurn(4) });
    await c.ask('ok chạy được rồi', { answer: 'Tuyệt.' });
    const { ws } = await c.workspace();
    expect(ws.bugs[0].status).toBe(BugStatus.FIXED);
    expect(ws.bugs[0].attempts.map((a) => a.result)).toEqual([AttemptResult.FAILED, AttemptResult.FAILED, AttemptResult.FAILED, AttemptResult.FIXED]);
  });

  it('E4: package.json → code.framework=react@18.3.1 (deterministic ledger op); "chuyển sang React 19" supersedes it', async () => {
    const c = makeChat(store);
    await c.ask(fence('json path=package.json', '{"dependencies":{"react":"^18.3.1","react-dom":"^18.3.1"},"devDependencies":{"vite":"^5.2.0"}}'), { answer: 'ok' });
    let ledger = parseLedger((await c.workspace()).snap.ledger);
    expect(ledger.facts.filter((f) => f.status === 'active').map((f) => [f.key, f.statement])).toEqual([['code.framework', 'react@18.3.1'], ['code.tooling', 'vite@5.2.0']]);
    c.aux.ledgerReplies = ['{"ops":[{"op":"SUPERSEDE","targetId":"F1","statement":"react@19","source":"user"}]}'];
    await c.ask('chuyển sang React 19 nhé', { answer: 'ok' });
    ledger = parseLedger((await c.workspace()).snap.ledger);
    expect(ledger.facts.map((f) => [f.id, f.statement, f.status])).toEqual([['F1', 'react@18.3.1', 'superseded'], ['F2', 'vite@5.2.0', 'active'], ['F3', 'react@19', 'active']]);
    await c.ask('useEffect cleanup viết sao?', { answer: 'ok' });
    expect(c.prompt().jitContext).toContain('[F3] (T2) code.framework · fact: react@19');
  });

  it('E2 + I1: compaction folds turns with code into ⟦file path vN⟧, the file stays verbatim and patchable', async () => {
    const c = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, compactMaxTurns: 3, keepRecentTurns: 1 });
    await c.ask(fence('tsx path=src/Cart.tsx', CART), { answer: `Mình đã đọc:\n${fence('tsx', CART)}` });
    for (let i = 2; i <= 4; i++) await c.ask(`câu hỏi code ${i}`, { answer: `trả lời ${i}` });
    const compact = c.context.jobs as unknown as { aux: ScriptedAux };
    expect(compact).toBeDefined();
    const { snap } = await c.workspace();
    expect(snap.summaryUptoSeq).toBeGreaterThan(0);
    await c.ask('đổi tên prop items thành lines trong Cart.tsx', {
      agent: [call(AgentToolName.PROPOSE_PATCH, { path: 'src/Cart.tsx', baseVersion: 1, search: '{ items }: { items: string[] }', replace: '{ lines }: { lines: string[] }' }), final('xong')],
    });
    expect((await c.fileVersions('src/Cart.tsx')).map((v) => v.version)).toEqual([1, 2]);
    expect(c.prompt().jitContext).toContain('```tsx\nimport { useCart }');
  });

  it('E5 + I4: a question sent right after `done` waits for the ledger job (bounded) and sees the new file version', async () => {
    const c = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, code: { ...DEFAULT_CONTEXT_SETTINGS.code, stateWaitMs: 50 } });
    await c.ask(fence('tsx path=src/Cart.tsx', CART), { answer: 'ok' });
    c.aux.delayMs = 400;
    await c.ask('sửa Cart.tsx', { answer: fence('tsx path=src/Cart.tsx base=v1', '<<<<<<< SEARCH\n<ul>\n=======\n<ol>\n>>>>>>> REPLACE'), wait: false });
    await c.ask('tiếp Cart.tsx', { answer: 'ok', wait: false });
    const tail = c.prompt().jitContext!;
    expect(tail).toContain('src/Cart.tsx v2');                                   // I3: committed with the turn, not by the job
    expect(tail).toMatch(/\(state đến T\d+, .* chưa xử lý xong — xem history\)/);   // I4: the ledger was still running
    await c.context.turns.idle();
    const manifest = (await store.findActive(c.id(), 50))!.messages.at(-1)!.contextManifest as ContextManifest;
    expect(manifest).toMatchObject({ intent: 'code_guide', staleState: true });
    expect(manifest.waitedMs).toBeGreaterThanOrEqual(40);
  });

  it('E6 + I5: many files, small budget — every path listed, the rest flagged ⚠, read_file reaches an omitted file', async () => {
    const c = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, code: { ...DEFAULT_CONTEXT_SETTINGS.code, focusMaxChars: 300 } });
    const files = Array.from({ length: 8 }, (_, i) => fence(`tsx path=src/F${i}.tsx`, `export function F${i}() {\n  return '${'x'.repeat(150)}';\n}`));
    await c.ask(`Các file:\n${files.join('\n')}`, { answer: 'ok' });
    await c.ask('F7.tsx làm gì?', { agent: [call(AgentToolName.READ_FILE, { path: 'src/F3.tsx' }), final('F3 trả về chuỗi.')] });
    const tail = c.prompt().jitContext!;
    for (let i = 0; i < 8; i++) expect(tail).toContain(`src/F${i}.tsx v1`);
    expect(tail).toContain('src/F7.tsx v1 (T1, user_paste) — FOCUS');
    expect(tail).toContain('⚠ Đã rút gọn:');
    expect(c.toolOutputs.at(-1)![0].output).toContain('src/F3.tsx v1');
  });

  it('E7 + I7: a reply (↩) to an old message still sees the CURRENT version', async () => {
    const c = makeChat(store);
    const t1 = await c.ask(fence('tsx path=src/Cart.tsx', CART), { answer: 'ok v1' });
    await c.ask('sửa Cart.tsx', { answer: fence('tsx path=src/Cart.tsx base=v1', '<<<<<<< SEARCH\n<ul>\n=======\n<ol>\n>>>>>>> REPLACE') });
    await c.ask('Cart.tsx có vấn đề gì không?', { answer: 'ok', reply: t1.conversation!.messageId });
    expect(c.prompt().history!.map((t) => t.text)).toHaveLength(2);
    expect(c.prompt().jitContext).toContain('src/Cart.tsx v2');
    expect(c.prompt().jitContext).toContain('<ol>');
  });

  it('E8: hint level L1 — no propose_patch tool; "viết hết luôn" (L3) brings it back', async () => {
    const c = makeChat(store);
    await c.ask(fence('tsx path=src/Cart.tsx', CART), { answer: 'ok' });
    c.aux.ledgerReplies = ['{"ops":[{"op":"ADD","key":"code.hint_level","statement":"Chỉ gợi ý (L1)","kind":"preference","source":"user"}]}'];
    await c.ask('từ giờ chỉ gợi ý thôi, đừng viết code', { answer: 'ok' });
    await c.ask('sửa Cart.tsx giúp', { agent: [final('Gợi ý: xem dòng map.')] });
    expect(c.requests.at(-1)!.extraTools!.map((t) => t.name)).not.toContain(AgentToolName.PROPOSE_PATCH);
    c.aux.ledgerReplies = ['{"ops":[{"op":"SUPERSEDE","targetId":"F1","statement":"Code đầy đủ (L3)","source":"user"}]}'];
    await c.ask('thôi viết hết luôn cho Cart.tsx', { answer: 'ok' });
    await c.ask('sửa Cart.tsx', { agent: [final('ok')] });
    expect(c.requests.at(-1)!.extraTools!.map((t) => t.name)).toContain(AgentToolName.PROPOSE_PATCH);
  });

  it('I9: /state, /file, /forget, /bug close — answered without a model, kept out of the history, recorded as turns', async () => {
    const c = makeChat(store);
    await c.ask(`${fence('tsx path=src/Cart.tsx', CART)}\n${fence('ts path=src/util.ts', 'export const x = 1;')}`, { answer: 'ok' });
    await c.ask('```\nError: Too many re-renders.\n```', { answer: 'ok' });
    const before = c.requests.length;
    const state = await c.ask('/state');
    expect(state.answer.text).toContain('## WORKSPACE (rev 2');
    expect(state.answer.text).toContain('[B1] OPEN');
    expect(state.answer.text).toContain('- src/Cart.tsx v1 (T1, user_paste)');
    expect(state.answer.text).toContain('- src/util.ts v1 (T1, user_paste)');
    expect(state.answer.text).not.toContain('```tsx\nimport');                          // /state lists, /file shows code
    const file = await c.ask('/file Cart.tsx');
    expect(file.answer.text).toContain('```tsx path=src/Cart.tsx base=v1\nimport { useCart }');
    expect((await c.ask('/forget src/util.ts')).answer.text).toContain('Đã bỏ src/util.ts');
    expect((await c.ask('/bug close b1')).answer.text).toContain('Đã đóng B1');
    expect(c.requests.length).toBe(before);                                              // no model call
    const { ws, rev } = await c.workspace();
    expect(ws.files.map((f) => f.path)).toEqual(['src/Cart.tsx']);
    expect(ws.bugs[0].status).toBe(BugStatus.WONTFIX);
    expect(rev).toBe(4);
    await c.ask('Cart.tsx ổn chưa?', { answer: 'ok' });
    expect(c.prompt().history!.some((t) => t.text.includes('/state') || t.text.includes('## WORKSPACE'))).toBe(false);
  });

  it('P2.5 replay of a coding turn rebuilds the same prompt (hash match) while the workspace has not moved', async () => {
    const c = makeChat(store);
    await c.ask(fence('tsx path=src/Cart.tsx', CART), { answer: 'ok' });
    const t2 = await c.ask('```\nError: Too many re-renders.\n    at Cart (src/Cart.tsx:5:3)\n```', { answer: 'Kiểm tra onClick.' });
    const manifest = (await store.findActive(c.id(), 50))!.messages.find((m) => m.id === t2.conversation!.messageId)!.contextManifest as ContextManifest;
    expect(manifest).toMatchObject({ intent: 'code_guide', workspace: { rev: 1, focus: ['src/Cart.tsx@v1'] } });
    const report = await c.context.replay.replay(c.id(), t2.conversation!.messageId);
    expect(report.notes.some((n) => n.includes('workspace moved'))).toBe(true);   // the error opened B1 after the answer (rev 1 → 2)
    await c.ask('Thủ đô của Pháp là gì?', { answer: 'Paris' });                    // a non-coding turn leaves rev 2 as it is
    const t4 = await c.ask('Cart.tsx còn lỗi không?', { answer: 'ok' });
    const replay4 = await c.context.replay.replay(c.id(), t4.conversation!.messageId);
    expect(replay4).toMatchObject({ match: true });
    expect(replay4.prompt.tail).toContain('[B1] OPEN');
  });

  it('a non-coding question has no workspace block and no code tools; CODE_WORKSPACE_ENABLED=false turns it all off', async () => {
    const c = makeChat(store);
    await c.ask(fence('tsx path=src/Cart.tsx', CART), { answer: 'ok' });
    await c.ask('Thủ đô của Pháp là gì?', { answer: 'Paris' });
    expect(c.prompt().jitContext ?? '').not.toContain('WORKSPACE');
    const off = makeChat(store, { ...DEFAULT_CONTEXT_SETTINGS, code: { ...DEFAULT_CONTEXT_SETTINGS.code, enabled: false } });
    const r = await off.ask(fence('tsx path=src/A.tsx', 'export const A = 1;'), { answer: 'ok' });
    expect(r.conversation!.workspaceRev).toBeUndefined();
    expect((await off.ask('/state', { answer: 'model answered' })).answer.text).toBe('model answered');
  });
});
