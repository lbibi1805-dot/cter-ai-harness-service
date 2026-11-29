import { NotFoundError } from '../../../shared/errors';
import {
  ArtifactKind,
  MessageRole,
  type ConversationSnapshot,
  type ConversationStore,
  type MessageDetail,
  type StoredArtifact,
} from '../../conversation-store';
import { assembleContext } from '../domain/contextAssembler';
import { promptFingerprint } from '../domain/contextManifest';
import { ledgerAsOf, parseLedger } from '../domain/factLedger';
import type { ContextSettings } from '../domain/interfaces/context.interface';
import type { ContextManifest } from '../domain/interfaces/contextManifest.interface';
import { REPLAY_MAX_MESSAGES, REPLAY_NOTE } from './constants/contextReplay.constants';
import { storedMessageOf } from './helpers/contextReplay.helper';
import { hashText, layoutTurnContent } from './helpers/turnPrompt.helper';
import type { CodeTurnService } from './codeTurn.service';
import { STALE_STATE_LINE } from '../domain/constants/codeWorkspace.constants';
import type { ContextReplayReport } from './interfaces/contextReplay.interface';

/**
 * Offline replay of one answer's context (P2.5 — 07 §6): rebuilds the snapshot the answer saw (messages before
 * it, artifacts that existed, the ledger as of the `ledger_upto_seq` it had read — facts are append-only so this
 * is exact), runs the same assembler + layout as `ConversationTurnService.begin`, and compares the prompt hash
 * with the manifest. Read-only: two reads, never a write. Meant for the Neon dev branch (`scripts/replay-context.ts`).
 */
export class ContextReplayService {
  constructor(
    private readonly store: ConversationStore,
    private readonly settings: ContextSettings,
    private readonly promptVersion: string,
    private readonly code: CodeTurnService | null = null,
  ) {}

  async replay(conversationId: string, messageId: string): Promise<ContextReplayReport> {
    const [snapshot, detail] = await Promise.all([
      this.store.load(conversationId, 1, 0),
      this.store.findActive(conversationId, REPLAY_MAX_MESSAGES),
    ]);
    if (!snapshot || !detail) throw new NotFoundError('Conversation not found');
    const answer = detail.messages.find((m) => m.id === messageId && m.role === MessageRole.ASSISTANT);
    if (!answer) throw new NotFoundError('Assistant message not found in this conversation');
    const manifest = answer.contextManifest as ContextManifest | null;
    if (!manifest?.promptHash) throw new NotFoundError(`Nothing to replay: ${REPLAY_NOTE.noManifest}`);
    const question = detail.messages.find((m) => m.seq === answer.seq - 1 && m.role === MessageRole.USER);
    if (!question) throw new NotFoundError('The question of this answer is missing');

    const notes: string[] = [REPLAY_NOTE.rulesOnly];
    if (snapshot.summaryUptoSeq !== manifest.summaryUptoSeq) notes.push(REPLAY_NOTE.summaryChanged(manifest.summaryUptoSeq, snapshot.summaryUptoSeq));
    if (manifest.prefixHash !== this.promptVersion) notes.push(REPLAY_NOTE.prefixChanged(manifest.prefixHash, this.promptVersion));
    if (manifest.layout !== this.settings.promptLayout) notes.push(REPLAY_NOTE.layoutChanged(manifest.layout, this.settings.promptLayout));
    const settings = { ...this.settings, promptLayout: manifest.layout };

    const then = this.snapshotAt(snapshot, detail.messages, detail.artifacts, question.seq - 1, manifest);
    const chainIds = new Set(manifest.reply?.messageIds ?? []);
    const replyChain = manifest.reply ? detail.messages.filter((m) => chainIds.has(m.id)).map(storedMessageOf) : undefined;
    const currentImageCount = detail.artifacts.filter((a) => a.messageId === question.id && a.kind === ArtifactKind.USER_IMAGE).length;
    // A coding turn (07): the same ⑤'' builder as the live turn. Files are append-only, the plan/journal are not.
    const workspaceThen = manifest.workspace && this.code
      ? this.code.prepare({
        snapshot: { ...then, artifacts: [...then.artifacts, ...detail.artifacts.filter((a) => a.kind === ArtifactKind.CODE_FILE && !then.artifacts.some((x) => x.id === a.id))] },
        question: question.text, turn: manifest.turn, ledger: then.ledger as ReturnType<typeof ledgerAsOf>,
        ...(manifest.stillRunning ? { staleLine: STALE_STATE_LINE(Math.ceil(manifest.ledger.uptoSeq / 2), manifest.turn) } : {}),
        ...(manifest.reply ? { replyText: detail.messages.find((m) => m.id === manifest.reply!.targetId)?.text ?? '' } : {}),
      })
      : null;
    if (manifest.workspace && manifest.workspace.rev !== snapshot.workspaceRev) notes.push(REPLAY_NOTE.workspaceChanged(manifest.workspace.rev, snapshot.workspaceRev));
    const assembled = assembleContext({
      snapshot: then, question: question.text, currentImageCount, currentImageNotes: [], settings, ...(replyChain ? { replyChain } : {}),
      ...(workspaceThen?.block ? { workspace: workspaceThen.block } : {}),
    });
    const content = layoutTurnContent(assembled, { textContent: question.text, imageBuffers: [], history: assembled.history }, settings.promptLayout);
    const actualHash = hashText(promptFingerprint(content));
    return {
      conversationId,
      messageId,
      turn: manifest.turn,
      mode: manifest.mode,
      expectedHash: manifest.promptHash,
      actualHash,
      match: actualHash === manifest.promptHash,
      notes,
      prompt: {
        history: (content.history ?? []).map((t) => ({ role: t.role, text: t.text })),
        ...(content.memory ? { memory: content.memory } : {}),
        ...(content.jitContext ? { tail: content.jitContext } : {}),
        question: content.textContent,
      },
    };
  }

  /** The snapshot `load` would have returned just before the question (same windows as the store). */
  private snapshotAt(now: ConversationSnapshot, messages: MessageDetail[], artifacts: StoredArtifact[], lastSeq: number, manifest: ContextManifest): ConversationSnapshot {
    const existed = artifacts.filter((a) => a.ordinal <= manifest.artifactCount);
    const newest = new Set(existed.slice(-this.settings.maxLoadArtifacts).map((a) => a.id));
    const pinned = new Set<string>(this.settings.pinnedKinds);
    for (const a of existed.filter((x) => pinned.has(x.kind)).slice(-this.settings.maxPinnedArtifacts)) newest.add(a.id);
    const ledger = ledgerAsOf(parseLedger(now.ledger), manifest.ledger.uptoSeq);
    return {
      ...now,
      lastSeq,
      messages: messages.filter((m) => m.seq > manifest.summaryUptoSeq && m.seq <= lastSeq).slice(-this.settings.maxLoadMessages).map(storedMessageOf),
      artifacts: existed.filter((a) => newest.has(a.id)),
      artifactCount: manifest.artifactCount,
      summaryUptoSeq: manifest.summaryUptoSeq,
      ledger,
      ledgerUptoSeq: manifest.ledger.uptoSeq,
    };
  }
}
