import type { PythonCellStage } from '../enums/dataset.enums';

/** A suggested notebook cell (user request 29/11): the problem the numbers show, the fix, and pandas code to write it. */
export interface PythonCell {
  /** Short title, e.g. `Dòng trùng lặp`. */
  title: string;
  /** What the statistics show, with the number (from the profile). */
  problem: string;
  /** What to do about it. */
  solution: string;
  /** pandas code; `df` is the table loaded by the first cell. */
  code: string;
  /** Load / overview / quality / eda / modelling — the order the cells should run in. */
  stage: PythonCellStage;
}
