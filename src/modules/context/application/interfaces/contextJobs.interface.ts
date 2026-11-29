import type { StoredMessage } from '../../../conversation-store';
import type { LedgerOp } from '../../domain/interfaces/factLedger.interface';

export interface AuxTimeouts {
  /** Caption/OCR of one image in the background. */
  imageNoteMs: number;
  /** Caption/OCR before answering an image-only question (on the critical path). */
  imageNoteSyncMs: number;
  rewriteMs: number;
  compactMs: number;
  /** Design-note extraction in the background (defaults to `compactMs`). */
  designNoteMs?: number;
  /** AUX_LEDGER_TIMEOUT_MS: Fact Ledger extraction in the background (defaults to `compactMs`). */
  ledgerMs?: number;
}

/** A design_note written by a turn, refined by the aux model afterwards. */
export interface DesignNoteJob {
  id: string;
  question: string;
  answer: string;
  version: number;
  turn: number | null;
}

/** One Fact Ledger job (04 §5): the stored ledger and every message known after the turn. */
export interface LedgerJobInput {
  conversationId: string;
  /** `conversations.ledger` as loaded (opaque JSON, parsed by the domain). */
  ledger: unknown;
  ledgerUptoSeq: number;
  /** Unsummarized messages + the turn just written, oldest first; the job reads those after `ledgerUptoSeq`. */
  messages: StoredMessage[];
  /** Deterministic ops of the turn (package.json stack facts, 07 §5.3), applied before the aux ops — also without aux. */
  extraOps?: LedgerOp[];
}
