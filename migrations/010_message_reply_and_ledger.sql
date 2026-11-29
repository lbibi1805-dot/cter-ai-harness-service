-- 010: context engineering v2 (planning-22112026-context-engineering-v2/03 §4.2, 04 §2, 07 §6).
-- Applied automatically at startup by SchemaGuard (conversationSchema.constants.ts). Idempotent, additive only:
-- every new column is nullable or has a default, so the previous release keeps working against it (rollback = old code).
-- reply_to_message_id / context_mode: the "↩ Trả lời" link of a user message and the context mode it was answered with (full | reply).
-- context_manifest: what the context assembler put into the prompt of an answer (layers, token estimates, fact ids, hashes) — debug only, no prompt text.
-- ledger / ledger_upto_seq: Fact Ledger of the conversation (append-only facts with turn + status) and the last message seq it has read.
BEGIN;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_message_id UUID REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS context_mode TEXT NOT NULL DEFAULT 'full';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS context_manifest JSONB;
CREATE INDEX IF NOT EXISTS messages_reply_to_idx ON messages (reply_to_message_id) WHERE reply_to_message_id IS NOT NULL;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS ledger JSONB NOT NULL DEFAULT '{"v":1,"facts":[]}'::jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS ledger_upto_seq INT NOT NULL DEFAULT 0;
COMMIT;
