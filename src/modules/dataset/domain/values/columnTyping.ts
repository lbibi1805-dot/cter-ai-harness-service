import {
  CATEGORICAL_MAX_DISTINCT,
  CATEGORICAL_MAX_DISTINCT_RATIO,
  EXAMPLE_VALUES,
  ID_NAME_PATTERN,
  IDENTIFIER_MIN_UNIQUE_RATIO,
  TYPE_EXACT_DISTINCT,
} from '../constants/dataset.constants';
import { HyperLogLog } from '../stats/sketches';
import { ColumnType, DateOrder, NumberEvidence, NumberStyle, WarningCode, WarningSeverity } from '../enums/dataset.enums';
import type { CellValue, ColumnMeta, DatasetWarning, RawCell, TypeInference } from '../interfaces/dataset.interface';
import {
  dateParts,
  formatDateParts,
  formatNativeDate,
  formatTime,
  hasLeadingZero,
  isEmptyCell,
  isNullToken,
  numberShape,
  parseBooleanText,
  parseNumberText,
  timeParts,
} from './valueParsing';

const IDENTIFIER_PATTERN = /^[\p{L}]{0,8}[-_./#]?\d+[\p{L}\d\-_./]*$/u;

/** The text a user sees for a cell (`o` in the IR). */
export function displayText(cell: RawCell, maxChars = Number.POSITIVE_INFINITY): string | null {
  if (cell === null) return null;
  if (typeof cell === 'string') {
    const text = cell.trim();
    return text.length > maxChars ? text.slice(0, maxChars) : text;
  }
  if (typeof cell === 'number') return Number.isFinite(cell) ? String(cell) : null;
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  return formatNativeDate(cell)?.value ?? null;
}

/** Null cell, blank text or a null token (`NA`, `#N/A`, `-`…). */
export function isMissing(cell: RawCell): boolean {
  return isEmptyCell(cell) || (typeof cell === 'string' && isNullToken(cell));
}

function warning(code: WarningCode, severity: WarningSeverity, message: string, column: string, extra: Partial<DatasetWarning> = {}): DatasetWarning {
  return { code, severity, message, column, ...extra };
}

function topUnit(units: Map<string, number>): string | undefined {
  return [...units.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * Column type evidence gathered one cell at a time (06 §2.2 lượt B): counters, the first examples and the distinct
 * texts (exact up to TYPE_EXACT_DISTINCT, then a HyperLogLog), so a 1M-row column never sits in memory.
 * `result()` applies the 02 §2 majority rules exactly as the old whole-column inference did.
 */
export class ColumnTypeTally {
  private n = 0;
  private missing = 0;
  private bool = 0;
  private numeric = 0;
  private integral = 0;
  private percent = 0;
  private currency = 0;
  private readonly units = new Map<string, number>();
  private leadingZero = 0;
  private dot = 0;
  private comma = 0;
  private ambiguousNumber = 0;
  private date = 0;
  private dateTimeSeen = false;
  private dmy = 0;
  private mdy = 0;
  private ambiguousOrder = 0;
  private time = 0;
  private nonString = 0;
  /** Every value parses as an integer with this number style (numbers: Number.isInteger). */
  private integralDot = true;
  private integralComma = true;
  private readonly stringExamples: string[] = [];
  private readonly oddExamples: string[] = [];
  private exact: Set<string> | null = new Set();
  private hll: HyperLogLog | null = null;
  private idLike = 0;

  constructor(private readonly name: string) {}

  get hasMissing(): boolean {
    return this.missing > 0;
  }

  push(cell: RawCell): void {
    if (isMissing(cell)) {
      this.missing++;
      return;
    }
    this.n++;
    this.countText(displayText(cell) ?? '');
    if (typeof cell === 'number') {
      this.nonString++;
      this.numeric++;
      if (Number.isInteger(cell)) this.integral++;
      else this.integralDot = this.integralComma = false;
      return;
    }
    if (typeof cell === 'boolean') {
      this.nonString++;
      this.bool++;
      return;
    }
    if (cell instanceof Date) {
      this.nonString++;
      const native = formatNativeDate(cell);
      if (native) {
        this.date++;
        if (native.hasTime) this.dateTimeSeen = true;
      }
      return;
    }
    if (typeof cell !== 'string') return;
    if (this.stringExamples.length < EXAMPLE_VALUES) this.stringExamples.push(cell);
    if (parseBooleanText(cell) !== null && !/^\d+$/.test(cell.trim())) this.bool++;
    const shape = numberShape(cell);
    if (shape) {
      this.numeric++;
      if (shape.percent) this.percent++;
      if (shape.unit) {
        this.currency++;
        this.units.set(shape.unit, (this.units.get(shape.unit) ?? 0) + 1);
      }
      if (hasLeadingZero(cell)) this.leadingZero++;
      if (shape.evidence === NumberEvidence.PLAIN) this.integral++;
      else if (shape.evidence === NumberEvidence.DOT) this.dot++;
      else if (shape.evidence === NumberEvidence.COMMA) this.comma++;
      else this.ambiguousNumber++;
      // Plain digits are integers in both styles: only separated numbers need the two trial parses.
      if (shape.evidence !== NumberEvidence.PLAIN) {
        if (this.integralDot) {
          const v = parseNumberText(cell, NumberStyle.DOT_DECIMAL);
          if (v !== null && !Number.isInteger(v)) this.integralDot = false;
        }
        if (this.integralComma) {
          const v = parseNumberText(cell, NumberStyle.COMMA_DECIMAL);
          if (v !== null && !Number.isInteger(v)) this.integralComma = false;
        }
      }
    }
    const parts = dateParts(cell);
    if (parts) {
      this.date++;
      if (parts.hasTime && (parts.hours || parts.minutes || parts.seconds)) this.dateTimeSeen = true;
      if (parts.first !== null && parts.second !== null) {
        if (parts.first > 12 && parts.second <= 12) this.dmy++;
        else if (parts.second > 12 && parts.first <= 12) this.mdy++;
        else if (parts.first <= 12 && parts.second <= 12) this.ambiguousOrder++;
      }
    } else if (timeParts(cell)) this.time++;
    if (!shape && !parts && this.oddExamples.length < EXAMPLE_VALUES) this.oddExamples.push(cell);
  }

  private countText(text: string): void {
    if (IDENTIFIER_PATTERN.test(text) || (!/\s/.test(text) && text.length <= 20 && ID_NAME_PATTERN.test(this.name))) this.idLike++;
    if (this.exact) {
      this.exact.add(text);
      if (this.exact.size <= TYPE_EXACT_DISTINCT) return;
      this.hll = new HyperLogLog();
      for (const value of this.exact) this.hll.add(value);
      this.exact = null;
      return;
    }
    this.hll!.add(text);
  }

  private get distinct(): number {
    return this.exact ? this.exact.size : this.hll!.estimate();
  }

  private numberStyle(): NumberStyle | null {
    if (this.comma > this.dot) return NumberStyle.COMMA_DECIMAL;
    if (this.dot > 0) return NumberStyle.DOT_DECIMAL;
    if (this.ambiguousNumber > 0) return null;
    return NumberStyle.DOT_DECIMAL;
  }

  /**
   * Column type by majority (02 §2): a type wins when ≥ `confidence` of the non-null values match it. Number style
   * and date order are decided for the whole column, never per cell; ambiguous cases are kept as text / dd-mm (Q7)
   * with a warning. Text columns become identifier, categorical or text from their distinct values.
   */
  result(confidence: number): TypeInference {
    const name = this.name;
    if (this.n === 0) return { type: ColumnType.EMPTY, confidence: 1, warnings: [] };
    const share = (count: number) => count / this.n;
    const warnings: DatasetWarning[] = [];

    if (share(this.bool) >= confidence) return { type: ColumnType.BOOLEAN, confidence: share(this.bool), warnings };

    if (share(this.numeric) >= confidence) {
      if (this.leadingZero > 0 && this.nonString === 0 && this.integral === this.numeric) {
        warnings.push(warning(WarningCode.LEADING_ZERO_IDS, WarningSeverity.INFO, `Cột "${name}" có ${this.leadingZero} mã bắt đầu bằng số 0 — giữ dạng mã (identifier), không chuyển thành số`, name, { count: this.leadingZero }));
        return { type: ColumnType.IDENTIFIER, confidence: share(this.numeric), warnings };
      }
      const style = this.numberStyle();
      if (style === null) {
        const examples = this.stringExamples.slice(0, EXAMPLE_VALUES);
        warnings.push(warning(WarningCode.AMBIGUOUS_NUMBER_FORMAT, WarningSeverity.WARNING,
          `Cột "${name}": số như "${examples[0]}" có thể là nghìn hoặc thập phân — giữ chuỗi gốc; cho biết dấu thập phân để đọc lại`, name, { count: this.ambiguousNumber, examples }));
        return { type: ColumnType.TEXT, confidence: share(this.numeric), warnings };
      }
      if (share(this.percent) >= confidence) return { type: ColumnType.PERCENT, confidence: share(this.percent), numberStyle: style, warnings };
      if (share(this.currency) >= confidence) {
        const unit = topUnit(this.units);
        return { type: ColumnType.CURRENCY, confidence: share(this.currency), numberStyle: style, ...(unit ? { unit } : {}), warnings };
      }
      const integral = (style === NumberStyle.COMMA_DECIMAL ? this.integralComma : this.integralDot) && this.percent === 0;
      const unit = this.currency > 0 ? topUnit(this.units) : undefined;
      return { type: integral ? ColumnType.INTEGER : ColumnType.DECIMAL, confidence: share(this.numeric), numberStyle: style, ...(unit ? { unit } : {}), warnings };
    }

    if (share(this.date) >= confidence) {
      let dateOrder = DateOrder.DMY;
      if (this.mdy > 0 && this.dmy === 0) dateOrder = DateOrder.MDY;
      else if (this.dmy === 0 && this.mdy === 0 && this.ambiguousOrder > 0) {
        warnings.push(warning(WarningCode.AMBIGUOUS_DATE_ORDER, WarningSeverity.WARNING,
          `Cột "${name}": mọi ngày đều ≤ 12 nên không phân biệt được dd/mm và mm/dd — mặc định hiểu dd/mm/yyyy`, name, { count: this.ambiguousOrder }));
      } else if (this.dmy > 0 && this.mdy > 0) {
        warnings.push(warning(WarningCode.MIXED_TYPES, WarningSeverity.WARNING,
          `Cột "${name}" trộn ngày dd/mm (${this.dmy}) và mm/dd (${this.mdy}) — đọc theo dd/mm, giá trị sai thành null`, name, { count: Math.min(this.dmy, this.mdy) }));
      }
      return { type: this.dateTimeSeen ? ColumnType.DATETIME : ColumnType.DATE, confidence: share(this.date), dateOrder, warnings };
    }

    if (share(this.time) >= confidence) return { type: ColumnType.TIME, confidence: share(this.time), warnings };

    const best = Math.max(share(this.bool), share(this.numeric), share(this.date), share(this.time));
    if (best >= 0.5) {
      const kind = best === share(this.numeric) ? 'số' : best === share(this.date) ? 'ngày' : best === share(this.bool) ? 'đúng/sai' : 'giờ';
      warnings.push(warning(WarningCode.MIXED_TYPES, WarningSeverity.WARNING,
        `Cột "${name}": ${(best * 100).toFixed(1)}% giá trị là ${kind}, phần còn lại là chữ — giữ dạng chữ`, name, { count: Math.round((1 - best) * this.n), examples: [...this.oddExamples] }));
    }

    const distinct = this.distinct;
    const uniqueRatio = distinct / this.n;
    if (this.n >= 5 && uniqueRatio >= IDENTIFIER_MIN_UNIQUE_RATIO && this.idLike / this.n >= confidence) {
      return { type: ColumnType.IDENTIFIER, confidence: this.idLike / this.n, warnings };
    }
    if (this.n >= 2 && distinct <= CATEGORICAL_MAX_DISTINCT && distinct <= CATEGORICAL_MAX_DISTINCT_RATIO * this.n) {
      return { type: ColumnType.CATEGORICAL, confidence: 1, warnings };
    }
    return { type: ColumnType.TEXT, confidence: 1, warnings };
  }
}

/** Whole-column inference (tests, small in-memory columns): the same rules as the streaming tally. */
export function inferColumnType(name: string, cells: RawCell[], confidence: number): TypeInference {
  const tally = new ColumnTypeTally(name);
  for (const cell of cells) tally.push(cell);
  return tally.result(confidence);
}

export interface NormalizedCell {
  value: CellValue;
  /** A non-missing value that did not parse as the column type. */
  invalid: boolean;
}

/** Normalised value of one cell for its column (the IR `v`); unparseable values become null and are counted. */
export function normalizeCell(cell: RawCell, column: ColumnMeta): NormalizedCell {
  if (isMissing(cell)) return { value: null, invalid: false };
  const text = typeof cell === 'string' ? cell.trim() : null;
  switch (column.type) {
    case ColumnType.INTEGER:
    case ColumnType.DECIMAL:
    case ColumnType.PERCENT:
    case ColumnType.CURRENCY: {
      if (typeof cell === 'number') return { value: cell, invalid: false };
      const value = text !== null ? parseNumberText(text, column.numberStyle ?? NumberStyle.DOT_DECIMAL) : null;
      return value === null ? { value: null, invalid: true } : { value, invalid: false };
    }
    case ColumnType.BOOLEAN: {
      if (typeof cell === 'boolean') return { value: cell, invalid: false };
      if (typeof cell === 'number' && (cell === 0 || cell === 1)) return { value: cell === 1, invalid: false };
      const value = text !== null ? parseBooleanText(text) : null;
      return value === null ? { value: null, invalid: true } : { value, invalid: false };
    }
    case ColumnType.DATE:
    case ColumnType.DATETIME: {
      const withTime = column.type === ColumnType.DATETIME;
      if (cell instanceof Date) {
        const native = formatNativeDate(cell);
        if (!native) return { value: null, invalid: true };
        return { value: withTime ? (native.hasTime ? native.value : `${native.value}T00:00:00`) : native.value.slice(0, 10), invalid: false };
      }
      const parts = text !== null ? dateParts(text) : null;
      const value = parts ? formatDateParts(parts, column.dateOrder ?? DateOrder.DMY, withTime) : null;
      return value === null ? { value: null, invalid: true } : { value, invalid: false };
    }
    case ColumnType.TIME: {
      if (cell instanceof Date) return { value: cell.toISOString().slice(11, 19), invalid: false };
      const parts = text !== null ? timeParts(text) : null;
      return parts ? { value: formatTime(parts), invalid: false } : { value: null, invalid: true };
    }
    default:
      return { value: displayText(cell), invalid: false };
  }
}
