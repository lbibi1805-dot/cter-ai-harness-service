import type { DatasetWarning } from './dataset.interface';

/** One table found in a sheet / file (06 §2.2 lượt A): row ranges are indexes of the source rows. */
export interface TablePlan {
  name: string;
  /** First source row of the table (titles included). */
  start: number;
  end: number;
  /** Data rows are the non-blank rows in [dataStart, dataEnd) (header / titles before, total rows after). */
  dataStart: number;
  dataEnd: number;
  /** Final column names (cleaned, `_extra` included). */
  header: string[];
  hasHeader: boolean;
  /** Source cells kept per row (before `_extra`). */
  tableWidth: number;
  extra: boolean;
  emptyRows: number;
  warnings: DatasetWarning[];
}

export interface StructurePlan {
  rows: number;
  tables: TablePlan[];
}
