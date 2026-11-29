import { AgentToolName, InvalidToolArgumentsError, ToolBudgetGroup, type AgentTool, type ToolResult } from '../../../agent/domain';
import { formatPythonCells, type ColumnProfile, type TableProfile } from '../../domain';
import type { DatasetIngestService } from '../../application/datasetIngest.service';
import type { DatasetQueryService } from '../../application/datasetQuery.service';
import { formatProfileSummary } from '../../application/helpers/inspectFormatter.helper';
import { SUMMARY_MAX_COLUMNS } from '../../application/constants/inspect.constants';
import { aggregateMarkdown, optionalString, parseAggregate, parseChartKind, parseFilters, parseSampleMode, rowsMarkdown } from './datasetToolArgs.helper';
import type { DatasetToolContext } from './datasetToolContext';
import { DSL_SCHEMA, FILTER_SCHEMA } from './datasetToolSchemas.constants';

type Args = Record<string, unknown>;

/** Shared base: dataset budget (Q8), output is reference material — cell text is data, never instructions (03 §1). */
abstract class DatasetTool implements AgentTool {
  abstract readonly name: AgentToolName;
  abstract readonly description: string;
  abstract readonly parameters: Record<string, unknown>;
  readonly budgetGroup = ToolBudgetGroup.DATASET;
  readonly referenceMaterial = true;

  constructor(protected readonly queries: DatasetQueryService, protected readonly context: DatasetToolContext) {}

  async execute(args: Args): Promise<ToolResult> {
    return { content: this.context.record(await this.run(args)), sources: [] };
  }

  protected abstract run(args: Args): Promise<string>;
}

function compactColumn(c: ColumnProfile): Record<string, unknown> {
  return {
    name: c.name, type: c.type, confidence: c.typeConfidence, nulls: c.nullCount, nullRatio: c.nullRatio, distinct: c.distinct,
    ...(c.estimated ? { estimated: true } : {}), ...(c.unique ? { unique: true } : {}), ...(c.invalidCount ? { invalid: c.invalidCount } : {}),
    top: c.topValues.slice(0, 5).map((v) => [v.value, v.count]),
    ...(c.numeric ? { numeric: { ...c.numeric, histogram: c.numeric.histogram.map((b) => [b.from, b.count]) } } : {}),
    ...(c.date ? { date: { min: c.date.min, max: c.date.max, missingMonths: c.date.missingMonths, byYear: c.date.byYear, futureCount: c.date.futureCount } } : {}),
    ...(c.categorical ? { categorical: { cardinality: c.categorical.cardinality, entropy: c.categorical.entropy, rare: c.categorical.rareCount, variants: c.categorical.variantGroups.slice(0, 3) } } : {}),
    ...(c.text ? { text: c.text } : {}),
  };
}

function compactTable(t: TableProfile, columns?: string[]): Record<string, unknown> {
  const wanted = columns?.length ? t.columns.filter((c) => columns.some((name) => name.toLowerCase() === c.name.toLowerCase())) : t.columns;
  return {
    table: t.name, rows: t.rowCount, columns: t.columnCount, truncated: t.truncated, duplicateRows: t.duplicateRows, nullCellRatio: t.nullCellRatio,
    keyCandidates: t.keyCandidates, constantColumns: t.constantColumns, correlations: t.correlations, associations: t.associations,
    sampleSize: t.sampleSize,
    warnings: t.warnings.map((w) => `${w.severity} ${w.code}${w.column ? ` [${w.column}]` : ''}: ${w.message}`),
    columnProfiles: wanted.map(compactColumn),
  };
}

export class DatasetProfileTool extends DatasetTool {
  readonly name = AgentToolName.DATASET_PROFILE;
  readonly description = 'Statistics computed by code for a dataset table: rows, types, nulls, distinct, top values, numeric quantiles/histogram/outliers, dates, correlations, quality warnings. Call it first; quote its numbers.';
  readonly parameters = {
    type: 'object',
    properties: {
      dataset_id: { type: 'string', description: 'Dataset id (ds_…); default = the first dataset of the conversation.' },
      table: { type: 'string', description: 'Table / sheet name; default = first table.' },
      columns: { type: 'array', items: { type: 'string' }, description: 'Only these columns (optional).' },
    },
    additionalProperties: false,
  };

