import { unzipSync } from 'fflate';
import { DetectionKind, SourceFormat, UnsupportedFormat, type FormatDetection, type FormatDetector, type IngestLimits } from '../domain';
import { DatasetRejectedError } from '../domain/errors/dataset.errors';
import { IconvEncodingDetector } from './encodingDetector.adapter';
import { MAGIC, SNIFF_TEXT_BYTES } from './constants/formatDetector.constants';
import type { ZipEntryInfo } from './interfaces/archive.interface';

function startsWith(bytes: Buffer, magic: readonly number[] | string, offset = 0): boolean {
  const expected = typeof magic === 'string' ? Buffer.from(magic, 'latin1') : Buffer.from(magic);
  return bytes.length >= offset + expected.length && bytes.subarray(offset, offset + expected.length).equals(expected);
}

function containsUtf16(bytes: Buffer, text: string): boolean {
  return bytes.includes(Buffer.from(text, 'utf16le'));
}

function unsupported(format: UnsupportedFormat, reason: string, hint?: string): FormatDetection {
  return { kind: DetectionKind.UNSUPPORTED, format, reason, ...(hint ? { hint } : {}) };
}

const EXPORT_HINT = 'Xuất sang CSV (UTF-8) hoặc XLSX rồi gửi lại.';

/**
 * ZIP central directory without inflating anything except the tiny `mimetype` entry; zip-bomb limits
 * (DATASET_MAX_UNZIPPED_BYTES, ratio > DATASET_MAX_COMPRESSION_RATIO) are enforced here, before any parse.
 */
export function listZip(bytes: Buffer, limits: IngestLimits): { entries: ZipEntryInfo[]; mimetype?: string } {
  const entries: ZipEntryInfo[] = [];
  let mimetype: string | undefined;
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        entries.push({ name: file.name, size: file.size, originalSize: file.originalSize });
        total += file.originalSize;
        if (total > limits.maxUnzippedBytes) {
          throw new DatasetRejectedError(`File nén giải ra hơn ${Math.round(limits.maxUnzippedBytes / 1048576)} MB (DATASET_MAX_UNZIPPED_BYTES) — nghi zip bomb, không đọc`, true);
        }
        if (file.size > 0 && file.originalSize / file.size > limits.maxCompressionRatio && file.originalSize > 1024 * 1024) {
          throw new DatasetRejectedError(`Tỉ lệ nén của "${file.name}" là ${Math.round(file.originalSize / file.size)}:1 (> ${limits.maxCompressionRatio}) — nghi zip bomb, không đọc`, true);
        }
        return file.name === 'mimetype';
      },
    });
  } catch (err) {
    if (err instanceof DatasetRejectedError) throw err;
    throw new DatasetRejectedError(`File ZIP hỏng hoặc có mật khẩu: ${(err as Error).message}`, true, 'Mở và lưu lại file, hoặc bỏ mật khẩu.');
  }
  if (files.mimetype) mimetype = Buffer.from(files.mimetype).toString('latin1').trim();
  return { entries, ...(mimetype ? { mimetype } : {}) };
}

/** Decides the format from magic bytes and structure (02 §6); the extension is only a tie-breaker for text. */
export class MagicFormatDetector implements FormatDetector {
  constructor(private readonly encodings = new IconvEncodingDetector()) {}

