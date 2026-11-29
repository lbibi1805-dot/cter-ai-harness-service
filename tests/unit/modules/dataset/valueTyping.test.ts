import { describe, expect, it } from 'vitest';
import {
  ColumnType,
  DateOrder,
  NumberStyle,
  WarningCode,
  excelSerialToDate,
  inferColumnType,
  normalizeCell,
  parseNumberText,
} from '../../../../src/modules/dataset';
import { column, readTables } from '../../../support/datasetFixture';

const infer = (values: (string | number | null)[], name = 'c') => inferColumnType(name, values, 0.95);
const meta = (values: (string | number | null)[], name = 'c') => {
  const i = infer(values, name);
  return { name, originalHeader: name, type: i.type, typeConfidence: i.confidence, nullable: true, ...(i.numberStyle ? { numberStyle: i.numberStyle } : {}), ...(i.dateOrder ? { dateOrder: i.dateOrder } : {}), ...(i.unit ? { unit: i.unit } : {}) };
};

/** U1: numbers, %, currency, ids, booleans; decided per column, never per cell. */
describe('column typing (U1)', () => {
  it('reads Vietnamese numbers 1.234,5 for the whole column', () => {
    const values = ['1.234,5', '12,75', '1.000.000', '3,1'];
    const i = infer(values);
    expect(i.type).toBe(ColumnType.DECIMAL);
    expect(i.numberStyle).toBe(NumberStyle.COMMA_DECIMAL);
    expect(values.map((v) => normalizeCell(v, meta(values)).value)).toEqual([1234.5, 12.75, 1000000, 3.1]);
  });

  it('reads international numbers 1,234.5', () => {
    expect(parseNumberText('1,234.5', NumberStyle.DOT_DECIMAL)).toBe(1234.5);
    expect(infer(['1,234.5', '2,000,000', '3.25']).numberStyle).toBe(NumberStyle.DOT_DECIMAL);
  });

  it('keeps an all-ambiguous column (1,234) as text with a warning', () => {
    const i = infer(['1,234', '2,500', '3,750']);
    expect(i.type).toBe(ColumnType.TEXT);
    expect(i.warnings.map((w) => w.code)).toContain(WarningCode.AMBIGUOUS_NUMBER_FORMAT);
  });

  it('percent, currency ₫ and booleans Có/Không', async () => {
    const { tables } = await readTables('percent-currency-bool.csv');
    const t = tables[0];
    expect(t.columns.map((c) => c.type)).toEqual([ColumnType.TEXT, ColumnType.PERCENT, ColumnType.CURRENCY, ColumnType.BOOLEAN]);
    expect(column(t, 'ty_le').values).toEqual([0.12, 0.075, 0.4, 0]);
    expect(column(t, 'gia').values).toEqual([120000, 85000, 1250000, 9000]);
    expect(t.columns[2].unit).toBe('₫');
    expect(column(t, 'con_hang').values).toEqual([true, false, true, false]);
  });

  it('leading-zero codes stay identifiers (never become 123)', async () => {
    const { tables, warnings } = await readTables('leading-zero-ids.csv');
    expect(tables[0].columns[0].type).toBe(ColumnType.IDENTIFIER);
    expect(column(tables[0], 'ma').values).toEqual(['00123', '00456', '00789', '01012']);
    expect(warnings).toContain(WarningCode.LEADING_ZERO_IDS);
  });

  it('mixed numbers and words: text + mixed_types with the share', () => {
    const i = infer(['10', '20', 'abc', '40', 'không rõ', '60']);
    expect(i.type).toBe(ColumnType.TEXT);
    expect(i.warnings[0].code).toBe(WarningCode.MIXED_TYPES);
  });

  it('identifier / categorical / text from distinct values', () => {
    expect(infer(['KH001', 'KH002', 'KH003', 'KH004', 'KH005', 'KH006']).type).toBe(ColumnType.IDENTIFIER);
    expect(infer(['Hà Nội', 'Huế', 'Hà Nội', 'Huế', 'Hà Nội', 'Huế']).type).toBe(ColumnType.CATEGORICAL);
    expect(infer(['một câu dài', 'câu khác hẳn', 'thêm câu nữa']).type).toBe(ColumnType.TEXT);
    expect(infer([null, '', 'NA', '#N/A']).type).toBe(ColumnType.EMPTY);
  });
});

/** U2: dates (dd/mm vs mm/dd, ambiguous, Excel 1900 bug and 1904). */
describe('dates (U2)', () => {
  it('decides dd/mm when a day is > 12', () => {
    const values = ['13/02/2026', '01/03/2026'];
    const i = infer(values);
    expect(i.type).toBe(ColumnType.DATE);
    expect(i.dateOrder).toBe(DateOrder.DMY);
    expect(values.map((v) => normalizeCell(v, meta(values)).value)).toEqual(['2026-02-13', '2026-03-01']);
  });

  it('decides mm/dd when the second number is > 12', () => {
    expect(infer(['02/13/2026', '03/01/2026']).dateOrder).toBe(DateOrder.MDY);
  });

  it('ambiguous column: warning, default dd/mm (Q7)', async () => {
    const { tables, warnings } = await readTables('ambiguous-dates.csv');
    expect(warnings).toContain(WarningCode.AMBIGUOUS_DATE_ORDER);
    expect(column(tables[0], 'ngay').values[0]).toBe('2026-02-01');
  });

  it('ISO dates and datetimes', () => {
    expect(infer(['2026-01-05', '2026-02-07']).type).toBe(ColumnType.DATE);
    const values = ['2026-01-05 08:30', '2026-02-07T17:45:10'];
    expect(infer(values).type).toBe(ColumnType.DATETIME);
    expect(normalizeCell(values[0], meta(values)).value).toBe('2026-01-05T08:30:00');
  });

  it('Excel 1900 serials incl. the fake 29/02/1900, and the 1904 system', () => {
    expect(excelSerialToDate(1, false)!.toISOString().slice(0, 10)).toBe('1900-01-01');
    expect(excelSerialToDate(59, false)!.toISOString().slice(0, 10)).toBe('1900-02-28');
    expect(excelSerialToDate(60, false)!.toISOString().slice(0, 10)).toBe('1900-02-28');
    expect(excelSerialToDate(61, false)!.toISOString().slice(0, 10)).toBe('1900-03-01');
    expect(excelSerialToDate(46000, false)!.toISOString().slice(0, 10)).toBe('2025-12-09');
    expect(excelSerialToDate(0, true)!.toISOString().slice(0, 10)).toBe('1904-01-01');
    expect(excelSerialToDate(45000, true)!.toISOString().slice(0, 10)).toBe('2027-03-16');
  });

  it('workbook date cells come out as ISO dates (1900 and 1904 files)', async () => {
    expect(column((await readTables('date1900.xlsx')).tables[0], 'ngay').values).toEqual(['1900-02-28', '1900-03-01', '2025-12-09']);
    expect(column((await readTables('date1904.xlsx')).tables[0], 'ngay').values).toEqual(['2027-03-16', '2027-03-17']);
  });
});
