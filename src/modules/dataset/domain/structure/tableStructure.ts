import { EXAMPLE_VALUES, HEADER_SCAN_ROWS, SUMMARY_ROW_PATTERN } from '../constants/dataset.constants';
import { WarningCode, WarningSeverity } from '../enums/dataset.enums';
import type { DatasetWarning, RawCell, RawTable, StructuredTable } from '../interfaces/dataset.interface';
import { dateParts, isEmptyCell, numberShape } from '../values/valueParsing';
import { displayText } from '../values/columnTyping';

const EXTRA_COLUMN = '_extra';
const MAX_TITLE_ROWS = 5;

function isBlankRow(row: RawCell[]): boolean {
  return row.every(isEmptyCell);
}

function filled(row: RawCell[]): RawCell[] {
  return row.filter((cell) => !isEmptyCell(cell));
}

/** Non-empty text that is not a number or a date: what header cells look like. */
function isLabel(cell: RawCell): boolean {
  if (typeof cell !== 'string') return false;
  const text = cell.trim();
  return text !== '' && !numberShape(text) && !dateParts(text);
}

/** Mostly filled with labels; `unique` also demands distinct labels (used to tell a new table from a gap). */
function isHeaderLike(row: RawCell[], width: number, unique = false): boolean {
  const cells = filled(row);
  if (cells.length === 0 || cells.length < Math.ceil(width * 0.5)) return false;
  if (!cells.every(isLabel)) return false;
  return !unique || new Set(cells.map((cell) => String(cell).trim().toLowerCase())).size === cells.length;
}

function isTitleOnly(rows: RawCell[][], width: number): boolean {
  return width > 1 && rows.length <= 5 && rows.every((row) => filled(row).length <= 1);
}

function labelsOf(row: RawCell[]): Set<string> {
  return new Set(filled(row).map((cell) => String(displayText(cell)).toLowerCase()));
}

/** A row with at least one number / date / boolean, or a native typed cell: data, not a header. */
function isDataLike(row: RawCell[]): boolean {
  return filled(row).some((cell) => !isLabel(cell));
}

/** Header row of a merged group label filled across its range (`Doanh thu`, `Doanh thu`, …). */
function hasRepeatedNeighbours(row: RawCell[]): boolean {
  for (let i = 1; i < row.length; i++) {
    if (!isEmptyCell(row[i]) && displayText(row[i]) === displayText(row[i - 1])) return true;
  }
  return false;
}

/** Unique, readable names: blanks → `unnamed_<i>`, duplicates → `<name>_2`. */
export function cleanHeaderNames(raw: string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((text, index) => {
    const base = text.replace(/\s+/g, ' ').trim() || `unnamed_${index + 1}`;
    const key = base.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? base : `${base}_${count}`;
  });
}

interface Block {
  rows: RawCell[][];
}

function splitBlocks(rows: RawCell[][]): { blocks: Block[]; emptyRows: number } {
  const blocks: Block[] = [];
  let current: RawCell[][] = [];
  let emptyRows = 0;
  for (const row of rows) {
    if (!isBlankRow(row)) {
      current.push(row);
      continue;
    }
    emptyRows++;
    if (current.length) blocks.push({ rows: current });
    current = [];
  }
  if (current.length) blocks.push({ rows: current });
  return { blocks, emptyRows };
}

/**
 * Blank-row separated blocks become separate tables only when the new block starts with its own header and both
 * have data under the header; otherwise the blank rows were just gaps in one table (02 §1.2).
 */
function groupTables(blocks: Block[], width: number): RawCell[][][] {
  const tables: RawCell[][][] = [];
  for (const block of blocks) {
    const previous = tables[tables.length - 1];
    if (!previous) {
      tables.push([...block.rows]);
      continue;
    }
    // Title / note lines above the table, separated by a blank row: they belong to the table below.
    if (isTitleOnly(previous, width)) {
      for (const row of block.rows) previous.push(row);
      continue;
    }
    const header = block.rows[0];
    const previousHeader = labelsOf(previous[0]);
    const freshLabels = [...labelsOf(header)].every((label) => !previousHeader.has(label));
    const startsTable = block.rows.length >= 2 && isHeaderLike(header, width, true)
      && (isDataLike(block.rows[1]) || (freshLabels && isHeaderLike(previous[0], width, true)));
    if (startsTable && previous.length >= 2) tables.push([...block.rows]);
    else for (const row of block.rows) previous.push(row);
  }
  return tables;
}

