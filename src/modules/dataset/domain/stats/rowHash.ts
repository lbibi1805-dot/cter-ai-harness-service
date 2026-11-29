const FNV_OFFSET_HI = 0xcbf29ce4;
const FNV_OFFSET_LO = 0x84222325;
const NULL_MARK = 0x00;
const SEPARATOR = 0x1f;

/**
 * 64-bit FNV-1a (two 32-bit halves) over a sequence of cell texts: a fixed 16-character key per row / column instead
 * of the joined text, so duplicate detection on 500k rows costs a few MB, not hundreds. Collisions (≈ n² / 2⁶⁵) are
 * negligible for dataset sizes.
 */
export class Fnv64 {
  private hi = FNV_OFFSET_HI;
  private lo = FNV_OFFSET_LO;

  private byte(b: number): void {
    this.lo = (this.lo ^ b) >>> 0;
    // × FNV prime 0x100000001b3 = (hi, lo) × (0x100, 0x1b3), keeping 64 bits.
    const lo = Math.imul(this.lo, 0x1b3) >>> 0;
    const carry = Math.floor((this.lo * 0x1b3) / 0x100000000);
    this.hi = (Math.imul(this.hi, 0x1b3) + Math.imul(this.lo, 0x100) + carry) >>> 0;
    this.lo = lo;
  }

  /** One FNV round per UTF-16 code unit (a 16-bit "byte"): half the multiplications of a byte-wise pass. */
  add(value: string | null): this {
    if (value === null) this.byte(NULL_MARK);
    else for (let i = 0; i < value.length; i++) this.byte(value.charCodeAt(i));
    this.byte(SEPARATOR);
    return this;
  }

  /** The two 32-bit halves (for HashSet64 / HyperLogLog). */
  parts(): [number, number] {
    return [this.hi >>> 0, this.lo >>> 0];
  }

  digest(): string {
    return this.hi.toString(16).padStart(8, '0') + this.lo.toString(16).padStart(8, '0');
  }
}

export function hashValues(values: readonly (string | null)[]): string {
  const h = new Fnv64();
  for (const value of values) h.add(value);
  return h.digest();
}
