import {
  CURRENCY_PATTERN,
  EXCEL_EPOCH_1904_MS,
  FALSE_TOKENS,
  MS_PER_DAY,
  NULL_TOKENS,
  TRUE_TOKENS,
} from '../constants/dataset.constants';
import { DateOrder, NumberEvidence, NumberStyle } from '../enums/dataset.enums';
import type { RawCell } from '../interfaces/dataset.interface';

export interface NumberShape {
  evidence: NumberEvidence;
  percent: boolean;
  unit?: string;
  negative: boolean;
  /** Digits and separators only. */
  core: string;
}

const SPACES = /[\s   ]/g;

export function isEmptyCell(cell: RawCell): boolean {
  return cell === null || (typeof cell === 'string' && cell.trim() === '');
}

/** Longest null token (`không có`, `#value!`…): longer text is never one, so most cells skip the lowercase copy. */
const MAX_NULL_TOKEN_LENGTH = Math.max(...[...NULL_TOKENS].map((t) => t.length));

export function isNullToken(text: string): boolean {
  if (text.length > MAX_NULL_TOKEN_LENGTH) {
    const trimmed = text.trim();
    if (trimmed.length > MAX_NULL_TOKEN_LENGTH) return false;
    return NULL_TOKENS.has(trimmed.toLowerCase());
  }
  return NULL_TOKENS.has(text.trim().toLowerCase());
}

export function parseBooleanText(text: string): boolean | null {
  const token = text.trim().toLowerCase();
  if (TRUE_TOKENS.has(token)) return true;
  if (FALSE_TOKENS.has(token)) return false;
  return null;
}

/** Canonical unit of a currency mark (`vnđ`, `đ`, `vnd` → `₫`). */
export function canonicalUnit(mark: string): string {
  const lower = mark.toLowerCase();
  if (['₫', 'đ', 'vnđ', 'vnd'].includes(lower)) return '₫';
  if (['$', 'usd', 'us$'].includes(lower)) return '$';
  if (['€', 'eur'].includes(lower)) return '€';
  if (['£', 'gbp'].includes(lower)) return '£';
  if (['¥', 'jpy', 'cny'].includes(lower)) return '¥';
  if (['₩', 'krw'].includes(lower)) return '₩';
  return mark;
}

/** Null when the text is not number-like at all. */
export function numberShape(text: string): NumberShape | null {
  let s = text.trim();
  if (!s || s.length > 40) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  let unit: string | undefined;
  const currency = s.match(CURRENCY_PATTERN);
  if (currency) {
    unit = canonicalUnit(currency[1]);
    s = s.replace(CURRENCY_PATTERN, '').trim();
  }
  let percent = false;
  if (s.endsWith('%')) {
    percent = true;
    s = s.slice(0, -1).trim();
  }
  if (/^[+-]/.test(s)) {
    if (s.startsWith('-')) negative = !negative;
    s = s.slice(1);
  }
  s = s.replace(SPACES, '');
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  // Scientific notation is handled by the caller (Number()).
  const evidence = classifyCore(s);
  if (!evidence) return null;
  return { evidence, percent, ...(unit ? { unit } : {}), negative, core: s };
}

function classifyCore(s: string): NumberEvidence | null {
  if (/^\d+$/.test(s)) return NumberEvidence.PLAIN;
  if (/^\d{1,3}(\.\d{3}){2,}(,\d+)?$/.test(s) || /^\d{1,3}(\.\d{3})+,\d+$/.test(s)) return NumberEvidence.COMMA;
  if (/^\d{1,3}(,\d{3}){2,}(\.\d+)?$/.test(s) || /^\d{1,3}(,\d{3})+\.\d+$/.test(s)) return NumberEvidence.DOT;
  const comma = s.match(/^(\d*),(\d+)$/);
  if (comma) return comma[2].length === 3 && comma[1].length >= 1 && comma[1].length <= 3 ? NumberEvidence.AMBIGUOUS : NumberEvidence.COMMA;
  const dot = s.match(/^(\d*)\.(\d+)$/);
  if (dot) return dot[2].length === 3 && dot[1].length >= 1 && dot[1].length <= 3 ? NumberEvidence.AMBIGUOUS : NumberEvidence.DOT;
  return null;
}

/** Applies the column's style to one number text; percent → fraction. Null when it does not parse. */
export function parseNumberText(text: string, style: NumberStyle): number | null {
  const plain = text.trim();
  if (/^[+-]?\d+(\.\d+)?[eE][+-]?\d+$/.test(plain)) return Number(plain);
  const shape = numberShape(text);
  if (!shape) return null;
  const digits = style === NumberStyle.COMMA_DECIMAL
    ? shape.core.replace(/\./g, '').replace(',', '.')
    : shape.core.replace(/,/g, '');
  if ((digits.match(/\./g)?.length ?? 0) > 1) return null;
  const value = Number(digits);
  if (!Number.isFinite(value)) return null;
  const signed = shape.negative ? -value : value;
  return shape.percent ? signed / 100 : signed;
}

