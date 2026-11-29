import { afterEach, describe, expect, it } from 'vitest';
import { readDatasetConfig } from '../../../../src/bootstrap/config/readers/datasetConfig.reader';
import { DEFAULT_DATASET_LIMITS } from '../../../../src/modules/dataset';

const KEYS = ['DATASET_ENABLED', 'DATASET_MAX_BYTES', 'DATASET_MAX_ROWS', 'DATASET_TYPE_CONFIDENCE', 'DATASET_TTL_DAYS', 'DATASET_AGENT_MAX_TOOL_CALLS'];
afterEach(() => {
  for (const key of KEYS) delete process.env[key];
});

/** 05 §3: every DATASET_* has a default; off unless DATASET_ENABLED=true; bad values fail at startup. */
describe('readDatasetConfig', () => {
  it('defaults: disabled, 25 MB / 1M rows (streaming, 06) / 20 sheets, TTL 30 days, one ingest at a time', () => {
    const config = readDatasetConfig();
    expect(config.enabled).toBe(false);
    expect(config.limits).toEqual(DEFAULT_DATASET_LIMITS);
    expect(config.limits.maxBytes).toBe(26_214_400);
    expect(config.limits.maxRows).toBe(1_000_000);
    expect(config.limits.maxRowsInMemory).toBe(200_000);
    expect(config.chunkRows).toBe(50_000);
    expect(config.cacheMb).toBe(64);
    expect(config.maxConcurrentIngest).toBe(1);
    expect(config.limits.maxSheets).toBe(20);
    expect([config.ttlDays, config.typeConfidence, config.maxPerRequest, config.agentMaxToolCalls]).toEqual([30, 0.95, 5, 10]);
  });

  it('reads overrides and rejects bad values', () => {
    process.env.DATASET_ENABLED = 'true';
    process.env.DATASET_MAX_ROWS = '1000';
    process.env.DATASET_TYPE_CONFIDENCE = '0.9';
    expect(readDatasetConfig()).toMatchObject({ enabled: true, typeConfidence: 0.9, limits: { maxRows: 1000 } });
    process.env.DATASET_TYPE_CONFIDENCE = '2';
    expect(() => readDatasetConfig()).toThrow(/DATASET_TYPE_CONFIDENCE/);
    delete process.env.DATASET_TYPE_CONFIDENCE;
    process.env.DATASET_TTL_DAYS = '0';
    expect(() => readDatasetConfig()).toThrow(/DATASET_TTL_DAYS/);
  });
});