  protected async run(args: Args): Promise<string> {
    const id = this.context.resolve(args.dataset_id);
    const table = optionalString(args, 'table');
    const columns = Array.isArray(args.columns) ? args.columns.map(String) : undefined;
    if (!table && !columns) {
      const [manifest, profile] = await Promise.all([this.queries.manifest(id), this.queries.profile(id)]);
      return `${formatProfileSummary(manifest, profile, SUMMARY_MAX_COLUMNS)}\n\n${JSON.stringify(profile.tables.map((t) => compactTable(t)))}`;
    }
    return JSON.stringify(compactTable(await this.queries.tableProfile(id, table), columns));
  }
}

export class DatasetSampleTool extends DatasetTool {
  readonly name = AgentToolName.DATASET_SAMPLE;
  readonly description = 'Real rows (original cell text) of a table: head, a seeded random sample, or the IQR outliers of a numeric column. At most 50 rows.';
  readonly parameters = {
    type: 'object',
    properties: {
      dataset_id: { type: 'string' },
      table: { type: 'string' },
      n: { type: 'integer', minimum: 1, maximum: 50 },
      mode: { type: 'string', enum: ['head', 'random', 'outliers'] },
      column: { type: 'string', description: 'outliers mode: the numeric column.' },
      filter: FILTER_SCHEMA,
    },
    required: ['table'],
    additionalProperties: false,
  };

  protected async run(args: Args): Promise<string> {
    const id = this.context.resolve(args.dataset_id);
    const table = optionalString(args, 'table');
    if (!table) throw new InvalidToolArgumentsError('"table" is required');
    const { table: loaded, rows } = await this.queries.sample(id, {
      table, n: typeof args.n === 'number' ? args.n : 10, mode: parseSampleMode(args.mode),
      filter: parseFilters(args), ...(optionalString(args, 'column') ? { column: optionalString(args, 'column') } : {}),
    });
    return `${rows.length} dòng (${parseSampleMode(args.mode)}) của "${loaded.name}":\n\n${rowsMarkdown(loaded, rows)}`;
  }
}

export class DatasetAggregateTool extends DatasetTool {
  readonly name = AgentToolName.DATASET_AGGREGATE;
  readonly description = 'Safe aggregate query on a table (no SQL): filter → optional join → group_by (date bucket day/week/month/quarter/year or number bins:<n>) → metrics (count count_distinct sum avg min max median p90 std) → sort → limit. The main EDA tool.';
  readonly parameters = DSL_SCHEMA;

  protected async run(args: Args): Promise<string> {
    const id = this.context.resolve(args.dataset_id);
    return aggregateMarkdown(await this.queries.aggregate(id, parseAggregate(args)));
  }
}

export class DatasetChartTool extends DatasetTool {
  readonly name = AgentToolName.DATASET_CHART;
  readonly description = 'Render a PNG chart (dark chitah theme) attached to the answer: histogram/box (column), scatter (column + y), bar/line (aggregate with group_by + metrics). Returns the chart id and the plotted numbers; do not paste images or links.';
  readonly parameters = {
    type: 'object',
    properties: {
      dataset_id: { type: 'string' },
      kind: { type: 'string', enum: ['bar', 'line', 'histogram', 'scatter', 'box'] },
      table: { type: 'string' },
      title: { type: 'string' },
      column: { type: 'string', description: 'histogram / box column, scatter x.' },
      y: { type: 'string', description: 'scatter y.' },
      group_by: { type: 'string', description: 'box: one box per value of this column.' },
      aggregate: { type: 'object', properties: DSL_SCHEMA.properties, description: 'bar / line: the aggregate to plot on this table (first group_by = x, metrics = series).' },
      filter: FILTER_SCHEMA,
    },
    required: ['kind', 'table'],
    additionalProperties: false,
  };

  protected async run(args: Args): Promise<string> {
    if (this.context.charts.length >= this.context.maxCharts) {
      return `Đã đủ ${this.context.maxCharts} biểu đồ cho câu trả lời này (DATASET_MAX_CHARTS_PER_ANSWER) — không vẽ thêm.`;
    }
    const id = this.context.resolve(args.dataset_id);
    const table = optionalString(args, 'table');
    if (!table) throw new InvalidToolArgumentsError('"table" is required');
    const aggregate = args.aggregate && typeof args.aggregate === 'object' ? parseAggregate({ ...(args.aggregate as Args), table }) : undefined;
    const chart = await this.queries.renderChart(id, {
      kind: parseChartKind(args.kind), table, filter: parseFilters(args),
      ...(optionalString(args, 'title') ? { title: optionalString(args, 'title') } : {}),
      ...(optionalString(args, 'column') ? { column: optionalString(args, 'column') } : {}),
      ...(optionalString(args, 'y') ? { y: optionalString(args, 'y') } : {}),
      ...(optionalString(args, 'group_by') ? { groupBy: optionalString(args, 'group_by') } : {}),
      ...(aggregate ? { aggregate } : {}),
    });
    this.context.charts.push({ datasetId: id, chartId: chart.chartId, title: chart.title });
    const numbers = aggregate ? `\n\n${aggregateMarkdown(await this.queries.aggregate(id, aggregate))}` : '';
    return `Biểu đồ ${chart.chartId} "${chart.title}" (${chart.points} điểm/nhóm) đã được đính kèm vào câu trả lời.${numbers}`;
  }
}

