import {
  ASSOCIATION_MAX_CARDINALITY,
  EXAMPLE_VALUES,
  HIGH_CORRELATION_WARNING,
  KEY_PAIR_COLUMNS,
  MAX_ASSOCIATION_COLUMNS,
  MAX_CORRELATION_COLUMNS,
  MAX_LISTED_PAIRS,
  MAX_MISSING_MONTHS_LISTED,
  PROFILE_MAX_COUNTED_VALUES,
  RARE_VALUE_RATIO,
  SKEW_WARNING,
  TOP_K,
  UNIQUE_CHECK_COLUMNS_PER_PASS,
} from '../constants/dataset.constants';
import { ColumnType, WarningCode, WarningSeverity } from '../enums/dataset.enums';
import type { DatasetChunk } from '../interfaces/chunk.interface';
import type { CellValue, DatasetTable, DatasetWarning, TableHandle } from '../interfaces/dataset.interface';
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
import { asHandle, chunkText, chunkValue } from '../ir/columnChunk';
import { foldText } from '../values/textFold';
import { Fnv64 } from './rowHash';
import { HashSet64, HyperLogLog } from './sketches';
import { RunningMoments, cramersV, entropy, histogram, pearson, quantileSorted, round, sampleIndices, spearman } from './statistics';

export const NUMERIC_TYPES: ReadonlySet<ColumnType> = new Set([ColumnType.INTEGER, ColumnType.DECIMAL, ColumnType.PERCENT, ColumnType.CURRENCY]);
export const DATE_TYPES: ReadonlySet<ColumnType> = new Set([ColumnType.DATE, ColumnType.DATETIME]);
const TEXTUAL_TYPES: ReadonlySet<ColumnType> = new Set([ColumnType.TEXT, ColumnType.CATEGORICAL, ColumnType.IDENTIFIER]);
const VARIANT_SCAN_MAX_DISTINCT = 500;
const KEY_PAIRS_PER_PASS = 3;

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

function warn(code: WarningCode, severity: WarningSeverity, message: string, table: string, column?: string, extra: Partial<DatasetWarning> = {}): DatasetWarning {
  return { code, severity, message, table, ...(column ? { column } : {}), ...extra };
}

/** Running date statistics (min/max, months seen, by year / month / weekday, future dates). */
class DateAccumulator {
  count = 0;
  min = '';
  max = '';
  private readonly months = new Set<string>();
  private readonly byYear = new Map<string, number>();
  private readonly byMonth = new Map<string, number>();
  private readonly byWeekday = new Map<string, number>();
  private futureCount = 0;

  constructor(private readonly today: string) {}

  push(value: string): void {
    if (this.count++ === 0 || value < this.min) this.min = value;
    if (this.count === 1 || value > this.max) this.max = value;
    this.months.add(value.slice(0, 7));
    const year = value.slice(0, 4);
    this.byYear.set(year, (this.byYear.get(year) ?? 0) + 1);
    const month = String(Number(value.slice(5, 7)));
    this.byMonth.set(month, (this.byMonth.get(month) ?? 0) + 1);
    const day = new Date(`${value.slice(0, 10)}T00:00:00Z`).getUTCDay();
    const weekday = String(day === 0 ? 7 : day);
    this.byWeekday.set(weekday, (this.byWeekday.get(weekday) ?? 0) + 1);
    if (value.slice(0, 10) > this.today) this.futureCount++;
  }

  stats(): DateStats {
    const missing = monthsBetween(this.min, this.max).filter((month) => !this.months.has(month));
    const ordered = (map: Map<string, number>) => [...map.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([value, count]) => ({ value, count }));
    return {
      min: this.min, max: this.max, missingMonths: missing.slice(0, MAX_MISSING_MONTHS_LISTED), missingMonthCount: missing.length,
      byYear: ordered(this.byYear), byMonth: ordered(this.byMonth), byWeekday: ordered(this.byWeekday), futureCount: this.futureCount,
    };
  }
}

