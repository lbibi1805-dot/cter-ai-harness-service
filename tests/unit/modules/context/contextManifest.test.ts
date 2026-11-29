import { describe, it, expect } from 'vitest';
import { createHash } from 'crypto';
import {
  ContextLayer,
  ContextMode,
  DEFAULT_CONTEXT_SETTINGS,
  assembleContext,
  buildContextManifest,
  manifestLogLine,
  promptFingerprint,
} from '../../../../src/modules/context';
import { PromptCacheLayout } from '../../../../src/modules/ai/domain/enums/promptLayout.enums';
import { MessageKind, MessageRole, type ConversationSnapshot } from '../../../../src/modules/conversation-store';

const hash = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 12);
const LEDGER = { v: 1, nextId: 2, facts: [{ id: 'F1', key: 'database', statement: 'Dùng MongoDB', kind: 'decision', source: 'user', turn: 1, seq: 1, status: 'active' }], archived: [] };

function snapshot(ledgerUptoSeq: number): ConversationSnapshot {
  return {
    id: 'c', title: 't', summary: null, summaryUptoSeq: 0, state: {}, deletedAt: null, lastSeq: 2, artifacts: [], artifactCount: 0,
    messages: [
      { id: 'u1', seq: 1, role: MessageRole.USER, kind: MessageKind.CHAT, text: 'dùng MongoDB' },
      { id: 'a1', seq: 2, role: MessageRole.ASSISTANT, kind: MessageKind.CHAT, text: 'ok' },
    ],
    ledger: LEDGER, ledgerUptoSeq, workspace: null, workspaceRev: 0,
  };
}

function manifestOf(snap: ConversationSnapshot) {
  const assembled = assembleContext({ snapshot: snap, question: 'vẽ ERD', currentImageCount: 0, currentImageNotes: [], settings: DEFAULT_CONTEXT_SETTINGS });
  const content = { textContent: 'vẽ ERD', imageBuffers: [], history: assembled.history, jitContext: assembled.state };
  return buildContextManifest({
    mode: assembled.mode, layout: PromptCacheLayout.V2, turn: assembled.turn, prefixHash: 'prefix', content, assembled, ledger: assembled.ledger,
    ledgerUptoSeq: snap.ledgerUptoSeq, lastSeq: snap.lastSeq, summaryUptoSeq: 0, artifactCount: 0,
  }, hash);
}

describe('context manifest (07 §6, P2.5)', () => {
  it('same input ⇒ same manifest and promptHash; any prompt text change ⇒ another hash', () => {
    const a = manifestOf(snapshot(2));
    expect(manifestOf(snapshot(2))).toEqual(a);
    const other = promptFingerprint({ textContent: 'vẽ ERD!', history: [] });
    expect(hash(other)).not.toBe(a.promptHash);
  });

  it('names the layers with token estimates and the ledger ids; flags a ledger that has not read every message', () => {
    const m = manifestOf(snapshot(0));
    expect(m).toMatchObject({ v: 1, mode: ContextMode.FULL, turn: 2, prefixHash: 'prefix', historyTurns: 2, ledger: { uptoSeq: 0, activeIds: ['F1'], changedIds: [] }, staleState: true });
    expect(m.layers.map((l) => l.name)).toEqual([ContextLayer.HISTORY, ContextLayer.STATE, ContextLayer.QUESTION]);
    expect(m.layers.find((l) => l.name === ContextLayer.STATE)!.ids).toEqual(['F1']);
    expect(manifestOf(snapshot(2)).staleState).toBe(false);
    expect(manifestLogLine(m, '12345678-aaaa')).toMatch(/^\[context\] full T2 hist=2 ledger=1\/0 upto=0 stale tokens≈0\.\dk prompt=[0-9a-f]{12} \(conv 12345678\)$/);
  });
});
