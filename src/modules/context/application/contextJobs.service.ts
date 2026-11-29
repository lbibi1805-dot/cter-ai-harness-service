import { errorMessage } from '../../../shared/errors';
import { logger } from '../../../shared/logging/logger';
import { attempt } from '../../../shared/resilience/attempt';
import { extractJsonObject } from '../../c4/application/helpers/c4Answer.helper';
import type { ConversationTurn, PromptImage } from '../../ai';
import type { ConversationStore, StoredArtifact, StoredMessage } from '../../conversation-store';
import { ArtifactKind, MessageKind } from '../../conversation-store';
import { artifactLabel, turnOf } from '../domain/artifactMetadata';
import { turnLabel } from '../domain/constants/context.constants';
import { LEDGER_MESSAGE_MAX_CHARS, LEDGER_PENDING_MAX_TURNS } from '../domain/constants/factLedger.constants';
import { ensureArtifactRefs, planCompaction, registryLine } from '../domain/contextAssembler';
import { parseDesignNote } from '../domain/designNote';
import { LedgerTrigger } from '../domain/enums/context.enums';
import {
  activeFactLine,
  activeFacts,
  applyLedgerOps,
  ensureLedgerConsistency,
  hasChangeCue,
  ledgerForSummary,
  parseLedger,
  parseLedgerOps,
  pendingLedgerTurns,
} from '../domain/factLedger';
import type { AuxModel } from '../domain/interfaces/auxModel.port';
import type { ContextSettings, DesignNoteData, ImageNote } from '../domain/interfaces/context.interface';
import type { ConversationLedger } from '../domain/interfaces/factLedger.interface';
import type { CodeWorkspace } from '../domain/interfaces/codeWorkspace.interface';
import { withCodeRefs } from '../domain/codeIntake';
import {
  DESIGN_NOTE_ANSWER_MAX_CHARS,
  DESIGN_NOTE_QUESTION_MAX_CHARS,
  DESIGN_NOTE_SYSTEM,
  IMAGE_NOTE_SYSTEM,
  LEDGER_SYSTEM,
  REWRITE_HISTORY_TURNS,
  REWRITE_SYSTEM,
  SUMMARY_MESSAGE_MAX_CHARS,
  SUMMARY_SYSTEM,
} from './constants/contextPrompts.constants';
import type { AuxTimeouts, DesignNoteJob, LedgerJobInput } from './interfaces/contextJobs.interface';

/**
 * Side jobs done with the aux model: image captions/OCR, follow-up query
 * rewriting and rolling auto-compaction. Every job is best effort: a failure
 * only means less context next time, never a failed answer.
 */
export class ContextJobs {
  private readonly compacting = new Set<string>();
  private readonly ledgering = new Set<string>();

  constructor(
    private readonly aux: AuxModel | null,
    private readonly store: ConversationStore,
    private readonly settings: ContextSettings,
    private readonly timeouts: AuxTimeouts,
  ) {}

  get enabled(): boolean {
    return this.aux !== null;
  }

  /** Caption + OCR per image (in parallel). A failed image gets an empty note. */
  async describeImages(images: PromptImage[], timeoutMs: number = this.timeouts.imageNoteMs): Promise<ImageNote[]> {
    const aux = this.aux;
    if (!aux || images.length === 0) return images.map(() => ({ caption: '', ocrText: '' }));
    return Promise.all(images.map(async (image, i) => {
      const reply = await attempt(() => aux.complete({ system: IMAGE_NOTE_SYSTEM, text: 'Describe this image.', images: [image], label: `aux-image-${i + 1}`, timeoutMs }));
      if (!reply.ok) {
        logger.warn(`[context] image note failed (${aux.name}): ${errorMessage(reply.error)}`);
        return { caption: '', ocrText: '' };
      }
      return parseImageNote(reply.value);
    }));
  }

  /** Writes captions/OCR of stored images (one query). */
  async enrichArtifacts(artifacts: { id: string; image: PromptImage }[]): Promise<void> {
    if (!this.aux || artifacts.length === 0) return;
    const notes = await this.describeImages(artifacts.map((a) => a.image));
    const updates = artifacts.map((a, i) => ({ id: a.id, caption: notes[i].caption, ocrText: notes[i].ocrText })).filter((u) => u.caption || u.ocrText);
    if (updates.length > 0) await this.store.enrichArtifacts(updates);
  }

