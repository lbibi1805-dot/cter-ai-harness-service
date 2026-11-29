import {
  DEFAULT_DATASET_AGENT_MAX_TOOL_CALLS,
  DEFAULT_DATASET_CACHE_MB,
  DEFAULT_DATASET_CHUNK_ROWS,
  DEFAULT_DATASET_INSPECT_CHARTS,
  DEFAULT_DATASET_LIMITS,
  DEFAULT_DATASET_MAX_CHARTS_PER_ANSWER,
  DEFAULT_DATASET_MAX_CONCURRENT_INGEST,
  DEFAULT_DATASET_MAX_PER_REQUEST,
  DEFAULT_DATASET_PROFILE_SAMPLE_ROWS,
  DEFAULT_DATASET_QUERY_MAX_GROUPS,
  DEFAULT_DATASET_QUERY_MAX_ROWS,
  DEFAULT_DATASET_TTL_DAYS,
  DEFAULT_DATASET_TYPE_CONFIDENCE,
  type DatasetSettings,
} from '../../../modules/dataset';
import { readBoolean, readInt, readOptionalString } from '../../../shared/config/env';
import { ConfigurationError } from '../../../shared/errors';

function positive(name: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  const value = readInt(name, fallback);
  if (value < min || value > max) throw new ConfigurationError(`${name} must be between ${min} and ${max}, got ${value}`);
  return value;
}

function ratio(name: string, fallback: number): number {
  const raw = readOptionalString(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 1) throw new ConfigurationError(`${name} must be a number in (0, 1], got "${raw}"`);
  return value;
}

/** DATASET_* (planning-29112026-tabular-ingest-eda 05 §3): every variable has a default; off unless DATASET_ENABLED=true. */
export function readDatasetConfig(): DatasetSettings {
  const d = DEFAULT_DATASET_LIMITS;
  return {
    enabled: readBoolean('DATASET_ENABLED', false),
    limits: {
      maxBytes: positive('DATASET_MAX_BYTES', d.maxBytes, 1024, 512 * 1024 * 1024),
      maxUnzippedBytes: positive('DATASET_MAX_UNZIPPED_BYTES', d.maxUnzippedBytes, 1024, 2 * 1024 * 1024 * 1024),
      maxSheets: positive('DATASET_MAX_SHEETS', d.maxSheets, 1, 500),
      maxRows: positive('DATASET_MAX_ROWS', d.maxRows, 10, 10_000_000),
      maxColumns: positive('DATASET_MAX_COLUMNS', d.maxColumns, 1, 16_384),
      maxCellChars: positive('DATASET_MAX_CELL_CHARS', d.maxCellChars, 16, 1_000_000),
      maxCompressionRatio: positive('DATASET_MAX_COMPRESSION_RATIO', d.maxCompressionRatio, 2, 10_000),
      maxArchiveDepth: positive('DATASET_MAX_ARCHIVE_DEPTH', d.maxArchiveDepth, 1, 5),
      maxRowsInMemory: positive('DATASET_MAX_ROWS_IN_MEMORY', d.maxRowsInMemory, 10, 10_000_000),
    },
    chunkRows: positive('DATASET_CHUNK_ROWS', DEFAULT_DATASET_CHUNK_ROWS, 100, 1_000_000),
    profileSampleRows: positive('DATASET_PROFILE_SAMPLE_ROWS', DEFAULT_DATASET_PROFILE_SAMPLE_ROWS, 100, 10_000_000),
    typeConfidence: ratio('DATASET_TYPE_CONFIDENCE', DEFAULT_DATASET_TYPE_CONFIDENCE),
    queryMaxRows: positive('DATASET_QUERY_MAX_ROWS', DEFAULT_DATASET_QUERY_MAX_ROWS, 1, 10_000),
    queryMaxGroups: positive('DATASET_QUERY_MAX_GROUPS', DEFAULT_DATASET_QUERY_MAX_GROUPS, 1, 1_000_000),
    maxChartsPerAnswer: positive('DATASET_MAX_CHARTS_PER_ANSWER', DEFAULT_DATASET_MAX_CHARTS_PER_ANSWER, 0, 20),
    maxPerRequest: positive('DATASET_MAX_PER_REQUEST', DEFAULT_DATASET_MAX_PER_REQUEST, 1, 20),
    ttlDays: positive('DATASET_TTL_DAYS', DEFAULT_DATASET_TTL_DAYS, 1, 3650),
    maxConcurrentIngest: positive('DATASET_MAX_CONCURRENT_INGEST', DEFAULT_DATASET_MAX_CONCURRENT_INGEST, 1, 16),
    inspectCharts: positive('DATASET_INSPECT_CHARTS', DEFAULT_DATASET_INSPECT_CHARTS, 0, 10),
    agentMaxToolCalls: positive('DATASET_AGENT_MAX_TOOL_CALLS', DEFAULT_DATASET_AGENT_MAX_TOOL_CALLS, 1, 50),
    cacheMb: positive('DATASET_CACHE_MB', DEFAULT_DATASET_CACHE_MB, 4, 4096),
  };
}
