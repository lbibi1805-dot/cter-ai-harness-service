import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  ColumnType,
  RunningMoments,
  WarningCode,
  cramersV,
  histogram,
  pearson,
  profileTable,
  quantileSorted,
  sampleIndices,
  spearman,
  type DatasetTable,
} from '../../../../src/modules/dataset';
import { column, profileOf, profileOptions, readTables } from '../../../support/datasetFixture';

const finite = fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true });

/** U4: the streaming statistics agree with a direct computation. */
describe('statistics (U4, property-based)', () => {
  it('Welford mean / std / min / max match the two-pass formulas', () => {
    fc.assert(fc.property(fc.array(finite, { minLength: 2, maxLength: 200 }), (xs) => {
      const m = new RunningMoments();
      for (const x of xs) m.push(x);
      const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
      const std = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1));
      expect(m.mean).toBeCloseTo(mean, 6);
      expect(m.std).toBeCloseTo(std, 4);
      expect(m.min).toBe(Math.min(...xs));
      expect(m.max).toBe(Math.max(...xs));
    }));
  });

  it('quantiles are within the data and monotone; the median of an odd sample is its middle value', () => {
    fc.assert(fc.property(fc.array(finite, { minLength: 1, maxLength: 200 }), (xs) => {
      const sorted = [...xs].sort((a, b) => a - b);
      const qs = [0, 0.05, 0.25, 0.5, 0.75, 0.95, 1].map((q) => quantileSorted(sorted, q));
      for (let i = 1; i < qs.length; i++) expect(qs[i]).toBeGreaterThanOrEqual(qs[i - 1]);
      // Numeric equality (−0 === +0), not Object.is.
      expect(qs[0] === sorted[0]).toBe(true);
      expect(qs[qs.length - 1] === sorted[sorted.length - 1]).toBe(true);
      if (sorted.length % 2 === 1) expect(qs[3] === sorted[(sorted.length - 1) / 2]).toBe(true);
    }));
  });

  it('histogram bins cover every value exactly once', () => {
    fc.assert(fc.property(fc.array(finite, { minLength: 1, maxLength: 300 }), (xs) => {
      const sorted = [...xs].sort((a, b) => a - b);
      expect(histogram(sorted).reduce((s, b) => s + b.count, 0)).toBe(xs.length);
    }));
  });

  it('pearson / spearman are 1 for a monotone linear relation and symmetric', () => {
    const xs = [1, 2, 3, 4, 5, 6];
    expect(pearson(xs, xs.map((x) => 2 * x + 1))).toBeCloseTo(1, 10);
    expect(spearman(xs, xs.map((x) => x ** 3))).toBeCloseTo(1, 10);
    fc.assert(fc.property(fc.array(fc.tuple(finite, finite), { minLength: 3, maxLength: 50 }), (pairs) => {
      const a = pearson(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
      const b = pearson(pairs.map((p) => p[1]), pairs.map((p) => p[0]));
      if (a !== null && b !== null) expect(a).toBeCloseTo(b, 8);
    }));
    expect(cramersV(['a', 'a', 'b', 'b'], ['x', 'x', 'y', 'y'])).toBeCloseTo(1, 10);
  });

  it('the seeded sample is deterministic and has the requested size', () => {
    expect(sampleIndices(1000, 10, 7)).toEqual(sampleIndices(1000, 10, 7));
    expect(new Set(sampleIndices(1000, 10, 7)).size).toBe(10);
    expect(sampleIndices(5, 10, 7)).toEqual([0, 1, 2, 3, 4]);
  });

  it('a profile does not change when the rows are shuffled (except examples / order-based fields)', async () => {
    const { table } = await profileOf('orders.csv');
    const base = await profileTable(table, profileOptions());
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 1_000_000 }), async (seed) => {
      let state = seed;
      const rows = [...table.rows].sort(() => ((state = (state * 48271) % 2147483647) / 2147483647) - 0.5);
      const shuffled = await profileTable({ ...table, rows } as DatasetTable, profileOptions());
      expect(shuffled.duplicateRows).toBe(base.duplicateRows);
      for (let i = 0; i < base.columns.length; i++) {
        const a = base.columns[i];
        const b = shuffled.columns[i];
        expect([b.nullCount, b.distinct, b.unique]).toEqual([a.nullCount, a.distinct, a.unique]);
        if (a.numeric) {
          expect(b.numeric!.mean).toBeCloseTo(a.numeric.mean, 6);
          expect(b.numeric!.median).toBe(a.numeric.median);
          expect(b.numeric!.outliers).toBe(a.numeric.outliers);
        }
      }
    }), { numRuns: 15 });
  });
});

