import { ValidationError } from '../../../../shared/errors';
import { AggregateFn, DateBucket, FilterOp, SortDirection } from '../enums/dataset.enums';
import type { CellValue, DatasetTable } from '../interfaces/dataset.interface';
import type { AggregateResult, AggregateSpec, FilterClause, GroupByClause, MetricClause, QueryLimits } from '../interfaces/query.interface';
import { DATE_TYPES, NUMERIC_TYPES } from '../stats/profiler';
import { RunningMoments, quantileSorted, round } from '../stats/statistics';
import { columnIndex } from '../structure/datasetTable';

const BINS_PREFIX = 'bins:';
const MAX_BINS = 100;

/** A table view the query runs on: column names (joined ones are `<table>.<col>`) + row values. */
export interface QueryFrame {
  columns: string[];
  types: DatasetTable['columns'][number]['type'][];
  rows: CellValue[][];
}

export function frameOf(table: DatasetTable): QueryFrame {
  return { columns: table.columns.map((c) => c.name), types: table.columns.map((c) => c.type), rows: table.rows.map((r) => r.v) };
}

function resolve(frame: QueryFrame, name: unknown, role: string): number {
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError(`${role}: column name is required`);
  let index = frame.columns.indexOf(name);
  if (index < 0) index = frame.columns.findIndex((c) => c.toLowerCase() === name.toLowerCase());
  if (index < 0) throw new ValidationError(`${role}: unknown column "${name}". Columns: ${frame.columns.slice(0, 40).join(', ')}`);
  return index;
}

function compare(a: CellValue, b: CellValue): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
}

/** Filter values come from the model as JSON: numbers may arrive as text. */
function coerce(value: unknown, sample: CellValue): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof sample === 'number' && typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  if (typeof sample === 'boolean' && typeof value === 'string') return value.toLowerCase() === 'true';
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  return String(value);
}

type RowTest = (row: CellValue[]) => boolean;

export function compileFilter(frame: QueryFrame, filters: FilterClause[] | undefined): RowTest {
  if (!filters?.length) return () => true;
  if (!Array.isArray(filters)) throw new ValidationError('filter must be an array');
  const tests = filters.map((clause): RowTest => {
    const index = resolve(frame, clause.col, 'filter');
    const op = clause.op;
    const sample = frame.rows.find((row) => row[index] !== null)?.[index] ?? null;
    const list = () => {
      if (!Array.isArray(clause.value)) throw new ValidationError(`filter ${op} on "${clause.col}" needs an array value`);
      return clause.value.map((v) => coerce(v, sample));
    };
    switch (op) {
      case FilterOp.IS_NULL: return (row) => row[index] === null;
      case FilterOp.NOT_NULL: return (row) => row[index] !== null;
      case FilterOp.IN: {
        const set = new Set(list().map((v) => String(v)));
        return (row) => row[index] !== null && set.has(String(row[index]));
      }
      case FilterOp.NOT_IN: {
        const set = new Set(list().map((v) => String(v)));
        return (row) => row[index] === null || !set.has(String(row[index]));
      }
      case FilterOp.BETWEEN: {
        const [from, to] = list();
        if (from === undefined || to === undefined) throw new ValidationError('between needs [from, to]');
        return (row) => row[index] !== null && compare(row[index], from) >= 0 && compare(row[index], to) <= 0;
      }
      case FilterOp.CONTAINS: {
        const needle = String(clause.value ?? '').toLowerCase();
        return (row) => row[index] !== null && String(row[index]).toLowerCase().includes(needle);
      }
      case FilterOp.EQ:
      case FilterOp.NE:
      case FilterOp.GT:
      case FilterOp.GTE:
      case FilterOp.LT:
      case FilterOp.LTE: {
        if (Array.isArray(clause.value)) throw new ValidationError(`filter ${op} needs a single value`);
        const target = coerce(clause.value, sample);
        return (row) => {
          const value = row[index];
          if (op === FilterOp.NE) return value === null ? target !== null : compare(value, target) !== 0;
          if (value === null) return op === FilterOp.EQ && target === null;
          const c = compare(value, target);
          if (op === FilterOp.EQ) return c === 0;
          if (op === FilterOp.GT) return c > 0;
          if (op === FilterOp.GTE) return c >= 0;
          if (op === FilterOp.LT) return c < 0;
          return c <= 0;
        };
      }
      default:
        throw new ValidationError(`filter: unknown op "${String(op)}" (use ${Object.values(FilterOp).join(' ')})`);
    }
  });
  return (row) => tests.every((test) => test(row));
}

