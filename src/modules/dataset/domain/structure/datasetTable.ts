import type { ColumnMeta, DatasetRow } from '../interfaces/dataset.interface';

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
export function columnIndex(table: { columns: readonly ColumnMeta[] }, name: string): number {
  const exact = table.columns.findIndex((column) => column.name === name);
  if (exact >= 0) return exact;
  const lower = name.toLowerCase();
  return table.columns.findIndex((column) => column.name.toLowerCase() === lower);
}
