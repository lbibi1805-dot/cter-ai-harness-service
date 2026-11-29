import * as path from 'path';
import { parse } from 'csv-parse/sync';
import {
  CANDIDATE_DELIMITERS,
  DatasetRejectedError,
  SourceFormat,
  WarningCode,
  WarningSeverity,
  type DatasetWarning,
  type DecodedText,
  type EncodingDetector,
  type RawTable,
  type ReadOptions,
  type ReadResult,
  type TabularReader,
} from '../../domain';
import { LOW_ENCODING_CONFIDENCE } from '../constants/encoding.constants';
import { DELIMITER_SAMPLE_LINES, MIN_FIXED_WIDTH_LINES, TEXT_READER_ROW_SLACK } from '../constants/readers.constants';

/** Warnings every text reader adds about how the bytes were decoded (02 §5). */
export function encodingWarnings(decoded: DecodedText, name: string): DatasetWarning[] {
  const warnings: DatasetWarning[] = [];
  if (decoded.legacy) {
    warnings.push({ code: WarningCode.LEGACY_VIETNAMESE_ENCODING, severity: WarningSeverity.INFO, table: name, message: `File dùng bảng mã tiếng Việt cũ ${decoded.encoding.toUpperCase()} — đã chuyển sang Unicode (NFC)` });
  }
  if (decoded.confidence < LOW_ENCODING_CONFIDENCE) {
    warnings.push({ code: WarningCode.LOW_ENCODING_CONFIDENCE, severity: WarningSeverity.WARNING, table: name, message: `Không chắc bảng mã của file (đoán ${decoded.encoding}, độ tin cậy ${(decoded.confidence * 100).toFixed(0)}%) — nếu chữ bị lỗi, cho biết bảng mã để đọc lại` });
  }
  if (decoded.replacementChars > 0) {
    warnings.push({ code: WarningCode.REPLACEMENT_CHARACTERS, severity: WarningSeverity.WARNING, table: name, count: decoded.replacementChars, message: `${decoded.replacementChars} ký tự không giải mã được (\uFFFD) — file có byte hỏng hoặc sai bảng mã` });
  }
  if (decoded.controlChars > 0) {
    warnings.push({ code: WarningCode.CONTROL_CHARACTERS, severity: WarningSeverity.INFO, table: name, count: decoded.controlChars, message: `${decoded.controlChars} ký tự điều khiển lạ trong file` });
  }
  return warnings;
}

interface DelimiterScore {
  delimiter: string;
  fields: number;
  consistency: number;
}

function scoreDelimiter(sample: string, delimiter: string): DelimiterScore {
  let records: string[][];
  try {
    records = parse(sample, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: true, to: DELIMITER_SAMPLE_LINES });
  } catch {
    return { delimiter, fields: 0, consistency: 0 };
  }
  if (records.length === 0) return { delimiter, fields: 0, consistency: 0 };
  const counts = new Map<number, number>();
  for (const record of records) counts.set(record.length, (counts.get(record.length) ?? 0) + 1);
  const [fields, hits] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return { delimiter, fields, consistency: hits / records.length };
}

/** Delimiter with the most consistent field count (> 1 field); ties go to the earlier candidate. */
export function detectDelimiter(text: string, extension: string): string | null {
  const sample = text.split('\n').slice(0, DELIMITER_SAMPLE_LINES * 2).join('\n');
  const scores = CANDIDATE_DELIMITERS.map((d) => scoreDelimiter(sample, d)).filter((s) => s.fields > 1);
  if (extension === '.tsv' || extension === '.tab') {
    const tab = scores.find((s) => s.delimiter === '\t');
    if (tab && tab.consistency >= 0.8) return '\t';
  }
  scores.sort((a, b) => b.consistency * Math.log2(b.fields + 1) - a.consistency * Math.log2(a.fields + 1));
  return scores[0] && scores[0].consistency >= 0.6 ? scores[0].delimiter : null;
}

/** Column boundaries of fixed-width text: character positions that are blank on every sampled line. */
export function fixedWidthBoundaries(lines: string[]): number[] | null {
  const sample = lines.filter((l) => l.trim()).slice(0, DELIMITER_SAMPLE_LINES);
  if (sample.length < MIN_FIXED_WIDTH_LINES) return null;
  const width = Math.max(...sample.map((l) => l.length));
  const blank = Array.from({ length: width }, (_, i) => sample.every((line) => i >= line.length || line[i] === ' '));
  const starts: number[] = [];
  for (let i = 0; i < width; i++) if (!blank[i] && (i === 0 || blank[i - 1])) starts.push(i);
  return starts.length >= 2 ? starts : null;
}

function splitFixed(line: string, starts: number[]): string[] {
  return starts.map((start, i) => line.slice(start, starts[i + 1] ?? undefined).trim());
}

/** CSV/TSV/PSV/TXT/DAT (RFC 4180 quotes, any delimiter) and fixed-width text (02 §6), any encoding (02 §5). */
export class DelimitedTextReader implements TabularReader {
  readonly name = 'delimited-text';
  readonly formats = [SourceFormat.DELIMITED, SourceFormat.FIXED_WIDTH] as const;

  constructor(private readonly encodings: EncodingDetector) {}

  async read(bytes: Buffer, format: SourceFormat, options: ReadOptions): Promise<ReadResult> {
    const decoded = this.encodings.decode(bytes, options.encoding);
    const name = path.parse(options.fileName).name || 'data';
    const warnings = encodingWarnings(decoded, name);
    const text = decoded.text.replace(/^\uFEFF/, '');
    const limit = options.limits.maxRows + TEXT_READER_ROW_SLACK;
    const extension = path.extname(options.fileName).toLowerCase();
    const delimiter = format === SourceFormat.FIXED_WIDTH ? null : detectDelimiter(text, extension);
    let rows: string[][];
    let usedDelimiter: string | undefined;
    if (delimiter) {
      try {
        rows = parse(text, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: false, to: limit + 1 });
      } catch (err) {
        throw new DatasetRejectedError(`Không đọc được file văn bản phân cách: ${(err as Error).message}`, true);
      }
      usedDelimiter = delimiter;
    } else {
      const lines = text.split('\n');
      const starts = fixedWidthBoundaries(lines);
      if (starts) rows = lines.slice(0, limit + 1).map((line) => (line.trim() ? splitFixed(line, starts) : []));
      else if (format === SourceFormat.FIXED_WIDTH || lines.filter((l) => l.trim()).length >= 2) rows = lines.slice(0, limit + 1).map((line) => [line]);
      else throw new DatasetRejectedError('Không nhận ra cấu trúc bảng trong file văn bản (không có dấu phân cách hay cột thẳng hàng)', true, 'Gửi CSV có dấu phân cách , ; tab hoặc | .');
    }
    const truncated = rows.length > limit;
    const table: RawTable = {
      name,
      rows: truncated ? rows.slice(0, limit) : rows,
      ...(truncated ? { truncatedAtRows: options.limits.maxRows } : {}),
    };
    return {
      tables: [table], warnings, encoding: decoded.encoding, encodingConfidence: decoded.confidence,
      ...(usedDelimiter ? { delimiter: usedDelimiter } : {}),
    };
  }
}