  /** Structured design of a chat answer (systemName, elements, decisions); null when the aux model is off or fails. */
  async extractDesignNote(question: string, answer: string): Promise<DesignNoteData | null> {
    const aux = this.aux;
    if (!aux) return null;
    const text = `QUESTION:
${question.slice(0, DESIGN_NOTE_QUESTION_MAX_CHARS)}

ANSWER:
${answer.slice(0, DESIGN_NOTE_ANSWER_MAX_CHARS)}`;
    const reply = await attempt(() => aux.complete({ system: DESIGN_NOTE_SYSTEM, text, label: 'aux-design-note', timeoutMs: this.timeouts.designNoteMs ?? this.timeouts.compactMs }));
    if (!reply.ok) {
      logger.warn(`[context] design note extraction failed (${aux.name}): ${errorMessage(reply.error)}`);
      return null;
    }
    return parseDesignNote(extractJsonObject(reply.value));
  }

  /** Replaces the heuristic data_json of new design notes with the aux extraction (one query, DB still awake). */
  async enrichDesignNotes(jobs: DesignNoteJob[]): Promise<void> {
    if (!this.aux || jobs.length === 0) return;
    const notes = await Promise.all(jobs.map((j) => this.extractDesignNote(j.question, j.answer)));
    const updates = jobs.flatMap((j, i) => {
      const note = notes[i];
      if (!note) return [];
      const label = artifactLabel({ kind: ArtifactKind.DESIGN_NOTE, systemName: note.systemName || undefined, version: j.version, turn: j.turn });
      return [{ id: j.id, dataJson: note, label }];
    });
    if (updates.length > 0) await this.store.enrichArtifacts(updates);
  }

