import {
  DatasetRejectedError,
  DetectionKind,
  SourceFormat,
  WarningCode,
  WarningSeverity,
  type EncodingDetector,
  type FormatDetector,
  type IngestLimits,
  type ReadResult,
  type ByteSource,
  type DetectedRead,
  type TabularFileReader,
  type TabularReader,
  UnsupportedFormat,
} from '../domain';
import { BufferByteSource } from './byteSource';
import { IconvEncodingDetector } from './encodingDetector.adapter';
import { MagicFormatDetector } from './formatDetector.adapter';
import { ArchiveReader } from './readers/archive.reader';
import { ColumnarReader } from './readers/columnar.reader';
import { DelimitedTextReader } from './readers/delimitedText.reader';
import { JsonReader } from './readers/json.reader';
import { OoxmlWorkbookReader } from './readers/ooxmlWorkbook.reader';
import { SheetJsWorkbookReader } from './readers/sheetjsWorkbook.reader';

/** Files that are simply not table data: callers keep their old behaviour (e.g. `[attachment: …]`). */
/** Head bytes enough to tell text formats apart. */
const DETECTION_HEAD_BYTES = 1024 * 1024;
/** Containers whose detection reads their directory (end of file): ZIP, OLE2, Parquet. */
const NEEDS_WHOLE_FILE: readonly Buffer[] = [Buffer.from([0x50, 0x4b]), Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.from('PAR1')];
const NOT_TABLE_DATA: ReadonlySet<UnsupportedFormat> = new Set([UnsupportedFormat.PDF, UnsupportedFormat.IMAGE, UnsupportedFormat.WORD]);

/**
 * Format detection + one reader per format (02 §6 registry). Unrecognised text falls back to the delimited
 * reader (02 §6 "Không nhận ra"); detected-but-unsupported files are rejected with the reason and a hint.
 */
export class TabularReaderRegistry implements TabularFileReader {
  private readonly readers = new Map<SourceFormat, TabularReader>();

  constructor(
    private readonly limits: IngestLimits,
    readonly encodings: EncodingDetector = new IconvEncodingDetector(),
    private readonly detector: FormatDetector = new MagicFormatDetector(),
  ) {
    const all: TabularReader[] = [
      new DelimitedTextReader(encodings),
      new OoxmlWorkbookReader(),
      new SheetJsWorkbookReader(encodings),
      new JsonReader(encodings),
      new ColumnarReader(),
      new ArchiveReader((source, fileName, depth, encoding) => this.readAt(source, fileName, depth, encoding).then((r) => r.result)),
    ];
    for (const reader of all) for (const format of reader.formats) this.readers.set(format, reader);
  }

  /** Throws DatasetRejectedError (with `tabular`) when the file cannot be read. */
  read(bytes: Buffer, fileName: string, encoding?: string): Promise<DetectedRead> {
    return this.readAt(new BufferByteSource(bytes), fileName, 0, encoding);
  }

  /** Bytes the detector sees: the file itself when in memory; the head of an inflated one (whole for ZIP/OLE/Parquet). */
  private async detectionBytes(source: ByteSource): Promise<Buffer> {
    if (source.inMemory) return source.buffer();
    const head = await source.head(DETECTION_HEAD_BYTES);
    return NEEDS_WHOLE_FILE.some((magic) => head.subarray(0, magic.length).equals(magic)) ? source.buffer() : head;
  }

  private async readAt(source: ByteSource, fileName: string, depth: number, encoding?: string): Promise<DetectedRead> {
    if (encoding && !this.encodings.isSupported(encoding)) throw new DatasetRejectedError(`Bảng mã "${encoding}" không được hỗ trợ`, true, 'Dùng tên bảng mã như utf-8, windows-1258, tcvn3, vni, shift_jis…');
    const bytes = await this.detectionBytes(source);
    const detection = this.detector.detect(bytes, fileName, this.limits);
    if (detection.kind === DetectionKind.UNSUPPORTED) throw new DatasetRejectedError(detection.reason, !NOT_TABLE_DATA.has(detection.format), detection.hint);
    const reader = this.readers.get(detection.format);
    if (!reader) throw new DatasetRejectedError(`Chưa có bộ đọc cho định dạng ${detection.format}`, true);
    const result: ReadResult = await reader.read(source, detection.format, { fileName, limits: this.limits, depth, ...(encoding ? { encoding } : {}) });
    if (detection.macro) {
      result.warnings.unshift({ code: WarningCode.MACRO_IGNORED, severity: WarningSeverity.WARNING, message: 'File có macro VBA (.xlsm) — chỉ đọc dữ liệu, macro không bao giờ được chạy' });
    }
    if (depth > 0) result.innerFormats = [detection.format, ...(result.innerFormats ?? [])];
    return { format: detection.format, reader: reader.name, result };
  }
}
