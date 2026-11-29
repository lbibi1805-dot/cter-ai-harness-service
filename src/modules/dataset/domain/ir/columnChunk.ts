import { ColumnType, VectorKind } from '../enums/dataset.enums';
import type { ChunkColumn, ChunkSource, DatasetChunk, SerializedChunk, SerializedColumn } from '../interfaces/chunk.interface';
import type { CellValue, ColumnMeta, DatasetRow, DatasetTable, TableHandle } from '../interfaces/dataset.interface';

const NUMERIC: ReadonlySet<ColumnType> = new Set([ColumnType.INTEGER, ColumnType.DECIMAL, ColumnType.PERCENT, ColumnType.CURRENCY]);

export function vectorKindOf(type: ColumnType): VectorKind {
  if (NUMERIC.has(type)) return VectorKind.NUMBER;
  if (type === ColumnType.BOOLEAN) return VectorKind.BOOL;
  return VectorKind.TEXT;
}

/** The text a value shows when the file had no different original text. */
export function canonicalText(value: CellValue): string | null {
  if (value === null) return null;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value);
}

class ColumnBuilder {
  private readonly numbers?: Float64Array;
  private readonly bools?: Int8Array;
  private readonly codes?: Int32Array;
  private readonly dict: string[] = [];
  private readonly lookup = new Map<string, number>();
  private originals: Map<number, string> | null = null;

  constructor(readonly kind: VectorKind, capacity: number) {
    if (kind === VectorKind.NUMBER) this.numbers = new Float64Array(capacity);
    else if (kind === VectorKind.BOOL) this.bools = new Int8Array(capacity);
    else this.codes = new Int32Array(capacity);
  }

  set(row: number, value: CellValue, original: string | null): void {
    if (this.numbers) this.numbers[row] = typeof value === 'number' ? value : Number.NaN;
    else if (this.bools) this.bools[row] = typeof value === 'boolean' ? (value ? 1 : 0) : -1;
    else if (this.codes) {
      if (value === null) this.codes[row] = -1;
      else {
        const text = String(value);
        let code = this.lookup.get(text);
        if (code === undefined) {
          code = this.dict.length;
          this.dict.push(text);
          this.lookup.set(text, code);
        }
        this.codes[row] = code;
      }
    }
    if (original !== null && original !== canonicalText(value)) {
      this.originals ??= new Map();
      this.originals.set(row, original);
    }
  }

  build(length: number): ChunkColumn {
    return {
      kind: this.kind,
      ...(this.numbers ? { numbers: this.numbers.slice(0, length) } : {}),
      ...(this.bools ? { bools: this.bools.slice(0, length) } : {}),
      ...(this.codes ? { codes: this.codes.slice(0, length), dict: this.dict } : {}),
      originals: this.originals,
    };
  }
}

/** Collects normalised rows into a column chunk of at most `capacity` rows. */
export class ChunkBuilder {
  private readonly columns: ColumnBuilder[];
  length = 0;

  constructor(columns: readonly ColumnMeta[], readonly start: number, readonly capacity: number) {
    this.columns = columns.map((c) => new ColumnBuilder(vectorKindOf(c.type), capacity));
  }

  get full(): boolean {
    return this.length >= this.capacity;
  }

  push(originals: readonly (string | null)[], values: readonly CellValue[]): void {
    const row = this.length++;
    this.columns.forEach((builder, i) => builder.set(row, values[i] ?? null, originals[i] ?? null));
  }

  build(): DatasetChunk {
    return { start: this.start, length: this.length, columns: this.columns.map((c) => c.build(this.length)) };
  }
}

export function chunkValue(chunk: DatasetChunk, column: number, row: number): CellValue {
  const c = chunk.columns[column];
  if (c.numbers) {
    const v = c.numbers[row];
    return Number.isNaN(v) ? null : v;
  }
  if (c.bools) {
    const v = c.bools[row];
    return v < 0 ? null : v === 1;
  }
  const code = c.codes![row];
  return code < 0 ? null : c.dict![code];
}

/** Original text of a cell (what the user sees). */
export function chunkText(chunk: DatasetChunk, column: number, row: number): string | null {
  return chunk.columns[column].originals?.get(row) ?? canonicalText(chunkValue(chunk, column, row));
}