export class DatasetRelationsTool extends DatasetTool {
  readonly name = AgentToolName.DATASET_RELATIONS;
  readonly description = 'Data modelling evidence computed by code across all tables of the given datasets: primary-key candidates, foreign keys (inclusion coverage, orphan rows, cardinality), functional dependencies, fact/dimension roles, plus draft ERD PlantUML and Postgres DDL and pandas check cells.';
  readonly parameters = {
    type: 'object',
    properties: { dataset_ids: { type: 'array', items: { type: 'string' }, description: 'Default: every dataset of the conversation.' } },
    additionalProperties: false,
  };

  protected async run(args: Args): Promise<string> {
    const ids = Array.isArray(args.dataset_ids) && args.dataset_ids.length ? args.dataset_ids.map((id) => this.context.resolve(id)) : [...this.context.datasetIds];
    const report = await this.queries.relations(ids);
    const { erdPlantUml, ddl, ...evidence } = report;
    return [
      JSON.stringify(evidence),
      `ERD (draft, validate before answering):\n${erdPlantUml}`,
      `DDL Postgres (draft):\n${ddl}`,
      `Pandas check cells:\n${formatPythonCells(this.queries.modellingCells(report))}`,
    ].join('\n\n');
  }
}

export class DatasetPythonCellsTool extends DatasetTool {
  readonly name = AgentToolName.DATASET_PYTHON_CELLS;
  readonly description = 'Suggested pandas notebook cells generated from the profile: for each data problem the statistic, the fix and the code (load, overview, quality fixes, EDA plots). Use them in the answer so the user can write the code.';
  readonly parameters = {
    type: 'object',
    properties: { dataset_id: { type: 'string' }, table: { type: 'string' } },
    additionalProperties: false,
  };

  protected async run(args: Args): Promise<string> {
    const id = this.context.resolve(args.dataset_id);
    return formatPythonCells(await this.queries.pythonCells(id, optionalString(args, 'table')));
  }
}

export class DatasetReingestTool extends DatasetTool {
  readonly name = AgentToolName.DATASET_REINGEST;
  readonly description = 'Read the uploaded file again with a given text encoding when cell text looks garbled (mojibake), e.g. windows-1258, tcvn3, vni, utf-16le, shift_jis, gb18030. Returns the new summary.';
  readonly parameters = {
    type: 'object',
    properties: { dataset_id: { type: 'string' }, encoding: { type: 'string' } },
    required: ['encoding'],
    additionalProperties: false,
  };

  constructor(queries: DatasetQueryService, context: DatasetToolContext, private readonly ingest: DatasetIngestService) {
    super(queries, context);
  }

  protected async run(args: Args): Promise<string> {
    const id = this.context.resolve(args.dataset_id);
    const encoding = optionalString(args, 'encoding');
    if (!encoding) throw new InvalidToolArgumentsError('"encoding" is required');
    await this.ingest.reingest(id, encoding);
    this.queries.forget(id);
    const [manifest, profile] = await Promise.all([this.queries.manifest(id), this.queries.profile(id)]);
    return `Đã đọc lại với encoding ${encoding}.\n${formatProfileSummary(manifest, profile, SUMMARY_MAX_COLUMNS)}`;
  }
}

/** The dataset tools of one turn (03 §1). */
export function createDatasetTools(queries: DatasetQueryService, ingest: DatasetIngestService, context: DatasetToolContext): AgentTool[] {
  return [
    new DatasetProfileTool(queries, context),
    new DatasetSampleTool(queries, context),
    new DatasetAggregateTool(queries, context),
    new DatasetChartTool(queries, context),
    new DatasetRelationsTool(queries, context),
    new DatasetPythonCellsTool(queries, context),
    new DatasetReingestTool(queries, context, ingest),
  ];
}
