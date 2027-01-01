import type { StateManager } from '../../../shared/state/processingStateStore';
import type { Answerer } from '../../agent/domain';
import type { ModelCatalog } from '../../ai';
import type { ChatTurns } from '../../chat';
import type { SkillHandler } from '../../chat/application/interfaces/chat.interface';
import type { DatasetTurns } from '../../dataset';
import type { PromptedAgentService } from '../../agent/application/promptedAgent.service';
import type { ConversationPollerDeps } from '../application/interfaces/conversationPoller.interface';

export interface ConversationModuleDeps {
  catalog: ModelCatalog;
  state: StateManager;
  answers: Answerer;
  /** CANVAS_DEADLINE_MS: AI chain budget per request (absent = CHAT_DEADLINE_MS). */
  deadlineMs?: number;
  /** CANVAS_CONTEXT_ENABLED (context v2 — 08): the context module's turns; absent = stateless Canvas answers. */
  turns?: ChatTurns;
  /** DATASET_ENABLED: the dataset module's turns; absent = table attachments stay notes. */
  datasets?: DatasetTurns;
  /** PromptedAgentService for skill routing (planning-31122026-covestro-interview-skill). */
  prompted?: PromptedAgentService;
  /** Registered skill handlers. */
  skills?: Map<string, SkillHandler>;
  /** Test hooks: fake Canvas client, clock. */
  overrides?: Partial<ConversationPollerDeps>;
}
