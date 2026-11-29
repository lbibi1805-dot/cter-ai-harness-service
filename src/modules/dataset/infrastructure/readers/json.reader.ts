import * as path from 'path';
import {
  DatasetRejectedError,
  SourceFormat,
  WarningCode,
  WarningSeverity,
  type ByteSource,
  type DatasetWarning,
  type EncodingDetector,
  type RawCell,
  type RawTable,
  type ReadOptions,
  type ReadResult,
  type TabularReader,
} from '../../domain';
import { JSON_MAX_DEPTH, JSON_PATH_SEPARATOR, TEXT_READER_ROW_SLACK } from '../constants/readers.constants';
import { encodingChoiceWarnings, linesOf, openText } from './delimitedText.reader';
import { JsonScanner, type JsonEvent } from './jsonScanner';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const PARENT_COLUMN = '_parent_row';

function isObject(value: Json): value is { [key: string]: Json } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isObjectArray(value: Json): value is { [key: string]: Json }[] {
  return Array.isArray(value) && value.length > 0 && value.every(isObject);
}

interface Flattener {
  /** Rows produced so far per table (parent row numbers, DATASET_MAX_ROWS). */
  counts: Map<string, number>;
  headers: Map<string, string[]>;
  seen: Map<string, Set<string>>;
  nested: boolean;
  limit: number;
  /** Rows pass: receives the rows of `only`. */
  emit?: (row: Map<string, RawCell>) => void;
  only?: string;
}

function newFlattener(limit: number, only?: string, emit?: (row: Map<string, RawCell>) => void): Flattener {
  return { counts: new Map(), headers: new Map(), seen: new Map(), nested: false, limit, ...(only !== undefined ? { only, emit } : {}) };
}

/** `{a: {b: 1}}` → `a.b`; primitive arrays → `x; y`; arrays of objects → child table `<table>.<key>` + `_parent_row`. */
function flattenRow(record: { [key: string]: Json }, table: string, parentRow: number | null, f: Flattener): void {
  const count = f.counts.get(table) ?? 0;
  if (!f.headers.has(table)) {
    f.headers.set(table, []);
    f.seen.set(table, new Set());
  }
  if (count >= f.limit) return;
  const row = new Map<string, RawCell>();
  if (parentRow !== null) row.set(PARENT_COLUMN, parentRow);
  const rowNumber = count + 1;
  const children: [string, { [key: string]: Json }[]][] = [];
  const walk = (value: Json, prefix: string, depth: number) => {
    if (isObject(value) && depth < JSON_MAX_DEPTH) {
      f.nested ||= depth > 0;
      for (const [key, inner] of Object.entries(value)) walk(inner, prefix ? `${prefix}${JSON_PATH_SEPARATOR}${key}` : key, depth + 1);
      return;
    }
    if (isObjectArray(value) && depth < JSON_MAX_DEPTH) {
      f.nested = true;
      children.push([prefix, value]);
      return;
    }
    let cell: RawCell;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') cell = value;
    else if (Array.isArray(value) && value.every((v) => v === null || typeof v !== 'object')) {
      f.nested = true;
      cell = value.map((v) => String(v)).join('; ');
    } else cell = JSON.stringify(value);
    row.set(prefix || 'value', cell);
  };
  walk(record, '', 0);
  const header = f.headers.get(table)!;
  const seen = f.seen.get(table)!;
  for (const key of row.keys()) {
    if (seen.has(key)) continue;
    seen.add(key);
    header.push(key);
  }
  f.counts.set(table, rowNumber);
  if (f.emit && table === f.only) f.emit(row);
  for (const [key, items] of children) for (const item of items) flattenRow(item, `${table}${JSON_PATH_SEPARATOR}${key}`, rowNumber, f);
}

