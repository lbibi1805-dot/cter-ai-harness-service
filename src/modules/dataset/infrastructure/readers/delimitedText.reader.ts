import * as path from 'path';
import { parse as parseStream } from 'csv-parse';
import { parse } from 'csv-parse/sync';
import {
  CANDIDATE_DELIMITERS,
  DatasetRejectedError,
  SourceFormat,
  WarningCode,
  WarningSeverity,
  type ByteSource,
  type DatasetWarning,
  type DecodedText,
  type EncodingChoice,
  type EncodingDetector,
  type RawTable,
  type ReadOptions,
  type ReadResult,
  type TabularReader,
} from '../../domain';
import { LOW_ENCODING_CONFIDENCE } from '../constants/encoding.constants';
import { DELIMITER_SAMPLE_LINES, MIN_FIXED_WIDTH_LINES, TEXT_READER_ROW_SLACK } from '../constants/readers.constants';

/** Warnings known as soon as the encoding is chosen (02 §5). */
export function encodingChoiceWarnings(choice: EncodingChoice, name: string): DatasetWarning[] {
  const warnings: DatasetWarning[] = [];
  if (choice.legacy) {
    warnings.push({ code: WarningCode.LEGACY_VIETNAMESE_ENCODING, severity: WarningSeverity.INFO, table: name, message: `File dùng bảng mã tiếng Việt cũ ${choice.label.toUpperCase()} — đã chuyển sang Unicode (NFC)` });
  }
  if (choice.confidence < LOW_ENCODING_CONFIDENCE) {
    warnings.push({ code: WarningCode.LOW_ENCODING_CONFIDENCE, severity: WarningSeverity.WARNING, table: name, message: `Không chắc bảng mã của file (đoán ${choice.label}, độ tin cậy ${(choice.confidence * 100).toFixed(0)}%) — nếu chữ bị lỗi, cho biết bảng mã để đọc lại` });
  }
  return warnings;
}

/** Warnings counted while decoding (bad bytes, control characters). */
export function decodingWarnings(counts: { replacementChars: number; controlChars: number }, name: string): DatasetWarning[] {
  const warnings: DatasetWarning[] = [];
  if (counts.replacementChars > 0) {
    warnings.push({ code: WarningCode.REPLACEMENT_CHARACTERS, severity: WarningSeverity.WARNING, table: name, count: counts.replacementChars, message: `${counts.replacementChars} ký tự không giải mã được (\uFFFD) — file có byte hỏng hoặc sai bảng mã` });
  }
  if (counts.controlChars > 0) {
    warnings.push({ code: WarningCode.CONTROL_CHARACTERS, severity: WarningSeverity.INFO, table: name, count: counts.controlChars, message: `${counts.controlChars} ký tự điều khiển lạ trong file` });
  }
  return warnings;
}

/** Warnings every in-memory text reader adds about how the bytes were decoded (02 §5). */
export function encodingWarnings(decoded: DecodedText, name: string): DatasetWarning[] {
  return [
    ...encodingChoiceWarnings({ label: decoded.encoding, codec: decoded.encoding, confidence: decoded.confidence, legacy: decoded.legacy, skip: 0 }, name),
    ...decodingWarnings(decoded, name),
  ];
}

/** Bytes used to choose the encoding of a streamed (inflated) file, and the decoded head used for delimiters. */
export const STREAM_ENCODING_SAMPLE_BYTES = 8 * 1024 * 1024;
export const HEAD_TEXT_BYTES = 1024 * 1024;

/**
 * A text file opened for streaming (06 §2.2): encoding chosen once (whole buffer when in memory, else the first
 * 8 MB), the head decoded for format sniffing, and `text()` decoding every pass again. The decoding warnings
 * (bad bytes, control characters) are added to `warnings` when the first pass completes.
 */
export interface OpenedText {
  choice: EncodingChoice;
  head: string;
  /** Whole text fits in the head. */
  complete: boolean;
  text(): AsyncIterable<string>;
}

export async function openText(source: ByteSource, encodings: EncodingDetector, forced: string | undefined, onCounted: (warnings: DatasetWarning[]) => void, name: string): Promise<OpenedText> {
  const sample = source.inMemory ? await source.buffer() : await source.head(STREAM_ENCODING_SAMPLE_BYTES);
  const choice = encodings.choose(sample, forced);
  const headBytes = sample.subarray(0, HEAD_TEXT_BYTES);
  const headDecoder = encodings.decoder(choice);
  const complete = source.size !== undefined && source.size <= HEAD_TEXT_BYTES && sample.length === source.size;
  const head = (headDecoder.write(headBytes) + (complete ? headDecoder.end() : '')).replace(/^\uFEFF/, '');
  let counted = false;
  return {
    choice, head, complete,
    async *text() {
      const decoder = encodings.decoder(choice);
      let first = true;
      for await (const chunk of source.chunks()) {
        let piece = decoder.write(chunk);
        if (first && piece) {
          piece = piece.replace(/^\uFEFF/, '');
          first = false;
        }
        if (piece) yield piece;
      }
      const rest = decoder.end();
      if (rest) yield first ? rest.replace(/^\uFEFF/, '') : rest;
      if (!counted) {
        counted = true;
        onCounted(decodingWarnings(decoder, name));
      }
    },
  };
}

