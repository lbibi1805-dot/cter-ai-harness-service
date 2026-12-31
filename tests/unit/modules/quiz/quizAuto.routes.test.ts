import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import type { IncomingMessage, ServerResponse } from 'http';
import { AIProvider, type AIInvocationService } from '../../../../src/modules/ai';
import type { PromptedAgentService } from '../../../../src/modules/agent';
import { CaptureService, CaptureMimeType, type CaptureImageSink } from '../../../../src/modules/capture';
import {
  DEFAULT_QUIZ_AUTO_CONFIG,
  createQuizModule,
  type QuizAgentPort,
  type QuizAutoConfig,
  type QuizModelPort,
  type QuizModule,
} from '../../../../src/modules/quiz';
import { LocalDiskObjectStorage } from '../../../../src/shared/storage';
import type { Router } from '../../../../src/shared/http/router';

const CHAT = 'chat-token';
const ADMIN = 'admin-token';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const CAPTURE_NAME = '01-a1b2c3.png';
const CAPTURE_KEY = `captures/ldb/0001/${CAPTURE_NAME}`;

let dirs: string[] = [];
let model: QuizModelPort & { ask: ReturnType<typeof vi.fn> };
let agent: QuizAgentPort & { run: ReturnType<typeof vi.fn> };
let agentText: string;

interface BuildOpts {
  chatToken?: string | null;
  adminToken?: string | null;
  aiConfigured?: boolean;
  auto?: Partial<QuizAutoConfig>;
  autoEnabled?: boolean;
  withStorage?: boolean;
  withAuto?: boolean;
}

interface Built {
  dir: string;
  router: Router;
  module: QuizModule;
  sink: CaptureImageSink | null;
  fileCapture(name?: string, folder?: string, index?: number): void;
  list(auth?: boolean | string, query?: string): Promise<CallResult>;
}

interface CallResult {
  status: number;
  headers: Record<string, string>;
  json: any;
}

function build(opts: BuildOpts = {}): Built {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-auto-'));
  dirs.push(dir);
  const storage = new LocalDiskObjectStorage(dir);
  const captures = new CaptureService(storage, { urlTtlSeconds: 60, maxImagesPerBatch: 50, now: () => 1 });
  const auto: QuizAutoConfig = {
    ...DEFAULT_QUIZ_AUTO_CONFIG,
    folders: ['ldb'],
    ...(opts.autoEnabled === false ? { enabled: false } : {}),
    ...opts.auto,
  };
  const module = createQuizModule(
    {
      chatApiToken: opts.chatToken === null ? undefined : opts.chatToken ?? CHAT,
      adminToken: opts.adminToken === null ? undefined : opts.adminToken ?? ADMIN,
      provider: AIProvider.OPENAI,
      model: 'gpt-6-astra',
      aiConfigured: opts.aiConfigured ?? true,
    },
    {
      invocation: {} as AIInvocationService,
      agent: {} as PromptedAgentService,
      captures,
      ...(opts.withStorage === false ? {} : { storage }),
      ...(opts.withAuto === false ? {} : { auto }),
      model,
      agentPort: agent,
    },
  );
  const fileCapture = (name = CAPTURE_NAME, folder = 'ldb', index = 1) => {
    const key = `captures/${folder}/${String(index).padStart(4, '0')}/${name}`;
    const full = path.join(dir, key);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, PNG);
  };
  return {
    dir,
    router: module.router,
    module,
    sink: module.autoSink,
    fileCapture,
    list: (admin = true, query = '') => call(module.router, 'GET', `/api/quiz/auto-results${query}`, undefined, admin === true ? ADMIN : admin === false ? undefined : admin),
  };
}

