import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  FactKind,
  FactSource,
  FactStatus,
  LedgerOpType,
  activeFacts,
  applyLedgerOps,
  emptyLedger,
  ensureLedgerConsistency,
  hasChangeCue,
  ledgerAsOf,
  parseLedger,
  parseLedgerOps,
  pendingLedgerTurns,
  renderConversationState,
  type ConversationLedger,
  type LedgerOp,
} from '../../../../src/modules/context';
import { MessageKind, MessageRole, type StoredMessage } from '../../../../src/modules/conversation-store';

const LIMITS = { renderActive: 40, renderChanged: 15 };
const T = (turn: number) => [{ turn, seq: turn * 2 - 1 }];

function add(key: string, statement: string, kind = FactKind.DECISION, source = FactSource.USER): LedgerOp {
  return { op: LedgerOpType.ADD, key, statement, kind, source };
}

function run(ledger: ConversationLedger, turn: number, ...ops: LedgerOp[]): ConversationLedger {
  return applyLedgerOps(ledger, ops, T(turn), 120).ledger;
}

describe('Fact Ledger — A then not A (04 §7)', () => {
  it('T1 PostgreSQL → T5 MongoDB → T8 back to PostgreSQL: one active fact, the history kept with turns', () => {
    let ledger = run(emptyLedger(), 1, add('database', 'Dùng PostgreSQL'));
    ledger = run(ledger, 3, add('cache', 'Giả sử dùng Redis làm cache', FactKind.HYPOTHESIS));
    ledger = run(ledger, 5, { op: LedgerOpType.SUPERSEDE, targetId: 'F1', statement: 'Dùng MongoDB, KHÔNG dùng PostgreSQL', source: FactSource.USER });
    ledger = run(ledger, 8, add('database', 'Quay lại PostgreSQL'));                       // ADD on an active key = SUPERSEDE

    const db = ledger.facts.filter((f) => f.key === 'database');
    expect(db.map((f) => [f.id, f.status, f.turn, f.supersededBy, f.changedAtTurn])).toEqual([
      ['F1', FactStatus.SUPERSEDED, 1, 'F3', 5],
      ['F3', FactStatus.SUPERSEDED, 5, 'F4', 8],
      ['F4', FactStatus.ACTIVE, 8, undefined, undefined],
    ]);
    expect(activeFacts(ledger).map((f) => f.id)).toEqual(['F2', 'F4']);                    // the hypothesis stays apart

    const state = renderConversationState(ledger, LIMITS, 9);
    expect(state).toContain('## CONVERSATION STATE (mới nhất thắng)');
    expect(state).toContain('- [F4] (T8) database · decision: Quay lại PostgreSQL');
    expect(state).toContain('- [F2] (T3) cache · hypothesis: Giả sử dùng Redis làm cache');
    expect(state).toContain('- [F3] (T5) database: Dùng MongoDB, KHÔNG dùng PostgreSQL → thay bởi F4 ở T8');
    expect(state).toContain('- [F1] (T1) database: Dùng PostgreSQL → thay bởi F3 ở T5');
    expect(state.indexOf('### Hiện hành')).toBeLessThan(state.indexOf('### Đã thay đổi'));
    expect(state.trim().endsWith('[T9] = câu hỏi hiện tại (lượt mới nhất — nếu khác các lượt trước thì lượt này thắng).')).toBe(true);
  });

  it('a hypothesis never replaces a decision on the same key; a later decision replaces a hypothesis', () => {
    let ledger = run(emptyLedger(), 1, add('database', 'Dùng PostgreSQL'));
    ledger = run(ledger, 2, add('database', 'Giả sử dùng Mongo', FactKind.HYPOTHESIS));
    expect(activeFacts(ledger).map((f) => f.id)).toEqual(['F1', 'F2']);
    ledger = run(ledger, 3, add('cache', 'Nếu như có Redis', FactKind.HYPOTHESIS));
    ledger = run(ledger, 4, add('cache', 'Dùng Redis làm cache'));
    expect(ledger.facts.find((f) => f.id === 'F3')).toMatchObject({ status: FactStatus.SUPERSEDED, supersededBy: 'F4' });
  });

  it('RETRACT withdraws without replacement', () => {
    let ledger = run(emptyLedger(), 1, add('nfr.realtime', 'Cần realtime', FactKind.REQUIREMENT));
    ledger = run(ledger, 4, { op: LedgerOpType.RETRACT, targetId: 'F1', source: FactSource.USER });
    expect(ledger.facts[0]).toMatchObject({ status: FactStatus.RETRACTED, changedAtTurn: 4 });
    expect(renderConversationState(ledger, LIMITS, null)).toContain('→ đã rút lại ở T4');
  });

  it('04 N3: the assistant only proposes and never changes what the user stated', () => {
    let ledger = run(emptyLedger(), 1, add('database', 'Dùng PostgreSQL'));
    const result = applyLedgerOps(ledger, [
      add('queue', 'Nên dùng Kafka', FactKind.DECISION, FactSource.ASSISTANT),
      { op: LedgerOpType.SUPERSEDE, targetId: 'F1', statement: 'Dùng Cassandra', source: FactSource.ASSISTANT },
    ], T(2), 120);
    ledger = result.ledger;
    expect(ledger.facts.find((f) => f.key === 'queue')).toMatchObject({ kind: FactKind.PROPOSAL, source: FactSource.ASSISTANT });
    expect(ledger.facts[0].status).toBe(FactStatus.ACTIVE);
    expect(result.rejected).toEqual([expect.stringContaining('cannot change a fact the user stated')]);
    // The user accepts the proposal: a binding fact from the user replaces it.
    ledger = run(ledger, 3, add('queue', 'Dùng Kafka'));
    expect(activeFacts(ledger).find((f) => f.key === 'queue')).toMatchObject({ source: FactSource.USER, kind: FactKind.DECISION });
  });

  it('invalid ops are skipped with a reason, never thrown (04 N6)', () => {
    const ledger = run(emptyLedger(), 1, add('database', 'Dùng PostgreSQL'));
    const result = applyLedgerOps(ledger, [
      { op: LedgerOpType.SUPERSEDE, targetId: 'F9', statement: 'x', source: FactSource.USER },
      { op: LedgerOpType.RETRACT, targetId: 'F1', source: FactSource.USER },
      { op: LedgerOpType.RETRACT, targetId: 'F1', source: FactSource.USER },
      { op: LedgerOpType.NOOP },
    ], T(2), 120);
    expect(result.rejected).toEqual(['SUPERSEDE F9: no such fact', 'RETRACT F1: already retracted']);
    expect(result.retracted).toBe(1);
    expect(applyLedgerOps(ledger, [add('x', 'y')], [], 120).rejected).toEqual(['ADD: no turn to attach it to']);
  });

  it('an op names one of the pending turns; otherwise it belongs to the newest', () => {
    const turns = [{ turn: 3, seq: 5 }, { turn: 4, seq: 7 }];
    const { ledger } = applyLedgerOps(emptyLedger(), [{ ...add('a', 'A'), turn: 3 } as LedgerOp, { ...add('b', 'B'), turn: 99 } as LedgerOp], turns, 120);
    expect(ledger.facts.map((f) => [f.key, f.turn, f.seq])).toEqual([['a', 3, 5], ['b', 4, 7]]);
  });

  it('over CONTEXT_LEDGER_MAX_FACTS the oldest inactive facts are archived; active facts and ids are never lost', () => {
    let ledger = emptyLedger();
    for (let t = 1; t <= 6; t++) ledger = run(ledger, t, add('database', `DB v${t}`));
    ledger = applyLedgerOps(ledger, [add('auth', 'OAuth')], T(7), 4).ledger;
    expect(ledger.facts.map((f) => f.id)).toEqual(['F4', 'F5', 'F6', 'F7']);
    expect(ledger.archived[0]).toBe('[F1] (T1) database: DB v1 → thay bởi F2 ở T2');
    expect(run(ledger, 8, add('x', 'y')).facts.at(-1)!.id).toBe('F8');                  // ids keep counting
  });

  it('render caps: the newest active and the newest changes, with a "+n" line', () => {
    let ledger = emptyLedger();
    for (let t = 1; t <= 5; t++) ledger = run(ledger, t, add(`k${t}`, `S${t}`));
    const state = renderConversationState(ledger, { renderActive: 2, renderChanged: 0 }, null);
    expect(state).toContain('[F5]');
    expect(state).not.toContain('[F3]');
    expect(state).toContain('(+3 fact cũ hơn vẫn hiện hành)');
    expect(renderConversationState(emptyLedger(), LIMITS, null)).toBe('');
    expect(renderConversationState(null, LIMITS, 2)).toBe('[T2] = câu hỏi hiện tại (lượt mới nhất — nếu khác các lượt trước thì lượt này thắng).');
  });
});

