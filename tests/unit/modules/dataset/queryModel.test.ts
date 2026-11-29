import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  AggregateFn,
  Cardinality,
  ChartKind,
  DateBucket,
  FilterOp,
  PythonCellStage,
  SampleMode,
  SortDirection,
  TableRole,
  buildChartData,
  buildModellingCells,
  buildPythonCells,
  discoverRelations,
  frameOf,
  joinFrames,
  parseDatasetCommand,
  profileTable,
  runAggregate,
  sampleRows,
  DatasetTask,
  ModelStyle,
  type DatasetManifest,
  type DatasetProfile,
  type RelationTable,
} from '../../../../src/modules/dataset';
import { column, profileOptions, readTables } from '../../../support/datasetFixture';

const LIMITS = { maxRows: 200, maxGroups: 1000 };

async function orders() {
  return (await readTables('orders.csv')).tables[0];
}

/** U8: the aggregate DSL (03 §1.1). */
describe('dataset_aggregate DSL (U8)', () => {
  it('sum / count by month, sorted', async () => {
    const t = await orders();
    const result = await runAggregate(frameOf(t), {
      table: 'orders', groupBy: [{ col: 'ngay_dat', bucket: DateBucket.MONTH }],
      metrics: [{ fn: AggregateFn.SUM, col: 'thanh_tien', as: 'doanh_thu' }, { fn: AggregateFn.COUNT, as: 'so_don' }],
      sort: [{ by: 'ngay_dat_month', dir: SortDirection.ASC }],
    }, LIMITS);
    expect(result.columns).toEqual(['ngay_dat_month', 'doanh_thu', 'so_don']);
    expect(result.rows.map((r) => r[0])).not.toContain('2026-07');
    expect(result.rows.reduce((s, r) => s + (r[2] as number), 0)).toBe(61);
    const total = (column(t, 'thanh_tien').values as number[]).reduce((a, b) => a + b, 0);
    expect(result.rows.reduce((s, r) => s + (r[1] as number), 0)).toBe(total);
  });

  it('filters (in, between, is_null, contains) and limit', async () => {
    const t = await orders();
    const delivered = await runAggregate(frameOf(t), { table: 'orders', filter: [{ col: 'trang_thai', op: FilterOp.IN, value: ['Đã giao'] }], metrics: [{ fn: AggregateFn.COUNT }] }, LIMITS);
    expect(delivered.rows[0][0]).toBe(column(t, 'trang_thai').values.filter((v) => v === 'Đã giao').length);
    const between = await runAggregate(frameOf(t), { table: 'orders', filter: [{ col: 'so_luong', op: FilterOp.BETWEEN, value: [2, 3] }] }, LIMITS);
    expect(between.matchedRows).toBe((column(t, 'so_luong').values as number[]).filter((v) => v >= 2 && v <= 3).length);
    const nulls = await runAggregate(frameOf(t), { table: 'orders', filter: [{ col: 'ghi_chu', op: FilterOp.IS_NULL }] }, LIMITS);
    expect(nulls.matchedRows).toBe(column(t, 'ghi_chu').values.filter((v) => v === null).length);
    const limited = await runAggregate(frameOf(t), { table: 'orders', groupBy: [{ col: 'ma_don' }], limit: 5 }, LIMITS);
    expect(limited.rows).toHaveLength(5);
    expect(limited.truncated).toBe(true);
  });

  it('number bins, median / p90 / std', async () => {
    const t = await orders();
    const bins = await runAggregate(frameOf(t), { table: 'orders', groupBy: [{ col: 'don_gia', bucket: 'bins:3' }] }, LIMITS);
    expect(bins.rows.length).toBeLessThanOrEqual(3);
    const stats = await runAggregate(frameOf(t), { table: 'orders', metrics: [{ fn: AggregateFn.MEDIAN, col: 'so_luong' }, { fn: AggregateFn.P90, col: 'so_luong' }, { fn: AggregateFn.STD, col: 'so_luong' }] }, LIMITS);
    expect(stats.rows[0].every((v) => typeof v === 'number')).toBe(true);
  });

  it('validates column names, ops, numeric metrics and the group cap', async () => {
    const f = frameOf(await orders());
    await expect(runAggregate(f, { table: 'o', groupBy: [{ col: 'nope' }] }, LIMITS)).rejects.toThrow(/unknown column "nope"/);
    await expect(runAggregate(f, { table: 'o', metrics: [{ fn: AggregateFn.SUM, col: 'tinh' }] }, LIMITS)).rejects.toThrow(/needs a numeric column/);
    await expect(runAggregate(f, { table: 'o', filter: [{ col: 'tinh', op: 'like' as FilterOp, value: 'x' }] }, LIMITS)).rejects.toThrow(/unknown op/);
    await expect(runAggregate(f, { table: 'o', groupBy: [{ col: 'tinh', bucket: DateBucket.MONTH }] }, LIMITS)).rejects.toThrow(/needs a date column/);
    await expect(runAggregate(f, { table: 'o', groupBy: [{ col: 'ma_don' }] }, { maxRows: 10, maxGroups: 5 })).rejects.toThrow(/DATASET_QUERY_MAX_GROUPS/);
  });

  it('join orders → customers by ma_kh (left join, joined columns "<table>.<col>")', async () => {
    const customers = (await readTables('customers.csv')).tables[0];
    const joined = joinFrames(frameOf(await orders()), frameOf(customers), 'customers', [['ma_kh', 'ma_kh']]);
    expect(joined.columns).toContain('customers.hang');
    const byTier = await runAggregate(joined, { table: 'o', groupBy: [{ col: 'customers.hang' }], metrics: [{ fn: AggregateFn.COUNT }] }, LIMITS);
    expect(byTier.rows.reduce((s, r) => s + (r[1] as number), 0)).toBe(61);
    expect(byTier.rows.some((r) => r[0] === null)).toBe(true);
  });

  it('samples: head, seeded random, outliers', async () => {
    const t = await orders();
    expect((await sampleRows(t, { table: 'o', n: 3, mode: SampleMode.HEAD }, 1)).map((r) => r.o[0])).toEqual(['DH0001', 'DH0002', 'DH0003']);
    expect(await sampleRows(t, { table: 'o', n: 5, mode: SampleMode.RANDOM }, 1)).toEqual(await sampleRows(t, { table: 'o', n: 5, mode: SampleMode.RANDOM }, 1));
    expect((await sampleRows(t, { table: 'o', n: 1, mode: SampleMode.OUTLIERS, column: 'so_luong' }, 1))[0].v[5]).toBe(500);
  });

  it('chart data for every chart kind', async () => {
    const t = await orders();
    expect((await buildChartData(t, { kind: ChartKind.HISTOGRAM, table: 'o', column: 'don_gia' }, LIMITS, 1)).series[0].points.reduce((s, p) => s + p.y, 0)).toBe(61);
    expect((await buildChartData(t, { kind: ChartKind.BOX, table: 'o', column: 'so_luong', groupBy: 'trang_thai' }, LIMITS, 1)).boxes!.length).toBeGreaterThan(0);
    expect((await buildChartData(t, { kind: ChartKind.SCATTER, table: 'o', column: 'so_luong', y: 'thanh_tien' }, LIMITS, 1)).series[0].points).toHaveLength(61);
    const bar = await buildChartData(t, { kind: ChartKind.BAR, table: 'o', aggregate: { table: 'o', groupBy: [{ col: 'tinh' }], metrics: [{ fn: AggregateFn.SUM, col: 'thanh_tien' }] } }, LIMITS, 1);
    expect(bar.series[0].points.length).toBeGreaterThan(3);
    await expect(buildChartData(t, { kind: ChartKind.LINE, table: 'o' }, LIMITS, 1)).rejects.toThrow(/needs "aggregate"/);
  });

  it('/inspect /eda /model commands', () => {
    expect(parseDatasetCommand('/inspect')).toEqual({ task: DatasetTask.INSPECT, question: '' });
    expect(parseDatasetCommand('/eda doanh thu theo tháng?')).toEqual({ task: DatasetTask.EDA, question: 'doanh thu theo tháng?' });
    expect(parseDatasetCommand('/model star cho báo cáo')).toEqual({ task: DatasetTask.MODEL, question: 'cho báo cáo', modelStyle: ModelStyle.STAR });
    expect(parseDatasetCommand('hỏi thường /eda')).toBeNull();
  });
});

