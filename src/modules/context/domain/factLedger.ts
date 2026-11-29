import { MessageKind, MessageRole, type StoredMessage } from '../../conversation-store';
import { FactKind, FactSource, FactStatus, LedgerOpType } from './enums/context.enums';
import {
  ASSISTANT_FACT_KINDS,
  BINDING_FACT_KINDS,
  CHANGED_SECTION_FROM_LEDGER,
  CHANGED_SECTION_MARK,
  CURRENT_TURN_LINE,
  FACT_ID_PATTERN,
  FACT_ID_PREFIX,
  LEDGER_ARCHIVE_MAX_LINES,
  LEDGER_CHANGE_CUES,
  LEDGER_EVIDENCE_MAX_CHARS,
  LEDGER_KEY_MAX_CHARS,
  LEDGER_MAX_OPS_PER_JOB,
  LEDGER_STATEMENT_MAX_CHARS,
  LEDGER_VERSION,
  STATE_ACTIVE_HEADER,
  STATE_CHANGED_HEADER,
  STATE_HEADER,
  STATE_MORE_ACTIVE,
  STATE_REPLACED,
  STATE_RETRACTED,
  SUMMARY_SECTION_MARKS,
} from './constants/factLedger.constants';
import { containsWord, normalizeText } from './helpers/textMatch.helper';
import type {
  ConversationLedger,
  LedgerApplyResult,
  LedgerFact,
  LedgerOp,
  LedgerSettings,
  LedgerTurnInput,
  LedgerTurnRef,
  ParsedLedgerOps,
} from './interfaces/factLedger.interface';

/**
 * Fact Ledger (planning 22/11 context v2 — 04): an append-only list of what the user stated, with the turn that
 * stated it and whether it still holds. The aux model only PROPOSES operations; this file applies them
 * deterministically, validates every one and never deletes a fact. Pure: no I/O, inputs are never mutated.
 */

const FACT_KINDS = new Set<string>(Object.values(FactKind));
const FACT_STATUSES = new Set<string>(Object.values(FactStatus));
const FACT_SOURCES = new Set<string>(Object.values(FactSource));
const OP_TYPES = new Set<string>(Object.values(LedgerOpType));

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function clip(value: unknown, max: number): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** `database`, `auth.method`: lower case, spaces → `_`, so the same topic compares equal. */
export function normalizeFactKey(key: unknown): string {
  return clip(key, LEDGER_KEY_MAX_CHARS).normalize('NFC').toLowerCase().replace(/\s+/g, '_');
}

function idNumber(id: string): number {
  const match = FACT_ID_PATTERN.exec(id);
  return match ? Number(match[1]) : 0;
}

export function isBindingKind(kind: FactKind): boolean {
  return BINDING_FACT_KINDS.has(kind);
}

export function emptyLedger(): ConversationLedger {
  return { v: LEDGER_VERSION, nextId: 1, facts: [], archived: [] };
}

function parseFact(raw: unknown): LedgerFact | null {
  const r = record(raw);
  if (!r || typeof r.id !== 'string' || !FACT_ID_PATTERN.test(r.id)) return null;
  const statement = clip(r.statement, LEDGER_STATEMENT_MAX_CHARS);
  const turn = positiveInt(r.turn);
  if (!statement || !turn || !FACT_KINDS.has(String(r.kind)) || !FACT_STATUSES.has(String(r.status))) return null;
  return {
    id: r.id,
    key: normalizeFactKey(r.key),
    statement,
    kind: r.kind as FactKind,
    source: FACT_SOURCES.has(String(r.source)) ? (r.source as FactSource) : FactSource.USER,
    turn,
    seq: positiveInt(r.seq) ?? turn * 2 - 1,
    status: r.status as FactStatus,
    ...(typeof r.supersededBy === 'string' ? { supersededBy: r.supersededBy } : {}),
    ...(positiveInt(r.changedAtTurn) ? { changedAtTurn: positiveInt(r.changedAtTurn) } : {}),
    ...(typeof r.evidence === 'string' && r.evidence.trim() ? { evidence: clip(r.evidence, LEDGER_EVIDENCE_MAX_CHARS) } : {}),
  };
}

