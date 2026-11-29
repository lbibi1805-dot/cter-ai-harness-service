import type { FactKind, FactSource, FactStatus, LedgerOpType, LedgerTrigger } from '../enums/context.enums';

/** One entry of the Fact Ledger (04 §2). Never deleted: a change is a new fact plus a status on the old one. */
export interface LedgerFact {
  /** `F1`, `F2`… — unique for the life of the conversation (never reused). */
  id: string;
  /** Normalized topic (`database`, `auth.method`): an ADD on the key of an active fact supersedes it. */
  key: string;
  /** Short sentence in the conversation's language. */
  statement: string;
  kind: FactKind;
  source: FactSource;
  /** Turn `Tn` that stated it. */
  turn: number;
  /** `messages.seq` of the user message of that turn. */
  seq: number;
  status: FactStatus;
  /** Id of the fact that replaced it (status superseded). */
  supersededBy?: string;
  /** Turn where it was superseded or retracted. */
  changedAtTurn?: number;
  /** Quote of the turn, ≤ LEDGER_EVIDENCE_MAX_CHARS. */
  evidence?: string;
}

/** `conversations.ledger` (JSONB). */
export interface ConversationLedger {
  v: 1;
  /** Next numeric id (`F{nextId}`), so ids stay unique after archiving. */
  nextId: number;
  facts: LedgerFact[];
  /** One line per inactive fact folded out of `facts` when over CONTEXT_LEDGER_MAX_FACTS (oldest first). */
  archived: string[];
}

interface LedgerOpBase {
  source: FactSource;
  evidence?: string;
  /** Turn the operation comes from (one of the pending turns; defaults to the newest). */
  turn?: number;
}

export interface LedgerAddOp extends LedgerOpBase {
  op: LedgerOpType.ADD;
  key: string;
  statement: string;
  kind: FactKind;
}

export interface LedgerSupersedeOp extends LedgerOpBase {
  op: LedgerOpType.SUPERSEDE;
  targetId: string;
  statement: string;
  /** Defaults to the target's. */
  key?: string;
  kind?: FactKind;
}

export interface LedgerRetractOp extends LedgerOpBase {
  op: LedgerOpType.RETRACT;
  targetId: string;
}

export interface LedgerNoopOp {
  op: LedgerOpType.NOOP;
}

export type LedgerOp = LedgerAddOp | LedgerSupersedeOp | LedgerRetractOp | LedgerNoopOp;

/** Ops parsed from the aux reply plus the entries that could not be read. */
export interface ParsedLedgerOps {
  ops: LedgerOp[];
  rejected: string[];
}

/** A turn the ledger job reads (`[Tn]` + the user message seq). */
export interface LedgerTurnRef {
  turn: number;
  seq: number;
}

/** A pending turn sent to the aux model. */
export interface LedgerTurnInput extends LedgerTurnRef {
  userText: string;
  assistantText: string;
}

export interface LedgerApplyResult {
  ledger: ConversationLedger;
  added: number;
  superseded: number;
  retracted: number;
  /** Why each refused op was refused (logged as warn, never thrown — 04 N6). */
  rejected: string[];
}

/** CONTEXT_LEDGER_*. */
export interface LedgerSettings {
  enabled: boolean;
  trigger: LedgerTrigger;
  /** Facts kept in `facts`; inactive ones beyond it are archived (active ones never). */
  maxFacts: number;
  /** "Hiện hành" lines in the prompt (newest). */
  renderActive: number;
  /** "Đã thay đổi" lines in the prompt (newest changes). */
  renderChanged: number;
}
