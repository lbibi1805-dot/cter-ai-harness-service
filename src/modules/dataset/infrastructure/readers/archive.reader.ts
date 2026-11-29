import * as path from 'path';
import * as bzip from 'seek-bzip';
import {
  DatasetRejectedError,
  SourceFormat,
  WarningCode,
  WarningSeverity,
  type ByteSource,
  type DatasetWarning,
  type RawTable,
  type ReadOptions,
  type ReadResult,
  type TabularReader,
} from '../../domain';
import { BufferByteSource, GunzipByteSource, ZipEntryByteSource } from '../byteSource';
import { listZip } from '../formatDetector.adapter';
import type { NestedRead } from '../interfaces/readerRegistry.interface';

const IGNORED_ENTRY = /(^__MACOSX\/|\/\._|^\._|\.DS_Store$|\/$|^thumbs\.db$)/i;
const CHUNK = 64 * 1024;
/** bzip2 output cap (in memory): 4 × the upload limit. */
const BZIP2_MAX_OUTPUT_BYTES = 100 * 1024 * 1024;

/** bzip2 output with a hard cap: the decoder stops as soon as DATASET_MAX_UNZIPPED_BYTES is passed. */
class CappedOutput extends bzip.Stream {
  private readonly chunks: Buffer[] = [];
  private current = Buffer.alloc(CHUNK);
  private position = 0;
  private total = 0;

  constructor(private readonly limit: number) {
    super();
  }

  writeByte(byte: number): void {
    if (++this.total > this.limit) throw new DatasetRejectedError(`File bzip2 giải ra hơn ${Math.round(this.limit / 1048576)} MB (DATASET_MAX_UNZIPPED_BYTES) — nghi bomb nén, không đọc`, true);
    if (this.position === this.current.length) {
      this.chunks.push(this.current);
      this.current = Buffer.alloc(CHUNK);
      this.position = 0;
    }
    this.current[this.position++] = byte;
  }

  result(): Buffer {
    return Buffer.concat([...this.chunks, this.current.subarray(0, this.position)]);
  }
}

function innerName(fileName: string, suffix: RegExp): string {
  const stripped = fileName.replace(suffix, '');
  return stripped === fileName || !path.extname(stripped) ? `${stripped}.csv` : stripped;
}

/**
 * `.zip` (every data file inside, one table each, zip-bomb limits already checked by the detector), `.gz`
 * and `.bz2` (single file) — 02 §6. Inner files go back through format detection; depth ≤ DATASET_MAX_ARCHIVE_DEPTH.
 */
export class ArchiveReader implements TabularReader {
  readonly name = 'archive';
  readonly formats = [SourceFormat.ZIP, SourceFormat.GZIP, SourceFormat.BZIP2] as const;

  constructor(private readonly nested: NestedRead) {}

  async read(source: ByteSource, format: SourceFormat, options: ReadOptions): Promise<ReadResult> {
    if (options.depth >= options.limits.maxArchiveDepth) throw new DatasetRejectedError('File nén lồng quá sâu (nén trong nén) — không đọc', true);
    const bytes = await source.buffer();
    if (format === SourceFormat.GZIP) return this.single(this.gunzip(bytes, options), innerName(options.fileName, /\.(gz|gzip)$/i), options);
    if (format === SourceFormat.BZIP2) {
      // seek-bzip has no streaming API: the output is kept in memory, capped (06 §2.2).
      const output = new CappedOutput(Math.min(options.limits.maxUnzippedBytes, BZIP2_MAX_OUTPUT_BYTES));
      try {
        bzip.decode(bytes, output);
      } catch (err) {
        if (err instanceof DatasetRejectedError) throw err;
        throw new DatasetRejectedError(`File bzip2 hỏng: ${(err as Error).message}`, true);
      }
      return this.single(new BufferByteSource(output.result()), innerName(options.fileName, /\.(bz2|bzip2)$/i), options);
    }
    return this.zip(bytes, options);
  }

  /** `.gz` is inflated again on every pass, never kept (06 §2.2); the ISIZE trailer is checked first. */
  private gunzip(bytes: Buffer, options: ReadOptions): ByteSource {
    const declared = bytes.length >= 4 ? bytes.readUInt32LE(bytes.length - 4) : 0;
    if (declared > options.limits.maxUnzippedBytes) throw new DatasetRejectedError(`File gzip giải ra ${Math.round(declared / 1048576)} MB (> DATASET_MAX_UNZIPPED_BYTES) — không đọc`, true);
    return new GunzipByteSource(bytes, options.limits.maxUnzippedBytes);
  }

  private async single(source: ByteSource, fileName: string, options: ReadOptions): Promise<ReadResult> {
    return this.nested(source, fileName, options.depth + 1, options.encoding);
  }

  private async zip(bytes: Buffer, options: ReadOptions): Promise<ReadResult> {
    const { entries } = listZip(bytes, options.limits);
    const wanted = entries.filter((e) => !IGNORED_ENTRY.test(e.name) && e.originalSize > 0);
    if (wanted.length === 0) throw new DatasetRejectedError('File ZIP không chứa file nào', true);
    const warnings: DatasetWarning[] = [];
    const tables: RawTable[] = [];
    const innerFormats: SourceFormat[] = [];
    let encoding: string | undefined;
    let encodingConfidence: number | undefined;
    for (const entry of wanted) {
      if (tables.length >= options.limits.maxSheets) {
        warnings.push({ code: WarningCode.ARCHIVE_ENTRY_SKIPPED, severity: WarningSeverity.WARNING, message: `Bỏ qua "${entry.name}": đã đủ ${options.limits.maxSheets} bảng (DATASET_MAX_SHEETS)` });
        continue;
      }
      try {
        const content = new ZipEntryByteSource(bytes, entry.name, entry.originalSize, options.limits.maxUnzippedBytes);
        const result = await this.nested(content, path.basename(entry.name), options.depth + 1, options.encoding);
        warnings.push(...result.warnings);
        encoding ??= result.encoding;
        encodingConfidence ??= result.encodingConfidence;
        innerFormats.push(...(result.innerFormats ?? []));
        for (const table of result.tables) {
          tables.push({ ...table, name: wanted.length > 1 || result.tables.length > 1 ? `${path.basename(entry.name)}/${table.name}` : table.name });
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        warnings.push({ code: WarningCode.ARCHIVE_ENTRY_SKIPPED, severity: WarningSeverity.WARNING, message: `Bỏ qua "${entry.name}" trong ZIP: ${reason}` });
      }
    }
    if (tables.length === 0) throw new DatasetRejectedError(`Không file nào trong ZIP đọc được thành bảng (${warnings.map((w) => w.message).join('; ')})`, true);
    return { tables, warnings, ...(encoding ? { encoding, encodingConfidence } : {}), innerFormats };
  }
}
