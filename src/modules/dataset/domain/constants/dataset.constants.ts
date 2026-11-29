import type { IngestLimits } from '../interfaces/dataset.interface';

/**
 * Defaults of the DATASET_* variables (05 §3). Rows and concurrency were lowered after measuring (Q4 "chỉnh sau khi đo",
 * 29/11): the in-memory IR of a 350k × 10 CSV is ~250 MB heap, too much next to the harness on a 512 MB Render box.
 */
export const DEFAULT_DATASET_LIMITS: IngestLimits = {
  maxBytes: 25 * 1024 * 1024,
  maxUnzippedBytes: 200 * 1024 * 1024,
  maxSheets: 20,
  maxRows: 1_000_000,
  maxColumns: 500,
  maxCellChars: 2_000,
  maxCompressionRatio: 100,
  maxArchiveDepth: 2,
  maxRowsInMemory: 200_000,
};

export const DEFAULT_DATASET_CHUNK_ROWS = 50_000;
/** Decoded IR chunks kept by the query service (06 §2.3), in MB. */
export const DEFAULT_DATASET_CACHE_MB = 64;
/** Exact distinct values tracked per column while inferring types; past it a HyperLogLog estimates (06 §2.2). */
export const TYPE_EXACT_DISTINCT = 2_048;
/** Distinct values counted per column in the profile sample; past it new values only feed the HyperLogLog. */
export const PROFILE_MAX_COUNTED_VALUES = 50_000;
/** Values kept per group for median / p90 / box plots; past it a seeded reservoir (result marked approximate). */
export const QUANTILE_SAMPLE_VALUES = 100_000;
/** Columns checked for exact uniqueness in one pass over the chunks. */
export const UNIQUE_CHECK_COLUMNS_PER_PASS = 2;
export const DEFAULT_DATASET_PROFILE_SAMPLE_ROWS = 100_000;
export const DEFAULT_DATASET_TYPE_CONFIDENCE = 0.95;
export const DEFAULT_DATASET_QUERY_MAX_ROWS = 200;
export const DEFAULT_DATASET_QUERY_MAX_GROUPS = 10_000;
export const DEFAULT_DATASET_MAX_CHARTS_PER_ANSWER = 4;
export const DEFAULT_DATASET_MAX_PER_REQUEST = 5;
export const DEFAULT_DATASET_TTL_DAYS = 30;
export const DEFAULT_DATASET_MAX_CONCURRENT_INGEST = 1;
export const DEFAULT_DATASET_INSPECT_CHARTS = 3;
export const DEFAULT_DATASET_AGENT_MAX_TOOL_CALLS = 10;

/** Sample seed: same file → same sample → same estimated numbers. */
export const PROFILE_SEED = 0x29112026;
/** `high_null` above this share of nulls. */
export const HIGH_NULL_RATIO = 0.3;
/** Correlations listed from |r| ≥ this. */
export const CORRELATION_THRESHOLD = 0.5;
export const HIGH_CORRELATION_WARNING = 0.9;
export const SKEW_WARNING = 1;
export const TOP_K = 10;
export const EXAMPLE_VALUES = 5;
export const RARE_VALUE_RATIO = 0.01;
/** Text columns up to this many distinct values (and ≤ half the rows) are categorical. */
export const CATEGORICAL_MAX_DISTINCT = 50;
export const CATEGORICAL_MAX_DISTINCT_RATIO = 0.5;
/** Identifiers: at least this share of distinct values. */
export const IDENTIFIER_MIN_UNIQUE_RATIO = 0.95;
/** Cramér's V only between categoricals up to this cardinality. */
export const ASSOCIATION_MAX_CARDINALITY = 50;
export const MAX_CORRELATION_COLUMNS = 20;
export const MAX_ASSOCIATION_COLUMNS = 10;
export const MAX_LISTED_PAIRS = 20;
export const MAX_HISTOGRAM_BINS = 40;
export const MAX_MISSING_MONTHS_LISTED = 24;
/** Key pairs are tried among the first N columns when no single column is a key. */
export const KEY_PAIR_COLUMNS = 10;
/** Rows looked at to choose the header. */
export const HEADER_SCAN_ROWS = 6;

/** Cell texts that mean "no value" (compared trimmed, case-insensitive). */
export const NULL_TOKENS: ReadonlySet<string> = new Set([
  '', 'na', 'n/a', 'n.a.', 'nan', 'null', 'none', 'nil', '-', '--', '—', '?', '#n/a', '#na', '#value!', '#ref!', '#div/0!', '#null!', '#num!', '#name?', 'không có', 'trống',
]);

export const TRUE_TOKENS: ReadonlySet<string> = new Set(['true', 'yes', 'y', 'có', 'co', 'đúng', 'dung', 'x', '✓', '✔', 't']);
export const FALSE_TOKENS: ReadonlySet<string> = new Set(['false', 'no', 'n', 'không', 'khong', 'sai', 'f']);

/** First text of a total row (`summary_row`). */
export const SUMMARY_ROW_PATTERN = /^(tổng\s*cộng|tổng|cộng|total|grand\s+total|sum|subtotal)\b/iu;

/** Currency marks stripped before parsing a number; the first found becomes the column unit. */
export const CURRENCY_PATTERN = /(₫|đ|vnđ|vnd|usd|us\$|\$|€|eur|£|gbp|¥|jpy|cny|₩|krw|฿)/iu;

/** Column-name hints for keys (03 §3.1). */
export const ID_NAME_PATTERN = /(^id$|_id$|^id_|^ma_|^mã|^code$|_code$|^key$|_key$|^so_|^số)/iu;

/** Excel serial day 0 = 1899-12-30 once the 1900 leap-year bug is accounted for. */
export const EXCEL_EPOCH_1900_MS = Date.UTC(1899, 11, 30);
export const EXCEL_EPOCH_1904_MS = Date.UTC(1904, 0, 1);
export const MS_PER_DAY = 86_400_000;

/** Delimiters tried on text files, in preference order on ties. */
export const CANDIDATE_DELIMITERS: readonly string[] = [',', ';', '\t', '|', '^', '~'];

export const DATASET_ID_PREFIX = 'ds_';
export const CHART_ID_PREFIX = 'ch_';
/** `[dataset]` log tag. */
export const DATASET_LOG_TAG = '[dataset]';
