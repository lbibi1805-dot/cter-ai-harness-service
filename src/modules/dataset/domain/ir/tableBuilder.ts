import { WarningCode, WarningSeverity } from '../enums/dataset.enums';
import type { DatasetChunk } from '../interfaces/chunk.interface';
import type { ColumnMeta, DatasetTableInfo, DatasetWarning, RawCell, RawTable } from '../interfaces/dataset.interface';
import { RowRouter, StructureScanner } from '../structure/tableStructure';
import { ColumnTypeTally, displayText, isMissing, normalizeCell } from '../values/columnTyping';
import { ChunkBuilder } from './columnChunk';

export interface BuildTablesOptions {
  typeConfidence: number;
  maxCellChars: number;
  maxRows: number;
  maxColumns: number;
  chunkRows: number;
}

/** Receives every finished chunk of kept table `tableIndex` (index in the returned list, chunks in order); the builder keeps nothing after the call. */
export type ChunkSink = (tableIndex: number, chunk: DatasetChunk) => Promise<void> | void;

/**
 * Reader table → IR tables in three passes over the source rows (06 §2.2), never holding the sheet:
 * A) structure scanner (titles, header, several tables, totals, ragged rows) → plan;
 * B) one type tally per column (first DATASET_MAX_ROWS data rows) → column types;
 * C) normalise every cell into column chunks of `chunkRows` rows, handed to `sink` one by one.
 * Tables with neither header nor rows are skipped. Returned infos are in the order chunks were sent.
 */
