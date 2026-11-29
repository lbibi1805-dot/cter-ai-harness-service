import type { ContextMode } from '../../../conversation-store';
import type { PromptCacheLayout } from '../../../ai/domain/enums/promptLayout.enums';
import type { PromptContent } from '../../../ai';
import type { ContextLayer } from '../enums/context.enums';
import type { AssembledContext } from './context.interface';
import type { RenderedWorkspace } from './codeWorkspace.interface';
import type { ConversationLedger } from './factLedger.interface';

/** One context layer of an answer: estimated tokens and the ids it carried (facts, artifacts, messages). */
export interface ManifestLayer {
  name: ContextLayer;
  tokens: number;
  ids?: string[];
}

/**
 * What the assembler put into one answer's prompt (07 §6), stored in `messages.context_manifest` of the
 * assistant message. Never the prompt text itself (the messages already are in the database).
 */
export interface ContextManifest {
  v: 1;
  mode: ContextMode;
  layout: PromptCacheLayout;
  /** Turn of the question (`[Tn]`). */
  turn: number;
  /** sha256 prefix of the dynamic prompt (history + tail + question): same input ⇒ same hash; the replay compares it. */
  promptHash: string;
  /** Hash of the static layer ① (`prompt_version`): must not change between requests (prompt cache). */
  prefixHash: string;
  historyTurns: number;
  layers: ManifestLayer[];
  ledger: { uptoSeq: number; activeIds: string[]; changedIds: string[] };
  summaryUptoSeq: number;
  /** Artifacts that existed when the question was asked (replay keeps only these). */
  artifactCount: number;
  /** Reply mode: the message replied to and the chain used. */
  reply?: { targetId: string; messageIds: string[]; depth: number };
  /** The ledger had not read every earlier message yet (its job was still running). */
  staleState: boolean;
  /** Time waited for this conversation's background job before assembling (CODE_STATE_WAIT_MS, 07 I4). */
  waitedMs: number;
  /** `code_guide` for a coding turn (07 §4); absent = plain chat. */
  intent?: string;
  /** The wait ran out with the background job still running: the prompt carried the stale-state line (07 I4). */
  stillRunning?: true;
  /** What ⑤'' showed (07 §6) and, after the answer, what was committed / refused. */
  workspace?: { rev: number; focus: string[]; outline: string[]; omitted: string[]; committed?: string[]; rejected?: string[] };
}

/** What `buildContextManifest` reads: the final prompt content and the state it was built from. */
export interface ManifestInput {
  mode: ContextMode;
  layout: PromptCacheLayout;
  turn: number;
  prefixHash: string;
  content: PromptContent;
  assembled: AssembledContext;
  ledger: ConversationLedger;
  ledgerUptoSeq: number;
  /** `lastSeq` of the snapshot the prompt was built from. */
  lastSeq: number;
  summaryUptoSeq: number;
  artifactCount: number;
  reply?: { targetId: string; messageIds: string[]; depth: number };
  intent?: string;
  workspace?: RenderedWorkspace | null;
  waitedMs?: number;
  /** A background job was still running after the wait (07 I4). */
  stillRunning?: boolean;
}