/** `conversations.ledger` as stored (any JSON, the store's default `{"v":1,"facts":[]}` included) → a valid ledger. */
export function parseLedger(raw: unknown): ConversationLedger {
  const r = record(raw);
  if (!r) return emptyLedger();
  const facts = (Array.isArray(r.facts) ? r.facts : []).map(parseFact).filter((f): f is LedgerFact => f !== null);
  const maxId = facts.reduce((max, f) => Math.max(max, idNumber(f.id)), 0);
  const archived = (Array.isArray(r.archived) ? r.archived : []).filter((l): l is string => typeof l === 'string' && !!l.trim());
  return { v: LEDGER_VERSION, nextId: Math.max(positiveInt(r.nextId) ?? 1, maxId + 1), facts, archived };
}

function parseOp(raw: unknown): LedgerOp | string {
  const r = record(raw);
  const type = typeof r?.op === 'string' ? r.op.toUpperCase() : '';
  if (!r || !OP_TYPES.has(type)) return `unknown op ${JSON.stringify(raw)?.slice(0, 80)}`;
  if (type === LedgerOpType.NOOP) return { op: LedgerOpType.NOOP };
  const source = FACT_SOURCES.has(String(r.source)) ? (r.source as FactSource) : FactSource.USER;
  const base = {
    source,
    ...(typeof r.evidence === 'string' && r.evidence.trim() ? { evidence: clip(r.evidence, LEDGER_EVIDENCE_MAX_CHARS) } : {}),
    ...(positiveInt(r.turn) ? { turn: positiveInt(r.turn) } : {}),
  };
  const kind = FACT_KINDS.has(String(r.kind)) ? (r.kind as FactKind) : undefined;
  const statement = clip(r.statement, LEDGER_STATEMENT_MAX_CHARS);
  if (type === LedgerOpType.ADD) {
    const key = normalizeFactKey(r.key);
    if (!key || !statement) return 'ADD without key/statement';
    return { op: LedgerOpType.ADD, key, statement, kind: kind ?? FactKind.FACT, ...base };
  }
  const targetId = typeof r.targetId === 'string' ? r.targetId.trim().toUpperCase() : '';
  if (!FACT_ID_PATTERN.test(targetId)) return `${type} without a valid targetId`;
  if (type === LedgerOpType.RETRACT) return { op: LedgerOpType.RETRACT, targetId, ...base };
  if (!statement) return 'SUPERSEDE without statement';
  const key = normalizeFactKey(r.key);
  return { op: LedgerOpType.SUPERSEDE, targetId, statement, ...(key ? { key } : {}), ...(kind ? { kind } : {}), ...base };
}

/** The aux reply object `{"ops":[…]}` (or a bare array) → valid ops; unreadable entries are reported, not thrown. */
export function parseLedgerOps(json: unknown): ParsedLedgerOps {
  const list = Array.isArray(json) ? json : record(json)?.ops;
  if (!Array.isArray(list)) return { ops: [], rejected: json === undefined ? ['reply is not JSON'] : ['reply has no "ops" array'] };
  const ops: LedgerOp[] = [];
  const rejected: string[] = [];
  for (const raw of list.slice(0, LEDGER_MAX_OPS_PER_JOB)) {
    const parsed = parseOp(raw);
    if (typeof parsed === 'string') rejected.push(parsed);
    else ops.push(parsed);
  }
  if (list.length > LEDGER_MAX_OPS_PER_JOB) rejected.push(`${list.length - LEDGER_MAX_OPS_PER_JOB} ops over the per-job cap`);
  return { ops, rejected };
}