export function chunkRow(chunk: DatasetChunk, row: number): DatasetRow {
  const v = chunk.columns.map((_, c) => chunkValue(chunk, c, row));
  const o = chunk.columns.map((_, c) => chunkText(chunk, c, row));
  return { o, v };
}

export function serializeChunk(chunk: DatasetChunk): SerializedChunk {
  return {
    s: chunk.start,
    n: chunk.length,
    c: chunk.columns.map((col): SerializedColumn => {
      const o = col.originals && col.originals.size ? Object.fromEntries(col.originals) : undefined;
      if (col.numbers) return { k: col.kind, v: Array.from(col.numbers, (x) => (Number.isNaN(x) ? null : x)), ...(o ? { o } : {}) };
      if (col.bools) return { k: col.kind, v: Array.from(col.bools, (x) => (x < 0 ? null : x)), ...(o ? { o } : {}) };
      return { k: col.kind, d: col.dict, x: Array.from(col.codes!), ...(o ? { o } : {}) };
    }),
  };
}

export function deserializeChunk(json: SerializedChunk): DatasetChunk {
  return {
    start: json.s,
    length: json.n,
    columns: json.c.map((col): ChunkColumn => {
      const originals = col.o ? new Map(Object.entries(col.o).map(([k, v]) => [Number(k), v] as [number, string])) : null;
      if (col.k === VectorKind.NUMBER) return { kind: col.k, numbers: Float64Array.from(col.v ?? [], (x) => (x === null ? Number.NaN : x)), originals };
      if (col.k === VectorKind.BOOL) return { kind: col.k, bools: Int8Array.from(col.v ?? [], (x) => (x === null ? -1 : x)), originals };
      return { kind: col.k, dict: col.d ?? [], codes: Int32Array.from(col.x ?? []), originals };
    }),
  };
}

/** Rough heap size of a decoded chunk (for the MB-bounded cache). */
export function chunkBytes(chunk: DatasetChunk): number {
  let bytes = 64;
  for (const c of chunk.columns) {
    bytes += (c.numbers?.byteLength ?? 0) + (c.bools?.byteLength ?? 0) + (c.codes?.byteLength ?? 0);
    if (c.dict) for (const s of c.dict) bytes += 40 + s.length * 2;
    if (c.originals) bytes += c.originals.size * 64;
  }
  return bytes;
}

/** In-memory table → chunks (tests, small tables built in memory). */
export function tableToChunks(table: DatasetTable, size = 50_000): DatasetChunk[] {
  const chunks: DatasetChunk[] = [];
  for (let start = 0; start < table.rows.length || (start === 0 && chunks.length === 0); start += size) {
    const builder = new ChunkBuilder(table.columns, start, Math.max(1, Math.min(size, table.rows.length - start)));
    for (const row of table.rows.slice(start, start + size)) builder.push(row.o, row.v);
    chunks.push(builder.build());
    if (table.rows.length === 0) break;
  }
  return chunks;
}

export function chunkSourceOf(chunks: readonly DatasetChunk[]): ChunkSource {
  return async function* source() {
    for (const chunk of chunks) yield chunk;
  };
}

/** Chunks → in-memory rows (tests and small helpers only). */
export async function collectRows(source: ChunkSource): Promise<DatasetRow[]> {
  const rows: DatasetRow[] = [];
  for await (const chunk of source()) for (let i = 0; i < chunk.length; i++) rows.push(chunkRow(chunk, i));
  return rows;
}

/** In-memory table → handle (tests, tiny tables). */
export function handleOf(table: DatasetTable, chunkRows = 50_000): TableHandle {
  const chunks = tableToChunks(table, chunkRows);
  const { rows, ...info } = table;
  return { ...info, rowCount: rows.length, chunks: chunkSourceOf(chunks) };
}

/** Accepts either form: the analytics code always runs on chunks. */
export function asHandle(table: TableHandle | DatasetTable): TableHandle {
  return 'chunks' in table ? table : handleOf(table);
}

/** Handle → whole table in memory (tests, small helpers only). */
export async function materialize(handle: TableHandle): Promise<DatasetTable> {
  const { chunks, rowCount: _rowCount, ...info } = handle;
  return { ...info, rows: await collectRows(chunks) };
}
