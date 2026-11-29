import {
  ASSOCIATION_MAX_CARDINALITY,
  EXAMPLE_VALUES,
  HIGH_CORRELATION_WARNING,
  KEY_PAIR_COLUMNS,
  MAX_ASSOCIATION_COLUMNS,
  MAX_CORRELATION_COLUMNS,
  MAX_LISTED_PAIRS,
  MAX_MISSING_MONTHS_LISTED,
  RARE_VALUE_RATIO,
  SKEW_WARNING,
  TOP_K,
} from '../constants/dataset.constants';
import { ColumnType, WarningCode, WarningSeverity } from '../enums/dataset.enums';
import type { CellValue, DatasetTable, DatasetWarning } from '../interfaces/dataset.interface';
import type {
  CategoricalStats,
  ColumnProfile,
  CorrelationPair,
  DateStats,
  NumericStats,
  ProfileOptions,
  TableProfile,
  TextStats,
  ValueCount,
} from '../interfaces/profile.interface';
import { foldText } from '../values/textFold';
import { Fnv64, hashValues } from './rowHash';
import { originalText } from '../structure/datasetTable';
import { RunningMoments, cramersV, entropy, histogram, pearson, quantileSorted, round, sampleIndices, spearman } from './statistics';

export const NUMERIC_TYPES: ReadonlySet<ColumnType> = new Set([ColumnType.INTEGER, ColumnType.DECIMAL, ColumnType.PERCENT, ColumnType.CURRENCY]);
export const DATE_TYPES: ReadonlySet<ColumnType> = new Set([ColumnType.DATE, ColumnType.DATETIME]);
const TEXTUAL_TYPES: ReadonlySet<ColumnType> = new Set([ColumnType.TEXT, ColumnType.CATEGORICAL, ColumnType.IDENTIFIER]);
const VARIANT_SCAN_MAX_DISTINCT = 500;

export function isNumericType(type: ColumnType): boolean {
  return NUMERIC_TYPES.has(type);
}

/** The text a value is counted by: original text for text columns (so spelling variants stay visible), value otherwise. */
export function keyOf(type: ColumnType, original: string | null, value: CellValue): string | null {
  if (value === null) return null;
  if (TEXTUAL_TYPES.has(type)) return original ?? String(value);
  return String(value);
}

function topValues(counts: Map<string, number>, k = TOP_K): ValueCount[] {
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, k).map(([value, count]) => ({ value, count }));
}

function numericStats(values: number[], sampleValues: number[]): NumericStats {
  const moments = new RunningMoments();
  let zeros = 0;
  let negatives = 0;
  for (const x of values) {
    moments.push(x);
    if (x === 0) zeros++;
    if (x < 0) negatives++;
  }
  const sorted = [...sampleValues].sort((a, b) => a - b);
  const q = (p: number) => round(quantileSorted(sorted, p), 6);
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;
  const low = q1 - 1.5 * iqr;
  const high = q3 + 1.5 * iqr;
  let outlierLow = 0;
  let outlierHigh = 0;
  if (iqr > 0) {
    for (const x of values) {
      if (x < low) outlierLow++;
      else if (x > high) outlierHigh++;
    }
  }
  return {
    min: moments.min, max: moments.max, mean: round(moments.mean, 6), median: q(0.5), std: round(moments.std, 6),
    p1: q(0.01), p5: q(0.05), p25: q(0.25), p75: q(0.75), p95: q(0.95), p99: q(0.99),
    zeros, negatives, skewness: round(moments.skewness, 4),
    outliers: outlierLow + outlierHigh, outlierLow, outlierHigh,
    histogram: histogram(sorted).map((bin) => ({ from: round(bin.from, 6), to: round(bin.to, 6), count: bin.count })),
  };
}

function monthsBetween(min: string, max: string): string[] {
  const result: string[] = [];
  let year = Number(min.slice(0, 4));
  let month = Number(min.slice(5, 7));
  const endYear = Number(max.slice(0, 4));
  const endMonth = Number(max.slice(5, 7));
  while (year < endYear || (year === endYear && month <= endMonth)) {
    result.push(`${year}-${String(month).padStart(2, '0')}`);
    month++;
    if (month > 12) {
      month = 1;
      year++;
    }
    if (result.length > 1200) break;
  }
  return result;
}

