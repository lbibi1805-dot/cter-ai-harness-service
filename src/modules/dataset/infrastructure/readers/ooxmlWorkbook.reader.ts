import * as path from 'path';
import {
  DatasetRejectedError,
  SourceFormat,
  WarningCode,
  WarningSeverity,
  excelSerialToDate,
  type ByteSource,
  type DatasetWarning,
  type RawCell,
  type RawTable,
  type ReadOptions,
  type ReadResult,
  type TabularReader,
} from '../../domain';
import { TEXT_READER_ROW_SLACK } from '../constants/readers.constants';
import { attribute, decodeXml, entryString, entryText, xmlElements, zipEntries, type ZipEntry } from './zipEntries';

/** Built-in number formats that are dates / times (ECMA-376 §18.8.30 + the CJK date ids). */
const BUILTIN_DATE_FORMATS: ReadonlySet<number> = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const TEXT_RUN = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
const PHONETIC = /<rPh\b[\s\S]*?<\/rPh>/g;

/** A custom format code that shows a date or time (`dd/mm/yyyy`, `[$-409]d-mmm-yy`, `h:mm`), not `0.00` / `#,##0 "m"`. */
export function isDateFormatCode(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '').replace(/_.|\*./g, '');
  return /[dmyhs]/i.test(bare) && !/^general$/i.test(bare.trim());
}

function columnOf(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code < 65 || code > 90) break;
    n = n * 26 + (code - 64);
  }
  return n - 1;
}

function rowOf(ref: string): number {
  const match = /\d+/.exec(ref);
  return match ? Number(match[0]) : 0;
}

/** Text of an `<si>` / `<is>`: every `<t>` run joined (rich text), phonetic guides dropped. */
function runsText(xml: string): string {
  let text = '';
  const body = xml.includes('<rPh') ? xml.replace(PHONETIC, '') : xml;
  TEXT_RUN.lastIndex = 0;
  for (let m = TEXT_RUN.exec(body); m; m = TEXT_RUN.exec(body)) text += decodeXml(m[1]);
  return text;
}

interface SheetInfo {
  name: string;
  hidden: boolean;
  entry: ZipEntry;
}

interface MergeRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

interface Workbook {
  zip: Buffer;
  sheets: SheetInfo[];
  strings: string[];
  dateStyles: boolean[];
  date1904: boolean;
}

/**
 * `.xlsx .xlsm .xltx .xltm` read straight from the package XML, streamed (06 §2.2; exceljs kept everything in
 * memory): every sheet (≤ DATASET_MAX_SHEETS), cached formula values (never evaluated, D10), merged ranges filled
 * with their master value, hidden sheets flagged, 1900 (Lotus bug) / 1904 date systems, VBA never touched.
 */
export class OoxmlWorkbookReader implements TabularReader {
  readonly name = 'ooxml-stream';
  readonly formats = [SourceFormat.XLSX] as const;
  private readonly counted = new WeakSet<RawTable>();

  async read(source: ByteSource, _format: SourceFormat, options: ReadOptions): Promise<ReadResult> {
    const zip = await source.buffer();
    let book: Workbook;
    try {
      book = await this.open(zip, options.limits.maxUnzippedBytes);
    } catch (err) {
      if (err instanceof DatasetRejectedError) throw err;
      throw new DatasetRejectedError(`File Excel hỏng hoặc không đọc được: ${(err as Error).message}`, true, 'Mở bằng Excel và lưu lại (.xlsx).');
    }
    const warnings: DatasetWarning[] = [];
    if (book.sheets.length > options.limits.maxSheets) {
      warnings.push({ code: WarningCode.SHEETS_SKIPPED, severity: WarningSeverity.WARNING, count: book.sheets.length - options.limits.maxSheets, message: `File có ${book.sheets.length} sheet — chỉ đọc ${options.limits.maxSheets} sheet đầu (DATASET_MAX_SHEETS)` });
    }
    const limit = options.limits.maxRows + TEXT_READER_ROW_SLACK;
    const tables: RawTable[] = [];
    for (const sheet of book.sheets.slice(0, options.limits.maxSheets)) {
      try {
        tables.push(await this.sheetTable(book, sheet, limit, options));
      } catch (err) {
        warnings.push({ code: WarningCode.SHEET_FAILED, severity: WarningSeverity.WARNING, table: sheet.name, message: `Không đọc được sheet "${sheet.name}": ${(err as Error).message}` });
      }
    }
    return { tables, warnings };
  }

