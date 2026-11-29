import type { ColumnType, DateOrder, NumberStyle, SourceFormat, WarningCode, WarningSeverity } from '../enums/dataset.enums';

/** A cell as a reader produced it: typed when the format carries types (Excel, Parquet, JSON), else text. */
export type RawCell = string | number | boolean | Date | null;

/** A normalised value used for computation: numbers, booleans, ISO date/time strings or text. */
export type CellValue = string | number | boolean | null;

export interface DatasetWarning {
  code: WarningCode;
  severity: WarningSeverity;
  message: string;
  table?: string;
  column?: string;
  /** How many rows/cells/values it concerns, when countable. */
  count?: number;
  examples?: string[];
}

/** One rectangular table straight from a reader, before header detection. */
export interface RawTable {
  /** File stem, sheet name, JSON path or archive entry. */
  name: string;
  rows: RawCell[][];
  /** Formula cells read from their cached value. */
  formulaCells?: number;
  /** Formula cells without a cached value (read as null). */
  formulaWithoutValue?: number;
  /** Cells that were part of a merged range and got the range's value. */
  mergedCells?: number;
  hidden?: boolean;
  /** Rows the reader stopped at because of DATASET_MAX_ROWS. */
  truncatedAtRows?: number;
  /** Header row given by the format itself (JSON keys, Parquet/Arrow schema): no header detection. */
  header?: string[];
  warnings?: DatasetWarning[];
}

/** What the readers hand back: tables + anything the format told us. */
export interface ReadResult {
  tables: RawTable[];
  warnings: DatasetWarning[];
  /** Text formats: the encoding the bytes were decoded with. */
  encoding?: string;
  encodingConfidence?: number;
  /** Delimited text: the separator used. */
  delimiter?: string;
  /** Archive: format of the inner files (first one). */
  innerFormats?: SourceFormat[];
}

export interface ColumnMeta {
  /** Unique, cleaned name (header text, `_2` suffix for duplicates, `unnamed_<i>` for blanks). */
  name: string;
  /** Header text as it was in the file ('' when there was none). */
  originalHeader: string;
  type: ColumnType;
  /** Share of non-null values that matched `type` (0–1). */
  typeConfidence: number;
  numberStyle?: NumberStyle;
  dateOrder?: DateOrder;
  /** Currency unit (₫, $, VND…) of a currency column. */
  unit?: string;
  nullable: boolean;
  hasFormula?: boolean;
}

/** One stored row: the original text (`o`, what the user sees) and the normalised values (`v`, for computation). */
export interface DatasetRow {
  o: (string | null)[];
  v: CellValue[];
}

/** A table after structure detection and type inference: the Dataset IR (02 §2). */
export interface DatasetTable {
  name: string;
  columns: ColumnMeta[];
  rows: DatasetRow[];
  /** Rows dropped because they were blank. */
  emptyRows: number;
  truncated: boolean;
  /** Rows in the source when truncated (≥ rows.length). */
  sourceRowCount?: number;
  warnings: DatasetWarning[];
}

export interface StructuredTable {
  name: string;
  header: string[];
  /** True when the header came from the file (detected or given by the format). */
  hasHeader: boolean;
  rows: RawCell[][];
  emptyRows: number;
  warnings: DatasetWarning[];
}

export interface TypeInference {
  type: ColumnType;
  confidence: number;
  numberStyle?: NumberStyle;
  dateOrder?: DateOrder;
  unit?: string;
  warnings: DatasetWarning[];
}

/** `manifest.json`: everything about a dataset except its rows and statistics. */
export interface DatasetManifest {
  id: string;
  sourceName: string;
  sourceFormat: SourceFormat;
  /** Reader that produced the tables (e.g. `delimited-text`, `exceljs`, `sheetjs`). */
  reader: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  encoding?: string;
  encodingConfidence?: number;
  /** Encoding forced by the client or `dataset_reingest`. */
  encodingOverride?: string;
  delimiter?: string;
  tables: DatasetTableMeta[];
  warnings: DatasetWarning[];
  /** Conversation keys this dataset was attached in (chat conversation id or `canvas-<account>-<id>`). */
  conversations: string[];
  /** Histogram PNGs rendered for the Inspect report. */
  inspectCharts: string[];
}

export interface DatasetTableMeta {
  name: string;
  rowCount: number;
  columnCount: number;
  truncated: boolean;
  /** IR chunk count: `ir/<tableIndex>/<n>.jsonl.gz`. */
  chunks: number;
  columns: ColumnMeta[];
}

/** One entry of a conversation's dataset list (R2 `datasets/_conversations/<key>.json`). */
export interface ConversationDatasetEntry {
  datasetId: string;
  name: string;
  addedAt: string;
}

/** Why a file could not become a dataset. `tabular=false` = not table data at all (PDF, image…): callers keep the old behaviour. */
export interface IngestRejection {
  tabular: boolean;
  reason: string;
  hint?: string;
}

export interface IngestLimits {
  maxBytes: number;
  maxUnzippedBytes: number;
  maxSheets: number;
  maxRows: number;
  maxColumns: number;
  maxCellChars: number;
  /** Compression ratio above which an archive entry is treated as a zip bomb. */
  maxCompressionRatio: number;
  /** Nesting depth of archives inside archives. */
  maxArchiveDepth: number;
}
