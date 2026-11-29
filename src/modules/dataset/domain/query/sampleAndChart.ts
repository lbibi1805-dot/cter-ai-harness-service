import { ValidationError } from '../../../../shared/errors';
import { ChartKind, SampleMode } from '../enums/dataset.enums';
import type { DatasetRow, DatasetTable } from '../interfaces/dataset.interface';
import type { BoxStats, ChartData, ChartSeries, ChartSpec, QueryLimits, SampleSpec } from '../interfaces/query.interface';
import { NUMERIC_TYPES } from '../stats/profiler';
import { histogram, quantileSorted, round, sampleIndices } from '../stats/statistics';
import { compileFilter, frameOf, requireColumn, runAggregate } from './aggregate';

export const MAX_SAMPLE_ROWS = 50;
const MAX_SCATTER_POINTS = 2_000;
const MAX_BOXES = 12;
const MAX_BOX_OUTLIERS = 50;

function numericColumn(table: DatasetTable, name: string | undefined, role: string): number {
  if (!name) throw new ValidationError(`${role}: "column" is required`);
  const index = requireColumn(table, name);
  if (!NUMERIC_TYPES.has(table.columns[index].type)) throw new ValidationError(`${role}: "${name}" is ${table.columns[index].type}, not numeric`);
  return index;
}

/** Rows shown to the model (original text): head, a seeded random sample, or the IQR outliers of one column. */
export function sampleRows(table: DatasetTable, spec: SampleSpec, seed: number): DatasetRow[] {
  const n = Math.max(1, Math.min(spec.n || 10, MAX_SAMPLE_ROWS));
  const test = compileFilter(frameOf(table), spec.filter);
  const rows = spec.filter?.length ? table.rows.filter((row) => test(row.v)) : table.rows;
  if (spec.mode === SampleMode.RANDOM) return sampleIndices(rows.length, n, seed).map((i) => rows[i]);
  if (spec.mode === SampleMode.OUTLIERS) {
    const index = numericColumn(table, spec.column, 'sample outliers');
    const values = rows.map((r) => r.v[index]).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
    const q1 = quantileSorted(values, 0.25);
    const q3 = quantileSorted(values, 0.75);
    const iqr = q3 - q1;
    const out = rows.filter((r) => typeof r.v[index] === 'number' && ((r.v[index] as number) < q1 - 1.5 * iqr || (r.v[index] as number) > q3 + 1.5 * iqr));
    return out.sort((a, b) => Math.abs((b.v[index] as number) - (q1 + q3) / 2) - Math.abs((a.v[index] as number) - (q1 + q3) / 2)).slice(0, n);
  }
  return rows.slice(0, n);
}

function boxOf(label: string, values: number[]): BoxStats {
  const sorted = [...values].sort((a, b) => a - b);
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;
  const inside = sorted.filter((x) => x >= q1 - 1.5 * iqr && x <= q3 + 1.5 * iqr);
  return {
    label, q1: round(q1, 6), median: round(quantileSorted(sorted, 0.5), 6), q3: round(q3, 6),
    min: round(inside[0] ?? sorted[0], 6), max: round(inside[inside.length - 1] ?? sorted[sorted.length - 1], 6),
    outliers: sorted.filter((x) => x < q1 - 1.5 * iqr || x > q3 + 1.5 * iqr).slice(0, MAX_BOX_OUTLIERS),
  };
}

/** Chart spec → the exact numbers to draw (03 §1 `dataset_chart`); the renderer never computes anything. */
export function buildChartData(table: DatasetTable, spec: ChartSpec, limits: QueryLimits, seed: number): ChartData {
  const frame = frameOf(table);
  const test = compileFilter(frame, spec.filter);
  const rows = spec.filter?.length ? table.rows.filter((row) => test(row.v)) : table.rows;
  switch (spec.kind) {
    case ChartKind.HISTOGRAM: {
      const index = numericColumn(table, spec.column, 'histogram');
      const values = rows.map((r) => r.v[index]).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
      const bins = histogram(values);
      return {
        kind: spec.kind, title: spec.title ?? `Phân bố ${table.columns[index].name}`, xLabel: table.columns[index].name, yLabel: 'Số dòng',
        categories: bins.map((b) => `${round(b.from, 2)}`),
        series: [{ name: table.columns[index].name, points: bins.map((b) => ({ x: round((b.from + b.to) / 2, 4), y: b.count })) }],
      };
    }
    case ChartKind.SCATTER: {
      const x = numericColumn(table, spec.column, 'scatter x');
      const y = numericColumn(table, spec.y, 'scatter y');
      const pairs = rows.filter((r) => typeof r.v[x] === 'number' && typeof r.v[y] === 'number');
      const picked = sampleIndices(pairs.length, MAX_SCATTER_POINTS, seed).map((i) => pairs[i]);
      return {
        kind: spec.kind, title: spec.title ?? `${table.columns[y].name} theo ${table.columns[x].name}`, xLabel: table.columns[x].name, yLabel: table.columns[y].name,
        series: [{ name: `${table.columns[y].name}`, points: picked.map((r) => ({ x: r.v[x] as number, y: r.v[y] as number })) }],
      };
    }
    case ChartKind.BOX: {
      const index = numericColumn(table, spec.column, 'box');
      const groups = new Map<string, number[]>();
      const groupIndex = spec.groupBy ? requireColumn(table, spec.groupBy) : -1;
      for (const row of rows) {
        const value = row.v[index];
        if (typeof value !== 'number') continue;
        const label = groupIndex >= 0 ? String(row.v[groupIndex] ?? '(trống)') : table.columns[index].name;
        groups.set(label, [...(groups.get(label) ?? []), value]);
      }
      const boxes = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, MAX_BOXES).map(([label, values]) => boxOf(label, values));
      return { kind: spec.kind, title: spec.title ?? `Phân bố ${table.columns[index].name}`, xLabel: spec.groupBy ?? '', yLabel: table.columns[index].name, series: [], boxes };
    }
    case ChartKind.BAR:
    case ChartKind.LINE: {
      if (!spec.aggregate) throw new ValidationError(`${spec.kind} chart needs "aggregate" (group_by + metrics)`);
      const result = runAggregate(frame, { ...spec.aggregate, table: table.name, ...(spec.filter ? { filter: [...(spec.aggregate.filter ?? []), ...spec.filter] } : {}) }, limits);
      const groupCount = spec.aggregate.groupBy?.length ?? 0;
      if (groupCount < 1) throw new ValidationError(`${spec.kind} chart needs at least one group_by column for the x axis`);
      const series: ChartSeries[] = result.columns.slice(groupCount).map((name, m) => ({
        name,
        points: result.rows.filter((r) => typeof r[groupCount + m] === 'number').map((r) => ({ x: r.slice(0, groupCount).map(String).join(' · '), y: r[groupCount + m] as number })),
      }));
      return { kind: spec.kind, title: spec.title ?? series.map((s) => s.name).join(', '), xLabel: result.columns.slice(0, groupCount).join(' · '), yLabel: series.length === 1 ? series[0].name : '', series };
    }
    default:
      throw new ValidationError(`unknown chart kind "${String(spec.kind)}" (${Object.values(ChartKind).join(' ')})`);
  }
}
