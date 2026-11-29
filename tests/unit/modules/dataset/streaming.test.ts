import { describe, expect, it, beforeEach } from 'vitest';
import fc from 'fast-check';
import { Readable } from 'stream';
import { gzipSync } from 'zlib';
import type { IncomingMessage, ServerResponse } from 'http';
import {
  AggregateFn,
  DEFAULT_DATASET_LIMITS,
  DatasetRejectedError,
  HashSet64,
  HyperLogLog,
  IconvEncodingDetector,
  SampleMode,
  SourceFormat,
  TabularReaderRegistry,
  buildTables,
  chunkRow,
  chunkSourceOf,
  createDatasetModule,
  deserializeChunk,
  frameOf,
  handleOf,
  materialize,
  profileTable,
  runAggregate,
  sampleRows,
  serializeChunk,
  tableToChunks,
  type DatasetChunk,
  type DatasetModule,
  type DatasetTable,
  type RawCell,
  type ReadOptions,
} from '../../../../src/modules/dataset';
import { BufferByteSource, GunzipByteSource } from '../../../../src/modules/dataset/infrastructure/byteSource';
import { JsonScanner, type JsonEvent } from '../../../../src/modules/dataset/infrastructure/readers/jsonScanner';
import { OoxmlWorkbookReader, isDateFormatCode } from '../../../../src/modules/dataset/infrastructure/readers/ooxmlWorkbook.reader';
import { SheetJsWorkbookReader } from '../../../../src/modules/dataset/infrastructure/readers/sheetjsWorkbook.reader';
import { FakeObjectStorage } from '../../../support/countingAdapters';
import { FIXED_NOW, datasetSettings, expectedEncodings, fixture, profileOptions, readTables } from '../../../support/datasetFixture';

const LIMITS = { maxRows: 200, maxGroups: 1000 };

async function rowsOf(source: () => AsyncIterable<RawCell[]>): Promise<RawCell[][]> {
  const rows: RawCell[][] = [];
  for await (const row of source()) rows.push(row);
  return rows;
}

function plain(cell: RawCell): unknown {
  return cell instanceof Date ? cell.toISOString().slice(0, 19) : cell;
}

/** Trailing nulls do not matter (row widths differ between readers). */
function trim(rows: RawCell[][]): unknown[][] {
  const out = rows.map((row) => {
    const copy = row.map(plain);
    while (copy.length && copy[copy.length - 1] === null) copy.pop();
    return copy;
  });
  while (out.length && out[out.length - 1].length === 0) out.pop();
  return out;
}

/** S3: the streaming OOXML reader reads every workbook fixture exactly as SheetJS does. */
describe('streaming .xlsx reader (06 S3)', () => {
  const options: ReadOptions = { fileName: 'x.xlsx', limits: DEFAULT_DATASET_LIMITS, depth: 0 };
  for (const name of ['sales.xlsx', 'sales-macro.xlsm', 'merged-header.xlsx', 'date1900.xlsx', 'date1904.xlsx', 'hidden-and-nocache.xlsx', 'formula-hyperlink.xlsx', 'two-tables-one-sheet.xlsx']) {
    it(`${name}: same cells, sheets, hidden flags and formula counts as SheetJS`, async () => {
      const source = new BufferByteSource(fixture(name));
      const ours = await new OoxmlWorkbookReader().read(source, SourceFormat.XLSX, options);
      const theirs = await new SheetJsWorkbookReader(new IconvEncodingDetector()).read(source, SourceFormat.XLSX, options);
      expect(ours.tables.map((t) => [t.name, Boolean(t.hidden)])).toEqual(theirs.tables.map((t) => [t.name, Boolean(t.hidden)]));
      for (let i = 0; i < ours.tables.length; i++) {
        expect(trim(await rowsOf(ours.tables[i].rows))).toEqual(trim(await rowsOf(theirs.tables[i].rows)));
        expect([ours.tables[i].formulaCells ?? 0, ours.tables[i].formulaWithoutValue ?? 0]).toEqual([theirs.tables[i].formulaCells ?? 0, theirs.tables[i].formulaWithoutValue ?? 0]);
        expect(ours.tables[i].mergedCells ?? 0).toBe(theirs.tables[i].mergedCells ?? 0);
      }
    });
  }

  it('date format codes', () => {
    for (const code of ['dd/mm/yyyy', 'yyyy-mm-dd hh:mm', '[$-409]d-mmm-yy', 'h:mm AM/PM', '[h]:mm:ss']) expect(isDateFormatCode(code)).toBe(true);
    for (const code of ['0.00', '#,##0 "m"', '0%', '[Red]#,##0', 'General', '_(* #,##0_)']) expect(isDateFormatCode(code)).toBe(false);
  });
});

