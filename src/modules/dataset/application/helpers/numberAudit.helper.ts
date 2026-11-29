const NUMBER = /-?\d[\d.,]*\d|\d/g;
/** Years are not "statistics" to trace. */
const YEAR = /^(19|20)\d{2}$/;
const DOT_GROUPED = /^-?[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/;
const COMMA_GROUPED = /^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;

/** Every value a number text may mean: `1.234` is 1234 (VN grouping) or 1.234 (decimal); `0.153` only 0.153. */
function readings(token: string): number[] {
  const values: number[] = [];
  if (DOT_GROUPED.test(token)) values.push(Number(token.replace(/\./g, '').replace(',', '.')));
  if (COMMA_GROUPED.test(token)) values.push(Number(token.replace(/,/g, '')));
  if ((token.match(/[.,]/g)?.length ?? 0) <= 1) values.push(Number(token.replace(',', '.')));
  return values.filter(Number.isFinite);
}

/** Canonical spellings of a value: as is, rounded to 0–2 decimals, and as a percentage of a fraction. */
function forms(value: number): string[] {
  const out = [String(value), String(Math.round(value)), value.toFixed(1), value.toFixed(2)];
  if (Math.abs(value) <= 1) out.push((value * 100).toFixed(1), String(Math.round(value * 100)));
  return out;
}

/**
 * Numbers in the answer that appear in no tool output of the run (03 §2 "mỗi con số … đến từ một tool call").
 * Heuristic, used for a log warning only: integers ≤ 12, years and numbers inside code blocks are ignored.
 */
export function untracedNumbers(answer: string, toolOutputs: readonly string[]): string[] {
  const known = new Set<string>();
  for (const output of toolOutputs) for (const token of output.match(NUMBER) ?? []) for (const value of readings(token)) for (const form of forms(value)) known.add(form);
  const missing: string[] = [];
  const body = answer.replace(/```[\s\S]*?```/g, '');
  for (const token of body.match(NUMBER) ?? []) {
    const values = readings(token);
    if (YEAR.test(token) || values.some((v) => Number.isInteger(v) && Math.abs(v) <= 12)) continue;
    const traced = values.some((value) => forms(value).some((form) => known.has(form)));
    if (!traced) missing.push(token);
  }
  return [...new Set(missing)];
}
