import { describe, it, expect, vi } from 'vitest';
import {
  ObjectStorageQuizAutoRepository,
  QuizAutoQueue,
  QuizAutoResultStore,
  QuizAutoStatus,
  QuizAnswerMode,
  QuizAutoErrorCode,
  type QuizAutoRecord,
  type QuizAutoRepository,
  type QuizAutoCaptureRef,
  type QuizAnswer,
  type QuizTrace,
} from '../../../../src/modules/quiz';
import { ObjectPrefix } from '../../../../src/shared/storage';
import { logger } from '../../../../src/shared/logging/logger';
import { FakeObjectStorage } from '../../../support/countingAdapters';

const T0 = 1_700_000_000_000;
const TTL = 120 * 60_000;

function capture(over: Partial<QuizAutoCaptureRef> = {}): QuizAutoCaptureRef {
  return { folder: 'ldb', index: 1, name: '01-abc.png', seq: 1, mimeType: 'image/png', bytes: 123, ...over };
}

function trace(): QuizTrace {
  return { totalMs: 5, read: { ms: 2, rawText: 'raw', questions: [] }, gate: { complete: [], skipped: [] }, answer: null, check: null };
}

function storeWith(storage: FakeObjectStorage, now: () => number, over: { historySize?: number; ttlMs?: number } = {}) {
  const repo = new ObjectStorageQuizAutoRepository(storage);
  const store = new QuizAutoResultStore(repo, { historySize: over.historySize ?? 100, ttlMs: over.ttlMs ?? TTL, now });
  return { repo, store };
}

function finish(store: QuizAutoResultStore, id: string, status: QuizAutoStatus.ANSWERED | QuizAutoStatus.FAILED = QuizAutoStatus.ANSWERED): QuizAutoRecord {
  return store.update(id, (record) => ({
    ...record,
    status,
    answers: status === QuizAutoStatus.ANSWERED ? (record.answers.length ? record.answers : [{ questionIndex: '1', answers: 'A' }]) : record.answers,
    finishedAt: record.finishedAt ?? record.createdAt + 10,
    durationMs: 10,
  }))!;
}

function seed(storage: FakeObjectStorage, record: Partial<QuizAutoRecord> & { id: string; seq: number }): QuizAutoRecord {
  const full: QuizAutoRecord = {
    status: QuizAutoStatus.ANSWERED,
    capture: capture(),
    answers: [{ questionIndex: '1', answers: 'A' }],
    skipped: [],
    mode: QuizAnswerMode.AGENT,
    error: null,
    imageDeleted: false,
    createdAt: T0,
    startedAt: T0,
    finishedAt: T0 + 100,
    durationMs: 100,
    ...record,
    id: record.id,
    seq: record.seq,
  };
  storage.objects.set(`quiz-auto/records/${full.id}.json`, {
    body: Buffer.from(JSON.stringify(full)),
    contentType: 'application/json',
    metadata: {},
    lastModified: new Date(T0),
  });
  return full;
}

