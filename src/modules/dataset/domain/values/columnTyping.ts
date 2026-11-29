import {
  CATEGORICAL_MAX_DISTINCT,
  CATEGORICAL_MAX_DISTINCT_RATIO,
  EXAMPLE_VALUES,
  ID_NAME_PATTERN,
  IDENTIFIER_MIN_UNIQUE_RATIO,
} from '../constants/dataset.constants';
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

interface Tally {
  n: number;
  bool: number;
  numeric: number;
  integral: number;
  percent: number;
  currency: number;
  units: Map<string, number>;
  leadingZero: number;
  dot: number;
  comma: number;
  ambiguousNumber: number;
  date: number;
  dateTimeSeen: boolean;
  dmy: number;
  mdy: number;
  ambiguousOrder: number;
  time: number;
}

function tally(values: RawCell[]): Tally {
  const t: Tally = {
    n: values.length, bool: 0, numeric: 0, integral: 0, percent: 0, currency: 0, units: new Map(), leadingZero: 0,
    dot: 0, comma: 0, ambiguousNumber: 0, date: 0, dateTimeSeen: false, dmy: 0, mdy: 0, ambiguousOrder: 0, time: 0,
  };
  for (const value of values) {
    if (typeof value === 'number') {
      t.numeric++;
      if (Number.isInteger(value)) t.integral++;
      continue;
    }
    if (typeof value === 'boolean') {
      t.bool++;
      continue;
    }
    if (value instanceof Date) {
      const native = formatNativeDate(value);
      if (native) {
        t.date++;
        if (native.hasTime) t.dateTimeSeen = true;
      }
      continue;
    }
    if (typeof value !== 'string') continue;
    if (parseBooleanText(value) !== null && !/^\d+$/.test(value.trim())) t.bool++;
    const shape = numberShape(value);
    if (shape) {
      t.numeric++;
      if (shape.percent) t.percent++;
      if (shape.unit) {
        t.currency++;
        t.units.set(shape.unit, (t.units.get(shape.unit) ?? 0) + 1);
      }
      if (hasLeadingZero(value)) t.leadingZero++;
      if (shape.evidence === NumberEvidence.PLAIN) t.integral++;
      else if (shape.evidence === NumberEvidence.DOT) t.dot++;
      else if (shape.evidence === NumberEvidence.COMMA) t.comma++;
      else t.ambiguousNumber++;
    }
    const parts = dateParts(value);
    if (parts) {
      t.date++;
      if (parts.hasTime && (parts.hours || parts.minutes || parts.seconds)) t.dateTimeSeen = true;
      if (parts.first !== null && parts.second !== null) {
        if (parts.first > 12 && parts.second <= 12) t.dmy++;
        else if (parts.second > 12 && parts.first <= 12) t.mdy++;
        else if (parts.first <= 12 && parts.second <= 12) t.ambiguousOrder++;
      }
    } else if (timeParts(value)) t.time++;
  }
  return t;
}

function warning(code: WarningCode, severity: WarningSeverity, message: string, column: string, extra: Partial<DatasetWarning> = {}): DatasetWarning {
  return { code, severity, message, column, ...extra };
}

function numberStyleOf(t: Tally): NumberStyle | null {
  if (t.comma > t.dot) return NumberStyle.COMMA_DECIMAL;
  if (t.dot > 0) return NumberStyle.DOT_DECIMAL;
  if (t.ambiguousNumber > 0) return null;
  return NumberStyle.DOT_DECIMAL;
}

