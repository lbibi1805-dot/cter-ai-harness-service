import { Fnv64 } from './rowHash';
import { seededRandom } from './statistics';

/** 64-bit hash of one text as two 32-bit halves (FNV-1a). */
export function hash64(value: string): [number, number] {
  return new Fnv64().add(value).parts();
}

const EMPTY = 0xffffffff;

/**
 * Set of 64-bit hashes in two `Uint32Array`s (open addressing, linear probing): ~16 bytes per entry instead of a
 * JS string per entry, so "is this row / key a duplicate?" over 1M rows costs ~16–32 MB, not hundreds.
 * The sentinel `(0xffffffff, 0xffffffff)` is remapped, so every hash can be stored.
 */
export class HashSet64 {
  private his: Uint32Array;
  private los: Uint32Array;
  private mask: number;
  size = 0;

  constructor(initialCapacity = 1024) {
    let capacity = 16;
    while (capacity < initialCapacity * 2) capacity <<= 1;
    this.his = new Uint32Array(capacity).fill(EMPTY);
    this.los = new Uint32Array(capacity).fill(EMPTY);
    this.mask = capacity - 1;
  }

  /** True when the hash was new. */
  add(hi: number, lo: number): boolean {
    if (hi === EMPTY && lo === EMPTY) lo = EMPTY - 1;
    if ((this.size + 1) * 2 > this.his.length) this.grow();
    let i = (lo ^ Math.imul(hi, 0x9e3779b1)) & this.mask;
    for (;;) {
      const h = this.his[i];
      const l = this.los[i];
      if (h === EMPTY && l === EMPTY) {
        this.his[i] = hi;
        this.los[i] = lo;
        this.size++;
        return true;
      }
      if (h === hi && l === lo) return false;
      i = (i + 1) & this.mask;
    }
  }

  addText(value: string): boolean {
    const [hi, lo] = hash64(value);
    return this.add(hi, lo);
  }

  /** Bytes held (for the RAM report). */
  get bytes(): number {
    return this.his.byteLength + this.los.byteLength;
  }

  private grow(): void {
    const his = this.his;
    const los = this.los;
    this.his = new Uint32Array(his.length * 2).fill(EMPTY);
    this.los = new Uint32Array(los.length * 2).fill(EMPTY);
    this.mask = this.his.length - 1;
    this.size = 0;
    for (let i = 0; i < his.length; i++) if (his[i] !== EMPTY || los[i] !== EMPTY) this.add(his[i], los[i]);
  }
}

const HLL_P = 14;
const HLL_M = 1 << HLL_P;
const HLL_ALPHA = 0.7213 / (1 + 1.079 / HLL_M);

/** HyperLogLog (p = 14, 16 KB, ~0.8 % error): distinct count of a column without keeping its values. */
export class HyperLogLog {
  private readonly registers = new Uint8Array(HLL_M);

  add(value: string): void {
    const [hi, lo] = hash64(value);
    const index = hi >>> (32 - HLL_P);
    // Leading zeros of the remaining 50 bits (18 from hi, 32 from lo) + 1.
    const rest = ((hi << HLL_P) >>> 0);
    let rank = rest === 0 ? 18 + 1 + Math.clz32(lo) : Math.clz32(rest) + 1;
    if (rank > 51) rank = 51;
    if (rank > this.registers[index]) this.registers[index] = rank;
  }

  estimate(): number {
    let sum = 0;
    let zeros = 0;
    for (const r of this.registers) {
      sum += 2 ** -r;
      if (r === 0) zeros++;
    }
    const raw = (HLL_ALPHA * HLL_M * HLL_M) / sum;
    if (raw <= 2.5 * HLL_M && zeros > 0) return Math.round(HLL_M * Math.log(HLL_M / zeros));
    return Math.round(raw);
  }
}

/** Uniform reservoir sample with a fixed seed: same input → same sample (reproducible estimates). */
export class Reservoir<T> {
  readonly items: T[] = [];
  seen = 0;
  private readonly random: () => number;

  constructor(readonly capacity: number, seed: number) {
    this.random = seededRandom(seed);
  }

  /** Index the item is stored at, or -1 when it was not kept. */
  offer(item: T): number {
    this.seen++;
    if (this.items.length < this.capacity) {
      this.items.push(item);
      return this.items.length - 1;
    }
    const j = Math.floor(this.random() * this.seen);
    if (j < this.capacity) {
      this.items[j] = item;
      return j;
    }
    return -1;
  }
}

/** Reservoir of numbers: grows like an array up to `capacity`, then replaces at random (seeded). */
export class NumberReservoir {
  readonly values: number[] = [];
  seen = 0;
  private readonly random: () => number;

  constructor(readonly capacity: number, seed: number) {
    this.random = seededRandom(seed);
  }

  offer(value: number): void {
    this.seen++;
    if (this.values.length < this.capacity) {
      this.values.push(value);
      return;
    }
    const j = Math.floor(this.random() * this.seen);
    if (j < this.capacity) this.values[j] = value;
  }

  sorted(): number[] {
    return [...this.values].sort((a, b) => a - b);
  }

  /** True when every value seen is in the sample. */
  get exact(): boolean {
    return this.seen <= this.capacity;
  }
}
