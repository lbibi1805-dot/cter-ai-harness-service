import { ValidationError } from '../../../../shared/errors';
import { QUANTILE_SAMPLE_VALUES } from '../constants/dataset.constants';
import { ChartKind, SampleMode } from '../enums/dataset.enums';
import type { CellValue, DatasetRow, DatasetTable, TableHandle } from '../interfaces/dataset.interface';
import type { BoxStats, ChartData, ChartSeries, ChartSpec, QueryLimits, SampleSpec } from '../interfaces/query.interface';
import { asHandle } from '../ir/columnChunk';
import { NUMERIC_TYPES } from '../stats/profiler';
import { NumberReservoir } from '../stats/sketches';
import { histogram, quantileSorted, round, sampleIndices } from '../stats/statistics';
import { compileFilter, frameOf, requireColumn, runAggregate } from './aggregate';

export const MAX_SAMPLE_ROWS = 50;
const MAX_SCATTER_POINTS = 2_000;
const MAX_BOXES = 12;
const MAX_BOX_OUTLIERS = 50;
const SAMPLE_SEED = 11;

function numericColumn(table: TableHandle, name: string | undefined, role: string): number {
  if (!name) throw new ValidationError(`${role}: "column" is required`);
  const index = requireColumn(table, name);
  if (!NUMERIC_TYPES.has(table.columns[index].type)) throw new ValidationError(`${role}: "${name}" is ${table.columns[index].type}, not numeric`);
  return index;
}

function rowOf(row: CellValue[], text: (column: number) => string | null): DatasetRow {
  return { v: [...row], o: row.map((_, c) => text(c)) };
}

/**
 * Rows shown to the model (original text): head, a seeded random sample, or the IQR outliers of one column.
 * Streams the chunks (random / outliers make two passes) and keeps at most `n` rows.
 */