/** Everything pass 1 learns about one column. */
class ColumnAccumulator {
  nullCount = 0;
  invalidCount = 0;
  readonly invalidExamples: string[] = [];
  readonly moments = new RunningMoments();
  zeros = 0;
  negatives = 0;
  readonly dates: DateAccumulator | null;
  lengthMin = Number.POSITIVE_INFINITY;
  lengthMax = 0;
  lengthSum = 0;
  lengthCount = 0;
  /** Value counts on the sample (capped; then only the HyperLogLog sees new values). */
  readonly counts = new Map<string, number>();
  hll: HyperLogLog | null = null;
  /** A counted value was seen twice: the column is not unique (decides "maybe unique" once past the cap). */
  repeated = false;
  readonly sampleNumbers: number[] = [];
  sampleNulls = 0;
  readonly fingerprint = new Fnv64();
  // Pass 2.
  outlierLow = 0;
  outlierHigh = 0;
  low = 0;
  high = 0;
  checkOutliers = false;
  exact: HashSet64 | null = null;

  constructor(readonly type: ColumnType, today: string) {
    this.dates = DATE_TYPES.has(type) ? new DateAccumulator(today) : null;
  }

  count(key: string): void {
    const seen = this.counts.get(key);
    if (seen !== undefined) {
      this.counts.set(key, seen + 1);
      this.repeated = true;
      return;
    }
    if (this.hll) {
      this.hll.add(key);
      return;
    }
    this.counts.set(key, 1);
    if (this.counts.size >= PROFILE_MAX_COUNTED_VALUES) {
      this.hll = new HyperLogLog();
      for (const value of this.counts.keys()) this.hll.add(value);
    }
  }

  get sampleDistinct(): number {
    return this.hll ? this.hll.estimate() : this.counts.size;
  }
}

/** One pass over every chunk; `visit` gets the chunk and the table row index of its first row. */
async function scan(handle: TableHandle, visit: (chunk: DatasetChunk, start: number) => boolean | void): Promise<void> {
  let start = 0;
  for await (const chunk of handle.chunks()) {
    if (visit(chunk, start) === false) return;
    start += chunk.length;
  }
}

function rowHash(chunk: DatasetChunk, row: number, columns: readonly number[]): [number, number] {
  const h = new Fnv64();
  for (const c of columns) h.add(chunkText(chunk, c, row));
  return h.parts();
}

function numericStats(acc: ColumnAccumulator, sorted: number[]): NumericStats {
  const q = (p: number) => round(quantileSorted(sorted, p), 6);
  const m = acc.moments;
  return {
    min: m.min, max: m.max, mean: round(m.mean, 6), median: q(0.5), std: round(m.std, 6),
    p1: q(0.01), p5: q(0.05), p25: q(0.25), p75: q(0.75), p95: q(0.95), p99: q(0.99),
    zeros: acc.zeros, negatives: acc.negatives, skewness: round(m.skewness, 4),
    outliers: acc.outlierLow + acc.outlierHigh, outlierLow: acc.outlierLow, outlierHigh: acc.outlierHigh,
    histogram: histogram(sorted).map((bin) => ({ from: round(bin.from, 6), to: round(bin.to, 6), count: bin.count })),
  };
}

function textStats(acc: ColumnAccumulator): TextStats {
  if (acc.lengthCount === 0) return { minLength: 0, maxLength: 0, meanLength: 0 };
  return { minLength: acc.lengthMin, maxLength: acc.lengthMax, meanLength: round(acc.lengthSum / acc.lengthCount, 2) };
}

