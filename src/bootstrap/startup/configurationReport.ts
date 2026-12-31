import { AI_PROVIDERS, type AiModule } from '../../modules/ai';
import { HEARTBEAT_PATH } from '../../modules/ops';
import { starlinguideHost } from '../../modules/starlinguide';
import { DEFAULT_POLL_CURSOR_FLUSH_MS } from '../../modules/polling';
import { logger } from '../../shared/logging/logger';
import { ObjectStorageKind } from '../../shared/storage';
import { envSuffix } from '../helpers/config.helper';
import type { AppConfig } from '../interfaces/appConfig.interface';

/** Logs which AI routes are usable per provider, and warns about providers no route can serve. */
export function logConfiguration(config: AppConfig, ai: AiModule): void {
  const routes = AI_PROVIDERS.map((provider) => {
    const direct = ai.adapters.direct(provider) !== null;
    const openRouter = ai.adapters.openRouter(provider) !== null;
    return `${provider}=${[direct && 'direct', openRouter && 'openrouter'].filter(Boolean).join('+') || 'none'}`;
  }).join(' ');
  logger.info(`Config loaded — AI routes: ${routes} | vault=${config.retrieval?.pineconeIndex ?? 'none'}`);
  for (const provider of AI_PROVIDERS) {
    if (!ai.configuredAdapters.isConfigured(provider)) logger.warn(`${ai.adapters.credentialName(provider)} not set — ${provider} requests will fail`);
  }
}

type PublicValue = string | number | boolean | string[] | null | undefined;
type PublicConfigEntry = readonly [name: string, read: (config: AppConfig) => PublicValue];

/**
 * Reads a config field that may not exist yet (added by a later plan), e.g.
 * `optionalField(config, 'chat', 'maxImages')`. Undefined when any step is missing.
 */
function optionalField(config: AppConfig, ...path: string[]): PublicValue {
  let value: unknown = config;
  for (const key of path) value = (value as Record<string, unknown> | undefined)?.[key];
  return value as PublicValue;
}

/**
 * WHITELIST for `GET /api/config`: env name to a reader of the running value.
 * Only flags, limits, model names and resource names belong here; never keys,
 * tokens, passwords or connection strings (presence is reported as a boolean).
 * To expose a new setting, add one line.
 */