  private async open(zip: Buffer, limit: number): Promise<Workbook> {
    const entries = zipEntries(zip);
    const workbookXml = await entryString(zip, entries.get('xl/workbook.xml'), limit);
    if (!workbookXml) throw new Error('thiếu xl/workbook.xml');
    const relsXml = await entryString(zip, entries.get('xl/_rels/workbook.xml.rels'), limit);
    const targets = new Map<string, string>();
    for (const rel of relsXml.match(/<Relationship\b[^>]*>/g) ?? []) {
      const id = attribute(rel, 'Id');
      const target = attribute(rel, 'Target');
      const type = attribute(rel, 'Type') ?? '';
      if (!id || !target || !/\/worksheet$/.test(type)) continue;
      targets.set(id, target.startsWith('/') ? target.slice(1) : path.posix.normalize(`xl/${target}`));
    }
    const sheets: SheetInfo[] = [];
    for (const tag of workbookXml.match(/<sheet\b[^>]*>/g) ?? []) {
      const id = attribute(tag, 'r:id') ?? attribute(tag, 'id');
      const target = id ? targets.get(id) : undefined;
      const entry = target ? entries.get(target) : undefined;
      if (!entry) continue;
      const state = attribute(tag, 'state');
      sheets.push({ name: attribute(tag, 'name') ?? `Sheet${sheets.length + 1}`, hidden: state === 'hidden' || state === 'veryHidden', entry });
    }
    const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/i.test(workbookXml);

    const strings: string[] = [];
    const shared = entries.get('xl/sharedStrings.xml');
    if (shared) for await (const si of xmlElements(entryText(zip, shared, limit), 'si')) strings.push(runsText(si));

    const stylesXml = await entryString(zip, entries.get('xl/styles.xml'), limit);
    const custom = new Map<number, string>();
    for (const tag of stylesXml.match(/<numFmt\b[^>]*>/g) ?? []) {
      const id = Number(attribute(tag, 'numFmtId'));
      const code = attribute(tag, 'formatCode');
      if (Number.isFinite(id) && code !== undefined) custom.set(id, code);
    }
    const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? '';
    const dateStyles = (xfs.match(/<xf\b[^>]*>/g) ?? []).map((xf) => {
      const id = Number(attribute(xf, 'numFmtId') ?? 0);
      const code = custom.get(id);
      return code !== undefined ? isDateFormatCode(code) : BUILTIN_DATE_FORMATS.has(id);
    });
    return { zip, sheets, strings, dateStyles, date1904 };
  }

  /** Pre-pass (merges, last row, widest row) then a re-readable row stream. */
  private async sheetTable(book: Workbook, sheet: SheetInfo, limit: number, options: ReadOptions): Promise<RawTable> {
    const maxUnzipped = options.limits.maxUnzippedBytes;
    const merges: MergeRange[] = [];
    let lastRow = 0;
    let width = 0;
    let rowNumber = 0;
    for await (const element of xmlElements(entryText(book.zip, sheet.entry, maxUnzipped), 'row')) {
      const tag = element.slice(0, element.indexOf('>') + 1);
      rowNumber = Number(attribute(tag, 'r') ?? rowNumber + 1);
      lastRow = rowNumber;
      CELL.lastIndex = 0;
      let column = -1;
      for (let m = CELL.exec(element); m; m = CELL.exec(element)) {
        const ref = attribute(` ${m[1]}`, 'r');
        column = ref ? columnOf(ref) : column + 1;
        if (column + 1 > width) width = column + 1;
      }
    }
    // Merge cells come after sheetData: one more scan of the tail tags only.
    for await (const tag of xmlElements(entryText(book.zip, sheet.entry, maxUnzipped), 'mergeCell')) {
      const ref = attribute(tag, 'ref');
      if (!ref || !ref.includes(':')) continue;
      const [a, b] = ref.split(':');
      merges.push({ r1: rowOf(a), c1: columnOf(a), r2: rowOf(b), c2: columnOf(b) });
    }
    width = Math.min(width, options.limits.maxColumns + 1);
    const table: RawTable = {
      name: sheet.name,
      rows: () => this.rows(book, sheet, table, width, Math.min(lastRow, limit), merges, maxUnzipped),
      ...(sheet.hidden ? { hidden: true } : {}),
      ...(lastRow > limit ? { truncatedAtRows: options.limits.maxRows } : {}),
    };
    return table;
  }

