import { NotFoundError, ValidationError } from '../../../shared/errors';
import {
  PROFILE_SEED,
  buildChartData,
  buildModellingCells,
  buildPythonCells,
  discoverRelations,
  frameOf,
  joinFrames,
  runAggregate,
  sampleRows,
  type AggregateResult,
  type AggregateSpec,
  type ChartRenderer,
  type ChartSpec,
  type DatasetManifest,
  type DatasetProfile,
  type DatasetRepository,
  chunkBytes,
  type ChunkSource,
  type DatasetChunk,
  type DatasetRow,
  type PythonCell,
  type RelationReport,
  type RelationTable,
  type SampleSpec,
  type TableHandle,
  type TableProfile,
} from '../domain';
import { RELATION_FD_SAMPLE_ROWS, RELATION_MAX_DISTINCT, RELATION_MIN_COVERAGE } from './constants/datasetQuery.constants';
import { newChartId } from './datasetIngest.service';
import type { DatasetSettings } from './interfaces/datasetService.interface';

export interface LoadedTable {
  manifest: DatasetManifest;
  index: number;
  table: TableHandle;
}

/** Decoded chunks shared by every tool call, bounded by size (DATASET_CACHE_MB), least recently used first out. */
class ChunkCache {
  private readonly entries = new Map<string, { chunk: DatasetChunk; bytes: number }>();
  bytes = 0;

  constructor(private readonly limit: number) {}

  get(key: string): DatasetChunk | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.chunk;
  }

  set(key: string, chunk: DatasetChunk): void {
    const bytes = chunkBytes(chunk);
    // A chunk bigger than the whole cache is used once and not kept.
    if (bytes > this.limit) return;
    this.delete(key);
    this.entries.set(key, { chunk, bytes });
    this.bytes += bytes;
    while (this.bytes > this.limit) this.delete(this.entries.keys().next().value!);
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.bytes;
  }

  forget(prefix: string): void {
    for (const key of [...this.entries.keys()]) if (key.startsWith(prefix)) this.delete(key);
  }
}

/**
 * Read side of the module (03 §1): profile, sample, aggregate DSL, charts, relations — all on the stored IR,
 * never the raw file, read chunk by chunk (06 §2.3): memory = the chunk being read + a size-bounded chunk cache,
 * whatever the table size.
 */
export class DatasetQueryService {
  private readonly cache: ChunkCache;

  constructor(
    private readonly repository: DatasetRepository,
    private readonly charts: ChartRenderer | null,
    private readonly settings: DatasetSettings,
  ) {
    this.cache = new ChunkCache(settings.cacheMb * 1024 * 1024);
  }

  /** Decoded chunks held right now (monitoring). */
  get cacheBytes(): number {
    return this.cache.bytes;
  }

  async manifest(id: string): Promise<DatasetManifest> {
    const manifest = await this.repository.readManifest(id);
    if (!manifest) throw new NotFoundError(`dataset ${id} not found (expired after DATASET_TTL_DAYS or never uploaded)`);
    return manifest;
  }

  async profile(id: string): Promise<DatasetProfile> {
    const profile = await this.repository.readProfile(id);
    if (!profile) throw new NotFoundError(`profile of dataset ${id} not found`);
    return profile;
  }

  async inspect(id: string): Promise<string> {
    const markdown = await this.repository.readInspect(id);
    if (markdown === null) throw new NotFoundError(`inspect report of dataset ${id} not found`);
    return markdown;
  }

  chart(id: string, chartId: string): Promise<Buffer | null> {
    return this.repository.readChart(id, chartId);
  }

