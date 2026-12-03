import type { PromptImage } from '../../../ai';
import type { ArtifactKind, ContextMode, ConversationSnapshot, MessageKind, MessageRole, NewArtifact, NewMessage, StoredMessage } from '../../../conversation-store';
import type { CodeWorkspace } from '../../domain/interfaces/codeWorkspace.interface';
import type { ContextManifest } from '../../domain/interfaces/contextManifest.interface';
import type { LedgerOp } from '../../domain/interfaces/factLedger.interface';

/** An artifact produced by a turn: bytes go to object storage, small structured data inline. */
export interface RecordedArtifact {
  /** Preset id (a `code_file` the workspace already points at); generated when absent. */
  id?: string;
  kind: ArtifactKind;
  /** The message it belongs to: the user's (images sent) or the assistant's (C4 output). */
  owner: MessageRole;
  bytes?: Buffer;
  mime?: string;
  /** Set for user images: captioned/OCR'd in the background when no note exists yet. */
  image?: PromptImage;
  caption?: string;
  ocrText?: string;
  dataJson?: unknown;
  /** Readable name; generated from kind/system/level/version/turn when absent. */
  label?: string;
  /** C4 level of a PNG/PUML (a spec's levels come from its data_json). */
  level?: string;
  /** Design name for the label and the version chain (defaults to `dataJson.systemName`). */
  systemName?: string;
  /** Version chain: set by revisions; inferred (same kind + same system) when absent. */
  parentArtifactId?: string;
  version?: number;
  /** design_note only: the turn text the aux model refines into data_json in the background. */
  designSource?: { question: string; answer: string };
}

export interface TurnRecordInput {
  conversationId: string;
  /** What `begin`/`open` read (null for a new conversation): base for the compaction check. */
  snapshot: ConversationSnapshot | null;
  kind: MessageKind;
  userText: string;
  assistantText: string;
  assistantMeta?: Partial<Pick<NewMessage, 'provider' | 'model' | 'mode' | 'promptVersion' | 'latencyMs' | 'ttftMs' | 'tokensIn' | 'tokensOut' | 'tokensCached' | 'sources' | 'resolvedRefs'>>;
  artifacts: RecordedArtifact[];
  /** Conversation state changes in the same transaction (e.g. clear `pendingC4`). */
  state?: Record<string, unknown | null>;
  /** Intent router decision (C4 turns): stored on both messages (`messages.intent`, migration 008). */
  intent?: { intent: string; confidence: number };
  /** Context mode of the question (stored on both messages); absent = `full`. */
  contextMode?: ContextMode;
  /** "↩ Trả lời" link stored on the user message (validated to belong to the conversation). */
  replyToMessageId?: string;
  /** Files sent with the question, stored on the user message for display only (migration 012). */
  userAttachments?: NewMessage['attachments'];
  /** Context manifest stored on the assistant message (CONTEXT_MANIFEST_ENABLED). */
  contextManifest?: ContextManifest;
  /** Code workspace written in the same transaction (07 I3); also the base of the compaction's `⟦file⟧` refs (I1). */
  workspace?: { value: CodeWorkspace; rev: number; expectedRev: number; changed: boolean };
  /** Deterministic ledger ops of this turn (package.json stack facts), applied with the aux ops. */
  ledgerOps?: LedgerOp[];
  /** Hint level the coding turn was answered with (returned to the client, 05 §1). */
  hintLevel?: number;
}

/** Mode `reply` resolved by `begin`: the chain used for the history and what the manifest reports about it. */
export interface ResolvedReply {
  /** The target exists in this conversation: the link is stored even when the chain is not used. */
  targetId: string;
  /** Null = answered as `full` (CONTEXT_REPLY_ENABLED=false, or the request asked for `full`). */
  chain: StoredMessage[] | null;
  depth: number;
}

/** An artifact row ready for the turn's transaction, with the recorded artifact it came from (background jobs read it). */
export interface StoredRow {
  row: NewArtifact;
  source: RecordedArtifact;
}
