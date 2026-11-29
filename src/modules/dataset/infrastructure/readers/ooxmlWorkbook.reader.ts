import ExcelJS from 'exceljs';
import { unzipSync } from 'fflate';
import {
  DatasetRejectedError,
  SourceFormat,
  WarningCode,
  WarningSeverity,
  type DatasetWarning,
  type RawCell,
  type RawTable,
  type ReadOptions,
  type ReadResult,
  type TabularReader,
  MS_PER_DAY,
} from '../../domain';
import { TEXT_READER_ROW_SLACK } from '../constants/readers.constants';

/** 1900-03-01: first day after Lotus' fake 1900-02-29. */
const LOTUS_BUG_CUTOFF_MS = Date.UTC(1900, 2, 1);
/** 1904-01-01 − 1899-12-31 in days (the offset between the two Excel date systems). */
const DAYS_1900_TO_1904 = 1462;

type ExcelValue = ExcelJS.CellValue;

/** Formula cells: the cached result only — formulas are never evaluated (D10). */
/**
 * exceljs turns serials into dates from 1899-12-30 for every serial, so the 1900 system's days before Lotus' fake
 * 1900-02-29 (serial < 60) come out one day early: shift them back (1904 workbooks have no such bug).
 */
function fixLotusBug(date: Date, system: DateSystem): Date {
  if (system.shift1904) return new Date(date.getTime() + DAYS_1900_TO_1904 * MS_PER_DAY);
  return !system.date1904 && date.getTime() < LOTUS_BUG_CUTOFF_MS ? new Date(date.getTime() + MS_PER_DAY) : date;
}

interface DateSystem {
  date1904: boolean;
  /** The file is 1904 but exceljs converted with the 1900 epoch (it only understands `date1904="1"`). */
  shift1904: boolean;
}

/** `<workbookPr date1904="1|true">` read from the package itself. */
function dateSystemOf(bytes: Buffer, exceljsSaw1904: boolean): DateSystem {
  try {
    const xml = unzipSync(bytes, { filter: (file) => file.name === 'xl/workbook.xml' })['xl/workbook.xml'];
    const date1904 = xml ? /<workbookPr\b[^>]*\bdate1904="(1|true)"/i.test(Buffer.from(xml).toString('utf-8')) : exceljsSaw1904;
    return { date1904, shift1904: date1904 && !exceljsSaw1904 };
  } catch {
    return { date1904: exceljsSaw1904, shift1904: false };
  }
}

function cellValue(value: ExcelValue, counters: { formulas: number; formulaWithoutValue: number }, date1904: DateSystem): RawCell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return fixLotusBug(value, date1904);
  if (typeof value === 'object') {
    if ('formula' in value || 'sharedFormula' in value) {
      counters.formulas++;
      const result = (value as ExcelJS.CellFormulaValue).result;
      if (result === undefined || result === null) {
        counters.formulaWithoutValue++;
        return null;
      }
      // `{ error: '#DIV/0!' }`: an Excel error is no value.
      if (typeof result === 'object' && !(result instanceof Date)) return null;
      return result instanceof Date ? fixLotusBug(result, date1904) : (result as RawCell);
    }
    if ('richText' in value) return (value as ExcelJS.CellRichTextValue).richText.map((part) => part.text).join('');
    if ('hyperlink' in value) return String((value as ExcelJS.CellHyperlinkValue).text ?? '');
    if ('error' in value) return null;
  }
  return String(value);
}

/**
 * `.xlsx .xlsm .xltx .xltm` with exceljs (02 §6): every sheet (≤ DATASET_MAX_SHEETS), cached formula values,
 * merged ranges filled with their master value, hidden sheets flagged, VBA (`vbaProject.bin`) never touched.
 */
export class OoxmlWorkbookReader implements TabularReader {
  readonly name = 'exceljs';
  readonly formats = [SourceFormat.XLSX] as const;

  async read(bytes: Buffer, _format: SourceFormat, options: ReadOptions): Promise<ReadResult> {
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer, { ignoreNodes: ['dataValidations', 'conditionalFormatting', 'drawing', 'picture'] } as never);
    } catch (err) {
      throw new DatasetRejectedError(`File Excel hỏng hoặc không đọc được: ${(err as Error).message}`, true, 'Mở bằng Excel và lưu lại (.xlsx).');
    }
    const system = dateSystemOf(bytes, Boolean((workbook.properties as { date1904?: boolean }).date1904));
    const warnings: DatasetWarning[] = [];
    const sheets = workbook.worksheets;
    if (sheets.length > options.limits.maxSheets) {
      warnings.push({ code: WarningCode.SHEETS_SKIPPED, severity: WarningSeverity.WARNING, count: sheets.length - options.limits.maxSheets, message: `File có ${sheets.length} sheet — chỉ đọc ${options.limits.maxSheets} sheet đầu (DATASET_MAX_SHEETS)` });
    }
    const limit = options.limits.maxRows + TEXT_READER_ROW_SLACK;
    const tables: RawTable[] = [];
    for (const sheet of sheets.slice(0, options.limits.maxSheets)) {
      try {
        tables.push(this.readSheet(sheet, limit, options, system));
      } catch (err) {
        warnings.push({ code: WarningCode.SHEET_FAILED, severity: WarningSeverity.WARNING, table: sheet.name, message: `Không đọc được sheet "${sheet.name}": ${(err as Error).message}` });
      }
    }
    return { tables, warnings };
  }

  private readSheet(sheet: ExcelJS.Worksheet, limit: number, options: ReadOptions, date1904: DateSystem): RawTable {
    const counters = { formulas: 0, formulaWithoutValue: 0 };
    let merged = 0;
    const width = Math.min(sheet.columnCount, options.limits.maxColumns + 1);
    const rows: RawCell[][] = [];
    const lastRow = sheet.rowCount;
    for (let r = 1; r <= Math.min(lastRow, limit); r++) {
      const row = sheet.getRow(r);
      const cells: RawCell[] = [];
      for (let c = 1; c <= width; c++) {
        const cell = row.getCell(c);
        if (cell.isMerged && cell.master && cell.master.address !== cell.address) merged++;
        const source = cell.isMerged && cell.master ? cell.master : cell;
        cells.push(cellValue(source.value, counters, date1904));
      }
      rows.push(cells);
    }
    return {
      name: sheet.name,
      rows,
      ...(counters.formulas ? { formulaCells: counters.formulas } : {}),
      ...(counters.formulaWithoutValue ? { formulaWithoutValue: counters.formulaWithoutValue } : {}),
      ...(merged ? { mergedCells: merged } : {}),
      ...(sheet.state && sheet.state !== 'visible' ? { hidden: true } : {}),
      ...(lastRow > limit ? { truncatedAtRows: options.limits.maxRows } : {}),
    };
  }
}
