import type { AggregateFn, ChartKind, ColumnType, DateBucket, FilterOp, SampleMode, SortDirection } from '../enums/dataset.enums';
import type { CellValue } from './dataset.interface';

export interface FilterClause {
  col: string;
  op: FilterOp;
  value?: CellValue | CellValue[];
}

export interface GroupByClause {
  col: string;
  /** Dates: day/week/month/quarter/year; numbers: `bins:<n>`. */
  bucket?: DateBucket | string;
}

export interface MetricClause {
  fn: AggregateFn;
  /** Required for every function except `count`. */
  col?: string;
  as?: string;
}

export interface SortClause {
  by: string;
  dir?: SortDirection;
}

export interface JoinClause {
  table: string;
  /** `[[leftColumn, rightColumn]]`; joined columns are addressed as `<table>.<column>`. */
  on: [string, string][];
}

/** `dataset_aggregate` DSL (03 §1.1): filter → join → group → metrics → sort → limit. No SQL. */
export interface AggregateSpec {
  table: string;
  filter?: FilterClause[];
  join?: JoinClause;
  groupBy?: GroupByClause[];
  metrics?: MetricClause[];
  sort?: SortClause[];
  limit?: number;
}

export interface AggregateResult {
  columns: string[];
  rows: CellValue[][];
  /** Groups before `limit`. */
  groupCount: number;
  /** Rows that passed the filter. */
  matchedRows: number;
  truncated: boolean;
  /** Metrics computed on a seeded sample of their group (median / p90 past QUANTILE_SAMPLE_VALUES values). */
  approximate?: string[];
}

export interface QueryLimits {
  maxRows: number;
  maxGroups: number;
}

/** Called once per row; `false` stops the scan. The row array is reused: copy it to keep it. */
export type RowVisitor = (row: CellValue[], text: (column: number) => string | null) => boolean | void;

/** A table view the query runs on (06 §2.3): column names (joined ones are `<table>.<col>`) + a row scan over chunks. */
export interface QueryFrame {
  columns: string[];
  types: ColumnType[];
  rowCount: number;
  scan(visit: RowVisitor): Promise<void>;
}

export interface SampleSpec {
  table: string;
  n: number;
  mode: SampleMode;
  filter?: FilterClause[];
  /** `outliers` mode: the numeric column to look at. */
  column?: string;
}

export interface ChartSpec {
  kind: ChartKind;
  table: string;
  title?: string;
  /** histogram / box: the numeric column; scatter: x. */
  column?: string;
  /** scatter: y. */
  y?: string;
  /** box: one box per group. */
  groupBy?: string;
  /** bar / line: the aggregate whose first group key is x and metrics are the series. */
  aggregate?: AggregateSpec;
  filter?: FilterClause[];
}

export interface ChartPoint {
  x: string | number;
  y: number;
}

export interface ChartSeries {
  name: string;
  points: ChartPoint[];
}

export interface BoxStats {
  label: string;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  outliers: number[];
}

/** Everything a renderer needs; computed by the domain so the renderer only draws. */
export interface ChartData {
  kind: ChartKind;
  title: string;
  xLabel: string;
  yLabel: string;
  series: ChartSeries[];
  boxes?: BoxStats[];
  /** Histogram bin edges as categories. */
  categories?: string[];
}