  private async *rows(book: Workbook, sheet: SheetInfo, table: RawTable, width: number, last: number, merges: MergeRange[], maxUnzipped: number): AsyncIterable<RawCell[]> {
    let formulas = 0;
    let formulaWithoutValue = 0;
    let merged = 0;
    let next = 1;
    /** Master values of the merge ranges, by range index. */
    const masters = new Map<number, RawCell>();
    const fill = (rowNumber: number, cells: RawCell[]) => {
      merges.forEach((m, i) => {
        if (rowNumber < m.r1 || rowNumber > m.r2) return;
        if (rowNumber === m.r1) masters.set(i, cells[m.c1] ?? null);
        const master = masters.get(i) ?? null;
        for (let c = m.c1; c <= m.c2 && c < width; c++) {
          if (rowNumber === m.r1 && c === m.c1) continue;
          cells[c] = master;
          merged++;
        }
      });
    };
    const blank = (rowNumber: number): RawCell[] => {
      const cells: RawCell[] = new Array(width).fill(null);
      fill(rowNumber, cells);
      return cells;
    };
    for await (const element of xmlElements(entryText(book.zip, sheet.entry, maxUnzipped), 'row')) {
      const tag = element.slice(0, element.indexOf('>') + 1);
      const rowNumber = Number(attribute(tag, 'r') ?? next);
      if (rowNumber > last) break;
      // Rows Excel did not write (blank) still count: the structure scanner needs the gaps.
      while (next < rowNumber) yield blank(next++);
      const cells: RawCell[] = new Array(width).fill(null);
      CELL.lastIndex = 0;
      let column = -1;
      for (let m = CELL.exec(element); m; m = CELL.exec(element)) {
        const attrs = ` ${m[1]}`;
        const ref = attribute(attrs, 'r');
        column = ref ? columnOf(ref) : column + 1;
        if (column >= width) continue;
        const body = m[2] ?? '';
        const type = attribute(attrs, 't');
        const hasFormula = body.includes('<f');
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if (hasFormula) {
          formulas++;
          if (raw === undefined) {
            formulaWithoutValue++;
            continue;
          }
        }
        cells[column] = this.value(book, type, raw, body, Number(attribute(attrs, 's') ?? 0));
      }
      fill(rowNumber, cells);
      next = rowNumber + 1;
      yield cells;
    }
    while (next <= last) yield blank(next++);
    // Counters of the first complete pass only.
    if (!this.counted.has(table)) {
      this.counted.add(table);
      if (formulas) table.formulaCells = formulas;
      if (formulaWithoutValue) table.formulaWithoutValue = formulaWithoutValue;
      if (merged) table.mergedCells = merged;
    }
  }

  private value(book: Workbook, type: string | undefined, raw: string | undefined, body: string, style: number): RawCell {
    switch (type) {
      case 's': return raw === undefined ? null : book.strings[Number(raw)] ?? null;
      case 'inlineStr': return runsText(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
      case 'str': return raw === undefined ? null : decodeXml(raw);
      case 'b': return raw === undefined ? null : raw.trim() === '1';
      case 'e': return null;
      case 'd': {
        if (raw === undefined) return null;
        const date = new Date(decodeXml(raw));
        return Number.isNaN(date.getTime()) ? decodeXml(raw) : date;
      }
      default: {
        if (raw === undefined || raw.trim() === '') return null;
        const n = Number(raw);
        if (!Number.isFinite(n)) return decodeXml(raw);
        if (book.dateStyles[style]) return excelSerialToDate(n, book.date1904) ?? n;
        return n;
      }
    }
  }
}