function columnWarnings(profile: ColumnProfile, acc: ColumnAccumulator, n: number, table: string, options: ProfileOptions, warnings: DatasetWarning[]): void {
  const name = profile.name;
  const nonNull = n - acc.nullCount;
  const nullRatio = n ? acc.nullCount / n : 0;
  if (nullRatio >= options.highNullRatio && profile.type !== ColumnType.EMPTY) {
    warnings.push(warn(WarningCode.HIGH_NULL, nullRatio >= 0.6 ? WarningSeverity.HIGH : WarningSeverity.WARNING, `Cột "${name}" thiếu ${(nullRatio * 100).toFixed(1)}% giá trị (${acc.nullCount}/${n})`, table, name, { count: acc.nullCount }));
  }
  if (profile.type === ColumnType.EMPTY && n > 0) {
    warnings.push(warn(WarningCode.HIGH_NULL, WarningSeverity.HIGH, `Cột "${name}" trống hoàn toàn`, table, name, { count: n }));
  }
  if (profile.distinct === 1 && nonNull > 1) {
    warnings.push(warn(WarningCode.CONSTANT_COLUMN, WarningSeverity.INFO, `Cột "${name}" chỉ có một giá trị (${profile.topValues[0]?.value})`, table, name));
  }
  if (acc.invalidCount > 0) {
    warnings.push(warn(WarningCode.MIXED_TYPES, WarningSeverity.WARNING, `Cột "${name}" (${profile.type}): ${acc.invalidCount} giá trị không đọc được theo kiểu cột → coi là trống`, table, name, {
      count: acc.invalidCount, examples: [...acc.invalidExamples],
    }));
  }
  if (profile.numeric && profile.numeric.outliers > 0) {
    const share = profile.numeric.outliers / Math.max(1, acc.moments.count);
    warnings.push(warn(WarningCode.OUTLIERS, share >= 0.05 ? WarningSeverity.WARNING : WarningSeverity.INFO, `Cột "${name}": ${profile.numeric.outliers} giá trị ngoại lệ theo IQR (${(share * 100).toFixed(1)}%)`, table, name, { count: profile.numeric.outliers }));
  }
  if (profile.numeric && Math.abs(profile.numeric.skewness) > SKEW_WARNING) {
    warnings.push(warn(WarningCode.SKEWED, WarningSeverity.INFO, `Cột "${name}" lệch ${profile.numeric.skewness > 0 ? 'phải' : 'trái'} (skewness ${profile.numeric.skewness})`, table, name));
  }
  if (profile.date && profile.date.futureCount > 0) {
    warnings.push(warn(WarningCode.FUTURE_DATES, WarningSeverity.WARNING, `Cột "${name}" có ${profile.date.futureCount} ngày trong tương lai`, table, name, { count: profile.date.futureCount }));
  }
  if (profile.categorical?.variantGroups.length) {
    warnings.push(warn(WarningCode.INCONSISTENT_CATEGORIES, WarningSeverity.WARNING, `Cột "${name}" có ${profile.categorical.variantGroups.length} nhóm giá trị viết khác nhau nhưng giống nhau khi bỏ dấu (vd ${profile.categorical.variantGroups[0].join(' / ')})`, table, name, {
      count: profile.categorical.variantGroups.length, examples: profile.categorical.variantGroups[0],
    }));
  }
}

/**
 * Every Inspect number of one table (02 §3), computed by code over the IR chunks (06 §2.2): exact counts, moments,
 * dates, duplicates and uniqueness on every row; quantiles / distincts / correlations on a fixed-seed sample when
 * the table is larger than `sampleRows`. Memory: per-column counters + the sample, never the table.
 */