function dateStats(values: string[], now: Date): DateStats {
  const sorted = [...values].sort();
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const months = new Set<string>();
  const byYear = new Map<string, number>();
  const byMonth = new Map<string, number>();
  const byWeekday = new Map<string, number>();
  const today = now.toISOString().slice(0, 10);
  let futureCount = 0;
  for (const value of values) {
    months.add(value.slice(0, 7));
    byYear.set(value.slice(0, 4), (byYear.get(value.slice(0, 4)) ?? 0) + 1);
    const month = String(Number(value.slice(5, 7)));
    byMonth.set(month, (byMonth.get(month) ?? 0) + 1);
    const day = new Date(`${value.slice(0, 10)}T00:00:00Z`).getUTCDay();
    const weekday = String(day === 0 ? 7 : day);
    byWeekday.set(weekday, (byWeekday.get(weekday) ?? 0) + 1);
    if (value.slice(0, 10) > today) futureCount++;
  }
  const missing = monthsBetween(min, max).filter((month) => !months.has(month));
  const ordered = (map: Map<string, number>) => [...map.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([value, count]) => ({ value, count }));
  return {
    min, max, missingMonths: missing.slice(0, MAX_MISSING_MONTHS_LISTED), missingMonthCount: missing.length,
    byYear: ordered(byYear), byMonth: ordered(byMonth), byWeekday: ordered(byWeekday), futureCount,
  };
}

function categoricalStats(counts: Map<string, number>, total: number): CategoricalStats {
  const rare = [...counts.entries()].filter(([, count]) => count / total < RARE_VALUE_RATIO);
  const folds = new Map<string, string[]>();
  if (counts.size <= VARIANT_SCAN_MAX_DISTINCT) {
    for (const value of counts.keys()) {
      const key = foldText(value);
      if (!key) continue;
      folds.set(key, [...(folds.get(key) ?? []), value]);
    }
  }
  return {
    cardinality: counts.size,
    entropy: round(entropy(counts.values()), 4),
    rareCount: rare.length,
    rareExamples: rare.slice(0, EXAMPLE_VALUES).map(([value]) => value),
    // Most frequent spelling first (the one to normalise to); on ties the one with diacritics.
    variantGroups: [...folds.values()].filter((group) => group.length > 1).slice(0, 10)
      .map((group) => [...group].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || b.normalize('NFD').length - a.normalize('NFD').length)),
  };
}

function textStats(lengths: number[]): TextStats {
  if (lengths.length === 0) return { minLength: 0, maxLength: 0, meanLength: 0 };
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  let sum = 0;
  for (const length of lengths) {
    if (length < min) min = length;
    if (length > max) max = length;
    sum += length;
  }
  return { minLength: min, maxLength: max, meanLength: round(sum / lengths.length, 2) };
}

function warn(code: WarningCode, severity: WarningSeverity, message: string, table: string, column?: string, extra: Partial<DatasetWarning> = {}): DatasetWarning {
  return { code, severity, message, table, ...(column ? { column } : {}), ...extra };
}

