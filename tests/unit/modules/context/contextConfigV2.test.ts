import { describe, it, expect, afterEach, vi } from 'vitest';
import { readContextConfig } from '../../../../src/bootstrap/config/readers/contextConfig.reader';
import { DEFAULT_CONTEXT_SETTINGS, LedgerTrigger } from '../../../../src/modules/context';
import { ConfigurationError } from '../../../../src/shared/errors';

const VARS = [
  'CONTEXT_LEDGER_ENABLED', 'CONTEXT_LEDGER_TRIGGER', 'CONTEXT_LEDGER_MAX_FACTS', 'CONTEXT_LEDGER_RENDER_ACTIVE', 'CONTEXT_LEDGER_RENDER_CHANGED',
  'AUX_LEDGER_TIMEOUT_MS', 'CONTEXT_REPLY_ENABLED', 'CONTEXT_REPLY_MAX_DEPTH', 'CONTEXT_MANIFEST_ENABLED',
];

describe('readContextConfig — context v2 env (06 §3)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('defaults: ledger on (always, 120 / 40 / 15), reply on (depth 8), manifest on, ledger timeout = compaction timeout', () => {
    for (const v of VARS) vi.stubEnv(v, '');
    const config = readContextConfig();
    expect(config.settings.ledger).toEqual({ enabled: true, trigger: LedgerTrigger.ALWAYS, maxFacts: 120, renderActive: 40, renderChanged: 15 });
    expect(config.settings.reply).toEqual({ enabled: true, maxDepth: 8 });
    expect(config.settings.manifestEnabled).toBe(true);
    expect(config.timeouts.ledgerMs).toBe(config.timeouts.compactMs);
    expect(config.settings.ledger).toEqual(DEFAULT_CONTEXT_SETTINGS.ledger);
  });

  it('reads every switch (rollback: CONTEXT_LEDGER_ENABLED / CONTEXT_REPLY_ENABLED = false)', () => {
    vi.stubEnv('CONTEXT_LEDGER_ENABLED', 'false');
    vi.stubEnv('CONTEXT_LEDGER_TRIGGER', 'cue');
    vi.stubEnv('CONTEXT_LEDGER_MAX_FACTS', '50');
    vi.stubEnv('CONTEXT_LEDGER_RENDER_ACTIVE', '10');
    vi.stubEnv('CONTEXT_LEDGER_RENDER_CHANGED', '0');
    vi.stubEnv('AUX_LEDGER_TIMEOUT_MS', '20000');
    vi.stubEnv('CONTEXT_REPLY_ENABLED', 'false');
    vi.stubEnv('CONTEXT_REPLY_MAX_DEPTH', '4');
    vi.stubEnv('CONTEXT_MANIFEST_ENABLED', 'false');
    const config = readContextConfig();
    expect(config.settings.ledger).toEqual({ enabled: false, trigger: LedgerTrigger.CUE, maxFacts: 50, renderActive: 10, renderChanged: 0 });
    expect(config.settings.reply).toEqual({ enabled: false, maxDepth: 4 });
    expect(config.settings.manifestEnabled).toBe(false);
    expect(config.timeouts.ledgerMs).toBe(20_000);
  });

  it('fails fast on a bad value', () => {
    for (const [name, value] of [['CONTEXT_LEDGER_TRIGGER', 'sometimes'], ['CONTEXT_REPLY_MAX_DEPTH', '0'], ['CONTEXT_LEDGER_MAX_FACTS', '-1'], ['CONTEXT_LEDGER_ENABLED', 'yes']]) {
      vi.unstubAllEnvs();
      vi.stubEnv(name, value);
      expect(() => readContextConfig(), name).toThrow(ConfigurationError);
    }
  });
});
