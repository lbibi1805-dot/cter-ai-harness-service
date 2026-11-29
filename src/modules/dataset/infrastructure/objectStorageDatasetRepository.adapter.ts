import * as path from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { ObjectPrefix, type ObjectStorage } from '../../../shared/storage';
import {
  ChunkBuilder,
  deserializeChunk,
  originalText,
  serializeChunk,
  type ConversationDatasetEntry,
  type DatasetChunk,
  type DatasetManifest,
  type DatasetProfile,
  type DatasetRepository,
  type DatasetRow,
  type DatasetRuntimeSettings,
  type SerializedChunk,
} from '../domain';
import { DatasetContentType, DatasetObjectName } from './enums/datasetRepository.enums';

const SHA_INDEX = `${ObjectPrefix.DATASETS}_sha/`;
const CONVERSATION_INDEX = `${ObjectPrefix.DATASETS}_conversations/`;
const MANIFEST_SUFFIX = `/${DatasetObjectName.MANIFEST}`;
const SETTINGS_KEY = `${ObjectPrefix.DATASETS}_settings.json`;
const CHUNK_SUFFIX = '.json.gz';
const LEGACY_CHUNK_SUFFIX = '.jsonl.gz';
/** Rows per chunk of irVersion 1 datasets (DATASET_CHUNK_ROWS default on 29/11). */
const LEGACY_CHUNK_ROWS = 5_000;
/** Fast gzip: chunks are written once per ingest and read on every tool call. */
const CHUNK_GZIP_LEVEL = 6;

function rawExtension(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.bin';
}

/**
 * Dataset files in the app bucket under `datasets/` (D4): `<id>/raw.<ext>`, `<id>/ir/<table>/<n>.json.gz` (column chunks, 06),
 * `<id>/manifest.json`, `<id>/profile.json`, `<id>/inspect.md`, `<id>/charts/<chartId>.png`, plus two small
 * indexes (`_sha/<sha256>.json`, `_conversations/<key>.json`) and the monitoring switch `_settings.json`. Never Neon or Pinecone (AC9).
 */
export class ObjectStorageDatasetRepository implements DatasetRepository {
  constructor(private readonly storage: ObjectStorage) {}

  private key(id: string, ...parts: string[]): string {
    return `${ObjectPrefix.DATASETS}${id}/${parts.join('/')}`;
  }

  private async putJson(key: string, value: unknown): Promise<void> {
    await this.storage.put(key, JSON.stringify(value), { contentType: DatasetContentType.JSON });
  }

  private async getJson<T>(key: string): Promise<T | null> {
    const object = await this.storage.get(key);
    return object ? (JSON.parse(object.body.toString('utf-8')) as T) : null;
  }

  async saveRaw(id: string, bytes: Buffer, fileName: string): Promise<void> {
    await this.storage.put(this.key(id, `${DatasetObjectName.RAW}${rawExtension(fileName)}`), bytes, { contentType: DatasetContentType.BINARY });
  }

  async readRaw(id: string, fileName: string): Promise<Buffer | null> {
    return (await this.storage.get(this.key(id, `${DatasetObjectName.RAW}${rawExtension(fileName)}`)))?.body ?? null;
  }

  async saveChunk(id: string, generation: string, tableIndex: number, n: number, chunk: DatasetChunk): Promise<Buffer> {
    const bytes = gzipSync(Buffer.from(JSON.stringify(serializeChunk(chunk)), 'utf-8'), { level: CHUNK_GZIP_LEVEL });
    await this.storage.put(this.key(id, DatasetObjectName.IR, generation, String(tableIndex), `${n}${CHUNK_SUFFIX}`), bytes, { contentType: DatasetContentType.GZIP });
    return bytes;
  }

  async dropGenerations(id: string, keep: string): Promise<void> {
    const prefix = this.key(id, `${DatasetObjectName.IR}/`);
    const current = `${prefix}${keep}/`;
    const stale = (await this.storage.list(prefix)).map((o) => o.key).filter((key) => !key.startsWith(current));
    if (stale.length) await this.storage.deleteMany(stale);
  }

  async dropGeneration(id: string, generation: string): Promise<void> {
    await this.storage.deletePrefix(this.key(id, DatasetObjectName.IR, `${generation}/`));
  }

  decodeChunk(bytes: Buffer): DatasetChunk {
    return deserializeChunk(JSON.parse(gunzipSync(bytes).toString('utf-8')) as SerializedChunk);
  }