/** Hash join on `on` pairs; right columns become `<table>.<col>`. Left rows without a match are kept (left join). */
export function joinFrames(left: QueryFrame, right: QueryFrame, rightName: string, on: [string, string][]): QueryFrame {
  if (!Array.isArray(on) || on.length === 0) throw new ValidationError('join.on needs at least one [leftColumn, rightColumn] pair');
  const leftKeys = on.map(([l]) => resolve(left, l, 'join.on (left)'));
  const rightKeys = on.map(([, r]) => resolve(right, r, `join.on (${rightName})`));
  const index = new Map<string, CellValue[][]>();
  for (const row of right.rows) {
    const key = rightKeys.map((k) => String(row[k])).join('\u0001');
    index.set(key, [...(index.get(key) ?? []), row]);
  }
  const empty = right.columns.map(() => null);
  const rows: CellValue[][] = [];
  for (const row of left.rows) {
    const matches = index.get(leftKeys.map((k) => String(row[k])).join('\u0001'));
    if (!matches) rows.push([...row, ...empty]);
    else for (const match of matches) rows.push([...row, ...match]);
  }
  return {
    columns: [...left.columns, ...right.columns.map((c) => `${rightName}.${c}`)],
    types: [...left.types, ...right.types],
    rows,
  };
}

function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

type Bucketer = (value: CellValue) => CellValue;