function warn(code: WarningCode, severity: WarningSeverity, message: string, table: string, extra: Partial<DatasetWarning> = {}): DatasetWarning {
  return { code, severity, message, table, ...extra };
}

interface HeaderChoice {
  header: string[];
  hasHeader: boolean;
  dataStart: number;
  titleRows: string[];
}

function chooseHeader(rows: RawCell[][], width: number): HeaderChoice {
  let start = 0;
  const titleRows: string[] = [];
  // Title / note rows above the table: one filled cell in a wider table.
  while (start < Math.min(rows.length - 1, MAX_TITLE_ROWS) && width > 1 && filled(rows[start]).length <= 1) {
    titleRows.push(filled(rows[start]).map((cell) => displayText(cell)).join(''));
    start++;
  }
  const scanEnd = Math.min(rows.length, start + HEADER_SCAN_ROWS);
  for (let r = start; r < scanEnd; r++) {
    if (!isHeaderLike(rows[r], width)) {
      if (isDataLike(rows[r])) break;
      continue;
    }
    const next = rows[r + 1];
    const afterNext = rows[r + 2];
    const allText = rows.slice(r + 1).every((row) => !isDataLike(row));
    if (!next) {
      // A header with no data under it (header-only file): still a table, with 0 rows.
      if (r === start) return { header: Array.from({ length: width }, (_, i) => displayText(rows[r][i] ?? null) ?? ''), hasHeader: true, dataStart: r + 1, titleRows };
      break;
    }
    // Two-row header: a merged group row filled across its range, then sub-labels, then data.
    if (hasRepeatedNeighbours(rows[r]) && isHeaderLike(next, width) && afterNext && isDataLike(afterNext)) {
      const top = rows[r];
      const bottom = next;
      const header = Array.from({ length: width }, (_, i) => {
        const a = displayText(top[i] ?? null) ?? '';
        const b = displayText(bottom[i] ?? null) ?? '';
        if (!a) return b;
        if (!b || a === b) return a;
        return `${a} / ${b}`;
      });
      return { header, hasHeader: true, dataStart: r + 2, titleRows };
    }
    if (isDataLike(next) || allText) {
      const header = Array.from({ length: width }, (_, i) => displayText(rows[r][i] ?? null) ?? '');
      return { header, hasHeader: true, dataStart: r + 1, titleRows };
    }
  }
  return { header: Array.from({ length: width }, (_, i) => `col_${i + 1}`), hasHeader: false, dataStart: start, titleRows };
}

function isSummaryRow(row: RawCell[]): boolean {
  const first = filled(row)[0];
  if (typeof first !== 'string' || !SUMMARY_ROW_PATTERN.test(first.trim())) return false;
  // A total row: the label, then only numbers.
  return filled(row).slice(1).every((cell) => typeof cell === 'number' || (typeof cell === 'string' && numberShape(cell) !== null));
}

/**
 * Raw reader output → one or more tables with a header (02 §1.2): title rows skipped, header detected (or
 * `col_1…`), blank-row separated tables split (`<sheet>#2`), trailing total rows set aside, ragged rows kept.
 */
