import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import type { IncomingMessage, ServerResponse } from 'http';
import { AIProvider, type AIInvocationService } from '../../../../src/modules/ai';
import type { PromptedAgentService } from '../../../../src/modules/agent';
import { CaptureService } from '../../../../src/modules/capture';
import { createQuizModule, type QuizAgentPort, type QuizModelPort } from '../../../../src/modules/quiz';
import { LocalDiskObjectStorage, type ObjectStorage } from '../../../../src/shared/storage';
import { UpstreamError } from '../../../../src/shared/errors';
import type { Router } from '../../../../src/shared/http/router';

const TOKEN = 'chat-token';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const IMAGE = { data: JPEG.toString('base64'), mimeType: 'image/jpeg' };

function q(index: string | null, extra: Record<string, unknown> = {}) {
  return { image: 1, question_index: index, stem: `stem ${index}`, options: [{ label: 'A', text: 'a' }, { label: 'B', text: 'b' }, { label: 'C', text: 'c' }], selection: 'single', cut_off: false, unreadable: [], ...extra };
}

let dir: string;
let calls: Record<string, number>;
let readText: string;
let agentText: string | null;
let model: QuizModelPort & { ask: ReturnType<typeof vi.fn> };
let agent: QuizAgentPort & { run: ReturnType<typeof vi.fn> };

/** Local disk storage that counts R2-class operations (AC11). */
function countingStorage(inner: ObjectStorage): ObjectStorage {
  const count = (name: string) => { calls[name] = (calls[name] ?? 0) + 1; };
  return new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => { count(String(prop)); return (value as (...a: unknown[]) => unknown).apply(target, args); };
    },
  });
}

function build(opts: { token?: string; adminToken?: string; aiConfigured?: boolean; captures?: boolean } = {}): Router {
  const storage = countingStorage(new LocalDiskObjectStorage(dir));
  const captures = opts.captures === false ? null : new CaptureService(storage, { urlTtlSeconds: 60, maxImagesPerBatch: 50, now: () => 1 });
  return createQuizModule(
    {
      chatApiToken: 'token' in opts ? opts.token : TOKEN,
      ...('adminToken' in opts ? { adminToken: opts.adminToken } : {}),
      provider: AIProvider.OPENAI, model: 'gpt-6-astra', aiConfigured: opts.aiConfigured ?? true,
    },
    { invocation: {} as AIInvocationService, agent: {} as PromptedAgentService, captures, model, agentPort: agent },
  ).router;
}

