import type { RawCell, RowSource } from '../../domain';

/** Rows already in memory (SheetJS, small inputs) as a re-iterable row source. */
export function rowsOf(rows: RawCell[][]): RowSource {
  return async function* () {
    for (const row of rows) yield row;
  };
}
