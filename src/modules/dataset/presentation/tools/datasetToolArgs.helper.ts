import { InvalidToolArgumentsError } from '../../../agent/domain';
import {
  AggregateFn,
  QUANTILE_SAMPLE_VALUES,
  ChartKind,
  FilterOp,
  SampleMode,
  SortDirection,
  mdCell,
  originalText,
  type AggregateResult,
  type AggregateSpec,
  type CellValue,
  type DatasetRow,
  type ColumnMeta,
  type FilterClause,
  type GroupByClause,
  type JoinClause,
  type MetricClause,
  type SortClause,
} from '../../domain';

type Args = Record<string, unknown>;

export function optionalString(args: Args, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function list(args: Args, key: string): unknown[] {
  const value = args[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new InvalidToolArgumentsError(`"${key}" must be an array`);
  return value;
}

function object(value: unknown, role: string): Args {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InvalidToolArgumentsError(`${role} must be an object`);
  return value as Args;
}

function oneOf<E extends string>(values: Record<string, E>, raw: unknown, role: string, fallback?: E): E {
  if ((raw === undefined || raw === null) && fallback !== undefined) return fallback;
  const match = Object.values(values).find((v) => v === raw || (typeof raw === 'string' && v === raw.toLowerCase()));
  if (!match) throw new InvalidToolArgumentsError(`${role} must be one of ${Object.values(values).join(', ')}`);
  return match;
}

export function parseFilters(args: Args, key = 'filter'): FilterClause[] {
  return list(args, key).map((raw, i) => {
    const clause = object(raw, `${key}[${i}]`);
    return { col: String(clause.col ?? ''), op: oneOf(FilterOp, clause.op, `${key}[${i}].op`), ...(clause.value !== undefined ? { value: clause.value as CellValue | CellValue[] } : {}) };
  });
}

/** `dataset_aggregate` arguments (snake_case DSL of 03 §1.1) → AggregateSpec. */
export function parseAggregate(args: Args): AggregateSpec {
  const table = optionalString(args, 'table');
  if (!table) throw new InvalidToolArgumentsError('"table" is required');
  const groupBy: GroupByClause[] = list(args, 'group_by').map((raw, i) => {
    const clause = typeof raw === 'string' ? { col: raw } : object(raw, `group_by[${i}]`);
    return { col: String(clause.col ?? ''), ...(clause.bucket !== undefined ? { bucket: String(clause.bucket) } : {}) };
  });
  const metrics: MetricClause[] = list(args, 'metrics').map((raw, i) => {
    const clause = object(raw, `metrics[${i}]`);
    return { fn: oneOf(AggregateFn, clause.fn, `metrics[${i}].fn`), ...(clause.col ? { col: String(clause.col) } : {}), ...(clause.as ? { as: String(clause.as) } : {}) };
  });
  const sort: SortClause[] = list(args, 'sort').map((raw, i) => {
    const clause = object(raw, `sort[${i}]`);
    return { by: String(clause.by ?? ''), dir: oneOf(SortDirection, clause.dir, `sort[${i}].dir`, SortDirection.ASC) };
  });
  let join: JoinClause | undefined;
  if (args.join !== undefined) {
    const raw = object(args.join, 'join');
    const on = Array.isArray(raw.on) ? raw.on.map((pair) => {
      if (!Array.isArray(pair) || pair.length !== 2) throw new InvalidToolArgumentsError('join.on must be [[leftColumn, rightColumn]]');
      return [String(pair[0]), String(pair[1])] as [string, string];
    }) : [];
    join = { table: String(raw.table ?? ''), on };
  }
  return {
    table,
    filter: parseFilters(args),
    ...(groupBy.length ? { groupBy } : {}),
    ...(metrics.length ? { metrics } : {}),
    ...(sort.length ? { sort } : {}),
    ...(join ? { join } : {}),
    ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
  };
}

export function parseChartKind(raw: unknown): ChartKind {
  return oneOf(ChartKind, raw, 'kind');
}

export function parseSampleMode(raw: unknown): SampleMode {
  return oneOf(SampleMode, raw, 'mode', SampleMode.HEAD);
}

function cell(value: CellValue | string | null): string {
  if (value === null || value === undefined) return '∅';
  return mdCell(String(value), 50);
}

export function aggregateMarkdown(result: AggregateResult): string {
  const head = `| ${result.columns.map((c) => mdCell(c, 40)).join(' | ')} |\n|${result.columns.map(() => '---').join('|')}|`;
  const rows = result.rows.map((row) => `| ${row.map((v) => cell(typeof v === 'number' ? Number(v.toFixed(6)) : v)).join(' | ')} |`);
  const approximate = result.approximate?.length ? ` · ${result.approximate.join(', ')} ước lượng trên mẫu ${QUANTILE_SAMPLE_VALUES.toLocaleString('en-US')} giá trị/nhóm` : '';
  const footer = `\n\n${result.matchedRows} dòng khớp bộ lọc · ${result.groupCount} nhóm${result.truncated ? ` · chỉ hiện ${result.rows.length} (DATASET_QUERY_MAX_ROWS / limit)` : ''}${approximate}`;
  return `${head}\n${rows.join('\n')}${footer}`;
}

export function rowsMarkdown(table: { columns: readonly ColumnMeta[] }, rows: DatasetRow[]): string {
  const columns = table.columns.slice(0, 30);
  const head = `| ${columns.map((c) => mdCell(c.name, 30)).join(' | ')} |\n|${columns.map(() => '---').join('|')}|`;
  return `${head}\n${rows.map((row) => `| ${columns.map((_, i) => cell(originalText(row, i))).join(' | ')} |`).join('\n')}`;
}
