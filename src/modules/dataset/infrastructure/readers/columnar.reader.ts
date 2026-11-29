import * as path from 'path';
import * as arrow from 'apache-arrow';
import { DatasetRejectedError, SourceFormat, type ByteSource, type RawCell, type ReadOptions, type ReadResult, type TabularReader } from '../../domain';

/** Rows decoded per Parquet read (one batch in memory at a time). */
const PARQUET_BATCH_ROWS = 10_000;
import { TEXT_READER_ROW_SLACK } from '../constants/readers.constants';

/** Arrow/Parquet values → reader cells: bigint → number (string when unsafe), bytes → hex, nested → JSON. */
function toCell(value: unknown): RawCell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : value.toString();
  if (value instanceof Date) return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
  if (typeof (value as { toJSON?: () => unknown }).toJSON === 'function') return JSON.stringify((value as { toJSON: () => unknown }).toJSON());
  return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v));
}

/**
 * Parquet (`hyparquet`, pure JS: uncompressed / snappy pages) and Arrow IPC file/stream incl. Feather v2
 * (`apache-arrow`) — 02 §6, P2. Schema names are the header; no header detection.
 */
export class ColumnarReader implements TabularReader {
  readonly name = 'columnar';
  readonly formats = [SourceFormat.PARQUET, SourceFormat.ARROW] as const;

  async read(source: ByteSource, format: SourceFormat, options: ReadOptions): Promise<ReadResult> {
    const bytes = await source.buffer();
    const name = path.parse(options.fileName).name || 'data';
    const limit = options.limits.maxRows + TEXT_READER_ROW_SLACK;
    try {
      return format === SourceFormat.PARQUET ? await this.readParquet(bytes, name, limit, options) : this.readArrow(bytes, name, limit, options);
    } catch (err) {
      if (err instanceof DatasetRejectedError) throw err;
      throw new DatasetRejectedError(`Không đọc được file ${format}: ${(err as Error).message}`, true, format === SourceFormat.PARQUET ? 'Lưu lại Parquet với nén snappy/không nén (pandas: `df.to_parquet(compression="snappy")`) hoặc gửi CSV.' : 'Gửi CSV hoặc Parquet.');
    }
  }

  private async readParquet(bytes: Buffer, name: string, limit: number, options: ReadOptions): Promise<ReadResult> {
    const hyparquet = await import('hyparquet');
    const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const metadata = hyparquet.parquetMetadata(file);
    const header = hyparquet.parquetSchema(metadata).children.map((child) => child.element.name);
    const total = Number(metadata.num_rows);
    const end = Math.min(total, limit);
    // Batches of PARQUET_BATCH_ROWS rows, decoded again on every pass (06 §2.2).
    const rows = async function* () {
      for (let start = 0; start < end; start += PARQUET_BATCH_ROWS) {
        const records = await hyparquet.parquetReadObjects({ file, metadata, rowStart: start, rowEnd: Math.min(end, start + PARQUET_BATCH_ROWS) });
        for (const record of records) yield header.map((column) => toCell((record as Record<string, unknown>)[column]));
      }
    };
    return { tables: [{ name, header, rows, ...(total > limit ? { truncatedAtRows: options.limits.maxRows } : {}) }], warnings: [] };
  }

  private readArrow(bytes: Buffer, name: string, limit: number, options: ReadOptions): ReadResult {
    const table = arrow.tableFromIPC(bytes);
    const fields = table.schema.fields;
    const header = fields.map((field) => field.name);
    const temporal = fields.map((field) => arrow.DataType.isTimestamp(field.type) || arrow.DataType.isDate(field.type));
    const count = Math.min(table.numRows, limit);
    const columns = fields.map((_, i) => table.getChildAt(i));
    // Arrow keeps the table columnar in memory; rows are produced one at a time on every pass.
    const rows = async function* () {
      for (let r = 0; r < count; r++) {
        yield columns.map((column, c): RawCell => {
          const value = column?.get(r);
          if (temporal[c] && (typeof value === 'number' || typeof value === 'bigint')) return new Date(Number(value));
          return toCell(value);
        });
      }
    };
    return { tables: [{ name, header, rows, ...(table.numRows > limit ? { truncatedAtRows: options.limits.maxRows } : {}) }], warnings: [] };
  }
}
