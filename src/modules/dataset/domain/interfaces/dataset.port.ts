import type { DetectionKind, SourceFormat, UnsupportedFormat } from '../enums/dataset.enums';
import type { DatasetManifest, DatasetTable, IngestLimits, ReadResult, ConversationDatasetEntry } from './dataset.interface';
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
  read(bytes: Buffer, format: SourceFormat, options: ReadOptions): Promise<ReadResult>;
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

/** BOM → UTF-8 → statistical candidates → trial decoding → TCVN3/VNI → NFC (02 §5). */
export interface EncodingDetector {
  decode(bytes: Buffer, forced?: string): DecodedText;
  isSupported(encoding: string): boolean;
}

/** R2 `datasets/<id>/…` (02 §1); never Neon or Pinecone. */
export interface DatasetRepository {
  saveRaw(id: string, bytes: Buffer, fileName: string): Promise<void>;
  readRaw(id: string, fileName: string): Promise<Buffer | null>;
  saveTables(id: string, tables: DatasetTable[], chunkRows: number): Promise<number[]>;
  readTable(id: string, tableIndex: number, manifest: DatasetManifest): Promise<DatasetTable | null>;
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