export async function profileTable(input: TableHandle | DatasetTable, options: ProfileOptions): Promise<TableProfile> {
  const handle = asHandle(input);
  const warnings: DatasetWarning[] = [...handle.warnings];
  const n = handle.rowCount;
  const sample = sampleIndices(n, options.sampleRows, options.seed);
  const estimated = sample.length < n;
  const today = options.now.toISOString().slice(0, 10);
  const types = handle.columns.map((c) => c.type);
  const all = handle.columns.map((_, i) => i);
  const accs = types.map((type) => new ColumnAccumulator(type, today));

  // Pass 1: counts, moments, dates, lengths, sample values, fingerprints, duplicate rows.
  const rows = new HashSet64();
  let duplicateRows = 0;
  let nullCells = 0;
  let sp = 0;
  await scan(handle, (chunk, start) => {
    for (let r = 0; r < chunk.length; r++) {
      const inSample = sample[sp] === start + r;
      if (inSample) sp++;
      const [hi, lo] = rowHash(chunk, r, all);
      if (!rows.add(hi, lo)) duplicateRows++;
      for (let c = 0; c < accs.length; c++) {
        const acc = accs[c];
        const value = chunkValue(chunk, c, r);
        acc.fingerprint.add(value === null ? null : String(value));
        const original = chunkText(chunk, c, r);
        if (value === null) {
          nullCells++;
          acc.nullCount++;
          if (inSample) acc.sampleNulls++;
          if (original !== null) {
            acc.invalidCount++;
            if (acc.invalidExamples.length < EXAMPLE_VALUES) acc.invalidExamples.push(original);
          }
          continue;
        }
        if (typeof value === 'number') {
          acc.moments.push(value);
          if (value === 0) acc.zeros++;
          if (value < 0) acc.negatives++;
          if (inSample) acc.sampleNumbers.push(value);
        } else if (acc.dates && typeof value === 'string') acc.dates.push(value);
        if (original !== null && TEXTUAL_TYPES.has(acc.type)) {
          const length = original.length;
          if (length < acc.lengthMin) acc.lengthMin = length;
          if (length > acc.lengthMax) acc.lengthMax = length;
          acc.lengthSum += length;
          acc.lengthCount++;
        }
        if (inSample) {
          const key = keyOf(acc.type, original, value);
          if (key !== null) acc.count(key);
        }
      }
    }
  });

  // Distinct / uniqueness from the sample; exact on every row when the sample says "maybe unique".
  const distinct = accs.map((acc) => acc.sampleDistinct);
  const unique = accs.map((acc, c) => {
    const nonNull = n - acc.nullCount;
    const sampleNonNull = sample.length - acc.sampleNulls;
    // Past the counting cap: no repeat among the counted values and a distinct estimate close to the row count;
    // the exact pass below decides.
    const maybe = nonNull > 0 && (acc.hll ? !acc.repeated && acc.hll.estimate() >= sampleNonNull * 0.9 : acc.counts.size === sampleNonNull);
    if (!estimated && !acc.hll) return nonNull > 0 && distinct[c] === nonNull;
    return maybe;
  });
  const needExact = accs.map((acc, c) => unique[c] && (estimated || acc.hll !== null));
  const sorted = accs.map((acc) => [...acc.sampleNumbers].sort((a, b) => a - b));
  accs.forEach((acc, c) => {
    if (!NUMERIC_TYPES.has(acc.type) || acc.moments.count === 0) return;
    const q1 = quantileSorted(sorted[c], 0.25);
    const q3 = quantileSorted(sorted[c], 0.75);
    const iqr = q3 - q1;
    acc.checkOutliers = iqr > 0;
    acc.low = q1 - 1.5 * iqr;
    acc.high = q3 + 1.5 * iqr;
  });

  // Pass 2 (+ more when many columns need an exact distinct): outliers, exact distinct.
  const exactQueue = accs.map((_, c) => c).filter((c) => needExact[c]);
  let firstPass = true;
  while (firstPass || exactQueue.length) {
    const batch = exactQueue.splice(0, UNIQUE_CHECK_COLUMNS_PER_PASS);
    for (const c of batch) accs[c].exact = new HashSet64();
    const outliers = firstPass ? accs.map((a, c) => c).filter((c) => accs[c].checkOutliers) : [];
    if (!batch.length && !outliers.length) break;
    await scan(handle, (chunk) => {
      for (let r = 0; r < chunk.length; r++) {
        for (const c of outliers) {
          const v = chunk.columns[c].numbers?.[r];
          if (v === undefined || Number.isNaN(v)) continue;
          if (v < accs[c].low) accs[c].outlierLow++;
          else if (v > accs[c].high) accs[c].outlierHigh++;
        }
        for (const c of batch) {
          const key = keyOf(types[c], chunkText(chunk, c, r), chunkValue(chunk, c, r));
          if (key !== null) accs[c].exact!.addText(key);
        }
      }
    });
    for (const c of batch) {
      distinct[c] = accs[c].exact!.size;
      unique[c] = accs[c].exact!.size === n - accs[c].nullCount;
      accs[c].exact = null;
    }
    firstPass = false;
  }

  const columns: ColumnProfile[] = handle.columns.map((column, c) => {
    const acc = accs[c];
    const nullRatio = n ? acc.nullCount / n : 0;
    const profile: ColumnProfile = {
      name: column.name, type: column.type, typeConfidence: column.typeConfidence,
      ...(column.numberStyle ? { numberStyle: column.numberStyle } : {}),
      ...(column.dateOrder ? { dateOrder: column.dateOrder } : {}),
      ...(column.unit ? { unit: column.unit } : {}),
      count: n, nullCount: acc.nullCount, nullRatio: round(nullRatio, 4), distinct: distinct[c], estimated: estimated || acc.hll !== null, unique: unique[c],
      topValues: topValues(acc.counts), examples: [...acc.counts.keys()].slice(0, EXAMPLE_VALUES), invalidCount: acc.invalidCount,
    };
    if (NUMERIC_TYPES.has(column.type) && acc.moments.count) profile.numeric = numericStats(acc, sorted[c]);
    if (acc.dates && acc.dates.count) profile.date = acc.dates.stats();
    if (column.type === ColumnType.CATEGORICAL || column.type === ColumnType.BOOLEAN || (column.type === ColumnType.TEXT && acc.counts.size <= VARIANT_SCAN_MAX_DISTINCT && !acc.hll)) {
      profile.categorical = categoricalStats(acc.counts, Math.max(1, sample.length));
    }
    if (TEXTUAL_TYPES.has(column.type)) profile.text = textStats(acc);
    columnWarnings(profile, acc, n, handle.name, options, warnings);
    return profile;
  });

  if (duplicateRows > 0) {
    warnings.push(warn(WarningCode.DUPLICATE_ROWS, duplicateRows / Math.max(1, n) >= 0.05 ? WarningSeverity.WARNING : WarningSeverity.INFO, `${duplicateRows} dòng trùng hoàn toàn với một dòng khác`, handle.name, undefined, { count: duplicateRows }));
  }
  const fingerprints = new Map<string, string[]>();
  handle.columns.forEach((column, c) => {
    if (columns[c].distinct <= 1) return;
    const key = accs[c].fingerprint.digest();
    fingerprints.set(key, [...(fingerprints.get(key) ?? []), column.name]);
  });
  const duplicateColumns = [...fingerprints.values()].filter((group) => group.length > 1);
  for (const group of duplicateColumns) {
    warnings.push(warn(WarningCode.DUPLICATE_COLUMNS, WarningSeverity.INFO, `Các cột ${group.map((name) => `"${name}"`).join(', ')} có nội dung giống hệt nhau`, handle.name));
  }

  // Last pass: sample vectors for correlations / associations (+ key pairs when no single-column key).
  const numeric = columns.map((p, i) => ({ p, i })).filter(({ p }) => p.numeric && p.distinct > 1).slice(0, MAX_CORRELATION_COLUMNS);
  const categorical = columns.map((p, i) => ({ p, i }))
    .filter(({ p }) => (p.type === ColumnType.CATEGORICAL || p.type === ColumnType.BOOLEAN) && p.distinct > 1 && p.distinct <= ASSOCIATION_MAX_CARDINALITY)
    .slice(0, MAX_ASSOCIATION_COLUMNS);
  const numberVectors = numeric.map(() => new Float64Array(sample.length).fill(Number.NaN));
  const textVectors = categorical.map(() => new Array<string | null>(sample.length).fill(null));
  const singles = columns.filter((p) => p.unique && p.nullCount === 0 && p.type !== ColumnType.DECIMAL && p.count > 0).map((p) => [p.name]);
  const pairs: [number, number][] = [];
  if (!singles.length && n > 0) {
    const limit = Math.min(KEY_PAIR_COLUMNS, handle.columns.length);
    for (let a = 0; a < limit; a++) for (let b = a + 1; b < limit; b++) if (!columns[a].nullCount && !columns[b].nullCount) pairs.push([a, b]);
  }
  const keyPairs: string[][] = [];
  let pairBatch = pairs.splice(0, KEY_PAIRS_PER_PASS);
  let vectorsPending = (numeric.length > 1 || categorical.length > 1) && sample.length > 0;
  while (vectorsPending || (pairBatch.length && keyPairs.length < 3)) {
    const sets: (HashSet64 | null)[] = pairBatch.map(() => new HashSet64());
    const duplicate = pairBatch.map(() => false);
    let open = pairBatch.length;
    const wantVectors = vectorsPending;
    sp = 0;
    await scan(handle, (chunk, start) => {
      for (let r = 0; r < chunk.length; r++) {
        if (wantVectors && sample[sp] === start + r) {
          numeric.forEach(({ i }, k) => {
            const v = chunkValue(chunk, i, r);
            if (typeof v === 'number') numberVectors[k][sp] = v;
          });
          categorical.forEach(({ i }, k) => {
            const v = chunkValue(chunk, i, r);
            if (v !== null) textVectors[k][sp] = String(v);
          });
          sp++;
        }
        for (let k = 0; k < pairBatch.length; k++) {
          if (duplicate[k]) continue;
          const [hi, lo] = rowHash(chunk, r, pairBatch[k]);
          if (!sets[k]!.add(hi, lo)) {
            duplicate[k] = true;
            // Free the set now: a pair with a duplicate is no key.
            sets[k] = null;
            open--;
          }
        }
      }
      // Every pair already has a duplicate and the vectors are done: stop reading.
      if (open === 0 && (!wantVectors || sp >= sample.length)) return false;
      return undefined;
    });
    pairBatch.forEach(([a, b], k) => {
      if (!duplicate[k] && keyPairs.length < 3) keyPairs.push([handle.columns[a].name, handle.columns[b].name]);
    });
    vectorsPending = false;
    pairBatch = keyPairs.length < 3 ? pairs.splice(0, KEY_PAIRS_PER_PASS) : [];
  }

  const correlations: CorrelationPair[] = [];
  for (let x = 0; x < numeric.length; x++) {
    for (let y = x + 1; y < numeric.length; y++) {
      const xs: number[] = [];
      const ys: number[] = [];
      for (let s = 0; s < sample.length; s++) {
        const a = numberVectors[x][s];
        const b = numberVectors[y][s];
        if (!Number.isNaN(a) && !Number.isNaN(b)) {
          xs.push(a);
          ys.push(b);
        }
      }
      const r = pearson(xs, ys);
      const rho = spearman(xs, ys);
      if (r === null && rho === null) continue;
      if (Math.max(Math.abs(r ?? 0), Math.abs(rho ?? 0)) < options.correlationThreshold) continue;
      correlations.push({ a: numeric[x].p.name, b: numeric[y].p.name, ...(r !== null ? { pearson: round(r, 4) } : {}), ...(rho !== null ? { spearman: round(rho, 4) } : {}) });
    }
  }
  correlations.sort((p, q) => Math.abs(q.pearson ?? q.spearman ?? 0) - Math.abs(p.pearson ?? p.spearman ?? 0));
  for (const pair of correlations) {
    if (Math.abs(pair.pearson ?? 0) >= HIGH_CORRELATION_WARNING) {
      warnings.push(warn(WarningCode.HIGH_CORRELATION, WarningSeverity.INFO, `"${pair.a}" và "${pair.b}" tương quan rất mạnh (r = ${pair.pearson}) — có thể trùng thông tin`, handle.name));
    }
  }
  const associations: CorrelationPair[] = [];
  for (let x = 0; x < categorical.length; x++) {
    for (let y = x + 1; y < categorical.length; y++) {
      const xs: string[] = [];
      const ys: string[] = [];
      for (let s = 0; s < sample.length; s++) {
        const a = textVectors[x][s];
        const b = textVectors[y][s];
        if (a !== null && b !== null) {
          xs.push(a);
          ys.push(b);
        }
      }
      const v = cramersV(xs, ys);
      if (v !== null && v >= options.correlationThreshold) associations.push({ a: categorical[x].p.name, b: categorical[y].p.name, cramersV: round(v, 4) });
    }
  }
  associations.sort((p, q) => (q.cramersV ?? 0) - (p.cramersV ?? 0));

  const cellCount = n * handle.columns.length;
  return {
    name: handle.name, rowCount: n, columnCount: handle.columns.length, truncated: handle.truncated,
    ...(handle.sourceRowCount !== undefined ? { sourceRowCount: handle.sourceRowCount } : {}),
    duplicateRows, emptyRows: handle.emptyRows, nullCellRatio: round(cellCount ? nullCells / cellCount : 0, 4),
    keyCandidates: singles.length ? singles : keyPairs,
    constantColumns: columns.filter((c) => c.distinct === 1 && c.count - c.nullCount > 1).map((c) => c.name),
    duplicateColumns,
    correlations: correlations.slice(0, MAX_LISTED_PAIRS),
    associations: associations.slice(0, MAX_LISTED_PAIRS),
    columns, sampleSize: sample.length, warnings,
  };
}
