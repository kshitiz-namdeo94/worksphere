-- WorkSphere 002_step2 — Step 2 (Assessments 02/03/04). Idempotent.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- 1. Refresh-token families, for reuse detection: all tokens issued from
--    one login/refresh chain share a family_id. Reusing an already-rotated
--    token revokes the whole family (see backend/src/services/auth.ts).
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS family_id UUID;
CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family_id);
-- Backfill: tokens created before Step 2 each become their own family, so
-- a reuse can only ever revoke that one token, never another user's.
UPDATE refresh_tokens SET family_id = id WHERE family_id IS NULL;

-- 2. Indexes for the Step 2 search / filter / sort queries.
CREATE INDEX IF NOT EXISTS idx_tasks_project_due ON tasks(project_id, due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_title_trgm ON tasks USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_projects_org_name ON projects(organization_id, name);
CREATE INDEX IF NOT EXISTS idx_attachments_task ON attachments(task_id);
