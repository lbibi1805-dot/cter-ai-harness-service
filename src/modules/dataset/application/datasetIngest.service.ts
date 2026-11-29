import * as crypto from 'crypto';
import { logger } from '../../../shared/logging/logger';
import { sha256Hex } from '../../../shared/storage';
import {
  CHART_ID_PREFIX,
  CORRELATION_THRESHOLD,
  ChartKind,
  DATASET_ID_PREFIX,
  DATASET_LOG_TAG,
  DatasetRejectedError,
  HIGH_NULL_RATIO,
  NUMERIC_TYPES,
  PROFILE_SEED,
  WarningCode,
  WarningSeverity,
  buildChartData,
  buildPythonCells,
  buildTables,
  profileTable,
  type ChartRenderer,
  type ChunkSource,
  type ConversationDatasetEntry,
  type DatasetManifest,
  type DatasetProfile,
  type DatasetRepository,
  type DatasetTableInfo,
  type DatasetWarning,
  type TableHandle,
  type TableProfile,
  type TabularFileReader,
} from '../domain';
import { formatInspect } from './helpers/inspectFormatter.helper';
import { Semaphore } from './helpers/semaphore.helper';
import { DatasetSwitch } from './datasetSwitch.service';
import type { DatasetSettings, DatasetSummary, IngestRequest } from './interfaces/datasetService.interface';

/** Column chunks (06 §2.1). */
const IR_VERSION = 2;

export function newDatasetId(): string {
  return `${DATASET_ID_PREFIX}${crypto.randomBytes(12).toString('hex')}`;
}

export function newChartId(): string {
  return `${CHART_ID_PREFIX}${crypto.randomBytes(8).toString('hex')}`;
}

export function summarize(manifest: DatasetManifest, reused: boolean): DatasetSummary {
  return {
    id: manifest.id,
    name: manifest.sourceName,
    format: manifest.sourceFormat,
    ...(manifest.encoding ? { encoding: manifest.encoding } : {}),
    tables: manifest.tables.map((t) => ({ name: t.name, rows: t.rowCount, columns: t.columnCount, truncated: t.truncated })),
    totalRows: manifest.tables.reduce((sum, t) => sum + t.rowCount, 0),
    warnings: manifest.warnings.length,
    reused,
    createdAt: manifest.createdAt,
  };
}

/**
 * Ingest pipeline (02 §1): limits → sniff → read → structure → IR → profile (once, cached: D5) → R2.
 * Identical bytes are not parsed twice (sha256 index); the dataset is attached to the conversation it came in.
 */
export class DatasetIngestService {
  private readonly gate: Semaphore;

  constructor(
    private readonly repository: DatasetRepository,
    private readonly reader: TabularFileReader,
    private readonly charts: ChartRenderer | null,
    private readonly settings: DatasetSettings,
    private readonly now: () => Date = () => new Date(),
    private readonly switcher: DatasetSwitch = new DatasetSwitch(true, null),
  ) {
    this.gate = new Semaphore(settings.maxConcurrentIngest);
  }

  private run(fileName: string, build: (sample: () => void) => Promise<DatasetManifest>): Promise<DatasetManifest> {
    return this.gate.run(() => this.switcher.track(fileName, build, (m) => m.tables.reduce((s, t) => s + t.rowCount, 0)));
  }

  async ingest(request: IngestRequest): Promise<DatasetSummary> {
    const { bytes, fileName } = request;
    if (!this.switcher.active) throw new DatasetRejectedError('Dữ liệu bảng đang tắt trên monitoring — file được gửi như tệp đính kèm thường', false);
    if (bytes.length > this.settings.limits.maxBytes) {
      throw new DatasetRejectedError(`File ${(bytes.length / 1048576).toFixed(1)} MB vượt giới hạn ${Math.round(this.settings.limits.maxBytes / 1048576)} MB (DATASET_MAX_BYTES)`, true, 'Lọc bớt dòng/cột hoặc nén .zip/.gz rồi gửi lại.');
    }
    const sha = sha256Hex(bytes);
    if (!request.encoding) {
      const existing = await this.reuse(sha);
      if (existing) {
        if (request.conversationKey) await this.attach(existing, request.conversationKey);
        logger.info(`${DATASET_LOG_TAG} ${existing.id} reused for "${fileName}" (same sha256)`);
        return summarize(existing, true);
      }
    }
    const id = newDatasetId();
    const manifest = await this.run(fileName, (sample) => this.build(id, bytes, fileName, sha, request.encoding, request.conversationKey ? [request.conversationKey] : [], undefined, sample));
    if (!request.encoding) await this.repository.rememberSha(sha, manifest.id);
    if (request.conversationKey) await this.attach(manifest, request.conversationKey, false);
    return summarize(manifest, false);
  }