async function call(router: Router, method: string, url: string, body?: unknown, auth?: string | null): Promise<CallResult> {
  let status = 0;
  let headers: Record<string, string> = {};
  let raw = '';
  const res = {
    headersSent: false,
    setHeader: (name: string, value: string) => { headers[name] = String(value); },
    writeHead: (code: number, h?: Record<string, string>) => { status = code; headers = { ...headers, ...(h ?? {}) }; },
    end: (chunk?: string) => { raw = chunk ?? ''; },
  } as unknown as ServerResponse;
  const reqHeaders: Record<string, string> = auth ? { authorization: `Bearer ${auth}` } : {};
  const payload = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  const req = Object.assign(Readable.from(payload ? [Buffer.from(payload)] : []), { method, url, headers: reqHeaders }) as unknown as IncomingMessage;
  await router.dispatch(req, res, new URL(url, 'http://localhost'));
  return { status, headers, json: raw ? JSON.parse(raw) : null };
}

async function waitForRecord(b: Built, predicate: (r: any) => boolean, query = '?limit=100'): Promise<any> {
  let found: any = null;
  await vi.waitFor(async () => {
    const res = await b.list(true, query);
    expect(res.status).toBe(200);
    found = res.json.results.find(predicate) ?? null;
    expect(found).not.toBeNull();
  });
  return found;
}

beforeEach(() => {
  dirs = [];
  agentText = JSON.stringify({ answers: [{ question_index: '1', answers: 'A' }] });
  model = {
    ask: vi.fn(async () => JSON.stringify({
      questions: [{
        image: 1,
        question_index: '1',
        stem: 'SECRET QUESTION STEM',
        options: [{ label: 'A', text: 'a' }, { label: 'B', text: 'b' }, { label: 'C', text: 'c' }],
        selection: 'single',
        cut_off: false,
        unreadable: [],
      }],
    })),
  };
  agent = {
    run: vi.fn(async () => ({ text: agentText, toolCalls: 0, searchCalls: 0, sources: [], steps: [] })),
  };
});

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('quiz auto routes — auth', () => {
  it('401 without a token or with a wrong token; 403 with CHAT_API_TOKEN or when ADMIN_TOKEN is unset (fail-closed)', async () => {
    const b = build();
    expect((await b.list(false)).status).toBe(401);
    expect((await b.list('wrong')).status).toBe(401);
    expect((await b.list(CHAT)).status).toBe(403);
    expect((await call(b.router, 'GET', '/api/quiz/auto-results/qa-x', undefined, CHAT)).status).toBe(403);
    expect((await call(b.router, 'POST', '/api/quiz/auto-results/qa-x/retry', {}, CHAT)).status).toBe(403);

    const noAdmin = build({ adminToken: null });
    expect((await noAdmin.list(CHAT)).status).toBe(403);
    expect((await call(noAdmin.router, 'GET', '/api/quiz/auto-results/qa-x', undefined, CHAT)).status).toBe(403);
    expect((await call(noAdmin.router, 'POST', '/api/quiz/auto-results/qa-x/retry', {}, CHAT)).status).toBe(403);

    const adminOnly = build({ chatToken: null });
    // Without CHAT_API_TOKEN the router still accepts ADMIN_TOKEN (second allowed token).
    expect((await adminOnly.list(ADMIN)).status).toBe(200);
    expect((await adminOnly.list(CHAT)).status).toBe(401);
  });
});