function scanAll(text: string, cuts: number[]): JsonEvent[] {
  const scanner = new JsonScanner();
  const events: JsonEvent[] = [];
  let from = 0;
  for (const cut of [...cuts].sort((a, b) => a - b)) {
    events.push(...scanner.push(text.slice(from, cut)));
    from = cut;
  }
  events.push(...scanner.push(text.slice(from)), ...scanner.end());
  return events;
}

/** S4: the JSON record scanner, whatever the piece boundaries. */
describe('streaming JSON scanner (06 S4)', () => {
  const docs = [
    '[{"a":1,"b":"x,]}"},{"a":2,"b":"q\\"}"},{"a":[1,2],"c":{"d":null}}]',
    '{"orders":[{"id":1},{"id":2}],"meta":{"v":"1"},"items":[]}',
    '{"k1":{"ten":"A"},"k2":{"ten":"B"}}',
    '[1, "two", [3, 4], {"x": true}, null]',
    '"just a string"',
    '  [ ]  ',
  ];

  it('cuts every record at any split point', () => {
    for (const doc of docs) {
      const whole = scanAll(doc, []);
      fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: doc.length }), { maxLength: 6 }), (cuts) => {
        expect(scanAll(doc, cuts)).toEqual(whole);
      }), { numRuns: 60 });
    }
  });

  it('records are valid JSON and keys are decoded', () => {
    const events = scanAll(docs[0], []);
    const elements = events.filter((e) => e.kind === 'element').map((e) => JSON.parse((e as { text: string }).text));
    expect(elements).toEqual([{ a: 1, b: 'x,]}' }, { a: 2, b: 'q"}' }, { a: [1, 2], c: { d: null } }]);
    const object = scanAll(docs[1], []);
    expect(object.filter((e) => e.kind === 'memberElement').map((e) => (e as { key: string }).key)).toEqual(['orders', 'orders']);
    expect(object.some((e) => e.kind === 'member' && e.key === 'meta')).toBe(true);
    expect(scanAll(docs[4], []).at(-1)).toEqual({ kind: 'value', text: '"just a string"' });
  });

  it('broken JSON is rejected with the reason', async () => {
    await expect(new TabularReaderRegistry(DEFAULT_DATASET_LIMITS).read(Buffer.from('[{"a":1},{"a":'), 'bad.json').then(async (r) => rowsOf(r.result.tables[0].rows)))
      .rejects.toThrow(/JSON không hợp lệ/);
  });
});

/** Streaming decoder = whole-buffer decoder, for every encoding fixture and any byte split. */
describe('streaming text decoder (06 §2.2)', () => {
  const detector = new IconvEncodingDetector();
  it('every encoding fixture decodes to the same text in pieces', () => {
    for (const name of Object.keys(expectedEncodings())) {
      const bytes = fixture(name);
      const whole = detector.decode(bytes);
      const choice = detector.choose(bytes);
      fc.assert(fc.property(fc.array(fc.integer({ min: 1, max: Math.max(1, bytes.length - 1) }), { maxLength: 5 }), (cuts) => {
        const decoder = detector.decoder(choice);
        let text = '';
        let from = 0;
        for (const cut of [...new Set(cuts)].sort((a, b) => a - b)) {
          text += decoder.write(bytes.subarray(from, cut));
          from = cut;
        }
        text += decoder.write(bytes.subarray(from)) + decoder.end();
        expect(text).toBe(whole.text);
        expect([decoder.replacementChars, decoder.controlChars]).toEqual([whole.replacementChars, whole.controlChars]);
      }), { numRuns: 20 });
    }
  });
});

describe('sketches', () => {
  it('HashSet64 agrees with a Set', () => {
    fc.assert(fc.property(fc.array(fc.string({ maxLength: 6 }), { maxLength: 400 }), (values) => {
      const set = new HashSet64(4);
      const added = values.map((v) => set.addText(v));
      const seen = new Set<string>();
      expect(added).toEqual(values.map((v) => (seen.has(v) ? false : (seen.add(v), true))));
      expect(set.size).toBe(seen.size);
    }));
  });

  it('HyperLogLog stays within 3 % on 200k distinct values', () => {
    const hll = new HyperLogLog();
    for (let i = 0; i < 200_000; i++) hll.add(`KH${i}`);
    expect(Math.abs(hll.estimate() - 200_000) / 200_000).toBeLessThan(0.03);
  });

  it('column chunks survive serialisation (numbers, booleans, dictionary text, sparse originals)', async () => {
    const { tables } = await readTables('percent-currency-bool.csv');
    for (const chunk of tableToChunks(tables[0], 3)) expect(deserializeChunk(JSON.parse(JSON.stringify(serializeChunk(chunk))))).toEqual(chunk);
  });
});