/** AC3: Inspect numbers equal a hand count on the orders fixture. */
describe('profile of orders.csv (AC3)', () => {
  it('counts, types, nulls, distinct and keys', async () => {
    const { table, profile } = await profileOf('orders.csv');
    expect(profile.rowCount).toBe(61);
    expect(profile.duplicateRows).toBe(1);
    expect(profile.keyCandidates).toEqual([]);
    const byName = Object.fromEntries(profile.columns.map((c) => [c.name, c]));
    expect(byName.ma_don.type).toBe(ColumnType.IDENTIFIER);
    expect(byName.ma_don.distinct).toBe(60);
    expect(byName.ngay_dat.type).toBe(ColumnType.DATE);
    expect(byName.so_luong.type).toBe(ColumnType.INTEGER);
    const notes = column(table, 'ghi_chu').values;
    expect(byName.ghi_chu.nullCount).toBe(notes.filter((v) => v === null).length);
    expect(byName.ghi_chu.nullRatio).toBeCloseTo(byName.ghi_chu.nullCount / 61, 4);
  });

  it('numeric stats of so_luong match a direct computation, and 500 is an outlier', async () => {
    const { table, profile } = await profileOf('orders.csv');
    const values = column(table, 'so_luong').values as number[];
    const stats = profile.columns.find((c) => c.name === 'so_luong')!.numeric!;
    expect(stats.max).toBe(500);
    expect(stats.mean).toBeCloseTo(values.reduce((a, b) => a + b, 0) / values.length, 6);
    expect(stats.outlierHigh).toBeGreaterThanOrEqual(1);
    expect(profile.warnings.map((w) => w.code)).toContain(WarningCode.OUTLIERS);
  });

  it('quality warnings: duplicates, high null, inconsistent categories (Hà Nội / Ha Noi / hà nội)', async () => {
    const { profile } = await profileOf('orders.csv');
    const codes = profile.warnings.map((w) => w.code);
    expect(codes).toEqual(expect.arrayContaining([WarningCode.DUPLICATE_ROWS, WarningCode.HIGH_NULL, WarningCode.INCONSISTENT_CATEGORIES]));
    const groups = profile.columns.find((c) => c.name === 'tinh')!.categorical!.variantGroups;
    expect(groups.some((g) => g.includes('Hà Nội') && g.includes('Ha Noi') && g.includes('hà nội'))).toBe(true);
  });

  it('date stats: range and the missing July', async () => {
    const { profile } = await profileOf('orders.csv');
    const date = profile.columns.find((c) => c.name === 'ngay_dat')!.date!;
    expect(date.min.startsWith('2026-01')).toBe(true);
    expect(date.missingMonths).toContain('2026-07');
    expect(date.futureCount).toBe(0);
  });

  it('customers: ma_kh is the key; large tables are profiled from a sample and say so', async () => {
    const { profile } = await profileOf('customers.csv');
    expect(profile.keyCandidates).toEqual([['ma_kh']]);
    const { tables } = await readTables('orders.csv');
    const sampled = await profileTable(tables[0], profileOptions(20));
    expect(sampled.sampleSize).toBe(20);
    expect(sampled.columns[0].estimated).toBe(true);
    expect(sampled.rowCount).toBe(61);
  });
});
