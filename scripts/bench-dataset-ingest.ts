/**
 * RAM / time benchmark of the dataset module (planning-29112026-tabular-ingest-eda/06 §4 S5). Offline only: local
 * disk storage in a temp folder (no R2 / Neon / Pinecone), deleted at the end.
 *
 *   node --max-old-space-size=300 --expose-gc -r tsx/cjs scripts/bench-dataset-ingest.ts 200000 350000 1000000
 *   ... scripts/bench-dataset-ingest.ts gen-xlsx:300000      (own process, big heap) then file:bench-300000.xlsx
 *
 * Each case: generate the file (10 columns: id, date, province, category, qty, price, amount, discount %, flag,
 * note), ingest it, then run the tools (aggregate by month, sample, histogram) on the stored chunks. Reports wall
 * time, heap peak sampled every 20 ms (minus the heap before the case) and process maxRSS.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as v8 from 'v8';
import { gzipSync } from 'zlib';
import * as XLSX from 'xlsx';
import {
  AggregateFn,
  ChartKind,
  DateBucket,
  SampleMode,
  buildChartData,
  createDatasetModule,
  DEFAULT_DATASET_LIMITS,
} from '../src/modules/dataset';
import { LocalDiskObjectStorage } from '../src/shared/storage/localDiskObjectStorage.adapter';

const PROVINCES = ['Hà Nội', 'TP Hồ Chí Minh', 'Đà Nẵng', 'Huế', 'Cần Thơ', 'Hải Phòng', 'Nha Trang', 'Vũng Tàu'];
const CATEGORIES = ['Điện tử', 'Thời trang', 'Gia dụng', 'Sách', 'Thực phẩm'];

function row(i: number): (string | number)[] {
  const qty = (i % 9) + 1;
  const price = ((i * 7919) % 500) * 1000 + 9000;
  return [
    `DH${String(i).padStart(8, '0')}`, `2025-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
    PROVINCES[i % PROVINCES.length], CATEGORIES[(i * 3) % CATEGORIES.length], qty, price, qty * price,
    `${(i % 20) * 0.5}%`, i % 3 === 0 ? 'Có' : 'Không', i % 11 === 0 ? 'giao gấp' : '',
  ];
}

const HEADER = ['ma_don', 'ngay_dat', 'tinh', 'nhom', 'so_luong', 'don_gia', 'thanh_tien', 'chiet_khau', 'tra_gop', 'ghi_chu'];

/** Built 10k lines at a time into buffers, so generating the file does not itself fill the heap. */
function csv(rows: number): Buffer {
  const parts: Buffer[] = [Buffer.from(`${HEADER.join(',')}\n`)];
  for (let start = 0; start < rows; start += 10_000) {
    const lines: string[] = [];
    for (let i = start; i < Math.min(rows, start + 10_000); i++) lines.push(row(i).join(','));
    parts.push(Buffer.from(`${lines.join('\n')}${start + 10_000 < rows ? '\n' : ''}`, 'utf-8'));
  }
  return Buffer.concat(parts);
}

function xlsx(rows: number): Buffer {
  const data: (string | number)[][] = [HEADER];
  for (let i = 0; i < rows; i++) data.push(row(i));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(data), 'DonHang');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
}

const MB = 1024 * 1024;
const gc = (globalThis as { gc?: () => void }).gc ?? (() => undefined);

async function measure<T>(work: () => Promise<T>): Promise<{ result: T; ms: number; peakMb: number; rssMb: number; rssBeforeMb: number }> {
  gc();
  const before = process.memoryUsage();
  let peak = before.heapUsed;
  let rss = before.rss;
  const timer = setInterval(() => {
    const now = process.memoryUsage();
    peak = Math.max(peak, now.heapUsed);
    rss = Math.max(rss, now.rss);
  }, 20);
  const started = Date.now();
  try {
    const result = await work();
    peak = Math.max(peak, process.memoryUsage().heapUsed);
    return { result, ms: Date.now() - started, peakMb: (peak - before.heapUsed) / MB, rssMb: rss / MB, rssBeforeMb: before.rss / MB };
  } finally {
    clearInterval(timer);
  }
}