/** Normalized copy of an op (key, clipped statement) or why it cannot be applied. */
function sanitizeOp(op: Exclude<LedgerOp, { op: LedgerOpType.NOOP }>): Exclude<LedgerOp, { op: LedgerOpType.NOOP }> | string {
  if (op.op === LedgerOpType.RETRACT) return op;
  const statement = clip(op.statement, LEDGER_STATEMENT_MAX_CHARS);
  if (!statement) return `${op.op}: empty statement`;
  if (op.op === LedgerOpType.SUPERSEDE) return { ...op, statement, ...(op.key !== undefined ? { key: normalizeFactKey(op.key) || undefined } : {}) };
  const key = normalizeFactKey(op.key);
  return key ? { ...op, key, statement } : 'ADD: empty key';
}

/** 04 N3: the assistant only proposes. */
function kindFor(source: FactSource, kind: FactKind): FactKind {
  return source === FactSource.ASSISTANT && !ASSISTANT_FACT_KINDS.has(kind) ? FactKind.PROPOSAL : kind;
}

function archiveLine(fact: LedgerFact): string {
  const change = fact.status === FactStatus.SUPERSEDED && fact.supersededBy
    ? STATE_REPLACED(fact.supersededBy, fact.changedAtTurn)
    : STATE_RETRACTED(fact.changedAtTurn);
  return `[${fact.id}] (T${fact.turn}) ${fact.key}: ${fact.statement} ${change}`;
}

/** Over `maxFacts`: the oldest inactive facts become archived one-liners. Active facts are never removed. */
function capFacts(ledger: ConversationLedger, maxFacts: number): ConversationLedger {
  const overflow = ledger.facts.length - maxFacts;
  if (overflow <= 0) return ledger;
  const fold = new Set(ledger.facts.filter((f) => f.status !== FactStatus.ACTIVE).slice(0, overflow).map((f) => f.id));
  if (fold.size === 0) return ledger;
  const archived = [...ledger.archived, ...ledger.facts.filter((f) => fold.has(f.id)).map(archiveLine)].slice(-LEDGER_ARCHIVE_MAX_LINES);
  return { ...ledger, facts: ledger.facts.filter((f) => !fold.has(f.id)), archived };
}

/**
 * Applies the proposed ops in order (04 §2 table). `turns` are the turns the job read; an op names one of them
 * (`turn`), otherwise it belongs to the newest. Invalid ops are skipped with a reason. Never deletes a fact.
 */
export function applyLedgerOps(current: ConversationLedger, ops: LedgerOp[], turns: LedgerTurnRef[], maxFacts: number): LedgerApplyResult {
  const facts = current.facts.map((f) => ({ ...f }));
  let nextId = current.nextId;
  const result = { added: 0, superseded: 0, retracted: 0, rejected: [] as string[] };
  const newest = turns.reduce<LedgerTurnRef | null>((a, t) => (!a || t.turn > a.turn ? t : a), null);
  const turnOfOp = (turn?: number): LedgerTurnRef | null => turns.find((t) => t.turn === turn) ?? newest;
  const byId = (id: string) => facts.find((f) => f.id === id);

  const append = (fact: Omit<LedgerFact, 'id' | 'status'>): LedgerFact => {
    const added: LedgerFact = { id: `${FACT_ID_PREFIX}${nextId++}`, status: FactStatus.ACTIVE, ...fact };
    facts.push(added);
    result.added++;
    return added;
  };
  const replace = (target: LedgerFact, by: LedgerFact) => {
    target.status = FactStatus.SUPERSEDED;
    target.supersededBy = by.id;
    target.changedAtTurn = by.turn;
    result.superseded++;
  };

  for (const raw of ops) {
    if (raw.op === LedgerOpType.NOOP) continue;
    // Validate here too (not only in parseLedgerOps): the domain never trusts an op it did not check.
    const op = sanitizeOp(raw);
    if (typeof op === 'string') {
      result.rejected.push(op);
      continue;
    }
    const at = turnOfOp(op.turn);
    if (!at) {
      result.rejected.push(`${op.op}: no turn to attach it to`);
      continue;
    }
    const evidence = op.evidence ? { evidence: op.evidence } : {};
    if (op.op === LedgerOpType.ADD) {
      const kind = kindFor(op.source, op.kind);
      // Same key as an active fact ⇒ a change (SUPERSEDE) — unless a tentative fact would replace a binding one.
      const previous = facts.find((f) => f.status === FactStatus.ACTIVE && f.key === op.key && !(!isBindingKind(kind) && isBindingKind(f.kind)));
      if (previous && op.source === FactSource.ASSISTANT && previous.source === FactSource.USER) {
        result.rejected.push(`ADD ${op.key}: the assistant cannot replace the user's ${previous.id}`);
        continue;
      }
      const added = append({ key: op.key, statement: op.statement, kind, source: op.source, turn: at.turn, seq: at.seq, ...evidence });
      if (previous) replace(previous, added);
      continue;
    }
    const target = byId(op.targetId);
    if (!target || target.status !== FactStatus.ACTIVE) {
      result.rejected.push(`${op.op} ${op.targetId}: ${target ? `already ${target.status}` : 'no such fact'}`);
      continue;
    }
    if (op.source === FactSource.ASSISTANT && target.source === FactSource.USER) {
      result.rejected.push(`${op.op} ${op.targetId}: the assistant cannot change a fact the user stated`);
      continue;
    }
    if (op.op === LedgerOpType.RETRACT) {
      target.status = FactStatus.RETRACTED;
      target.changedAtTurn = at.turn;
      result.retracted++;
      continue;
    }
    const added = append({
      key: op.key ?? target.key, statement: op.statement, kind: kindFor(op.source, op.kind ?? target.kind), source: op.source,
      turn: at.turn, seq: at.seq, ...evidence,
    });
    replace(target, added);
  }
  const ledger = capFacts({ v: LEDGER_VERSION, nextId, facts, archived: [...current.archived] }, maxFacts);
  return { ledger, ...result };
}

