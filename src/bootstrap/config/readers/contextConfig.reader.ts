import { AIProvider } from '../../../modules/ai';
import { PromptCacheLayout } from '../../../modules/ai/domain/enums/promptLayout.enums';
import { ArtifactResolverMode, DEFAULT_CONTEXT_SETTINGS, DEFAULT_RESOLVER_SETTINGS, LedgerTrigger } from '../../../modules/context';
import { ArtifactKind, DEFAULT_CONVERSATION_PURGE_DAYS } from '../../../modules/conversation-store';
import { readBoolean, readEnum, readInt, readList, readOptionalString, readString } from '../../../shared/config/env';
import { ConfigurationError } from '../../../shared/errors';
import type { ContextAppConfig } from '../../interfaces/appConfig.interface';

export const DEFAULT_AUX_PROVIDER = AIProvider.GEMINI;
export const DEFAULT_AUX_MODEL = 'gemini-3.1-flash-lite';

function readNumber(name: string, fallback: number): number {
  const raw = readOptionalString(name);
  if (raw === undefined) return fallback;
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) throw new ConfigurationError(`${name} must be a number, got "${raw}"`);
  return value;
}

function nonNegative(name: string, value: number): number {
  if (value < 0) throw new ConfigurationError(`${name} must be 0 or a positive integer, got ${value}`);
  return value;
}

function positive(name: string, value: number): number {
  if (value < 1) throw new ConfigurationError(`${name} must be a positive integer, got ${value}`);
  return value;
}

function readKinds(name: string, fallback: readonly ArtifactKind[]): ArtifactKind[] {
  const allowed = Object.values(ArtifactKind) as string[];
  const kinds = readList(name, fallback);
  const unknown = kinds.filter((k) => !allowed.includes(k));
  if (unknown.length > 0) throw new ConfigurationError(`${name} has unknown artifact kinds: ${unknown.join(', ')} (allowed: ${allowed.join(', ')})`);
  return kinds as ArtifactKind[];
}