async function main(): Promise<void> {
  const cases = process.argv.slice(2).length ? process.argv.slice(2) : ['200000', '350000', '1000000'];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataset-bench-'));
  const storage = new LocalDiskObjectStorage(dir);
  const module = createDatasetModule({
    settings: {
      enabled: true, limits: { ...DEFAULT_DATASET_LIMITS, maxBytes: 64 * MB }, chunkRows: 50_000, profileSampleRows: 100_000, typeConfidence: 0.9,
      queryMaxRows: 200, queryMaxGroups: 10_000, maxChartsPerAnswer: 4, maxPerRequest: 3, ttlDays: 30, maxConcurrentIngest: 1,
      inspectCharts: 0, agentMaxToolCalls: 12, cacheMb: 64,
    },
  }, { storage, skills: () => null, charts: null });
  console.log(`| case | file | ingest s | ingest heap peak MB | RSS before → peak MB | tools s | tools heap peak MB | rows |`);
  console.log(`|---|---|---|---|---|---|---|---|`);
  try {
    for (const c of cases) {
      const [kind, count] = c.includes(':') ? c.split(/:(.*)/s) : ['csv', c];
      if (kind === 'gen-xlsx') {
        // Run in its own process (SheetJS builds the whole sheet): `gen-xlsx:<rows>` writes bench-<rows>.xlsx here.
        fs.writeFileSync(`bench-${count}.xlsx`, xlsx(Number(count)));
        console.log(`wrote bench-${count}.xlsx`);
        continue;
      }
      const fromFile = kind === 'file';
      const raw = fromFile ? fs.readFileSync(count) : kind === 'xlsx' ? xlsx(Number(count)) : csv(Number(count));
      const rows = fromFile ? path.basename(count) : count;
      // CSV over 25 MB goes in as .csv.gz (what a user would send): the gzip is inflated in a stream.
      const gz = kind === 'csv' && raw.length > 25 * MB;
      let bytes = gz ? gzipSync(raw) : raw;
      if (gz) bytes = Buffer.from(bytes);
      const fileName = fromFile ? path.basename(count) : `bench-${rows}.${kind}${gz ? '.gz' : ''}`;
      const ingest = await measure(() => module.ingest!.ingest({ bytes, fileName }));
      const id = ingest.result.id;
      const tools = await measure(async () => {
        await module.queries!.aggregate(id, { table: ingest.result.tables[0].name, groupBy: [{ col: 'ngay_dat', bucket: DateBucket.MONTH }], metrics: [{ fn: AggregateFn.SUM, col: 'thanh_tien' }, { fn: AggregateFn.MEDIAN, col: 'don_gia' }] });
        await module.queries!.sample(id, { table: ingest.result.tables[0].name, n: 20, mode: SampleMode.RANDOM });
        const { table } = await module.queries!.table(id);
        await buildChartData(table, { kind: ChartKind.HISTOGRAM, table: table.name, column: 'thanh_tien' }, { maxRows: 200, maxGroups: 1000 }, 1);
      });
      console.log(`| ${c} | ${(bytes.length / MB).toFixed(1)} MB${gz ? ' gz' : ''} | ${(ingest.ms / 1000).toFixed(1)} | ${ingest.peakMb.toFixed(0)} | ${ingest.rssBeforeMb.toFixed(0)} → ${Math.max(ingest.rssMb, tools.rssMb).toFixed(0)} | ${(tools.ms / 1000).toFixed(1)} | ${tools.peakMb.toFixed(0)} | ${ingest.result.totalRows} |`);
      module.queries!.forget(id);
    }
    console.log(`\nmaxRSS ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB · heap limit ${(v8.getHeapStatistics().heap_size_limit / MB).toFixed(0)} MB`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