export function structureTable(raw: RawTable, maxColumns: number): StructuredTable[] {
  const warnings: DatasetWarning[] = [...(raw.warnings ?? [])];
  let width = raw.header?.length ?? 0;
  for (const row of raw.rows) {
    for (let i = row.length - 1; i >= width; i--) {
      if (!isEmptyCell(row[i])) {
        width = i + 1;
        break;
      }
    }
  }
  if (width > maxColumns) {
    warnings.push(warn(WarningCode.TRUNCATED, WarningSeverity.WARNING, `Bảng "${raw.name}" có ${width} cột — chỉ đọc ${maxColumns} cột đầu (DATASET_MAX_COLUMNS)`, raw.name, { count: width - maxColumns }));
    width = maxColumns;
  }
  if (raw.header) {
    const rows = raw.rows.filter((row) => !isBlankRow(row));
    return [{
      name: raw.name, header: cleanHeaderNames(raw.header.slice(0, width)), hasHeader: true,
      rows: rows.map((row) => row.slice(0, width)), emptyRows: raw.rows.length - rows.length, warnings,
    }];
  }

  const { blocks, emptyRows } = splitBlocks(raw.rows);
  const groups = groupTables(blocks, Math.max(width, 1));
  const tables: StructuredTable[] = [];
  groups.forEach((rows, index) => {
    const name = groups.length > 1 ? `${raw.name}#${index + 1}` : raw.name;
    const tableWarnings: DatasetWarning[] = index === 0 ? [...warnings] : [];
    const choice = chooseHeader(rows, width);
    if (choice.titleRows.length) {
      tableWarnings.push(warn(WarningCode.TITLE_ROWS_SKIPPED, WarningSeverity.INFO, `Bỏ ${choice.titleRows.length} dòng tiêu đề/ghi chú phía trên bảng`, name, { count: choice.titleRows.length, examples: choice.titleRows.slice(0, EXAMPLE_VALUES) }));
    }
    if (!choice.hasHeader) tableWarnings.push(warn(WarningCode.NO_HEADER, WarningSeverity.INFO, 'Không tìm thấy dòng tiêu đề — đặt tên cột col_1, col_2…', name));
    let data = rows.slice(choice.dataStart);
    const summaries: string[] = [];
    while (data.length > 1 && isSummaryRow(data[data.length - 1])) {
      summaries.push(filled(data[data.length - 1]).map((cell) => displayText(cell)).join(' · '));
      data = data.slice(0, -1);
    }
    if (summaries.length) {
      tableWarnings.push(warn(WarningCode.SUMMARY_ROW, WarningSeverity.INFO, `Tách ${summaries.length} dòng tổng cộng ở cuối bảng (không tính vào thống kê)`, name, { count: summaries.length, examples: summaries }));
    }
    // Cells past the last header name are overflow of ragged rows, not columns of their own.
    let tableWidth = width;
    if (choice.hasHeader) {
      let last = choice.header.length - 1;
      while (last > 0 && !choice.header[last]) last--;
      tableWidth = last + 1;
    }
    let header = choice.header.slice(0, tableWidth);
    let ragged = 0;
    // A loop, not Math.max(...rows): spreading 500k rows overflows the call stack.
    let longest = tableWidth;
    for (const row of data) {
      let last = row.length - 1;
      while (last >= tableWidth && isEmptyCell(row[last])) last--;
      if (last + 1 > longest) longest = last + 1;
    }
    if (longest > tableWidth && tableWidth < maxColumns) {
      ragged = data.filter((row) => row.slice(tableWidth).some((cell) => !isEmptyCell(cell))).length;
      header = [...header, EXTRA_COLUMN];
      data = data.map((row) => {
        const extra = row.slice(tableWidth).filter((cell) => !isEmptyCell(cell)).map((cell) => displayText(cell)).join(' | ');
        return [...row.slice(0, tableWidth), extra || null];
      });
      tableWarnings.push(warn(WarningCode.RAGGED_ROWS, WarningSeverity.WARNING, `${ragged} dòng có nhiều ô hơn tiêu đề — phần thừa gom vào cột ${EXTRA_COLUMN}`, name, { count: ragged }));
    } else {
      // Copy only rows that are wider than the table (most are not): no second copy of a 500k-row sheet.
      data = data.map((row) => (row.length > tableWidth ? row.slice(0, tableWidth) : row));
    }
    tables.push({ name, header: cleanHeaderNames(header), hasHeader: choice.hasHeader, rows: data, emptyRows: index === 0 ? emptyRows : 0, warnings: tableWarnings });
  });
  if (tables.length === 0) {
    tables.push({ name: raw.name, header: [], hasHeader: false, rows: [], emptyRows, warnings });
  }
  return tables;
}
