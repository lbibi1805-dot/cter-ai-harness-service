import type { ArtifactKind, ContextMode, MessageAttachmentKind, MessageKind, MessageRole, ResolvedRefSource, TitleSource } from '../enums/conversation.enums';

/** What the artifact resolver picked for a question (`messages.resolved_refs`, monitoring/debug). */
export interface ResolvedRefs {
  /** Artifact aliases ("A7") the answer was grounded on (the candidates shown, when ambiguous). */
  ids: string[];
  source: ResolvedRefSource;
  /** Rule score per alias (top candidates only). */
  scores?: Record<string, number>;
}

/**
 * A file sent with a user message (`messages.attachments`, migration 012). Display only: clients draw a file chip
 * on the bubble; the context assembler never reads it (the model sees datasets through the dataset module).
 */
export interface MessageAttachment {
  kind: MessageAttachmentKind;
  /** File name as uploaded (`sales.xlsx`). */
  name: string;
  datasetId?: string;
  tables?: number;
  rows?: number;
}

export interface StoredMessage {
  id: string;
  seq: number;
  role: MessageRole;
  kind: MessageKind;
  text: string;
  /** "↩ Trả lời" link of a user message (migration 010); null/absent = not a reply. */
  replyToMessageId?: string | null;
}

/** Full message row (GET /api/conversations/:id). */
export interface MessageDetail extends StoredMessage {
  provider: string | null;
  model: string | null;
  mode: string | null;
  promptVersion: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  /** Prompt tokens served from the provider's prompt cache (note 18). */
  tokensCached: number | null;
  ttftMs: number | null;
  latencyMs: number | null;
  sources: unknown;
  resolvedRefs: ResolvedRefs | null;
  /** Intent router decision of a C4 turn (`c4_generate`, `c4_review`…; migration 008); null for chat. */
  intent: string | null;
  intentConfidence: number | null;
  /** Context the question was answered with (migration 010); `full` for every older row. */
  contextMode: ContextMode;
  /** What the assembler put into the prompt of an assistant answer (debug, no prompt text); null when not recorded. */
  contextManifest: unknown;
  /** Files sent with a user message (migration 012); null for every other row. */
  attachments: MessageAttachment[] | null;
  createdAt: string;
}

/** One artifact: bytes on object storage (`objectKey`), small structured data inline (`dataJson`). */
export interface StoredArtifact {
  id: string;
  /** 1-based number inside the conversation: the `[A3]` alias the model sees. */
  ordinal: number;
  kind: ArtifactKind;
  messageId: string | null;
  /** Seq of the message the artifact belongs to (turn ≈ ceil(seq / 2)). */
  messageSeq: number | null;
  objectKey: string | null;
  mime: string | null;
  caption: string | null;
  ocrText: string | null;
  dataJson: unknown;
  /** Short readable name generated on write: `C4 container · Hệ thống đặt vé · v2` (migration 007). */
  label?: string | null;
  /** C4 level (`container`), `+`-joined for a multi-level spec; null when not a diagram. */
  level?: string | null;
  /** Who produced it: the user (images) or the assistant (C4 output, design notes). */
  owner?: MessageRole | null;
  /** Previous version of the same design (version chain; set by revisions). */
  parentArtifactId?: string | null;
  /** 1 for a first version. */
  version?: number;
}

export interface ArtifactDetail extends StoredArtifact {
  sha256: string | null;
  sizeBytes: number | null;
  createdAt: string;
}

/**
 * What a turn needs to build its context, read in ONE query: the conversation,
 * its messages after the summary, the newest artifacts.
 */
export interface ConversationSnapshot {
  id: string;
  title: string | null;
  summary: string | null;
  summaryUptoSeq: number;
  state: Record<string, unknown>;
  deletedAt: string | null;
  lastSeq: number;
  /** Messages with seq > summaryUptoSeq, oldest first. */
  messages: StoredMessage[];
  /** Newest artifacts (registry), ordered by ordinal. */
  artifacts: StoredArtifact[];
  artifactCount: number;
  /** Fact Ledger as stored (`conversations.ledger`, opaque JSON here: the context module owns and validates its shape). */
  ledger: unknown;
  /** Last message seq the ledger has read (`conversations.ledger_upto_seq`). */
  ledgerUptoSeq: number;
  /** Code workspace as stored (`conversations.workspace`, opaque JSON: the context module owns its shape). */
  workspace: unknown;
  /** `conversations.workspace_rev`: bumped by every turn that changes the workspace. */
  workspaceRev: number;
}

