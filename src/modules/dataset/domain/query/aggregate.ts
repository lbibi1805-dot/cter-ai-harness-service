import { ValidationError } from '../../../../shared/errors';
import { QUANTILE_SAMPLE_VALUES } from '../constants/dataset.constants';
import { AggregateFn, ColumnType, DateBucket, FilterOp, SortDirection } from '../enums/dataset.enums';
import type { CellValue, DatasetTable, TableHandle } from '../interfaces/dataset.interface';
import type { AggregateResult, AggregateSpec, FilterClause, GroupByClause, MetricClause, QueryFrame, QueryLimits, RowVisitor } from '../interfaces/query.interface';
import { asHandle, chunkText, chunkValue } from '../ir/columnChunk';
import { DATE_TYPES, NUMERIC_TYPES } from '../stats/profiler';
import { NumberReservoir } from '../stats/sketches';
import { RunningMoments, quantileSorted, round } from '../stats/statistics';
import { columnIndex } from '../structure/datasetTable';

const BINS_PREFIX = 'bins:';
const MAX_BINS = 100;
/** A join loads its right table into a hash map: bounded so a join never holds a 1M-row table. */
export const MAX_JOIN_RIGHT_ROWS = 200_000;
const QUANTILE_SEED = 7;

export type { QueryFrame } from '../interfaces/query.interface';

/** Table (chunks or in memory) → query frame: rows are read chunk by chunk into one reused array. */
export function frameOf(input: TableHandle | DatasetTable): QueryFrame {
  const handle = asHandle(input);
  const width = handle.columns.length;
  return {
    columns: handle.columns.map((c) => c.name),
    types: handle.columns.map((c) => c.type),
    rowCount: handle.rowCount,
    async scan(visit: RowVisitor) {
      const row: CellValue[] = new Array(width).fill(null);
      for await (const chunk of handle.chunks()) {
        let r = 0;
        const text = (column: number) => chunkText(chunk, column, r);
        for (; r < chunk.length; r++) {
          for (let c = 0; c < width; c++) row[c] = chunkValue(chunk, c, r);
          if (visit(row, text) === false) return;
        }
      }
    },
  };
}

function resolve(frame: QueryFrame, name: unknown, role: string): number {
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError(`${role}: column name is required`);
  let index = frame.columns.indexOf(name);
  if (index < 0) index = frame.columns.findIndex((c) => c.toLowerCase() === name.toLowerCase());
  if (index < 0) throw new ValidationError(`${role}: unknown column "${name}". Columns: ${frame.columns.slice(0, 40).join(', ')}`);
  return index;
}

export function compare(a: CellValue, b: CellValue): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
}