describe('quiz auto routes — list, detail, retry', () => {
  it('GET list returns the 02 §6.2 camelCase record, cursor/hasMore/stats and re-issued seq after status changes', async () => {
    const b = build();
    b.fileCapture();
    b.sink!.imageStored({ folder: 'ldb', index: 1, seq: 1, name: CAPTURE_NAME, mimeType: CaptureMimeType.PNG, bytes: PNG.length });

    const done = await waitForRecord(b, (r) => r.status === 'answered');
    expect(done).toMatchObject({
      status: 'answered',
      capture: { folder: 'ldb', index: 1, name: CAPTURE_NAME, seq: 1, mimeType: 'image/png', bytes: PNG.length },
      answers: [{ question_index: '1', answers: 'A' }],
      skipped: [],
      mode: 'agent',
      imageDeleted: false,
      error: null,
    });
    expect(typeof done.id).toBe('string');
    expect(typeof done.seq).toBe('number');
    expect(done.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(done.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(done.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(typeof done.durationMs).toBe('number');
    expect(done.trace).toBeUndefined();

    const res = await b.list(true);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      enabled: true,
      cursor: done.seq,
      hasMore: false,
      stats: { enabled: true, queued: 0, running: 0, answered: 1, incomplete: 0, failed: 0, stored: 1, maxPending: 10, historySize: 100 },
    });
    expect(res.json.results).toHaveLength(1);
    expect(res.json.results[0].trace).toBeUndefined();

    // A polling client that saw `queued` with seq=S gets the updated record again because seq is re-issued.
    b.fileCapture('02-b1c2d3.png');
    b.sink!.imageStored({ folder: 'ldb', index: 1, seq: 2, name: '02-b1c2d3.png', mimeType: CaptureMimeType.PNG, bytes: PNG.length });
    const answeredNames = await waitForRecord(b, (r) => r.capture.name === '02-b1c2d3.png' && r.status === 'answered');
    expect(answeredNames.seq).toBeGreaterThan(done.seq);
    const afterFirst = await b.list(true, `?after=${done.seq}`);
    expect(afterFirst.json.results.map((r: any) => r.capture.name)).toEqual(['02-b1c2d3.png']);
    expect(afterFirst.json.cursor).toBe(answeredNames.seq);
  });

  it('list validates query params (400) and filters folder/status/limit', async () => {
    const b = build();
    for (const query of ['?after=-1', '?after=abc', '?after=1.5', '?limit=0', '?limit=101', '?limit=abc', '?status=nope', '?folder=']) {
      const res = await b.list(true, query);
      expect(res.status, query).toBe(400);
      expect(res.json).toEqual({ error: expect.any(String) });
    }
    b.fileCapture('01-aaaaaa.png');
    b.fileCapture('02-bbbbbb.png');
    b.sink!.imageStored({ folder: 'ldb', index: 1, seq: 1, name: '01-aaaaaa.png', mimeType: CaptureMimeType.PNG, bytes: PNG.length });
    await waitForRecord(b, (r) => r.capture.name === '01-aaaaaa.png' && r.status === 'answered');
    b.sink!.imageStored({ folder: 'ldb', index: 1, seq: 2, name: '02-bbbbbb.png', mimeType: CaptureMimeType.PNG, bytes: PNG.length });
    await waitForRecord(b, (r) => r.capture.name === '02-bbbbbb.png' && r.status === 'answered');

    expect((await b.list(true, '?folder=ldb')).json.results).toHaveLength(2);
    expect((await b.list(true, '?folder=bach')).json.results).toEqual([]);
    expect((await b.list(true, '?status=failed')).json.results).toEqual([]);
    // Without after the newest `limit` records come back ascending; cursor is the newest.
    const newest = await b.list(true, '?limit=1');
    expect(newest.json.results).toHaveLength(1);
    expect(newest.json.hasMore).toBe(true);
    expect(newest.json.cursor).toBe(newest.json.results[0].seq);
    expect((await b.list(true, `?after=${newest.json.cursor}&limit=10`)).json.results).toEqual([]);

    // With after=0 the oldest page comes first, hasMore=true and the next page continues at cursor.
    const firstPage = await b.list(true, '?after=0&limit=1');
    expect(firstPage.json.results).toHaveLength(1);
    expect(firstPage.json.hasMore).toBe(true);
    expect(firstPage.json.cursor).toBe(firstPage.json.results[0].seq);
    const after = await b.list(true, `?after=${firstPage.json.cursor}&limit=10`);
    expect(after.json.results).toHaveLength(1);
    expect(after.json.results[0].seq).toBeGreaterThan(firstPage.json.cursor);
    expect(after.json.results[0].capture.name).not.toBe(firstPage.json.results[0].capture.name);
    expect(after.json.results[0].seq).toBe(newest.json.results[0].seq);
  });

  it('detail returns { result } and with ?trace=1 { result, trace } (stage shape of /api/quiz/answer)', async () => {
    const b = build();
    b.fileCapture();
    b.sink!.imageStored({ folder: 'ldb', index: 1, seq: 1, name: CAPTURE_NAME, mimeType: CaptureMimeType.PNG, bytes: PNG.length });
    const done = await waitForRecord(b, (r) => r.status === 'answered');

    const plain = await call(b.router, 'GET', `/api/quiz/auto-results/${done.id}`, undefined, ADMIN);
    expect(plain.status).toBe(200);
    expect(plain.json).toEqual({ result: done });
    expect(plain.json.trace).toBeUndefined();

    const withTrace = await call(b.router, 'GET', `/api/quiz/auto-results/${done.id}?trace=1`, undefined, ADMIN);
    expect(withTrace.status).toBe(200);
    expect(withTrace.json.result).toEqual(done);
    expect(withTrace.json.trace.read.raw_text).toContain('SECRET QUESTION STEM');
    expect(withTrace.json.trace.gate.complete).toHaveLength(1);
    expect(withTrace.json.trace.answer).toMatchObject({ mode: 'agent', raw_text: agentText });
    expect(withTrace.json.trace.check).toEqual({ answers: [{ question_index: '1', answers: 'A' }], skipped: [] });
    expect(typeof withTrace.json.trace.total_ms).toBe('number');

    expect((await call(b.router, 'GET', '/api/quiz/auto-results/qa-missing', undefined, ADMIN)).status).toBe(404);
    expect((await call(b.router, 'GET', '/api/quiz/auto-results/qa-missing?trace=1', undefined, ADMIN)).status).toBe(404);
  });

  it('retry creates a new queued record for the same capture and returns { result }; 404 unknown; 409 imageDeleted', async () => {
    const b = build();
    b.fileCapture();
    b.sink!.imageStored({ folder: 'ldb', index: 1, seq: 1, name: CAPTURE_NAME, mimeType: CaptureMimeType.PNG, bytes: PNG.length });
    const first = await waitForRecord(b, (r) => r.status === 'answered');

    const retried = await call(b.router, 'POST', `/api/quiz/auto-results/${first.id}/retry`, {}, ADMIN);
    expect(retried.status).toBe(200);
    expect(retried.json.result).toMatchObject({ status: 'queued', capture: first.capture, answers: [], error: null });
    expect(retried.json.result.id).not.toBe(first.id);
    const second = await waitForRecord(b, (r) => r.id === retried.json.result.id && r.status === 'answered');
    expect(second.answers).toEqual(first.answers);

    const missing = await call(b.router, 'POST', '/api/quiz/auto-results/qa-nope/retry', {}, ADMIN);
    expect(missing.status).toBe(404);

    b.sink!.imageDeleted('ldb', 1, CAPTURE_NAME);
    const listed = await b.list(true);
    expect(listed.json.results.every((r: any) => r.imageDeleted === true && r.status === 'answered')).toBe(true);
    const conflict = await call(b.router, 'POST', `/api/quiz/auto-results/${first.id}/retry`, {}, ADMIN);
    expect(conflict.status).toBe(409);

    // Only POST matches /{id}/retry (GET falls through the router's method check to 405);
    // a two-segment GET never hits the single-segment detail route.
    expect((await call(b.router, 'GET', `/api/quiz/auto-results/${first.id}/retry`, undefined, ADMIN)).status).toBe(405);
    expect((await call(b.router, 'GET', `/api/quiz/auto-results/${first.id}/other`, undefined, ADMIN)).status).toBe(404);
  });

  it('malformed percent-encoding in {id} is a 404 (detail and retry), never a URIError out of matches()/dispatch()', async () => {
    const b = build();
    // HttpServer calls router.matches(pathname) before dispatch: a thrown URIError there is an unhandled rejection.
    expect(() => b.router.matches('/api/quiz/auto-results/%E0%A4%A')).not.toThrow();
    expect(() => b.router.matches('/api/quiz/auto-results/%E0%A4%A/retry')).not.toThrow();
    expect(b.router.matches('/api/quiz/auto-results/%E0%A4%A')).toBe(false);
    for (const [method, url] of [
      ['GET', '/api/quiz/auto-results/%E0%A4%A'],
      ['GET', '/api/quiz/auto-results/%ZZ'],
      ['POST', '/api/quiz/auto-results/%E0%A4%A/retry'],
      ['POST', '/api/quiz/auto-results/%ZZ/retry'],
    ] as const) {
      const authed = await call(b.router, method, url, method === 'POST' ? {} : undefined, ADMIN);
      expect(authed.status, `${method} ${url}`).toBe(404);
      const anonymous = await call(b.router, method, url, method === 'POST' ? {} : undefined);
      expect(anonymous.status, `no auth ${method} ${url}`).toBe(404);
    }
  });

  it('QUIZ_AUTO_ENABLED=0: list is 200 enabled=false with empty results, retry is 503, routes still need ADMIN_TOKEN', async () => {
    const b = build({ autoEnabled: false });
    expect(b.sink).toBeNull();
    const list = await b.list(true);
    expect(list.status).toBe(200);
    expect(list.json).toEqual({
      enabled: false,
      results: [],
      cursor: 0,
      hasMore: false,
      stats: { enabled: false, queued: 0, running: 0, answered: 0, incomplete: 0, failed: 0, stored: 0, maxPending: 10, historySize: 100 },
    });
    expect((await b.list(false)).status).toBe(401);
    expect((await b.list(CHAT)).status).toBe(403);
    const retry = await call(b.router, 'POST', '/api/quiz/auto-results/qa-any/retry', {}, ADMIN);
    expect(retry.status).toBe(503);
    expect((await call(b.router, 'GET', '/api/quiz/auto-results/qa-any', undefined, ADMIN)).status).toBe(404);
  });
});

describe('quiz auto routes — wiring', () => {
  it('autoSink is non-null only when enabled + CHAT_API_TOKEN + AI key + capture + storage are all present', () => {
    expect(build().sink).not.toBeNull();
    expect(build({ autoEnabled: false }).sink).toBeNull();
    expect(build({ chatToken: null }).sink).toBeNull();
    expect(build({ aiConfigured: false }).sink).toBeNull();
    expect(build({ withStorage: false }).sink).toBeNull();
    // Routes are still mounted without storage: RAM-only results work.
    expect(build({ withStorage: false }).router).toBeDefined();
  });

  it('without `auto` deps the auto routes are not mounted (404) and existing quiz route still works', async () => {
    const b = build({ withAuto: false });
    expect(b.sink).toBeNull();
    expect((await b.list(ADMIN)).status).toBe(404);
    const answer = await call(b.router, 'POST', '/api/quiz/answer', { images: [{ data: PNG.toString('base64'), mimeType: 'image/png' }] }, ADMIN);
    expect(answer.status).toBe(200);
    expect(answer.json).toEqual({ question_index: '1', answers: 'A' });
  });

  it('a trigger window returning false skips uploads, and the sink filters folder/mime types', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-auto-'));
    dirs.push(dir);
    const storage = new LocalDiskObjectStorage(dir);
    const captures = new CaptureService(storage, { urlTtlSeconds: 60, maxImagesPerBatch: 50, now: () => 1 });
    const module = createQuizModule(
      { chatApiToken: CHAT, adminToken: ADMIN, provider: AIProvider.OPENAI, model: 'm', aiConfigured: true },
      {
        invocation: {} as AIInvocationService,
        agent: {} as PromptedAgentService,
        captures,
        storage,
        auto: { ...DEFAULT_QUIZ_AUTO_CONFIG, folders: ['ldb'] },
        triggerWindow: { wasTriggeredWithin: () => false, batchIndex: 1 },
        model,
        agentPort: agent,
      },
    );
    module.autoSink!.imageStored({ folder: 'ldb', index: 1, seq: 1, name: CAPTURE_NAME, mimeType: CaptureMimeType.PNG, bytes: 1 });
    module.autoSink!.imageStored({ folder: 'bach', index: 1, seq: 1, name: CAPTURE_NAME, mimeType: CaptureMimeType.PNG, bytes: 1 });
    module.autoSink!.imageStored({ folder: 'ldb', index: 1, seq: 1, name: 'x.webp', mimeType: CaptureMimeType.WEBP, bytes: 1 });
    const res = await call(module.router, 'GET', '/api/quiz/auto-results', undefined, ADMIN);
    expect(res.json.results).toEqual([]);
    expect(model.ask).not.toHaveBeenCalled();
  });
});
