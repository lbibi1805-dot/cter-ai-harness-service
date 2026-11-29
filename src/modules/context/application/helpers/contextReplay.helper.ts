import type { MessageDetail, StoredMessage } from '../../../conversation-store';

/** A full message row reduced to what the assembler reads (the shape `load` returns). */
export function storedMessageOf(m: MessageDetail): StoredMessage {
  return { id: m.id, seq: m.seq, role: m.role, kind: m.kind, text: m.text, ...(m.replyToMessageId ? { replyToMessageId: m.replyToMessageId } : {}) };
}
