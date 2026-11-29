import { FactKind, LedgerTrigger } from '../enums/context.enums';
import type { LedgerSettings } from '../interfaces/factLedger.interface';

/** CONTEXT_LEDGER_* defaults (06 §3). */
export const DEFAULT_LEDGER_SETTINGS: LedgerSettings = {
  enabled: true,
  // Quality first; `cue` saves aux calls once P0 shows what `always` costs (Q3).
  trigger: LedgerTrigger.ALWAYS,
  // ~120 short lines ≈ 3k tokens stored; active facts are never cut, only old inactive ones are archived.
  maxFacts: 120,
  // 40 + 15 lines ≈ 1.5k tokens in the tail: enough for a long design discussion, small next to the history.
  renderActive: 40,
  renderChanged: 15,
};

/** Kinds that bind the answer. A tentative kind (proposal, hypothesis) never replaces one of these on its own. */
export const BINDING_FACT_KINDS: ReadonlySet<FactKind> = new Set([
  FactKind.DECISION, FactKind.CONSTRAINT, FactKind.REQUIREMENT, FactKind.PREFERENCE, FactKind.FACT,
]);

/** Only these may come from the assistant (04 N3: its suggestions are proposals until the user accepts). */
export const ASSISTANT_FACT_KINDS: ReadonlySet<FactKind> = new Set([FactKind.PROPOSAL]);

export const LEDGER_VERSION = 1;
export const FACT_ID_PREFIX = 'F';
export const FACT_ID_PATTERN = /^F(\d{1,6})$/;

/** Field caps applied to aux output (a runaway reply must not grow the row). */
export const LEDGER_KEY_MAX_CHARS = 60;
export const LEDGER_STATEMENT_MAX_CHARS = 240;
export const LEDGER_EVIDENCE_MAX_CHARS = 200;
/** Ops read from one aux reply at most. */
export const LEDGER_MAX_OPS_PER_JOB = 12;
/** Archived one-liners kept (newest). */
export const LEDGER_ARCHIVE_MAX_LINES = 20;

/** Pending turns sent to the aux model at most (newest), and the per-message cap (04 §5: ≤ 4k chars per turn). */
export const LEDGER_PENDING_MAX_TURNS = 6;
export const LEDGER_MESSAGE_MAX_CHARS = 2000;

// ── Rendering (layer ⑤' CONVERSATION STATE, 04 §4) ─────────────────────────
export const STATE_HEADER = '## CONVERSATION STATE (mới nhất thắng)';
export const STATE_ACTIVE_HEADER = '### Hiện hành';
export const STATE_CHANGED_HEADER = '### Đã thay đổi (chỉ là lịch sử, không còn hiệu lực)';
export const STATE_MORE_ACTIVE = (hidden: number) => `- … (+${hidden} fact cũ hơn vẫn hiện hành)`;
export const STATE_REPLACED = (byId: string, turn: number | undefined) => `→ thay bởi ${byId}${turn ? ` ở T${turn}` : ''}`;
export const STATE_RETRACTED = (turn: number | undefined) => `→ đã rút lại${turn ? ` ở T${turn}` : ''}`;
/** Last line of the state block: which turn the question below is (labels of 04 §3). */
export const CURRENT_TURN_LINE = (turn: number) => `[T${turn}] = câu hỏi hiện tại (lượt mới nhất — nếu khác các lượt trước thì lượt này thắng).`;

// ── Summary post-check (04 §6) ──────────────────────────────────────────────
export const CHANGED_SECTION_MARK = '🔄';
export const CHANGED_SECTION_HEADING = '🔄 Đã thay đổi';
export const CHANGED_SECTION_FROM_LEDGER = '🔄 Đã thay đổi (bổ sung từ ledger)';
/** Headings that end the 🔄 section of a summary. */
export const SUMMARY_SECTION_MARKS: readonly string[] = ['🎯', '✅', '📌', '❓', '🔗'];

/**
 * CONTEXT_LEDGER_TRIGGER=cue: words that state or change something (whole words, NFC lower case).
 * Kept broad on purpose: a missed cue only delays the ledger until the next cue (pending turns accumulate).
 */
export const LEDGER_CHANGE_CUES: readonly string[] = [
  'dùng', 'chọn', 'không', 'bỏ', 'đổi', 'thay', 'thực ra', 'sửa lại', 'không phải', 'quay lại', 'thôi', 'phải', 'cần', 'yêu cầu',
  'giả sử', 'nếu như', 'quyết định', 'chốt', 'use', 'instead', 'actually', 'not', 'switch', 'drop', 'must', 'require', 'decide',
];
