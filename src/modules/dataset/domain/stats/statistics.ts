import { MAX_HISTOGRAM_BINS } from '../constants/dataset.constants';
import type { HistogramBin } from '../interfaces/profile.interface';

/** Deterministic PRNG (mulberry32): the same seed gives the same sample, so estimated numbers are reproducible. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Sorted indices of a uniform sample of `size` out of `total` (reservoir sampling); all indices when total ≤ size. */
export function sampleIndices(total: number, size: number, seed: number): number[] {
  if (total <= size) return Array.from({ length: total }, (_, i) => i);
  const random = seededRandom(seed);
  const reservoir = Array.from({ length: size }, (_, i) => i);
  for (let i = size; i < total; i++) {
    const j = Math.floor(random() * (i + 1));
    if (j < size) reservoir[j] = i;
  }
  return reservoir.sort((a, b) => a - b);
}

/** One-pass mean / variance / third moment (Welford, extended to M3 for skewness). */
export class RunningMoments {
  count = 0;
  mean = 0;
  private m2 = 0;
  private m3 = 0;
  min = Number.POSITIVE_INFINITY;
  max = Number.NEGATIVE_INFINITY;

  push(x: number): void {
    const n1 = this.count;
    this.count++;
    const delta = x - this.mean;
    const deltaN = delta / this.count;
    const term1 = delta * deltaN * n1;
    this.mean += deltaN;
    this.m3 += term1 * deltaN * (this.count - 2) - 3 * deltaN * this.m2;
    this.m2 += term1;
    if (x < this.min) this.min = x;
    if (x > this.max) this.max = x;
  }

  /** Sample standard deviation (n − 1); 0 for fewer than 2 values. */
  get std(): number {
    return this.count > 1 ? Math.sqrt(this.m2 / (this.count - 1)) : 0;
  }

  /** Population skewness g1; 0 when the spread is 0. */
  get skewness(): number {
    if (this.count < 3 || this.m2 === 0) return 0;
    return (Math.sqrt(this.count) * this.m3) / Math.pow(this.m2, 1.5);
  }
}

/** Linear-interpolation quantile (type 7, like numpy/pandas default) of an ascending array. */
export function quantileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  if (sorted.length === 1) return sorted[0];
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

/** Freedman–Diaconis bins (width 2·IQR·n^(−1/3)), 1…MAX_HISTOGRAM_BINS; Sturges when IQR is 0. */
export function histogram(sorted: readonly number[]): HistogramBin[] {
  const n = sorted.length;
  if (n === 0) return [];
  const min = sorted[0];
  const max = sorted[n - 1];
  if (min === max) return [{ from: min, to: max, count: n }];
  const iqr = quantileSorted(sorted, 0.75) - quantileSorted(sorted, 0.25);
  let bins = iqr > 0 ? Math.ceil((max - min) / (2 * iqr * Math.cbrt(n))) : Math.ceil(Math.log2(n) + 1);
  bins = Math.max(1, Math.min(MAX_HISTOGRAM_BINS, bins));
  const width = (max - min) / bins;
  const counts = new Array<number>(bins).fill(0);
  for (const x of sorted) counts[Math.min(bins - 1, Math.floor((x - min) / width))]++;
  return counts.map((count, i) => ({ from: min + i * width, to: i === bins - 1 ? max : min + (i + 1) * width, count }));
}

export function pearson(xs: readonly number[], ys: readonly number[]): number | null {
  const n = xs.length;
  if (n < 3) return null;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/** Average ranks (ties share their mean rank). */
export function ranks(values: readonly number[]): number[] {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const result = new Array<number>(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1].value === order[i].value) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) result[order[k].index] = rank;
    i = j + 1;
  }
  return result;
}

export function spearman(xs: readonly number[], ys: readonly number[]): number | null {
  return pearson(ranks(xs), ranks(ys));
}

/** Cramér's V of two categorical columns (bias-uncorrected), from paired values. */
export function cramersV(xs: readonly string[], ys: readonly string[]): number | null {
  const n = xs.length;
  if (n < 2) return null;
  const rows = new Map<string, number>();
  const cols = new Map<string, number>();
  const cells = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    rows.set(xs[i], (rows.get(xs[i]) ?? 0) + 1);
    cols.set(ys[i], (cols.get(ys[i]) ?? 0) + 1);
    const key = `${xs[i]}\u0000${ys[i]}`;
    cells.set(key, (cells.get(key) ?? 0) + 1);
  }
  const k = Math.min(rows.size, cols.size);
  if (k < 2) return null;
  let chi2 = 0;
  for (const [r, rc] of rows) {
    for (const [c, cc] of cols) {
      const expected = (rc * cc) / n;
      const observed = cells.get(`${r}\u0000${c}`) ?? 0;
      chi2 += ((observed - expected) ** 2) / expected;
    }
  }
  return Math.sqrt(chi2 / (n * (k - 1)));
}

/** Shannon entropy (bits) of a frequency table. */
export function entropy(counts: Iterable<number>): number {
  const list = [...counts];
  const total = list.reduce((sum, count) => sum + count, 0);
  if (total === 0) return 0;
  let h = 0;
  for (const count of list) {
    if (count === 0) continue;
    const p = count / total;
    h -= p * Math.log2(p);
  }
  return h;
}

export function round(value: number, digits = 4): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