describe('Fact Ledger — properties (fast-check)', () => {
  const opArb: fc.Arbitrary<LedgerOp> = fc.oneof(
    fc.record({
      op: fc.constant(LedgerOpType.ADD), key: fc.constantFrom('db', 'auth', 'cache'), statement: fc.string({ minLength: 1, maxLength: 12 }),
      kind: fc.constantFrom(...Object.values(FactKind)), source: fc.constantFrom(...Object.values(FactSource)),
    }) as fc.Arbitrary<LedgerOp>,
    fc.record({
      op: fc.constant(LedgerOpType.SUPERSEDE), targetId: fc.integer({ min: 1, max: 12 }).map((n) => `F${n}`), statement: fc.string({ minLength: 1, maxLength: 12 }),
      source: fc.constantFrom(...Object.values(FactSource)),
    }) as fc.Arbitrary<LedgerOp>,
    fc.record({ op: fc.constant(LedgerOpType.RETRACT), targetId: fc.integer({ min: 1, max: 12 }).map((n) => `F${n}`), source: fc.constantFrom(...Object.values(FactSource)) }) as fc.Arbitrary<LedgerOp>,
    fc.constant({ op: LedgerOpType.NOOP } as LedgerOp),
  );

  it('append-only: no fact ever disappears below the cap, ids are unique, every superseded fact points to a newer one', () => {
    fc.assert(fc.property(fc.array(fc.array(opArb, { maxLength: 4 }), { maxLength: 8 }), (batches) => {
      let ledger = emptyLedger();
      let seen = new Set<string>();
      batches.forEach((ops, i) => {
        const before = ledger;
        ledger = applyLedgerOps(ledger, ops, T(i + 1), 1000).ledger;
        // nothing removed, nothing rewritten except status fields
        for (const f of before.facts) {
          const now = ledger.facts.find((x) => x.id === f.id)!;
          expect(now).toBeDefined();
          expect([now.statement, now.turn, now.key]).toEqual([f.statement, f.turn, f.key]);
          if (f.status !== FactStatus.ACTIVE) expect(now.status).toBe(f.status);
        }
        seen = new Set([...seen, ...ledger.facts.map((f) => f.id)]);
      });
      const ids = ledger.facts.map((f) => f.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const f of ledger.facts.filter((x) => x.status === FactStatus.SUPERSEDED)) {
        const by = ledger.facts.find((x) => x.id === f.supersededBy)!;
        expect(by.turn).toBeGreaterThanOrEqual(f.turn);
      }
    }));
  });

  it('the cap never removes an active fact', () => {
    fc.assert(fc.property(fc.array(opArb, { maxLength: 30 }), fc.integer({ min: 1, max: 5 }), (ops, cap) => {
      const uncapped = applyLedgerOps(emptyLedger(), ops, T(1), 1000).ledger;
      const capped = applyLedgerOps(emptyLedger(), ops, T(1), cap).ledger;
      expect(activeFacts(capped).map((f) => f.id)).toEqual(activeFacts(uncapped).map((f) => f.id));
    }));
  });

  it('parseLedger(JSON) round-trips any ledger it produced', () => {
    fc.assert(fc.property(fc.array(opArb, { maxLength: 20 }), (ops) => {
      const ledger = applyLedgerOps(emptyLedger(), ops, T(2), 1000).ledger;
      expect(parseLedger(JSON.parse(JSON.stringify(ledger)))).toEqual(ledger);
    }));
  });
});