/** Filter values come from the model as JSON: numbers may arrive as text. Coerced by the column type. */
function coerce(value: unknown, type: ColumnType): CellValue {
  if (value === null || value === undefined) return null;
  if (NUMERIC_TYPES.has(type) && typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  if (type === ColumnType.BOOLEAN && typeof value === 'string') return value.toLowerCase() === 'true';
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  return String(value);
}

export type RowTest = (row: CellValue[]) => boolean;

export function compileFilter(frame: QueryFrame, filters: FilterClause[] | undefined): RowTest {
  if (!filters?.length) return () => true;
  if (!Array.isArray(filters)) throw new ValidationError('filter must be an array');
  const tests = filters.map((clause): RowTest => {
    const index = resolve(frame, clause.col, 'filter');
    const op = clause.op;
    const type = frame.types[index];
    const list = () => {
      if (!Array.isArray(clause.value)) throw new ValidationError(`filter ${op} on "${clause.col}" needs an array value`);
      return clause.value.map((v) => coerce(v, type));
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
        const target = coerce(clause.value, type);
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

/**
 * Hash join on `on` pairs; right columns become `<table>.<col>`. Left rows without a match are kept (left join).
 * The right table (≤ MAX_JOIN_RIGHT_ROWS rows) is loaded when the joined frame is first scanned; the left one streams.
 */
export function joinFrames(left: QueryFrame, right: QueryFrame, rightName: string, on: [string, string][]): QueryFrame {
  if (!Array.isArray(on) || on.length === 0) throw new ValidationError('join.on needs at least one [leftColumn, rightColumn] pair');
  const leftKeys = on.map(([l]) => resolve(left, l, 'join.on (left)'));
  const rightKeys = on.map(([, r]) => resolve(right, r, `join.on (${rightName})`));
  if (right.rowCount > MAX_JOIN_RIGHT_ROWS) {
    throw new ValidationError(`join: "${rightName}" has ${right.rowCount} rows (> ${MAX_JOIN_RIGHT_ROWS}) — join the other way round (big table on the left) or aggregate it first`);
  }
  let index: Map<string, CellValue[][]> | null = null;
  const load = async () => {
    const map = new Map<string, CellValue[][]>();
    await right.scan((row) => {
      const key = rightKeys.map((k) => String(row[k])).join('\u0001');
      const list = map.get(key);
      if (list) list.push([...row]);
      else map.set(key, [[...row]]);
    });
    return map;
  };
  const empty = right.columns.map(() => null);
  const width = left.columns.length + right.columns.length;
  return {
    columns: [...left.columns, ...right.columns.map((c) => `${rightName}.${c}`)],
    types: [...left.types, ...right.types],
    rowCount: left.rowCount,
    async scan(visit: RowVisitor) {
      index ??= await load();
      const map = index;
      const joined: CellValue[] = new Array(width).fill(null);
      const leftWidth = left.columns.length;
      let leftText: (column: number) => string | null = () => null;
      let match: CellValue[] = empty;
      const text = (column: number) => (column < leftWidth ? leftText(column) : (match[column - leftWidth] === null ? null : String(match[column - leftWidth])));
      await left.scan((row, t) => {
        leftText = t;
        for (let c = 0; c < leftWidth; c++) joined[c] = row[c];
        const matches = map.get(leftKeys.map((k) => String(row[k])).join('\u0001'));
        for (const m of matches ?? [empty]) {
          match = m;
          for (let c = 0; c < m.length; c++) joined[leftWidth + c] = m[c];
          if (visit(joined, text) === false) return false;
        }
        return undefined;
      });
    },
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

interface BinsPlan {
  index: number;
  bins: number;
  min: number;
  max: number;
}

function binsOf(frame: QueryFrame, index: number, clause: GroupByClause): number | null {
  const bucket = clause.bucket;
  if (typeof bucket !== 'string' || !bucket.startsWith(BINS_PREFIX)) return null;
  const type = frame.types[index];
  if (!NUMERIC_TYPES.has(type)) throw new ValidationError(`bucket ${bucket} needs a numeric column ("${clause.col}" is ${type})`);
  const bins = Number(bucket.slice(BINS_PREFIX.length));
  if (!Number.isInteger(bins) || bins < 1 || bins > MAX_BINS) throw new ValidationError(`bucket bins:<n> needs 1 ≤ n ≤ ${MAX_BINS}`);
  return bins;
}

function binBucketer(plan: BinsPlan): Bucketer {
  const { bins, min, max } = plan;
  const width = (max - min) / bins || 1;
  return (value) => {
    if (typeof value !== 'number') return null;
    const i = Math.min(bins - 1, Math.floor((value - min) / width));
    return `${round(min + i * width, 4)}–${round(i === bins - 1 ? max : min + (i + 1) * width, 4)}`;
  };
}

function dateBucketer(frame: QueryFrame, index: number, clause: GroupByClause): Bucketer {
  const bucket = clause.bucket;
  if (!bucket) return (value) => value;
  const type = frame.types[index];
  if (!DATE_TYPES.has(type)) throw new ValidationError(`bucket "${bucket}" needs a date column ("${clause.col}" is ${type})`);
  if (!Object.values(DateBucket).includes(bucket as DateBucket)) throw new ValidationError(`unknown bucket "${String(bucket)}" (day week month quarter year bins:<n>)`);
  return (value) => {
    if (typeof value !== 'string') return null;
    const year = value.slice(0, 4);
    const month = value.slice(5, 7);
    switch (bucket) {
      case DateBucket.DAY: return value.slice(0, 10);
      case DateBucket.WEEK: return isoWeek(new Date(`${value.slice(0, 10)}T00:00:00Z`));
      case DateBucket.MONTH: return `${year}-${month}`;
      case DateBucket.QUARTER: return `${year}-Q${Math.ceil(Number(month) / 3)}`;
      default: return year;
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

/** Running value of one metric in one group (06 §2.3): no group keeps its rows. */
class MetricAccumulator {
  private rows = 0;
  private count = 0;
  private sum = 0;
  private best: CellValue = null;
  private distinct: Set<string> | null = null;
  private moments: RunningMoments | null = null;
  private values: NumberReservoir | null = null;

  constructor(private readonly plan: MetricPlan) {
    if (plan.fn === AggregateFn.COUNT_DISTINCT) this.distinct = new Set();
    if (plan.fn === AggregateFn.STD) this.moments = new RunningMoments();
    if (plan.fn === AggregateFn.MEDIAN || plan.fn === AggregateFn.P90) this.values = new NumberReservoir(QUANTILE_SAMPLE_VALUES, QUANTILE_SEED);
  }

  push(row: CellValue[]): void {
    this.rows++;
    if (this.plan.index < 0) return;
    const value = row[this.plan.index];
    if (value === null) return;
    this.count++;
    switch (this.plan.fn) {
      case AggregateFn.COUNT_DISTINCT: this.distinct!.add(String(value)); break;
      case AggregateFn.MIN: if (this.count === 1 || compare(value, this.best) < 0) this.best = value; break;
      case AggregateFn.MAX: if (this.count === 1 || compare(value, this.best) > 0) this.best = value; break;
      case AggregateFn.SUM:
      case AggregateFn.AVG: this.sum += value as number; break;
      case AggregateFn.STD: this.moments!.push(value as number); break;
      case AggregateFn.MEDIAN:
      case AggregateFn.P90: this.values!.offer(value as number); break;
      default: break;
    }
  }

  get approximate(): boolean {
    return this.values !== null && !this.values.exact;
  }

  result(): CellValue {
    const fn = this.plan.fn;
    if (fn === AggregateFn.COUNT) return this.plan.index < 0 ? this.rows : this.count;
    if (fn === AggregateFn.COUNT_DISTINCT) return this.distinct!.size;
    if (this.count === 0) return null;
    if (fn === AggregateFn.MIN || fn === AggregateFn.MAX) return this.best;
    if (fn === AggregateFn.SUM) return round(this.sum, 6);
    if (fn === AggregateFn.AVG) return round(this.sum / this.count, 6);
    if (fn === AggregateFn.STD) return round(this.moments!.std, 6);
    return round(quantileSorted(this.values!.sorted(), fn === AggregateFn.MEDIAN ? 0.5 : 0.9), 6);
  }
}

/**
 * Runs the DSL (03 §1.1) over the table chunk by chunk (06 §2.3): validated against the column names, groups
 * capped at DATASET_QUERY_MAX_GROUPS (error, not a silent cut), result rows capped at DATASET_QUERY_MAX_ROWS
 * (`truncated`). Memory: one accumulator per group × metric.
 */
export async function runAggregate(frame: QueryFrame, spec: AggregateSpec, limits: QueryLimits): Promise<AggregateResult> {
  const test = compileFilter(frame, spec.filter);
  const clauses = (spec.groupBy ?? []).map((clause) => {
    const index = resolve(frame, clause.col, 'group_by');
    return { clause, index, bins: binsOf(frame, index, clause), name: clause.bucket ? `${frame.columns[index]}_${String(clause.bucket).replace(':', '')}` : frame.columns[index] };
  });
  const metrics = planMetrics(frame, spec.metrics);
  const binPlans: BinsPlan[] = clauses.filter((g) => g.bins !== null).map((g) => ({ index: g.index, bins: g.bins!, min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY }));
  if (binPlans.length) {
    await frame.scan((row) => {
      if (!test(row)) return;
      for (const plan of binPlans) {
        const v = row[plan.index];
        if (typeof v !== 'number') continue;
        if (v < plan.min) plan.min = v;
        if (v > plan.max) plan.max = v;
      }
    });
  }
  let nextBin = 0;
  const groups = clauses.map((g) => ({ index: g.index, name: g.name, bucket: g.bins !== null ? binBucketer(binPlans[nextBin++]) : dateBucketer(frame, g.index, g.clause) }));

  const buckets = new Map<string, { key: CellValue[]; metrics: MetricAccumulator[] }>();
  let matched = 0;
  await frame.scan((row) => {
    if (!test(row)) return;
    matched++;
    const key = groups.map((g) => g.bucket(row[g.index]));
    const id = key.map((v) => (v === null ? '\u0000' : String(v))).join('\u0001');
    let entry = buckets.get(id);
    if (!entry) {
      if (buckets.size >= limits.maxGroups) {
        throw new ValidationError(`more than ${limits.maxGroups} groups (DATASET_QUERY_MAX_GROUPS): group by fewer / coarser columns or add a filter`);
      }
      entry = { key, metrics: metrics.map((m) => new MetricAccumulator(m)) };
      buckets.set(id, entry);
    }
    for (const m of entry.metrics) m.push(row);
  });
  if (groups.length === 0 && buckets.size === 0) buckets.set('', { key: [], metrics: metrics.map((m) => new MetricAccumulator(m)) });
  const columns = [...groups.map((g) => g.name), ...metrics.map((m) => m.name)];
  const approximate = new Set<string>();
  let rows = [...buckets.values()].map((entry) => [...entry.key, ...entry.metrics.map((m, i) => {
    if (m.approximate) approximate.add(metrics[i].name);
    return m.result();
  })]);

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
  return { columns, rows, groupCount, matchedRows: matched, truncated, ...(approximate.size ? { approximate: [...approximate] } : {}) };
}

/** Column index in the table, for callers outside the DSL. */
export function requireColumn(table: { name: string; columns: DatasetTable['columns'] }, name: string): number {
  const index = columnIndex(table, name);
  if (index < 0) throw new ValidationError(`unknown column "${name}" in table "${table.name}"`);
  return index;
}