export interface ConversationListItem {
  id: string;
  /** `COALESCE(display_title, title)`: the user's name when renamed, else the first question. */
  title: string | null;
  titleSource: TitleSource;
  updatedAt: string;
  deletedAt: string | null;
  purgeAfter: string | null;
  /** Keys of `conversations.state` holding a pending workflow (`pendingC4` = waiting for the user's answers). */
  pending: string[];
}

export interface ConversationDetail extends ConversationListItem {
  createdAt: string;
  summary: string | null;
  summaryUptoSeq: number;
  /** Pending workflows (`pendingC4`), as stored. */
  state: Record<string, unknown>;
  /** Newest messages, oldest first. */
  messages: MessageDetail[];
  artifacts: ArtifactDetail[];
  /** Older messages exist before `oldestSeq` (GET /api/conversations/:id/messages?beforeSeq=). */
  hasMoreMessages: boolean;
  /** Seq of the first returned message; null when there is none. */
  oldestSeq: number | null;
}

/**
 * Keyset position in the conversation list (`ORDER BY updated_at DESC, id DESC`).
 * `updatedAt` is the database text of the timestamp (microseconds), never a JS Date.
 */
export interface ConversationCursor {
  updatedAt: string;
  id: string;
}

export interface ConversationListQuery {
  limit: number;
  deleted: boolean;
  /** Only conversations whose state holds that key (e.g. `pendingC4`). */
  pending?: string;
  /** Rows strictly after this position. */
  after?: ConversationCursor;
}

export interface ConversationListPage {
  conversations: ConversationListItem[];
  /** Position of the last row when more rows follow; null on the last page. */
  next: ConversationCursor | null;
}

/** One page of older messages (GET /api/conversations/:id/messages). */
export interface MessagePage {
  messages: MessageDetail[];
  /** Artifacts attached to the returned messages only. */
  artifacts: ArtifactDetail[];
  hasMoreMessages: boolean;
  oldestSeq: number | null;
}

export interface RenamedConversation {
  id: string;
  title: string | null;
  titleSource: TitleSource;
}

export interface NewMessage {
  id: string;
  role: MessageRole;
  kind: MessageKind;
  text: string;
  provider?: string;
  model?: string;
  mode?: string;
  promptVersion?: string;
  tokensIn?: number;
  tokensOut?: number;
  tokensCached?: number;
  ttftMs?: number;
  latencyMs?: number;
  sources?: unknown;
  resolvedRefs?: ResolvedRefs;
  intent?: string;
  intentConfidence?: number;
  /** User message only: the message the user replied to (must belong to the same conversation). */
  replyToMessageId?: string;
  /** Absent = `full`. */
  contextMode?: ContextMode;
  /** Assistant message only: context manifest of the answer (07 §6). */
  contextManifest?: unknown;
  /** User message only: files sent with it (display only, migration 012). */
  attachments?: MessageAttachment[];
}

export interface NewArtifact {
  id: string;
  messageId: string;
  kind: ArtifactKind;
  objectKey?: string;
  mime?: string;
  sha256?: string;
  sizeBytes?: number;
  caption?: string;
  ocrText?: string;
  dataJson?: unknown;
  label?: string;
  level?: string;
  owner?: MessageRole;
  parentArtifactId?: string;
  version?: number;
}

/** Everything one turn writes — committed in ONE transaction. */
export interface TurnWrite {
  conversationId: string;
  /** Used only when the conversation is created by this turn. */
  title: string;
  messages: NewMessage[];
  artifacts: NewArtifact[];
  /** Replaces these keys of `conversations.state` (null removes the key). */
  state?: Record<string, unknown | null>;
  /**
   * New code workspace, written in the SAME transaction (context v2 — 07 I3) only when `workspace_rev` still equals
   * `expectedRev` (a concurrent turn wins; this one's files stay as artifacts).
   */
  workspace?: { value: unknown; rev: number; expectedRev: number };
}

/** Background update of an artifact (aux model output); absent fields keep their value. */
export interface ArtifactEnrichment {
  id: string;
  caption?: string;
  ocrText?: string;
  dataJson?: unknown;
  label?: string;
}

/** Artifacts loaded outside the newest-N window (design kinds: few and small). */
export interface PinnedArtifactsOptions {
  kinds: readonly string[];
  /** Safety cap on pinned rows. */
  max: number;
}

export interface PendingWorkflow {
  conversationId: string;
  value: Record<string, unknown>;
}
