import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  CaptureQuizAutoSink,
  DEFAULT_QUIZ_AUTO_CONFIG,
  ObjectStorageQuizAutoRepository,
  QuizAnswerMode,
  QuizAutoAnswerService,
  QuizAutoErrorCode,
  QuizAutoQueue,
  QuizAutoResultStore,
  QuizAutoStatus,
  QuizOutcome,
  QuizSkipReason,
  type QuizAnswerResult,
  type QuizAutoAnswerPort,
  type QuizAutoConfig,
  type QuizAutoStoredImage,
  type QuizAutoCaptureRef,
  type QuizTrace,
  type QuizTriggerWindowPort,
} from '../../../../src/modules/quiz';
import { CaptureMimeType } from '../../../../src/modules/capture';
import {
  ConflictError,
  NotFoundError,
  ServiceDisabledError,
  UpstreamError,
  ValidationError,
} from '../../../../src/shared/errors';
import { logger } from '../../../../src/shared/logging/logger';
import { FakeObjectStorage } from '../../../support/countingAdapters';

const T0 = 1_700_000_000_000;

function image(over: Partial<QuizAutoStoredImage> = {}): QuizAutoStoredImage {
  return { folder: 'ldb', index: 1, seq: 1, name: '01-abc.png', mimeType: 'image/png', bytes: 100, ...over };
}

function trace(): QuizTrace {
  return { totalMs: 5, read: { ms: 2, rawText: 'SECRET RAW TEXT', questions: [] }, gate: { complete: [], skipped: [] }, answer: null, check: null };
}

function answered(): QuizAnswerResult {
  return {
    outcome: QuizOutcome.ANSWERED,
    answers: [{ questionIndex: '1', answers: 'A' }],
    skipped: [{ questionIndex: '2', reasons: [QuizSkipReason.OPTION_CUT_OFF] }],
    mode: QuizAnswerMode.AGENT,
    trace: trace(),
  };
}