  /** Default table = the first one; names match exactly, then case-insensitively. */
  async table(id: string, name?: string): Promise<LoadedTable> {
    const manifest = await this.manifest(id);
    let index = name ? manifest.tables.findIndex((t) => t.name === name) : 0;
    if (index < 0 && name) index = manifest.tables.findIndex((t) => t.name.toLowerCase() === name.toLowerCase());
    if (index < 0) throw new ValidationError(`table "${name}" not in dataset ${id}. Tables: ${manifest.tables.map((t) => t.name).join(', ')}`);
    const meta = manifest.tables[index];
    const prefix = `${id}:${manifest.irGeneration ?? manifest.encodingOverride ?? 'v1'}:${index}:`;
    const { repository, cache } = this;
    const chunks: ChunkSource = async function* () {
      for (let n = 0; n < meta.chunks; n++) {
        const key = `${prefix}${n}`;
        let chunk = cache.get(key);
        if (!chunk) {
          const loaded = await repository.readChunk(id, index, n, manifest);
          if (!loaded) throw new NotFoundError(`data of table "${meta.name}" (${id}) is missing on storage (chunk ${n})`);
          chunk = loaded;
          cache.set(key, chunk);
        }
        yield chunk;
      }
    };
    const table: TableHandle = { name: meta.name, columns: meta.columns, rowCount: meta.rowCount, emptyRows: 0, truncated: meta.truncated, warnings: [], chunks };
    return { manifest, index, table };
  }

  /** Drops cached chunks of one dataset (after a re-ingest). */
  forget(id: string): void {
    this.cache.forget(`${id}:`);
  }

  async tableProfile(id: string, name?: string): Promise<TableProfile> {
    const { manifest, index } = await this.table(id, name);
    const profile = await this.profile(id);
    return profile.tables.find((t) => t.name === manifest.tables[index].name) ?? profile.tables[index];
  }

  async sample(id: string, spec: SampleSpec): Promise<{ table: TableHandle; rows: DatasetRow[] }> {
    const { table } = await this.table(id, spec.table);
    return { table, rows: await sampleRows(table, spec, PROFILE_SEED) };
  }

  async aggregate(id: string, spec: AggregateSpec): Promise<AggregateResult> {
    const { table } = await this.table(id, spec.table);
    let frame = frameOf(table);
    if (spec.join) {
      const right = await this.table(id, spec.join.table);
      frame = joinFrames(frame, frameOf(right.table), right.table.name, spec.join.on);
    }
    return runAggregate(frame, spec, this.limits());
  }

  /** Renders one chart (03 §1 `dataset_chart`) and stores the PNG; the model only gets its id + the plotted numbers. */
  async renderChart(id: string, spec: ChartSpec): Promise<{ chartId: string; title: string; points: number }> {
    if (!this.charts) throw new ValidationError('charts are unavailable on this server (no canvas renderer)');
    const { table } = await this.table(id, spec.table);
    const data = await buildChartData(table, spec, this.limits(), PROFILE_SEED);
    const chartId = newChartId();
    await this.repository.saveChart(id, chartId, await this.charts.render(data));
    const points = data.series.reduce((sum, s) => sum + s.points.length, 0) + (data.boxes?.length ?? 0);
    return { chartId, title: data.title, points };
  }

  /** PK / FK / cardinality / FD across every table of the given datasets (03 §3.1). */
  async relations(ids: string[]): Promise<RelationReport> {
    const tables: RelationTable[] = [];
    const profiles: TableProfile[] = [];
    for (const id of ids) {
      const manifest = await this.manifest(id);
      const profile = await this.profile(id);
      for (let i = 0; i < manifest.tables.length; i++) {
        const { table } = await this.table(id, manifest.tables[i].name);
        tables.push({ name: ids.length > 1 || manifest.tables.length === 1 ? this.qualified(manifest, table.name, ids.length) : table.name, table });
        profiles.push(profile.tables.find((t) => t.name === table.name) ?? profile.tables[i]);
      }
    }
    return discoverRelations(tables, profiles, { minCoverage: RELATION_MIN_COVERAGE, maxDistinct: RELATION_MAX_DISTINCT, fdSampleRows: RELATION_FD_SAMPLE_ROWS });
  }

  async pythonCells(id: string, table?: string): Promise<PythonCell[]> {
    const manifest = await this.manifest(id);
    return buildPythonCells(manifest, await this.profile(id), table);
  }

  modellingCells(report: RelationReport): PythonCell[] {
    return buildModellingCells(report);
  }

  private qualified(manifest: DatasetManifest, table: string, datasetCount: number): string {
    const stem = manifest.sourceName.replace(/\.[^.]+$/, '');
    if (manifest.tables.length === 1) return datasetCount > 1 ? stem : table;
    return `${stem}/${table}`;
  }

  private limits() {
    return { maxRows: this.settings.queryMaxRows, maxGroups: this.settings.queryMaxGroups };
  }
}
