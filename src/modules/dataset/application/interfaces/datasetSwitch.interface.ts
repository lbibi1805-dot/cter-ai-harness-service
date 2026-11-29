/** The last ingest, for the monitoring card. */
export interface IngestRecord {
  fileName: string;
  rows: number;
  ms: number;
  /** Highest heapUsed sampled while it ran, MB. */
  heapPeakMb: number;
  at: string;
  ok: boolean;
  error?: string;
}

/** `GET /api/dataset-admin/status` (06 §2.4). */
export interface DatasetStatus {
  /** DATASET_ENABLED (env). */
  enabled: boolean;
  /** Enabled and switched on. */
  active: boolean;
  switchedAt: string | null;
  runningIngests: number;
  memory: { rssMb: number; heapUsedMb: number; heapTotalMb: number; externalMb: number };
  /** Highest heap seen during any ingest since the start, MB. */
  ingestHeapPeakMb: number;
  /** Decoded chunks in the query cache, MB. */
  cacheMb: number;
  lastIngest: IngestRecord | null;
}