function topUnit(units: Map<string, number>): string | undefined {
  return [...units.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * Column type by majority (02 §2): a type wins when ≥ `confidence` of the non-null values match it. Number style
 * and date order are decided for the whole column, never per cell; ambiguous cases are kept as text / dd-mm (Q7)
 * with a warning. Text columns become identifier, categorical or text from their distinct values.
 */
export function inferColumnType(name: string, cells: RawCell[], confidence: number): TypeInference {
  const values = cells.filter((cell) => !isMissing(cell));
  if (values.length === 0) return { type: ColumnType.EMPTY, confidence: 1, warnings: [] };
  const t = tally(values);
  const share = (count: number) => count / t.n;
  const warnings: DatasetWarning[] = [];

  if (share(t.bool) >= confidence) return { type: ColumnType.BOOLEAN, confidence: share(t.bool), warnings };

  if (share(t.numeric) >= confidence) {
    const allPlainStrings = values.every((v) => typeof v === 'string');
    if (t.leadingZero > 0 && allPlainStrings && t.integral === t.numeric) {
      warnings.push(warning(WarningCode.LEADING_ZERO_IDS, WarningSeverity.INFO, `Cột "${name}" có ${t.leadingZero} mã bắt đầu bằng số 0 — giữ dạng mã (identifier), không chuyển thành số`, name, { count: t.leadingZero }));
      return { type: ColumnType.IDENTIFIER, confidence: share(t.numeric), warnings };
    }
    const style = numberStyleOf(t);
    if (style === null) {
      const examples = values.filter((v): v is string => typeof v === 'string').slice(0, EXAMPLE_VALUES);
      warnings.push(warning(WarningCode.AMBIGUOUS_NUMBER_FORMAT, WarningSeverity.WARNING,
        `Cột "${name}": số như "${examples[0]}" có thể là nghìn hoặc thập phân — giữ chuỗi gốc; cho biết dấu thập phân để đọc lại`, name, { count: t.ambiguousNumber, examples }));
      return { type: ColumnType.TEXT, confidence: share(t.numeric), warnings };
    }
    if (share(t.percent) >= confidence) return { type: ColumnType.PERCENT, confidence: share(t.percent), numberStyle: style, warnings };
    if (share(t.currency) >= confidence) {
      const unit = topUnit(t.units);
      return { type: ColumnType.CURRENCY, confidence: share(t.currency), numberStyle: style, ...(unit ? { unit } : {}), warnings };
    }
    const parsed = values.map((v) => (typeof v === 'number' ? v : typeof v === 'string' ? parseNumberText(v, style) : null));
    const integral = parsed.every((v) => v === null || Number.isInteger(v)) && t.percent === 0;
    const unit = t.currency > 0 ? topUnit(t.units) : undefined;
    return { type: integral ? ColumnType.INTEGER : ColumnType.DECIMAL, confidence: share(t.numeric), numberStyle: style, ...(unit ? { unit } : {}), warnings };
  }

  if (share(t.date) >= confidence) {
    let dateOrder = DateOrder.DMY;
    if (t.mdy > 0 && t.dmy === 0) dateOrder = DateOrder.MDY;
    else if (t.dmy === 0 && t.mdy === 0 && t.ambiguousOrder > 0) {
      warnings.push(warning(WarningCode.AMBIGUOUS_DATE_ORDER, WarningSeverity.WARNING,
        `Cột "${name}": mọi ngày đều ≤ 12 nên không phân biệt được dd/mm và mm/dd — mặc định hiểu dd/mm/yyyy`, name, { count: t.ambiguousOrder }));
    } else if (t.dmy > 0 && t.mdy > 0) {
      warnings.push(warning(WarningCode.MIXED_TYPES, WarningSeverity.WARNING,
        `Cột "${name}" trộn ngày dd/mm (${t.dmy}) và mm/dd (${t.mdy}) — đọc theo dd/mm, giá trị sai thành null`, name, { count: Math.min(t.dmy, t.mdy) }));
    }
    return { type: t.dateTimeSeen ? ColumnType.DATETIME : ColumnType.DATE, confidence: share(t.date), dateOrder, warnings };
  }

  if (share(t.time) >= confidence) return { type: ColumnType.TIME, confidence: share(t.time), warnings };

  const best = Math.max(share(t.bool), share(t.numeric), share(t.date), share(t.time));
  if (best >= 0.5) {
    const kind = best === share(t.numeric) ? 'số' : best === share(t.date) ? 'ngày' : best === share(t.bool) ? 'đúng/sai' : 'giờ';
    const odd = values.filter((v) => typeof v === 'string' && !numberShape(v) && !dateParts(v)).slice(0, EXAMPLE_VALUES).map(String);
    warnings.push(warning(WarningCode.MIXED_TYPES, WarningSeverity.WARNING,
      `Cột "${name}": ${(best * 100).toFixed(1)}% giá trị là ${kind}, phần còn lại là chữ — giữ dạng chữ`, name, { count: Math.round((1 - best) * t.n), examples: odd }));
  }

  const texts = values.map((v) => displayText(v) ?? '');
  const distinct = new Set(texts).size;
  const uniqueRatio = distinct / t.n;
  const idLike = texts.filter((text) => IDENTIFIER_PATTERN.test(text) || (!/\s/.test(text) && text.length <= 20 && ID_NAME_PATTERN.test(name))).length;
  if (t.n >= 5 && uniqueRatio >= IDENTIFIER_MIN_UNIQUE_RATIO && idLike / t.n >= confidence) {
    return { type: ColumnType.IDENTIFIER, confidence: idLike / t.n, warnings };
  }
  if (t.n >= 2 && distinct <= CATEGORICAL_MAX_DISTINCT && distinct <= CATEGORICAL_MAX_DISTINCT_RATIO * t.n) {
    return { type: ColumnType.CATEGORICAL, confidence: 1, warnings };
  }
  return { type: ColumnType.TEXT, confidence: 1, warnings };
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
