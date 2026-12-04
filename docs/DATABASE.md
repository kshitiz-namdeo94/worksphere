# WorkSphere Database — Step 1

Schema: `db/migrations/001_init.sql` (PostgreSQL 16). Seed: `db/seed.sql`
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

## Optimistic locking

`tasks.version` starts at 1 and increments on every successful update,
inside the same transaction as the update. Concurrent update with a stale
version fails with 409 and writes an activity event recording the conflict.
See `docs/ARCHITECTURE.md`.

## Audit

`activity_events` is append-only: the API inserts rows, never updates or
deletes them. `changes` is JSONB `{ before, after }` for the changed fields.
