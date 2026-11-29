import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { Readable } from 'stream';
import type { IncomingMessage, ServerResponse } from 'http';
import { AgentToolName, ToolBudgetGroup } from '../../../../src/modules/agent/domain';
import {
  ChartKind,
  CanvasChartRenderer,
  DatasetIngestService,
  DatasetRejectedError,
  DatasetTask,
  ModelStyle,
  ObjectStorageDatasetRepository,
  TabularReaderRegistry,
  ColumnType,
  chunkRow,
  materialize,
  createDatasetModule,
  untracedNumbers,
  type DatasetManifest,
  type DatasetModule,
  type DatasetRow,
  type DatasetSettings,
} from '../../../../src/modules/dataset';
import { gzipSync } from 'zlib';
import { ObjectPrefix } from '../../../../src/shared/storage';
import { FakeObjectStorage } from '../../../support/countingAdapters';
import { FIXED_NOW, datasetSettings, fixture, readTables } from '../../../support/datasetFixture';

const TOKEN = 'chat-token';
const SKILLS: Record<string, string> = {
  'skill.dataset.context': 'CONTEXT SKILL',
  'skill.dataset.eda': 'EDA SKILL',
  'skill.dataset.model': 'MODEL SKILL',
};

let storage: FakeObjectStorage;
let clock: number;

function build(settings: Partial<DatasetSettings> = {}, charts: boolean | null = false): DatasetModule {
  return createDatasetModule(
    { settings: datasetSettings(settings), chatApiToken: TOKEN },
    { storage, skills: (id) => SKILLS[id] ?? null, charts: charts === true ? new CanvasChartRenderer() : charts === false ? null : null, now: () => new Date(clock) },
  );
}

beforeEach(() => {
  clock = FIXED_NOW.getTime();
  storage = new FakeObjectStorage(() => clock);
});

