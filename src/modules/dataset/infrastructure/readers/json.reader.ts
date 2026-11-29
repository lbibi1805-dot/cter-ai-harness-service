import * as path from 'path';
import {
  DatasetRejectedError,
  SourceFormat,
  WarningCode,
  WarningSeverity,
  type DatasetWarning,
  type EncodingDetector,
  type RawCell,
  type RawTable,
  type ReadOptions,
  type ReadResult,
  type TabularReader,
} from '../../domain';
import { JSON_MAX_DEPTH, JSON_PATH_SEPARATOR, TEXT_READER_ROW_SLACK } from '../constants/readers.constants';
import { encodingWarnings } from './delimitedText.reader';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const PARENT_COLUMN = '_parent_row';

function isObject(value: Json): value is { [key: string]: Json } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isObjectArray(value: Json): value is { [key: string]: Json }[] {
  return Array.isArray(value) && value.length > 0 && value.every(isObject);
}

interface Flattener {
  tables: Map<string, { header: string[]; rows: Map<string, RawCell>[] }>;
  nested: boolean;
  limit: number;
}

/** `{a: {b: 1}}` → `a.b`; primitive arrays → `x; y`; arrays of objects → child table `<table>.<key>` + `_parent_row`. */
function flattenRow(record: { [key: string]: Json }, table: string, parentRow: number | null, f: Flattener): void {
  const entry = f.tables.get(table) ?? { header: [], rows: [] };
  f.tables.set(table, entry);
  if (entry.rows.length >= f.limit) return;
  const row = new Map<string, RawCell>();
  if (parentRow !== null) row.set(PARENT_COLUMN, parentRow);
  const rowNumber = entry.rows.length + 1;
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
  for (const key of row.keys()) if (!entry.header.includes(key)) entry.header.push(key);
  entry.rows.push(row);
  for (const [key, items] of children) for (const item of items) flattenRow(item, `${table}${JSON_PATH_SEPARATOR}${key}`, rowNumber, f);
}

/** Where the records are: an array, the arrays inside an object, or a dict of records (`{id: {...}}`). */
function recordSets(root: Json, name: string): [string, { [key: string]: Json }[]][] {
  if (isObjectArray(root)) return [[name, root]];
  if (Array.isArray(root)) {
    if (root.every((v) => Array.isArray(v))) return [[name, (root as Json[][]).map((row) => Object.fromEntries(row.map((v, i) => [`col_${i + 1}`, v])))]];
    return [[name, root.map((value) => ({ value }))]];
  }
  if (isObject(root)) {
    const arrays = Object.entries(root).filter(([, v]) => isObjectArray(v)) as [string, { [key: string]: Json }[]][];
    if (arrays.length) return arrays;
    const values = Object.values(root);
    if (values.length > 1 && values.every(isObject)) return [[name, Object.entries(root).map(([key, v]) => ({ _key: key, ...(v as { [key: string]: Json }) }))]];
    return [[name, [root]]];
  }
  return [[name, [{ value: root }]]];
}

/** JSON (array / object of arrays / dict of records) and JSON Lines (02 §6, P2). Encoding: UTF-8/16/32 by detection. */
export class JsonReader implements TabularReader {
  readonly name = 'json';
  readonly formats = [SourceFormat.JSON, SourceFormat.JSONL] as const;

  constructor(private readonly encodings: EncodingDetector) {}

  async read(bytes: Buffer, format: SourceFormat, options: ReadOptions): Promise<ReadResult> {
    const decoded = this.encodings.decode(bytes, options.encoding);
    const name = path.parse(options.fileName).name || 'data';
    const warnings: DatasetWarning[] = encodingWarnings(decoded, name);
    const text = decoded.text.replace(/^\uFEFF/, '');
    const limit = options.limits.maxRows + TEXT_READER_ROW_SLACK;
    const f: Flattener = { tables: new Map(), nested: false, limit };
    let truncatedAt: number | undefined;
    if (format === SourceFormat.JSONL) {
      const lines = text.split('\n');
      let bad = 0;
      for (const line of lines) {
        if (!line.trim()) continue;
        if ((f.tables.get(name)?.rows.length ?? 0) >= limit) {
          truncatedAt = options.limits.maxRows;
          break;
        }
        try {
          const value = JSON.parse(line) as Json;
          flattenRow(isObject(value) ? value : { value }, name, null, f);
        } catch {
          bad++;
        }
      }
      if (bad) warnings.push({ code: WarningCode.MIXED_TYPES, severity: WarningSeverity.WARNING, table: name, count: bad, message: `${bad} dòng JSON Lines không phải JSON hợp lệ — bỏ qua` });
    } else {
      let root: Json;
      try {
        root = JSON.parse(text) as Json;
      } catch (err) {
        throw new DatasetRejectedError(`File JSON không hợp lệ: ${(err as Error).message}`, true, 'Kiểm tra file bằng một JSON validator, hoặc gửi CSV.');
      }
      for (const [table, records] of recordSets(root, name)) {
        if (records.length > limit) truncatedAt = options.limits.maxRows;
        for (const record of records.slice(0, limit)) flattenRow(record, table, null, f);
      }
    }
    if (f.nested) warnings.push({ code: WarningCode.NESTED_FLATTENED, severity: WarningSeverity.INFO, message: 'Object lồng nhau được làm phẳng thành cột a.b.c; mảng object thành bảng con (cột _parent_row nối về dòng cha)' });
    const tables: RawTable[] = [...f.tables.entries()].map(([table, entry]) => ({
      name: table,
      header: entry.header,
      rows: entry.rows.map((row) => entry.header.map((key) => row.get(key) ?? null)),
      ...(truncatedAt && table === name ? { truncatedAtRows: truncatedAt } : {}),
    }));
    return { tables, warnings, encoding: decoded.encoding, encodingConfidence: decoded.confidence };
  }
}
