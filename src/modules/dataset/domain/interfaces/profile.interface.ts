import type { ColumnType, DateOrder, NumberStyle, SourceFormat } from '../enums/dataset.enums';
import type { DatasetWarning } from './dataset.interface';

export interface ValueCount {
  value: string;
  count: number;
}

export interface HistogramBin {
  from: number;
  to: number;
  count: number;
}

export interface NumericStats {
  min: number;
  max: number;
  mean: number;
  median: number;
  std: number;
  p1: number;
  p5: number;
  p25: number;
  p75: number;
  p95: number;
  p99: number;
  zeros: number;
  negatives: number;
  skewness: number;
  /** IQR rule (1.5×IQR outside the quartiles). */
  outliers: number;
  outlierLow: number;
  outlierHigh: number;
  histogram: HistogramBin[];
}

export interface DateStats {
  min: string;
  max: string;
  /** `YYYY-MM` months between min and max with no row (at most 24 listed). */
  missingMonths: string[];
  missingMonthCount: number;
  byYear: ValueCount[];
  /** Month of year 1–12. */
  byMonth: ValueCount[];
  /** 1 = Monday … 7 = Sunday. */
  byWeekday: ValueCount[];
  futureCount: number;
}

export interface CategoricalStats {
  cardinality: number;
  /** Shannon entropy in bits. */
  entropy: number;
  /** Values seen in < 1 % of the rows. */
  rareCount: number;
  rareExamples: string[];
  /** Spellings that fold to the same text (`Hà Nội` / `Ha Noi` / `ha noi`). */
  variantGroups: string[][];
}

export interface TextStats {
  minLength: number;
  maxLength: number;
  meanLength: number;
}

export interface ColumnProfile {
  name: string;
  type: ColumnType;
  typeConfidence: number;
  numberStyle?: NumberStyle;
  dateOrder?: DateOrder;
  unit?: string;
  count: number;
  nullCount: number;
  nullRatio: number;
  distinct: number;
  /** True when `distinct`, top-k and quantiles come from the sample. */
  estimated: boolean;
  unique: boolean;
  topValues: ValueCount[];
  examples: string[];
  /** Values that did not parse as `type` (became null). */
  invalidCount: number;
  numeric?: NumericStats;
  date?: DateStats;
  categorical?: CategoricalStats;
  text?: TextStats;
}

export interface CorrelationPair {
  a: string;
  b: string;
  pearson?: number;
  spearman?: number;
  cramersV?: number;
}

export interface TableProfile {
  name: string;
  rowCount: number;
  columnCount: number;
  truncated: boolean;
  sourceRowCount?: number;
  duplicateRows: number;
  emptyRows: number;
  nullCellRatio: number;
  /** Single columns, then pairs, unique and never null. */
  keyCandidates: string[][];
  constantColumns: string[];
  /** Groups of columns with identical content. */
  duplicateColumns: string[][];
  correlations: CorrelationPair[];
  associations: CorrelationPair[];
  columns: ColumnProfile[];
  /** Rows used for the estimated statistics (= rowCount when exact). */
  sampleSize: number;
  warnings: DatasetWarning[];
}

/** `profile.json` (02 §3): every number of the Inspect report, computed by code. */
export interface DatasetProfile {
  datasetId: string;
  sourceName: string;
  sourceFormat: SourceFormat;
  reader: string;
  encoding?: string;
  encodingConfidence?: number;
  delimiter?: string;
  sizeBytes: number;
  tableCount: number;
  totalRows: number;
  totalColumns: number;
  tables: TableProfile[];
  warnings: DatasetWarning[];
  generatedAt: string;
}

export interface ProfileOptions {
  sampleRows: number;
  /** Fixed seed: the same file always gives the same sample. */
  seed: number;
  /** For future dates. */
  now: Date;
  highNullRatio: number;
  correlationThreshold: number;
}