describe('Fact Ledger — parsing, replay, compaction post-check, job helpers', () => {
  it('parseLedger tolerates the store default, nulls and junk', () => {
    expect(parseLedger({ v: 1, facts: [] })).toEqual(emptyLedger());
    expect(parseLedger(null)).toEqual(emptyLedger());
    const ledger = parseLedger({ facts: [{ id: 'F7', key: 'DB Engine', statement: ' Dùng  PG ', kind: 'decision', status: 'active', turn: 2 }, { id: 'x' }, 'junk'] });
    expect(ledger.facts).toEqual([{ id: 'F7', key: 'db_engine', statement: 'Dùng PG', kind: 'decision', source: 'user', turn: 2, seq: 3, status: 'active' }]);
    expect(ledger.nextId).toBe(8);
  });

  it('parseLedgerOps reads {"ops":[…]}, upper-cases op names and reports what it could not read', () => {
    const parsed = parseLedgerOps({ ops: [
      { op: 'add', key: 'database', statement: 'Dùng PG', kind: 'decision', source: 'user', turn: 1 },
      { op: 'SUPERSEDE', targetId: 'f1', statement: 'Dùng Mongo' },
      { op: 'RETRACT' },
      { op: 'DELETE', targetId: 'F1' },
      { op: 'NOOP' },
    ] });
    expect(parsed.ops).toEqual([
      { op: 'ADD', key: 'database', statement: 'Dùng PG', kind: 'decision', source: 'user', turn: 1 },
      { op: 'SUPERSEDE', targetId: 'F1', statement: 'Dùng Mongo', source: 'user' },
      { op: 'NOOP' },
    ]);
    expect(parsed.rejected).toHaveLength(2);
    expect(parseLedgerOps(undefined).rejected).toEqual(['reply is not JSON']);
  });

  it('ledgerAsOf undoes later facts and later changes (exact, because facts are never deleted)', () => {
    let ledger = run(emptyLedger(), 1, add('database', 'Dùng PostgreSQL'));
    ledger = run(ledger, 5, add('database', 'Dùng MongoDB'));
    const atT3 = ledgerAsOf(ledger, 6);                                  // read up to seq 6 = turn 3
    expect(atT3.facts).toEqual([{ id: 'F1', key: 'database', statement: 'Dùng PostgreSQL', kind: 'decision', source: 'user', turn: 1, seq: 1, status: 'active' }]);
    expect(ledgerAsOf(ledger, 10)).toEqual(ledger);
  });

  it('ensureLedgerConsistency appends a 🔄 line when the summary still states a replaced choice', () => {
    let ledger = run(emptyLedger(), 1, add('database', 'Dùng PostgreSQL'));
    ledger = run(ledger, 5, add('database', 'Dùng MongoDB'));
    const bad = '🎯 Mục tiêu: ERD\n✅ Quyết định: Dùng PostgreSQL (T1)\n❓ Câu hỏi mở: —';
    expect(ensureLedgerConsistency(bad, ledger)).toBe(`${bad}\n\n🔄 Đã thay đổi (bổ sung từ ledger)\n- (T1→T5) Dùng PostgreSQL → Dùng MongoDB`);
    const good = '✅ Quyết định: Dùng MongoDB (T5)\n🔄 Đã thay đổi\n- (T1→T5) Dùng PostgreSQL → Dùng MongoDB\n🔗 Artifact refs: —';
    expect(ensureLedgerConsistency(good, ledger)).toBe(good);
  });

  it('pendingLedgerTurns groups the unread messages per turn and skips turns without user text', () => {
    const m = (seq: number, text: string, kind = MessageKind.CHAT): StoredMessage => ({ id: `m${seq}`, seq, role: seq % 2 ? MessageRole.USER : MessageRole.ASSISTANT, kind, text });
    const turns = pendingLedgerTurns([m(1, 'old'), m(2, 'a'), m(3, ''), m(4, 'img answer'), m(5, 'dùng Mongo'), m(6, 'ok')], 2);
    expect(turns).toEqual([{ turn: 3, seq: 5, userText: 'dùng Mongo', assistantText: 'ok' }]);
  });

  it('CONTEXT_LEDGER_TRIGGER=cue: whole-word change cues', () => {
    expect(hasChangeCue('Thôi, quay lại PostgreSQL')).toBe(true);
    expect(hasChangeCue('Actually use MongoDB')).toBe(true);
    expect(hasChangeCue('mutex là gì')).toBe(false);
  });
});