export async function sampleRows(input: TableHandle | DatasetTable, spec: SampleSpec, seed: number): Promise<DatasetRow[]> {
  const table = asHandle(input);
  const n = Math.max(1, Math.min(spec.n || 10, MAX_SAMPLE_ROWS));
  const frame = frameOf(table);
  const test = compileFilter(frame, spec.filter);
  const picked: DatasetRow[] = [];
  if (spec.mode === SampleMode.RANDOM) {
    let matched = 0;
    await frame.scan((row) => {
      if (test(row)) matched++;
    });
    const wanted = sampleIndices(matched, n, seed);
    let k = 0;
    let i = 0;
    await frame.scan((row, text) => {
      if (!test(row)) return undefined;
      if (wanted[k] === i++) {
        picked.push(rowOf(row, text));
        k++;
      }
      return k < wanted.length;
    });
    return picked;
  }
  if (spec.mode === SampleMode.OUTLIERS) {
    const index = numericColumn(table, spec.column, 'sample outliers');
    const values = new NumberReservoir(QUANTILE_SAMPLE_VALUES, SAMPLE_SEED);
    await frame.scan((row) => {
      if (test(row) && typeof row[index] === 'number') values.offer(row[index] as number);
    });
    const sorted = values.sorted();
    const q1 = quantileSorted(sorted, 0.25);
    const q3 = quantileSorted(sorted, 0.75);
    const iqr = q3 - q1;
    const centre = (q1 + q3) / 2;
    // Top n by distance from the centre; equal distances keep file order (stable, like a sort).
    const top: { distance: number; row: DatasetRow }[] = [];
    await frame.scan((row, text) => {
      const v = row[index];
      if (!test(row) || typeof v !== 'number' || !(v < q1 - 1.5 * iqr || v > q3 + 1.5 * iqr)) return;
      const distance = Math.abs(v - centre);
      if (top.length === n && distance <= top[top.length - 1].distance) return;
      let at = top.length;
      while (at > 0 && top[at - 1].distance < distance) at--;
      top.splice(at, 0, { distance, row: rowOf(row, text) });
      if (top.length > n) top.pop();
    });
    return top.map((t) => t.row);
  }
  await frame.scan((row, text) => {
    if (!test(row)) return undefined;
    picked.push(rowOf(row, text));
    return picked.length < n;
  });
  return picked;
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
export async function buildChartData(input: TableHandle | DatasetTable, spec: ChartSpec, limits: QueryLimits, seed: number): Promise<ChartData> {
  const table = asHandle(input);
  const frame = frameOf(table);
  const test = compileFilter(frame, spec.filter);
  switch (spec.kind) {
    case ChartKind.HISTOGRAM: {
      const index = numericColumn(table, spec.column, 'histogram');
      const sample = new NumberReservoir(QUANTILE_SAMPLE_VALUES, SAMPLE_SEED);
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      await frame.scan((row) => {
        const v = row[index];
        if (!test(row) || typeof v !== 'number') return;
        sample.offer(v);
        if (v < min) min = v;
        if (v > max) max = v;
      });
      let bins = histogram(sample.sorted());
      if (!sample.exact && bins.length > 1) {
        // Bin count from the sample (Freedman–Diaconis), edges from the true min / max, counts over every row.
        const width = (max - min) / bins.length;
        const counts = new Array<number>(bins.length).fill(0);
        await frame.scan((row) => {
          const v = row[index];
          if (test(row) && typeof v === 'number') counts[Math.min(bins.length - 1, Math.floor((v - min) / width))]++;
        });
        bins = counts.map((count, i) => ({ from: min + i * width, to: i === counts.length - 1 ? max : min + (i + 1) * width, count }));
      } else if (!sample.exact) bins = [{ from: min, to: max, count: sample.seen }];
      return {
        kind: spec.kind, title: spec.title ?? `Phân bố ${table.columns[index].name}`, xLabel: table.columns[index].name, yLabel: 'Số dòng',
        categories: bins.map((b) => `${round(b.from, 2)}`),
        series: [{ name: table.columns[index].name, points: bins.map((b) => ({ x: round((b.from + b.to) / 2, 4), y: b.count })) }],
      };
    }
    case ChartKind.SCATTER: {
      const x = numericColumn(table, spec.column, 'scatter x');
      const y = numericColumn(table, spec.y, 'scatter y');
      const isPair = (row: CellValue[]) => test(row) && typeof row[x] === 'number' && typeof row[y] === 'number';
      let pairs = 0;
      await frame.scan((row) => {
        if (isPair(row)) pairs++;
      });
      const wanted = sampleIndices(pairs, MAX_SCATTER_POINTS, seed);
      const points: { x: number; y: number }[] = [];
      let k = 0;
      let i = 0;
      await frame.scan((row) => {
        if (!isPair(row)) return undefined;
        if (wanted[k] === i++) {
          points.push({ x: row[x] as number, y: row[y] as number });
          k++;
        }
        return k < wanted.length;
      });
      return {
        kind: spec.kind, title: spec.title ?? `${table.columns[y].name} theo ${table.columns[x].name}`, xLabel: table.columns[x].name, yLabel: table.columns[y].name,
        series: [{ name: `${table.columns[y].name}`, points }],
      };
    }
    case ChartKind.BOX: {
      const index = numericColumn(table, spec.column, 'box');
      const groups = new Map<string, NumberReservoir>();
      const groupIndex = spec.groupBy ? requireColumn(table, spec.groupBy) : -1;
      await frame.scan((row) => {
        const value = row[index];
        if (!test(row) || typeof value !== 'number') return;
        const label = groupIndex >= 0 ? String(row[groupIndex] ?? '(trống)') : table.columns[index].name;
        let group = groups.get(label);
        if (!group) {
          if (groups.size >= limits.maxGroups) throw new ValidationError(`box: more than ${limits.maxGroups} groups (DATASET_QUERY_MAX_GROUPS)`);
          group = new NumberReservoir(QUANTILE_SAMPLE_VALUES, SAMPLE_SEED);
          groups.set(label, group);
        }
        group.offer(value);
      });
      const boxes = [...groups.entries()].sort((a, b) => b[1].seen - a[1].seen).slice(0, MAX_BOXES).map(([label, values]) => boxOf(label, values.values));
      return { kind: spec.kind, title: spec.title ?? `Phân bố ${table.columns[index].name}`, xLabel: spec.groupBy ?? '', yLabel: table.columns[index].name, series: [], boxes };
    }
    case ChartKind.BAR:
    case ChartKind.LINE: {
      if (!spec.aggregate) throw new ValidationError(`${spec.kind} chart needs "aggregate" (group_by + metrics)`);
      const result = await runAggregate(frame, { ...spec.aggregate, table: table.name, ...(spec.filter ? { filter: [...(spec.aggregate.filter ?? []), ...spec.filter] } : {}) }, limits);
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
