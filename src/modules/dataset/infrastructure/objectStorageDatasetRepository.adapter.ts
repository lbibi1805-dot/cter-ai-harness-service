import * as path from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { ObjectPrefix, type ObjectStorage } from '../../../shared/storage';
import type { ConversationDatasetEntry, DatasetManifest, DatasetProfile, DatasetRepository, DatasetRow, DatasetTable } from '../domain';
import { DatasetContentType, DatasetObjectName } from './enums/datasetRepository.enums';

const SHA_INDEX = `${ObjectPrefix.DATASETS}_sha/`;
const CONVERSATION_INDEX = `${ObjectPrefix.DATASETS}_conversations/`;
const MANIFEST_SUFFIX = `/${DatasetObjectName.MANIFEST}`;

function rawExtension(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.bin';
}

/**
 * Dataset files in the app bucket under `datasets/` (D4): `<id>/raw.<ext>`, `<id>/ir/<table>/<n>.jsonl.gz`,
 * `<id>/manifest.json`, `<id>/profile.json`, `<id>/inspect.md`, `<id>/charts/<chartId>.png`, plus two small
 * indexes (`_sha/<sha256>.json`, `_conversations/<key>.json`). Never Neon or Pinecone (AC9).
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

  async saveTables(id: string, tables: DatasetTable[], chunkRows: number): Promise<number[]> {
    // Re-ingest (dataset_reingest) may produce fewer chunks: start from an empty ir/.
    await this.storage.deletePrefix(this.key(id, `${DatasetObjectName.IR}/`));
    const chunks: number[] = [];
    for (const [t, table] of tables.entries()) {
      const count = Math.max(1, Math.ceil(table.rows.length / chunkRows));
      for (let n = 0; n < count; n++) {
        const lines = table.rows.slice(n * chunkRows, (n + 1) * chunkRows).map((row) => JSON.stringify(row)).join('\n');
        await this.storage.put(this.key(id, DatasetObjectName.IR, String(t), `${n}.jsonl.gz`), gzipSync(Buffer.from(lines, 'utf-8')), { contentType: DatasetContentType.GZIP });
      }
      chunks.push(count);
    }
    return chunks;
  }

  async readTable(id: string, tableIndex: number, manifest: DatasetManifest): Promise<DatasetTable | null> {
    const meta = manifest.tables[tableIndex];
    if (!meta) return null;
    const rows: DatasetRow[] = [];
    for (let n = 0; n < meta.chunks; n++) {
      const object = await this.storage.get(this.key(id, DatasetObjectName.IR, String(tableIndex), `${n}.jsonl.gz`));
      if (!object) return null;
      const text = gunzipSync(object.body).toString('utf-8');
      if (!text) continue;
      for (const line of text.split('\n')) rows.push(JSON.parse(line) as DatasetRow);
    }
    return { name: meta.name, columns: meta.columns, rows, emptyRows: 0, truncated: meta.truncated, warnings: [] };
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
