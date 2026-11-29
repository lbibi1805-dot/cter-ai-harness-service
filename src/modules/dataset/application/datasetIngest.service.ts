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
  buildDatasetTable,
  buildPythonCells,
  profileTable,
  structureTable,
  type ChartRenderer,
  type ConversationDatasetEntry,
  type DatasetManifest,
  type DatasetProfile,
  type DatasetRepository,
  type DatasetTable,
  type DatasetWarning,
  type TabularFileReader,
} from '../domain';
import { formatInspect } from './helpers/inspectFormatter.helper';
import { Semaphore } from './helpers/semaphore.helper';
import type { DatasetSettings, DatasetSummary, IngestRequest } from './interfaces/datasetService.interface';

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
  ) {
    this.gate = new Semaphore(settings.maxConcurrentIngest);
  }

  async ingest(request: IngestRequest): Promise<DatasetSummary> {
    const { bytes, fileName } = request;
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
    const manifest = await this.gate.run(() => this.build(newDatasetId(), bytes, fileName, sha, request.encoding, request.conversationKey ? [request.conversationKey] : []));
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
    return this.gate.run(() => this.build(id, raw, manifest.sourceName, manifest.sha256, encoding, manifest.conversations, manifest.createdAt));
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

  private async build(id: string, bytes: Buffer, fileName: string, sha: string, encoding: string | undefined, conversations: string[], createdAt?: string): Promise<DatasetManifest> {
    const started = Date.now();
    const detected = await this.reader.read(bytes, fileName, encoding);
    const readMs = Date.now() - started;
    const { limits } = this.settings;
    const tables: DatasetTable[] = [];
    for (const raw of detected.result.tables) {
      const structuredTables = structureTable(raw, limits.maxColumns);
      // The structured tables hold the rows now: drop the reader's reference so each row is freed as soon as it is
      // converted to IR (raw rows + IR are never both fully in memory — 512 MB Render box, 05 T7).
      raw.rows = [];
      for (const structured of structuredTables) {
        if (structured.header.length === 0 && structured.rows.length === 0) continue;
        tables.push(buildDatasetTable(structured, raw, { typeConfidence: this.settings.typeConfidence, maxCellChars: limits.maxCellChars, maxRows: limits.maxRows }));
        structured.rows = [];
      }
    }
    if (tables.length === 0) throw new DatasetRejectedError('File không có dòng dữ liệu nào (mọi sheet/bảng đều trống)', true);
    const now = this.now();
    const profiles = tables.map((table) => profileTable(table, {
      sampleRows: this.settings.profileSampleRows, seed: PROFILE_SEED, now,
      highNullRatio: HIGH_NULL_RATIO, correlationThreshold: CORRELATION_THRESHOLD,
    }));
    const datasetWarnings: DatasetWarning[] = detected.result.warnings.filter((w) => !w.table || !tables.some((t) => t.name === w.table));
    const chunkCounts = await this.repository.saveTables(id, tables, this.settings.chunkRows);
    const manifest: DatasetManifest = {
      id, sourceName: fileName, sourceFormat: detected.format, reader: detected.reader, sizeBytes: bytes.length, sha256: sha,
      createdAt: createdAt ?? now.toISOString(),
      ...(detected.result.encoding ? { encoding: detected.result.encoding, encodingConfidence: detected.result.encodingConfidence } : {}),
      ...(encoding ? { encodingOverride: encoding } : {}),
      ...(detected.result.delimiter ? { delimiter: detected.result.delimiter } : {}),
      tables: tables.map((t, i) => ({ name: t.name, rowCount: t.rows.length, columnCount: t.columns.length, truncated: t.truncated, chunks: chunkCounts[i], columns: t.columns })),
      warnings: datasetWarnings,
      conversations,
      inspectCharts: [],
    };
    const profile: DatasetProfile = {
      datasetId: id, sourceName: fileName, sourceFormat: detected.format, reader: detected.reader,
      ...(manifest.encoding ? { encoding: manifest.encoding, encodingConfidence: manifest.encodingConfidence } : {}),
      ...(manifest.delimiter ? { delimiter: manifest.delimiter } : {}),
      sizeBytes: bytes.length, tableCount: tables.length,
      totalRows: tables.reduce((s, t) => s + t.rows.length, 0),
      totalColumns: tables.reduce((s, t) => s + t.columns.length, 0),
      tables: profiles, warnings: datasetWarnings, generatedAt: now.toISOString(),
    };
    manifest.inspectCharts = await this.renderInspectCharts(id, tables[0], datasetWarnings);
    await this.repository.saveRaw(id, bytes, fileName);
    await this.repository.saveProfile(id, profile);
    await this.repository.saveInspect(id, formatInspect(manifest, profile, buildPythonCells(manifest, profile)));
    await this.repository.saveManifest(manifest);
    logger.info(`${DATASET_LOG_TAG} ${id} "${fileName}" ${detected.format}/${detected.reader} ${(bytes.length / 1024).toFixed(0)} KB → ${tables.length} table(s), ${profile.totalRows} rows, ${profiles.reduce((s, p) => s + p.warnings.length, 0) + datasetWarnings.length} warning(s); read ${readMs} ms, total ${Date.now() - started} ms`);
    return manifest;
  }

  /** Histogram PNGs of the first DATASET_INSPECT_CHARTS numeric columns of the first table (D7); a failure never fails the ingest. */
  private async renderInspectCharts(id: string, table: DatasetTable, warnings: DatasetWarning[]): Promise<string[]> {
    if (!this.charts || this.settings.inspectCharts <= 0) return [];
    const numeric = table.columns.filter((c) => NUMERIC_TYPES.has(c.type)).slice(0, this.settings.inspectCharts);
    const ids: string[] = [];
    for (const column of numeric) {
      try {
        const data = buildChartData(table, { kind: ChartKind.HISTOGRAM, table: table.name, column: column.name }, { maxRows: this.settings.queryMaxRows, maxGroups: this.settings.queryMaxGroups }, PROFILE_SEED);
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
