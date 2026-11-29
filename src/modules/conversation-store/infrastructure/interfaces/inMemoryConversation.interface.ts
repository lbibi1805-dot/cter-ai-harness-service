import type { ArtifactDetail, MessageDetail } from '../../domain/interfaces/conversation.interface';

/** One conversation held by `InMemoryConversationStore` (tests, dev without DATABASE_URL). */
export interface MemoryConversation {
  id: string;
  title: string | null;
  /** User-given name (migration 009); null = show `title`. */
  displayTitle: string | null;
  summary: string | null;
  summaryUptoSeq: number;
  state: Record<string, unknown>;
  ledger: unknown;
  ledgerUptoSeq: number;
  workspace: unknown;
  workspaceRev: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  purgeAfter: Date | null;
  messages: MessageDetail[];
  artifacts: ArtifactDetail[];
}