function profileColumn(table: DatasetTable, index: number, sample: number[], options: ProfileOptions, warnings: DatasetWarning[]): ColumnProfile {
  const column = table.columns[index];
  const n = table.rows.length;
  const estimated = sample.length < n;
  let nullCount = 0;
  let invalidCount = 0;
  const numbers: number[] = [];
  const dates: string[] = [];
  const lengths: number[] = [];
  for (const row of table.rows) {
    const value = row.v[index];
    const original = originalText(row, index);
    if (value === null) {
      nullCount++;
      if (original !== null) invalidCount++;
      continue;
    }
    if (typeof value === 'number') numbers.push(value);
    else if (DATE_TYPES.has(column.type) && typeof value === 'string') dates.push(value);
    if (original !== null && TEXTUAL_TYPES.has(column.type)) lengths.push(original.length);
  }
  const counts = new Map<string, number>();
  const sampleNumbers: number[] = [];
  for (const i of sample) {
    const row = table.rows[i];
    const key = keyOf(column.type, row.o[index], row.v[index]);
    if (key === null) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (typeof row.v[index] === 'number') sampleNumbers.push(row.v[index] as number);
  }
  const nonNull = n - nullCount;
  // Uniqueness decides key candidates: exact on the full table when the sample says "maybe unique".
  let distinct = counts.size;
  let unique = nonNull > 0 && counts.size === sample.length - (sample.filter((i) => table.rows[i].v[index] === null).length);
  if (estimated && unique) {
    const all = new Set<string>();
    for (const row of table.rows) {
      const key = keyOf(column.type, row.o[index], row.v[index]);
      if (key !== null) all.add(key);
    }
    distinct = all.size;
    unique = all.size === nonNull;
  } else if (!estimated) unique = nonNull > 0 && distinct === nonNull;

  const nullRatio = n ? nullCount / n : 0;
  const profile: ColumnProfile = {
    name: column.name, type: column.type, typeConfidence: column.typeConfidence,
    ...(column.numberStyle ? { numberStyle: column.numberStyle } : {}),
    ...(column.dateOrder ? { dateOrder: column.dateOrder } : {}),
    ...(column.unit ? { unit: column.unit } : {}),
    count: n, nullCount, nullRatio: round(nullRatio, 4), distinct, estimated, unique,
    topValues: topValues(counts), examples: [...counts.keys()].slice(0, EXAMPLE_VALUES), invalidCount,
  };
  if (NUMERIC_TYPES.has(column.type) && numbers.length) profile.numeric = numericStats(numbers, sampleNumbers);
  if (DATE_TYPES.has(column.type) && dates.length) profile.date = dateStats(dates, options.now);
  if (column.type === ColumnType.CATEGORICAL || column.type === ColumnType.BOOLEAN || (column.type === ColumnType.TEXT && counts.size <= VARIANT_SCAN_MAX_DISTINCT)) {
    profile.categorical = categoricalStats(counts, Math.max(1, sample.length));
  }
  if (TEXTUAL_TYPES.has(column.type)) profile.text = textStats(lengths);

  const t = table.name;
  if (nullRatio >= options.highNullRatio && column.type !== ColumnType.EMPTY) {
    warnings.push(warn(WarningCode.HIGH_NULL, nullRatio >= 0.6 ? WarningSeverity.HIGH : WarningSeverity.WARNING, `Cột "${column.name}" thiếu ${(nullRatio * 100).toFixed(1)}% giá trị (${nullCount}/${n})`, t, column.name, { count: nullCount }));
  }
  if (column.type === ColumnType.EMPTY && n > 0) {
    warnings.push(warn(WarningCode.HIGH_NULL, WarningSeverity.HIGH, `Cột "${column.name}" trống hoàn toàn`, t, column.name, { count: n }));
  }
  if (distinct === 1 && nonNull > 1) {
    warnings.push(warn(WarningCode.CONSTANT_COLUMN, WarningSeverity.INFO, `Cột "${column.name}" chỉ có một giá trị (${profile.topValues[0]?.value})`, t, column.name));
  }
  if (invalidCount > 0) {
    warnings.push(warn(WarningCode.MIXED_TYPES, WarningSeverity.WARNING, `Cột "${column.name}" (${column.type}): ${invalidCount} giá trị không đọc được theo kiểu cột → coi là trống`, t, column.name, {
      count: invalidCount,
      examples: table.rows.filter((row) => row.v[index] === null && row.o[index] !== null).slice(0, EXAMPLE_VALUES).map((row) => row.o[index]!),
    }));
  }
  if (profile.numeric && profile.numeric.outliers > 0) {
    const share = profile.numeric.outliers / Math.max(1, numbers.length);
    warnings.push(warn(WarningCode.OUTLIERS, share >= 0.05 ? WarningSeverity.WARNING : WarningSeverity.INFO, `Cột "${column.name}": ${profile.numeric.outliers} giá trị ngoại lệ theo IQR (${(share * 100).toFixed(1)}%)`, t, column.name, { count: profile.numeric.outliers }));
  }
  if (profile.numeric && Math.abs(profile.numeric.skewness) > SKEW_WARNING) {
    warnings.push(warn(WarningCode.SKEWED, WarningSeverity.INFO, `Cột "${column.name}" lệch ${profile.numeric.skewness > 0 ? 'phải' : 'trái'} (skewness ${profile.numeric.skewness})`, t, column.name));
  }
  if (profile.date && profile.date.futureCount > 0) {
    warnings.push(warn(WarningCode.FUTURE_DATES, WarningSeverity.WARNING, `Cột "${column.name}" có ${profile.date.futureCount} ngày trong tương lai`, t, column.name, { count: profile.date.futureCount }));
  }
  if (profile.categorical?.variantGroups.length) {
    warnings.push(warn(WarningCode.INCONSISTENT_CATEGORIES, WarningSeverity.WARNING, `Cột "${column.name}" có ${profile.categorical.variantGroups.length} nhóm giá trị viết khác nhau nhưng giống nhau khi bỏ dấu (vd ${profile.categorical.variantGroups[0].join(' / ')})`, t, column.name, {
      count: profile.categorical.variantGroups.length, examples: profile.categorical.variantGroups[0],
    }));
  }
  return profile;
}

