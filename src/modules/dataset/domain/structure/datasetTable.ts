import { WarningCode, WarningSeverity } from '../enums/dataset.enums';
import type { ColumnMeta, DatasetRow, DatasetTable, DatasetWarning, RawCell, RawTable, StructuredTable } from '../interfaces/dataset.interface';
import { displayText, inferColumnType, isMissing, normalizeCell } from '../values/columnTyping';

export interface BuildTableOptions {
  typeConfidence: number;
  maxCellChars: number;
  maxRows: number;
}

/**
 * Structured table → Dataset IR (02 §2): one type per column, original text (`o`) kept next to the normalised
 * value (`v`), long cells cut at DATASET_MAX_CELL_CHARS, rows beyond DATASET_MAX_ROWS dropped with `truncated`.
 */
export function buildDatasetTable(structured: StructuredTable, source: RawTable, options: BuildTableOptions): DatasetTable {
  const warnings: DatasetWarning[] = [...structured.warnings];
  let rows = structured.rows;
  const readerTruncated = source.truncatedAtRows !== undefined;
  let truncated = readerTruncated;
  let sourceRowCount = source.truncatedAtRows;
  if (rows.length > options.maxRows) {
    sourceRowCount = rows.length;
    rows = rows.slice(0, options.maxRows);
    truncated = true;
  }
  if (truncated) {
    warnings.push({
      code: WarningCode.TRUNCATED, severity: WarningSeverity.HIGH, table: structured.name,
      message: `Bảng "${structured.name}" bị cắt ở ${rows.length.toLocaleString('en-US')} dòng (DATASET_MAX_ROWS)${sourceRowCount ? ` / ${sourceRowCount.toLocaleString('en-US')}+ dòng gốc` : ''} — số liệu chỉ tính trên phần đã đọc`,
      count: rows.length,
    });
  }

  const columns: ColumnMeta[] = structured.header.map((name, index) => {
    const cells = rows.map((row) => row[index] ?? null);
    const inference = inferColumnType(name, cells, options.typeConfidence);
    for (const w of inference.warnings) warnings.push({ ...w, table: structured.name });
    return {
      name,
      originalHeader: structured.hasHeader ? name : '',
      type: inference.type,
      typeConfidence: Number(inference.confidence.toFixed(4)),
      ...(inference.numberStyle ? { numberStyle: inference.numberStyle } : {}),
      ...(inference.dateOrder ? { dateOrder: inference.dateOrder } : {}),
      ...(inference.unit ? { unit: inference.unit } : {}),
      nullable: cells.some(isMissing),
      ...(source.formulaCells ? { hasFormula: true } : {}),
    };
  });

  let cutCells = 0;
  // Each reader row is dropped as soon as it is converted, so the raw rows and the IR are not both in memory (05 T7).
  const pending = rows as (RawCell[] | null)[];
  const datasetRows: DatasetRow[] = new Array(pending.length);
  for (let r = 0; r < pending.length; r++) {
    const row = pending[r]!;
    pending[r] = null;
    const o: (string | null)[] = [];
    const v: DatasetRow['v'] = [];
    columns.forEach((column, index) => {
      const cell = row[index] ?? null;
      const text = displayText(cell);
      if (text !== null && text.length > options.maxCellChars) cutCells++;
      const original = isMissing(cell) ? null : displayText(cell, options.maxCellChars);
      const normalized = normalizeCell(typeof cell === 'string' && cell.length > options.maxCellChars ? cell.slice(0, options.maxCellChars) : cell, column);
      // A number whose text is exactly String(v) ("123") keeps no copy of the text: read it back with originalText().
      o.push(typeof normalized.value === 'number' && original === String(normalized.value) ? null : original);
      v.push(normalized.value);
    });
    datasetRows[r] = { o, v };
  }
  if (cutCells) {
    warnings.push({ code: WarningCode.CELLS_TRUNCATED, severity: WarningSeverity.INFO, table: structured.name, count: cutCells, message: `${cutCells} ô dài hơn ${options.maxCellChars} ký tự bị cắt (DATASET_MAX_CELL_CHARS)` });
  }
  if (source.formulaWithoutValue) {
    warnings.push({ code: WarningCode.FORMULA_WITHOUT_VALUE, severity: WarningSeverity.WARNING, table: structured.name, count: source.formulaWithoutValue, message: `${source.formulaWithoutValue} ô công thức không có giá trị đã tính (file chưa được lưu lại bằng Excel) — đọc là trống; công thức không bao giờ được chạy` });
  }
  if (source.mergedCells) {
    warnings.push({ code: WarningCode.MERGED_CELLS, severity: WarningSeverity.INFO, table: structured.name, count: source.mergedCells, message: `${source.mergedCells} ô thuộc vùng gộp (merged) được điền giá trị của vùng` });
  }
  if (source.hidden) {
    warnings.push({ code: WarningCode.HIDDEN_SHEET, severity: WarningSeverity.INFO, table: structured.name, message: `Sheet "${source.name}" đang bị ẩn trong file` });
  }
  return {
    name: structured.name, columns, rows: datasetRows, emptyRows: structured.emptyRows, truncated,
    ...(sourceRowCount !== undefined ? { sourceRowCount } : {}), warnings,
  };
}

/**
 * The text the user sees for a cell. `o` is null both for a missing cell (v null too) and for a number whose text is
 * String(v) — stored once to keep a 500k-row table small (512 MB Render box).
 */
export function originalText(row: DatasetRow, index: number): string | null {
  const original = row.o[index];
  if (original !== null && original !== undefined) return original;
  const value = row.v[index];
  return value === null || value === undefined ? null : String(value);
}

/** Column index by name (exact, then case-insensitive); -1 when absent. */
export function columnIndex(table: DatasetTable, name: string): number {
  const exact = table.columns.findIndex((column) => column.name === name);
  if (exact >= 0) return exact;
  const lower = name.toLowerCase();
  return table.columns.findIndex((column) => column.name.toLowerCase() === lower);
}