  detect(bytes: Buffer, fileName: string, limits: IngestLimits): FormatDetection {
    if (bytes.length === 0) throw new DatasetRejectedError('File rỗng (0 byte)', true);
    const lower = fileName.toLowerCase();
    if (startsWith(bytes, MAGIC.ZIP) || startsWith(bytes, MAGIC.ZIP_EMPTY)) return this.detectZip(bytes, limits);
    if (startsWith(bytes, MAGIC.OLE2)) return this.detectOle(bytes);
    if (startsWith(bytes, MAGIC.GZIP)) return { kind: DetectionKind.TABULAR, format: SourceFormat.GZIP };
    if (startsWith(bytes, MAGIC.BZIP2)) return { kind: DetectionKind.TABULAR, format: SourceFormat.BZIP2 };
    if (startsWith(bytes, MAGIC.PARQUET)) return { kind: DetectionKind.TABULAR, format: SourceFormat.PARQUET };
    if (startsWith(bytes, MAGIC.ARROW_FILE) || startsWith(bytes, MAGIC.ARROW_STREAM)) return { kind: DetectionKind.TABULAR, format: SourceFormat.ARROW };
    if (startsWith(bytes, MAGIC.FEATHER_V1)) return unsupported(UnsupportedFormat.UNKNOWN_BINARY, 'Feather v1 (định dạng cũ) chưa đọc được', 'Lưu lại bằng pandas `df.to_feather()` (Feather v2 / Arrow IPC) hoặc CSV.');
    if (startsWith(bytes, MAGIC.SQLITE)) return unsupported(UnsupportedFormat.SQLITE, 'File SQLite chưa đọc được (P6)', 'Xuất từng bảng ra CSV (`.mode csv` trong sqlite3) rồi gửi lại.');
    if (startsWith(bytes, MAGIC.ACCESS_JET, 4) || startsWith(bytes, MAGIC.ACCESS_ACE, 4)) return unsupported(UnsupportedFormat.ACCESS, 'File Microsoft Access (.mdb/.accdb) chưa đọc được (P6)', EXPORT_HINT);
    if (startsWith(bytes, MAGIC.SAS, 12)) return unsupported(UnsupportedFormat.SAS, 'File SAS (.sas7bdat) chưa đọc được (P6)', EXPORT_HINT);
    if (startsWith(bytes, MAGIC.SPSS2) || startsWith(bytes, MAGIC.SPSS3)) return unsupported(UnsupportedFormat.SPSS, 'File SPSS (.sav) chưa đọc được (P6)', EXPORT_HINT);
    if (startsWith(bytes, MAGIC.STATA) || (lower.endsWith('.dta') && bytes[0] >= 0x66 && bytes[0] <= 0x77)) return unsupported(UnsupportedFormat.STATA, 'File Stata (.dta) chưa đọc được (P6)', EXPORT_HINT);
    if (startsWith(bytes, MAGIC.PDF)) return unsupported(UnsupportedFormat.PDF, 'Đây là PDF, không phải file dữ liệu bảng', 'Gửi PDF như tài liệu thường; muốn phân tích bảng trong PDF thì xuất bảng ra CSV/XLSX.');
    if ([MAGIC.PNG, MAGIC.JPEG, MAGIC.GIF, MAGIC.WEBP].some((m) => startsWith(bytes, m))) return unsupported(UnsupportedFormat.IMAGE, 'Đây là ảnh, không phải file dữ liệu bảng');
    if ([MAGIC.EXE, MAGIC.ELF, MAGIC.MACHO, MAGIC.RAR, MAGIC.SEVEN_ZIP].some((m) => startsWith(bytes, m))) {
      return unsupported(UnsupportedFormat.EXECUTABLE, 'File thực thi / nén không hỗ trợ — không đọc (đổi đuôi không đổi được nội dung file)');
    }
    return this.detectText(bytes, lower);
  }