  /** `dataset_reingest` (02 §5): read the stored raw file again with a forced encoding, same id. */
  async reingest(id: string, encoding: string): Promise<DatasetManifest> {
    const manifest = await this.repository.readManifest(id);
    if (!manifest) throw new DatasetRejectedError(`Không có dataset ${id}`, true);
    const raw = await this.repository.readRaw(id, manifest.sourceName);
    if (!raw) throw new DatasetRejectedError(`File gốc của ${id} không còn trên storage`, true);
    return this.run(manifest.sourceName, (sample) => this.build(id, raw, manifest.sourceName, manifest.sha256, encoding, manifest.conversations, manifest.createdAt, sample));
  }

  /** Adds the dataset to the conversation index (newest last, at most DATASET_MAX_PER_REQUEST × 4 remembered). */
  async attach(manifest: DatasetManifest, conversationKey: string, updateManifest = true): Promise<void> {
    const entries = (await this.repository.listConversation(conversationKey)).filter((e) => e.datasetId !== manifest.id);
    entries.push({ datasetId: manifest.id, name: manifest.sourceName, addedAt: this.now().toISOString() });
    await this.repository.saveConversation(conversationKey, entries.slice(-this.settings.maxPerRequest * 4));
    if (updateManifest && !manifest.conversations.includes(conversationKey)) {
      await this.repository.saveManifest({ ...manifest, conversations: [...manifest.conversations, conversationKey] });
    }
  }

  conversationDatasets(conversationKey: string): Promise<ConversationDatasetEntry[]> {
    return this.repository.listConversation(conversationKey);
  }

  private async reuse(sha: string): Promise<DatasetManifest | null> {
    const id = await this.repository.findBySha(sha);
    if (!id) return null;
    const manifest = await this.repository.readManifest(id);
    return manifest && !manifest.encodingOverride ? manifest : null;
  }