/** Shape of a JSON document, learnt in one streaming pass (which records make the tables — recordSets of 29/11). */
interface JsonShape {
  root: 'array' | 'object' | 'value';
  count: number;
  allObjects: boolean;
  allArrays: boolean;
  members: { key: string; array: boolean; allObjects: boolean; count: number; isObject: boolean }[];
}

function invalid(err: unknown): DatasetRejectedError {
  return new DatasetRejectedError(`File JSON không hợp lệ: ${(err as Error).message}`, true, 'Kiểm tra file bằng một JSON validator, hoặc gửi CSV.');
}

function parseJson(text: string): Json {
  try {
    return JSON.parse(text) as Json;
  } catch (err) {
    throw invalid(err);
  }
}

async function* scanEvents(text: AsyncIterable<string>): AsyncIterable<JsonEvent> {
  const scanner = new JsonScanner();
  try {
    for await (const piece of text) yield* scanner.push(piece);
    yield* scanner.end();
  } catch (err) {
    if (err instanceof DatasetRejectedError) throw err;
    throw invalid(err);
  }
}

async function shapeOf(text: AsyncIterable<string>): Promise<JsonShape> {
  const shape: JsonShape = { root: 'value', count: 0, allObjects: true, allArrays: true, members: [] };
  let member: JsonShape['members'][number] | null = null;
  for await (const event of scanEvents(text)) {
    switch (event.kind) {
      case 'root': shape.root = event.type; break;
      case 'element':
        shape.count++;
        if (event.text[0] !== '{') shape.allObjects = false;
        if (event.text[0] !== '[') shape.allArrays = false;
        break;
      case 'member': shape.members.push({ key: event.key, array: false, allObjects: false, count: 0, isObject: event.text[0] === '{' }); break;
      case 'arrayStart':
        member = { key: event.key, array: true, allObjects: true, count: 0, isObject: false };
        shape.members.push(member);
        break;
      case 'memberElement':
        member!.count++;
        if (event.text[0] !== '{') member!.allObjects = false;
        break;
      default: break;
    }
  }
  return shape;
}

interface JsonRecord {
  table: string;
  record: { [key: string]: Json };
}

type Records = () => AsyncIterable<JsonRecord>;

/**
 * JSON (array / object of arrays / dict of records) and JSON Lines (02 §6, P2), streamed (06 §2.2): a shape pass,
 * a header pass, then every table's rows re-read on demand. Encoding: UTF-8/16/32 by detection.
 */
export class JsonReader implements TabularReader {
  readonly name = 'json';
  readonly formats = [SourceFormat.JSON, SourceFormat.JSONL] as const;

  constructor(private readonly encodings: EncodingDetector) {}

  async read(source: ByteSource, format: SourceFormat, options: ReadOptions): Promise<ReadResult> {
    const name = path.parse(options.fileName).name || 'data';
    const warnings: DatasetWarning[] = [];
    const opened = await openText(source, this.encodings, options.encoding, (late) => warnings.push(...late), name);
    warnings.push(...encodingChoiceWarnings(opened.choice, name));
    const limit = options.limits.maxRows + TEXT_READER_ROW_SLACK;
    let truncatedAt: number | undefined;
    let records: Records;
    let bad = 0;

    if (format === SourceFormat.JSONL) {
      let firstPass = true;
      records = async function* () {
        let rows = 0;
        let badHere = 0;
        for await (const line of linesOf(opened.text())) {
          if (!line.trim()) continue;
          if (rows >= limit) {
            truncatedAt = options.limits.maxRows;
            break;
          }
          let value: Json;
          try {
            value = JSON.parse(line) as Json;
          } catch {
            badHere++;
            continue;
          }
          rows++;
          yield { table: name, record: isObject(value) ? value : { value } };
        }
        if (firstPass) {
          firstPass = false;
          bad = badHere;
        }
      };
    } else {
      const shape = await shapeOf(opened.text());
      records = recordsOf(shape, () => opened.text(), name, limit);
      const sets = shape.root === 'array' ? [shape.count] : shape.members.filter((m) => m.array && m.allObjects && m.count > 0).map((m) => m.count);
      if (sets.some((count) => count > limit)) truncatedAt = options.limits.maxRows;
    }

    const headers = newFlattener(limit);
    for await (const { table, record } of records()) flattenRow(record, table, null, headers);
    if (bad) warnings.push({ code: WarningCode.MIXED_TYPES, severity: WarningSeverity.WARNING, table: name, count: bad, message: `${bad} dòng JSON Lines không phải JSON hợp lệ — bỏ qua` });
    if (headers.nested) warnings.push({ code: WarningCode.NESTED_FLATTENED, severity: WarningSeverity.INFO, message: 'Object lồng nhau được làm phẳng thành cột a.b.c; mảng object thành bảng con (cột _parent_row nối về dòng cha)' });
    const tables: RawTable[] = [...headers.headers.entries()].map(([table, header]) => ({
      name: table,
      header,
      rows: () => rowsOf(records, table, header, limit),
      ...(truncatedAt && table === name ? { truncatedAtRows: truncatedAt } : {}),
    }));
    return { tables, warnings, encoding: opened.choice.label, encodingConfidence: opened.choice.confidence };
  }
}