export function activeFacts(ledger: ConversationLedger): LedgerFact[] {
  return ledger.facts.filter((f) => f.status === FactStatus.ACTIVE);
}

/** Superseded / retracted facts, newest change first. */
export function changedFacts(ledger: ConversationLedger): LedgerFact[] {
  return ledger.facts
    .filter((f) => f.status !== FactStatus.ACTIVE)
    .sort((a, b) => (b.changedAtTurn ?? 0) - (a.changedAtTurn ?? 0) || idNumber(b.id) - idNumber(a.id));
}

/** `- [F2] (T5) database · decision: Dùng MongoDB` */
export function activeFactLine(fact: LedgerFact): string {
  return `- [${fact.id}] (T${fact.turn}) ${fact.key} · ${fact.kind}${fact.source === FactSource.ASSISTANT ? ' (assistant)' : ''}: ${fact.statement}`;
}

function changedFactLine(fact: LedgerFact): string {
  return `- ${archiveLine(fact)}`;
}

/**
 * Layer ⑤' (04 §4): what holds now and what changed, newest first within the limits, then the label of the
 * question. Empty when there is nothing to say (new conversation, no facts, ledger off).
 */
export function renderConversationState(ledger: ConversationLedger | null, limits: Pick<LedgerSettings, 'renderActive' | 'renderChanged'>, currentTurn: number | null): string {
  const lines: string[] = [];
  if (ledger) {
    const active = activeFacts(ledger);
    const shown = active.slice(-Math.max(0, limits.renderActive));
    const changed = changedFacts(ledger).slice(0, Math.max(0, limits.renderChanged));
    if (shown.length > 0 || changed.length > 0) {
      lines.push(STATE_HEADER);
      if (shown.length > 0) {
        lines.push(STATE_ACTIVE_HEADER, ...shown.map(activeFactLine));
        if (active.length > shown.length) lines.push(STATE_MORE_ACTIVE(active.length - shown.length));
      }
      if (changed.length > 0) lines.push(STATE_CHANGED_HEADER, ...changed.map(changedFactLine));
    }
  }
  if (currentTurn !== null) lines.push(CURRENT_TURN_LINE(currentTurn));
  return lines.join('\n');
}

/**
 * The ledger as it was when messages up to `uptoSeq` had been read (replay, 07 §6): facts stated later are dropped
 * and changes made later are undone. Possible because facts are never deleted.
 */
