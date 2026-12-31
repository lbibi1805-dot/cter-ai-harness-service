import type { EssaySettings } from '../../modules/essay';
import type { AiConfig } from '../../modules/ai';
import type { C4Config } from '../../modules/c4';
import type { FileQaFolders } from '../../modules/fileqa/domain';
import type { GmailCredentials } from '../../modules/notification';
import type { HeartbeatSettings } from '../../modules/ops';
import type { RerankConfig } from '../../modules/rerank/domain';
import type { RetrievalConfig } from '../../modules/retrieval';
import type { CanvasAccountConfig } from '../../shared/canvas/interfaces/canvasAccount.interface';
import { AgentLimits } from '../../modules/agent/domain/interfaces/agentBudget.interface';
import type { DiagramGuardSettings } from '../../modules/agent/application/interfaces/diagramGuard.interface';
import { DatabaseSettings } from '../../shared/database/interfaces/database.interface';
import type { ObjectStorageSettings } from '../../shared/storage';
import type { CaptureSettings } from '../../modules/capture';
import type { StarlinguideSettings } from '../../modules/starlinguide';
import type { DatasetSettings } from '../../modules/dataset';
import type { DevicePushSettings } from '../../modules/device-push';
import type { AIProvider } from '../../modules/ai';
import type { AuxTimeouts, ContextSettings } from '../../modules/context';
import type { AnswerCompletenessSettings, ChatLimits } from '../../modules/chat';
import type { PromptRegistry } from '../../modules/prompts';
import type { QuizAutoConfig } from '../../modules/quiz';

export interface ContextAppConfig {
  /** CONVERSATION_STORE_ENABLED: server-side conversations + context engineering on /api/chat and /api/c4. */
  conversationStoreEnabled: boolean;
  /**
   * CANVAS_CONTEXT_ENABLED (context v2 — 08): the Canvas conversation poller answers with the same server-side memory
   * as /api/chat (needs the conversation store). Off = stateless Canvas answers, as before.
   */
  canvasContextEnabled: boolean;
  purgeDays: number;
  settings: ContextSettings;
  aux: { provider: AIProvider; model: string };
  timeouts: AuxTimeouts;
}

export interface HttpConfig {
  port: number;
  /** Bearer token for write endpoints; unset means open (legacy behaviour). */
  adminToken?: string;
  /** Bearer token for `/api/chat` and `/api/retrieve`; unset disables them (fails closed). */
  chatApiToken?: string;
  /** FRONTEND_URL / ALLOWED_ORIGINS; empty allows every origin. */
  corsOrigins: string[];
}

export interface PromptConfig {
  /** Static system prompt (layer ①): the PromptRegistry composition, or system-prompt.md when the registry is off. */
  systemPrompt: string;
  /** knowledge.md, used when RAG is unavailable. */
  knowledgeContent: string;
  /** Short sha256 of `systemPrompt` (for `messages.prompt_version`, logs, eval result names). */
  promptVersion?: string;
  /** Null/absent when PROMPT_REGISTRY_ENABLED=false or `prompts/` is missing; domains and skills are read from it. */
  registry?: PromptRegistry | null;
  /** `prompts/policies/reminder.md` (built-in copy without the registry): appended after the question on every path. */
  reminder?: string;
  /** `prompts/skills/agent/research-mode.md`; null = the agent module's built-in copy. */
  researchMode?: string | null;
  /** /c4 shared rules: precedence + domain system-architecture (null without the registry). */
  c4Rules?: string | null;
  /** `prompts/policies/diagram-syntax.md`: system prompt of the diagram repair call (null without the registry). */
  diagramSyntax?: string | null;
}

export interface PollingConfig {
  intervalMs: number;
  autostart: boolean;
  /** POLL_CURSOR_FLUSH_MS: Neon poll cursors live in RAM and are flushed at most this often (default 15 min). */
  cursorFlushMs?: number;
}

/** Every setting the service reads, grouped by the module that consumes it. */
export interface AppConfig {
  http: HttpConfig;
  accounts: CanvasAccountConfig[];
  canvasFolders: FileQaFolders;
  polling: PollingConfig;
  prompts: PromptConfig;
  /** `/api/chat` limits (MAX_CHAT_IMAGES, CHAT_MAX_BODY_MB, GEMINI_INLINE_IMAGES_MAX_MB); absent = defaults. */
  chat?: ChatLimits;
  ai: AiConfig;
  /** Null without PINECONE_API_KEY: no RAG, no agent search, vault files are stored but not indexed. */
  retrieval: RetrievalConfig | null;
  rerank: RerankConfig;
  agent: AgentLimits;
  /** DIAGRAM_SYNTAX_GUARD_ENABLED / DIAGRAM_SYNTAX_MAX_REPAIRS (12/11 plan 03 §5). */
  diagramGuard?: DiagramGuardSettings;
  /** /api/c4 (C4 Sketcher). */
  c4: C4Config;
  /** Neon (prod) or local JSON files — shared by the vault manifest and poll cursors. */
  database: DatabaseSettings;
  /** R2 (prod) or a local directory (dev): vault files and conversation artifacts. */
  storage: ObjectStorageSettings;
  /** CAPTURE_* (/api/captures for the cter-capture-client web app); absent = disabled. */
  capture?: CaptureSettings;
  /** QUIZ_AUTO_* (planning-30122026-ldb-capture-quiz-answer): auto-answer capture uploads; on by default. */
  quizAuto?: QuizAutoConfig;
  /** STARLINGUIDE_* (planning-15112026-starlinguide-push): push new capture photos to Starlinguide; absent = off. */
  starlinguide?: StarlinguideSettings;
  /** DATASET_* (planning-29112026-tabular-ingest-eda): tabular ingest / Inspect / EDA / modelling; off by default. */
  dataset?: DatasetSettings;
  /** DEVICE_PUSH_* (planning-30112026-watchy-socket-push): `/ws/device`, `/ws/admin`, `/api/devices*`; absent / no tokens = off. */
  devicePush?: DevicePushSettings;
  context: ContextAppConfig;
  /** ESSAY_* (note 15): Essay Mode on /api/chat. */
  essay: EssaySettings;
  /** ANSWER_* / LONG_ANSWER_DEADLINE_MS (12/11 plan 08): the AnswerOrchestrator; absent = defaults. */
  answers?: AnswerCompletenessSettings;
  /** HISTORY_ASSISTANT_TURN_MAX_CHARS (12/11 plan 08 Bước 5): newest assistant turn kept in history. */
  historyAssistantTurnMaxChars?: number;
  gmail: GmailCredentials;
  heartbeat: HeartbeatSettings;
}
