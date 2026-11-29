import * as XLSX from 'xlsx';
import {
  DatasetRejectedError,
  SourceFormat,
  WarningCode,
  WarningSeverity,
  excelSerialToDate,
  type ByteSource,
  type DatasetWarning,
  type EncodingDetector,
  type RawCell,
  type RawTable,
  type ReadOptions,
  type ReadResult,
  type TabularReader,
} from '../../domain';
import { TEXT_READER_ROW_SLACK } from '../constants/readers.constants';
import { encodingWarnings } from './delimitedText.reader';
import { rowsOf } from './rowsOf.helper';

/** Formats decoded by us first (text with an encoding) and handed to SheetJS as a string. */
const TEXT_FORMATS: ReadonlySet<SourceFormat> = new Set([SourceFormat.HTML, SourceFormat.SPREADSHEET_XML]);

/**
 * SheetJS Community Edition (official CDN build, Apache-2.0) for `.xls` (BIFF5/8), `.xlsb`, `.ods/.fods`,
 * `.numbers`, SpreadsheetML 2003 and HTML tables (02 §6). Values only: formulas are read from their cached
 * value, never evaluated; dates come from the cell format + the workbook's 1900/1904 system.
 */
export class SheetJsWorkbookReader implements TabularReader {
  readonly name = 'sheetjs';
  readonly formats = [SourceFormat.XLS, SourceFormat.XLSB, SourceFormat.ODS, SourceFormat.NUMBERS, SourceFormat.SPREADSHEET_XML, SourceFormat.HTML] as const;

  constructor(private readonly encodings: EncodingDetector) {}

  async read(source: ByteSource, format: SourceFormat, options: ReadOptions): Promise<ReadResult> {
    const bytes = await source.buffer();
    // SheetJS builds the whole sheet in memory: its own row cap (06 §2.2, DATASET_MAX_ROWS_IN_MEMORY).
    const inMemoryCap = options.limits.maxRowsInMemory < options.limits.maxRows;
    const maxRows = Math.min(options.limits.maxRows, options.limits.maxRowsInMemory);
    const limit = maxRows + TEXT_READER_ROW_SLACK;
    const warnings: DatasetWarning[] = [];
    let workbook: XLSX.WorkBook;
    let encoding: string | undefined;
    let encodingConfidence: number | undefined;
    try {
      const common: XLSX.ParsingOptions = { cellFormula: true, cellNF: true, cellDates: false, cellHTML: false, sheetRows: limit + 1, dense: true };
      if (TEXT_FORMATS.has(format)) {
        const decoded = this.encodings.decode(bytes, options.encoding);
        encoding = decoded.encoding;
        encodingConfidence = decoded.confidence;
        warnings.push(...encodingWarnings(decoded, options.fileName));
        workbook = XLSX.read(decoded.text, { ...common, type: 'string' });
      } else {
        workbook = XLSX.read(bytes, { ...common, type: 'buffer' });
      }
    } catch (err) {
      const message = (err as Error).message;
      if (/password|encrypt/i.test(message)) throw new DatasetRejectedError('File có mật khẩu — không đọc được', true, 'Bỏ mật khẩu rồi gửi lại.');
      throw new DatasetRejectedError(`Không đọc được file ${format}: ${message}`, true, 'Mở và lưu lại dưới dạng .xlsx hoặc .csv.');
    }
    const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
    const names = workbook.SheetNames;
    if (names.length > options.limits.maxSheets) {
      warnings.push({ code: WarningCode.SHEETS_SKIPPED, severity: WarningSeverity.WARNING, count: names.length - options.limits.maxSheets, message: `File có ${names.length} sheet — chỉ đọc ${options.limits.maxSheets} sheet đầu (DATASET_MAX_SHEETS)` });
    }
    const tables: RawTable[] = [];
    names.slice(0, options.limits.maxSheets).forEach((name, index) => {
      try {
        const hidden = Boolean(workbook.Workbook?.Sheets?.[index]?.Hidden);
        const table = this.readSheet(name, workbook.Sheets[name], date1904, hidden, limit, maxRows, options);
        if (table.truncatedAtRows !== undefined && inMemoryCap) {
          warnings.push({ code: WarningCode.TRUNCATED, severity: WarningSeverity.WARNING, table: name, message: `Định dạng ${format} được đọc toàn bộ trong RAM — tối đa ${maxRows.toLocaleString('en-US')} dòng (DATASET_MAX_ROWS_IN_MEMORY); lưu thành .xlsx hoặc .csv để đọc tới ${options.limits.maxRows.toLocaleString('en-US')} dòng` });
        }
        tables.push(table);
      } catch (err) {
        warnings.push({ code: WarningCode.SHEET_FAILED, severity: WarningSeverity.WARNING, table: name, message: `Không đọc được sheet "${name}": ${(err as Error).message}` });
      }
    });
    return { tables, warnings, ...(encoding ? { encoding, encodingConfidence } : {}) };
  }