function pairedNumbers(table: DatasetTable, a: number, b: number, sample: number[]): [number[], number[]] {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const i of sample) {
    const x = table.rows[i].v[a];
    const y = table.rows[i].v[b];
    if (typeof x === 'number' && typeof y === 'number') {
      xs.push(x);
      ys.push(y);
    }
  }
  return [xs, ys];
}

function correlations(table: DatasetTable, profiles: ColumnProfile[], sample: number[], threshold: number, warnings: DatasetWarning[]): CorrelationPair[] {
  const numeric = profiles.map((p, i) => ({ p, i })).filter(({ p }) => p.numeric && p.distinct > 1).slice(0, MAX_CORRELATION_COLUMNS);
  const pairs: CorrelationPair[] = [];
  for (let x = 0; x < numeric.length; x++) {
    for (let y = x + 1; y < numeric.length; y++) {
      const [xs, ys] = pairedNumbers(table, numeric[x].i, numeric[y].i, sample);
      const r = pearson(xs, ys);
      const rho = spearman(xs, ys);
      if (r === null && rho === null) continue;
      if (Math.max(Math.abs(r ?? 0), Math.abs(rho ?? 0)) < threshold) continue;
      pairs.push({ a: numeric[x].p.name, b: numeric[y].p.name, ...(r !== null ? { pearson: round(r, 4) } : {}), ...(rho !== null ? { spearman: round(rho, 4) } : {}) });
    }
  }
  pairs.sort((p, q) => Math.abs(q.pearson ?? q.spearman ?? 0) - Math.abs(p.pearson ?? p.spearman ?? 0));
  for (const pair of pairs) {
    if (Math.abs(pair.pearson ?? 0) >= HIGH_CORRELATION_WARNING) {
      warnings.push(warn(WarningCode.HIGH_CORRELATION, WarningSeverity.INFO, `"${pair.a}" và "${pair.b}" tương quan rất mạnh (r = ${pair.pearson}) — có thể trùng thông tin`, table.name));
    }
  }
  return pairs.slice(0, MAX_LISTED_PAIRS);
}

function associations(table: DatasetTable, profiles: ColumnProfile[], sample: number[], threshold: number): CorrelationPair[] {
  const categorical = profiles.map((p, i) => ({ p, i }))
    .filter(({ p }) => (p.type === ColumnType.CATEGORICAL || p.type === ColumnType.BOOLEAN) && p.distinct > 1 && p.distinct <= ASSOCIATION_MAX_CARDINALITY)
    .slice(0, MAX_ASSOCIATION_COLUMNS);
  const pairs: CorrelationPair[] = [];
  for (let x = 0; x < categorical.length; x++) {
    for (let y = x + 1; y < categorical.length; y++) {
      const xs: string[] = [];
      const ys: string[] = [];
      for (const i of sample) {
        const a = table.rows[i].v[categorical[x].i];
        const b = table.rows[i].v[categorical[y].i];
        if (a !== null && b !== null) {
          xs.push(String(a));
          ys.push(String(b));
        }
      }
      const v = cramersV(xs, ys);
      if (v !== null && v >= threshold) pairs.push({ a: categorical[x].p.name, b: categorical[y].p.name, cramersV: round(v, 4) });
    }
  }
  return pairs.sort((p, q) => (q.cramersV ?? 0) - (p.cramersV ?? 0)).slice(0, MAX_LISTED_PAIRS);
}