/** One table's rows: every record flattened again, only that table's rows kept (one record at a time). */
async function* rowsOf(records: Records, table: string, header: string[], limit: number): AsyncIterable<RawCell[]> {
  const pending: RawCell[][] = [];
  const f = newFlattener(limit, table, (row) => pending.push(header.map((key) => row.get(key) ?? null)));
  for await (const { table: t, record } of records()) {
    flattenRow(record, t, null, f);
    while (pending.length) yield pending.shift()!;
  }
}

/** The records of a JSON document of this shape (same tables as recordSets did in memory). */
function recordsOf(shape: JsonShape, text: () => AsyncIterable<string>, name: string, limit: number): Records {
  if (shape.root === 'value' || (shape.root === 'object' && !shape.members.some((m) => m.array && m.allObjects && m.count > 0) && !(shape.members.length > 1 && shape.members.every((m) => m.isObject)))) {
    // A single record (a primitive, or an object that is not a table container): parse it whole.
    return async function* () {
      let whole = '';
      for await (const piece of text()) whole += piece;
      const root = parseJson(whole);
      yield { table: name, record: isObject(root) ? root : { value: root } };
    };
  }
  if (shape.root === 'array') {
    const objects = shape.allObjects && shape.count > 0;
    return async function* () {
      let n = 0;
      for await (const event of scanEvents(text())) {
        if (event.kind !== 'element') continue;
        if (n++ >= limit) continue;
        const value = parseJson(event.text);
        if (objects) yield { table: name, record: value as { [key: string]: Json } };
        else if (shape.allArrays) yield { table: name, record: Object.fromEntries((value as Json[]).map((v, i) => [`col_${i + 1}`, v])) };
        else yield { table: name, record: { value } };
      }
    };
  }
  const tableMembers = new Set(shape.members.filter((m) => m.array && m.allObjects && m.count > 0).map((m) => m.key));
  if (tableMembers.size) {
    return async function* () {
      const counts = new Map<string, number>();
      for await (const event of scanEvents(text())) {
        if (event.kind !== 'memberElement' || !tableMembers.has(event.key)) continue;
        const n = counts.get(event.key) ?? 0;
        counts.set(event.key, n + 1);
        if (n >= limit) continue;
        yield { table: event.key, record: parseJson(event.text) as { [key: string]: Json } };
      }
    };
  }
  // Dict of records: `{id: {...}, id2: {...}}` → rows with `_key`.
  return async function* () {
    let n = 0;
    for await (const event of scanEvents(text())) {
      if (event.kind !== 'member' || n++ >= limit) continue;
      yield { table: name, record: { _key: event.key, ...(parseJson(event.text) as { [key: string]: Json }) } };
    }
  };
}