  private detectZip(bytes: Buffer, limits: IngestLimits): FormatDetection {
    const { entries, mimetype } = listZip(bytes, limits);
    const names = new Set(entries.map((e) => e.name));
    if (names.has('xl/workbook.xml')) return { kind: DetectionKind.TABULAR, format: SourceFormat.XLSX, macro: names.has('xl/vbaProject.bin') };
    if (names.has('xl/workbook.bin')) return { kind: DetectionKind.TABULAR, format: SourceFormat.XLSB, macro: names.has('xl/vbaProject.bin') };
    if (mimetype?.startsWith('application/vnd.oasis.opendocument.spreadsheet')) return { kind: DetectionKind.TABULAR, format: SourceFormat.ODS };
    if (mimetype?.startsWith('application/vnd.oasis.opendocument')) return unsupported(UnsupportedFormat.WORD, 'File OpenDocument không phải bảng tính (văn bản / trình chiếu)');
    if ([...names].some((n) => n.startsWith('Index/') && n.endsWith('.iwa'))) return { kind: DetectionKind.TABULAR, format: SourceFormat.NUMBERS };
    if (names.has('word/document.xml')) return unsupported(UnsupportedFormat.WORD, 'Đây là file Word (.docx), không phải dữ liệu bảng', 'Gửi như tài liệu thường; bảng trong Word thì copy sang Excel/CSV.');
    if (names.has('ppt/presentation.xml')) return unsupported(UnsupportedFormat.WORD, 'Đây là file PowerPoint, không phải dữ liệu bảng');
    return { kind: DetectionKind.TABULAR, format: SourceFormat.ZIP };
  }

  private detectOle(bytes: Buffer): FormatDetection {
    if (containsUtf16(bytes, 'EncryptedPackage')) {
      return unsupported(UnsupportedFormat.ENCRYPTED_OFFICE, 'File Office có mật khẩu — không đọc được', 'Mở file, bỏ mật khẩu (File → Info → Protect Workbook) rồi gửi lại.');
    }
    if (containsUtf16(bytes, 'WordDocument')) return unsupported(UnsupportedFormat.WORD, 'Đây là file Word (.doc), không phải dữ liệu bảng');
    return { kind: DetectionKind.TABULAR, format: SourceFormat.XLS };
  }

  private detectText(bytes: Buffer, lowerName: string): FormatDetection {
    const decoded = this.encodings.decode(bytes.subarray(0, SNIFF_TEXT_BYTES));
    const controlShare = decoded.controlChars / Math.max(1, decoded.text.length);
    if (controlShare > 0.1 || decoded.replacementChars / Math.max(1, decoded.text.length) > 0.3) {
      return unsupported(UnsupportedFormat.UNKNOWN_BINARY, 'File nhị phân không nhận ra được định dạng bảng nào', EXPORT_HINT);
    }
    const head = decoded.text.replace(/^\uFEFF/, '').trimStart();
    const sniff = head.slice(0, 4096).toLowerCase();
    if (head.startsWith('<')) {
      if (sniff.includes('urn:schemas-microsoft-com:office:spreadsheet') || /<\?mso-application\s+progid="excel\.sheet"/.test(sniff)) {
        return { kind: DetectionKind.TABULAR, format: SourceFormat.SPREADSHEET_XML };
      }
      if (sniff.includes('urn:oasis:names:tc:opendocument:xmlns:office') && sniff.includes('spreadsheet')) return { kind: DetectionKind.TABULAR, format: SourceFormat.ODS };
      if (/<table[\s>]/.test(decoded.text.slice(0, SNIFF_TEXT_BYTES).toLowerCase())) return { kind: DetectionKind.TABULAR, format: SourceFormat.HTML };
      return unsupported(UnsupportedFormat.UNKNOWN_BINARY, 'File XML/HTML không chứa bảng (<table>) hay bảng tính Excel 2003', EXPORT_HINT);
    }
    if (head.startsWith('{') || head.startsWith('[')) {
      const lines = head.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3);
      const jsonLines = lines.length >= 2 && lines.every((line) => {
        try {
          const value = JSON.parse(line);
          return value !== null && typeof value === 'object';
        } catch {
          return false;
        }
      });
      if (jsonLines || lowerName.endsWith('.jsonl') || lowerName.endsWith('.ndjson')) return { kind: DetectionKind.TABULAR, format: SourceFormat.JSONL };
      return { kind: DetectionKind.TABULAR, format: SourceFormat.JSON };
    }
    if (lowerName.endsWith('.fwf') || lowerName.endsWith('.prn')) return { kind: DetectionKind.TABULAR, format: SourceFormat.FIXED_WIDTH };
    return { kind: DetectionKind.TABULAR, format: SourceFormat.DELIMITED };
  }
}
