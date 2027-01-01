import type { CanvasAccountConfig } from '../../../../shared/canvas/interfaces/canvasAccount.interface';
import type { ConversationGateway } from '../../domain/interfaces/canvasConversation.port';
import type { ChatTurns } from '../../../chat';
import type { DatasetTurns } from '../../../dataset';
import type { ConversationMessage } from '../../domain/interfaces/conversationMessage.interface';
import { PendingConversationRequest } from '../../domain/interfaces/pendingRequests.interface';
import type { PromptedAgentService } from '../../../agent/application/promptedAgent.service';
import type { SkillHandler } from '../../../chat/application/interfaces/chat.interface';

export interface ConversationPollerDeps {
  createClient: (account: CanvasAccountConfig) => ConversationGateway;
  now?: () => number;
  /** CANVAS_DEADLINE_MS: the AI chain of one request (absent = the invocation default, CHAT_DEADLINE_MS). */
  deadlineMs?: number;
  /** CANVAS_CONTEXT_ENABLED (context v2 — 08): server-side memory for Canvas conversations; absent = stateless, as before. */
  turns?: ChatTurns;
  /** DATASET_ENABLED (planning-29112026-tabular-ingest-eda): table attachments → datasets; absent = `[attachment: …]` notes, as before. */
  datasets?: DatasetTurns;
  /** PromptedAgentService for skill routing (planning-31122026-covestro-interview-skill). */
  prompted?: PromptedAgentService;
  /** Registered skill handlers. */
  skills?: Map<string, SkillHandler>;
}

export interface CachedSettings {
  conversationId: number;
  expiresAt: number;
}

/** One pending request being answered. */
export interface RequestTask {
  request: PendingConversationRequest;
  conversationId: number;
  account: CanvasAccountConfig;
  client: ConversationGateway;
  /** Processing-state key (also used as its "file name"). */
  key: string;
  /** Every message of the Canvas conversation (history seed of its first server-side turn). */
  messages: ConversationMessage[];
}
