import type { StoredMessage } from '../../../conversation-store';

/** CONTEXT_REPLY_*. */
export interface ReplySettings {
  /** False = a `reply` request is answered like `full` (the link is still stored) — rollback switch. */
  enabled: boolean;
  /** Turns of the chain at most (the target turn included). */
  maxDepth: number;
}

/** Result of one pass of `buildReplyChain` over the messages known so far. */
export interface ReplyChainResult {
  /** Messages of the chain, oldest first (both messages of each turn when known). */
  messages: StoredMessage[];
  /** Turns walked. */
  depth: number;
  /** An ancestor the pool does not hold yet: load it (with its turn partner) and run again. */
  missingId: string | null;
  /** The chain looped back on itself (stopped there). */
  cycle: boolean;
}
