# WorkSphere Database — Steps 1–2

Schema: `db/migrations/001_init.sql` (PostgreSQL 16), plus
`db/migrations/002_step2.sql` (Step 2). Seed: `db/seed.sql`
(synthetic data only — fictional people/orgs, no real personal data).

## Entities

- `organizations(id, name, slug UNIQUE, created_at, updated_at)`
- `users(id, email UNIQUE, password_hash, full_name, created_at)`
- `memberships(id, organization_id FK, user_id FK, role, UNIQUE(org,user))`
  Role enum: `platform_admin, org_owner, project_manager, member, auditor`.
  A user can belong to many orgs with a different role in each.
- `invitations(id, organization_id FK, email, role, token_hash UNIQUE, status, expires_at, invited_by FK)`
- `projects(id, organization_id FK, name, description, status, owner_id FK, created_at, updated_at)`
- `milestones(id, project_id FK, organization_id FK, title, due_date, status)`
- `tasks(id, organization_id FK, project_id FK, parent_task_id FK NULL (subtask), title, description, status, priority, assignee_id FK NULL, due_date, version INT DEFAULT 1, created_at, updated_at)`
  Status enum: `todo, in_progress, in_review, done, blocked`.
- `comments(id, task_id FK, organization_id FK, author_id FK, body)`
- `attachments(id, task_id FK, organization_id FK, file_name, storage_key, content_type, size_bytes, uploaded_by FK)`
- `activity_events(id, organization_id FK, actor_id FK NULL, entity_type, entity_id, action, changes JSONB, created_at)` — append-only audit log.
- `notifications(id, organization_id FK, user_id FK, type, payload JSONB, read_at NULL, created_at)`

## Tenant isolation rule

**Every tenant-owned table has `organization_id UUID NOT NULL REFERENCES organizations(id)`.**
Every query filters by it. The API additionally checks membership before
any read/write. A caller who is not a member of the organisation gets
403 (or 404 where the route is resource-scoped, so existence is not leaked).
There is no query path in the API that lists data across organisations
except for `platform_admin` (future assessment; not enabled in Step 1).

## Indexes

- `memberships(organization_id, user_id)` (unique), `memberships(user_id)`
- `projects(organization_id)`, `tasks(organization_id, project_id)`,
  `tasks(organization_id, status)`, `tasks(assignee_id)`, `tasks(parent_task_id)`
- `comments(task_id)`, `activity_events(organization_id, created_at)`,
  `activity_events(entity_type, entity_id)`, `invitations(token_hash)`
- Step 2 (`002_step2.sql`): `refresh_tokens(family_id)` + index
  `idx_refresh_family` (refresh-token families, for reuse detection);
  `tasks(project_id, due_date)`, `tasks` title trigram index
  (`pg_trgm`, used by the ILIKE title search), `projects(organization_id, name)`,
  `attachments(task_id)`

## Optimistic locking

`tasks.version` starts at 1 and increments on every successful update,
inside the same transaction as the update. Concurrent update with a stale
version fails with 409 and writes an activity event recording the conflict.
See `docs/ARCHITECTURE.md`.

## Audit

`activity_events` is append-only: the API inserts rows, never updates or
deletes them. `changes` is JSONB `{ before, after }` for the changed fields.

## Refresh-token families (Step 2)

`refresh_tokens.family_id` groups every token issued from one login/refresh
chain. Rotating a token revokes the presented token and issues the next one
in the same family. Presenting an already-revoked token is treated as
reuse/theft: the whole family is revoked (`revoked_at` set on every row in
the family) and a `refresh_token_reuse` event is logged. Tokens created
before Step 2 were backfilled in migration 002 so each became its own
family — a reuse can only ever revoke that one token, never another user's.