/** S2: numbers never depend on how the table is cut into chunks. */
describe('chunk-size independence (06 S2)', () => {
  it('profile and aggregate are equal for chunks of 1, 7 and 50 000 rows', async () => {
    const { tables } = await readTables('orders.csv');
    const table = tables[0];
    const of = (size: number) => handleOf(table, size);
    const base = await profileTable(of(50_000), profileOptions());
    const spec = { table: 'orders', groupBy: [{ col: 'tinh' }], metrics: [{ fn: AggregateFn.SUM, col: 'thanh_tien' }, { fn: AggregateFn.MEDIAN, col: 'so_luong' }] };
    const aggregate = await runAggregate(frameOf(of(50_000)), spec, LIMITS);
    for (const size of [1, 7]) {
      expect(await profileTable(of(size), profileOptions())).toEqual(base);
      expect(await runAggregate(frameOf(of(size)), spec, LIMITS)).toEqual(aggregate);
      expect(await sampleRows(of(size), { table: 'o', n: 5, mode: SampleMode.RANDOM }, 3)).toEqual(await sampleRows(of(50_000), { table: 'o', n: 5, mode: SampleMode.RANDOM }, 3));
    }
  });

  it('median past the quantile sample is flagged approximate', async () => {
    const columns = [{ name: 'x', originalHeader: 'x', type: 'integer' as never, typeConfidence: 1, nullable: false }];
    const rows = Array.from({ length: 120_000 }, (_, i) => ({ o: [null], v: [i % 1000] }));
    const table: DatasetTable = { name: 't', columns, rows, emptyRows: 0, truncated: false, warnings: [] };
    const result = await runAggregate(frameOf(handleOf(table, 25_000)), { table: 't', metrics: [{ fn: AggregateFn.MEDIAN, col: 'x' }, { fn: AggregateFn.SUM, col: 'x' }] }, LIMITS);
    expect(result.approximate).toEqual(['median_x']);
    expect(Math.abs((result.rows[0][0] as number) - 499.5)).toBeLessThan(15);
    expect(result.rows[0][1]).toBe(rows.reduce((s, r) => s + (r.v[0] as number), 0));
  });
});

function bigCsv(rows: number): Buffer {
  const lines = ['ma_don,ngay,tinh,so_luong,gia'];
  const provinces = ['Hà Nội', 'Huế', 'Đà Nẵng', 'TP HCM', 'Cần Thơ'];
  for (let i = 0; i < rows; i++) lines.push(`DH${String(i).padStart(7, '0')},2026-${String((i % 12) + 1).padStart(2, '0')}-15,${provinces[i % 5]},${(i % 9) + 1},${(i % 97) * 1000}`);
  return Buffer.from(lines.join('\n'), 'utf-8');
}

/** S1 / S5 (offline): a gzip CSV is streamed — never inflated whole — and every row arrives. */
describe('streamed sources', () => {
  it('a 60k-row .csv.gz ingests through the gzip stream', async () => {
    const csv = bigCsv(60_000);
    const registry = new TabularReaderRegistry({ ...DEFAULT_DATASET_LIMITS, maxUnzippedBytes: csv.length + 10 });
    const read = await registry.read(gzipSync(csv), 'big.csv.gz');
    const chunks: DatasetChunk[] = [];
    const infos = await buildTables(read.result.tables[0], { typeConfidence: 0.9, maxCellChars: 2000, maxRows: 1_000_000, maxColumns: 500, chunkRows: 10_000 }, (_t, chunk) => {
      chunks.push(chunk);
    });
    expect(infos[0].rowCount).toBe(60_000);
    expect(chunks.map((c) => c.length)).toEqual([10_000, 10_000, 10_000, 10_000, 10_000, 10_000]);
    const profile = await profileTable({ ...infos[0], chunks: chunkSourceOf(chunks) }, profileOptions());
    expect(profile.columns[0].unique).toBe(true);
    expect(profile.keyCandidates).toEqual([['ma_don']]);
    expect(profile.columns[3].numeric!.mean).toBeCloseTo(5, 1);
    const last = chunkRow(chunks[5], 9_999);
    expect(last.o[0]).toBe('DH0059999');
  });

  it('the inflate cap stops a gzip bomb while streaming', async () => {
    const source = new GunzipByteSource(gzipSync(Buffer.alloc(5_000_000, 0x61)), 1_000_000);
    await expect((async () => {
      for await (const chunk of source.chunks()) void chunk;
    })()).rejects.toThrow(/DATASET_MAX_UNZIPPED_BYTES/);
  });

  it('DATASET_MAX_ROWS cuts the table with the TRUNCATED warning and the source count', async () => {
    const { tables } = await readTables('orders.csv', { maxRows: 10 });
    expect(tables[0].rows).toHaveLength(10);
    expect(tables[0].truncated).toBe(true);
    // The reader stops at DATASET_MAX_ROWS + 50 slack rows (header / titles / totals): 59 data rows seen → "59+".
    expect(tables[0].sourceRowCount).toBe(59);
    expect(tables[0].warnings.find((w) => w.code === 'truncated')?.message).toContain('59+');
  });
});

