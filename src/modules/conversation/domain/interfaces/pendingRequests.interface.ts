import type { AnswerMode } from '../../../agent/domain/enums/agent.enums';
import { ConversationMessage } from './conversationMessage.interface';

export interface PendingConversationRequest {
  message: ConversationMessage;
  provider: string;
  model?: string;
  question: string;
  valid: boolean;
  invalidReason?: string;
  mode: AnswerMode;
  /** Raw `task:` header (`inspect | eda | model`). */
  task?: string;
  /** Raw `skill:` header (`covestro-interview`). */
  skill?: string;
}

export interface ConversationSettings {
  activeConversationId: number | null;
  sawSystemPrompt: boolean;
}

/** One answered REQUEST/REPLY pair of a Canvas conversation (history seed of its first server-side turn). */
export interface CanvasHistoryTurn {
  question: string;
  answer: string;
}
