/** File formats the ingest pipeline recognises (planning-29112026-tabular-ingest-eda 02 §6). */
export enum SourceFormat {
  DELIMITED = 'delimited',
  FIXED_WIDTH = 'fixed-width',
  XLSX = 'xlsx',
  XLS = 'xls',
  XLSB = 'xlsb',
  ODS = 'ods',
  NUMBERS = 'numbers',
  SPREADSHEET_XML = 'spreadsheet-xml',
  HTML = 'html',
  JSON = 'json',
  JSONL = 'jsonl',
  PARQUET = 'parquet',
  ARROW = 'arrow',
  ZIP = 'zip',
  GZIP = 'gzip',
  BZIP2 = 'bzip2',
}

/** Detected but deliberately not read (02 §6, P6 / Q6): reported with a clear reason, never silently dropped. */
export enum UnsupportedFormat {
  SAS = 'sas7bdat',
  SPSS = 'sav',
  STATA = 'dta',
  ACCESS = 'access',
  SQLITE = 'sqlite',
  PDF = 'pdf',
  IMAGE = 'image',
  EXECUTABLE = 'executable',
  WORD = 'docx',
  ENCRYPTED_OFFICE = 'encrypted-office',
  UNKNOWN_BINARY = 'unknown-binary',
}

/** Inferred column types (02 §2). */
export enum ColumnType {
  INTEGER = 'integer',
  DECIMAL = 'decimal',
  PERCENT = 'percent',
  CURRENCY = 'currency',
  BOOLEAN = 'boolean',
  DATE = 'date',
  DATETIME = 'datetime',
  TIME = 'time',
  CATEGORICAL = 'categorical',
  TEXT = 'text',
  IDENTIFIER = 'identifier',
  EMPTY = 'empty',
}

/** Data-quality warning codes (02 §3) plus ingest warnings. */
export enum WarningCode {
  HIGH_NULL = 'high_null',
  CONSTANT_COLUMN = 'constant_column',
  DUPLICATE_ROWS = 'duplicate_rows',
  DUPLICATE_COLUMNS = 'duplicate_columns',
  MIXED_TYPES = 'mixed_types',
  OUTLIERS = 'outliers',
  SKEWED = 'skewed',
  HIGH_CORRELATION = 'high_correlation',
  AMBIGUOUS_DATE_ORDER = 'ambiguous_date_order',
  AMBIGUOUS_NUMBER_FORMAT = 'ambiguous_number_format',
  FORMULA_WITHOUT_VALUE = 'formula_without_value',
  INCONSISTENT_CATEGORIES = 'inconsistent_categories',
  FUTURE_DATES = 'future_dates',
  LEADING_ZERO_IDS = 'leading_zero_ids',
  TRUNCATED = 'truncated',
  CELLS_TRUNCATED = 'cells_truncated',
  RAGGED_ROWS = 'ragged_rows',
  SUMMARY_ROW = 'summary_row',
  TITLE_ROWS_SKIPPED = 'title_rows_skipped',
  MERGED_CELLS = 'merged_cells',
  MACRO_IGNORED = 'macro_ignored',
  HIDDEN_SHEET = 'hidden_sheet',
  SHEET_FAILED = 'sheet_failed',
  SHEETS_SKIPPED = 'sheets_skipped',
  LOW_ENCODING_CONFIDENCE = 'low_encoding_confidence',
  LEGACY_VIETNAMESE_ENCODING = 'legacy_vietnamese_encoding',
  REPLACEMENT_CHARACTERS = 'replacement_characters',
  CONTROL_CHARACTERS = 'control_characters',
  ARCHIVE_ENTRY_SKIPPED = 'archive_entry_skipped',
  NO_HEADER = 'no_header',
  NESTED_FLATTENED = 'nested_flattened',
  CHART_FAILED = 'chart_failed',
}

export enum WarningSeverity {
  INFO = 'info',
  WARNING = 'warning',
  HIGH = 'high',
}

/** What the user asked to do with the attached data (`/inspect`, `/eda`, `/model`, header `task:`). */
export enum DatasetTask {
  INSPECT = 'inspect',
  EDA = 'eda',
  MODEL = 'model',
}

/** `/model [oltp|star]`. */
export enum ModelStyle {
  OLTP = 'oltp',
  STAR = 'star',
}

/** Decimal separator of a numeric text column, decided per column (02 §2). */
export enum NumberStyle {
  /** `1,234.5` */
  DOT_DECIMAL = 'dot-decimal',
  /** `1.234,5` (Vietnamese / European) */
  COMMA_DECIMAL = 'comma-decimal',
}

export enum DateOrder {
  YMD = 'ymd',
  DMY = 'dmy',
  MDY = 'mdy',
}

export enum ChartKind {
  BAR = 'bar',
  LINE = 'line',
  HISTOGRAM = 'histogram',
  SCATTER = 'scatter',
  BOX = 'box',
}

export enum AggregateFn {
  COUNT = 'count',
  COUNT_DISTINCT = 'count_distinct',
  SUM = 'sum',
  AVG = 'avg',
  MIN = 'min',
  MAX = 'max',
  MEDIAN = 'median',
  P90 = 'p90',
  STD = 'std',
}

export enum FilterOp {
  EQ = '=',
  NE = '!=',
  GT = '>',
  GTE = '>=',
  LT = '<',
  LTE = '<=',
  IN = 'in',
  NOT_IN = 'not_in',
  BETWEEN = 'between',
  IS_NULL = 'is_null',
  NOT_NULL = 'not_null',
  CONTAINS = 'contains',
}

export enum DateBucket {
  DAY = 'day',
  WEEK = 'week',
  MONTH = 'month',
  QUARTER = 'quarter',
  YEAR = 'year',
}

export enum SortDirection {
  ASC = 'asc',
  DESC = 'desc',
}

export enum SampleMode {
  HEAD = 'head',
  RANDOM = 'random',
  OUTLIERS = 'outliers',
}

export enum Cardinality {
  ONE_TO_ONE = '1:1',
  ONE_TO_MANY = '1:N',
  MANY_TO_MANY = 'N:M',
}

/** Role of a table in an analytical model (03 §3.1). */
export enum TableRole {
  FACT = 'fact',
  DIMENSION = 'dimension',
  BRIDGE = 'bridge',
  OTHER = 'other',
}

/** Text encodings that are not iconv-lite charsets: Vietnamese font encodings decoded by our own tables (02 §5). */
export enum LegacyVietnameseEncoding {
  TCVN3 = 'tcvn3',
  VNI = 'vni',
}

export enum DetectionKind {
  TABULAR = 'tabular',
  UNSUPPORTED = 'unsupported',
}

/** Order in which suggested notebook cells should run. */
export enum PythonCellStage {
  LOAD = 'load',
  OVERVIEW = 'overview',
  QUALITY = 'quality',
  EDA = 'eda',
  MODELLING = 'modelling',
}

/** How a number text reads (02 §2): grouping/decimal marks decide the style, `1,234` / `1.234` alone are ambiguous. */
export enum NumberEvidence {
  PLAIN = 'plain',
  DOT = 'dot',
  COMMA = 'comma',
  AMBIGUOUS = 'ambiguous',
}

/** Storage of one IR chunk column (06 §2.1). */
export enum VectorKind {
  NUMBER = 'n',
  TEXT = 't',
  BOOL = 'b',
}