export interface DateParts {
  /** First and second numbers of a d/m/y or m/d/y date; null for ISO-ordered dates. */
  first: number | null;
  second: number | null;
  year: number;
  /** ISO-ordered (`yyyy-mm-dd`, `yyyy/mm/dd`): month and day are known. */
  month: number | null;
  day: number | null;
  hours: number;
  minutes: number;
  seconds: number;
  hasTime: boolean;
}

const ISO_DATE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const DMY_DATE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/;
const TIME_ONLY = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/;

function twoDigitYear(year: number): number {
  return year < 100 ? (year < 50 ? 2000 + year : 1900 + year) : year;
}

function to24h(hours: number, meridiem: string | undefined): number {
  if (!meridiem) return hours;
  const pm = meridiem.toLowerCase() === 'pm';
  if (hours === 12) return pm ? 12 : 0;
  return pm ? hours + 12 : hours;
}

export function dateParts(text: string): DateParts | null {
  const s = text.trim();
  const iso = s.match(ISO_DATE);
  if (iso) {
    const hasTime = iso[4] !== undefined;
    return {
      first: null, second: null, year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]),
      hours: hasTime ? Number(iso[4]) : 0, minutes: hasTime ? Number(iso[5]) : 0, seconds: iso[6] ? Number(iso[6]) : 0, hasTime,
    };
  }
  const dmy = s.match(DMY_DATE);
  if (dmy) {
    const hasTime = dmy[4] !== undefined;
    return {
      first: Number(dmy[1]), second: Number(dmy[2]), year: twoDigitYear(Number(dmy[3])), month: null, day: null,
      hours: hasTime ? to24h(Number(dmy[4]), dmy[7]) : 0, minutes: hasTime ? Number(dmy[5]) : 0, seconds: dmy[6] ? Number(dmy[6]) : 0, hasTime,
    };
  }
  return null;
}

export function timeParts(text: string): { hours: number; minutes: number; seconds: number } | null {
  const match = text.trim().match(TIME_ONLY);
  if (!match) return null;
  const hours = to24h(Number(match[1]), match[4]);
  const minutes = Number(match[2]);
  const seconds = match[3] ? Number(match[3]) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return { hours, minutes, seconds };
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

function validDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** ISO `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm:ss` for the column's day/month order; null when not a real date. */
export function formatDateParts(parts: DateParts, order: DateOrder, withTime: boolean): string | null {
  let month: number;
  let day: number;
  if (parts.month !== null && parts.day !== null) {
    month = parts.month;
    day = parts.day;
  } else if (order === DateOrder.MDY) {
    month = parts.first!;
    day = parts.second!;
  } else {
    day = parts.first!;
    month = parts.second!;
  }
  if (!validDate(parts.year, month, day)) return null;
  if (parts.hours > 23 || parts.minutes > 59 || parts.seconds > 59) return null;
  const date = `${pad(parts.year, 4)}-${pad(month)}-${pad(day)}`;
  return withTime ? `${date}T${pad(parts.hours)}:${pad(parts.minutes)}:${pad(parts.seconds)}` : date;
}

export function formatTime(parts: { hours: number; minutes: number; seconds: number }): string {
  return `${pad(parts.hours)}:${pad(parts.minutes)}:${pad(parts.seconds)}`;
}

/** A JS Date (UTC wall time from a reader) → ISO date, or datetime when it has a time of day. */
export function formatNativeDate(date: Date): { value: string; hasTime: boolean } | null {
  if (Number.isNaN(date.getTime())) return null;
  const iso = date.toISOString();
  const hasTime = !iso.endsWith('T00:00:00.000Z');
  return { value: hasTime ? iso.slice(0, 19) : iso.slice(0, 10), hasTime };
}

/**
 * Excel serial day → Date (UTC). 1900 system: serial 1 = 1900-01-01 and Lotus' fake 1900-02-29 (serial 60) is
 * mapped to 1900-02-28; 1904 system (old Mac files): serial 0 = 1904-01-01. Fractions are the time of day.
 */
export function excelSerialToDate(serial: number, date1904: boolean): Date | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return null;
  if (date1904) return new Date(EXCEL_EPOCH_1904_MS + Math.round(serial * MS_PER_DAY));
  const whole = Math.floor(serial);
  const fraction = serial - whole;
  let days: number;
  if (whole < 60) days = whole;
  else if (whole === 60) days = 59;
  else days = whole - 1;
  // Day 0 of this count is 1899-12-31.
  return new Date(Date.UTC(1899, 11, 31) + days * MS_PER_DAY + Math.round(fraction * MS_PER_DAY));
}

/** Leading-zero integers (`00123`) are codes, not numbers. */
export function hasLeadingZero(text: string): boolean {
  return /^0\d+$/.test(text.trim());
}
