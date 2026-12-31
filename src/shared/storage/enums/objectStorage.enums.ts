/** Top-level key prefixes inside one bucket. One bucket per environment; purposes are split by prefix. */
export enum ObjectPrefix {
  /** `vault/{docId}/{contentHash}.{ext}` — vault source files, content-addressed, never overwritten. */
  VAULT = 'vault/',
  /** `vault-images/{sha256}.{ext}` — images referenced by vault files (shared, content-addressed). */
  VAULT_IMAGES = 'vault-images/',
  /** `derived/{docId}/{contentHash}/…` — extracted text, captions (PDF ingestion). */
  DERIVED = 'derived/',
  /** `conversations/{conversationId}/{artifactId}.{ext}` — user images, C4 PNG/PUML. */
  CONVERSATIONS = 'conversations/',
  /** `captures/{folder}/{index}/{seq}-{id}.{ext}` — photos from the cter-capture-client web app (own bucket when CAPTURE_R2_BUCKET is set). */
  CAPTURES = 'captures/',
  /** `quiz-auto/records/{id}.json` + `quiz-auto/traces/{id}.json` — quiz auto-answer results (planning-30122026-ldb-capture-quiz-answer). */
  QUIZ_AUTO = 'quiz-auto/',
  /** `datasets/{datasetId}/…` — tabular ingest (raw file, IR chunks, profile, inspect, charts); TTL DATASET_TTL_DAYS (planning-29112026-tabular-ingest-eda). */
  DATASETS = 'datasets/',
  /** Scratch space; the bucket lifecycle rule deletes it after 1 day. */
  TMP = 'tmp/',
}

export enum ObjectStorageKind {
  R2 = 'r2',
  LOCAL_DISK = 'local-disk',
}

/** Custom metadata keys (S3 lower-cases them). */
export enum ObjectMetadataKey {
  SHA256 = 'sha256',
}
