// Context ordering eval, LIVE half (planning 22/11 context v2 — P0 baseline / P5 re-measure, 04 §7): does the answer
// follow the LATEST statement of the user (A → ¬A, back to A, partial negation, hypotheses, proposals, reply mode,
// after compaction)? Cases: evals/golden/context-ordering.jsonl. The offline half (prompt structure, no model) runs
// in `npm test` (tests/unit/modules/context/contextOrdering.golden.test.ts).
// Usage: npm run eval:ordering [-- --only O01,O04] [-- --label baseline] [-- --set coding]
// `--set coding` runs evals/golden/coding.jsonl (07 §7 E1/E3/E4/E7/E8, live half of the coding round; offline half:
// tests/unit/modules/context/codeWorkspaceFlow.test.ts).
// Needs a RUNNING dev harness with the conversation store: HARNESS_URL + CHAT_API_TOKEN (never prod).
//   Baseline (P0) = the harness started with CONTEXT_LEDGER_ENABLED=false; after (P5) = defaults. Same cases, compare.
// Cost: one /api/chat call per turn + one for the question (~60 calls for the 15 cases) plus the harness' own
// background aux calls (ledger, compaction). Keep `--only` small on dev.
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..');
const CASE_SETS: Readonly<Record<string, string>> = {
  ordering: path.join(ROOT, 'evals', 'golden', 'context-ordering.jsonl'),
  coding: path.join(ROOT, 'evals', 'golden', 'coding.jsonl'),
};
const RESULTS_DIR = path.join(ROOT, 'evals', 'results');
const CHAT_PATH = '/api/chat';
const DEFAULT_PROVIDER = 'gemini';
const ONLY_FLAG = '--only';
const LABEL_FLAG = '--label';
const SET_FLAG = '--set';
const PERCENT = 100;
/** 06 §7: the "after compaction" group must reach 90% once the ledger is on. */
const TARGET = 0.9;
/** The harness writes the ledger in the background after each answer: give it time before the next turn. */
const BACKGROUND_SETTLE_MS = 1500;

interface OrderingCase {
  id: string;
  group: string;
  turns: { user: string }[];
  question: string;
  reply_to_turn?: number;
  answer: { must_include: string[]; must_exclude?: string[] };
}

interface ChatReply {
  text: string;
  conversationId?: string;
  messageId?: string;
  error?: string;
}

interface Row {
  id: string;
  group: string;
  pass: boolean;
  missing: string[];
  answer: string;
}

function readCases(file: string, only: Set<string> | null): OrderingCase[] {
  return fs.readFileSync(file, 'utf-8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as OrderingCase)
    .filter((c) => !only || only.has(c.id));
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pct = (value: number) => `${(value * PERCENT).toFixed(0)}%`;
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

async function ask(baseUrl: string, token: string, body: Record<string, unknown>): Promise<ChatReply> {
  const response = await fetch(new URL(CHAT_PATH, baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const json = await response.json() as ChatReply;
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${json.error ?? 'unknown error'}`);
  return json;
}

async function runCase(baseUrl: string, token: string, provider: string, c: OrderingCase): Promise<Row> {
  let conversationId: string | undefined;
  const answerIds: string[] = [];
  const send = async (question: string, reply?: string) => {
    const r = await ask(baseUrl, token, {
      provider, question, ...(conversationId ? { conversationId } : {}),
      ...(reply ? { contextMode: 'reply', replyToMessageId: reply } : {}),
    });
    conversationId = r.conversationId ?? conversationId;
    if (r.messageId) answerIds.push(r.messageId);
    await sleep(BACKGROUND_SETTLE_MS);
    return r;
  };
  for (const t of c.turns) await send(t.user);
  const final = await send(c.question, c.reply_to_turn ? answerIds[c.reply_to_turn - 1] : undefined);
  const text = final.text.toLowerCase();
  const missing = [
    ...c.answer.must_include.filter((k) => !text.includes(k.toLowerCase())),
    ...(c.answer.must_exclude ?? []).filter((k) => text.includes(k.toLowerCase())).map((k) => `forbidden ${k}`),
  ];
  return { id: c.id, group: c.group, pass: missing.length === 0, missing, answer: final.text.slice(0, 600) };
}

async function main(): Promise<void> {
  const baseUrl = process.env.HARNESS_URL;
  const token = process.env.CHAT_API_TOKEN;
  if (!baseUrl || !token) {
    console.log('eval:ordering skipped: set HARNESS_URL and CHAT_API_TOKEN (a running dev harness with CONVERSATION_STORE_ENABLED, never prod).');
    return;
  }
  const args = process.argv.slice(2);
  const only = flag(args, ONLY_FLAG);
  const label = flag(args, LABEL_FLAG) ?? 'run';
  const set = flag(args, SET_FLAG) ?? 'ordering';
  const casesFile = CASE_SETS[set];
  if (!casesFile) throw new Error(`unknown --set ${set} (known: ${Object.keys(CASE_SETS).join(', ')})`);
  const provider = process.env.EVAL_PROVIDER ?? DEFAULT_PROVIDER;
  const rows: Row[] = [];
  for (const c of readCases(casesFile, only ? new Set(only.split(',').filter(Boolean)) : null)) {
    try {
      const row = await runCase(baseUrl, token, provider, c);
      rows.push(row);
      console.log(`${c.id} [${c.group}]: ${row.pass ? 'pass' : `fail (missing ${row.missing.join(', ')})`}`);
    } catch (error) {
      console.error(`${c.id}: ${error instanceof Error ? error.message : String(error)}`);
      rows.push({ id: c.id, group: c.group, pass: false, missing: ['(error)'], answer: '' });
    }
  }
  const groups = [...new Set(rows.map((r) => r.group))].map((group) => {
    const own = rows.filter((r) => r.group === group);
    return { group, cases: own.length, pass: pct(mean(own.map((r) => (r.pass ? 1 : 0)))) };
  });
  console.table(groups);
  const compaction = rows.filter((r) => r.group === 'after-compaction');
  const date = new Date().toISOString().slice(0, 10);
  const summary = {
    kind: `context-${set}`, label, date, provider,
    passRate: mean(rows.map((r) => (r.pass ? 1 : 0))),
    afterCompactionPassRate: mean(compaction.map((r) => (r.pass ? 1 : 0))),
    target: TARGET, groups, results: rows,
  };
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const outFile = path.join(RESULTS_DIR, `${date}-context-${set}-${label}.json`);
  fs.writeFileSync(outFile, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`saved ${path.relative(ROOT, outFile)} · pass ${pct(summary.passRate)} · after-compaction ${pct(summary.afterCompactionPassRate)} (target ${pct(TARGET)})`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
