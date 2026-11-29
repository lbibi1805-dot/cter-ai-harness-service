-- 011: code workspace (planning-22112026-context-engineering-v2/07 §2, Q6: separate from 010).
-- Applied automatically at startup by SchemaGuard (conversationSchema.constants.ts). Idempotent, additive only.
-- workspace: pinned coding state of a conversation (files index → current code_file artifact per path, task plan,
--   debug journal); never compacted. workspace_rev: bumped by every turn that changes it (optimistic check).
-- File contents are artifacts of kind 'code_file' (one row per version, append-only): no new table.
BEGIN;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS workspace JSONB NOT NULL DEFAULT '{"v":1}'::jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS workspace_rev INT NOT NULL DEFAULT 0;
COMMIT;