const PUBLIC_CONFIG_ENTRIES: readonly PublicConfigEntry[] = [
  // AI models and limits
  ...AI_PROVIDERS.flatMap((provider): PublicConfigEntry[] => [
    [`DEFAULT_MODEL_${envSuffix(provider)}`, (c) => c.ai?.defaultModels?.[provider]],
    [`MODEL_FALLBACK_${envSuffix(provider)}`, (c) => c.ai?.modelFallback?.[provider]],
    [`OPENROUTER_MODEL_${envSuffix(provider)}`, (c) => c.ai?.openRouter?.models?.[provider]],
  ]),
  ['OPENROUTER_ENABLED', (c) => !!c.ai?.openRouter?.apiKey],
  ['OPENROUTER_MAX_TOKENS', (c) => c.ai?.openRouter?.maxTokens],
  ['AI_TIMEOUT_MS', (c) => c.ai?.timeoutMs],
  ['MAX_RETRY_COUNT', (c) => c.ai?.maxRetryCount],
  // Chat / context engineering
  ['CHAT_API_ENABLED', (c) => !!c.http?.chatApiToken],
  ['ADMIN_TOKEN_SET', (c) => !!c.http?.adminToken],
  ['MAX_CHAT_IMAGES', (c) => optionalField(c, 'chat', 'maxImages')],
  ['CHAT_MAX_BODY_BYTES', (c) => optionalField(c, 'chat', 'maxBodyBytes')],
  ['GEMINI_INLINE_IMAGES_MAX_BYTES', (c) => optionalField(c, 'chat', 'geminiInlineImagesMaxBytes')],
  ['CHAT_UPLOAD_TTL_MS', (c) => optionalField(c, 'chat', 'uploadTtlMs')],
  ['PROMPT_VERSION', (c) => optionalField(c, 'prompts', 'promptVersion')],
  ['ESSAY_MODE_ENABLED', (c) => optionalField(c, 'essay', 'enabled') ?? optionalField(c, 'context', 'essayModeEnabled')],
  ['CONVERSATION_STORE_ENABLED', (c) => c.context?.conversationStoreEnabled],
  ['CANVAS_CONTEXT_ENABLED', (c) => c.context?.canvasContextEnabled],
  ['CONVERSATION_PURGE_DAYS', (c) => c.context?.purgeDays],
  ['AUX_PROVIDER', (c) => c.context?.aux?.provider],
  ['AUX_MODEL', (c) => c.context?.aux?.model],
  ['CONTEXT_KEEP_RECENT_TURNS', (c) => c.context?.settings?.keepRecentTurns],
  ['CONTEXT_COMPACT_THRESHOLD_TOKENS', (c) => c.context?.settings?.compactThresholdTokens],
  ['CONTEXT_HOT_WINDOW_TURNS', (c) => c.context?.settings?.hotWindowTurns],
  ['CONTEXT_MAX_PROMPT_IMAGES', (c) => c.context?.settings?.maxPromptImages],
  ['CONTEXT_LEDGER_ENABLED', (c) => c.context?.settings?.ledger?.enabled],
  ['CONTEXT_LEDGER_TRIGGER', (c) => c.context?.settings?.ledger?.trigger],
  ['CONTEXT_LEDGER_MAX_FACTS', (c) => c.context?.settings?.ledger?.maxFacts],
  ['CONTEXT_LEDGER_RENDER_ACTIVE', (c) => c.context?.settings?.ledger?.renderActive],
  ['CONTEXT_LEDGER_RENDER_CHANGED', (c) => c.context?.settings?.ledger?.renderChanged],
  ['AUX_LEDGER_TIMEOUT_MS', (c) => c.context?.timeouts?.ledgerMs],
  ['CONTEXT_REPLY_ENABLED', (c) => c.context?.settings?.reply?.enabled],
  ['CONTEXT_REPLY_MAX_DEPTH', (c) => c.context?.settings?.reply?.maxDepth],
  ['CONTEXT_MANIFEST_ENABLED', (c) => c.context?.settings?.manifestEnabled],
  ['CODE_WORKSPACE_ENABLED', (c) => c.context?.settings?.code?.enabled],
  ['CODE_WORKSPACE_MAX_FILES', (c) => c.context?.settings?.code?.maxFiles],
  ['CODE_FILE_MAX_CHARS', (c) => c.context?.settings?.code?.fileMaxChars],
  ['CODE_FOCUS_MAX_CHARS', (c) => c.context?.settings?.code?.focusMaxChars],
  ['CODE_STATE_WAIT_MS', (c) => c.context?.settings?.code?.stateWaitMs],
  ['CODE_DEBUG_RENDER_ATTEMPTS', (c) => c.context?.settings?.code?.debugRenderAttempts],
  ['CODE_DEBUG_MAX_FAILED', (c) => c.context?.settings?.code?.debugMaxFailed],
  // Retrieval
  ['RAG_ENABLED', (c) => !!c.retrieval],
  ['PINECONE_INDEX', (c) => c.retrieval?.pineconeIndex ?? null],
  ['EMBEDDING_PROVIDER', (c) => c.retrieval?.embeddingProvider ?? null],
  ['RAG_TOP_K', (c) => c.retrieval?.topK ?? null],
  ['RERANK_PROVIDER', (c) => c.rerank?.provider],
  ['RERANK_MODEL', (c) => c.rerank?.model],
  ['RERANK_CANDIDATES', (c) => c.rerank?.candidates],
  ['RERANK_TOP_N', (c) => c.rerank?.topN],
  ['AGENT_MAX_TOOL_CALLS', (c) => c.agent?.maxToolCalls],
  ['AGENT_MAX_DURATION_MS', (c) => c.agent?.maxDurationMs],
  ['AGENT_MAX_DIAGRAM_VALIDATIONS', (c) => c.agent?.maxDiagramValidations],
  ['AGENT_MAX_CODE_TOOL_CALLS', (c) => c.agent?.maxCodeToolCalls],
  ['DATASET_AGENT_MAX_TOOL_CALLS', (c) => c.agent?.maxDatasetToolCalls],
  ['DIAGRAM_SYNTAX_GUARD_ENABLED', (c) => c.diagramGuard?.enabled],
  ['DIAGRAM_SYNTAX_MAX_REPAIRS', (c) => c.diagramGuard?.maxRepairs],
  // Long, complete answers (12/11 plan 08)
  ['AI_MAX_OUTPUT_TOKENS', (c) => c.ai?.tuning?.maxOutputTokens],
  ['ANSWER_COMPLETENESS_ENABLED', (c) => c.answers?.enabled],
  ['ANSWER_MIN_WORDS_PER_QUESTION', (c) => c.answers?.minWordsPerQuestion],
  ['ANSWER_SECTION_MAX_QUESTIONS', (c) => c.answers?.sectionMaxQuestions],
  ['ANSWER_MAX_CONTINUATIONS', (c) => c.answers?.maxContinuations],
  ['ANSWER_COVERAGE_FIX', (c) => c.answers?.coverageFix],
  ['LONG_ANSWER_DEADLINE_MS', (c) => c.answers?.longAnswerDeadlineMs],
  ['ESSAY_MAX_ASPECTS', (c) => c.essay?.maxAspects],
  ['HISTORY_ASSISTANT_TURN_MAX_CHARS', (c) => c.historyAssistantTurnMaxChars],
  ['DIAGRAM_CONNECTIVITY_CHECK', (c) => c.c4?.connectivityCheck],
  ['C4_DESIGN_DISCUSSION_ENABLED', (c) => c.c4?.designDiscussionEnabled],
  // Storage
  ['VAULT_STORAGE_PROVIDER', (c) => c.database?.provider],
  ['DATABASE_CONFIGURED', (c) => !!c.database?.databaseUrl],
  ['OBJECT_STORAGE', (c) => (c.storage?.r2 ? ObjectStorageKind.R2 : ObjectStorageKind.LOCAL_DISK)],
  ['R2_BUCKET', (c) => c.storage?.r2?.bucket ?? null],
  // Tabular datasets (/api/datasets, planning-29112026-tabular-ingest-eda)
  ['DATASET_ENABLED', (c) => c.dataset?.enabled],
  ['DATASET_MAX_BYTES', (c) => c.dataset?.limits.maxBytes],
  ['DATASET_MAX_UNZIPPED_BYTES', (c) => c.dataset?.limits.maxUnzippedBytes],
  ['DATASET_MAX_SHEETS', (c) => c.dataset?.limits.maxSheets],
  ['DATASET_MAX_ROWS', (c) => c.dataset?.limits.maxRows],
  ['DATASET_MAX_COLUMNS', (c) => c.dataset?.limits.maxColumns],
  ['DATASET_MAX_CELL_CHARS', (c) => c.dataset?.limits.maxCellChars],
  ['DATASET_CHUNK_ROWS', (c) => c.dataset?.chunkRows],
  ['DATASET_PROFILE_SAMPLE_ROWS', (c) => c.dataset?.profileSampleRows],
  ['DATASET_TYPE_CONFIDENCE', (c) => c.dataset?.typeConfidence],
  ['DATASET_QUERY_MAX_ROWS', (c) => c.dataset?.queryMaxRows],
  ['DATASET_QUERY_MAX_GROUPS', (c) => c.dataset?.queryMaxGroups],
  ['DATASET_MAX_CHARTS_PER_ANSWER', (c) => c.dataset?.maxChartsPerAnswer],
  ['DATASET_MAX_PER_REQUEST', (c) => c.dataset?.maxPerRequest],
  ['DATASET_TTL_DAYS', (c) => c.dataset?.ttlDays],
  ['DATASET_MAX_CONCURRENT_INGEST', (c) => c.dataset?.maxConcurrentIngest],
  ['DATASET_INSPECT_CHARTS', (c) => c.dataset?.inspectCharts],
  // Photo capture (/api/captures, used by the cter-capture-client web app)
  ['CAPTURE_ENABLED', (c) => !!c.capture?.apiKey],
  ['CAPTURE_STORAGE', (c) => (c.capture ? (c.capture.storage.r2 ? ObjectStorageKind.R2 : ObjectStorageKind.LOCAL_DISK) : undefined)],
  ['CAPTURE_R2_BUCKET', (c) => (c.capture ? c.capture.storage.r2?.bucket ?? null : undefined)],
  ['CAPTURE_URL_TTL_SECONDS', (c) => c.capture?.urlTtlSeconds],
  ['CAPTURE_MAX_IMAGE_MB', (c) => (c.capture ? Math.round(c.capture.maxImageBytes / (1024 * 1024)) : undefined)],
  // Quiz auto-answer (planning-30122026-ldb-capture-quiz-answer): flags and limits only, never secrets
  ['QUIZ_AUTO_ENABLED', (c) => c.quizAuto?.enabled],
  ['QUIZ_AUTO_FOLDERS', (c) => c.quizAuto?.folders.join(',')],
  ['QUIZ_AUTO_TRIGGER_WINDOW_MS', (c) => c.quizAuto?.triggerWindowMs],
  ['QUIZ_AUTO_MAX_PENDING', (c) => c.quizAuto?.maxPending],
  ['QUIZ_AUTO_HISTORY_SIZE', (c) => c.quizAuto?.historySize],
  ['QUIZ_AUTO_TTL_MINUTES', (c) => (c.quizAuto ? Math.round(c.quizAuto.ttlMs / 60_000) : undefined)],
  ['QUIZ_AUTO_JOB_TIMEOUT_MS', (c) => c.quizAuto?.jobTimeoutMs],
  // Starlinguide push (new capture uploads → Starlinguide Partner API); never the secret or the emails
  ['STARLINGUIDE_ENABLED', (c) => !!c.starlinguide],
  ['STARLINGUIDE_HOST', (c) => (c.starlinguide ? starlinguideHost(c.starlinguide.baseUrl) : undefined)],
  ['STARLINGUIDE_EMAIL_COUNT', (c) => c.starlinguide?.emails.length],
  ['STARLINGUIDE_FLUSH_DELAY_MS', (c) => c.starlinguide?.flushDelayMs],
  ['STARLINGUIDE_TIMEOUT_MS', (c) => c.starlinguide?.timeoutMs],
  // Harness → Watchy push (/ws/device, /ws/admin, /api/devices; planning-30112026-watchy-socket-push); never the tokens
  ['DEVICE_PUSH_ENABLED', (c) => (c.devicePush ? c.devicePush.tokens.size > 0 : undefined)],
  ['DEVICE_PUSH_DEVICES', (c) => (c.devicePush ? [...c.devicePush.tokens.keys()].join(',') : undefined)],
  ['DEVICE_PUSH_HEARTBEAT_SEC', (c) => c.devicePush?.heartbeatSec],
  ['DEVICE_PUSH_HELLO_TIMEOUT_MS', (c) => c.devicePush?.helloTimeoutMs],
  ['DEVICE_PUSH_MAILBOX_SIZE', (c) => c.devicePush?.mailboxSize],
  ['DEVICE_PUSH_MESSAGE_TTL_SEC', (c) => c.devicePush?.messageTtlSec],
  ['DEVICE_PUSH_MAX_TEXT_BYTES', (c) => c.devicePush?.maxTextBytes],
  ['DEVICE_PUSH_ADMIN_LOG_SIZE', (c) => c.devicePush?.adminLogSize],
  // Polling and heartbeat
  ['POLL_INTERVAL_MS', (c) => c.polling?.intervalMs],
  ['POLL_AUTOSTART', (c) => c.polling?.autostart],
  ['POLL_CURSOR_FLUSH_MS', (c) => c.polling?.cursorFlushMs ?? DEFAULT_POLL_CURSOR_FLUSH_MS],
  ['CANVAS_ACCOUNTS', (c) => c.accounts?.length],
  ['CRON_ENABLED', (c) => c.heartbeat?.enabled],
  ['CRON_INTERVAL_MS', (c) => c.heartbeat?.intervalMs],
  ['HEARTBEAT_PATH', () => HEARTBEAT_PATH],
];

/** Names that must never appear in `/api/config`, whatever the whitelist says. */
const SECRET_NAME_PATTERN = /(_KEY|TOKEN$|SECRET|PASSWORD|DATABASE_URL|_URL$)/;
/** `scheme://user:pass@host`: a URL carrying credentials. */
const CREDENTIAL_URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/[^/\s]*@/i;

/** Non-secret flags and limits the service runs with (`GET /api/config`). Missing fields are omitted. */
export function publicConfigView(config: AppConfig): Record<string, PublicValue> {
  const view: Record<string, PublicValue> = {};
  for (const [name, read] of PUBLIC_CONFIG_ENTRIES) {
    if (SECRET_NAME_PATTERN.test(name)) continue;
    const value = read(config);
    if (value === undefined) continue;
    if (typeof value === 'string' && CREDENTIAL_URL_PATTERN.test(value)) continue;
    view[name] = value;
  }
  return view;
}