  /** Standalone query for a pronoun-only follow-up; null when the aux model is off or fails. */
  async rewriteQuery(question: string, history: ConversationTurn[]): Promise<string | null> {
    const aux = this.aux;
    if (!aux) return null;
    const transcript = history.slice(-REWRITE_HISTORY_TURNS * 2).map((t) => `${t.role}: ${t.text.slice(0, 1500)}`).join('\n');
    const reply = await attempt(() => aux.complete({ system: REWRITE_SYSTEM, text: `${transcript}\n\nFollow-up: ${question}`, label: 'aux-rewrite', timeoutMs: this.timeouts.rewriteMs }));
    if (!reply.ok) {
      logger.warn(`[context] query rewrite failed: ${errorMessage(reply.error)}`);
      return null;
    }
    const query = reply.value.trim().replace(/^["']|["']$/g, '');
    return query || null;
  }

  /**
   * Fact Ledger job (04 §5): reads the turns after `ledger_upto_seq`, asks the aux model for operations, applies
   * them in the domain and saves with an optimistic check. Returns the new ledger (for the compaction that follows),
   * or null when nothing was written (aux off/failed, no pending turn, `cue` trigger without a cue, a job already running).
   */
  async updateLedger(input: LedgerJobInput): Promise<ConversationLedger | null> {
    const aux = this.aux;
    const { conversationId } = input;
    if (!aux || !this.settings.ledger.enabled || this.ledgering.has(conversationId)) return null;
    const pending = pendingLedgerTurns(input.messages, input.ledgerUptoSeq);
    if (pending.length === 0) return null;
    const extra = input.extraOps ?? [];
    if (this.settings.ledger.trigger === LedgerTrigger.CUE && extra.length === 0 && !pending.some((t) => hasChangeCue(t.userText))) return null;

    this.ledgering.add(conversationId);
    try {
      const current = parseLedger(input.ledger);
      const turns = pending.slice(-LEDGER_PENDING_MAX_TURNS);
      const transcript = turns.map((t) => [
        `[T${t.turn}] user: ${t.userText.slice(0, LEDGER_MESSAGE_MAX_CHARS)}`,
        ...(t.assistantText ? [`[T${t.turn}] assistant: ${t.assistantText.slice(0, LEDGER_MESSAGE_MAX_CHARS)}`] : []),
      ].join('\n')).join('\n\n');
      const active = activeFacts(current).map(activeFactLine).join('\n');
      const text = `CURRENT LEDGER (active facts):\n${active || '(empty)'}\n\nNEW TURNS:\n${transcript}`;
      const reply = await attempt(() => aux.complete({
        system: LEDGER_SYSTEM, text, label: `aux-ledger-${conversationId.slice(0, 8)}`, timeoutMs: this.timeouts.ledgerMs ?? this.timeouts.compactMs,
      }));
      if (!reply.ok) {
        logger.warn(`[context] ledger extraction failed for ${conversationId}: ${errorMessage(reply.error)} — retry next turn`);
        return null;
      }
      const parsed = parseLedgerOps(extractJsonObject(reply.value));
      // Deterministic ops first (package.json stack facts, 07 §5.3), then what the aux model proposed.
      const applied = applyLedgerOps(current, [...extra, ...parsed.ops], turns, this.settings.ledger.maxFacts);
      const rejected = [...parsed.rejected, ...applied.rejected];
      if (rejected.length > 0) logger.warn(`[context] ledger ops rejected for ${conversationId}: ${rejected.join('; ')}`);
      const uptoSeq = Math.max(...input.messages.map((m) => m.seq));
      const saved = await this.store.saveLedger(conversationId, applied.ledger, uptoSeq, input.ledgerUptoSeq);
      logger.info(`[context] ledger ops +${applied.added} ~${applied.superseded} -${applied.retracted} up to seq ${uptoSeq} (conv ${conversationId.slice(0, 8)})${saved ? '' : ' — skipped: newer ledger exists'}`);
      return saved ? applied.ledger : null;
    } finally {
      this.ledgering.delete(conversationId);
    }
  }

  /**
   * Rolling summary when the unsummarized part is too long. Runs after the
   * answer (no added latency); the original messages stay in the database.
   * With a ledger (04 §6) the model gets it as the authoritative state, and the summary is post-checked so a
   * change of mind is never folded away.
   */
  async compactIfNeeded(
    conversationId: string, summary: string | null, summaryUptoSeq: number, messages: StoredMessage[], artifacts: StoredArtifact[],
    ledger: ConversationLedger | null = null, workspace: CodeWorkspace | null = null,
  ): Promise<boolean> {
    const aux = this.aux;
    if (!aux || this.compacting.has(conversationId)) return false;
    const plan = planCompaction(summaryUptoSeq, messages, artifacts, this.settings);
    if (!plan) return false;

    this.compacting.add(conversationId);
    try {
      // 07 I1: workspace files appear as ⟦file path vN⟧ — the summary never re-tells code that code_file keeps verbatim.
      const textOf = (m: StoredMessage) => (workspace ? withCodeRefs(m.text, workspace) : m.text).slice(0, SUMMARY_MESSAGE_MAX_CHARS);
      const transcript = plan.toSummarize.map((m) => `${turnLabel(turnOf(m.seq)!)} ${m.role}${m.kind === MessageKind.CHAT ? '' : ` (${m.kind})`}: ${textOf(m)}`).join('\n\n');
      const registry = artifacts.map(registryLine).join('\n');
      const text = [
        summary ? `PREVIOUS SUMMARY:\n${summary}` : 'PREVIOUS SUMMARY: (none)',
        ...(ledger ? [`LEDGER (authoritative):\n${ledgerForSummary(ledger)}`] : []),
        `ARTIFACTS (ids to keep):\n${registry || '(none)'}`,
        `MESSAGES TO FOLD IN:\n${transcript}`,
      ].join('\n\n');
      const reply = await attempt(() => aux.complete({ system: SUMMARY_SYSTEM, text, label: `aux-compact-${conversationId.slice(0, 8)}`, timeoutMs: this.timeouts.compactMs }));
      if (!reply.ok || !reply.value.trim()) {
        logger.warn(`[context] compaction failed for ${conversationId}: ${reply.ok ? 'empty summary' : errorMessage(reply.error)} — retry next turn`);
        return false;
      }
      const withRefs = ensureArtifactRefs(reply.value, plan.requiredRefs);
      const next = ledger ? ensureLedgerConsistency(withRefs, ledger) : withRefs;
      const saved = await this.store.saveSummary(conversationId, next, plan.uptoSeq, summaryUptoSeq);
      logger.info(`[context] compacted ${conversationId} up to seq ${plan.uptoSeq} (${plan.toSummarize.length} messages, refs ${plan.requiredRefs.length})${saved ? '' : ' — skipped: newer summary exists'}`);
      return saved;
    } finally {
      this.compacting.delete(conversationId);
    }
  }
}

export function parseImageNote(raw: string): ImageNote {
  const json = extractJsonObject(raw) as { caption?: unknown; ocr_text?: unknown } | undefined;
  if (!json) return { caption: raw.trim().slice(0, 300), ocrText: '' };
  return {
    caption: typeof json.caption === 'string' ? json.caption.trim().slice(0, 500) : '',
    ocrText: typeof json.ocr_text === 'string' ? json.ocr_text.trim().slice(0, 1500) : '',
  };
}