/** Fixed-size row key (hash), so duplicate detection on 500k rows stays a few MB. */
function rowKey(values: readonly (string | null)[]): string {
  return hashValues(values);
}

function keyCandidates(table: DatasetTable, profiles: ColumnProfile[]): string[][] {
  const singles = profiles.filter((p) => p.unique && p.nullCount === 0 && p.type !== ColumnType.DECIMAL && p.count > 0).map((p) => [p.name]);
  if (singles.length || table.rows.length === 0) return singles;
  const pairs: string[][] = [];
  const limit = Math.min(KEY_PAIR_COLUMNS, table.columns.length);
  for (let a = 0; a < limit; a++) {
    for (let b = a + 1; b < limit; b++) {
      if (profiles[a].nullCount || profiles[b].nullCount) continue;
      const seen = new Set<string>();
      let unique = true;
      for (const row of table.rows) {
        const key = rowKey([originalText(row, a), originalText(row, b)]);
        if (seen.has(key)) {
          unique = false;
          break;
        }
        seen.add(key);
      }
      if (unique) pairs.push([table.columns[a].name, table.columns[b].name]);
      if (pairs.length >= 3) return pairs;
    }
  }
  return pairs;
}

/** Every Inspect number of one table (02 §3), computed by code: exact counts, sampled quantiles/distincts when large. */
export function profileTable(table: DatasetTable, options: ProfileOptions): TableProfile {
  const warnings: DatasetWarning[] = [...table.warnings];
  const n = table.rows.length;
  const sample = sampleIndices(n, options.sampleRows, options.seed);
  const columns = table.columns.map((_, index) => profileColumn(table, index, sample, options, warnings));

  const seen = new Set<string>();
  let duplicateRows = 0;
  let nullCells = 0;
  for (const row of table.rows) {
    const key = rowKey(row.v.map((_, i) => originalText(row, i)));
    if (seen.has(key)) duplicateRows++;
    else seen.add(key);
    for (const value of row.v) if (value === null) nullCells++;
  }
  if (duplicateRows > 0) {
    warnings.push(warn(WarningCode.DUPLICATE_ROWS, duplicateRows / Math.max(1, n) >= 0.05 ? WarningSeverity.WARNING : WarningSeverity.INFO, `${duplicateRows} dòng trùng hoàn toàn với một dòng khác`, table.name, undefined, { count: duplicateRows }));
  }
  const fingerprints = new Map<string, string[]>();
  table.columns.forEach((column, index) => {
    if (columns[index].distinct <= 1) return;
    const hash = new Fnv64();
    for (const row of table.rows) hash.add(row.v[index] === null ? null : String(row.v[index]));
    const key = hash.digest();
    fingerprints.set(key, [...(fingerprints.get(key) ?? []), column.name]);
  });
  const duplicateColumns = [...fingerprints.values()].filter((group) => group.length > 1);
  for (const group of duplicateColumns) {
    warnings.push(warn(WarningCode.DUPLICATE_COLUMNS, WarningSeverity.INFO, `Các cột ${group.map((name) => `"${name}"`).join(', ')} có nội dung giống hệt nhau`, table.name));
  }
  const cellCount = n * table.columns.length;
  return {
    name: table.name, rowCount: n, columnCount: table.columns.length, truncated: table.truncated,
    ...(table.sourceRowCount !== undefined ? { sourceRowCount: table.sourceRowCount } : {}),
    duplicateRows, emptyRows: table.emptyRows, nullCellRatio: round(cellCount ? nullCells / cellCount : 0, 4),
    keyCandidates: keyCandidates(table, columns),
    constantColumns: columns.filter((c) => c.distinct === 1 && c.count - c.nullCount > 1).map((c) => c.name),
    duplicateColumns,
    correlations: correlations(table, columns, sample, options.correlationThreshold, warnings),
    associations: associations(table, columns, sample, options.correlationThreshold),
    columns, sampleSize: sample.length, warnings,
  };
}