/** Ingest pipeline + storage layout (02 §1, D4, D5, AC4, AC9). */
describe('DatasetIngestService', () => {
  it('stores raw + IR chunks + manifest + profile + inspect under datasets/<id>/ only', async () => {
    const module = build({ chunkRows: 20 });
    const summary = await module.ingest!.ingest({ bytes: fixture('sales.xlsx'), fileName: 'sales.xlsx', conversationKey: 'conv-1' });
    expect(summary.id).toMatch(/^ds_[0-9a-f]{24}$/);
    expect(summary.tables.map((t) => [t.name, t.rows])).toEqual([['DonHang', 61], ['KhachHang', 20], ['SanPham', 5]]);
    const keys = [...storage.objects.keys()];
    expect(keys.every((k) => k.startsWith(ObjectPrefix.DATASETS))).toBe(true);
    expect(keys).toEqual(expect.arrayContaining([
      `datasets/${summary.id}/raw.xlsx`, `datasets/${summary.id}/manifest.json`, `datasets/${summary.id}/profile.json`, `datasets/${summary.id}/inspect.md`,
      `datasets/_conversations/conv-1.json`,
    ]));
    const generation = (await module.queries!.manifest(summary.id)).irGeneration;
    expect(keys).toEqual(expect.arrayContaining([`datasets/${summary.id}/ir/${generation}/0/0.json.gz`, `datasets/${summary.id}/ir/${generation}/0/3.json.gz`]));
    const { table } = await module.queries!.table(summary.id, 'DonHang');
    expect((await materialize(table)).rows).toHaveLength(61);
  });

  it('the same bytes are never parsed twice (sha256 index) — AC4', async () => {
    const module = build();
    const spy = vi.spyOn(TabularReaderRegistry.prototype, 'read');
    const first = await module.ingest!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' });
    const second = await module.ingest!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv', conversationKey: 'conv-2' });
    expect(second.id).toBe(first.id);
    expect(second.reused).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect((await module.queries!.manifest(first.id)).conversations).toEqual(['conv-2']);
  });

  it('rejections carry the reason; too large files are refused before parsing', async () => {
    const module = build({}, null);
    await expect(module.ingest!.ingest({ bytes: fixture('zip-bomb.zip'), fileName: 'zip-bomb.zip' })).rejects.toThrow(DatasetRejectedError);
    const small = build({ limits: { ...datasetSettings().limits, maxBytes: 100 } });
    await expect(small.ingest!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' })).rejects.toThrow(/DATASET_MAX_BYTES/);
    expect([...storage.objects.keys()]).toEqual([]);
  });

  it('dataset_reingest reads the stored raw file again with the forced encoding, same id', async () => {
    const module = build();
    const summary = await module.ingest!.ingest({ bytes: fixture('enc-tcvn3.csv'), fileName: 'enc-tcvn3.csv' });
    const manifest = await module.ingest!.reingest(summary.id, 'windows-1252');
    expect(manifest.id).toBe(summary.id);
    expect(manifest.encodingOverride).toBe('windows-1252');
    module.queries!.forget(summary.id);
    const { table } = await module.queries!.table(summary.id);
    expect((await materialize(table)).rows[0].o[1]).toBe('Hµ Néi');
  });

  it('inspect.md: sections, numbers from the profile and the pandas cells (no LLM)', async () => {
    const module = build();
    const summary = await module.ingest!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' });
    const md = await module.queries!.inspect(summary.id);
    expect(md).toContain('## 📊 Inspect — orders.csv');
    expect(md).toContain('**61 dòng × 10 cột**');
    expect(md).toContain('dòng trùng 1');
    expect(md).toContain('`duplicate_rows`');
    expect(md).toContain('### 🐍 Gợi ý cell Python (vấn đề → giải pháp → code)');
    expect(md).toContain('```python');
  });

  it('inspect histograms are real PNGs in the dark theme renderer (D7)', async () => {
    const module = build({ inspectCharts: 2 }, true);
    const summary = await module.ingest!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' });
    const manifest = await module.queries!.manifest(summary.id);
    expect(manifest.inspectCharts).toHaveLength(2);
    const png = await module.queries!.chart(summary.id, manifest.inspectCharts[0]);
    expect(png!.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('retention deletes datasets older than DATASET_TTL_DAYS and their index files (object storage only)', async () => {
    const module = build({ ttlDays: 30 });
    const old = await module.ingest!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv', conversationKey: 'old' });
    clock += 40 * 86_400_000;
    const fresh = await module.ingest!.ingest({ bytes: fixture('customers.csv'), fileName: 'customers.csv', conversationKey: 'new' });
    const result = await module.retention!.sweep();
    expect(result.datasets).toBe(1);
    const keys = [...storage.objects.keys()];
    expect(keys.some((k) => k.includes(old.id))).toBe(false);
    expect(keys.some((k) => k.includes(fresh.id))).toBe(true);
    expect(keys).not.toContain('datasets/_conversations/old.json');
  });

  it('two ingests run concurrently at most DATASET_MAX_CONCURRENT_INGEST at a time', async () => {
    const module = build({ maxConcurrentIngest: 1 });
    let active = 0;
    let peak = 0;
    const original = TabularReaderRegistry.prototype.read;
    const spy = vi.spyOn(TabularReaderRegistry.prototype, 'read').mockImplementation(async function (this: TabularReaderRegistry, ...args) {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      try {
        return await original.apply(this, args);
      } finally {
        active--;
      }
    });
    await Promise.all([
      module.ingest!.ingest({ bytes: fixture('orders.csv'), fileName: 'a.csv' }),
      module.ingest!.ingest({ bytes: fixture('customers.csv'), fileName: 'b.csv' }),
    ]);
    spy.mockRestore();
    expect(peak).toBe(1);
  });
});

/** Turns: hold context per conversation, /inspect without LLM, tools for /eda and /model (02 §4, 03). */
describe('DatasetTurnService + tools', () => {
  it('a dataset attached once stays in every later turn of the conversation (hold context)', async () => {
    const module = build();
    const turns = module.turns!;
    const a = await turns.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv', conversationKey: 'conv-x' });
    const later = await turns.prepare({ conversationKey: 'conv-x', question: 'doanh thu theo tỉnh?' });
    expect(later!.datasets.map((d) => d.id)).toEqual([a.id]);
    expect(later!.forceAgent).toBe(true);
    expect(later!.contextBlock).toContain('CONTEXT SKILL');
    expect(later!.contextBlock).toContain(`Dataset \`${a.id}\``);
    expect(later!.contextBlock).not.toContain('DH0001');
    expect(await turns.prepare({ conversationKey: 'other-conv', question: 'hi' })).toBeNull();
  });

  it('explicit datasetIds join the conversation; newest first, capped at DATASET_MAX_PER_REQUEST', async () => {
    const module = build({ maxPerRequest: 2 });
    const turns = module.turns!;
    const ids = [];
    for (const name of ['orders.csv', 'customers.csv', 'products.csv']) ids.push((await turns.ingest({ bytes: fixture(name), fileName: name })).id);
    const prepared = await turns.prepare({ conversationKey: 'c', datasetIds: ids, question: 'q' });
    expect(prepared!.datasets).toHaveLength(2);
    const next = await turns.prepare({ conversationKey: 'c', question: 'q2' });
    expect(next!.datasets.map((d) => d.id)).toEqual([ids[1], ids[0]]);
  });

  it('/inspect answers from the cached report with no model; no dataset → a clear direct answer', async () => {
    const module = build({ inspectCharts: 1 }, true);
    const turns = module.turns!;
    expect((await turns.prepare({ task: DatasetTask.INSPECT, question: '' }))!.directAnswer).toMatch(/Chưa có file dữ liệu/);
    const s = await turns.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv', conversationKey: 'c' });
    const inspect = await turns.prepare({ conversationKey: 'c', task: DatasetTask.INSPECT, question: '' });
    expect(inspect!.directAnswer).toContain('## 📊 Inspect — orders.csv');
    expect(inspect!.tools).toEqual([]);
    expect(inspect!.directCharts).toEqual([expect.objectContaining({ datasetId: s.id })]);
  });

  it('/eda and /model add their skill; /model carries the chosen style', async () => {
    const module = build();
    await module.turns!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv', conversationKey: 'c' });
    expect((await module.turns!.prepare({ conversationKey: 'c', task: DatasetTask.EDA, question: 'q' }))!.contextBlock).toContain('EDA SKILL');
    const model = await module.turns!.prepare({ conversationKey: 'c', task: DatasetTask.MODEL, modelStyle: ModelStyle.STAR, question: 'q' });
    expect(model!.contextBlock).toContain('MODEL SKILL');
    expect(model!.contextBlock).toContain('model_style: star');
  });

  it('the 7 tools: dataset budget, reference material, scoped to the turn’s datasets', async () => {
    const module = build({}, true);
    const turns = module.turns!;
    const orders = await turns.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv', conversationKey: 'c' });
    const customers = await turns.ingest({ bytes: fixture('customers.csv'), fileName: 'customers.csv', conversationKey: 'c' });
    const other = await turns.ingest({ bytes: fixture('products.csv'), fileName: 'products.csv', conversationKey: 'elsewhere' });
    const prepared = (await turns.prepare({ conversationKey: 'c', task: DatasetTask.EDA, question: 'q' }))!;
    const tools = Object.fromEntries(prepared.tools.map((t) => [t.name, t]));
    expect(Object.keys(tools).sort()).toEqual([
      AgentToolName.DATASET_AGGREGATE, AgentToolName.DATASET_CHART, AgentToolName.DATASET_PROFILE, AgentToolName.DATASET_PYTHON_CELLS,
      AgentToolName.DATASET_REINGEST, AgentToolName.DATASET_RELATIONS, AgentToolName.DATASET_SAMPLE,
    ].sort());
    for (const tool of prepared.tools) {
      expect(tool.budgetGroup).toBe(ToolBudgetGroup.DATASET);
      expect(tool.referenceMaterial).toBe(true);
    }
    const profile = await tools[AgentToolName.DATASET_PROFILE].execute({ dataset_id: orders.id, table: 'orders', columns: ['so_luong'] });
    expect(JSON.parse(profile.content).columnProfiles[0].numeric.max).toBe(500);
    const agg = await tools[AgentToolName.DATASET_AGGREGATE].execute({ dataset_id: orders.id, table: 'orders', group_by: [{ col: 'trang_thai' }], metrics: [{ fn: 'count', as: 'n' }], sort: [{ by: 'n', dir: 'desc' }] });
    expect(agg.content).toMatch(/\| trang_thai \| n \|/);
    const sample = await tools[AgentToolName.DATASET_SAMPLE].execute({ dataset_id: orders.id, table: 'orders', n: 2 });
    expect(sample.content).toContain('DH0001');
    const chart = await tools[AgentToolName.DATASET_CHART].execute({ dataset_id: orders.id, kind: 'bar', table: 'orders', aggregate: { group_by: [{ col: 'tinh' }], metrics: [{ fn: 'sum', col: 'thanh_tien' }] } });
    expect(chart.content).toMatch(/Biểu đồ ch_[0-9a-f]{16}/);
    expect(prepared.charts()).toHaveLength(1);
    const relations = await tools[AgentToolName.DATASET_RELATIONS].execute({});
    expect(relations.content).toContain('@startuml');
    expect(relations.content).toContain('CREATE TABLE');
    expect(relations.content).toContain(customers.id ? 'KH099' : '');
    const cells = await tools[AgentToolName.DATASET_PYTHON_CELLS].execute({ dataset_id: orders.id });
    expect(cells.content).toContain('```python');
    await expect(tools[AgentToolName.DATASET_PROFILE].execute({ dataset_id: other.id })).rejects.toThrow(/not attached to this conversation/);
    await expect(tools[AgentToolName.DATASET_AGGREGATE].execute({ dataset_id: orders.id, table: 'orders', group_by: [{ col: 'nope' }] })).rejects.toThrow(/unknown column/);
  });

  it('charts per answer are capped (DATASET_MAX_CHARTS_PER_ANSWER)', async () => {
    const module = build({ maxChartsPerAnswer: 1 }, true);
    const s = await module.turns!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv', conversationKey: 'c' });
    const prepared = (await module.turns!.prepare({ conversationKey: 'c', question: 'q' }))!;
    const chart = prepared.tools.find((t) => t.name === AgentToolName.DATASET_CHART)!;
    await chart.execute({ dataset_id: s.id, kind: ChartKind.HISTOGRAM, table: 'orders', column: 'don_gia' });
    expect((await chart.execute({ dataset_id: s.id, kind: ChartKind.HISTOGRAM, table: 'orders', column: 'so_luong' })).content).toMatch(/Đã đủ 1 biểu đồ/);
    expect(prepared.charts()).toHaveLength(1);
  });

  it('numbers in an answer that no tool returned are reported (03 §2)', () => {
    expect(untracedNumbers('Doanh thu 1.234.567 đ, tăng 15,3% so với 999.999', ['| x | 1234567 |', 'share 0.153'])).toEqual(['999.999']);
    expect(untracedNumbers('Năm 2026 có 3 nhóm', [])).toEqual([]);
  });
});

/** `/api/datasets` (D9): raw upload, manifest, inspect, chart — CHAT_API_TOKEN everywhere. */
describe('/api/datasets routes', () => {
  async function call(module: DatasetModule, method: string, url: string, opts: { token?: string; body?: Buffer; headers?: Record<string, string> } = {}) {
    let status = 0;
    let headers: Record<string, string> = {};
    let raw: Buffer = Buffer.alloc(0);
    const res = {
      headersSent: false,
      setHeader: (n: string, v: string) => { headers[n] = String(v); },
      writeHead: (code: number, h?: Record<string, string>) => { status = code; headers = { ...headers, ...(h ?? {}) }; },
      end: (chunk?: string | Buffer) => { raw = chunk === undefined ? Buffer.alloc(0) : Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); },
    } as unknown as ServerResponse;
    const reqHeaders: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token) reqHeaders.authorization = `Bearer ${opts.token}`;
    const req = Object.assign(Readable.from(opts.body ? [opts.body] : []), { method, url, headers: reqHeaders }) as unknown as IncomingMessage;
    await module.router.dispatch(req, res, new URL(url, 'http://localhost'));
    const json = String(headers['Content-Type'] ?? '').includes('json') && raw.length ? JSON.parse(raw.toString()) : null;
    return { status, headers, raw, json };
  }

  let module: DatasetModule;
  beforeEach(() => {
    module = build({ inspectCharts: 1 }, true);
  });
  afterEach(() => vi.restoreAllMocks());

  it('POST raw file → 201 summary; GET manifest+profile, inspect markdown, chart PNG', async () => {
    const created = await call(module, 'POST', '/api/datasets?name=sales.xlsx&conversationId=conv-9', { token: TOKEN, body: fixture('sales.xlsx') });
    expect(created.status).toBe(201);
    const id = created.json.dataset.id;
    expect(created.json.dataset.tables).toHaveLength(3);
    const detail = await call(module, 'GET', `/api/datasets/${id}`, { token: TOKEN });
    expect(detail.json.manifest.conversations).toEqual(['conv-9']);
    expect(detail.json.profile.tables[0].rowCount).toBe(61);
    const inspect = await call(module, 'GET', `/api/datasets/${id}/inspect`, { token: TOKEN });
    expect(inspect.headers['Content-Type']).toMatch(/markdown/);
    expect(inspect.raw.toString()).toContain('Inspect — sales.xlsx');
    const chartId = detail.json.manifest.inspectCharts[0];
    const png = await call(module, 'GET', `/api/datasets/${id}/charts/${chartId}`, { token: TOKEN });
    expect(png.headers['Content-Type']).toBe('image/png');
    expect(png.raw.subarray(1, 4).toString()).toBe('PNG');
  });

  it('file name from X-File-Name; errors: 401 without token, 400 reason for unreadable, 404 unknown id, 503 disabled', async () => {
    expect((await call(module, 'POST', '/api/datasets', { token: TOKEN, body: fixture('orders.csv'), headers: { 'x-file-name': encodeURIComponent('đơn hàng.csv') } })).status).toBe(201);
    expect((await call(module, 'POST', '/api/datasets?name=a.csv', { body: fixture('orders.csv') })).status).toBe(401);
    const bad = await call(module, 'POST', '/api/datasets?name=x.xlsx', { token: TOKEN, body: fixture('fake-exe.xlsx') });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/thực thi/);
    expect((await call(module, 'POST', '/api/datasets', { token: TOKEN, body: fixture('orders.csv') })).status).toBe(400);
    expect((await call(module, 'GET', '/api/datasets/ds_000000000000000000000000', { token: TOKEN })).status).toBe(404);
    expect((await call(module, 'GET', '/api/datasets/../../etc', { token: TOKEN })).status).toBe(404);
    const off = createDatasetModule({ settings: datasetSettings({ enabled: false }), chatApiToken: TOKEN }, { storage, skills: null });
    expect((await call(off, 'POST', '/api/datasets?name=a.csv', { token: TOKEN, body: fixture('orders.csv') })).status).toBe(503);
    expect(off.turns).toBeNull();
  });
});

describe('repository details', () => {
  it('IR round-trips through gzip column chunks exactly (irVersion 2, one generation folder)', async () => {
    const repo = new ObjectStorageDatasetRepository(storage);
    const ingest = new DatasetIngestService(repo, new TabularReaderRegistry(datasetSettings().limits), null, datasetSettings({ chunkRows: 7 }), () => FIXED_NOW);
    const s = await ingest.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' });
    const manifest = (await repo.readManifest(s.id))!;
    expect(manifest.irVersion).toBe(2);
    expect(manifest.tables[0].chunks).toBe(9);
    const rows: DatasetRow[] = [];
    for (let n = 0; n < manifest.tables[0].chunks; n++) {
      const chunk = (await repo.readChunk(s.id, 0, n, manifest))!;
      for (let r = 0; r < chunk.length; r++) rows.push(chunkRow(chunk, r));
    }
    expect(rows).toHaveLength(61);
    expect(rows[60].o).toEqual(rows[4].o);
    const expected = (await readTables('orders.csv')).tables[0].rows;
    expect(rows).toEqual(expected);
    const keys = (await storage.list(`datasets/${s.id}/ir/`)).map((o) => o.key);
    expect(keys.every((k) => k.includes(`/ir/${manifest.irGeneration}/`))).toBe(true);
  });

  it('a re-ingest writes a new generation and drops the old chunks', async () => {
    const repo = new ObjectStorageDatasetRepository(storage);
    let clock = FIXED_NOW.getTime();
    const ingest = new DatasetIngestService(repo, new TabularReaderRegistry(datasetSettings().limits), null, datasetSettings({ chunkRows: 7 }), () => new Date(clock));
    const s = await ingest.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' });
    const before = (await repo.readManifest(s.id))!.irGeneration;
    clock += 60_000;
    const after = await ingest.reingest(s.id, 'windows-1252');
    expect(after.irGeneration).not.toBe(before);
    const keys = (await storage.list(`datasets/${s.id}/ir/`)).map((o) => o.key);
    expect(keys.length).toBe(9);
    expect(keys.every((k) => k.includes(`/ir/${after.irGeneration}/`))).toBe(true);
  });

  it('irVersion 1 datasets (29/11 row chunks) are still readable', async () => {
    const repo = new ObjectStorageDatasetRepository(storage);
    const rows: DatasetRow[] = [{ o: ['1.234,5', 'Hà Nội'], v: [1234.5, 'Hà Nội'] }, { o: [null, 'Huế'], v: [7, 'Huế'] }];
    await storage.put('datasets/ds_000000000000000000000001/ir/0/0.jsonl.gz', gzipSync(Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n'))), { contentType: 'application/gzip' });
    const manifest = {
      id: 'ds_000000000000000000000001', sourceName: 'v1.csv', sourceFormat: 'delimited', reader: 'delimited-text', sizeBytes: 1, sha256: '', createdAt: '', warnings: [], conversations: [], inspectCharts: [],
      tables: [{ name: 'v1', rowCount: 2, columnCount: 2, truncated: false, chunks: 1, columns: [
        { name: 'gia', originalHeader: 'gia', type: ColumnType.DECIMAL, typeConfidence: 1, nullable: false },
        { name: 'tinh', originalHeader: 'tinh', type: ColumnType.CATEGORICAL, typeConfidence: 1, nullable: false },
      ] }],
    } as unknown as DatasetManifest;
    const chunk = (await repo.readChunk(manifest.id, 0, 0, manifest))!;
    expect([chunkRow(chunk, 0), chunkRow(chunk, 1)]).toEqual([{ o: ['1.234,5', 'Hà Nội'], v: [1234.5, 'Hà Nội'] }, { o: ['7', 'Huế'], v: [7, 'Huế'] }]);
  });
});