/** Conversation store (feature flag, default off) + context engineering + artifact resolver + aux model. */
export function readContextConfig(): ContextAppConfig {
  return {
    conversationStoreEnabled: readBoolean('CONVERSATION_STORE_ENABLED', false),
    // Off by default: Canvas answers then cost 1 Neon read + 1 transaction each (polls without a request: 0).
    canvasContextEnabled: readBoolean('CANVAS_CONTEXT_ENABLED', false),
    purgeDays: readInt('CONVERSATION_PURGE_DAYS', DEFAULT_CONVERSATION_PURGE_DAYS),
    settings: {
      ...DEFAULT_CONTEXT_SETTINGS,
      keepRecentTurns: readInt('CONTEXT_KEEP_RECENT_TURNS', DEFAULT_CONTEXT_SETTINGS.keepRecentTurns),
      compactThresholdTokens: readInt('CONTEXT_COMPACT_THRESHOLD_TOKENS', DEFAULT_CONTEXT_SETTINGS.compactThresholdTokens),
      pinnedKinds: readKinds('CONTEXT_PINNED_KINDS', DEFAULT_CONTEXT_SETTINGS.pinnedKinds),
      promptLayout: readEnum('PROMPT_CACHE_LAYOUT', PromptCacheLayout, DEFAULT_CONTEXT_SETTINGS.promptLayout),
      hotWindowTurns: nonNegative('CONTEXT_HOT_WINDOW_TURNS', readInt('CONTEXT_HOT_WINDOW_TURNS', DEFAULT_CONTEXT_SETTINGS.hotWindowTurns)),
      maxPromptImages: nonNegative('CONTEXT_MAX_PROMPT_IMAGES', readInt('CONTEXT_MAX_PROMPT_IMAGES', DEFAULT_CONTEXT_SETTINGS.maxPromptImages)),
      ledger: {
        enabled: readBoolean('CONTEXT_LEDGER_ENABLED', DEFAULT_CONTEXT_SETTINGS.ledger.enabled),
        trigger: readEnum('CONTEXT_LEDGER_TRIGGER', LedgerTrigger, DEFAULT_CONTEXT_SETTINGS.ledger.trigger),
        maxFacts: positive('CONTEXT_LEDGER_MAX_FACTS', readInt('CONTEXT_LEDGER_MAX_FACTS', DEFAULT_CONTEXT_SETTINGS.ledger.maxFacts)),
        renderActive: nonNegative('CONTEXT_LEDGER_RENDER_ACTIVE', readInt('CONTEXT_LEDGER_RENDER_ACTIVE', DEFAULT_CONTEXT_SETTINGS.ledger.renderActive)),
        renderChanged: nonNegative('CONTEXT_LEDGER_RENDER_CHANGED', readInt('CONTEXT_LEDGER_RENDER_CHANGED', DEFAULT_CONTEXT_SETTINGS.ledger.renderChanged)),
      },
      reply: {
        enabled: readBoolean('CONTEXT_REPLY_ENABLED', DEFAULT_CONTEXT_SETTINGS.reply.enabled),
        maxDepth: positive('CONTEXT_REPLY_MAX_DEPTH', readInt('CONTEXT_REPLY_MAX_DEPTH', DEFAULT_CONTEXT_SETTINGS.reply.maxDepth)),
      },
      manifestEnabled: readBoolean('CONTEXT_MANIFEST_ENABLED', DEFAULT_CONTEXT_SETTINGS.manifestEnabled),
      code: {
        enabled: readBoolean('CODE_WORKSPACE_ENABLED', DEFAULT_CONTEXT_SETTINGS.code.enabled),
        maxFiles: positive('CODE_WORKSPACE_MAX_FILES', readInt('CODE_WORKSPACE_MAX_FILES', DEFAULT_CONTEXT_SETTINGS.code.maxFiles)),
        fileMaxChars: positive('CODE_FILE_MAX_CHARS', readInt('CODE_FILE_MAX_CHARS', DEFAULT_CONTEXT_SETTINGS.code.fileMaxChars)),
        focusMaxChars: nonNegative('CODE_FOCUS_MAX_CHARS', readInt('CODE_FOCUS_MAX_CHARS', DEFAULT_CONTEXT_SETTINGS.code.focusMaxChars)),
        stateWaitMs: nonNegative('CODE_STATE_WAIT_MS', readInt('CODE_STATE_WAIT_MS', DEFAULT_CONTEXT_SETTINGS.code.stateWaitMs)),
        debugRenderAttempts: positive('CODE_DEBUG_RENDER_ATTEMPTS', readInt('CODE_DEBUG_RENDER_ATTEMPTS', DEFAULT_CONTEXT_SETTINGS.code.debugRenderAttempts)),
        debugMaxFailed: positive('CODE_DEBUG_MAX_FAILED', readInt('CODE_DEBUG_MAX_FAILED', DEFAULT_CONTEXT_SETTINGS.code.debugMaxFailed)),
      },
      resolver: {
        ...DEFAULT_RESOLVER_SETTINGS,
        mode: readEnum('ARTIFACT_RESOLVER_MODE', ArtifactResolverMode, DEFAULT_RESOLVER_SETTINGS.mode),
        minScore: readNumber('ARTIFACT_RESOLVER_MIN_SCORE', DEFAULT_RESOLVER_SETTINGS.minScore),
        margin: readNumber('ARTIFACT_RESOLVER_MARGIN', DEFAULT_RESOLVER_SETTINGS.margin),
        auxTimeoutMs: readInt('ARTIFACT_RESOLVER_AUX_TIMEOUT_MS', DEFAULT_RESOLVER_SETTINGS.auxTimeoutMs),
      },
    },
    aux: {
      provider: readEnum('AUX_PROVIDER', AIProvider, DEFAULT_AUX_PROVIDER),
      model: readString('AUX_MODEL', DEFAULT_AUX_MODEL),
    },
    timeouts: {
      imageNoteMs: 30_000,
      imageNoteSyncMs: readInt('AUX_SYNC_TIMEOUT_MS', 15_000),
      rewriteMs: 8_000,
      compactMs: 60_000,
      designNoteMs: 30_000,
      // Same budget as the compaction by default (06 §3): both are one background aux call after the answer.
      ledgerMs: positive('AUX_LEDGER_TIMEOUT_MS', readInt('AUX_LEDGER_TIMEOUT_MS', 60_000)),
    },
  };
}