export async function buildTables(raw: RawTable, options: BuildTablesOptions, sink: ChunkSink): Promise<DatasetTableInfo[]> {
  const scanner = new StructureScanner();
  for await (const row of raw.rows()) scanner.push(row);
  const plan = scanner.plan(raw.name, options.maxColumns, raw.header, raw.warnings ?? []);

  // Pass B: types.
  const tallies = plan.tables.map((t) => t.header.map((name) => new ColumnTypeTally(name)));
  const dataRows = plan.tables.map(() => 0);
  let router = new RowRouter(plan);
  let index = 0;
  for await (const row of raw.rows()) {
    const routed = router.route(index++, row);
    if (!routed) continue;
    if (dataRows[routed.table]++ >= options.maxRows) continue;
    const tally = tallies[routed.table];
    for (let c = 0; c < tally.length; c++) tally[c].push(routed.cells[c] ?? null);
  }

  const kept = plan.tables.map((t, i) => t.header.length > 0 || dataRows[i] > 0);
  // Sink indexes count kept tables only (0, 1, … in plan order).
  const keptIndex: number[] = [];
  let next = 0;
  for (const k of kept) keptIndex.push(k ? next++ : -1);
  const infos: (DatasetTableInfo & { cut: number })[] = plan.tables.map((t, ti) => {
    const warnings: DatasetWarning[] = [...t.warnings];
    const rowCount = Math.min(dataRows[ti], options.maxRows);
    const readerTruncated = raw.truncatedAtRows !== undefined;
    const truncated = readerTruncated || dataRows[ti] > options.maxRows;
    const sourceRowCount = dataRows[ti] > options.maxRows ? dataRows[ti] : raw.truncatedAtRows;
    if (truncated) {
      warnings.push({
        code: WarningCode.TRUNCATED, severity: WarningSeverity.HIGH, table: t.name,
        message: `Bảng "${t.name}" bị cắt ở ${rowCount.toLocaleString('en-US')} dòng (DATASET_MAX_ROWS)${sourceRowCount ? ` / ${sourceRowCount.toLocaleString('en-US')}+ dòng gốc` : ''} — số liệu chỉ tính trên phần đã đọc`,
        count: rowCount,
      });
    }
    const columns: ColumnMeta[] = t.header.map((name, c) => {
      const inference = tallies[ti][c].result(options.typeConfidence);
      for (const w of inference.warnings) warnings.push({ ...w, table: t.name });
      return {
        name,
        originalHeader: t.hasHeader ? name : '',
        type: inference.type,
        typeConfidence: Number(inference.confidence.toFixed(4)),
        ...(inference.numberStyle ? { numberStyle: inference.numberStyle } : {}),
        ...(inference.dateOrder ? { dateOrder: inference.dateOrder } : {}),
        ...(inference.unit ? { unit: inference.unit } : {}),
        nullable: tallies[ti][c].hasMissing,
        ...(raw.formulaCells ? { hasFormula: true } : {}),
      };
    });
    return {
      name: t.name, columns, rowCount, emptyRows: t.emptyRows, truncated,
      ...(sourceRowCount !== undefined ? { sourceRowCount } : {}), warnings, cut: 0,
    };
  });
  tallies.length = 0;

  // Pass C: normalise into column chunks.
  const builders = infos.map((info) => new ChunkBuilder(info.columns, 0, Math.max(1, Math.min(options.chunkRows, info.rowCount))));
  const sent = infos.map(() => 0);
  const written = infos.map(() => 0);
  const originals: (string | null)[] = [];
  const values: ReturnType<typeof normalizeCell>['value'][] = [];
  router = new RowRouter(plan);
  index = 0;
  for await (const row of raw.rows()) {
    const routed = router.route(index++, row);
    if (!routed || !kept[routed.table]) continue;
    const ti = routed.table;
    if (written[ti] >= infos[ti].rowCount) continue;
    const info = infos[ti];
    originals.length = 0;
    values.length = 0;
    for (let c = 0; c < info.columns.length; c++) {
      const cell: RawCell = routed.cells[c] ?? null;
      if (typeof cell === 'string' && cell.trim().length > options.maxCellChars) info.cut++;
      originals.push(isMissing(cell) ? null : displayText(cell, options.maxCellChars));
      values.push(normalizeCell(typeof cell === 'string' && cell.length > options.maxCellChars ? cell.slice(0, options.maxCellChars) : cell, info.columns[c]).value);
    }
    builders[ti].push(originals, values);
    written[ti]++;
    if (builders[ti].full) {
      await sink(keptIndex[ti], builders[ti].build());
      sent[ti]++;
      builders[ti] = new ChunkBuilder(info.columns, written[ti], Math.max(1, Math.min(options.chunkRows, info.rowCount - written[ti])));
    }
  }
  // Last partial chunk; a table with 0 rows still gets one empty chunk.
  for (let ti = 0; ti < infos.length; ti++) {
    if (!kept[ti]) continue;
    if (builders[ti].length > 0 || sent[ti] === 0) await sink(keptIndex[ti], builders[ti].build());
  }

  const result: DatasetTableInfo[] = [];
  infos.forEach((info, ti) => {
    if (!kept[ti]) return;
    const { cut, ...rest } = info;
    if (cut) rest.warnings.push({ code: WarningCode.CELLS_TRUNCATED, severity: WarningSeverity.INFO, table: info.name, count: cut, message: `${cut} ô dài hơn ${options.maxCellChars} ký tự bị cắt (DATASET_MAX_CELL_CHARS)` });
    if (raw.formulaWithoutValue) {
      rest.warnings.push({ code: WarningCode.FORMULA_WITHOUT_VALUE, severity: WarningSeverity.WARNING, table: info.name, count: raw.formulaWithoutValue, message: `${raw.formulaWithoutValue} ô công thức không có giá trị đã tính (file chưa được lưu lại bằng Excel) — đọc là trống; công thức không bao giờ được chạy` });
    }
    if (raw.mergedCells) {
      rest.warnings.push({ code: WarningCode.MERGED_CELLS, severity: WarningSeverity.INFO, table: info.name, count: raw.mergedCells, message: `${raw.mergedCells} ô thuộc vùng gộp (merged) được điền giá trị của vùng` });
    }
    if (raw.hidden) rest.warnings.push({ code: WarningCode.HIDDEN_SHEET, severity: WarningSeverity.INFO, table: info.name, message: `Sheet "${raw.name}" đang bị ẩn trong file` });
    result.push(rest);
  });
  return result;
}