  async readChunk(id: string, tableIndex: number, n: number, manifest: DatasetManifest): Promise<DatasetChunk | null> {
    const meta = manifest.tables[tableIndex];
    if (!meta || n >= meta.chunks) return null;
    if ((manifest.irVersion ?? 1) >= 2 && manifest.irGeneration) {
      const object = await this.storage.get(this.key(id, DatasetObjectName.IR, manifest.irGeneration, String(tableIndex), `${n}${CHUNK_SUFFIX}`));
      return object ? this.decodeChunk(object.body) : null;
    }
    // irVersion 1 (29/11): JSON Lines of {o, v} rows → the same column chunk.
    const object = await this.storage.get(this.key(id, DatasetObjectName.IR, String(tableIndex), `${n}${LEGACY_CHUNK_SUFFIX}`));
    if (!object) return null;
    const text = gunzipSync(object.body).toString('utf-8');
    const rows = text ? text.split('\n').map((line) => JSON.parse(line) as DatasetRow) : [];
    const builder = new ChunkBuilder(meta.columns, n * LEGACY_CHUNK_ROWS, Math.max(1, rows.length));
    for (const row of rows) builder.push(row.v.map((_, c) => originalText(row, c)), row.v);
    return builder.build();
  }

  async readSettings(): Promise<DatasetRuntimeSettings | null> {
    return this.getJson<DatasetRuntimeSettings>(SETTINGS_KEY);
  }

  saveSettings(settings: DatasetRuntimeSettings): Promise<void> {
    return this.putJson(SETTINGS_KEY, settings);
  }

  saveManifest(manifest: DatasetManifest): Promise<void> {
    return this.putJson(this.key(manifest.id, DatasetObjectName.MANIFEST), manifest);
  }

  readManifest(id: string): Promise<DatasetManifest | null> {
    return this.getJson<DatasetManifest>(this.key(id, DatasetObjectName.MANIFEST));
  }

  saveProfile(id: string, profile: DatasetProfile): Promise<void> {
    return this.putJson(this.key(id, DatasetObjectName.PROFILE), profile);
  }

  readProfile(id: string): Promise<DatasetProfile | null> {
    return this.getJson<DatasetProfile>(this.key(id, DatasetObjectName.PROFILE));
  }

  async saveInspect(id: string, markdown: string): Promise<void> {
    await this.storage.put(this.key(id, DatasetObjectName.INSPECT), markdown, { contentType: DatasetContentType.MARKDOWN });
  }

  async readInspect(id: string): Promise<string | null> {
    return (await this.storage.get(this.key(id, DatasetObjectName.INSPECT)))?.body.toString('utf-8') ?? null;
  }

  async saveChart(id: string, chartId: string, png: Buffer): Promise<void> {
    await this.storage.put(this.key(id, DatasetObjectName.CHARTS, `${chartId}.png`), png, { contentType: DatasetContentType.PNG });
  }

  async readChart(id: string, chartId: string): Promise<Buffer | null> {
    return (await this.storage.get(this.key(id, DatasetObjectName.CHARTS, `${chartId}.png`)))?.body ?? null;
  }

  async findBySha(sha256: string): Promise<string | null> {
    return (await this.getJson<{ id: string }>(`${SHA_INDEX}${sha256}.json`))?.id ?? null;
  }

  rememberSha(sha256: string, id: string): Promise<void> {
    return this.putJson(`${SHA_INDEX}${sha256}.json`, { id });
  }

  async listConversation(key: string): Promise<ConversationDatasetEntry[]> {
    return (await this.getJson<ConversationDatasetEntry[]>(`${CONVERSATION_INDEX}${key}.json`)) ?? [];
  }

  saveConversation(key: string, entries: ConversationDatasetEntry[]): Promise<void> {
    return this.putJson(`${CONVERSATION_INDEX}${key}.json`, entries);
  }

  async listExpired(cutoff: Date): Promise<string[]> {
    const objects = await this.storage.list(ObjectPrefix.DATASETS);
    return objects
      .filter((o) => o.key.endsWith(MANIFEST_SUFFIX) && o.lastModified !== undefined && o.lastModified < cutoff)
      .map((o) => o.key.slice(ObjectPrefix.DATASETS.length, -MANIFEST_SUFFIX.length))
      .filter((id) => !id.includes('/'));
  }

  async delete(id: string): Promise<number> {
    return this.storage.deletePrefix(`${ObjectPrefix.DATASETS}${id}/`);
  }

  /** Index files older than `cutoff` (sha / conversation lists) — swept with the datasets. */
  async listExpiredIndexes(cutoff: Date): Promise<string[]> {
    const objects = [...await this.storage.list(SHA_INDEX), ...await this.storage.list(CONVERSATION_INDEX)];
    return objects.filter((o) => o.lastModified !== undefined && o.lastModified < cutoff).map((o) => o.key);
  }

  async deleteKeys(keys: string[]): Promise<void> {
    if (keys.length) await this.storage.deleteMany(keys);
  }
}
