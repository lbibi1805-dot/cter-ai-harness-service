import { EXAMPLE_VALUES, HEADER_SCAN_ROWS, SUMMARY_ROW_PATTERN } from '../constants/dataset.constants';
import { WarningCode, WarningSeverity } from '../enums/dataset.enums';
import type { DatasetWarning, RawCell } from '../interfaces/dataset.interface';
import type { StructurePlan, TablePlan } from '../interfaces/structure.interface';
import { dateParts, isEmptyCell, numberShape } from '../values/valueParsing';
import { displayText } from '../values/columnTyping';

const EXTRA_COLUMN = '_extra';
const MAX_TITLE_ROWS = 5;
/** Rows kept (with content) at the start of every block: enough for titles + header scan + 2 look-ahead rows. */
const HEAD_ROWS = MAX_TITLE_ROWS + HEADER_SCAN_ROWS + 2;
/** Blank-row separated blocks remembered; later blocks are treated as gaps of the last one. */
const MAX_BLOCKS = 200;
const MAX_SUMMARY_TEXTS = 100;

const BLANK = 1;
const LABELS = 2;
const UNIQUE = 4;
const DATA = 8;
const SUMMARY = 16;

/** Non-empty text that is not a number or a date: what header cells look like. */
function isLabel(cell: RawCell): boolean {
  if (typeof cell !== 'string') return false;
  const text = cell.trim();
  return text !== '' && !numberShape(text) && !dateParts(text);
}

function filled(row: readonly RawCell[]): RawCell[] {
  return row.filter((cell) => !isEmptyCell(cell));
}

function labelsOf(row: readonly RawCell[]): Set<string> {
  return new Set(filled(row).map((cell) => String(displayText(cell)).toLowerCase()));
}

/** Header row of a merged group label filled across its range (`Doanh thu`, `Doanh thu`, …). */
function hasRepeatedNeighbours(row: readonly RawCell[]): boolean {
  for (let i = 1; i < row.length; i++) {
    if (!isEmptyCell(row[i]) && displayText(row[i]) === displayText(row[i - 1])) return true;
  }
  return false;
}