async function relationInput(): Promise<{ tables: RelationTable[]; profiles: Awaited<ReturnType<typeof profileTable>>[] }> {
  const tables: RelationTable[] = [];
  for (const name of ['customers.csv', 'orders.csv', 'products.csv']) {
    const t = (await readTables(name)).tables[0];
    tables.push({ name: t.name, table: t });
  }
  const profiles = [];
  for (const t of tables) profiles.push(await profileTable(t.table, profileOptions()));
  return { tables, profiles };
}

/** U8 / AC6: modelling on customers ← orders → products. */
describe('dataset_relations (AC6)', () => {
  it('finds the PKs, both FKs with coverage / orphans, cardinality and roles', async () => {
    const { tables, profiles } = await relationInput();
    const report = await discoverRelations(tables, profiles, { minCoverage: 0.9, maxDistinct: 100_000, fdSampleRows: 5000 });
    const pk = (table: string) => report.primaryKeys.find((p) => p.table === table)?.columns;
    expect(pk('customers')).toEqual(['ma_kh']);
    expect(pk('products')).toEqual(['ma_sp']);
    const toCustomers = report.foreignKeys.find((f) => f.fromTable === 'orders' && f.toTable === 'customers')!;
    expect(toCustomers.fromColumn).toBe('ma_kh');
    expect(toCustomers.orphanRows).toBe(1);
    expect(toCustomers.orphanExamples).toEqual(['KH099']);
    expect(toCustomers.coverage).toBeLessThan(1);
    expect(toCustomers.cardinality).toBe(Cardinality.ONE_TO_MANY);
    const toProducts = report.foreignKeys.find((f) => f.fromTable === 'orders' && f.toTable === 'products')!;
    expect([toProducts.fromColumn, toProducts.coverage, toProducts.orphanRows]).toEqual(['ma_sp', 1, 0]);
    expect(report.foreignKeys.some((f) => f.fromColumn === 'so_luong')).toBe(false);
    expect(report.roles.find((r) => r.table === 'orders')!.role).toBe(TableRole.FACT);
    expect(report.roles.find((r) => r.table === 'customers')!.role).toBe(TableRole.DIMENSION);
  });

  it('the generated DDL runs on Postgres (PGlite) and enforces the keys', async () => {
    const { tables, profiles } = await relationInput();
    const report = await discoverRelations(tables, profiles, { minCoverage: 0.9, maxDistinct: 100_000, fdSampleRows: 5000 });
    const db = new PGlite();
    await db.exec(report.ddl);
    await db.exec(`INSERT INTO "customers" ("ma_kh", "ten_kh", "tinh", "ngay_dang_ky", "hang") VALUES ('KH001', 'A', 'Hà Nội', '2025-01-01', 'Vàng')`);
    await db.exec(`INSERT INTO "products" ("ma_sp", "ten_sp", "gia") VALUES ('SP01', 'x', 1)`);
    await expect(db.exec(`INSERT INTO "customers" ("ma_kh", "ten_kh", "tinh", "ngay_dang_ky", "hang") VALUES ('KH001', 'B', 'Huế', '2025-01-02', 'Bạc')`)).rejects.toThrow();
    await expect(db.exec(`INSERT INTO "orders" ("ma_don", "ngay_dat", "ma_kh", "tinh", "ma_sp", "so_luong", "don_gia", "thanh_tien", "trang_thai") VALUES ('DH1', '2026-01-01', 'KH404', 'Huế', 'SP01', 1, 1, 1, 'Hủy')`)).rejects.toThrow();
    await db.close();
  });

  it('the ERD draft is PlantUML with every entity and relation', async () => {
    const { tables, profiles } = await relationInput();
    const { erdPlantUml } = await discoverRelations(tables, profiles, { minCoverage: 0.9, maxDistinct: 100_000, fdSampleRows: 5000 });
    expect(erdPlantUml.startsWith('@startuml')).toBe(true);
    expect(erdPlantUml.trim().endsWith('@enduml')).toBe(true);
    expect(erdPlantUml).toMatch(/entity "orders" as orders/);
    expect(erdPlantUml).toMatch(/customers \|\|--o\{ orders/);
    expect(erdPlantUml).toMatch(/products \|\|--o\{ orders/);
  });
});

/** User request 29/11: problem → solution → pandas cell. */
describe('suggested pandas cells', () => {
  function manifestOf(format = 'delimited', delimiter = ','): DatasetManifest {
    return { id: 'ds_x', sourceName: 'orders.csv', sourceFormat: format as DatasetManifest['sourceFormat'], reader: 'r', sizeBytes: 1, sha256: '', createdAt: '', encoding: 'utf-8', delimiter, tables: [], warnings: [], conversations: [], inspectCharts: [] };
  }

  it('a cell per quality problem, with the profile numbers and concrete code', async () => {
    const { tables } = await readTables('orders-semicolon-vn.csv');
    const tp = await profileTable(tables[0], profileOptions());
    const profile = { tables: [tp], tableCount: 1 } as DatasetProfile;
    const cells = buildPythonCells(manifestOf('delimited', ';'), profile);
    expect(cells[0].stage).toBe(PythonCellStage.LOAD);
    expect(cells[0].code).toContain("pd.read_csv('orders.csv', sep=';', encoding='utf-8', decimal=',', thousands='.'");
    expect(cells[0].code).toContain("pd.to_datetime(df['ngay_dat'], dayfirst=True");
    const titles = cells.map((c) => c.title);
    expect(titles).toEqual(expect.arrayContaining(['Dòng trùng lặp', 'Thiếu dữ liệu — ghi_chu', 'Ngoại lệ — so_luong', 'Giá trị viết khác nhau — tinh']));
    const variants = cells.find((c) => c.title === 'Giá trị viết khác nhau — tinh')!;
    expect(variants.code).toMatch(/'Ha Noi': 'Hà Nội'|'hà nội': 'Hà Nội'/);
    expect(cells.some((c) => c.stage === PythonCellStage.EDA && c.code.includes("to_period('M')"))).toBe(true);
    for (const cell of cells) expect(cell.problem.length && cell.solution.length && cell.code.length).toBeTruthy();
  });

  it('modelling cells check keys and orphan foreign keys', async () => {
    const { tables, profiles } = await relationInput();
    const cells = buildModellingCells(await discoverRelations(tables, profiles, { minCoverage: 0.9, maxDistinct: 100_000, fdSampleRows: 5000 }));
    const fk = cells.find((c) => c.title.startsWith('Khoá ngoại — orders.ma_kh'))!;
    expect(fk.problem).toContain('1 dòng mồ côi');
    expect(fk.code).toContain("indicator=True");
  });
});
