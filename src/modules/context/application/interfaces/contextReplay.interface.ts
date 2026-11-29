import type { ContextMode } from '../../../conversation-store';

/** Result of replaying one answer's context offline (07 §6). */
export interface ContextReplayReport {
  conversationId: string;
  /** The assistant message replayed. */
  messageId: string;
  turn: number;
  mode: ContextMode;
  /** `promptHash` stored in the manifest when the answer was given. */
  expectedHash: string;
  /** Hash of the prompt rebuilt now. */
  actualHash: string;
  match: boolean;
  /** Why a mismatch may be expected (summary rewritten since, settings changed, aux resolver…). */
  notes: string[];
  /** The rebuilt dynamic prompt (to diff, or to run again with another model). */
  prompt: { history: { role: string; text: string }[]; memory?: string; tail?: string; question: string };
}