describe('ObjectStorageQuizAutoRepository', () => {
  it('writes records and traces under the quiz-auto/ prefix and reads them back', async () => {
    const storage = new FakeObjectStorage();
    const repo = new ObjectStorageQuizAutoRepository(storage);
    expect(ObjectPrefix.QUIZ_AUTO).toBe('quiz-auto/');
    const record: QuizAutoRecord = {
      id: 'qa-1', seq: 10, status: QuizAutoStatus.QUEUED, capture: capture(), answers: [], skipped: [], mode: null,
      error: null, imageDeleted: false, createdAt: T0, startedAt: null, finishedAt: null, durationMs: null,
    };
    await repo.putRecord(record);
    await repo.putTrace('qa-1', trace());
    expect(storage.keys()).toEqual(['quiz-auto/records/qa-1.json', 'quiz-auto/traces/qa-1.json']);
    expect(JSON.parse(storage.objects.get('quiz-auto/records/qa-1.json')!.body.toString())).toEqual(record);
    expect(await repo.getTrace('qa-1')).toEqual(trace());
    expect(await repo.getTrace('missing')).toBeNull();
    const listed = await repo.listRecords();
    expect(listed).toEqual([record]);
  });

  it('skips corrupt record/trace objects with a warning', async () => {
    const storage = new FakeObjectStorage();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const repo = new ObjectStorageQuizAutoRepository(storage);
    storage.objects.set('quiz-auto/records/bad-json.json', { body: Buffer.from('{oops'), contentType: 'application/json', metadata: {}, lastModified: new Date(T0) });
    storage.objects.set('quiz-auto/records/bad-shape.json', { body: Buffer.from(JSON.stringify({ id: 'x' })), contentType: 'application/json', metadata: {}, lastModified: new Date(T0) });
    storage.objects.set('quiz-auto/traces/bad.json', { body: Buffer.from('null'), contentType: 'application/json', metadata: {}, lastModified: new Date(T0) });
    seed(storage, { id: 'qa-good', seq: 5 });
    expect((await repo.listRecords()).map((r) => r.id)).toEqual(['qa-good']);
    expect(await repo.getTrace('bad')).toBeNull();
    expect(warn.mock.calls.filter(([line]) => String(line).includes('corrupt')).length).toBeGreaterThanOrEqual(3);
    warn.mockRestore();
  });

  it('delete removes record and trace and is idempotent', async () => {
    const storage = new FakeObjectStorage();
    const repo = new ObjectStorageQuizAutoRepository(storage);
    await repo.putRecord({ id: 'qa-2', seq: 1, status: QuizAutoStatus.QUEUED, capture: capture(), answers: [], skipped: [], mode: null, error: null, imageDeleted: false, createdAt: T0, startedAt: null, finishedAt: null, durationMs: null });
    await repo.putTrace('qa-2', trace());
    await repo.delete('qa-2');
    expect(storage.keys()).toEqual([]);
    await expect(repo.delete('qa-2')).resolves.toBeUndefined();
  });
});