/** S6: the monitoring switch (06 §2.4). */
describe('monitoring switch', () => {
  const ADMIN = 'admin-token';
  const CHAT = 'chat-token';
  let storage: FakeObjectStorage;
  let module: DatasetModule;

  function build(): DatasetModule {
    return createDatasetModule({ settings: datasetSettings(), chatApiToken: CHAT, adminToken: ADMIN }, { storage, skills: () => null, charts: null, now: () => FIXED_NOW });
  }

  async function call(router: DatasetModule['router'], method: string, url: string, token?: string, body?: Buffer) {
    let status = 0;
    let headers: Record<string, string> = {};
    let raw: Buffer = Buffer.alloc(0);
    const res = {
      headersSent: false,
      setHeader: (n: string, v: string) => { headers[n] = String(v); },
      writeHead: (code: number, h?: Record<string, string>) => { status = code; headers = { ...headers, ...(h ?? {}) }; },
      end: (chunk?: string | Buffer) => { raw = chunk === undefined ? Buffer.alloc(0) : Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); },
    } as unknown as ServerResponse;
    const req = Object.assign(Readable.from(body ? [body] : []), { method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' } }) as unknown as IncomingMessage;
    await router.dispatch(req, res, new URL(url, 'http://localhost'));
    return { status, json: raw.length ? JSON.parse(raw.toString()) : null };
  }

  beforeEach(() => {
    storage = new FakeObjectStorage(() => FIXED_NOW.getTime());
    module = build();
  });

  it('status needs ADMIN_TOKEN and reports RAM + the last ingest', async () => {
    expect((await call(module.adminRouter, 'GET', '/api/dataset-admin/status')).status).toBe(401);
    expect((await call(module.adminRouter, 'GET', '/api/dataset-admin/status', CHAT)).status).toBe(401);
    await module.ingest!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' });
    const { status, json } = await call(module.adminRouter, 'GET', '/api/dataset-admin/status', ADMIN);
    expect(status).toBe(200);
    expect(json).toMatchObject({ enabled: true, active: true, runningIngests: 0, lastIngest: { fileName: 'orders.csv', rows: 61, ok: true } });
    expect(json.memory.heapUsedMb).toBeGreaterThan(0);
    expect(json.lastIngest.heapPeakMb).toBeGreaterThan(0);
  });

  it('off: uploads 503, turns behave like DATASET_ENABLED=false, ingest is a plain attachment; state survives a restart', async () => {
    const off = await call(module.adminRouter, 'POST', '/api/dataset-admin/active', ADMIN, Buffer.from('{"active":false}'));
    expect(off.json.active).toBe(false);
    expect((await call(module.router, 'POST', '/api/datasets?name=a.csv', CHAT, fixture('orders.csv'))).status).toBe(503);
    expect(await module.turns!.prepare({ question: 'hi', conversationKey: 'conv-1' })).toBeNull();
    const err = await module.turns!.ingest({ bytes: fixture('orders.csv'), fileName: 'orders.csv' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DatasetRejectedError);
    expect((err as DatasetRejectedError).tabular).toBe(false);

    const restarted = build();
    await restarted.loadSwitch();
    expect(restarted.switcher.active).toBe(false);
    await call(restarted.adminRouter, 'POST', '/api/dataset-admin/active', ADMIN, Buffer.from('{"active":true}'));
    expect((await call(restarted.router, 'POST', '/api/datasets?name=a.csv', CHAT, fixture('orders.csv'))).status).toBe(201);
  });

  it('bad body → 400; cannot switch on when DATASET_ENABLED=false', async () => {
    expect((await call(module.adminRouter, 'POST', '/api/dataset-admin/active', ADMIN, Buffer.from('{"active":"yes"}'))).status).toBe(400);
    const disabled = createDatasetModule({ settings: datasetSettings({ enabled: false }), chatApiToken: CHAT, adminToken: ADMIN }, { storage, skills: () => null });
    expect((await call(disabled.adminRouter, 'GET', '/api/dataset-admin/status', ADMIN)).json).toMatchObject({ enabled: false, active: false });
    expect((await call(disabled.adminRouter, 'POST', '/api/dataset-admin/active', ADMIN, Buffer.from('{"active":true}'))).status).toBe(400);
  });
});

/** Same rows whichever path produced them (materialize ∘ handleOf = identity). */
describe('handles', () => {
  it('materialize(handleOf(t)) gives the table back', async () => {
    const { tables } = await readTables('orders.csv');
    expect(await materialize(handleOf(tables[0], 5))).toEqual({ ...tables[0] });
  });
});