/** Text pieces → lines (split on `\n`, as the in-memory reader did). */
export async function* linesOf(text: AsyncIterable<string>): AsyncIterable<string> {
  let rest = '';
  for await (const piece of text) {
    rest += piece;
    let at = rest.indexOf('\n');
    let from = 0;
    while (at >= 0) {
      yield rest.slice(from, at);
      from = at + 1;
      at = rest.indexOf('\n', from);
    }
    rest = rest.slice(from);
  }
  yield rest;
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

/** CSV/TSV/PSV/TXT/DAT (RFC 4180 quotes, any delimiter) and fixed-width text (02 §6), any encoding (02 §5), streamed (06 §2.2). */
export class DelimitedTextReader implements TabularReader {
  readonly name = 'delimited-text';
  readonly formats = [SourceFormat.DELIMITED, SourceFormat.FIXED_WIDTH] as const;

  constructor(private readonly encodings: EncodingDetector) {}

  async read(source: ByteSource, format: SourceFormat, options: ReadOptions): Promise<ReadResult> {
    const name = path.parse(options.fileName).name || 'data';
    const warnings: DatasetWarning[] = [];
    const opened = await openText(source, this.encodings, options.encoding, (late) => warnings.push(...late), name);
    warnings.push(...encodingChoiceWarnings(opened.choice, name));
    const limit = options.limits.maxRows + TEXT_READER_ROW_SLACK;
    const extension = path.extname(options.fileName).toLowerCase();
    const delimiter = format === SourceFormat.FIXED_WIDTH ? null : detectDelimiter(opened.head, extension);
    const table: RawTable = { name, rows: async function* () {} };
    let rows: () => AsyncIterable<string[]>;
    if (delimiter) {
      rows = () => parseDelimited(opened.text(), delimiter);
    } else {
      const lines = opened.head.split('\n');
      const starts = fixedWidthBoundaries(lines);
      if (starts) rows = () => mapLines(opened.text(), (line) => (line.trim() ? splitFixed(line, starts) : []));
      else if (format === SourceFormat.FIXED_WIDTH || lines.filter((l) => l.trim()).length >= 2) rows = () => mapLines(opened.text(), (line) => [line]);
      else throw new DatasetRejectedError('Không nhận ra cấu trúc bảng trong file văn bản (không có dấu phân cách hay cột thẳng hàng)', true, 'Gửi CSV có dấu phân cách , ; tab hoặc | .');
    }
    table.rows = async function* () {
      let count = 0;
      for await (const row of rows()) {
        if (count++ >= limit) {
          table.truncatedAtRows = options.limits.maxRows;
          return;
        }
        yield row;
      }
    };
    return {
      tables: [table], warnings, encoding: opened.choice.label, encodingConfidence: opened.choice.confidence,
      ...(delimiter ? { delimiter } : {}),
    };
  }
}

async function* mapLines(text: AsyncIterable<string>, map: (line: string) => string[]): AsyncIterable<string[]> {
  for await (const line of linesOf(text)) yield map(line);
}

/**
 * csv-parse fed piece by piece (06 §2.2): `write()` runs the parser synchronously, records are collected per piece
 * and handed out in batches — no stream piping per row.
 */
async function* parseDelimited(text: AsyncIterable<string>, delimiter: string): AsyncIterable<string[]> {
  const parser = parseStream({ delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: false });
  let batch: string[][] = [];
  let failure: Error | null = null;
  parser.on('data', (record: string[]) => batch.push(record));
  parser.on('error', (err: Error) => {
    failure = err;
  });
  const fail = (err: Error) => new DatasetRejectedError(`Không đọc được file văn bản phân cách: ${err.message}`, true);
  try {
    for await (const piece of text) {
      parser.write(piece);
      if (failure) throw fail(failure);
      if (batch.length) {
        const ready = batch;
        batch = [];
        yield* ready;
      }
    }
    await new Promise<void>((resolve) => parser.end(resolve));
    if (failure) throw fail(failure);
    yield* batch;
  } finally {
    parser.destroy();
  }
}
