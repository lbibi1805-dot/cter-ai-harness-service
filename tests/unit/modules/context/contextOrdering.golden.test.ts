import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { AIProvider, ModelCatalog, type PromptContent } from '../../../../src/modules/ai';
import { AnswerMode, type Answerer } from '../../../../src/modules/agent/domain';
import { ChatService } from '../../../../src/modules/chat';
import { ContextMode, DEFAULT_CONTEXT_SETTINGS, createContextModule, type AuxCall, type AuxModel } from '../../../../src/modules/context';
import { ConversationService, InMemoryConversationStore } from '../../../../src/modules/conversation-store';
import { FakeObjectStorage } from '../../../support/countingAdapters';
import { buildTestAiConfig } from '../../../support/configFixture';

/**
 * P0/P5 offline half of the ordering eval (planning 22/11 context v2 — 04 §7): every case of
 * evals/golden/context-ordering.jsonl is replayed through the real chat flow with the ledger ops the case
 * scripts (the aux model is a fake), and the PROMPT of the final question is checked: current facts under
 * "Hiện hành", replaced ones only under "Đã thay đổi", turn labels, the reply chain, the compaction post-check.
 * The live half (the real model's answer) is `npm run eval:ordering` against a dev harness.
 */
interface OrderingCase {
  id: string;
  group: string;
  turns: { user: string; ops?: Record<string, unknown>[] }[];
  question: string;
  compact?: boolean;
  reply_to_turn?: number;
  summary_states?: string;
  summary_must_include?: string[];
  history_excludes?: string[];
  state: { active: string[]; changed: string[] };
  answer: { must_include: string[] };
}

const CASES: OrderingCase[] = fs.readFileSync(path.resolve(__dirname, '../../../../evals/golden/context-ordering.jsonl'), 'utf-8')
  .split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as OrderingCase);

class CaseAux implements AuxModel {
  readonly name = 'fake/aux';
  turn = 0;
  constructor(private readonly c: OrderingCase) {}
  async complete(call: AuxCall): Promise<string> {
    if (call.system.includes('FACT LEDGER')) {
      const ops = (this.c.turns[this.turn - 1]?.ops ?? [{ op: 'NOOP' }]).map((op) => ({ ...op, turn: this.turn }));
      return JSON.stringify({ ops });
    }
    if (call.system.includes('compact')) return `🎯 Mục tiêu: —\n${this.c.summary_states ?? '✅ Quyết định: —'}\n❓ Câu hỏi mở: —`;
    return '';
  }
}

/** Text between a heading and the next `###` / end of the state block. */
function section(state: string, heading: string): string {
  const start = state.indexOf(heading);
  if (start < 0) return '';
  const rest = state.slice(start + heading.length);
  const end = rest.search(/\n###|\n\[T\d+\] = /);
  return end < 0 ? rest : rest.slice(0, end);
}

async function runCase(c: OrderingCase) {
  const store = new InMemoryConversationStore();
  const aux = new CaseAux(c);
  const settings = c.compact ? { ...DEFAULT_CONTEXT_SETTINGS, compactMaxTurns: 3, keepRecentTurns: 1 } : DEFAULT_CONTEXT_SETTINGS;
  const context = createContextModule(
    { settings, aux: { provider: AIProvider.GEMINI, model: 'aux' }, timeouts: { imageNoteMs: 1000, imageNoteSyncMs: 1000, rewriteMs: 1000, compactMs: 1000 }, systemPrompt: 'S' },
    { invocation: null as never, store, conversations: new ConversationService(store, new FakeObjectStorage()), isProviderConfigured: () => true, auxModel: aux },
  );
  const seen: PromptContent[] = [];
  const answers: Answerer = { answer: async (req) => { seen.push(req.content); return { text: `ok ${seen.length}`, model: req.model, attempts: 1, contexts: [], mode: AnswerMode.SINGLE_SHOT }; } };
  const chat = new ChatService(answers, new ModelCatalog(buildTestAiConfig()), { enabled: true, agentEnabled: false, isProviderConfigured: () => true, turns: context.turns });
  let conversationId: string | undefined;
  const answerIds: string[] = [];
  const ask = async (text: string, reply?: string) => {
    aux.turn++;
    const r = await chat.ask({
      provider: AIProvider.GEMINI, mode: AnswerMode.SINGLE_SHOT, content: { textContent: text, imageBuffers: [], history: [] }, includeTrace: false, stream: false,
      ...(conversationId ? { conversationId } : {}), ...(reply ? { contextMode: ContextMode.REPLY, replyToMessageId: reply } : {}),
    });
    await context.turns.idle();
    conversationId = r.conversation!.conversationId;
    answerIds.push(r.conversation!.messageId);
  };
  for (const t of c.turns) await ask(t.user);
  await ask(c.question, c.reply_to_turn ? answerIds[c.reply_to_turn - 1] : undefined);
  return { prompt: seen.at(-1)!, snapshot: (await store.load(conversationId!, 80, 40))! };
}

describe('context ordering golden cases (evals/golden/context-ordering.jsonl, offline)', () => {
  it('has the 04 §7 groups', () => {
    expect(new Set(CASES.map((c) => c.group))).toEqual(new Set(['a-not-a', 'a-not-a-a', 'partial', 'hypothesis', 'proposal', 'retract', 'after-compaction', 'reply', 'history-question', 'noop', 'multi-key']));
  });

  it.each(CASES.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const { prompt, snapshot } = await runCase(c);
    const tail = prompt.jitContext ?? '';
    const active = section(tail, '### Hiện hành');
    const changed = section(tail, '### Đã thay đổi');
    for (const s of c.state.active) expect(active, `active "${s}"`).toContain(s);
    for (const s of c.state.changed) {
      expect(changed, `changed "${s}"`).toContain(s);
      expect(active.split('\n').some((line) => line.endsWith(`: ${s}`)), `"${s}" must not be current`).toBe(false);
    }
    if (c.state.active.length === 0 && c.state.changed.length === 0) expect(tail).not.toContain('## CONVERSATION STATE');
    const turn = c.turns.length + 1;
    expect(tail).toContain(`[T${turn}] = câu hỏi hiện tại`);
    expect(prompt.textContent).toBe(c.question);
    for (const t of prompt.history ?? []) expect(t.text).toMatch(/^(\[T\d+\] |\[SUMMARY OF EARLIER TURNS\]|Đã nắm)/);
    for (const s of c.history_excludes ?? []) expect((prompt.history ?? []).some((t) => t.text.includes(s)), `history must not include "${s}"`).toBe(false);
    for (const s of c.summary_must_include ?? []) expect(snapshot.summary ?? '', `summary "${s}"`).toContain(s);
  });
});