async function call(router: Router, body: unknown, auth: boolean | string = true, url = '/api/quiz/answer') {
  let status = 0;
  let headers: Record<string, string> = {};
  let raw = '';
  const res = {
    headersSent: false,
    setHeader: (name: string, value: string) => { headers[name] = String(value); },
    writeHead: (code: number, h?: Record<string, string>) => { status = code; headers = { ...headers, ...(h ?? {}) }; },
    end: (chunk?: string) => { raw = chunk ?? ''; },
  } as unknown as ServerResponse;
  const reqHeaders: Record<string, string> = auth ? { authorization: `Bearer ${typeof auth === 'string' ? auth : TOKEN}` } : {};
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  const req = Object.assign(Readable.from([Buffer.from(payload)]), { method: 'POST', url, headers: reqHeaders }) as unknown as IncomingMessage;
  await router.dispatch(req, res, new URL(url, 'http://localhost'));
  return { status, headers, json: raw ? JSON.parse(raw) : null };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-'));
  calls = {};
  readText = JSON.stringify({ questions: [q('1')] });
  agentText = JSON.stringify({ answers: [{ question_index: '1', answers: 'A' }] });
  model = { ask: vi.fn(async ({ systemPrompt }: { systemPrompt: string }) => (systemPrompt.startsWith('You transcribe') ? readText : JSON.stringify({ answers: [{ question_index: '1', answers: 'B' }] }))) };
  agent = { run: vi.fn(async () => (agentText === null ? null : { text: agentText, toolCalls: 2, searchCalls: 2, sources: ['x.md'], steps: [{ tool: 'search_vault', args: { query: 'iam' }, sources: ['x.md'], durationMs: 5 }] })) };
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('POST /api/quiz/answer', () => {
  it('Case 1 (AC4): one complete single-choice question → the pair at the root', async () => {
    const res = await call(build(), { images: [IMAGE] });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ question_index: '1', answers: 'A' });
    expect(res.headers['X-Quiz-Skipped']).toBe('0');
    expect(res.headers['X-Quiz-Mode']).toBe('agent');
    expect(model.ask).toHaveBeenCalledTimes(1);
  });

  it('Case 2 (AC5): multiple choice → labels as an array in option order', async () => {
    readText = JSON.stringify({ questions: [q('1', { selection: 'multiple' })] });
    agentText = JSON.stringify({ answers: [{ question_index: '1', answers: ['C', 'A'] }] });
    expect((await call(build(), { images: [IMAGE] })).json).toEqual({ question_index: '1', answers: ['A', 'C'] });
  });

  it('Case 3 (AC6–AC8): several questions → an array in image order; incomplete ones are left out and counted', async () => {
    readText = JSON.stringify({ questions: [q('3'), q('4', { cut_off: true }), q(null), q('5', { selection: 'multiple' })] });
    agentText = JSON.stringify({ answers: [{ question_index: '5', answers: ['B', 'D'] }, { question_index: '3', answers: 'C' }] });
    const res = await call(build(), { images: [IMAGE] });
    // D is not an option of question 5 → no_answer; question 3 is kept.
    expect(res.json).toEqual({ question_index: '3', answers: 'C' });
    expect(res.headers['X-Quiz-Skipped']).toBe('3');
    const sent = agent.run.mock.calls[0][0] as { text: string };
    expect(sent.text).toContain('"question_index": "3"');
    expect(sent.text).not.toContain('"question_index": "4"');

    agentText = JSON.stringify({ answers: [{ question_index: '5', answers: ['B', 'C'] }, { question_index: '3', answers: 'C' }] });
    expect((await call(build(), { images: [IMAGE] })).json).toEqual([{ question_index: '3', answers: 'C' }, { question_index: '5', answers: ['B', 'C'] }]);
  });

  it('AC8: every question incomplete → 422 with the reasons, the agent is never called', async () => {
    readText = JSON.stringify({ questions: [q('2', { cut_off: true })] });
    const res = await call(build(), { images: [IMAGE] });
    expect(res.status).toBe(422);
    expect(res.json).toEqual({ error: 'incomplete_question', skipped: [{ question_index: '2', reasons: ['option_cut_off'] }] });
    expect(res.headers['X-Quiz-Skipped']).toBe('1');
    expect(agent.run).not.toHaveBeenCalled();
  });

  it('agent unavailable → same model single-shot, X-Quiz-Mode: single-shot', async () => {
    agentText = null;
    const res = await call(build(), { images: [IMAGE] });
    expect(res.json).toEqual({ question_index: '1', answers: 'B' });
    expect(res.headers['X-Quiz-Mode']).toBe('single-shot');
    expect(model.ask).toHaveBeenCalledTimes(2);
  });

  it('AC11: captures are read with one GET each, never LIST / PUT', async () => {
    const key = 'captures/bach/0003/01-abcdef.jpg';
    fs.mkdirSync(path.join(dir, path.dirname(key)), { recursive: true });
    fs.writeFileSync(path.join(dir, key), JPEG);
    const res = await call(build(), { captures: [{ folder: 'Bách', index: 3, name: '01-abcdef.jpg' }] });
    expect(res.status).toBe(200);
    expect(calls).toEqual({ get: 1 });
    expect((model.ask.mock.calls[0][0] as { images: unknown[] }).images).toHaveLength(1);
  });

  it.each([
    ['no image at all (AC1)', {}],
    ['images not an array', { images: 'x' }],
    ['a wrong mime type', { images: [{ data: IMAGE.data, mimeType: 'image/gif' }] }],
    ['broken base64', { images: [{ data: '@@@', mimeType: 'image/jpeg' }] }],
    ['a data: URL', { images: [{ data: `data:image/jpeg;base64,${IMAGE.data}`, mimeType: 'image/jpeg' }] }],
    ['too many images', { images: Array(6).fill(IMAGE), captures: Array(5).fill({ folder: 'a', index: 1, name: '01-a.jpg' }) }],
    ['a malformed capture', { captures: [{ folder: 'a', index: '1', name: 'x' }] }],
    ['a capture name that is not a photo name', { captures: [{ folder: 'a', index: 1, name: '../x' }] }],
  ])('400 for %s', async (_label, body) => {
    expect((await call(build(), body)).status).toBe(400);
  });

  it('401 without the token (AC2)', async () => {
    expect((await call(build(), { images: [IMAGE] }, false)).status).toBe(401);
    expect((await call(build({ adminToken: 'admin-token' }), { images: [IMAGE] }, 'wrong-token')).status).toBe(401);
  });

  it('accepts ADMIN_TOKEN too, for the monitoring UI test page', async () => {
    const res = await call(build({ adminToken: 'admin-token' }), { images: [IMAGE] }, 'admin-token');
    expect(res.status).toBe(200);
  });

  it('TR2: ?trace=1 with ADMIN_TOKEN → { result, trace } with every stage', async () => {
    readText = JSON.stringify({ questions: [q('3'), q('4', { cut_off: true })] });
    agentText = JSON.stringify({ answers: [{ question_index: '3', answers: 'C' }] });
    const res = await call(build({ adminToken: 'admin-token' }), { images: [IMAGE] }, 'admin-token', '/api/quiz/answer?trace=1');
    expect(res.status).toBe(200);
    expect(res.json.result).toEqual({ question_index: '3', answers: 'C' });
    const trace = res.json.trace;
    expect(trace.read.raw_text).toBe(readText);
    expect(trace.read.questions.map((x: { question_index: string }) => x.question_index)).toEqual(['3', '4']);
    expect(trace.read.questions[1].cut_off).toBe(true);
    expect(trace.gate.complete.map((x: { question_index: string }) => x.question_index)).toEqual(['3']);
    expect(trace.gate.skipped).toEqual([{ question_index: '4', reasons: ['option_cut_off'] }]);
    expect(trace.answer).toMatchObject({ mode: 'agent', raw_text: agentText, tool_calls: 2, search_calls: 2, sources: ['x.md'] });
    expect(trace.answer.steps).toEqual([{ tool: 'search_vault', args: { query: 'iam' }, sources: ['x.md'], duration_ms: 5 }]);
    expect(trace.check).toEqual({ answers: [{ question_index: '3', answers: 'C' }], skipped: [] });
    expect(typeof trace.total_ms).toBe('number');
  });

  it('TR1: without trace (or trace=0) the body keeps the contract, even with ADMIN_TOKEN', async () => {
    const router = build({ adminToken: 'admin-token' });
    expect((await call(router, { images: [IMAGE] }, 'admin-token')).json).toEqual({ question_index: '1', answers: 'A' });
    expect((await call(router, { images: [IMAGE] }, 'admin-token', '/api/quiz/answer?trace=0')).json).toEqual({ question_index: '1', answers: 'A' });
  });

  it('TR3: ?trace=1 needs ADMIN_TOKEN → 403 with CHAT_API_TOKEN or when ADMIN_TOKEN is not set', async () => {
    expect((await call(build({ adminToken: 'admin-token' }), { images: [IMAGE] }, true, '/api/quiz/answer?trace=1')).status).toBe(403);
    expect((await call(build(), { images: [IMAGE] }, true, '/api/quiz/answer?trace=1')).status).toBe(403);
    expect(model.ask).not.toHaveBeenCalled();
  });

  it('TR4: 422 with trace → result is the 422 body, answer and check are null', async () => {
    readText = JSON.stringify({ questions: [q('2', { cut_off: true })] });
    const res = await call(build({ adminToken: 'admin-token' }), { images: [IMAGE] }, 'admin-token', '/api/quiz/answer?trace=true');
    expect(res.status).toBe(422);
    expect(res.json.result).toEqual({ error: 'incomplete_question', skipped: [{ question_index: '2', reasons: ['option_cut_off'] }] });
    expect(res.json.trace.answer).toBeNull();
    expect(res.json.trace.check).toBeNull();
    expect(res.json.trace.read.questions).toHaveLength(1);
  });

  it('trace of a single-shot run: mode single-shot, no tool calls', async () => {
    agentText = null;
    const res = await call(build({ adminToken: 'admin-token' }), { images: [IMAGE] }, 'admin-token', '/api/quiz/answer?trace=1');
    expect(res.json.trace.answer).toMatchObject({ mode: 'single-shot', tool_calls: 0, search_calls: 0, sources: [], steps: [] });
  });

  it('404 when a capture does not exist', async () => {
    expect((await call(build(), { captures: [{ folder: 'bach', index: 1, name: '01-abcdef.jpg' }] })).status).toBe(404);
    expect(calls.list).toBeUndefined();
  });

  it('413 when the body is over the limit', async () => {
    const big = Buffer.alloc(21 * 1024 * 1024, 1).toString('base64');
    expect((await call(build(), { images: [{ data: big, mimeType: 'image/jpeg' }] })).status).toBe(413);
  });

  it('502 when stage ① does not return JSON or the model fails (AC3)', async () => {
    readText = 'sorry, cannot help';
    expect((await call(build(), { images: [IMAGE] })).status).toBe(502);
    model.ask.mockRejectedValueOnce(new UpstreamError('all models failed'));
    expect((await call(build(), { images: [IMAGE] })).status).toBe(502);
  });

  it('503 when the token, the AI key or the capture module is missing (AC3)', async () => {
    expect((await call(build({ token: undefined }), { images: [IMAGE] }, false)).status).toBe(503);
    expect((await call(build({ aiConfigured: false }), { images: [IMAGE] })).status).toBe(503);
    expect((await call(build({ captures: false }), { captures: [{ folder: 'a', index: 1, name: '01-a.jpg' }] })).status).toBe(503);
  });
});
