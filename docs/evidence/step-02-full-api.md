# WorkSphere — Step 2: Full Core API (Assessments 02, 03, 04)

Date: 2026-12-04. Environment: Node v24.22.1, npm 10.9.4, Python 3.12.3,
git 2.43.0. Branch: `feat/step-2-api` (from `feat/step-1-foundation`).
**No Docker, Postgres, or Redis in this VM** — the Postgres integration
suite is skipped locally and runs in GitHub Actions (see below). Docker
was deliberately skipped for this step, at the user's request.

## What was built

### 1. Full core API (Assessment 02)

New and extended endpoints — all under `/api/v1`, all tenant-checked via
the resource's `organization_id`, all in the standard
`{success, data, pagination?}` / `{success:false, error:{code,message}}`
format with Zod validation. Full spec: `openapi/openapi.yaml` (v0.2.0).

| Endpoint | What it does |
|---|---|
| `POST /tasks/:taskId/attachments` | Record attachment **metadata only** (fileName, contentType, sizeBytes, optional storageKey; generated as `attachments/<taskId>/<uuid>-<fileName>` when omitted). Max 10 MB; content type must be in the allowlist (png/jpeg/webp/pdf/txt/csv/docx); fileName must be a plain name (no `/`, `\`, `..`). No file bytes are stored — object storage is Assessment 08. |
| `GET /tasks/:taskId/attachments`, `GET /tasks/:taskId/attachments/:attachmentId` | List / get attachment metadata |
| `DELETE /tasks/:taskId/attachments/:attachmentId` | Delete metadata (org_owner / project_manager) |
| `GET /projects/:projectId/tasks` | Now: `search` (title, case-insensitive), `status`, `priority`, `assigneeId`, `dueDate`, `dueBefore`, `dueAfter`, `parentTaskId`, `sortBy=due_date\|created_at`, `sortOrder=asc\|desc`, pagination. Invalid filter values are 400. |
| `GET /tasks/:taskId` | Now includes a `subtasks` array |
| `DELETE /tasks/:taskId` | Delete task + subtasks + comments + attachments (org_owner / project_manager) |
| `PATCH /organizations/:orgId/projects/:projectId` | Update name/description/status (org_owner / project_manager) |
| `DELETE /organizations/:orgId/projects/:projectId` | Delete project (org_owner only); cascades to tasks, comments, attachments, milestones |
| `GET /organizations/:orgId/projects` | Now: `search` (name/description), `status`, `sortBy=name\|created_at`, `sortOrder` |
| `GET /organizations/:orgId/activity` | Now filterable by `actorId`, `entityType`, `entityId` |

Store interface (`backend/src/db/types.ts`) was extended for all of the
above and implemented in **both** stores: `MemoryStore` (in-memory
filtering/sorting in `sortTasks`/`sortProjects`) and `PostgresStore`
(parameterised `WHERE`/`ORDER BY` — title search uses `ILIKE`, backed by
the trigram index in migration 002).

### 2. Rate limiting

`backend/src/middleware/rateLimit.ts` — fixed-window, in-memory limiter
(no new dependency; a multi-process deployment should move the state to
Redis in Step 7). Auth routes (register/login/refresh/logout) are
stricter: **20 requests / 15 min / IP**; all other `/api/v1` routes:
**300 / 15 min / IP**. Limits are env-configurable
(`RATE_LIMIT_AUTH_MAX`, `RATE_LIMIT_API_MAX`, `RATE_LIMIT_WINDOW_MS`)
and overridable per `createApp()` call (tests use small limits to trigger
429 quickly). Over the limit the response is 429 in the standard format:
`{success:false, error:{code:'RATE_LIMITED', message:'Too many requests,
try again later'}}`, with `X-RateLimit-Limit/Remaining/Reset` and
`Retry-After` headers. `/health` and `/ready` are not limited.

### 3. Auth hardening (Assessment 04)

- **Refresh-token reuse detection** (`backend/src/services/auth.ts`,
  `db/migrations/002_step2.sql`): every token belongs to a `family_id`
  (all tokens from one login/refresh chain). Rotating issues the next
  token in the same family. Presenting an already-revoked token is
  treated as theft/replay: the **whole family is revoked at once** and a
  `refresh_token_reuse` event is logged (structured JSON). The token
  obtained by that rotation is therefore dead too. Pre-Step-2 tokens were
  backfilled in migration 002 so each became its own family.
- **Role checks per endpoint** (`backend/src/middleware/tenant.ts`):
  auditor is read-only everywhere; `member` can create tasks/comments/
  attachments but cannot invite, create projects, or delete anything;
  `project_manager` can invite, create/update projects, and delete tasks/
  attachments; deleting a project needs `org_owner`. The matrix is
  documented in code (`MANAGE_ROLES`, `WRITE_ROLES`, `OWNER_ROLES`).

### 4. Postgres integration tests (Assessment 03)

- `db/migrations/002_step2.sql`: adds `refresh_tokens.family_id` (+ index,
  with backfill) and indexes for the Step 2 queries
  (`tasks(project_id, due_date)`, title trigram via `pg_trgm`,
  `projects(organization_id, name)`, `attachments(task_id)`).
- `backend/tests/postgres.test.ts`: skipped locally when `DATABASE_URL`
  is unset. Against a real database it applies migrations 001 + 002 and
  `db/seed.sql` itself, verifies the seeded Acme org/project, runs the
  full Step 2 store flow (search/filter/sort, subtasks, atomic optimistic
  locking with 409, attachments, project update/delete cascade),
  refresh-token family revocation, and an HTTP smoke test.
- `.github/workflows/ci.yml`: new `postgres-integration` job — a
  `postgres:16` service container (health-checked with `pg_isready`),
  `DATABASE_URL=postgres://worksphere:worksphere@localhost:5432/worksphere_test`,
  runs backend typecheck + the full backend suite (including the
  integration tests). **This is the first place the PostgresStore is
  exercised against a real database; it has not run yet here** — it runs
  on the next push to GitHub.

### 5. Frontend

- Next.js **14.2.5 → 14.2.35** (latest patched 14.x, dist-tag `next-14`)
  and `eslint-config-next` 14.2.35. Root and per-service lockfiles were
  updated to the resolved 14.2.35 tree, plus the `@typescript-eslint`
  8.74 packages the new `eslint-config-next` requires (the build's lint
  step needs them).
- Project page: task search, status/priority filters, sort by created/due
  date, delete task, and a task-detail section showing subtasks plus an
  attachment list with an add-metadata form (file name, type, size).
- Projects page: project search and sort by name/created date.

### 6. Docs

- `openapi/openapi.yaml` extended to v0.2.0 (all new endpoints, Attachment
  schema, 429 responses, role notes, reuse-detection note).
- `docs/DATABASE.md` updated: migration 002, new indexes, refresh-token
  families.

## How to run (no Docker)

```bash
# Terminal 1 — API (port 4000)
cd backend && npm install && npm run dev
# Terminal 2 — Analytics (port 8000, unchanged in Step 2)
cd analytics && python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
SERVICE_API_KEY=dev-service-key uvicorn app.main:app --reload --port 8000
# Terminal 3 — Frontend (port 3000)
cd frontend && npm install && npm run dev
# API runs in-memory when DATABASE_URL is unset (dev/eval only).
# With a real database: set DATABASE_URL and run db/migrations/001_init.sql
# then 002_step2.sql, then optionally db/seed.sql.
```

## Test results (all passing, run 2026-12-04)

| Suite | Result |
|---|---|
| Backend `npx tsc --noEmit` | clean (0 errors) |
| Backend `npm test` (Jest + Supertest) | **23 passed, 4 skipped, 27 total** — 9 Step 1 tests + 13 new Step 2 tests (search/filter/sort, subtasks, task/project delete + cascade, attachments incl. validation, rate limiting 429, refresh-token reuse revoking the whole family, role checks, activity filters) + 1 Postgres-suite placeholder. The 4 skipped are the Postgres integration tests (no DATABASE_URL locally). |
| Analytics `python3 -m pytest -q` | **10 passed** (unchanged in Step 2) |
| Frontend `npx tsc --noEmit` | clean (0 errors) |
| Frontend `npm run build` | **succeeds, 7 routes** — `/`, `/dashboard`, `/login`, `/projects`, `/projects/[id]` (+ _not-found). One ESLint warning only, pre-existing from Step 1: dashboard `useEffect` missing `load` dependency (cosmetic). |
| OpenAPI | YAML parses cleanly |
| CI YAML | Parses cleanly; `postgres-integration` job added (not yet run — runs on next push) |

## Known limitations (Step 2 — not faked, just not yet built)

- `PostgresStore` is now covered by integration tests **written for CI**,
  but they have not actually run against a real Postgres yet — no
  Postgres in this VM, and the branch has not been pushed. The first real
  run is the `postgres-integration` job on the next push to GitHub.
- Rate limiting is in-memory per process; with more than one API process
  the limits would not be shared (move to Redis in Step 7).
- There is no accept-invitation API yet, so memberships for non-owners
  are created by the org owner in the database / by the store directly in
  tests. Invitations still return a one-time token (to be emailed in
  Assessment 08).
- Attachments are metadata only — no file upload/download, no object
  storage (Assessment 08).
- The git history on this branch is still authored by the local VM git
  config; the separate author-name fix (GitHub username + email, and a
  force-push for the already-pushed Step 1 history) is still outstanding
  and is not part of Step 2.
- No real-time updates, email, deployment — Assessments 07, 08, 14.

## What Step 3 will be

Assessment 05/06 follow-ups as needed, then Assessment 07 (real-time
updates + BullMQ job queues with retries/idempotency) and Assessment 08
(third-party integrations: email, object storage for attachments, webhooks).