function isSummaryRow(row: readonly RawCell[]): boolean {
  const cells = filled(row);
  const first = cells[0];
  if (typeof first !== 'string' || !SUMMARY_ROW_PATTERN.test(first.trim())) return false;
  // A total row: the label, then only numbers.
  return cells.slice(1).every((cell) => typeof cell === 'number' || (typeof cell === 'string' && numberShape(cell) !== null));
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

function warn(code: WarningCode, severity: WarningSeverity, message: string, table: string, extra: Partial<DatasetWarning> = {}): DatasetWarning {
  return { code, severity, message, table, ...extra };
}

interface HeadRow {
  abs: number;
  row: RawCell[];
}

interface Block {
  start: number;
  end: number;
  /** Non-blank rows in [start, end). */
  count: number;
  heads: HeadRow[];
}

/** Growable typed array (row features of 1M rows cost a few MB). */
class Grow<T extends Uint8Array | Uint16Array> {
  data: T;
  constructor(private readonly make: (n: number) => T) {
    this.data = make(1024);
  }
  set(i: number, v: number): void {
    if (i >= this.data.length) {
      const next = this.make(Math.max(this.data.length * 2, i + 1));
      next.set(this.data);
      this.data = next;
    }
    this.data[i] = v;
  }
}

/**
 * Streaming structure detection (02 §1.2, 06 §2.2 lượt A). Each row becomes a few bytes of features (blank, filled
 * cells, last filled column, all-labels, unique labels, data, total row); only the first rows of every blank-row
 * separated block are kept with their content. `plan()` then runs the same rules as the in-memory version: title
 * rows, header (1 or 2 rows), several tables per sheet, trailing total rows, ragged rows → `_extra`.
 */
export class StructureScanner {
  private readonly flags = new Grow((n) => new Uint8Array(n));
  private readonly filledCount = new Grow((n) => new Uint16Array(n));
  private readonly lastFilled = new Grow((n) => new Uint16Array(n));
  private readonly blocks: Block[] = [];
  private readonly summaryTexts = new Map<number, string>();
  private current: Block | null = null;
  private rows = 0;
  private blankRows = 0;
  private width = 0;

  push(row: readonly RawCell[]): void {
    const index = this.rows++;
    let count = 0;
    let last = 0;
    let labels = true;
    let data = false;
    let first: RawCell = null;
    for (let i = 0; i < row.length; i++) {
      const cell = row[i];
      if (isEmptyCell(cell)) continue;
      if (count++ === 0) first = cell;
      last = i + 1;
      // Once a non-label cell is seen the row is data: the other cells only need the emptiness test.
      if (data || isLabel(cell)) continue;
      labels = false;
      data = true;
    }
    if (count === 0) {
      this.flags.set(index, BLANK);
      this.filledCount.set(index, 0);
      this.lastFilled.set(index, 0);
      this.blankRows++;
      this.current = null;
      return;
    }
    let flag = 0;
    if (labels) {
      flag |= LABELS;
      const texts = filled(row).map((cell) => String(cell).trim().toLowerCase());
      if (new Set(texts).size === texts.length) flag |= UNIQUE;
    }
    if (data) flag |= DATA;
    if (typeof first === 'string' && SUMMARY_ROW_PATTERN.test(first.trim()) && isSummaryRow(row)) {
      flag |= SUMMARY;
      if (this.summaryTexts.size < MAX_SUMMARY_TEXTS) this.summaryTexts.set(index, filled(row).map((cell) => displayText(cell)).join(' · '));
    }
    this.flags.set(index, flag);
    this.filledCount.set(index, Math.min(count, 65_535));
    this.lastFilled.set(index, Math.min(last, 65_535));
    if (last > this.width) this.width = last;

    if (!this.current) {
      if (this.blocks.length < MAX_BLOCKS) {
        this.current = { start: index, end: index, count: 0, heads: [] };
        this.blocks.push(this.current);
      } else this.current = this.blocks[this.blocks.length - 1];
    }
    const block = this.current;
    if (block.heads.length < HEAD_ROWS && block === this.blocks[this.blocks.length - 1] && block.end === index) block.heads.push({ abs: index, row: [...row] });
    block.end = index + 1;
    block.count++;
  }

  get rowCount(): number {
    return this.rows;
  }

  private flag(i: number): number {
    return this.flags.data[i];
  }

  private headerLike(i: number, width: number, unique = false): boolean {
    const f = this.flag(i);
    const count = this.filledCount.data[i];
    if (f & BLANK || count === 0 || count < Math.ceil(width * 0.5) || !(f & LABELS)) return false;
    return !unique || (f & UNIQUE) !== 0;
  }

  private dataLike(i: number): boolean {
    return (this.flag(i) & DATA) !== 0;
  }

  /** Nth non-blank row of a block, or -1. */
  private nonBlankAt(block: Block, n: number): number {
    if (n < block.heads.length) return block.heads[n].abs;
    let seen = 0;
    for (let i = block.start; i < block.end; i++) {
      if (this.flag(i) & BLANK) continue;
      if (seen++ === n) return i;
    }
    return -1;
  }

  /** Tables as lists of blocks (groupTables of the in-memory version). */
  private groupBlocks(width: number): Block[][] {
    const tables: Block[][] = [];
    for (const block of this.blocks) {
      const previous = tables[tables.length - 1];
      if (!previous) {
        tables.push([block]);
        continue;
      }
      const previousRows = previous.reduce((s, b) => s + b.count, 0);
      const titleOnly = width > 1 && previousRows <= 5 && previous.every((b) => b.heads.every((h) => this.filledCount.data[h.abs] <= 1));
      // Title / note lines above the table, separated by a blank row: they belong to the table below.
      if (titleOnly) {
        previous.push(block);
        continue;
      }
      const first = block.heads[0].abs;
      const second = this.nonBlankAt(block, 1);
      const previousFirst = previous[0].heads[0];
      const previousLabels = labelsOf(previousFirst.row);
      const freshLabels = [...labelsOf(block.heads[0].row)].every((label) => !previousLabels.has(label));
      const startsTable = block.count >= 2 && this.headerLike(first, width, true)
        && (this.dataLike(second) || (freshLabels && this.headerLike(previousFirst.abs, width, true)));
      if (startsTable && previousRows >= 2) tables.push([block]);
      else previous.push(block);
    }
    return tables;
  }

  /** The plan of every table; `name` = sheet / file name; `header` = given by the format (JSON, Parquet…). */
  plan(name: string, maxColumns: number, header?: string[], baseWarnings: DatasetWarning[] = []): StructurePlan {
    const warnings: DatasetWarning[] = [...baseWarnings];
    let width = Math.max(this.width, header?.length ?? 0);
    if (width > maxColumns) {
      warnings.push(warn(WarningCode.TRUNCATED, WarningSeverity.WARNING, `Bảng "${name}" có ${width} cột — chỉ đọc ${maxColumns} cột đầu (DATASET_MAX_COLUMNS)`, name, { count: width - maxColumns }));
      width = maxColumns;
    }
    if (header) {
      const tableWidth = Math.min(header.length, width || header.length);
      return {
        rows: this.rows,
        tables: [{
          name, start: 0, end: this.rows, dataStart: 0, dataEnd: this.rows, header: cleanHeaderNames(header.slice(0, tableWidth)),
          hasHeader: true, tableWidth, extra: false, emptyRows: this.blankRows, warnings,
        }],
      };
    }
    const groups = this.groupBlocks(Math.max(width, 1));
    const tables: TablePlan[] = groups.map((blocks, index) => this.planTable(blocks, groups.length > 1 ? `${name}#${index + 1}` : name, width, maxColumns, index === 0 ? warnings : [], index === 0 ? this.blankRows : 0));
    if (tables.length === 0) {
      tables.push({ name, start: 0, end: 0, dataStart: 0, dataEnd: 0, header: [], hasHeader: false, tableWidth: 0, extra: false, emptyRows: this.blankRows, warnings });
    }
    return { rows: this.rows, tables };
  }

  private planTable(blocks: Block[], name: string, width: number, maxColumns: number, inherited: DatasetWarning[], emptyRows: number): TablePlan {
    const warnings: DatasetWarning[] = [...inherited];
    const start = blocks[0].start;
    const end = blocks[blocks.length - 1].end;
    const total = blocks.reduce((s, b) => s + b.count, 0);
    // Leading non-blank rows (with content) across the table's blocks.
    const leading: HeadRow[] = [];
    for (const block of blocks) {
      for (const head of block.heads) if (leading.length < HEAD_ROWS) leading.push(head);
      if (leading.length >= HEAD_ROWS || block.heads.length < block.count) break;
    }
    let lastData = -1;
    for (let i = end - 1; i >= start; i--) {
      const f = this.flag(i);
      if (!(f & BLANK) && f & DATA) {
        lastData = i;
        break;
      }
    }
    const absAt = (k: number) => (k < leading.length ? leading[k].abs : end);

    // Title rows, then the header (1 or 2 rows) — same rules as before, on features + leading rows.
    let s = 0;
    const titleRows: string[] = [];
    while (s < Math.min(total - 1, MAX_TITLE_ROWS) && width > 1 && this.filledCount.data[leading[s].abs] <= 1) {
      titleRows.push(filled(leading[s].row).map((cell) => displayText(cell)).join(''));
      s++;
    }
    let header: string[] = Array.from({ length: width }, (_, i) => `col_${i + 1}`);
    let hasHeader = false;
    let dataStartK = s;
    const scanEnd = Math.min(total, s + HEADER_SCAN_ROWS);
    for (let r = s; r < scanEnd; r++) {
      const abs = leading[r].abs;
      if (!this.headerLike(abs, width)) {
        if (this.dataLike(abs)) break;
        continue;
      }
      const hasNext = r + 1 < total;
      if (!hasNext) {
        // A header with no data under it (header-only file): still a table, with 0 rows.
        if (r === s) {
          header = Array.from({ length: width }, (_, i) => displayText(leading[r].row[i] ?? null) ?? '');
          hasHeader = true;
          dataStartK = r + 1;
        }
        break;
      }
      const next = leading[r + 1];
      const afterNext = r + 2 < total ? leading[r + 2] : undefined;
      const allText = lastData <= abs;
      // Two-row header: a merged group row filled across its range, then sub-labels, then data.
      if (hasRepeatedNeighbours(leading[r].row) && this.headerLike(next.abs, width) && afterNext && this.dataLike(afterNext.abs)) {
        const top = leading[r].row;
        const bottom = next.row;
        header = Array.from({ length: width }, (_, i) => {
          const a = displayText(top[i] ?? null) ?? '';
          const b = displayText(bottom[i] ?? null) ?? '';
          if (!a) return b;
          if (!b || a === b) return a;
          return `${a} / ${b}`;
        });
        hasHeader = true;
        dataStartK = r + 2;
        break;
      }
      if (this.dataLike(next.abs) || allText) {
        header = Array.from({ length: width }, (_, i) => displayText(leading[r].row[i] ?? null) ?? '');
        hasHeader = true;
        dataStartK = r + 1;
        break;
      }
    }
    if (titleRows.length) {
      warnings.push(warn(WarningCode.TITLE_ROWS_SKIPPED, WarningSeverity.INFO, `Bỏ ${titleRows.length} dòng tiêu đề/ghi chú phía trên bảng`, name, { count: titleRows.length, examples: titleRows.slice(0, EXAMPLE_VALUES) }));
    }
    if (!hasHeader) warnings.push(warn(WarningCode.NO_HEADER, WarningSeverity.INFO, 'Không tìm thấy dòng tiêu đề — đặt tên cột col_1, col_2…', name));
    const dataStart = absAt(dataStartK);

    // Trailing total rows (only while more than one data row is left).
    let dataRows = 0;
    for (let i = dataStart; i < end; i++) if (!(this.flag(i) & BLANK)) dataRows++;
    let dataEnd = end;
    const summaries: string[] = [];
    for (let i = end - 1; i >= dataStart && dataRows > 1; i--) {
      const f = this.flag(i);
      if (f & BLANK) continue;
      if (!(f & SUMMARY)) break;
      summaries.push(this.summaryTexts.get(i) ?? '');
      dataEnd = i;
      dataRows--;
    }
    if (summaries.length) {
      warnings.push(warn(WarningCode.SUMMARY_ROW, WarningSeverity.INFO, `Tách ${summaries.length} dòng tổng cộng ở cuối bảng (không tính vào thống kê)`, name, { count: summaries.length, examples: summaries }));
    }

    // Cells past the last header name are overflow of ragged rows, not columns of their own.
    let tableWidth = width;
    if (hasHeader) {
      let last = header.length - 1;
      while (last > 0 && !header[last]) last--;
      tableWidth = last + 1;
    }
    let names = header.slice(0, tableWidth);
    let longest = tableWidth;
    let ragged = 0;
    for (let i = dataStart; i < dataEnd; i++) {
      if (this.flag(i) & BLANK) continue;
      const last = this.lastFilled.data[i];
      if (last > longest) longest = last;
      if (last > tableWidth) ragged++;
    }
    const extra = longest > tableWidth && tableWidth < maxColumns;
    if (extra) {
      names = [...names, EXTRA_COLUMN];
      warnings.push(warn(WarningCode.RAGGED_ROWS, WarningSeverity.WARNING, `${ragged} dòng có nhiều ô hơn tiêu đề — phần thừa gom vào cột ${EXTRA_COLUMN}`, name, { count: ragged }));
    }
    return { name, start, end, dataStart, dataEnd, header: cleanHeaderNames(names), hasHeader, tableWidth, extra, emptyRows, warnings };
  }
}

/**
 * Routes source rows (by index) to their table during the later passes: null for blank / title / header / total
 * rows; data rows are cut to the table width, overflow joined into `_extra`.
 */
export class RowRouter {
  private cursor = 0;

  constructor(private readonly plan: StructurePlan) {}

  route(index: number, row: readonly RawCell[]): { table: number; cells: RawCell[] } | null {
    const tables = this.plan.tables;
    while (this.cursor < tables.length && index >= tables[this.cursor].end) this.cursor++;
    const t = tables[this.cursor];
    if (!t || index < t.dataStart || index >= t.dataEnd) return null;
    if (row.every(isEmptyCell)) return null;
    const cells = row.length > t.tableWidth ? row.slice(0, t.tableWidth) : [...row];
    if (t.extra) {
      while (cells.length < t.tableWidth) cells.push(null);
      const overflow = row.slice(t.tableWidth).filter((cell) => !isEmptyCell(cell)).map((cell) => displayText(cell)).join(' | ');
      cells.push(overflow || null);
    }
    return { table: this.cursor, cells };
  }
}
