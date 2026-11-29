import type { DatasetTask, IngestLimits, ModelStyle, SourceFormat } from '../../domain';

/** DATASET_* settings (05 §3). */
export interface DatasetSettings {
  enabled: boolean;
  limits: IngestLimits;
  chunkRows: number;
  profileSampleRows: number;
  typeConfidence: number;
  queryMaxRows: number;
  queryMaxGroups: number;
  maxChartsPerAnswer: number;
  maxPerRequest: number;
  ttlDays: number;
  maxConcurrentIngest: number;
  inspectCharts: number;
  agentMaxToolCalls: number;
  /** Decoded IR chunks kept by the query service, MB (06 §2.3). */
  cacheMb: number;
}

export interface IngestRequest {
  bytes: Buffer;
  fileName: string;
  /** Forced text encoding (client / dataset_reingest). */
  encoding?: string;
  /** Attach the dataset to this conversation (chat UUID or `canvas-<account>-<id>`). */
  conversationKey?: string;
}

export interface DatasetTableSummary {
  name: string;
  rows: number;
  columns: number;
  truncated: boolean;
}

/** What clients see after an ingest (chip `📊 sales.xlsx · 3 bảng · 12.4k dòng`). */
export interface DatasetSummary {
  id: string;
  name: string;
  format: SourceFormat;
  encoding?: string;
  tables: DatasetTableSummary[];
  totalRows: number;
  warnings: number;
  /** Same bytes were ingested before: the stored dataset was reused (no re-parse). */
  reused: boolean;
  createdAt: string;
}

export interface ChartRef {
  datasetId: string;
  chartId: string;
  title: string;
}

/** One chat / Canvas turn that involves datasets. */
export interface DatasetTurnInput {
  conversationKey?: string;
  datasetIds?: string[];
  task?: DatasetTask;
  modelStyle?: ModelStyle;
  question: string;
}

export interface DatasetTurnFinish {
  answerText: string;
  label: string;
}