function incomplete(): QuizAnswerResult {
  return {
    outcome: QuizOutcome.INCOMPLETE,
    skipped: [{ questionIndex: '2', reasons: [QuizSkipReason.OPTION_CUT_OFF] }],
    mode: null,
    trace: trace(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fakeQuiz(handler?: (request: { images: []; captures: { folder: string; index: number; name: string }[] }, options: { trace: true; admin: true }) => Promise<QuizAnswerResult>) {
  const answer = vi.fn(async (request: { images: []; captures: { folder: string; index: number; name: string }[] }, options: { trace: true; admin: true }) => (
    handler ? handler(request, options) : answered()
  ));
  const port: QuizAutoAnswerPort = { answer };
  return { port, answer };
}

interface SetupOptions {
  quiz?: QuizAutoAnswerPort;
  config?: Partial<QuizAutoConfig>;
  trigger?: QuizTriggerWindowPort | null;
  now?: () => number;
  maxPending?: number;
  historySize?: number;
  ttlMs?: number;
  storage?: FakeObjectStorage;
}

function setup(opts: SetupOptions = {}) {
  const now = opts.now ?? (() => T0);
  const storage = opts.storage ?? new FakeObjectStorage(now);
  const repo = new ObjectStorageQuizAutoRepository(storage);
  const store = new QuizAutoResultStore(repo, { historySize: opts.historySize ?? 100, ttlMs: opts.ttlMs ?? 120 * 60_000, now });
  const queue = new QuizAutoQueue(opts.maxPending ?? 10);
  const quiz = opts.quiz ?? fakeQuiz().port;
  const config: QuizAutoConfig = { ...DEFAULT_QUIZ_AUTO_CONFIG, folders: ['ldb'], ...opts.config };
  const service = new QuizAutoAnswerService(config, { quiz, store, queue, triggerWindow: opts.trigger === undefined ? null : opts.trigger, now });
  return { storage, repo, store, queue, service, config, now };
}

function only(service: QuizAutoAnswerService) {
  const page = service.list({ limit: 100 });
  expect(page.results).toHaveLength(1);
  return page.results[0];
}

afterEach(() => vi.restoreAllMocks());

describe('QuizAutoAnswerService — worker', () => {
  it('queued → running → answered, calls QuizAnswerService.answer with captures + trace/admin, re-issues seq, stores trace', async () => {
    const now = { value: T0 };
    const { port, answer } = fakeQuiz();
    const { service, storage } = setup({ quiz: port, now: () => now.value });
    service.onImageStored(image());
    const queued = only(service);
    expect(queued.status).toBe(QuizAutoStatus.QUEUED);
    expect(queued.seq).toBe(T0);
    await vi.waitFor(() => expect(only(service).status).toBe(QuizAutoStatus.ANSWERED));
    const done = only(service);
    expect(done.seq).toBeGreaterThan(queued.seq);
    expect(done.answers).toEqual([{ questionIndex: '1', answers: 'A' }]);
    expect(done.skipped).toEqual([{ questionIndex: '2', reasons: [QuizSkipReason.OPTION_CUT_OFF] }]);
    expect(done.mode).toBe(QuizAnswerMode.AGENT);
    expect(done.error).toBeNull();
    expect(done.startedAt).not.toBeNull();
    expect(done.finishedAt).not.toBeNull();
    expect(done.durationMs).toBeGreaterThanOrEqual(0);
    expect(answer).toHaveBeenCalledWith(
      { images: [], captures: [{ folder: 'ldb', index: 1, name: '01-abc.png' }] },
      { trace: true, admin: true },
    );
    expect(await service.getTrace(done.id)).toEqual(trace());
    await vi.waitFor(() => expect(storage.keys('quiz-auto/')).toEqual([
      `quiz-auto/records/${done.id}.json`,
      `quiz-auto/traces/${done.id}.json`,
    ]));
  });

  it('maps an INCOMPLETE outcome to status incomplete with skipped reasons', async () => {
    const { service } = setup({ quiz: fakeQuiz(async () => incomplete()).port });
    service.onImageStored(image());
    await vi.waitFor(() => expect(only(service).status).toBe(QuizAutoStatus.INCOMPLETE));
    const record = only(service);
    expect(record.answers).toEqual([]);
    expect(record.skipped).toEqual([{ questionIndex: '2', reasons: [QuizSkipReason.OPTION_CUT_OFF] }]);
    expect(record.mode).toBeNull();
    expect(await service.getTrace(record.id)).not.toBeNull();
  });

  it('runs one job at a time (serial worker) and continues with the next job', async () => {
    const first = deferred<QuizAnswerResult>();
    const calls: string[] = [];
    const quiz = fakeQuiz((request) => {
      calls.push(request.captures[0].name);
      return request.captures[0].name === '01-abc.png' ? first.promise : Promise.resolve(answered());
    });
    const { service } = setup({ quiz: quiz.port });
    service.onImageStored(image({ name: '01-abc.png' }));
    service.onImageStored(image({ name: '02-def.png' }));
    await vi.waitFor(() => expect(calls).toEqual(['01-abc.png']));
    const records = service.list({ limit: 100 }).results;
    const byName = (name: string) => records.find((r) => r.capture.name === name)!;
    expect(byName('01-abc.png').status).toBe(QuizAutoStatus.RUNNING);
    expect(byName('02-def.png').status).toBe(QuizAutoStatus.QUEUED);
    first.resolve(answered());
    await vi.waitFor(() => expect(service.list({ limit: 100 }).results.every((r) => r.status === QuizAutoStatus.ANSWERED)).toBe(true));
    expect(calls).toEqual(['01-abc.png', '02-def.png']);
  });

  it.each([
    ['quiz_disabled', new ServiceDisabledError('off'), QuizAutoErrorCode.QUIZ_DISABLED],
    ['image_not_found', new NotFoundError('gone'), QuizAutoErrorCode.IMAGE_NOT_FOUND],
    ['invalid_image', new ValidationError('bad'), QuizAutoErrorCode.INVALID_IMAGE],
    ['upstream_error', new UpstreamError('model 500'), QuizAutoErrorCode.UPSTREAM_ERROR],
    ['internal_error', new Error('boom'), QuizAutoErrorCode.INTERNAL_ERROR],
  ])('maps %s to failed/%s and keeps processing the next job', async (_label, error, code) => {
    const quiz = fakeQuiz(async (request) => {
      if (request.captures[0].name === '01-abc.png') throw error;
      return answered();
    });
    const { service } = setup({ quiz: quiz.port });
    service.onImageStored(image({ name: '01-abc.png' }));
    service.onImageStored(image({ name: '02-def.png' }));
    await vi.waitFor(() => {
      const list = service.list({ limit: 100 }).results;
      expect(list).toHaveLength(2);
      expect(list.every((r) => r.finishedAt !== null)).toBe(true);
    });
    const records = service.list({ limit: 100 }).results;
    const failed = records.find((r) => r.capture.name === '01-abc.png')!;
    expect(failed.status).toBe(QuizAutoStatus.FAILED);
    expect(failed.error?.code).toBe(code);
    expect(failed.error?.message).toBeTruthy();
    expect(records.find((r) => r.capture.name === '02-def.png')!.status).toBe(QuizAutoStatus.ANSWERED);
  });

  it('times out a hung job with timeout and moves on to the next', async () => {
    const quiz = fakeQuiz((request) => {
      if (request.captures[0].name === '01-abc.png') return new Promise<QuizAnswerResult>(() => undefined);
      return Promise.resolve(answered());
    });
    const { service } = setup({ quiz: quiz.port, config: { jobTimeoutMs: 20 } });
    service.onImageStored(image({ name: '01-abc.png' }));
    service.onImageStored(image({ name: '02-def.png' }));
    await vi.waitFor(() => {
      const list = service.list({ limit: 100 }).results;
      expect(list).toHaveLength(2);
      expect(list.every((r) => r.finishedAt !== null)).toBe(true);
    }, { timeout: 2_000 });
    const records = service.list({ limit: 100 }).results;
    const timedOut = records.find((r) => r.capture.name === '01-abc.png')!;
    expect(timedOut.status).toBe(QuizAutoStatus.FAILED);
    expect(timedOut.error?.code).toBe(QuizAutoErrorCode.TIMEOUT);
    expect(records.find((r) => r.capture.name === '02-def.png')!.status).toBe(QuizAutoStatus.ANSWERED);
  });

  it('returns from imageStored synchronously without waiting for the AI', () => {
    const pending = deferred<QuizAnswerResult>();
    const { service } = setup({ quiz: fakeQuiz(() => pending.promise).port });
    const started = Date.now();
    const result = service.onImageStored(image());
    expect(result).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(50);
    expect(only(service).status).toBe(QuizAutoStatus.QUEUED);
    pending.resolve(answered());
  });
});

describe('QuizAutoAnswerService — filter, dedupe, queue limit', () => {
  it('filters folder, mime, trigger batch/window and dedupes the capture key (F2–F5)', () => {
    const trigger: QuizTriggerWindowPort = { wasTriggeredWithin: vi.fn(() => false), batchIndex: 3 };
    const { service } = setup({ trigger });
    service.onImageStored(image({ folder: 'bach' }));
    service.onImageStored(image({ mimeType: 'image/webp' }));
    service.onImageStored(image({ index: 1 }));
    service.onImageStored(image({ name: '02-b.png' }));
    expect(service.list({ limit: 100 }).results).toEqual([]);

    (trigger.wasTriggeredWithin as ReturnType<typeof vi.fn>).mockReturnValue(true);
    service.onImageStored(image({ index: 3, name: '03-c.png' }));
    service.onImageStored(image({ index: 3, name: '03-c.png' }));
    expect(trigger.wasTriggeredWithin).toHaveBeenCalledWith(DEFAULT_QUIZ_AUTO_CONFIG.triggerWindowMs);
    const results = service.list({ limit: 100 }).results;
    expect(results).toHaveLength(1);
    expect(results[0].capture).toMatchObject({ folder: 'ldb', index: 3, name: '03-c.png' });
  });

  it('evicts the oldest queued job when the queue is full (failed/queue_full) while the running job is untouched', async () => {
    const first = deferred<QuizAnswerResult>();
    const quiz = fakeQuiz((request) => (request.captures[0].name === '01-a.png' ? first.promise : Promise.resolve(answered())));
    const { service } = setup({ quiz: quiz.port, maxPending: 1 });
    service.onImageStored(image({ name: '01-a.png', seq: 1 }));
    await vi.waitFor(() => expect(only(service).status).toBe(QuizAutoStatus.RUNNING));
    service.onImageStored(image({ name: '02-b.png', seq: 2 }));
    service.onImageStored(image({ name: '03-c.png', seq: 3 }));
    const byName = (name: string) => service.list({ limit: 100 }).results.find((r) => r.capture.name === name)!;
    expect(byName('01-a.png').status).toBe(QuizAutoStatus.RUNNING);
    expect(byName('02-b.png').status).toBe(QuizAutoStatus.FAILED);
    expect(byName('02-b.png').error?.code).toBe(QuizAutoErrorCode.QUEUE_FULL);
    expect(byName('03-c.png').status).toBe(QuizAutoStatus.QUEUED);
    first.resolve(answered());
    await vi.waitFor(() => {
      expect(byName('01-a.png').status).toBe(QuizAutoStatus.ANSWERED);
      expect(byName('03-c.png').status).toBe(QuizAutoStatus.ANSWERED);
    });
    expect(byName('02-b.png').status).toBe(QuizAutoStatus.FAILED);
  });
});

describe('QuizAutoAnswerService — imageDeleted, retry, disabled', () => {
  it('marks imageDeleted keeping answers and rejects retry with 409', async () => {
    const { service } = setup();
    service.onImageStored(image());
    await vi.waitFor(() => expect(only(service).status).toBe(QuizAutoStatus.ANSWERED));
    const original = only(service);
    service.onImageDeleted('ldb', 1, '01-abc.png');
    const marked = only(service);
    expect(marked.imageDeleted).toBe(true);
    expect(marked.answers).toEqual(original.answers);
    expect(() => service.retry(original.id)).toThrow(ConflictError);
  });

  it('retry creates a new queued record for the same capture; unknown id is 404; disabled is 503', async () => {
    const { service } = setup();
    service.onImageStored(image());
    await vi.waitFor(() => expect(only(service).status).toBe(QuizAutoStatus.ANSWERED));
    const original = only(service);
    const retried = service.retry(original.id);
    expect(retried.id).not.toBe(original.id);
    expect(retried.status).toBe(QuizAutoStatus.QUEUED);
    expect(retried.capture).toEqual(original.capture);
    expect(() => service.retry('missing')).toThrow(NotFoundError);
    await vi.waitFor(() => expect(service.list({ limit: 100 }).results.filter((r) => r.status === QuizAutoStatus.ANSWERED)).toHaveLength(2));

    const disabled = setup({ config: { enabled: false } });
    expect(disabled.service.list({ limit: 20 })).toMatchObject({
      enabled: false, results: [], cursor: 0, hasMore: false,
      stats: { enabled: false, stored: 0 },
    });
    expect(() => disabled.service.retry(original.id)).toThrow(ServiceDisabledError);
    disabled.service.onImageStored(image({ name: 'ignored.png' }));
    expect(disabled.service.list({ limit: 20 }).results).toEqual([]);
  });
});

describe('QuizAutoAnswerService — logs, hydrate, capture sink', () => {
  it('logs milestones with [quiz-auto] but never the stem, raw text or answers', async () => {
    const lines: string[] = [];
    vi.spyOn(logger, 'info').mockImplementation((msg: string) => { lines.push(msg); });
    vi.spyOn(logger, 'warn').mockImplementation((msg: string) => { lines.push(msg); });
    const quiz = fakeQuiz(async () => ({
      outcome: QuizOutcome.ANSWERED,
      answers: [{ questionIndex: '1', answers: 'C' }],
      skipped: [],
      mode: QuizAnswerMode.AGENT,
      trace: { ...trace(), read: { ms: 1, rawText: 'SECRET RAW TEXT', questions: [{ questionIndex: '1', stem: 'SECRET STEM', options: [], selection: 'single' as never, cutOff: false, unreadable: [] }] } } as QuizTrace,
    }));
    const { service } = setup({ quiz: quiz.port });
    service.onImageStored(image());
    await vi.waitFor(() => expect(service.list({ limit: 10 }).results[0]?.status).toBe(QuizAutoStatus.ANSWERED));
    const autoLines = lines.filter((line) => line.startsWith('[quiz-auto]'));
    expect(autoLines.length).toBeGreaterThanOrEqual(2);
    expect(autoLines.some((line) => line.includes('status=answered'))).toBe(true);
    expect(autoLines.some((line) => line.includes('answers=1'))).toBe(true);
    const joined = autoLines.join('\n');
    // The compact log carries the capture key (02 §5) but never question text, answers or raw model output.
    expect(joined).toContain('capture=ldb/1/01-abc.png');
    expect(joined).not.toContain('SECRET STEM');
    expect(joined).not.toContain('SECRET RAW TEXT');
    expect(joined).not.toContain('"C"');
  });

  it('hydrate reloads from R2, marks stale queued/running interrupted, and continues the seq sequence', async () => {
    const now = { value: T0 + 5_000 };
    const storage = new FakeObjectStorage(() => now.value);
    const repo = new ObjectStorageQuizAutoRepository(storage);
    const captureRef: QuizAutoCaptureRef = { folder: 'ldb', index: 1, name: 'old.png', seq: 1, mimeType: 'image/png', bytes: 10 };
    const base = {
      capture: captureRef, answers: [], skipped: [], mode: null, error: null, imageDeleted: false,
      createdAt: T0, startedAt: null, finishedAt: null, durationMs: null,
    };
    await repo.putRecord({ ...base, id: 'qa-old-done', seq: 900, status: QuizAutoStatus.ANSWERED, answers: [{ questionIndex: '1', answers: 'B' }], finishedAt: T0 + 100, durationMs: 100 });
    await repo.putRecord({ ...base, id: 'qa-old-run', seq: 1_000, status: QuizAutoStatus.RUNNING, startedAt: T0 + 10 });

    const { service } = setup({ storage, now: () => now.value });
    const result = await service.hydrate();
    expect(result).toEqual({ loaded: 2, interrupted: 1, evicted: 0 });
    expect(service.get('qa-old-done')!.answers).toEqual([{ questionIndex: '1', answers: 'B' }]);
    expect(service.get('qa-old-run')).toMatchObject({
      status: QuizAutoStatus.FAILED,
      error: { code: QuizAutoErrorCode.INTERRUPTED },
    });
    const fresh = { service: service };
    fresh.service.onImageStored(image({ name: 'new.png', seq: 2 }));
    const list = fresh.service.list({ limit: 100 }).results;
    expect(list.find((r) => r.capture.name === 'new.png')!.seq).toBeGreaterThan(1_000);
  });

  it('CaptureQuizAutoSink forwards calls synchronously, returns undefined and swallows failures', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const auto = { onImageStored: vi.fn(), onImageDeleted: vi.fn() };
    const sink = new CaptureQuizAutoSink(auto);
    const stored = { ...image(), mimeType: CaptureMimeType.PNG };
    expect(sink.imageStored(stored)).toBeUndefined();
    expect(auto.onImageStored).toHaveBeenCalledWith(stored);
    sink.imageDeleted('ldb', 1, '01-abc.png');
    expect(auto.onImageDeleted).toHaveBeenCalledWith('ldb', 1, '01-abc.png');

    auto.onImageStored.mockImplementation(() => { throw new Error('boom stored'); });
    auto.onImageDeleted.mockImplementation(() => { throw new Error('boom deleted'); });
    expect(() => sink.imageStored(stored)).not.toThrow();
    expect(() => sink.imageDeleted('ldb', 1, '01-abc.png')).not.toThrow();
    expect(warn.mock.calls.some(([line]) => String(line).includes('imageStored listener failed'))).toBe(true);
    expect(warn.mock.calls.some(([line]) => String(line).includes('imageDeleted listener failed'))).toBe(true);
  });
});