  private async build(id: string, bytes: Buffer, fileName: string, sha: string, encoding: string | undefined, conversations: string[], createdAt: string | undefined, sample: () => void): Promise<DatasetManifest> {
    const started = Date.now();
    const detected = await this.reader.read(bytes, fileName, encoding);
    const readMs = Date.now() - started;
    const { limits } = this.settings;
    // A new generation folder: a failed re-ingest never breaks the dataset it replaces.
    const generation = `g${this.now().getTime().toString(36)}`;
    const infos: DatasetTableInfo[] = [];
    /** Stored (gzip) chunks per table, kept for the profiling passes: ~the size of the upload, never the decoded table. */
    const stored: Buffer[][] = [];
    try {
      for (const raw of detected.result.tables) {
        const base = infos.length;
        const built = await buildTables(raw, {
          typeConfidence: this.settings.typeConfidence, maxCellChars: limits.maxCellChars, maxRows: limits.maxRows,
          maxColumns: limits.maxColumns, chunkRows: this.settings.chunkRows,
        }, async (ti, chunk) => {
          const t = base + ti;
          const list = (stored[t] ??= []);
          list.push(await this.repository.saveChunk(id, generation, t, list.length, chunk));
          sample();
        });
        infos.push(...built);
      }
      if (infos.length === 0) throw new DatasetRejectedError('File không có dòng dữ liệu nào (mọi sheet/bảng đều trống)', true);
      const now = this.now();
      const handles: TableHandle[] = infos.map((info, t) => ({ ...info, chunks: this.memoryChunks(stored[t] ?? [], sample) }));
      const profiles: TableProfile[] = [];
      for (const handle of handles) {
        profiles.push(await profileTable(handle, {
          sampleRows: this.settings.profileSampleRows, seed: PROFILE_SEED, now,
          highNullRatio: HIGH_NULL_RATIO, correlationThreshold: CORRELATION_THRESHOLD,
        }));
        sample();
      }
      const datasetWarnings: DatasetWarning[] = detected.result.warnings.filter((w) => !w.table || !infos.some((t) => t.name === w.table));
      const manifest: DatasetManifest = {
        id, sourceName: fileName, sourceFormat: detected.format, reader: detected.reader, sizeBytes: bytes.length, sha256: sha,
        createdAt: createdAt ?? now.toISOString(),
        ...(detected.result.encoding ? { encoding: detected.result.encoding, encodingConfidence: detected.result.encodingConfidence } : {}),
        ...(encoding ? { encodingOverride: encoding } : {}),
        ...(detected.result.delimiter ? { delimiter: detected.result.delimiter } : {}),
        tables: infos.map((t, i) => ({ name: t.name, rowCount: t.rowCount, columnCount: t.columns.length, truncated: t.truncated, chunks: stored[i]?.length ?? 0, columns: t.columns })),
        warnings: datasetWarnings,
        conversations,
        inspectCharts: [],
        irVersion: IR_VERSION,
        irGeneration: generation,
      };
      const profile: DatasetProfile = {
        datasetId: id, sourceName: fileName, sourceFormat: detected.format, reader: detected.reader,
        ...(manifest.encoding ? { encoding: manifest.encoding, encodingConfidence: manifest.encodingConfidence } : {}),
        ...(manifest.delimiter ? { delimiter: manifest.delimiter } : {}),
        sizeBytes: bytes.length, tableCount: infos.length,
        totalRows: infos.reduce((s, t) => s + t.rowCount, 0),
        totalColumns: infos.reduce((s, t) => s + t.columns.length, 0),
        tables: profiles, warnings: datasetWarnings, generatedAt: now.toISOString(),
      };
      manifest.inspectCharts = await this.renderInspectCharts(id, handles[0], datasetWarnings);
      manifest.ingestMs = Date.now() - started;
      await this.repository.saveRaw(id, bytes, fileName);
      await this.repository.saveProfile(id, profile);
      await this.repository.saveInspect(id, formatInspect(manifest, profile, buildPythonCells(manifest, profile)));
      await this.repository.saveManifest(manifest);
      await this.repository.dropGenerations(id, generation);
      const chunkCount = stored.reduce((s, list) => s + (list?.length ?? 0), 0);
      const storedMb = stored.reduce((s, list) => s + (list ?? []).reduce((a, b) => a + b.length, 0), 0) / 1048576;
      logger.info(`${DATASET_LOG_TAG} ${id} "${fileName}" ${detected.format}/${detected.reader} ${(bytes.length / 1024).toFixed(0)} KB → ${infos.length} table(s), ${profile.totalRows} rows, ${chunkCount} chunk(s) ${storedMb.toFixed(1)} MB, ${profiles.reduce((s, p) => s + p.warnings.length, 0) + datasetWarnings.length} warning(s); read ${readMs} ms, total ${manifest.ingestMs} ms, heap ${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} MB`);
      return manifest;
    } catch (err) {
      // Nothing of this generation is referenced by a manifest: remove it.
      await this.repository.dropGeneration(id, generation).catch(() => undefined);
      throw err;
    }
  }

  /** The stored chunks of one table, decoded one at a time on every pass. */
  private memoryChunks(stored: Buffer[], sample: () => void): ChunkSource {
    const repository = this.repository;
    return async function* () {
      for (const bytes of stored) {
        yield repository.decodeChunk(bytes);
        sample();
      }
    };
  }

  /** Histogram PNGs of the first DATASET_INSPECT_CHARTS numeric columns of the first table (D7); a failure never fails the ingest. */
  private async renderInspectCharts(id: string, table: TableHandle, warnings: DatasetWarning[]): Promise<string[]> {
    if (!this.charts || this.settings.inspectCharts <= 0) return [];
    const numeric = table.columns.filter((c) => NUMERIC_TYPES.has(c.type)).slice(0, this.settings.inspectCharts);
    const ids: string[] = [];
    for (const column of numeric) {
      try {
        const data = await buildChartData(table, { kind: ChartKind.HISTOGRAM, table: table.name, column: column.name }, { maxRows: this.settings.queryMaxRows, maxGroups: this.settings.queryMaxGroups }, PROFILE_SEED);
        const chartId = newChartId();
        await this.repository.saveChart(id, chartId, await this.charts.render(data));
        ids.push(chartId);
      } catch (err) {
        warnings.push({ code: WarningCode.CHART_FAILED, severity: WarningSeverity.INFO, message: `Không vẽ được histogram "${column.name}": ${(err as Error).message}` });
      }
    }
    return ids;
  }
}
