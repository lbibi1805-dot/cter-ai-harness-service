import type { DetectionKind, SourceFormat, UnsupportedFormat } from '../enums/dataset.enums';
import type { DatasetChunk } from './chunk.interface';
import type { DatasetManifest, DatasetRuntimeSettings, IngestLimits, ReadResult, ConversationDatasetEntry } from './dataset.interface';
import type { DatasetProfile } from './profile.interface';
import type { ChartData } from './query.interface';

/** What the format detector decided from magic bytes + structure (never from the extension alone). */
export type FormatDetection =
  | { kind: DetectionKind.TABULAR; format: SourceFormat; macro?: boolean }
  | { kind: DetectionKind.UNSUPPORTED; format: UnsupportedFormat; reason: string; hint?: string };

export interface ReadOptions {
  fileName: string;
  limits: IngestLimits;
  /** Forced text encoding (client / `dataset_reingest`). */
  encoding?: string;
  /** Archive nesting depth so far. */
  depth: number;
}

/** One reader per format family (02 §6): same output, so profiler / tools never care about the format. */
export interface TabularReader {
  readonly name: string;
  readonly formats: readonly SourceFormat[];
  read(source: ByteSource, format: SourceFormat, options: ReadOptions): Promise<ReadResult>;
}

export interface DetectedRead {
  format: SourceFormat;
  reader: string;
  result: ReadResult;
}

/** Detect + read any supported file (infrastructure registry); throws DatasetRejectedError with the reason. */
export interface TabularFileReader {
  read(bytes: Buffer, fileName: string, encoding?: string): Promise<DetectedRead>;
}

export interface FormatDetector {
  detect(bytes: Buffer, fileName: string, limits: IngestLimits): FormatDetection;
}

export interface DecodedText {
  text: string;
  encoding: string;
  /** 0–1. */
  confidence: number;
  replacementChars: number;
  controlChars: number;
  legacy: boolean;
}

/** The encoding picked for a text file (06 §2.2): decoding then streams with it. */
export interface EncodingChoice {
  /** What reports show (`utf-8 (BOM)`, `ascii`, `tcvn3`…). */
  label: string;
  /** iconv name or `tcvn3` / `vni`. */
  codec: string;
  confidence: number;
  legacy: boolean;
  /** BOM bytes to skip. */
  skip: number;
}

/** Decodes a byte stream chunk by chunk; counts what the warnings need. */
export interface StreamingTextDecoder {
  write(chunk: Buffer): string;
  end(): string;
  readonly replacementChars: number;
  readonly controlChars: number;
}

/** BOM → UTF-8 → statistical candidates → trial decoding → TCVN3/VNI → NFC (02 §5). */
export interface EncodingDetector {
  decode(bytes: Buffer, forced?: string): DecodedText;
  choose(bytes: Buffer, forced?: string): EncodingChoice;
  decoder(choice: EncodingChoice): StreamingTextDecoder;
  isSupported(encoding: string): boolean;
}

/**
 * The bytes of one file, re-readable (06 §2.2): a buffer, or a gzip / zip entry inflated again on every pass so a
 * 200 MB CSV never sits in memory. `buffer()` materialises (capped) for formats that need random access.
 */
export interface ByteSource {
  /** Byte length when known without inflating. */
  readonly size?: number;
  /** True when the bytes are already one buffer (no inflating). */
  readonly inMemory: boolean;
  buffer(): Promise<Buffer>;
  head(bytes: number): Promise<Buffer>;
  chunks(): AsyncIterable<Buffer>;
}

/** R2 `datasets/<id>/…` (02 §1); never Neon or Pinecone. */
export interface DatasetRepository {
  saveRaw(id: string, bytes: Buffer, fileName: string): Promise<void>;
  readRaw(id: string, fileName: string): Promise<Buffer | null>;
  /** Stores chunk `n` of a table in `ir/<generation>/` (column chunk, irVersion 2) and returns the stored bytes. */
  saveChunk(id: string, generation: string, tableIndex: number, n: number, chunk: DatasetChunk): Promise<Buffer>;
  /** Removes every IR chunk except those of `keep` (older generations, v1 chunks). */
  dropGenerations(id: string, keep: string): Promise<void>;
  /** Removes one generation (a failed ingest). */
  dropGeneration(id: string, generation: string): Promise<void>;
  /** Chunk `n` of a table, any irVersion; null when missing. */
  readChunk(id: string, tableIndex: number, n: number, manifest: DatasetManifest): Promise<DatasetChunk | null>;
  /** Stored bytes → chunk (ingest keeps the compressed chunks for its profiling passes). */
  decodeChunk(bytes: Buffer): DatasetChunk;
  /** `datasets/_settings.json`: the monitoring on/off switch (06 §2.4). */
  readSettings(): Promise<DatasetRuntimeSettings | null>;
  saveSettings(settings: DatasetRuntimeSettings): Promise<void>;
  saveManifest(manifest: DatasetManifest): Promise<void>;
  readManifest(id: string): Promise<DatasetManifest | null>;
  saveProfile(id: string, profile: DatasetProfile): Promise<void>;
  readProfile(id: string): Promise<DatasetProfile | null>;
  saveInspect(id: string, markdown: string): Promise<void>;
  readInspect(id: string): Promise<string | null>;
  saveChart(id: string, chartId: string, png: Buffer): Promise<void>;
  readChart(id: string, chartId: string): Promise<Buffer | null>;
  findBySha(sha256: string): Promise<string | null>;
  rememberSha(sha256: string, id: string): Promise<void>;
  listConversation(key: string): Promise<ConversationDatasetEntry[]>;
  saveConversation(key: string, entries: ConversationDatasetEntry[]): Promise<void>;
  /** Dataset ids whose manifest was written before `cutoff`. */
  listExpired(cutoff: Date): Promise<string[]>;
  delete(id: string): Promise<number>;
  /** `_sha/` and `_conversations/` index files last written before `cutoff`. */
  listExpiredIndexes(cutoff: Date): Promise<string[]>;
  deleteKeys(keys: string[]): Promise<void>;
}

export interface ChartRenderer {
  render(chart: ChartData): Promise<Buffer>;
}
