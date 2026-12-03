-- 012: files sent with a user message, for display only (cloak shows a file chip on the bubble, also when a
-- conversation is reopened from history). Applied automatically at startup by SchemaGuard
-- (conversationSchema.constants.ts). Idempotent, additive only: nullable, so the previous release keeps working
-- (rollback = old code). Never read by the context assembler: the model does not see it.
-- Shape: [{"kind":"dataset","name":"sales.xlsx","datasetId":"ds_…","tables":2,"rows":81}]
BEGIN;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachments JSONB;
COMMIT;
