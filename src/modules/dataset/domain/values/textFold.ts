/** `Hà Nội` → `ha noi`: strips diacritics (đ → d), lower-cases and collapses spaces/punctuation. */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036F]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** SQL / Python-safe identifier: `Doanh thu / Q1` → `doanh_thu_q1`; empty → `col`; starting with a digit → `c_…`. */
export function toSnakeIdentifier(text: string, fallback = 'col'): string {
  const base = foldText(text).replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '').slice(0, 60);
  if (!base) return fallback;
  return /^\d/.test(base) ? `c_${base}` : base;
}

/** Python string literal (single quotes). */
export function pyString(text: string): string {
  return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
}

/** Markdown table cell: pipes and line breaks escaped, long values cut. */
export function mdCell(text: string, max = 60): string {
  const flat = text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function formatNumber(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return value.toLocaleString('en-US');
  return value.toLocaleString('en-US', { maximumFractionDigits: digits });
}

export function formatPercent(ratio: number, digits = 1): string {
  return `${(ratio * 100).toFixed(digits)}%`;
}