describe('QuizAutoResultStore', () => {
  it('creates queued records with increasing seq and re-issues seq on every status change', () => {
    const now = { value: T0 };
    const storage = new FakeObjectStorage(() => now.value);
    const { store } = storeWith(storage, () => now.value);
    const first = store.create(capture());
    expect(first).toMatchObject({ status: QuizAutoStatus.QUEUED, seq: T0, answers: [], imageDeleted: false });
    const second = store.create(capture({ name: '02-b.png' }));
    expect(second.seq).toBe(T0 + 1);
    const running = store.update(first.id, (r) => ({ ...r, status: QuizAutoStatus.RUNNING, startedAt: T0 + 5 }))!;
    expect(running.seq).toBe(T0 + 2);
    const answered = finish(store, first.id);
    expect(answered.seq).toBeGreaterThan(running.seq);
    expect(store.hasCapture('ldb/1/01-abc.png')).toBe(true);
    expect(store.hasCapture('ldb/1/zzz.png')).toBe(false);
    expect(store.update('nope', (r) => r)).toBeNull();
  });

  it('lists ascending with and without after, applies limit, folder, status, cursor and hasMore', () => {
    const now = { value: T0 };
    const { store } = storeWith(new FakeObjectStorage(), () => now.value);
    const a = store.create(capture({ name: 'a.png', folder: 'ldb' }));
    now.value += 10;
    const b = store.create(capture({ name: 'b.png', folder: 'ldb' }));
    now.value += 10;
    const c = store.create(capture({ name: 'c.png', folder: 'bach' }));
    fill(store, a.id, QuizAutoStatus.ANSWERED);
    fill(store, b.id, QuizAutoStatus.FAILED);
    fill(store, c.id, QuizAutoStatus.ANSWERED);

    const newest = store.list({ limit: 2 });
    expect(newest.results.map((r) => r.id)).toEqual([b.id, c.id].sort((x, y) => (store.get(x)!.seq - store.get(y)!.seq)));
    expect(newest.hasMore).toBe(true);
    expect(newest.cursor).toBe(newest.results[newest.results.length - 1].seq);

    const older = store.list({ limit: 10, after: 0 });
    expect(older.results.map((r) => r.id)).toEqual([a.id, b.id, c.id].sort((x, y) => store.get(x)!.seq - store.get(y)!.seq));
    expect(older.hasMore).toBe(false);
    expect(older.cursor).toBe(store.get(older.results[2].id)!.seq);

    const empty = store.list({ limit: 10, after: older.cursor });
    expect(empty.results).toEqual([]);
    expect(empty.cursor).toBe(older.cursor);
    expect(empty.hasMore).toBe(false);

    expect(store.list({ limit: 10, folder: 'ldb' }).results.every((r) => r.capture.folder === 'ldb')).toBe(true);
    expect(store.list({ limit: 10, status: QuizAutoStatus.FAILED }).results.map((r) => r.id)).toEqual([b.id]);
    const afterA = store.list({ limit: 1, after: store.get(a.id)!.seq });
    expect(afterA.results).toHaveLength(1);
    expect(afterA.hasMore).toBe(true);
  });

  it('stats counts statuses and reports stored/maxPending/historySize', () => {
    const { store } = storeWith(new FakeObjectStorage(), () => T0);
    const a = store.create(capture({ name: 'a.png' }));
    const b = store.create(capture({ name: 'b.png' }));
    const c = store.create(capture({ name: 'c.png' }));
    const d = store.create(capture({ name: 'd.png' }));
    fill(store, a.id, QuizAutoStatus.ANSWERED);
    fill(store, b.id, QuizAutoStatus.INCOMPLETE);
    fill(store, c.id, QuizAutoStatus.FAILED);
    store.update(d.id, (r) => ({ ...r, status: QuizAutoStatus.RUNNING, startedAt: T0 }));
    expect(store.stats(true, 10)).toEqual({ enabled: true, queued: 0, running: 1, answered: 1, incomplete: 1, failed: 1, stored: 4, maxPending: 10, historySize: 100 });
    expect(store.stats(false, 3).enabled).toBe(false);
  });

  it('ring evicts the oldest ended record, never queued/running, and deletes both R2 objects', () => {
    const now = { value: T0 };
    const storage = new FakeObjectStorage(() => now.value);
    const { store } = storeWith(storage, () => now.value, { historySize: 1 });
    const running = store.create(capture({ name: '1.png' }));
    now.value += 10;
    store.update(running.id, (r) => ({ ...r, status: QuizAutoStatus.RUNNING, startedAt: now.value }));
    now.value += 10;
    const queued = store.create(capture({ name: '2.png' }));
    // No ended record exists yet, so the ring cannot trim below historySize: running + queued both stay.
    expect(store.size).toBe(2);
    expect(store.get(running.id)).not.toBeNull();
    expect(store.get(queued.id)).not.toBeNull();

    store.persistTrace(running.id, trace());
    now.value += 10;
    finish(store, running.id);
    // Now the running record ended; the ring trims the ended one (never the queued one) and deletes record + trace.
    expect(store.get(running.id)).toBeNull();
    expect(store.get(queued.id)).not.toBeNull();
    expect(store.size).toBe(1);
    expect(storage.keys('quiz-auto/records/')).toContain(`quiz-auto/records/${queued.id}.json`);
    expect(storage.keys('quiz-auto/records/')).not.toContain(`quiz-auto/records/${running.id}.json`);
    expect(storage.keys('quiz-auto/traces/')).not.toContain(`quiz-auto/traces/${running.id}.json`);
  });

  it('TTL drops ended records only (queued/running stay) and deletes record + trace', () => {
    const now = { value: T0 };
    const storage = new FakeObjectStorage(() => now.value);
    const { store } = storeWith(storage, () => now.value, { ttlMs: 1_000 });
    const done = store.create(capture({ name: 'done.png', folder: 'ldb' }));
    finish(store, done.id);
    now.value += 10;
    const running = store.create(capture({ name: 'run.png' }));
    store.update(running.id, (r) => ({ ...r, status: QuizAutoStatus.RUNNING, startedAt: now.value, finishedAt: null }));
    now.value += 2_000;
    expect(store.get(done.id)).toBeNull();
    expect(store.get(done.id)).toBeNull();
    expect(storage.keys()).not.toContain(`quiz-auto/records/${done.id}.json`);
    // queued/running records have no finishedAt, so TTL never drops them even though they are old
    expect(store.get(running.id)).not.toBeNull();
    now.value += 10_000;
    expect(store.get(running.id)).not.toBeNull();
  });

  it('markImageDeleted keeps answers and flags every matching record', () => {
    const storage = new FakeObjectStorage();
    const { store } = storeWith(storage, () => T0);
    const a = store.create(capture({ name: 'same.png' }));
    fill(store, a.id, QuizAutoStatus.ANSWERED);
    const b = store.create(capture({ name: 'same.png' }));
    const other = store.create(capture({ name: 'other.png' }));
    expect(store.markImageDeleted('ldb', 1, 'same.png')).toBe(2);
    for (const id of [a.id, b.id]) {
      const record = store.get(id)!;
      expect(record.imageDeleted).toBe(true);
      expect(record.answers).toEqual(a.answers);
    }
    expect(store.get(other.id)!.imageDeleted).toBe(false);
    expect(storage.objects.get(`quiz-auto/records/${a.id}.json`)!.body.toString()).toContain('"imageDeleted":true');
  });

  it('write-through calls putRecord/putTrace/delete and survives repository failures', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const repo: QuizAutoRepository = {
      putRecord: vi.fn(async () => undefined),
      putTrace: vi.fn(async () => undefined),
      getTrace: vi.fn(async () => null),
      listRecords: vi.fn(async () => []),
      delete: vi.fn(async () => undefined),
    };
    const store = new QuizAutoResultStore(repo, { historySize: 1, ttlMs: 1_000, now: () => T0 });
    const a = store.create(capture({ name: 'a.png' }));
    expect(repo.putRecord).toHaveBeenCalledTimes(1);
    fill(store, a.id, QuizAutoStatus.ANSWERED);
    expect(repo.putRecord).toHaveBeenCalledTimes(2);
    store.persistTrace(a.id, trace());
    expect(repo.putTrace).toHaveBeenCalledTimes(1);
    const b = store.create(capture({ name: 'b.png' }));
    expect(repo.delete).toHaveBeenCalledWith(a.id);
    expect(store.get(a.id)).toBeNull();
    expect(store.get(b.id)).not.toBeNull();

    (repo.putRecord as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('r2 down'));
    (repo.delete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('r2 down'));
    (repo.putTrace as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('r2 down'));
    const c = store.create(capture({ name: 'c.png' }));
    store.persistTrace(c.id, trace());
    expect(store.get(c.id)).not.toBeNull();
    await vi.waitFor(() => expect(warn.mock.calls.some(([line]) => String(line).includes('persist failed'))).toBe(true));

    (repo.getTrace as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('r2 down'));
    expect(await store.getTrace('missing')).toBeNull();
    warn.mockRestore();
  });

  it('hydrate reloads records, marks stale queued/running interrupted, keeps lastSeq and skips corrupt objects', async () => {
    const now = { value: T0 + 10_000 };
    const storage = new FakeObjectStorage(() => now.value);
    seed(storage, { id: 'qa-answered', seq: 500, status: QuizAutoStatus.ANSWERED, createdAt: T0, finishedAt: T0 + 100, answers: [{ questionIndex: '1', answers: ['A', 'B'] }] as QuizAnswer[], capture: capture({ name: 'a.png' }) });
    seed(storage, { id: 'qa-queued', seq: 600, status: QuizAutoStatus.QUEUED, createdAt: T0, startedAt: null, finishedAt: null, durationMs: null, answers: [], capture: capture({ name: 'q.png' }) });
    seed(storage, { id: 'qa-running', seq: 700, status: QuizAutoStatus.RUNNING, createdAt: T0, startedAt: T0 + 50, finishedAt: null, durationMs: null, capture: capture({ name: 'r.png' }) });
    storage.objects.set('quiz-auto/records/corrupt.json', { body: Buffer.from('{bad'), contentType: 'application/json', metadata: {}, lastModified: new Date(T0) });
    const { store } = storeWith(storage, () => now.value);
    const result = await store.hydrate();
    expect(result).toEqual({ loaded: 3, interrupted: 2, evicted: 0 });
    expect(store.get('qa-answered')!.answers).toEqual([{ questionIndex: '1', answers: ['A', 'B'] }]);
    for (const id of ['qa-queued', 'qa-running']) {
      const record = store.get(id)!;
      expect(record.status).toBe(QuizAutoStatus.FAILED);
      expect(record.error?.code).toBe(QuizAutoErrorCode.INTERRUPTED);
      expect(record.finishedAt).toBe(now.value);
      expect(JSON.parse(storage.objects.get(`quiz-auto/records/${id}.json`)!.body.toString()).status).toBe('failed');
    }
    const fresh = store.create(capture({ name: 'new.png' }));
    expect(fresh.seq).toBeGreaterThan(700);
    expect(await store.hydrate()).toEqual({ loaded: 0, interrupted: 0, evicted: 0 });
  });

  it('hydrate evicts expired records and over-ring records including their traces', async () => {
    const now = { value: T0 + 5_000 };
    const storage = new FakeObjectStorage(() => now.value);
    seed(storage, { id: 'qa-fresh', seq: 10, status: QuizAutoStatus.ANSWERED, createdAt: T0, finishedAt: T0 + 4_000, capture: capture({ name: 'fresh.png' }) });
    storage.objects.set('quiz-auto/traces/qa-fresh.json', { body: Buffer.from(JSON.stringify(trace())), contentType: 'application/json', metadata: {}, lastModified: new Date(T0) });
    seed(storage, { id: 'qa-expired', seq: 11, status: QuizAutoStatus.ANSWERED, createdAt: T0 - 10_000, finishedAt: T0 - 9_000, capture: capture({ name: 'old.png' }) });
    storage.objects.set('quiz-auto/traces/qa-expired.json', { body: Buffer.from(JSON.stringify(trace())), contentType: 'application/json', metadata: {}, lastModified: new Date(T0) });
    seed(storage, { id: 'qa-ended-older', seq: 12, status: QuizAutoStatus.FAILED, createdAt: T0, finishedAt: T0 + 100, capture: capture({ name: 'older.png' }) });
    const { store } = storeWith(storage, () => now.value, { historySize: 1, ttlMs: 10_000 });
    const result = await store.hydrate();
    // qa-expired is past TTL, then ring size 2 > 1 evicts the oldest ended (qa-ended-older).
    expect(result).toEqual({ loaded: 3, interrupted: 0, evicted: 2 });
    expect(store.get('qa-fresh')).not.toBeNull();
    expect(store.get('qa-expired')).toBeNull();
    expect(store.get('qa-ended-older')).toBeNull();
    expect(storage.keys()).toEqual(['quiz-auto/records/qa-fresh.json', 'quiz-auto/traces/qa-fresh.json']);
  });

  it('hydrate with a failing repository returns an empty store and never throws', async () => {
    const storage = new FakeObjectStorage();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    storage.faults.failNext('list');
    const { store } = storeWith(storage, () => T0);
    await expect(store.hydrate()).resolves.toEqual({ loaded: 0, interrupted: 0, evicted: 0 });
    expect(store.size).toBe(0);
    expect(warn.mock.calls.some(([line]) => String(line).includes('hydrate failed'))).toBe(true);
    warn.mockRestore();
  });
});

function fill(store: QuizAutoResultStore, id: string, status: QuizAutoStatus): QuizAutoRecord {
  return store.update(id, (r) => ({ ...r, status, finishedAt: r.finishedAt ?? r.createdAt + 1, durationMs: 1 }))!;
}

describe('QuizAutoQueue', () => {
  it('returns the evicted oldest job when full and keeps FIFO order otherwise', () => {
    const queue = new QuizAutoQueue(2);
    const job = (id: string) => ({ recordId: id, capture: capture({ name: `${id}.png` }) });
    expect(queue.enqueue(job('a'))).toBeNull();
    expect(queue.enqueue(job('b'))).toBeNull();
    expect(queue.length).toBe(2);
    const evicted = queue.enqueue(job('c'));
    expect(evicted?.recordId).toBe('a');
    expect(queue.shift()?.recordId).toBe('b');
    expect(queue.shift()?.recordId).toBe('c');
    expect(queue.shift()).toBeUndefined();
  });
});