function bucketer(frame: QueryFrame, index: number, clause: GroupByClause, filtered: CellValue[][]): Bucketer {
  const bucket = clause.bucket;
  if (!bucket) return (value) => value;
  const type = frame.types[index];
  if (typeof bucket === 'string' && bucket.startsWith(BINS_PREFIX)) {
    if (!NUMERIC_TYPES.has(type)) throw new ValidationError(`bucket ${bucket} needs a numeric column ("${clause.col}" is ${type})`);
    const bins = Number(bucket.slice(BINS_PREFIX.length));
    if (!Number.isInteger(bins) || bins < 1 || bins > MAX_BINS) throw new ValidationError(`bucket bins:<n> needs 1 ≤ n ≤ ${MAX_BINS}`);
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const row of filtered) {
      const v = row[index];
      if (typeof v === 'number') {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    const width = (max - min) / bins || 1;
    return (value) => {
      if (typeof value !== 'number') return null;
      const i = Math.min(bins - 1, Math.floor((value - min) / width));
      return `${round(min + i * width, 4)}–${round(i === bins - 1 ? max : min + (i + 1) * width, 4)}`;
    };
  }
  if (!DATE_TYPES.has(type)) throw new ValidationError(`bucket "${bucket}" needs a date column ("${clause.col}" is ${type})`);
  return (value) => {
    if (typeof value !== 'string') return null;
    const year = value.slice(0, 4);
    const month = value.slice(5, 7);
    switch (bucket) {
      case DateBucket.DAY: return value.slice(0, 10);
      case DateBucket.WEEK: return isoWeek(new Date(`${value.slice(0, 10)}T00:00:00Z`));
      case DateBucket.MONTH: return `${year}-${month}`;
      case DateBucket.QUARTER: return `${year}-Q${Math.ceil(Number(month) / 3)}`;
      case DateBucket.YEAR: return year;
      default: throw new ValidationError(`unknown bucket "${String(bucket)}" (day week month quarter year bins:<n>)`);
    }
  };
}

interface MetricPlan {
  fn: AggregateFn;
  index: number;
  name: string;
}

function planMetrics(frame: QueryFrame, metrics: MetricClause[] | undefined): MetricPlan[] {
  const list = metrics?.length ? metrics : [{ fn: AggregateFn.COUNT }];
  return list.map((metric) => {
    if (!Object.values(AggregateFn).includes(metric.fn)) throw new ValidationError(`metrics: unknown fn "${String(metric.fn)}" (${Object.values(AggregateFn).join(' ')})`);
    if (metric.fn === AggregateFn.COUNT && !metric.col) return { fn: metric.fn, index: -1, name: metric.as ?? 'count' };
    const index = resolve(frame, metric.col, `metric ${metric.fn}`);
    const needsNumber = ![AggregateFn.COUNT, AggregateFn.COUNT_DISTINCT, AggregateFn.MIN, AggregateFn.MAX].includes(metric.fn);
    if (needsNumber && !NUMERIC_TYPES.has(frame.types[index])) {
      throw new ValidationError(`metric ${metric.fn}("${metric.col}") needs a numeric column (it is ${frame.types[index]})`);
    }
    return { fn: metric.fn, index, name: metric.as ?? `${metric.fn}_${frame.columns[index]}` };
  });
}

function computeMetric(plan: MetricPlan, rows: CellValue[][]): CellValue {
  if (plan.fn === AggregateFn.COUNT) return plan.index < 0 ? rows.length : rows.filter((r) => r[plan.index] !== null).length;
  const values = rows.map((r) => r[plan.index]).filter((v) => v !== null);
  if (plan.fn === AggregateFn.COUNT_DISTINCT) return new Set(values.map(String)).size;
  if (values.length === 0) return null;
  if (plan.fn === AggregateFn.MIN) return values.reduce((a, b) => (compare(a, b) <= 0 ? a : b));
  if (plan.fn === AggregateFn.MAX) return values.reduce((a, b) => (compare(a, b) >= 0 ? a : b));
  const numbers = values as number[];
  if (plan.fn === AggregateFn.SUM) return round(numbers.reduce((a, b) => a + b, 0), 6);
  if (plan.fn === AggregateFn.AVG) return round(numbers.reduce((a, b) => a + b, 0) / numbers.length, 6);
  if (plan.fn === AggregateFn.STD) {
    const m = new RunningMoments();
    for (const x of numbers) m.push(x);
    return round(m.std, 6);
  }
  const sorted = [...numbers].sort((a, b) => a - b);
  return round(quantileSorted(sorted, plan.fn === AggregateFn.MEDIAN ? 0.5 : 0.9), 6);
}

/**
 * Runs the DSL (03 §1.1) over in-memory IR rows: validated against the column names, groups capped at
 * DATASET_QUERY_MAX_GROUPS (error, not a silent cut), result rows capped at DATASET_QUERY_MAX_ROWS (`truncated`).
 */
export function runAggregate(frame: QueryFrame, spec: AggregateSpec, limits: QueryLimits): AggregateResult {
  const test = compileFilter(frame, spec.filter);
  const filtered = frame.rows.filter(test);
  const groups = (spec.groupBy ?? []).map((clause) => {
    const index = resolve(frame, clause.col, 'group_by');
    return { index, name: clause.bucket ? `${frame.columns[index]}_${String(clause.bucket).replace(':', '')}` : frame.columns[index], bucket: bucketer(frame, index, clause, filtered) };
  });
  const metrics = planMetrics(frame, spec.metrics);
  const buckets = new Map<string, { key: CellValue[]; rows: CellValue[][] }>();
  for (const row of filtered) {
    const key = groups.map((g) => g.bucket(row[g.index]));
    const id = key.map((v) => (v === null ? '\u0000' : String(v))).join('\u0001');
    let entry = buckets.get(id);
    if (!entry) {
      if (buckets.size >= limits.maxGroups) {
        throw new ValidationError(`more than ${limits.maxGroups} groups (DATASET_QUERY_MAX_GROUPS): group by fewer / coarser columns or add a filter`);
      }
      entry = { key, rows: [] };
      buckets.set(id, entry);
    }
    entry.rows.push(row);
  }
  if (groups.length === 0 && buckets.size === 0) buckets.set('', { key: [], rows: [] });
  const columns = [...groups.map((g) => g.name), ...metrics.map((m) => m.name)];
  let rows = [...buckets.values()].map((entry) => [...entry.key, ...metrics.map((m) => computeMetric(m, entry.rows))]);

  const sort = spec.sort?.length ? spec.sort : groups.length ? groups.map((g) => ({ by: g.name, dir: SortDirection.ASC })) : [];
  const sortPlan = sort.map((clause) => {
    const index = columns.indexOf(clause.by);
    if (index < 0) throw new ValidationError(`sort: unknown column "${clause.by}" (result columns: ${columns.join(', ')})`);
    return { index, dir: clause.dir === SortDirection.DESC ? -1 : 1 };
  });
  rows.sort((a, b) => {
    for (const { index, dir } of sortPlan) {
      const c = compare(a[index], b[index]);
      if (c !== 0) return c * dir;
    }
    return 0;
  });
  const groupCount = rows.length;
  const limit = Math.max(1, Math.min(spec.limit ?? limits.maxRows, limits.maxRows));
  const truncated = rows.length > limit;
  rows = rows.slice(0, limit);
  return { columns, rows, groupCount, matchedRows: filtered.length, truncated };
}

/** Column index in the table, for callers outside the DSL. */
export function requireColumn(table: DatasetTable, name: string): number {
  const index = columnIndex(table, name);
  if (index < 0) throw new ValidationError(`unknown column "${name}" in table "${table.name}"`);
  return index;
}