  private readSheet(name: string, sheet: XLSX.WorkSheet, date1904: boolean, hidden: boolean, limit: number, maxRows: number, options: ReadOptions): RawTable {
    const ref = sheet['!ref'];
    if (!ref) return { name, rows: rowsOf([]) };
    const range = XLSX.utils.decode_range(ref);
    const lastRow = Math.min(range.e.r, range.s.r + limit - 1);
    const lastCol = Math.min(range.e.c, range.s.c + options.limits.maxColumns);
    const dense = (sheet as unknown as { '!data'?: XLSX.CellObject[][] })['!data'];
    const at = (r: number, c: number): XLSX.CellObject | undefined => (dense ? dense[r]?.[c] : sheet[XLSX.utils.encode_cell({ r, c })]);
    let formulas = 0;
    let formulaWithoutValue = 0;
    const rows: RawCell[][] = [];
    for (let r = range.s.r; r <= lastRow; r++) {
      const row: RawCell[] = [];
      for (let c = range.s.c; c <= lastCol; c++) {
        const cell = at(r, c);
        if (!cell) {
          row.push(null);
          continue;
        }
        if (cell.f) {
          formulas++;
          if (cell.v === undefined) formulaWithoutValue++;
        }
        row.push(this.value(cell, date1904));
      }
      rows.push(row);
    }
    let merged = 0;
    for (const m of sheet['!merges'] ?? []) {
      const master = rows[m.s.r - range.s.r]?.[m.s.c - range.s.c] ?? null;
      for (let r = m.s.r; r <= m.e.r; r++) {
        for (let c = m.s.c; c <= m.e.c; c++) {
          if (r === m.s.r && c === m.s.c) continue;
          const row = rows[r - range.s.r];
          if (!row || c - range.s.c >= row.length) continue;
          row[c - range.s.c] = master;
          merged++;
        }
      }
    }
    return {
      name, rows: rowsOf(rows),
      ...(formulas ? { formulaCells: formulas } : {}),
      ...(formulaWithoutValue ? { formulaWithoutValue } : {}),
      ...(merged ? { mergedCells: merged } : {}),
      ...(hidden ? { hidden } : {}),
      ...(range.e.r - range.s.r + 1 > limit ? { truncatedAtRows: maxRows } : {}),
    };
  }

  private value(cell: XLSX.CellObject, date1904: boolean): RawCell {
    switch (cell.t) {
      case 'n': {
        const value = cell.v as number;
        if (cell.z && XLSX.SSF.is_date(cell.z as string)) return excelSerialToDate(value, date1904) ?? value;
        return value;
      }
      case 'b': return Boolean(cell.v);
      case 'd': return cell.v instanceof Date ? cell.v : new Date(String(cell.v));
      case 's': return cell.v === undefined ? null : String(cell.v);
      case 'e':
      case 'z':
      default: return null;
    }
  }
}