export function ledgerAsOf(ledger: ConversationLedger, uptoSeq: number): ConversationLedger {
  const lastTurn = Math.ceil(uptoSeq / 2);
  const facts = ledger.facts
    .filter((f) => f.seq <= uptoSeq)
    .map((f): LedgerFact => {
      if (f.status === FactStatus.ACTIVE || (f.changedAtTurn ?? 0) <= lastTurn) return { ...f };
      const { supersededBy: _by, changedAtTurn: _at, ...rest } = f;
      return { ...rest, status: FactStatus.ACTIVE };
    });
  return { ...ledger, facts, archived: [...ledger.archived] };
}

/**
 * Turns the ledger has not read yet (seq > `uptoSeq`), oldest first, one entry per turn with user text (a turn with
 * only an image and no OCR has nothing to state). Summary messages are skipped.
 */
export function pendingLedgerTurns(messages: readonly StoredMessage[], uptoSeq: number): LedgerTurnInput[] {
  const turns = new Map<number, LedgerTurnInput>();
  for (const m of [...messages].filter((x) => x.seq > uptoSeq && x.kind !== MessageKind.SUMMARY && x.kind !== MessageKind.WORKSPACE).sort((a, b) => a.seq - b.seq)) {
    const turn = Math.ceil(m.seq / 2);
    const entry = turns.get(turn) ?? { turn, seq: m.seq, userText: '', assistantText: '' };
    if (m.role === MessageRole.USER) {
      entry.userText = m.text;
      entry.seq = m.seq;
    } else entry.assistantText = m.text;
    turns.set(turn, entry);
  }
  return [...turns.values()].filter((t) => t.userText.trim());
}

/** CONTEXT_LEDGER_TRIGGER=cue: does this user text state or change something? */
export function hasChangeCue(text: string): boolean {
  return containsWord(normalizeText(text), LEDGER_CHANGE_CUES);
}

function changeLine(fact: LedgerFact, ledger: ConversationLedger): string {
  const by = fact.supersededBy ? ledger.facts.find((f) => f.id === fact.supersededBy) : undefined;
  const to = by ? by.statement : 'đã rút lại';
  return `- (T${fact.turn}→T${fact.changedAtTurn ?? '?'}) ${fact.statement} → ${to}`;
}

/** The text of the 🔄 section of a summary ('' when it has none). */
function changedSection(summary: string): string {
  const start = summary.indexOf(CHANGED_SECTION_MARK);
  if (start < 0) return '';
  const rest = summary.slice(start + CHANGED_SECTION_MARK.length);
  const ends = SUMMARY_SECTION_MARKS.map((m) => rest.indexOf(m)).filter((i) => i >= 0);
  return rest.slice(0, ends.length > 0 ? Math.min(...ends) : undefined);
}

/**
 * 04 §6 post-check (no second LLM call): a summary that still mentions a superseded/retracted statement without
 * recording the change in its 🔄 section gets the missing change lines appended — the change is never lost.
 */
export function ensureLedgerConsistency(summary: string, ledger: ConversationLedger): string {
  const text = normalizeText(summary);
  const section = normalizeText(changedSection(summary));
  const missing = changedFacts(ledger)
    .filter((f) => text.includes(normalizeText(f.statement)) && !section.includes(normalizeText(f.statement)))
    .reverse()
    .map((f) => changeLine(f, ledger));
  if (missing.length === 0) return summary.trim();
  return `${summary.trim()}\n\n${CHANGED_SECTION_FROM_LEDGER}\n${missing.join('\n')}`;
}

/** The ledger block given to the compaction model (`LEDGER (authoritative)`): active, then changes. */
export function ledgerForSummary(ledger: ConversationLedger): string {
  const active = activeFacts(ledger).map(activeFactLine);
  const changed = changedFacts(ledger).reverse().map((f) => changeLine(f, ledger));
  if (active.length === 0 && changed.length === 0) return '(empty)';
  return [...active, ...(changed.length ? ['Changes:', ...changed] : [])].join('\n');
}
